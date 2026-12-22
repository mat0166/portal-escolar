/** Envio de e-mail pela conta SMTP da própria escola. Só conexão cifrada e só para servidores públicos. */
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { Erro } from '../core/http.ts';

export type Smtp = { host: string; porta: number; usuario: string; senha: string; remetente: string };
export const PORTAS_SMTP = [465, 587, 2525];
export const EMAIL = /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[^\s@<>,;:"\\]+$/;

/** Impede que alguém use o "servidor de e-mail" para alcançar máquinas internas. */
export function ipPublico(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (net.isIPv4(v4)) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168));
  }
  return net.isIPv6(ip) && /^[23]/.test(ip); // só endereços globais
}

export async function resolverPublico(host: string) {
  if (!/^[a-z0-9.-]{3,120}$/i.test(host) || !host.includes('.')) throw new Erro(400, 'Servidor de e-mail inválido.');
  const r = await lookup(host, { all: true }).catch(() => []);
  if (!r.length || r.some((x) => !ipPublico(x.address))) throw new Erro(400, 'Servidor de e-mail inválido ou não encontrado.');
  return r[0]!.address;
}

const b64 = (s: string) => Buffer.from(s).toString('base64');
export function montarMensagem(cfg: Smtp, para: string, assunto: string, corpo: string) {
  const dominio = cfg.remetente.split('@')[1];
  return [`From: <${cfg.remetente}>`, `To: <${para}>`, `Subject: =?UTF-8?B?${b64(assunto)}?=`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${dominio}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    ...(b64(corpo).match(/.{1,76}/g) ?? [])].join('\r\n');
}

export async function enviarEmail(cfg: Smtp, para: string, assunto: string, corpo: string): Promise<void> {
  if (!EMAIL.test(para) || !EMAIL.test(cfg.remetente) || !PORTAS_SMTP.includes(cfg.porta)) throw new Erro(400, 'Endereço ou porta de e-mail inválidos.');
  const ip = await resolverPublico(cfg.host);
  let soquete: net.Socket = cfg.porta === 465 ? tls.connect({ host: ip, port: cfg.porta, servername: cfg.host }) : net.connect({ host: ip, port: cfg.porta });
  let buffer = '';
  let espera: { ok: (s: string) => void; falha: (e: Error) => void } | null = null;
  const ler = () => {
    const m = /^(\d{3}) [^\n]*\n/m.exec(buffer);
    if (m && espera) {
      const resposta = buffer;
      buffer = '';
      espera.ok(resposta.slice(m.index));
      espera = null;
    }
  };
  const ligar = (s: net.Socket) => {
    s.setTimeout(15_000, () => s.destroy(new Error('tempo esgotado')));
    s.on('data', (d) => { buffer += d; if (buffer.length > 20_000) s.destroy(new Error('resposta grande demais')); ler(); });
    s.on('error', (e) => espera?.falha(e));
    s.on('close', () => espera?.falha(new Error('conexão encerrada')));
  };
  ligar(soquete);
  const resposta = () => new Promise<string>((ok, falha) => { espera = { ok, falha }; ler(); });
  const esperar = async (codigo: string) => {
    const r = await resposta();
    if (!r.startsWith(codigo)) throw new Error(`o servidor de e-mail respondeu ${r.slice(0, 3)}`);
  };
  const dizer = (linha: string, codigo: string) => {
    const p = esperar(codigo);
    soquete.write(linha + '\r\n');
    return p;
  };
  try {
    await esperar('220');
    await dizer('EHLO portal', '250');
    if (cfg.porta !== 465) {
      await dizer('STARTTLS', '220');
      soquete.removeAllListeners('data');
      soquete.removeAllListeners('close');
      soquete = tls.connect({ socket: soquete, servername: cfg.host });
      ligar(soquete);
      await dizer('EHLO portal', '250');
    }
    await dizer('AUTH LOGIN', '334');
    await dizer(b64(cfg.usuario), '334');
    await dizer(b64(cfg.senha), '235');
    await dizer(`MAIL FROM:<${cfg.remetente}>`, '250');
    await dizer(`RCPT TO:<${para}>`, '250');
    await dizer('DATA', '354');
    await dizer(montarMensagem(cfg, para, assunto, corpo) + '\r\n.', '250');
    soquete.write('QUIT\r\n');
  } finally {
    soquete.end();
    setTimeout(() => soquete.destroy(), 2000).unref();
  }
}
