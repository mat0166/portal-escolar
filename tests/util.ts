import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { popular } from '../scripts/demo-data.ts';
import { montar } from '../src/app.ts';
import { carregarConfig } from '../src/config.ts';
import { hashSenha } from '../src/core/crypto.ts';
import { abrirDb } from '../src/core/db.ts';
import { contextoOrg, criarOrganizacao } from '../src/core/orgs.ts';

export const ORIGEM = 'http://localhost:3000';
export const chaves = () => ({
  APP_KEY: Buffer.alloc(32, 1).toString('base64'), FILE_KEY: Buffer.alloc(32, 2).toString('base64'), BACKUP_KEY: Buffer.alloc(32, 3).toString('base64'),
});

export async function ambiente(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'portal-'));
  const config = carregarConfig({ ...chaves(), DATA_DIR: dir, APP_URL: ORIGEM, ...extra });
  // os testes rodam como o portal roda na instalação recomendada: um usuário do banco SEM superpoderes
  const db = await abrirDb({ databaseUrl: null, dataDir: null });
  await db.script('create role portal login createrole nosuperuser nobypassrls; grant create on database postgres to portal; set session authorization portal;');
  const { app, tratar } = await montar(config, { db });
  const operador = { email: 'gestor@exemplo.test', senha: 'Gestor-De-Teste-42x' };
  const hash = await hashSenha(operador.senha);
  await app.db.run('system', (q) => q("insert into usuarios (nome, email, papel, senha_hash) values ('Gestor', $1, 'operador', $2)", [operador.email, hash]));
  const { org } = await criarOrganizacao(app, { slug: 'demo', nome: 'Escola Demo', adminNome: 'Ana Administradora', adminEmail: 'admin@exemplo.test' });
  const escola = contextoOrg(app, org);
  const demo = await popular(escola);
  let ips = 0;
  const cliente = () => new Cliente(tratar, `10.0.0.${++ips}`);
  const fechar = async () => {
    await app.db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { app, escola, org, operador, tratar, demo, cliente, fechar, dir };
}

export class Cliente {
  tratar: (r: Request, ip: string) => Promise<Response>;
  ip: string;
  cookie = '';
  csrf = '';
  constructor(tratar: (r: Request, ip: string) => Promise<Response>, ip: string) {
    this.tratar = tratar;
    this.ip = ip;
  }
  async pedir(caminho: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set('cookie', this.cookie);
    const res = await this.tratar(new Request(ORIGEM + caminho, { ...init, headers }), this.ip);
    const pote = new Map(this.cookie.split('; ').filter(Boolean).map((x) => [x.slice(0, x.indexOf('=')), x]));
    for (const c of res.headers.getSetCookie()) {
      const par = c.split(';')[0]!;
      const nome = par.slice(0, par.indexOf('='));
      if (par.endsWith('=')) pote.delete(nome);
      else pote.set(nome, par);
    }
    this.cookie = [...pote.values()].join('; ');
    const texto = await res.clone().text();
    this.csrf = /name="_csrf" value="([^"]+)"/.exec(texto)?.[1] ?? this.csrf;
    return { status: res.status, texto, local: res.headers.get('location'), res };
  }
  get = (caminho: string) => this.pedir(caminho);
  post(caminho: string, campos: Record<string, string> = {}, opts: { semCsrf?: boolean; headers?: Record<string, string> } = {}) {
    const corpo = new URLSearchParams({ ...(opts.semCsrf ? {} : { _csrf: this.csrf }), ...campos });
    return this.pedir(caminho, { method: 'POST', body: corpo.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGEM, ...opts.headers } });
  }
  enviar(caminho: string, campos: Record<string, string>, arquivo: { campo: string; nome: string; dados: Uint8Array }) {
    const f = new FormData();
    f.set('_csrf', this.csrf);
    for (const [k, v] of Object.entries(campos)) f.set(k, v);
    f.set(arquivo.campo, new Blob([new Uint8Array(arquivo.dados)]), arquivo.nome);
    return this.pedir(caminho, { method: 'POST', body: f, headers: { origin: ORIGEM } });
  }
  async entrar(u: { email: string; senha: string }, escola: string | null = 'demo') {
    const base = escola ? '' : '/plataforma';
    const r = await this.post(`${base}/entrar${escola ? `?e=${escola}` : ''}`, { identificador: u.email, senha: u.senha }, { semCsrf: true });
    await this.get(`${base}/conta`);
    return r;
  }
}
