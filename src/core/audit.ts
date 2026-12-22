import type { Query } from './db.ts';
import type { Ctx } from './http.ts';

/** Registra quem fez o quê. Nunca coloque senha, CPF ou conteúdo de documento no detalhe. */
export async function auditar(q: Query, c: Ctx | null, acao: string, entidade?: string, id?: string | null, detalhe: object = {}, usuarioId?: string) {
  await q('select auditar($1, $2, $3, $4::jsonb, $5, $6::uuid)', [
    acao, entidade ?? null, id ?? null, JSON.stringify(detalhe), c?.ip ?? null, usuarioId ?? c?.user?.id ?? null,
  ]);
}
