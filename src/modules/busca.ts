/** Busca instantânea (JSON). Usa o mesmo RLS das telas. */
import { busca, como, rota, type Ctx, type Rota } from '../core/http.ts';
import type { Permissao } from '../core/permissions.ts';
import { soDigitos } from '../core/validate.ts';
import { nomeStatus } from '../core/format.ts';

const FONTES = {
  alunos: { permissao: 'alunos.ler' as Permissao, sql: `select id, nome, 'mat. ' || matricula || ' · ' || status as detalhe from alunos
    where excluido_em is null and (nome ilike $1 or matricula::text = $2 or ($3 <> '' and cpf like $3 || '%')) order by nome limit 10` },
  responsaveis: { permissao: 'cadastros.ler' as Permissao, sql: `select id, nome, coalesce(telefone, email, '') as detalhe from responsaveis
    where excluido_em is null and (nome ilike $1 or ($3 <> '' and cpf like $3 || '%')) and $2::text is not null order by nome limit 10` },
};

async function procurar(c: Ctx, fonte: keyof typeof FONTES) {
  c.app.limitador.consumir(`busca:${c.user!.id}`, 120, 60_000);
  const termo = busca(c, 'q');
  let linhas: { id: string; nome: string; detalhe: string }[] = [];
  if (termo.length >= 2) {
    const digitos = soDigitos(termo);
    linhas = await como(c, (q) => q(FONTES[fonte].sql, [`%${termo.replace(/[\\%_]/g, '\\$&')}%`, termo, digitos.length >= 6 ? digitos : '']));
  }
  return Response.json(linhas.map((l) => ({ id: l.id, texto: l.nome, detalhe: l.detalhe.replace(/· (\w+)$/, (_, s) => `· ${nomeStatus(s)}`) })));
}

export const rotasBusca: Rota[] = (Object.keys(FONTES) as (keyof typeof FONTES)[]).map((f) =>
  rota('GET', `/api/busca/${f}`, FONTES[f].permissao, (c) => procurar(c, f)));
