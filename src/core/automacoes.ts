/** Tarefas que rodam sozinhas em cada escola. Todas podem rodar de novo sem repetir nada. */
import { gerarFaturasEmpresas, gerarMensalidades } from '../modules/cobrancas.ts';
import { alertar } from './alertas.ts';
import type { Query, Row } from './db.ts';
import { competenciaBR, dataBR, hoje, moeda, somarDias, somarMeses } from './format.ts';
import type { App } from './http.ts';
import { avisar, entregar, type Envio, type Pessoa } from './mensagens.ts';
import { enderecoDe } from './orgs.ts';

/** Executa uma vez por "chave" (mês, semana...). Falha fica registrada, avisa e é tentada de novo. */
async function tarefa(app: App, chave: string, nome: string, fn: (q: Query) => Promise<string>) {
  const feita = await app.db.run('system', (q) => q('select 1 from automacoes where chave = $1 and ok', [chave]));
  if (feita.length) return;
  const anotar = (q: Query, ok: boolean, detalhe: string) =>
    q(`insert into automacoes (chave, nome, ok, detalhe) values ($1,$2,$3,$4)
       on conflict (chave) do update set ok = $3, detalhe = $4, em = now()`, [chave, nome, ok, detalhe]);
  try {
    await app.db.run('system', async (q) => anotar(q, true, await fn(q)));
  } catch (e: any) {
    console.error(`[automacao] ${nome}: ${e?.code ?? ''} ${e?.message ?? e}`);
    await app.db.run('system', async (q) => {
      if (!(await q('select 1 from automacoes where chave = $1', [chave])).length) await alertar(app, q, 'automacao', `"${nome}" falhou. Será tentada de novo.`);
      await anotar(q, false, 'Falhou. Será tentada de novo na próxima hora.');
    });
  }
}

/** Quem recebe o que é sobre um aluno: o responsável financeiro; sem responsável, o próprio aluno. */
async function contato(q: Query, alunoId: string): Promise<Pessoa | undefined> {
  const [r] = await q(`select r.nome, r.email, r.telefone, r.usuario_id from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id
      where ar.aluno_id = $1 and r.excluido_em is null order by ar.financeiro desc limit 1`, [alunoId]);
  if (r) return r as Pessoa;
  const [a] = await q('select nome, email, telefone, usuario_id from alunos where id = $1 and excluido_em is null', [alunoId]);
  return a as Pessoa | undefined;
}

export async function lembretes(app: App, q: Query, cfg: Row, h: string, link: string) {
  let n = 0;
  const cobrancas = await q(`select id, descricao, valor_centavos, vencimento, aluno_id, empresa_id from cobrancas
      where status = 'aberta' and ((vencimento >= $1 and vencimento <= $2) or (vencimento <= $3 and vencimento >= $4))`,
    [h, somarDias(h, cfg.dias_antes), somarDias(h, -cfg.dias_depois), somarDias(h, -cfg.dias_depois - 30)]);
  for (const k of cobrancas) {
    const p = k.aluno_id ? await contato(q, k.aluno_id)
      : (await q('select coalesce(contato_nome, razao_social) as nome, email, telefone from empresas where id = $1', [k.empresa_id]))[0] as Pessoa | undefined;
    if (!p) continue;
    const vencida = k.vencimento < h;
    n += await avisar(q, cfg, p, vencida ? 'Pagamento em atraso' : 'Lembrete de vencimento',
      `${cfg.nome_instituicao}: ${k.descricao}, ${moeda(k.valor_centavos)}, ${vencida ? 'venceu' : 'vence'} em ${dataBR(k.vencimento)}. Veja no portal: ${link} . Se já pagou, desconsidere.`,
      `${vencida ? 'depois' : 'antes'}:${k.id}`);
  }
  return n;
}

export async function rodarEscola(app: App, envio: Envio = {}, h = hoje()) {
  const org = app.org!;
  if (org.status !== 'ativa' || org.bloqueio === 'consulta' || org.bloqueio === 'suspensa') return;
  const tem = (m: string) => org.modulos.includes(m);
  const [cfg] = await app.db.run('system', (q) => q('select * from configuracoes'));
  const comp = h.slice(0, 7), dia = Number(h.slice(8, 10));
  const link = new URL(`/entrar?e=${org.slug}`, enderecoDe(app.config, org.dominio)).href;
  const avisa = cfg!.canal_email || cfg!.canal_whatsapp;

  if (tem('financeiro') && cfg!.geracao_mensalidades !== 'desligada' && dia >= cfg!.dia_geracao) {
    await tarefa(app, `mensalidades:${comp}`, `Mensalidades de ${competenciaBR(comp)}`, async (q) => {
      const status = cfg!.geracao_mensalidades === 'conferir' ? 'rascunho' : 'aberta';
      const alunos = await gerarMensalidades(q, { comp, dia: cfg!.dia_vencimento, status });
      const empresas = tem('empresas') ? await gerarFaturasEmpresas(q, { comp, status }) : 0;
      return `${alunos} mensalidade(s) e ${empresas} fatura(s)${status === 'rascunho' ? ', aguardando sua conferência' : ''}.`;
    });
  }
  if (avisa && tem('financeiro') && cfg!.lembretes)
    await tarefa(app, `lembretes:${h}`, `Lembretes de ${dataBR(h)}`, async (q) => `${await lembretes(app, q, cfg!, h, link)} mensagem(ns) na fila.`);
  if (avisa && tem('documentos') && cfg!.avisar_documentos) {
    await tarefa(app, `documentos:${comp}`, `Documentos faltando em ${competenciaBR(comp)}`, async (q) => {
      let n = 0;
      const faltas = await q(`select a.id, a.nome, string_agg(t.nome, ', ' order by t.nome) as docs from alunos a cross join tipos_documento t
          where a.excluido_em is null and a.status in ('pre','ativo') and t.obrigatorio
            and not exists (select 1 from documentos d where d.aluno_id = a.id and d.tipo_id = t.id and d.status <> 'recusado' and d.excluido_em is null)
          group by a.id`);
      for (const f of faltas) {
        const p = await contato(q, f.id);
        if (p) n += await avisar(q, cfg!, p, 'Documentos pendentes', `${cfg!.nome_instituicao}: faltam documentos de ${f.nome}: ${f.docs}. Envie pelo portal: ${link}`, `docs:${f.id}:${comp}`);
      }
      return `${n} mensagem(ns) na fila.`;
    });
  }
  if (avisa && tem('contratos') && cfg!.avisar_contratos) {
    await tarefa(app, `contratos:${h}`, `Contratos sem aceite em ${dataBR(h)}`, async (q) => {
      let n = 0;
      for (const k of await q("select id, titulo, aluno_id from contratos where status = 'pendente' and criado_em < now() - interval '3 days'")) {
        const p = await contato(q, k.aluno_id);
        if (p) n += await avisar(q, cfg!, p, 'Contrato aguardando aceite', `${cfg!.nome_instituicao}: o documento "${k.titulo}" aguarda o seu aceite no portal: ${link}`, `contrato:${k.id}:${comp}`);
      }
      return `${n} mensagem(ns) na fila.`;
    });
  }
  if (cfg!.relatorio_mensal && cfg!.canal_email) {
    const anterior = somarMeses(comp, -1);
    await tarefa(app, `relatorio:${anterior}`, `Relatório de ${competenciaBR(anterior)}`, async (q) => {
      const [r] = await q(`select
          coalesce(sum(valor_pago_centavos) filter (where status='paga' and to_char(pago_em,'YYYY-MM') = $1),0)::bigint as recebido,
          coalesce(sum(valor_centavos) filter (where status='aberta' and vencimento < $2),0)::bigint as vencido,
          count(*) filter (where status='aberta' and vencimento < $2) as vencidas from cobrancas`, [anterior, h]);
      const [a] = await q("select count(*) filter (where status='ativo') as ativos, count(*) filter (where to_char(criado_em,'YYYY-MM') = $1) as novos from alunos where excluido_em is null", [anterior]);
      let n = 0;
      for (const adm of await q("select nome, email from usuarios where papel = 'admin' and ativo and email not like '%.invalid'"))
        n += await avisar(q, { ...cfg!, canal_whatsapp: false }, adm as Pessoa, `Relatório de ${competenciaBR(anterior)}`,
          `${cfg!.nome_instituicao} em ${competenciaBR(anterior)}:\nRecebido: ${moeda(r!.recebido)}\nVencido em aberto hoje: ${moeda(r!.vencido)} (${r!.vencidas} cobrança(s))\nAlunos ativos: ${a!.ativos}\nCadastros novos no mês: ${a!.novos}`,
          `relatorio:${anterior}:${adm.email}`);
      return `${n} e-mail(s) na fila.`;
    });
  }
  // o que passou uma semana sem caber no teto diário perde o sentido
  await app.db.run('system', (q) => q("update mensagens set status = 'falhou', erro = 'expirada (teto diário)' where status = 'pendente' and criada_em < now() - interval '7 days'"));
  const r = await entregar(app, envio);
  if (r.enviadas || r.falhas)
    await app.db.run('system', (q) => q('insert into automacoes (nome, ok, detalhe) values ($1,$2,$3)', ['Envio de mensagens', !r.falhas, `${r.enviadas} enviada(s), ${r.falhas} falha(s).`]));
}
