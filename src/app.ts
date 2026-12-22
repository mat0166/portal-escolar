/** Pipeline de cada requisição: origem → sessão → permissão → CSRF → tela → cabeçalhos de segurança.
 *  Tudo é negado por padrão: cada rota declara quem pode acessá-la. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Config } from './config.ts';
import { auditar } from './core/audit.ts';
import { iguais } from './core/crypto.ts';
import { abrirDb, migrar, type Db } from './core/db.ts';
import { buscarOrg, buscarOrgPorDominio, contextoOrg, contextoPlataforma, EMAIL_SUPORTE, esquemaDe, listarOrgs, type Org } from './core/orgs.ts';
import { liberado } from './core/modulos.ts';
import { COR2_PADRAO, COR_PADRAO, cssTema, iconePng } from './core/tema.ts';
import { html } from './core/html.ts';
import { Erro, redirecionar, rota, type App, type Ctx, type Rota } from './core/http.ts';
import { pode } from './core/permissions.ts';
import { Limitador } from './core/ratelimit.ts';
import { carregarSessao, lerCookieApp } from './core/session.ts';
import { rotasAcademico } from './modules/academico.ts';
import { rotasBusca } from './modules/busca.ts';
import { rotasAdmin } from './modules/admin.ts';
import { escolherEscola, rotasAuth } from './modules/auth.ts';
import { rotasCadastros } from './modules/cadastros.ts';
import { rotasDocumentos } from './modules/documentos.ts';
import { rotasFinanceiro } from './modules/financeiro.ts';
import { rotasGateway } from './modules/gateway.ts';
import { rotasLgpd } from './modules/lgpd.ts';
import { rotasPainel } from './modules/painel.ts';
import { rotasPlataforma } from './modules/plataforma.ts';
import { rotasPortal } from './modules/portal.ts';
import { rotasAutomacoes } from './modules/automacoes.ts';
import { rotasImportar } from './modules/importar.ts';
import { rotasLote } from './modules/lote.ts';
import { rotasExtras } from './modules/extras.ts';
import { rotasExportar } from './modules/exportar.ts';
import { rotasWebhookPlataforma } from './modules/gestao.ts';
import { pagina } from './ui/layout.ts';

export const ROTAS: Rota[] = [
  ...rotasAuth, ...rotasPainel, ...rotasFinanceiro, ...rotasDocumentos, ...rotasAcademico, ...rotasPortal, ...rotasLgpd, ...rotasAdmin, ...rotasGateway, ...rotasBusca, ...rotasCadastros,
  ...rotasAutomacoes, ...rotasImportar, ...rotasLote, ...rotasExtras, ...rotasExportar,
  rota('GET', '/saude', 'publico', async () => new Response('ok')),
];
export const ROTAS_PLATAFORMA: Rota[] = [...rotasAuth, ...rotasPlataforma, ...rotasWebhookPlataforma];

const estatico = (arquivo: string, tipo: string) => ({ tipo, corpo: readFileSync(new URL(`../public/${arquivo}`, import.meta.url), 'utf8') });
const ESTATICOS: Record<string, { tipo: string; corpo: string }> = {
  '/app.css': estatico('app.css', 'text/css; charset=utf-8'),
  '/app.js': estatico('app.js', 'text/javascript; charset=utf-8'),
  '/tema.js': estatico('tema.js', 'text/javascript; charset=utf-8'),
  '/icone.svg': estatico('icone.svg', 'image/svg+xml'),
  '/robots.txt': { tipo: 'text/plain', corpo: 'User-agent: *\nDisallow: /\n' },
};

function proteger(res: Response, cfg: Config, cache: string) {
  const h = res.headers;
  if (!h.has('content-security-policy'))
    h.set('content-security-policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('referrer-policy', 'same-origin');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('cross-origin-resource-policy', 'same-origin');
  h.set('cache-control', cache);
  if (cfg.appUrl.protocol === 'https:') h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  return res;
}

const BANCO: Record<string, [number, string]> = {
  '23505': [409, 'Já existe um cadastro com esses dados.'],
  '23503': [409, 'Este registro está em uso ou a referência escolhida não existe.'],
  '23514': [400, 'Algum valor está fora do permitido.'],
  '23502': [400, 'Faltou preencher um campo obrigatório.'],
  '22P02': [400, 'Valor em formato inválido.'],
  '22001': [400, 'Texto longo demais.'],
  '42501': [403, 'Seu perfil não permite esta ação.'],
  JAU01: [409, 'Limite de alunos do plano atingido. Fale com o administrador da plataforma.'],
  JAU02: [409, 'Limite de armazenamento do plano atingido. Fale com o administrador da plataforma.'],
};

/** Links de ativação nunca vão para logs. */
const semToken = (caminho: string) => caminho.replace(/\/ativar\/.*/, '/ativar/***');
/** Telas em que o código da escola pode vir no endereço (?e=). */
const ENTRADAS = /^\/(entrar|privacidade|termos|cookies|api\/webhooks\/asaas|ativar\/[\w-]+)$/;
/** O que continua funcionando com a escola suspensa por atraso ou encerrando o contrato: entrar e levar os dados. */
const SEMPRE = /^\/(entrar|sair|ativar\/[\w-]+|exportar(\/.*)?|privacidade|termos|cookies|conta(\/.*)?)$/;

/** Logo, cores e ícone de cada escola. É público: aparece na tela de login. */
async function marca(app: App, url: URL, ip: string): Promise<Response | null> {
  if (!/^\/(tema-escola\.css|logo-escola|manifest\.webmanifest|icone-(180|192|512)\.png|interno\/dominio)$/.test(url.pathname)) return null;
  app.limitador.consumir(`marca:${ip}`, 300, 60_000);
  const nada = new Response('não encontrado', { status: 404 });
  if (url.pathname === '/interno/dominio') // o Caddy pergunta antes de emitir o certificado de um endereço próprio
    return (await buscarOrgPorDominio(app, url.searchParams.get('domain') ?? '')) ? new Response('ok') : nada;
  const org = await buscarOrg(app, url.searchParams.get('e') ?? '');
  const cor = org?.cor_principal ?? COR_PADRAO;
  const tipo = (t: string, corpo: string | Buffer) => new Response(typeof corpo === 'string' ? corpo : new Uint8Array(corpo), { headers: { 'content-type': t } });
  if (url.pathname === '/tema-escola.css') return tipo('text/css; charset=utf-8', cssTema(cor, org?.cor_secundaria ?? COR2_PADRAO));
  const png = /icone-(\d+)/.exec(url.pathname);
  if (png) return tipo('image/png', iconePng(Number(png[1]), cor));
  if (url.pathname === '/manifest.webmanifest') {
    const q = org ? `?e=${org.slug}&v=${org.versao}` : '';
    return tipo('application/manifest+json', JSON.stringify({
      name: org?.nome ?? 'Portal escolar', short_name: (org?.nome ?? 'Portal').slice(0, 12), lang: 'pt-BR', display: 'standalone',
      start_url: org ? `/entrar?e=${org.slug}` : '/', scope: '/', theme_color: cor, background_color: '#ffffff',
      icons: [192, 512].map((n) => ({ src: `/icone-${n}.png${q}`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'any maskable' })),
    }));
  }
  if (!org?.tem_logo) return nada;
  const [l] = await app.raiz.esquema('plataforma').run('system', (q) => q('select mime, dados from logos where organizacao_id = $1', [org.id]));
  return l ? tipo(l.mime, Buffer.from(l.dados, 'base64')) : nada;
}

function paginaErro(c: Ctx, status: number, mensagem: string) {
  return pagina(c, status === 404 ? 'Página não encontrada' : status >= 500 ? 'Algo deu errado' : 'Não foi possível concluir',
    html`<p class="aviso critico" role="alert">${mensagem}</p><p><a href="/">Voltar ao início</a></p>`, status);
}

export function criarHandler(app: App) {
  return async function tratar(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url);
    const estatica = req.method === 'GET' ? ESTATICOS[url.pathname] : undefined;
    if (estatica) return proteger(new Response(estatica.corpo, { headers: { 'content-type': estatica.tipo } }), app.config, 'public, max-age=300');
    if (req.method === 'GET') {
      try {
        const m = await marca(app, url, ip);
        if (m) return proteger(m, app.config, m.status === 200 ? 'public, max-age=3600' : 'no-store');
      } catch (e: any) {
        return proteger(new Response('indisponível', { status: e instanceof Erro ? e.status : 500 }), app.config, 'no-store');
      }
    }

    const plataforma = url.pathname === '/plataforma' || url.pathname.startsWith('/plataforma/');
    const c: Ctx = {
      app, req, url, ip, params: {}, user: null, sessao: null, form: null,
      base: plataforma ? '/plataforma' : '',
      caminho: plataforma ? url.pathname.slice('/plataforma'.length) || '/' : url.pathname,
    };
    // formulário enviado pela própria tela (app.js): o erro volta como recado e nada do que foi digitado se perde
    const naTela = req.method === 'POST' && req.headers.get('x-portal-form') === '1';
    const json = (dados: object, status: number, h = new Headers()) => {
      h.set('content-type', 'application/json; charset=utf-8');
      return new Response(JSON.stringify(dados), { status, headers: h });
    };
    const falha = (status: number, mensagem: string) => (naTela ? json({ erro: mensagem }, status) : paginaErro(c, status, mensagem));
    let res: Response;
    try {
      res = await despachar(c);
      if (naTela && res.status === 303) {
        const h = new Headers(res.headers);
        const ir = h.get('location')!;
        h.delete('location');
        res = json({ ir }, 200, h);
      }
    } catch (e: any) {
      if (e instanceof Erro) {
        if (e.status === 403) await registrarNegado(c).catch(() => {});
        res = falha(e.status, e.message);
      } else if (BANCO[e?.code]) {
        res = falha(...BANCO[e.code]!);
      } else {
        const id = randomUUID().slice(0, 8);
        // nunca registramos o corpo da requisição nem o "detail" do banco (podem ter dados pessoais)
        console.error(`[erro ${id}] ${req.method} ${semToken(url.pathname)} ${e?.code ?? ''} ${e?.message ?? e}`);
        res = falha(500, `Erro interno. Informe o código ${id} ao suporte.`);
      }
    }
    return proteger(res, app.config, 'no-store');
  };

  // com limite por IP, para ninguém encher a trilha de propósito
  async function registrarNegado(c: Ctx) {
    c.app.limitador.consumir(`negado:${c.ip}`, 30, 60_000);
    await c.app.db.run('system', (q) => auditar(q, c, 'acesso.negado', 'rota', null, { caminho: semToken(c.url.pathname).slice(0, 120) }));
  }

  /** Descobre de qual escola é a requisição. Devolve null quando ainda não dá para saber. */
  async function escolaDe(c: Ctx, doEndereco: Org | null) {
    if (doEndereco) return doEndereco; // endereço próprio: só existe aquela escola ali
    const entrada = ENTRADAS.test(c.caminho);
    const daUrl = entrada ? c.url.searchParams.get('e') : null;
    if (daUrl !== null) {
      app.limitador.consumir(`escola:${c.ip}`, 60, 60_000);
      return buscarOrg(app, daUrl);
    }
    if (c.caminho === '/entrar' && c.url.searchParams.has('trocar')) return null;
    const slug = lerCookieApp(app.config, c.req, 'sid').split('.')[0] || lerCookieApp(app.config, c.req, 'escola');
    if (slug) return buscarOrg(app, slug);
    const ativas = (await listarOrgs(app)).filter((o) => o.status === 'ativa');
    return ativas.length === 1 ? ativas[0]! : null;
  }

  async function despachar(c: Ctx): Promise<Response> {
    const { req, url } = c;
    const metodo = req.method === 'HEAD' ? 'GET' : req.method;
    if (metodo !== 'GET' && metodo !== 'POST') throw new Erro(405, 'Método não permitido.');
    app.limitador.consumir(`geral:${c.ip}`, 600, 60_000);

    const externo = c.caminho.startsWith('/api/webhooks/');
    const host = (req.headers.get('host') ?? '').toLowerCase().split(':')[0]!;
    const doEndereco = host.includes('.') && host !== app.config.appUrl.hostname && !/^[\d.]+$/.test(host) ? await buscarOrgPorDominio(app, host) : null;
    if (metodo === 'POST' && !externo) {
      const origem = req.headers.get('origin');
      const esperada = doEndereco ? `${app.config.appUrl.protocol}//${doEndereco.dominio}` : app.config.appUrl.origin;
      if ((origem && origem !== esperada) || req.headers.get('sec-fetch-site') === 'cross-site')
        throw new Erro(403, 'Requisição de outro site bloqueada.');
    }

    let org: Org | null = null;
    if (c.base) {
      // o aviso de pagamento vem do Asaas, não do seu computador
      if (doEndereco || (!externo && app.config.plataformaIps.length && !app.config.plataformaIps.includes(c.ip))) throw new Erro(404, 'Não encontramos o que você procura.');
      c.app = contextoPlataforma(app);
    } else if (c.caminho !== '/saude') {
      org = await escolaDe(c, doEndereco);
      if (org?.status === 'suspensa') throw new Erro(403, 'O acesso desta escola está suspenso. Fale com a secretaria.');
      if (org) c.app = contextoOrg(app, org);
      else if (!/^\/(privacidade|termos|cookies)$/.test(c.caminho)) {
        if (externo) throw new Erro(404, 'Não encontramos o que você procura.');
        if (metodo === 'GET' && c.caminho === '/entrar') return escolherEscola(c, url.searchParams.has('e') ? 'Não encontramos essa escola.' : '');
        return redirecionar('/entrar');
      }
    }

    const s = externo || (!c.base && !c.app.org) ? null : await carregarSessao(c.app, req);
    // o suporte só existe enquanto a autorização da escola estiver valendo
    if (s && !(s.user.email === EMAIL_SUPORTE && !(org?.suporte_ate && new Date(org.suporte_ate) > new Date()))) {
      c.user = s.user;
      c.sessao = s.sessao;
    }

    let achada: Rota | undefined;
    for (const r of c.base ? ROTAS_PLATAFORMA : ROTAS) {
      if (r.metodo !== metodo) continue;
      const m = r.regex.exec(c.caminho);
      if (!m) continue;
      achada = r;
      r.chaves.forEach((k, i) => (c.params[k] = m[i + 1]!));
      break;
    }
    if (!achada || !liberado(org, c.caminho)) throw new Erro(404, 'Não encontramos o que você procura.');

    // bloqueio em etapas por falta de pagamento da mensalidade do sistema (nenhum dado é apagado)
    if (org && !externo && (org.status === 'encerrada' || org.bloqueio === 'suspensa') && !SEMPRE.test(c.caminho)) {
      if (!c.user) return redirecionar('/entrar');
      if (c.user.papel === 'admin') return redirecionar('/exportar');
      throw new Erro(403, 'O acesso desta escola está suspenso. Fale com a secretaria.');
    }
    // o suporte não cria acessos em nome das pessoas nem leva os dados da escola
    if (c.user?.email === EMAIL_SUPORTE && /^\/(acessos|exportar)/.test(c.caminho)) throw new Erro(403, 'O suporte não pode fazer isso.');
    if (org && !externo && metodo === 'POST' && org.bloqueio === 'consulta' && !SEMPRE.test(c.caminho))
      throw new Erro(403, 'O sistema está temporariamente só para consulta. A secretaria pode explicar.');

    if (achada.acesso !== 'publico') {
      if (!c.user || !c.sessao) return redirecionar(`${c.base}/entrar`);
      if (achada.acesso !== 'sessao' && !pode(c.user.papel, achada.acesso)) throw new Erro(403, 'Seu perfil não tem acesso a esta área.');
    }

    if (metodo === 'POST' && !externo) {
      const tipo = req.headers.get('content-type') ?? '';
      if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)/.test(tipo)) throw new Erro(415, 'Formato não aceito.');
      c.form = await req.formData().catch(() => { throw new Erro(400, 'Formulário inválido.'); });
      if (!achada.semCsrf) {
        const enviado = c.form.get('_csrf');
        if (!c.sessao || typeof enviado !== 'string' || !iguais(enviado, c.sessao.csrf))
          throw new Erro(403, 'Sua sessão expirou. Recarregue a página e tente de novo.');
      }
    }
    return achada.fn(c);
  }
}

export async function montar(config: Config, opts: { memoria?: boolean; db?: Db } = {}) {
  const raiz = opts.db ?? (await abrirDb({ databaseUrl: opts.memoria ? null : config.databaseUrl, dataDir: opts.memoria ? null : config.dataDir }));
  await migrar(raiz, 'plataforma', 'plataforma');
  const app: App = { config, raiz, db: raiz.esquema('plataforma'), limitador: new Limitador(), org: null, cookie: 'psid' };
  for (const o of await listarOrgs(app)) await migrar(raiz, esquemaDe(o.slug), 'org');
  return { app, tratar: criarHandler(app) };
}
