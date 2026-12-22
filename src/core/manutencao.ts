/** Backup cifrado, cópia para fora, teste de restauração, descarte de dados vencidos e as tarefas de hora em hora. */
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { alertar } from './alertas.ts';
import { rodarEscola } from './automacoes.ts';
import { cifrar, decifrar } from './crypto.ts';
import { abrirDb, migrar, type Db, type Query } from './db.ts';
import { rodarFaturamento } from './faturamento.ts';
import type { App } from './http.ts';
import { contextoOrg, esquemaDe, listarOrgs, SLUG } from './orgs.ts';

// a ordem respeita as chaves estrangeiras
export const PLATAFORMA = ['configuracoes', 'usuarios', 'consentimentos', 'auditoria', 'planos', 'organizacoes', 'logos', 'faturas', 'avisos_gerais', 'segredos', 'alertas'];
export const ESCOLA = [
  'configuracoes', 'empresas', 'usuarios', 'responsaveis', 'alunos', 'aluno_responsaveis', 'professores', 'cursos', 'disciplinas', 'turmas',
  'turma_disciplinas', 'matriculas', 'aulas', 'presencas', 'avaliacoes', 'notas', 'contratos_aprendizagem', 'comunicados', 'arquivos',
  'tipos_documento', 'documentos', 'modelos_contrato', 'contratos', 'acordos', 'cobrancas', 'solicitacoes', 'pedidos_lgpd', 'consentimentos',
  'historico_escolar', 'importacoes', 'fila_documentos', 'mensagens', 'automacoes', 'segredos', 'alertas', 'auditoria', 'webhook_eventos',
];

const slugs = async (raiz: Db) =>
  (await raiz.esquema('plataforma').run('system', (q) => q('select slug from organizacoes order by slug'))).map((r) => r.slug as string);
const pastaDe = (dataDir: string, slug: string) => join(dataDir, 'orgs', slug, 'arquivos');
const existe = (p: string) => stat(p).then(() => true, () => false);

async function exportar(q: Query, tabelas: string[]) {
  const out: Record<string, unknown[]> = {};
  for (const t of tabelas) out[t] = (await q(`select coalesce(json_agg(x), '[]'::json) as linhas from ${t} x`))[0]!.linhas;
  return out;
}

/** O banco vai num arquivo cifrado por dia. Os documentos (já cifrados) são copiados só uma vez cada. */
export async function fazerBackup(raiz: Db, dataDir: string, chave: Buffer, destino: string) {
  const plataforma = await raiz.esquema('plataforma').run('system', (q) => exportar(q, PLATAFORMA));
  const escolas: Record<string, Record<string, unknown[]>> = {};
  const manifesto: string[] = [];
  for (const slug of await slugs(raiz)) {
    escolas[slug] = await raiz.esquema(esquemaDe(slug)).run('system', (q) => exportar(q, ESCOLA));
    await mkdir(join(destino, 'arquivos', slug), { recursive: true });
    for (const nome of await readdir(pastaDe(dataDir, slug)).catch(() => [] as string[])) {
      const copia = join(destino, 'arquivos', slug, nome);
      if (!(await existe(copia))) await copyFile(join(pastaDe(dataDir, slug), nome), copia);
      manifesto.push(`${slug}/${nome}`);
    }
  }
  await mkdir(destino, { recursive: true });
  const arquivo = join(destino, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.bin`);
  await writeFile(arquivo, cifrar(gzipSync(JSON.stringify({ versao: 3, plataforma, escolas, manifesto })), chave, 'backup'), { mode: 0o600 });
  return arquivo;
}

async function abrirBackup(arquivo: string, chave: Buffer) {
  return JSON.parse(gunzipSync(decifrar(await readFile(arquivo), chave, 'backup')).toString()) as {
    plataforma: Record<string, unknown[]>; escolas: Record<string, Record<string, unknown[]>>; manifesto: string[];
  };
}

async function importar(q: Query, tabelas: string[], dados: Record<string, unknown[]>) {
  await q("select set_config('app.restaurando', 'on', true)");
  for (const t of ['configuracoes', 'tipos_documento', 'planos']) if (tabelas.includes(t)) await q(`delete from ${t}`);
  for (const t of tabelas) {
    if (dados[t]?.length) await q(`insert into ${t} select * from json_populate_recordset(null::${t}, $1::json)`, [JSON.stringify(dados[t])]);
  }
  const series = tabelas.includes('alunos')
    ? [['alunos', 'matricula'], ['cobrancas', 'numero'], ['auditoria', 'id'], ['consentimentos', 'id'], ['automacoes', 'id'], ['alertas', 'id']]
    : [['auditoria', 'id'], ['consentimentos', 'id'], ['avisos_gerais', 'id'], ['alertas', 'id']];
  for (const [t, col] of series) await q(`select setval(pg_get_serial_sequence('${t}', '${col}'), coalesce((select max(${col}) from ${t}), 0) + 1, false)`);
}

/** Restaura em um banco vazio. A pasta "arquivos" precisa estar ao lado do arquivo de backup. */
export async function restaurar(raiz: Db, dataDir: string, chave: Buffer, arquivo: string, opts: { semArquivos?: boolean } = {}) {
  const b = await abrirBackup(arquivo, chave);
  await migrar(raiz, 'plataforma', 'plataforma');
  await raiz.esquema('plataforma').run('system', async (q) => {
    if ((await q('select 1 from usuarios limit 1')).length || (await q('select 1 from organizacoes limit 1')).length)
      throw new Error('O banco de destino não está vazio.');
    await importar(q, PLATAFORMA, b.plataforma);
  });
  for (const [slug, dados] of Object.entries(b.escolas)) {
    if (!SLUG.test(slug)) throw new Error('Backup inválido.');
    await migrar(raiz, esquemaDe(slug), 'org');
    await raiz.esquema(esquemaDe(slug)).run('system', (q) => importar(q, ESCOLA, dados));
  }
  for (const caminho of b.manifesto) {
    const [slug, nome] = caminho.split('/');
    if (!slug || !SLUG.test(slug) || !/^[0-9a-f-]{36}$/.test(nome ?? '')) continue;
    const origem = join(dirname(arquivo), 'arquivos', slug, nome!);
    if (opts.semArquivos) {
      if (!(await existe(origem))) throw new Error('Falta um documento na cópia de segurança.');
      continue;
    }
    await mkdir(pastaDe(dataDir, slug), { recursive: true });
    await copyFile(origem, join(pastaDe(dataDir, slug), nome!));
  }
  return { escolas: Object.keys(b.escolas).length, documentos: b.manifesto.length };
}

/** Restaura num banco descartável, em memória, para provar que o backup abre. */
export async function testarRestauracao(chave: Buffer, arquivo: string) {
  const db = await abrirDb({ databaseUrl: null, dataDir: null });
  const pasta = await mkdtemp(join(tmpdir(), 'teste-backup-'));
  try {
    return await restaurar(db, pasta, chave, arquivo, { semArquivos: true });
  } finally {
    await db.close();
    await rm(pasta, { recursive: true, force: true });
  }
}

/** Envia o backup e os documentos novos para fora do servidor. */
export async function enviarCopia(destino: string, arquivo: string, o: { pasta?: string | null; url?: string | null }, enviar: typeof fetch = fetch) {
  if (!o.pasta && !o.url) return 0;
  const lista = join(destino, 'enviados.txt');
  const jaFoi = new Set((await readFile(lista, 'utf8').catch(() => '')).split('\n'));
  const itens: [string, string][] = [[arquivo.split(/[\\/]/).pop()!, arquivo]];
  for (const slug of await readdir(join(destino, 'arquivos')).catch(() => [] as string[]))
    for (const nome of await readdir(join(destino, 'arquivos', slug))) itens.push([`arquivos/${slug}/${nome}`, join(destino, 'arquivos', slug, nome)]);
  let n = 0;
  for (const [nome, caminho] of itens) {
    if (jaFoi.has(nome)) continue;
    if (o.pasta) {
      await mkdir(dirname(join(o.pasta, nome)), { recursive: true });
      await copyFile(caminho, join(o.pasta, nome));
    }
    if (o.url) {
      const r = await enviar(new URL(nome, o.url.endsWith('/') ? o.url : `${o.url}/`), { method: 'PUT', body: new Uint8Array(await readFile(caminho)), redirect: 'error', signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`o destino da cópia respondeu ${r.status}`);
    }
    await appendFile(lista, `${nome}\n`);
    n++;
  }
  return n;
}

/** Mantém 14 dias de backups; documentos apagados do sistema saem da cópia 15 dias depois (LGPD). */
async function podar(dataDir: string, destino: string) {
  const velhos = (await readdir(destino)).filter((f) => f.startsWith('backup-')).sort();
  for (const v of velhos.slice(0, Math.max(0, velhos.length - 14))) await rm(join(destino, v), { force: true });
  const marcas = join(destino, 'apagados.json');
  const desde: Record<string, number> = JSON.parse(await readFile(marcas, 'utf8').catch(() => '{}'));
  for (const slug of await readdir(join(destino, 'arquivos')).catch(() => [] as string[])) {
    for (const nome of await readdir(join(destino, 'arquivos', slug))) {
      const k = `${slug}/${nome}`;
      if (await existe(join(pastaDe(dataDir, slug), nome))) delete desde[k];
      else if (Date.now() - (desde[k] ??= Date.now()) > 15 * 86_400_000) {
        await rm(join(destino, 'arquivos', slug, nome), { force: true });
        delete desde[k];
      }
    }
  }
  await writeFile(marcas, JSON.stringify(desde));
}

/** Prazos de guarda. */
export async function descartarVencidos(raiz: Db) {
  const limpar = (esquema: string, escola: boolean) =>
    raiz.esquema(esquema).run('system', async (q) => {
      await q("delete from sessoes where criada_em < now() - interval '1 day'");
      await q("delete from convites where expira_em < now() - interval '7 days'");
      await q("delete from dispositivos where visto_em < now() - interval '1 year'");
      await q("delete from alertas where em < now() - interval '1 year'");
      if (escola) {
        await q("delete from webhook_eventos where recebido_em < now() - interval '90 days'");
        await q("delete from mensagens where criada_em < now() - interval '1 year'");
        // planilha enviada e não confirmada tem dados pessoais: não fica guardada
        await q("update importacoes set linhas = null, status = 'desfeita' where status = 'analise' and criado_em < now() - interval '2 days'");
      }
      await q("select set_config('app.retencao', 'on', true)");
      await q("delete from auditoria where em < now() - interval '5 years'");
    });
  await limpar('plataforma', false);
  for (const slug of await slugs(raiz)) await limpar(esquemaDe(slug), true);
}

export async function manutencaoDiaria(app: App) {
  await descartarVencidos(app.raiz);
  const { backupKey, dataDir } = app.config;
  if (!backupKey) return;
  const destino = join(dataDir, 'backups');
  const feitos = (await readdir(destino).catch(() => [] as string[])).filter((f) => f.startsWith('backup-')).sort();
  if (feitos.some((f) => f.includes(new Date().toISOString().slice(0, 10)))) return;
  const arquivo = await fazerBackup(app.raiz, dataDir, backupKey, destino);
  await podar(dataDir, destino);
  await enviarCopia(destino, arquivo, { pasta: app.config.backupCopiaPasta, url: app.config.backupCopiaUrl });
  const marca = join(destino, 'ultimo-teste.txt');
  const mes = new Date().toISOString().slice(0, 7);
  if ((await readFile(marca, 'utf8').catch(() => '')) !== mes) {
    await testarRestauracao(backupKey, arquivo);
    await writeFile(marca, mes);
  }
}

/** Faturamento da plataforma e automações de cada escola. */
export async function rodadaHoraria(app: App) {
  await rodarFaturamento(app);
  for (const o of await listarOrgs(app)) {
    try {
      await rodarEscola(contextoOrg(app, o));
    } catch (e: any) {
      console.error(`[automacoes] ${o.slug}: ${e?.message ?? e}`);
    }
  }
}

export function agendarManutencao(app: App) {
  let ocupado = false;
  const rodar = async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      await rodadaHoraria(app);
      try {
        await manutencaoDiaria(app);
      } catch (e: any) {
        console.error('[backup]', e?.message ?? e);
        await app.raiz.esquema('plataforma').run('system', (q) => alertar(app, q, 'backup', 'O backup, a cópia externa ou o teste de restauração falhou. Veja o registro do servidor.'));
      }
    } catch (e: any) {
      console.error('[manutencao]', e?.message ?? e);
    } finally {
      ocupado = false;
    }
  };
  setTimeout(rodar, 15_000).unref();
  setInterval(rodar, 3_600_000).unref();
}
