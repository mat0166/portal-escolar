import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { montar } from './app.ts';
import { carregarConfig } from './config.ts';
import { agendarManutencao } from './core/manutencao.ts';

const config = carregarConfig();
const { app, tratar } = await montar(config);

function lerCorpo(req: IncomingMessage, limite: number): Promise<Buffer<ArrayBuffer> | null> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    let total = 0;
    req.on('data', (p: Buffer) => {
      total += p.length;
      if (total > limite) {
        resolve(null);
        req.resume();
      } else partes.push(p);
    });
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
    req.on('close', () => reject(new Error('conexão encerrada'))); // sem efeito se já terminou
  });
}

/** Envios grandes ocupam memória: só para quem tem sessão, e poucos de cada vez. */
const MAX_ENVIOS = 8;
let envios = 0;
const temSessao = (cookie: string) => /(^|;\s*)(__Host-)?p?sid=[\w.-]{20,}/.test(cookie);
const recusar = (res: ServerResponse, status: number, texto: string) =>
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(texto);

const servidor = createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const url = config.appUrl.origin + (req.url?.startsWith('/') ? req.url : '/');
    const encaminhado = config.trustProxy ? headers.get('x-forwarded-for')?.split(',').pop()?.trim() : undefined;
    const ip = encaminhado || req.socket.remoteAddress || '?';

    let body: Buffer<ArrayBuffer> | undefined;
    if (req.method === 'POST') {
      const upload = headers.get('content-type')?.startsWith('multipart/');
      if (upload && !temSessao(headers.get('cookie') ?? '')) return void recusar(res, 401, 'Entre na sua conta para enviar arquivos.');
      if (upload && envios >= MAX_ENVIOS) return void recusar(res, 503, 'Muitos envios ao mesmo tempo. Tente de novo em instantes.');
      if (upload) envios++;
      try {
        const lido = await lerCorpo(req, upload ? 11 * 1024 * 1024 : 256 * 1024);
        if (!lido) return void recusar(res, 413, 'Envio grande demais (máximo 10 MB).');
        body = lido;
      } finally {
        if (upload) envios--;
      }
    }
    const resposta = await tratar(new Request(url, { method: req.method, headers, body }), ip);
    const saida: Record<string, string | string[]> = {};
    resposta.headers.forEach((v, k) => k !== 'set-cookie' && (saida[k] = v));
    const cookies = resposta.headers.getSetCookie();
    if (cookies.length) saida['set-cookie'] = cookies;
    res.writeHead(resposta.status, saida);
    if (req.method === 'HEAD' || !resposta.body) res.end();
    else await pipeline(Readable.fromWeb(resposta.body as any), res); // exportações grandes saem aos poucos
  } catch (e: any) {
    console.error('[servidor]', e?.message ?? e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
servidor.requestTimeout = 60_000; // celular lento ainda consegue enviar um arquivo de 10 MB
servidor.headersTimeout = 10_000;

// Em desenvolvimento só esta máquina acessa.
const host = process.env.HOST || (config.producao ? '0.0.0.0' : '127.0.0.1');
servidor.listen(config.porta, host, () => console.log(`Portal no ar em ${config.appUrl.origin}`));
agendarManutencao(app);

for (const sinal of ['SIGINT', 'SIGTERM'] as const)
  process.on(sinal, () => servidor.close(async () => { await app.raiz.close(); process.exit(0); }));
