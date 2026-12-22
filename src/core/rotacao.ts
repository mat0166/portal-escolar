/** Troca das chaves de criptografia. Pode ser interrompida e rodada de novo: o que já foi trocado é reconhecido. */
import { existsSync } from 'node:fs';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cifrar, decifrar } from './crypto.ts';
import type { Db, Query } from './db.ts';
import { derivar, esquemaDe } from './orgs.ts';

export type Chaves = { appKey: Buffer; fileKey: Buffer; backupKey: Buffer | null };
export type Novas = { appKey?: Buffer | null; fileKey?: Buffer | null; backupKey?: Buffer | null };

/** Abre com a chave antiga e devolve cifrado com a nova; null quando já está na nova. */
function recifrar(dados: Buffer, antiga: Buffer, nova: Buffer, contexto: string) {
  try {
    return cifrar(decifrar(dados, antiga, contexto), nova, contexto);
  } catch (e) {
    decifrar(dados, nova, contexto); // se também não abrir com a nova, é erro de verdade
    return null;
  }
}

async function recifrarArquivo(caminho: string, antiga: Buffer, nova: Buffer, contexto: string) {
  const novo = recifrar(await readFile(caminho), antiga, nova, contexto);
  if (!novo) return 0;
  await writeFile(`${caminho}.novo`, novo, { mode: 0o600 });
  await rename(`${caminho}.novo`, caminho);
  return 1;
}

async function recifrarSegredos(q: Query, antiga: Buffer, nova: Buffer, dono: string) {
  let n = 0;
  for (const s of await q('select chave, valor from segredos')) {
    const v = recifrar(Buffer.from(s.valor, 'base64'), antiga, nova, `${dono}:${s.chave}`);
    if (!v) continue;
    await q('update segredos set valor = $2 where chave = $1', [s.chave, v.toString('base64')]);
    n++;
  }
  return n;
}

export async function trocarChaves(raiz: Db, dataDir: string, atuais: Chaves, novas: Novas) {
  const conta = { documentos: 0, segredos: 0, backups: 0 };
  const plataforma = raiz.esquema('plataforma');
  const orgs = await plataforma.run('system', (q) => q('select id, slug, asaas_chave from organizacoes'));
  const listar = (pasta: string) => readdir(pasta).then((l) => l.filter((n) => !n.endsWith('.novo')), () => [] as string[]);

  if (novas.fileKey) {
    for (const o of orgs) {
      const [antiga, nova] = [derivar(atuais.fileKey, `arquivos:${o.id}`), derivar(novas.fileKey, `arquivos:${o.id}`)];
      for (const pasta of [join(dataDir, 'orgs', o.slug, 'arquivos'), join(dataDir, 'backups', 'arquivos', o.slug)])
        for (const id of await listar(pasta)) conta.documentos += await recifrarArquivo(join(pasta, id), antiga, nova, id);
    }
  }
  if (novas.appKey) {
    conta.segredos += await plataforma.run('system', (q) => recifrarSegredos(q, atuais.appKey, novas.appKey!, 'plataforma'));
    for (const o of orgs) {
      const [antiga, nova] = [derivar(atuais.appKey, `app:${o.id}`), derivar(novas.appKey, `app:${o.id}`)];
      if (o.asaas_chave) {
        const v = recifrar(Buffer.from(o.asaas_chave, 'base64'), antiga, nova, `asaas:${o.id}`);
        if (v) {
          await plataforma.run('system', (q) => q('update organizacoes set asaas_chave = $2 where id = $1', [o.id, v.toString('base64')]));
          conta.segredos++;
        }
      }
      conta.segredos += await raiz.esquema(esquemaDe(o.slug)).run('system', (q) => recifrarSegredos(q, antiga, nova, o.id));
    }
  }
  const backups = join(dataDir, 'backups');
  if (novas.backupKey && atuais.backupKey && existsSync(backups)) {
    for (const nome of (await listar(backups)).filter((n) => /^backup-.*\.bin$/.test(n)))
      conta.backups += await recifrarArquivo(join(backups, nome), atuais.backupKey, novas.backupKey, 'backup');
  }
  return conta;
}
