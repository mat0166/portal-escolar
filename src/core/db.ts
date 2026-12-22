import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Row = Record<string, any>;
export type Query = <T = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
/** 'system' ignora o RLS e só é usado por autenticação, webhook e rotinas internas. */
export type Actor = { id: string; papel: string } | 'system';

export interface Db {
  run<T>(actor: Actor, fn: (q: Query) => Promise<T>): Promise<T>;
  script(sql: string): Promise<void>;
  /** O mesmo banco, preso a um esquema (uma escola ou a plataforma). */
  esquema(nome: string): Db;
  close(): Promise<void>;
}

const NOME_ESQUEMA = /^(plataforma|org_[a-z0-9_]{2,40})$/;
function exigirEsquema(nome: string) {
  if (!NOME_ESQUEMA.test(nome)) throw new Error('Esquema inválido.');
  return nome;
}

const asString = (v: string) => v;
const asNumber = (v: string) => Number(v);

function travar(arquivo: string) {
  try {
    const pid = Number(readFileSync(arquivo, 'utf8'));
    if (pid && pid !== process.pid) {
      process.kill(pid, 0); // lança erro se o processo não existe mais
      throw new Error('O banco embutido já está em uso. Pare o servidor antes de rodar este comando.');
    }
  } catch (e: any) {
    if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e;
  }
  writeFileSync(arquivo, String(process.pid));
  return () => rmSync(arquivo, { force: true });
}

async function preparar(q: Query, esquema: string | null, actor: Actor) {
  if (esquema) await q(`SET LOCAL search_path = ${esquema}, pg_temp`);
  if (actor === 'system') return;
  // o papel vem do cadastro no banco DESTA escola: usuário de outra escola fica sem papel e não vê nada
  await q(
    `select set_config('app.uid', $1, true), set_config('app.papel',
       coalesce((select papel from usuarios where id = nullif($1, '')::uuid and ativo), ''), true)`,
    [actor.id],
  );
  await q('SET LOCAL ROLE app_user');
}

export async function abrirDb(opts: { databaseUrl: string | null; dataDir: string | null }): Promise<Db> {
  if (opts.databaseUrl) {
    const { default: pg } = await import('pg');
    pg.types.setTypeParser(1082, asString);
    pg.types.setTypeParser(20, asNumber);
    pg.types.setTypeParser(1700, asNumber);
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10 });
    const criar = (esquema: string | null): Db => ({
      async run(actor, fn) {
        const client = await pool.connect();
        const q: Query = async (sql, params) => (await client.query(sql, params as any[])).rows as any;
        try {
          await client.query('BEGIN');
          await preparar(q, esquema, actor);
          const out = await fn(q);
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
      async script(sql) {
        const client = await pool.connect();
        try {
          await client.query(sql);
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
      esquema: (nome) => criar(exigirEsquema(nome)),
      close: () => pool.end(),
    });
    return criar(null);
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const dir = opts.dataDir ? join(opts.dataDir, 'db') : undefined;
  if (dir) mkdirSync(dir, { recursive: true });
  const trava = opts.dataDir ? travar(join(opts.dataDir, 'db.lock')) : () => {};
  const lite = await PGlite.create(dir, { parsers: { 1082: asString, 20: asNumber, 1700: asNumber } });
  const criar = (esquema: string | null): Db => ({
    async run(actor, fn) {
      return (await lite.transaction(async (tx) => {
        const q: Query = async (sql, params) => (await tx.query(sql, params as any[])).rows as any;
        await preparar(q, esquema, actor);
        return fn(q);
      })) as any;
    },
    async script(sql) {
      try {
        await lite.exec(sql);
      } catch (e) {
        await lite.exec('rollback').catch(() => {});
        throw e;
      }
    },
    esquema: (nome) => criar(exigirEsquema(nome)),
    async close() {
      await lite.close();
      trava();
    },
  });
  return criar(null);
}

export async function migrar(raiz: Db, esquema: string, tipo: 'org' | 'plataforma') {
  const nome = exigirEsquema(esquema);
  const pasta = fileURLToPath(new URL(tipo === 'org' ? '../../db/migrations/' : '../../db/plataforma/', import.meta.url));
  await raiz.script(`create schema if not exists ${nome};
    create table if not exists ${nome}._migracoes (nome text primary key, aplicada_em timestamptz not null default now());
    alter table ${nome}._migracoes enable row level security;`);
  const feitas = new Set((await raiz.esquema(nome).run('system', (q) => q('select nome from _migracoes'))).map((r) => r.nome));
  for (const arquivo of readdirSync(pasta).filter((f) => f.endsWith('.sql')).sort()) {
    if (feitas.has(arquivo)) continue;
    const sql = readFileSync(join(pasta, arquivo), 'utf8').replaceAll('__ORG__', nome);
    await raiz.script(`begin;\nset local search_path = ${nome}, pg_temp;\n${sql}\ninsert into _migracoes (nome) values ('${arquivo.replace(/'/g, '')}');\ncommit;`);
  }
}
