import type { Config } from '../config.ts';
import type { Actor, Db, Query } from './db.ts';
import type { Org } from './orgs.ts';
import type { Permissao } from './permissions.ts';
import type { Limitador } from './ratelimit.ts';

export type App = {
  config: Config;
  /** Banco da escola da requisição (ou da plataforma). */
  db: Db;
  /** Banco inteiro: só para o painel da plataforma, backup e manutenção. */
  raiz: Db;
  limitador: Limitador;
  org: Org | null;
  cookie: 'sid' | 'psid';
};
export type Usuario = { id: string; nome: string; papel: string; email: string | null; empresaId: string | null };
export type Sessao = { tokenHash: string; csrf: string };
export type Ctx = {
  app: App;
  req: Request;
  url: URL;
  /** '' para as escolas, '/plataforma' para o painel do serviço. */
  base: '' | '/plataforma';
  caminho: string;
  params: Record<string, string>;
  ip: string;
  user: Usuario | null;
  sessao: Sessao | null;
  form: FormData | null;
};

export class Erro extends Error {
  status: number;
  constructor(status: number, mensagem: string) {
    super(mensagem);
    this.status = status;
  }
}
export const naoEncontrado = () => new Erro(404, 'Não encontramos o que você procura.');

/** 'publico' = sem login; 'sessao' = qualquer usuário logado; o resto exige a permissão. */
export type Acesso = 'publico' | 'sessao' | Permissao;
export type Handler = (c: Ctx) => Promise<Response>;
export type Rota = { metodo: 'GET' | 'POST'; regex: RegExp; chaves: string[]; acesso: Acesso; fn: Handler; semCsrf: boolean };

export function rota(metodo: 'GET' | 'POST', padrao: string, acesso: Acesso, fn: Handler, opts: { semCsrf?: boolean } = {}): Rota {
  const chaves: string[] = [];
  const regex = new RegExp(
    '^' +
      padrao.replace(/:(\w+)/g, (_, k) => {
        chaves.push(k);
        // ids são sempre UUID; qualquer outra coisa vira 404 antes de chegar ao banco
        return /id$/i.test(k) ? '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})' : '([A-Za-z0-9_-]+)';
      }) +
      '$',
  );
  return { metodo, regex, chaves, acesso, fn, semCsrf: !!opts.semCsrf };
}

export const lerCookie = (req: Request, nome: string) =>
  req.headers.get('cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith(nome + '='))?.slice(nome.length + 1) ?? '';

export const campo = (c: Ctx, nome: string): string => {
  const v = c.form?.get(nome);
  return typeof v === 'string' ? v.trim() : '';
};
export const busca = (c: Ctx, nome: string) => (c.url.searchParams.get(nome) ?? '').trim().slice(0, 100);

export const ator = (c: Ctx): Actor => (c.user ? { id: c.user.id, papel: c.user.papel } : { id: '', papel: '' });
/** Consulta como o usuário logado: o RLS do banco vale. */
export const como = <T>(c: Ctx, fn: (q: Query) => Promise<T>) => c.app.db.run(ator(c), fn);
/** Consulta interna (sem RLS), ainda presa à escola. Use só em autenticação, contas e webhooks. */
export const sistema = <T>(c: Ctx, fn: (q: Query) => Promise<T>) => c.app.db.run('system', fn);

export const redirecionar = (para: string, cookies: string[] = []) => {
  const h = new Headers({ location: para });
  for (const k of cookies) h.append('set-cookie', k);
  return new Response(null, { status: 303, headers: h });
};
export const ok = (para: string, msg = 'salvo') => redirecionar(`${para}${para.includes('?') ? '&' : '?'}m=${msg}`);
