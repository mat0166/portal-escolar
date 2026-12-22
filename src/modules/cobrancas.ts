/** Regras de geração de cobranças, usadas pela matrícula e pelo financeiro. */
import type { Query } from '../core/db.ts';
import { competenciaBR, somarMeses } from '../core/format.ts';

export async function gerarParcelas(q: Query, o: { alunoId: string; inicio: string; parcelas: number; dia: number; valor: number; descricao: string; por: string }) {
  let criadas = 0;
  for (let i = 0; i < o.parcelas; i++) {
    const comp = somarMeses(o.inicio, i);
    const r = await q(
      `insert into cobrancas (aluno_id, competencia, descricao, valor_centavos, vencimento, criado_por)
       values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning id`,
      [o.alunoId, comp, `${o.descricao} ${competenciaBR(comp)}`, o.valor, `${comp}-${String(o.dia).padStart(2, '0')}`, o.por],
    );
    criadas += r.length;
  }
  return criadas;
}

/** Mensalidades da competência para as matrículas ativas. Repetir não duplica. */
export async function gerarMensalidades(q: Query, o: { comp: string; dia: number; turma?: string | null; por?: string | null; status?: 'aberta' | 'rascunho' }) {
  return (await q(`insert into cobrancas (aluno_id, competencia, descricao, valor_centavos, vencimento, criado_por, status)
      select m.aluno_id, $1, 'Mensalidade ' || c.nome || ' ' || $2, round(c.mensalidade_centavos * (10000 - m.desconto_bp) / 10000.0)::int, $3::date, $4::uuid, $6
        from matriculas m join turmas t on t.id = m.turma_id join cursos c on c.id = t.curso_id join alunos a on a.id = m.aluno_id
       where m.status = 'ativa' and a.excluido_em is null and ($5::uuid is null or t.id = $5)
         and round(c.mensalidade_centavos * (10000 - m.desconto_bp) / 10000.0) > 0
      on conflict do nothing returning 1`,
    [o.comp, competenciaBR(o.comp), `${o.comp}-${String(o.dia).padStart(2, '0')}`, o.por ?? null, o.turma ?? null, o.status ?? 'aberta'])).length;
}

/** Faturas das empresas: aprendizes ativos na competência × valor por aprendiz. */
export async function gerarFaturasEmpresas(q: Query, o: { comp: string; por?: string | null; status?: 'aberta' | 'rascunho' }) {
  return (await q(`insert into cobrancas (empresa_id, competencia, descricao, valor_centavos, vencimento, criado_por, status)
      select e.id, $1, 'Aprendizes ' || $2, e.valor_aprendiz_centavos * count(k.id)::int, ($1 || '-' || lpad(e.dia_vencimento::text, 2, '0'))::date, $3::uuid, $4
        from empresas e join contratos_aprendizagem k on k.empresa_id = e.id and k.status = 'ativo' and k.excluido_em is null
         and to_char(k.inicio, 'YYYY-MM') <= $1 and to_char(k.fim, 'YYYY-MM') >= $1
       where e.excluido_em is null and e.status = 'ativa' and e.valor_aprendiz_centavos > 0 group by e.id
      on conflict do nothing returning 1`, [o.comp, competenciaBR(o.comp), o.por ?? null, o.status ?? 'aberta'])).length;
}
