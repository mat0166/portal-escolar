/** Segredos das integrações: cifrados e sem acesso para nenhum perfil de usuário (só o servidor lê). */
import { cifrar, decifrar } from './crypto.ts';
import type { Query } from './db.ts';

export async function lerSegredo<T>(q: Query, chave: string, mestra: Buffer, dono: string): Promise<T | null> {
  const [r] = await q('select valor from segredos where chave = $1', [chave]);
  return r ? (JSON.parse(decifrar(Buffer.from(r.valor, 'base64'), mestra, `${dono}:${chave}`).toString()) as T) : null;
}
export async function gravarSegredo(q: Query, chave: string, valor: unknown, mestra: Buffer, dono: string) {
  const v = cifrar(Buffer.from(JSON.stringify(valor)), mestra, `${dono}:${chave}`).toString('base64');
  await q('insert into segredos (chave, valor) values ($1,$2) on conflict (chave) do update set valor = $2', [chave, v]);
}
export const apagarSegredo = (q: Query, chave: string) => q('delete from segredos where chave = $1', [chave]);
