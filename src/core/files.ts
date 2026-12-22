import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { verificarVirus } from '../integrations/antivirus.ts';
import { cifrar, decifrar, sha256 } from './crypto.ts';
import type { Query, Row } from './db.ts';
import { Erro, type App, type Ctx } from './http.ts';

export const MAX_ARQUIVO = 10 * 1024 * 1024;

/** O tipo é decidido pelos primeiros bytes, nunca pelo nome ou pelo que o navegador diz. */
function detectar(b: Buffer): { mime: string; ext: string } | null {
  if (b.subarray(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  return null;
}

/** Remove EXIF/XMP de fotos (localização GPS, modelo do celular...). */
export function limparJpeg(b: Buffer): Buffer {
  const partes: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marca = b[i + 1]!;
    if (marca === 0xda) break; // daqui em diante é a imagem
    const fim = i + 2 + b.readUInt16BE(i + 2);
    if (marca !== 0xe1) partes.push(b.subarray(i, fim));
    i = fim;
  }
  partes.push(b.subarray(i));
  return Buffer.concat(partes);
}

export type ArquivoRecebido = { nome: string; mime: string; dados: Buffer };

export async function receberArquivo(c: Ctx, nomeCampo: string): Promise<ArquivoRecebido> {
  const f = c.form?.get(nomeCampo);
  if (!f || typeof f === 'string' || f.size === 0) throw new Erro(400, 'Escolha um arquivo.');
  return tratarArquivo(c, f);
}

/** Confere tipo, tamanho e vírus de um arquivo recebido. */
export async function tratarArquivo(c: Ctx, f: File): Promise<ArquivoRecebido> {
  if (f.size > MAX_ARQUIVO) throw new Erro(413, 'O arquivo passa de 10 MB.');
  let dados: Buffer = Buffer.from(await f.arrayBuffer());
  const tipo = detectar(dados);
  if (!tipo) throw new Erro(400, 'Só aceitamos PDF, PNG ou JPG.');
  if (tipo.ext === 'jpg') dados = limparJpeg(dados);
  const av = c.app.config.clamav;
  if (av) {
    const r = await verificarVirus(dados, av.host, av.porta);
    if (r === 'infectado') throw new Erro(400, 'O antivírus bloqueou este arquivo.');
    if (r === 'indisponivel') throw new Erro(503, 'Antivírus indisponível. Tente novamente em instantes.');
  }
  const base = (f.name || 'arquivo').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 80) || 'arquivo';
  return { nome: `${base}.${tipo.ext}`, mime: tipo.mime, dados };
}

const pasta = (app: App) => join(app.config.dataDir, 'arquivos');

export async function gravarArquivo(q: Query, c: Ctx, a: ArquivoRecebido): Promise<string> {
  const id = randomUUID();
  await q('insert into arquivos (id, nome, mime, tamanho, sha256, enviado_por) values ($1,$2,$3,$4,$5,$6)', [
    id, a.nome, a.mime, a.dados.length, sha256(a.dados), c.user!.id,
  ]);
  await mkdir(pasta(c.app), { recursive: true });
  await writeFile(join(pasta(c.app), id), cifrar(a.dados, c.app.config.fileKey, id), { mode: 0o600 });
  return id;
}

export async function lerArquivo(app: App, row: Row): Promise<Buffer> {
  const dados = decifrar(await readFile(join(pasta(app), row.id)), app.config.fileKey, row.id);
  if (sha256(dados) !== row.sha256) throw new Erro(500, 'Arquivo corrompido.');
  return dados;
}

export const apagarArquivo = (app: App, id: string) => rm(join(pasta(app), id), { force: true });

export function respostaArquivo(row: Row, dados: Buffer) {
  return new Response(new Uint8Array(dados), {
    headers: {
      'content-type': row.mime,
      'content-disposition': `attachment; filename="documento.${row.nome.split('.').pop()}"; filename*=UTF-8''${encodeURIComponent(row.nome)}`,
      'content-security-policy': "sandbox; default-src 'none'",
    },
  });
}
