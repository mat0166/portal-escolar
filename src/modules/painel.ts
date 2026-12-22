import type { Query } from '../core/db.ts';
import { competenciaBR, cpfMascarado, dataBR, diasEntre, encargos, hoje, moeda, somarDias, somarMeses } from '../core/format.ts';
import { html, Html } from '../core/html.ts';
import { busca, como, naoEncontrado, redirecionar, rota, type Ctx, type Rota } from '../core/http.ts';
import { pode, type Permissao } from '../core/permissions.ts';
import { data, UUID } from '../core/validate.ts';
import { barras, colunas } from '../ui/charts.ts';
import { liberado } from '../core/modulos.ts';
import { celulaCsv, montarCsv } from '../core/planilha.ts';
import { cartao, link, numero, seloCobranca, tabela } from '../ui/components.ts';
import { icone } from '../ui/icons.ts';
import { pagina } from '../ui/layout.ts';

const curto = (v: number) => (v >= 100_000 ? `R$ ${Math.round(v / 10_000) / 10} mil` : `R$ ${Math.round(v / 100)}`);
const um = async (q: Query, sql: string, p: unknown[] = []) => Number((await q(sql, p))[0]?.n ?? 0);

/** Alunos ativos sem algum documento obrigatório aprovado. */
const SQL_PENDENTES = `select a.id, a.nome, a.matricula, string_agg(t.nome, ', ' order by t.nome) as faltando
  from alunos a cross join tipos_documento t
 where a.excluido_em is null and a.status in ('pre','ativo') and t.obrigatorio
   and not exists (select 1 from documentos d where d.aluno_id = a.id and d.tipo_id = t.id and d.status = 'aprovado' and d.excluido_em is null)
 group by a.id order by a.nome`;

async function painel(c: Ctx) {
  const papel = c.user!.papel;
  if (!pode(papel, 'dashboard')) return redirecionar(pode(papel, 'portal') ? '/portal' : '/diario');
  const h = hoje();
  const meses = Array.from({ length: 6 }, (_, i) => somarMeses(h.slice(0, 7), i - 5));
  const d = await como(c, async (q) => {
    const k = (await q(`select
        coalesce(sum(valor_pago_centavos) filter (where status='paga' and to_char(pago_em,'YYYY-MM') = $2),0)::bigint as recebido_mes,
        coalesce(sum(valor_centavos) filter (where status='aberta' and vencimento >= $1 and vencimento <= $3),0)::bigint as a_vencer,
        coalesce(sum(valor_centavos) filter (where status='aberta' and vencimento < $1),0)::bigint as vencido,
        count(*) filter (where status='aberta' and vencimento < $1) as n_vencidas,
        coalesce(sum(valor_centavos) filter (where status in ('aberta','paga') and vencimento < $1),0)::bigint as ja_venceu,
        count(*) filter (where status='aberta' and vencimento >= $1 and vencimento <= $4) as n_semana
      from cobrancas`, [h, h.slice(0, 7), somarDias(h, 30), somarDias(h, 7)]))[0]!;
    const serie = await q(`select to_char(vencimento,'YYYY-MM') as mes,
        coalesce(sum(valor_centavos) filter (where status='paga'),0)::bigint as pago,
        coalesce(sum(valor_centavos) filter (where status='aberta'),0)::bigint as aberto
      from cobrancas where status in ('aberta','paga') and to_char(vencimento,'YYYY-MM') between $1 and $2 group by 1`, [meses[0], meses[5]]);
    const faixas = (await q(`select
        coalesce(sum(valor_centavos) filter (where $1::date - vencimento between 1 and 30),0)::bigint as a,
        coalesce(sum(valor_centavos) filter (where $1::date - vencimento between 31 and 60),0)::bigint as b,
        coalesce(sum(valor_centavos) filter (where $1::date - vencimento between 61 and 90),0)::bigint as c,
        coalesce(sum(valor_centavos) filter (where $1::date - vencimento > 90),0)::bigint as d
      from cobrancas where status='aberta' and vencimento < $1`, [h]))[0]!;
    const porCurso = await q(`select c.nome, count(distinct m.aluno_id) as n from matriculas m join turmas t on t.id=m.turma_id join cursos c on c.id=t.curso_id
        join alunos a on a.id=m.aluno_id where m.status='ativa' and a.excluido_em is null group by c.nome order by n desc limit 8`);
    const alertas: { texto: string; n: number; href: string; p: Permissao }[] = [
      { texto: 'Cobranças vencidas', n: k.n_vencidas, href: '/financeiro?status=vencida', p: 'financeiro.ler' },
      { texto: 'Cobranças que vencem em 7 dias', n: k.n_semana, href: '/financeiro?status=aberta', p: 'financeiro.ler' },
      { texto: 'Documentos aguardando análise', n: await um(q, "select count(*) as n from documentos where status='pendente' and excluido_em is null"), href: '/documentos?status=pendente', p: 'documentos' },
      { texto: 'Alunos com documentos obrigatórios faltando', n: (await um(q, `select count(*) as n from (${SQL_PENDENTES}) z`)), href: '/relatorios/documentos', p: 'documentos' },
      { texto: 'Contratos aguardando aceite', n: await um(q, "select count(*) as n from contratos where status='pendente'"), href: '/contratos', p: 'contratos' },
      { texto: 'Solicitações em aberto', n: await um(q, "select count(*) as n from solicitacoes where status in ('aberta','em_analise')"), href: '/solicitacoes', p: 'solicitacoes' },
      { texto: 'Pedidos LGPD em aberto', n: await um(q, "select count(*) as n from pedidos_lgpd where status='aberto'"), href: '/lgpd', p: 'lgpd' },
      { texto: 'Contratos de aprendizagem que terminam em 30 dias', n: await um(q, "select count(*) as n from contratos_aprendizagem where status='ativo' and excluido_em is null and fim <= $1", [somarDias(h, 30)]), href: '/estagios', p: 'cadastros.ler' },
      { texto: 'Alunos abaixo da frequência mínima (90 dias)', n: await um(q, `select count(*) as n from (select p.aluno_id from presencas p join aulas x on x.id=p.aula_id where x.data >= $1
          group by p.aluno_id having 100.0 * count(*) filter (where p.situacao <> 'falta') / count(*) < (select frequencia_minima from configuracoes)) z`, [somarDias(h, -90)]), href: '/relatorios/frequencia', p: 'relatorios' },
    ];
    return { k, serie, faixas, porCurso, alertas, ativos: await um(q, "select count(*) as n from alunos where status='ativo' and excluido_em is null") };
  });
  // monitoramento: visível só para o administrador
  const falhas = pode(papel, 'auditoria')
    ? Number((await c.app.db.run('system', (q) => q("select count(*) as n from auditoria where acao in ('login.falha','acesso.negado') and em > now() - interval '24 hours'")))[0]!.n)
    : 0;
  const porMes = new Map(d.serie.map((s) => [s.mes, s]));
  const org = c.app.org;
  const alertas = d.alertas.filter((a) => a.n > 0 && pode(papel, a.p) && liberado(org, a.href.split('?')[0]!));
  const fin = !!org?.modulos.includes('financeiro');
  const extra = await c.app.db.run('system', async (q) => ({
    rascunhos: await um(q, "select count(*) as n from cobrancas where status='rascunho'"),
    seguranca: pode(papel, 'auditoria') ? await um(q, 'select count(*) as n from alertas where not lido') : 0,
    passos: pode(papel, 'configuracoes') ? (await q(`select i.cnpj is not null as dados,
        exists(select 1 from turmas where excluido_em is null) as turmas,
        exists(select 1 from alunos where excluido_em is null) as alunos,
        (select count(*) from usuarios where papel in ('admin','secretaria','financeiro') and email not like '%.invalid') > 1 as equipe,
        i.canal_email or i.canal_whatsapp or i.geracao_mensalidades <> 'desligada' as automacoes
      from configuracoes i`))[0]! : null,
  }));
  const avisosGerais = await c.app.raiz.esquema('plataforma').run('system', (q) => q('select titulo, corpo from avisos_gerais where ate >= $1 order by id desc limit 3', [h]));
  if (extra.rascunhos && fin && pode(papel, 'financeiro.editar')) alertas.unshift({ texto: 'Cobranças aguardando sua conferência', n: extra.rascunhos, href: '/financeiro?status=rascunho', p: 'financeiro.editar' });
  if (extra.seguranca) alertas.unshift({ texto: 'Alertas de segurança novos', n: extra.seguranca, href: '/alertas', p: 'auditoria' });
  const passos = !extra.passos ? [] : ([
    ['dados', 'Complete os dados da escola', '/configuracoes'],
    ['turmas', 'Cadastre cursos e turmas', '/turmas'],
    ['alunos', 'Cadastre ou importe os alunos', '/importar'],
    ['equipe', 'Convide a sua equipe', '/usuarios'],
    ['automacoes', 'Ligue os avisos e automações', '/automacoes'],
  ] as const).filter(([, , href]) => liberado(org, href)).map(([chave, texto, href]) => ({ feito: !!extra.passos![chave], texto, href }));
  if (falhas > 20) alertas.unshift({ texto: 'Muitas tentativas de acesso negadas nas últimas 24h', n: falhas, href: '/auditoria?acao=login.falha', p: 'auditoria' });
  const inad = d.k.ja_venceu ? (100 * d.k.vencido) / d.k.ja_venceu : 0;
  const atalhos = ([
    ['/matriculas/nova', 'Nova matrícula', 'matricula', 'academico'], ['/alunos/novo', 'Cadastrar aluno', 'alunos', 'alunos.editar'],
    ['/financeiro/lote', 'Gerar mensalidades', 'dinheiro', 'financeiro.editar'], ['/documentos?status=pendente', 'Analisar documentos', 'pasta', 'documentos'],
    ['/relatorios', 'Relatórios', 'grafico', 'relatorios.financeiro'],
  ] as const).filter(([href, , , p]) => pode(papel, p) && liberado(org, href.split('?')[0]!));
  return pagina(c, 'Painel', html`
    <p class="saudacao">Olá, ${c.user!.nome.split(' ')[0]}. Este é o resumo de hoje, ${dataBR(h)}.</p>
    ${avisosGerais.map((a) => html`<div class="aviso info"><b>${a.titulo}</b><br>${a.corpo}</div>`)}
    <nav class="atalhos">${atalhos.map(([href, texto, ico]) => html`<a href="${href}">${icone(ico)}${texto}</a>`)}</nav>
    ${passos.some((x) => !x.feito) ? cartao(`Primeiros passos — ${passos.filter((x) => x.feito).length} de ${passos.length}`, html`<progress max="${passos.length}" value="${passos.filter((x) => x.feito).length}"></progress>
      <ul class="passos">${passos.map((x) => html`<li class="${x.feito ? 'feito' : ''}">${x.feito ? '✓' : '○'} ${link(x.href, x.texto)}</li>`)}</ul>`) : ''}
    <div class="numeros">
      ${numero('Alunos ativos', d.ativos.toLocaleString('pt-BR'), '', '', 'alunos')}
      ${!fin ? '' : html`${numero('Recebido no mês', moeda(d.k.recebido_mes), '', 'bom', 'check')}
      ${numero('A vencer em 30 dias', moeda(d.k.a_vencer), '', '', 'relogio')}
      ${numero('Vencido', moeda(d.k.vencido), `${d.k.n_vencidas.toLocaleString('pt-BR')} cobrança(s)`, d.k.vencido ? 'critico' : '', 'alerta')}
      ${numero('Inadimplência', `${inad.toFixed(1).replace('.', ',')}%`, 'do total já vencido', '', 'grafico')}`}
    </div>
    <div class="duas">
      ${cartao('Pendências e alertas', alertas.length ? html`<ul class="alertas">${alertas.map((a) => html`<li>${link(a.href, a.texto)}<b>${a.n}</b></li>`)}</ul>` : html`<p class="vazio">Tudo em dia.</p>`)}
      ${!fin ? '' : html`${cartao('Pagamentos por mês de vencimento', colunas({ titulo: 'Recebido e em aberto nos últimos 6 meses', categorias: meses.map(competenciaBR), formato: moeda, curto,
        series: [{ nome: 'Recebido', valores: meses.map((m) => porMes.get(m)?.pago ?? 0) }, { nome: 'Em aberto', valores: meses.map((m) => porMes.get(m)?.aberto ?? 0) }] }))}
      ${cartao('Vencido por tempo de atraso', barras([['1 a 30 dias', d.faixas.a], ['31 a 60 dias', d.faixas.b], ['61 a 90 dias', d.faixas.c], ['Mais de 90 dias', d.faixas.d]]
        .map(([rotulo, v]) => ({ rotulo: rotulo as string, valor: v as number, texto: moeda(v as number) })), 'Atraso'))}`}
      ${cartao('Alunos matriculados por curso', barras(d.porCurso.map((p) => ({ rotulo: p.nome, valor: p.n })), 'Alunos por curso'))}
    </div>`);
}

// ---------- relatórios ----------

export { celulaCsv };
function csv(nome: string, cabecalho: string[], linhas: unknown[][]) {
  return new Response(montarCsv(cabecalho, linhas), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${nome}.csv"` } });
}
const reais = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const botoes = (c: Ctx) => {
  const u = new URL(c.url);
  u.searchParams.set('csv', '1');
  return html`<a class="btn sec mini" href="${u.pathname + u.search}">Exportar CSV</a><button type="button" class="btn sec mini" data-imprimir>Imprimir / PDF</button>`;
};
const registrar = (q: Query, c: Ctx, nome: string) =>
  q('select auditar($1, $2, null, $3::jsonb, $4, null)', ['relatorios.exportar', 'relatorios', JSON.stringify({ nome }), c.ip]);

async function pagamentos(c: Ctx) {
  const h = hoje();
  const de = busca(c, 'de') ? data(busca(c, 'de')) : `${h.slice(0, 7)}-01`;
  const ate = busca(c, 'ate') ? data(busca(c, 'ate')) : h;
  const exportar = busca(c, 'csv') === '1';
  const linhas = await como(c, async (q) => {
    if (exportar) await registrar(q, c, 'pagamentos');
    return q(`select k.numero, coalesce(a.nome, e.razao_social) as pagador, k.descricao, k.vencimento, k.pago_em, k.valor_centavos, k.valor_pago_centavos, k.forma
      from cobrancas k left join alunos a on a.id=k.aluno_id left join empresas e on e.id=k.empresa_id where k.status='paga' and k.pago_em between $1 and $2 order by k.pago_em, pagador`, [de, ate]);
  });
  if (exportar) return csv(`pagamentos_${de}_${ate}`, ['Número', 'Pagador', 'Descrição', 'Vencimento', 'Pagamento', 'Valor', 'Pago', 'Forma'],
    linhas.map((l) => [l.numero, l.pagador, l.descricao, dataBR(l.vencimento), dataBR(l.pago_em), reais(l.valor_centavos), reais(l.valor_pago_centavos), l.forma]));
  const porForma = new Map<string, number>();
  for (const l of linhas) porForma.set(l.forma ?? '—', (porForma.get(l.forma ?? '—') ?? 0) + l.valor_pago_centavos);
  return pagina(c, 'Pagamentos recebidos', html`
    <form class="filtros nao-imprimir" method="get"><input type="date" name="de" value="${de}" aria-label="De"><input type="date" name="ate" value="${ate}" aria-label="Até"><button class="btn sec">Atualizar</button></form>
    <div class="numeros">${numero('Total recebido', moeda([...porForma.values()].reduce((a, b) => a + b, 0)), `${linhas.length} pagamento(s)`, 'bom')}</div>
    ${cartao('Por forma de pagamento', barras([...porForma].map(([rotulo, v]) => ({ rotulo, valor: v, texto: moeda(v) })), 'Por forma'))}
    ${cartao(`${dataBR(de)} a ${dataBR(ate)}`, tabela(['Nº', 'Pagador', 'Descrição', 'Vencimento', 'Pagamento', 'Pago', 'Forma'], linhas.map((l) => [l.numero, l.pagador, l.descricao, dataBR(l.vencimento), dataBR(l.pago_em), moeda(l.valor_pago_centavos), l.forma]), 'Nenhum pagamento no período.'), botoes(c))}`);
}

async function inadimplencia(c: Ctx) {
  const h = hoje();
  const exportar = busca(c, 'csv') === '1';
  const { linhas, cfg } = await como(c, async (q) => {
    if (exportar) await registrar(q, c, 'inadimplencia');
    return {
      cfg: (await q('select multa_bp, juros_mes_bp from configuracoes'))[0]!,
      linhas: await q(`select k.id, k.numero, coalesce(a.nome, e.razao_social) as pagador, coalesce(a.telefone, e.telefone) as telefone, k.descricao, k.vencimento, k.valor_centavos
        from cobrancas k left join alunos a on a.id=k.aluno_id left join empresas e on e.id=k.empresa_id where k.status='aberta' and k.vencimento < $1 order by k.vencimento`, [h]),
    };
  });
  const com = linhas.map((l) => ({ ...l, e: encargos(l.valor_centavos, l.vencimento, h, cfg.multa_bp, cfg.juros_mes_bp) }) as typeof l & { e: ReturnType<typeof encargos> });
  if (exportar) return csv(`inadimplencia_${h}`, ['Número', 'Pagador', 'Telefone', 'Descrição', 'Vencimento', 'Dias', 'Valor', 'Com encargos'],
    com.map((l: any) => [l.numero, l.pagador, l.telefone, l.descricao, dataBR(l.vencimento), l.e.atraso, reais(l.valor_centavos), reais(l.e.total)]));
  return pagina(c, 'Inadimplência', html`
    <div class="numeros">${numero('Vencido (principal)', moeda(com.reduce((s: number, l: any) => s + l.valor_centavos, 0)), `${com.length} cobrança(s)`, 'critico')}
      ${numero('Com multa e juros', moeda(com.reduce((s, l) => s + l.e.total, 0)))}</div>
    ${cartao('Em atraso', tabela(['Pagador', 'Telefone', 'Descrição', 'Vencimento', 'Dias', 'Com encargos', ''], com.map((l: any) => [l.pagador, l.telefone ?? '—', l.descricao, dataBR(l.vencimento), l.e.atraso, moeda(l.e.total), link(`/financeiro/${l.id}`, 'Abrir')]), 'Ninguém em atraso.'), botoes(c))}`);
}

async function frequencia(c: Ctx) {
  const h = hoje();
  const de = busca(c, 'de') ? data(busca(c, 'de')) : somarDias(h, -90);
  const turma = UUID.test(busca(c, 'turma')) ? busca(c, 'turma') : null;
  const exportar = busca(c, 'csv') === '1';
  const { linhas, turmas, min } = await como(c, async (q) => {
    if (exportar) await registrar(q, c, 'frequencia');
    return {
      min: (await q('select frequencia_minima as n from configuracoes'))[0]!.n,
      turmas: await q('select id, nome from turmas where excluido_em is null order by nome'),
      linhas: await q(`select a.id, a.nome, a.matricula, t.nome as turma, count(*) as aulas, count(*) filter (where p.situacao='falta') as faltas
        from presencas p join aulas x on x.id=p.aula_id join turma_disciplinas td on td.id=x.turma_disciplina_id join turmas t on t.id=td.turma_id join alunos a on a.id=p.aluno_id
        where x.data between $1 and $2 and a.excluido_em is null and ($3::uuid is null or t.id=$3) group by a.id, t.nome order by a.nome`, [de, h, turma]),
    };
  });
  const pct = (l: any) => Math.round((100 * (l.aulas - l.faltas)) / l.aulas);
  if (exportar) return csv('frequencia', ['Matrícula', 'Aluno', 'Turma', 'Aulas', 'Faltas', 'Frequência %'], linhas.map((l) => [l.matricula, l.nome, l.turma, l.aulas, l.faltas, pct(l)]));
  return pagina(c, 'Frequência', html`
    <form class="filtros nao-imprimir" method="get"><input type="date" name="de" value="${de}" aria-label="Desde"><select name="turma" aria-label="Turma"><option value="">Todas as turmas</option>${turmas.map((t) => html`<option value="${t.id}" ${t.id === turma ? 'selected' : ''}>${t.nome}</option>`)}</select><button class="btn sec">Atualizar</button></form>
    ${cartao(`Desde ${dataBR(de)} · mínimo ${min}%`, tabela(['Matrícula', 'Aluno', 'Turma', 'Aulas', 'Faltas', 'Frequência'], linhas.map((l) => [l.matricula, link(`/alunos/${l.id}`, l.nome), l.turma, l.aulas, l.faltas, pct(l) < min ? html`<span class="selo critico">${pct(l)}%</span>` : `${pct(l)}%`]), 'Sem chamadas no período.'), botoes(c))}`);
}

async function pendentes(c: Ctx) {
  const exportar = busca(c, 'csv') === '1';
  const linhas = await como(c, async (q) => {
    if (exportar) await registrar(q, c, 'documentos');
    return q(SQL_PENDENTES);
  });
  if (exportar) return csv('documentos_pendentes', ['Matrícula', 'Aluno', 'Faltando'], linhas.map((l) => [l.matricula, l.nome, l.faltando]));
  return pagina(c, 'Documentos obrigatórios pendentes', cartao('Alunos', tabela(['Matrícula', 'Aluno', 'Faltando'], linhas.map((l) => [l.matricula, link(`/documentos?aluno=${l.id}`, l.nome), l.faltando]), 'Nenhuma pendência.'), botoes(c)));
}

export async function boletimDe(q: Query, alunoId: string) {
  return q(`select t.nome as turma, d.nome as disciplina,
      (select round(avg(n.nota / v.nota_maxima * 10), 1) from notas n join avaliacoes v on v.id=n.avaliacao_id where v.turma_disciplina_id=td.id and n.aluno_id=$1) as media,
      (select count(*) from presencas p join aulas x on x.id=p.aula_id where x.turma_disciplina_id=td.id and p.aluno_id=$1) as aulas,
      (select count(*) from presencas p join aulas x on x.id=p.aula_id where x.turma_disciplina_id=td.id and p.aluno_id=$1 and p.situacao='falta') as faltas
    from matriculas m join turmas t on t.id=m.turma_id join turma_disciplinas td on td.turma_id=t.id join disciplinas d on d.id=td.disciplina_id
   where m.aluno_id=$1 and m.status <> 'cancelada' order by t.nome, d.nome`, [alunoId]);
}
export const tabelaBoletim = (linhas: any[]) =>
  tabela(['Turma', 'Disciplina', 'Média (0–10)', 'Aulas', 'Faltas', 'Frequência'], linhas.map((l) => [l.turma, l.disciplina, l.media === null ? '—' : String(l.media).replace('.', ','), l.aulas, l.faltas, l.aulas ? `${Math.round((100 * (l.aulas - l.faltas)) / l.aulas)}%` : '—']), 'Sem lançamentos.');

async function boletim(c: Ctx) {
  const { a, linhas } = await como(c, async (q) => {
    const [a] = await q('select nome, matricula, cpf from alunos where id = $1', [c.params.id]);
    if (!a) throw naoEncontrado();
    return { a, linhas: await boletimDe(q, c.params.id!) };
  });
  return pagina(c, `Boletim — ${a.nome}`, cartao(`Matrícula ${a.matricula} · CPF ${cpfMascarado(a.cpf)} · emitido em ${dataBR(hoje())}`, tabelaBoletim(linhas), html`<button type="button" class="btn sec mini" data-imprimir>Imprimir / PDF</button>`));
}

async function ata(c: Ctx) {
  const r = await como(c, async (q) => {
    const [t] = await q('select t.nome, c.nome as curso from turmas t join cursos c on c.id=t.curso_id where t.id=$1', [c.params.id]);
    if (!t) throw naoEncontrado();
    return { t, min: (await q('select frequencia_minima as n from configuracoes'))[0]!.n, linhas: await q(`select a.matricula, a.nome,
        (select round(avg(n.nota / v.nota_maxima * 10), 1) from notas n join avaliacoes v on v.id=n.avaliacao_id join turma_disciplinas td on td.id=v.turma_disciplina_id where td.turma_id=$1 and n.aluno_id=a.id) as media,
        (select round(100.0 * count(*) filter (where p.situacao <> 'falta') / nullif(count(*),0)) from presencas p join aulas x on x.id=p.aula_id join turma_disciplinas td on td.id=x.turma_disciplina_id where td.turma_id=$1 and p.aluno_id=a.id) as freq
      from matriculas m join alunos a on a.id=m.aluno_id where m.turma_id=$1 and m.status <> 'cancelada' and a.excluido_em is null order by a.nome`, [c.params.id]) };
  });
  return pagina(c, `Ata de resultados — ${r.t.nome}`, cartao(`${r.t.curso} · emitida em ${dataBR(hoje())}`,
    tabela(['Matrícula', 'Aluno', 'Média', 'Frequência', 'Situação pela frequência'], r.linhas.map((l) => [l.matricula, l.nome, l.media === null ? '—' : String(l.media).replace('.', ','), l.freq === null ? '—' : `${l.freq}%`, l.freq === null ? '—' : l.freq >= r.min ? 'Suficiente' : 'Insuficiente'])),
    html`<button type="button" class="btn sec mini" data-imprimir>Imprimir / PDF</button>`));
}

async function indice(c: Ctx) {
  const completo = pode(c.user!.papel, 'relatorios');
  const item = (href: string, titulo: string, desc: string): Html | string => (liberado(c.app.org, href) ? cartao(titulo, html`<p>${desc}</p>${link(href, 'Abrir', 'btn sec mini')}`) : '');
  return pagina(c, 'Relatórios', html`<div class="duas">
    ${item('/relatorios/pagamentos', 'Pagamentos recebidos', 'Por período, com total por forma de pagamento.')}
    ${item('/relatorios/inadimplencia', 'Inadimplência', 'Quem está em atraso, há quantos dias e quanto é com encargos.')}
    ${completo ? item('/relatorios/frequencia', 'Frequência', 'Presença por aluno e turma.') : ''}
    ${completo ? item('/relatorios/documentos', 'Documentos pendentes', 'O que falta de cada aluno.') : ''}
  </div><p><small>Boletim: pela ficha do aluno. Ata de resultados: pela ficha da turma. Exportações ficam registradas na auditoria.</small></p>`);
}

export const rotasPainel: Rota[] = [
  rota('GET', '/', 'sessao', painel),
  rota('GET', '/relatorios', 'relatorios.financeiro', indice),
  rota('GET', '/relatorios/pagamentos', 'relatorios.financeiro', pagamentos),
  rota('GET', '/relatorios/inadimplencia', 'relatorios.financeiro', inadimplencia),
  rota('GET', '/relatorios/frequencia', 'relatorios', frequencia),
  rota('GET', '/relatorios/documentos', 'relatorios', pendentes),
  rota('GET', '/relatorios/boletim/:id', 'relatorios', boletim),
  rota('GET', '/relatorios/ata/:id', 'relatorios', ata),
];
