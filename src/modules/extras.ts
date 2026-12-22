/** Acordos, descontos, recibos, nota fiscal, campos extras, alertas, suporte e ajuda. */
import { randomUUID } from 'node:crypto';
import { alertar, TIPOS_ALERTA } from '../core/alertas.ts';
import { auditar } from '../core/audit.ts';
import type { Query, Row } from '../core/db.ts';
import { competenciaBR, dataBR, dataHora, encargos, hoje, moeda, somarMeses } from '../core/format.ts';
import { html, Html } from '../core/html.ts';
import { busca, campo, como, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { pode } from '../core/permissions.ts';
import { pdfTexto } from '../core/pdf.ts';
import { centavos, data, exigir, obrigatorio, paraCentavos, umDe, UUID } from '../core/validate.ts';
import { asaas } from '../integrations/asaas.ts';
import { botaoPost, cartao, csrf, formulario, link, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

// ---------- desconto e acordo ----------

async function descontar(c: Ctx) {
  const v = centavos(campo(c, 'desconto'), 'desconto');
  const motivo = obrigatorio(campo(c, 'motivo'), 'Motivo', 200);
  await como(c, async (q) => {
    // cobrança já emitida no banco mantém o valor de lá: não dá para descontar só aqui
    const r = await q(`update cobrancas set valor_centavos = valor_centavos - $2, desconto_centavos = desconto_centavos + $2, desconto_motivo = $3
        where id = $1 and status in ('aberta','rascunho') and gateway_id is null and valor_centavos > $2 returning 1`, [c.params.id, v, motivo]);
    exigir(r.length, 'Só dá para dar desconto em cobrança aberta, ainda não emitida no banco, e menor que o valor dela.');
    await auditar(q, c, 'cobrancas.desconto', 'cobrancas', c.params.id, { valor: v });
  });
  return ok(`/financeiro/${c.params.id}`);
}

const pagadorDaUrl = (c: Ctx, origem: (n: string) => string) => {
  const aluno = origem('aluno'), empresa = origem('empresa');
  exigir(UUID.test(aluno) !== UUID.test(empresa), 'Abra o acordo a partir de uma cobrança.');
  return aluno ? { col: 'aluno_id', id: aluno, nome: 'aluno' } : { col: 'empresa_id', id: empresa, nome: 'empresa' };
};

async function formAcordo(c: Ctx) {
  const p = pagadorDaUrl(c, (n) => busca(c, n));
  const h = hoje();
  const { linhas, cfg, nome } = await como(c, async (q) => ({
    linhas: await q(`select id, numero, descricao, vencimento, valor_centavos, gateway_id from cobrancas where ${p.col} = $1 and status = 'aberta' order by vencimento`, [p.id]),
    cfg: (await q('select multa_bp, juros_mes_bp from configuracoes'))[0]!,
    nome: (await q(p.col === 'aluno_id' ? 'select nome from alunos where id = $1' : 'select razao_social as nome from empresas where id = $1', [p.id]))[0]?.nome,
  }));
  if (!nome) throw naoEncontrado();
  return pagina(c, `Acordo — ${nome}`, cartao('Renegociar dívidas em parcelas', !linhas.length ? html`<p class="vazio">Não há cobranças em aberto.</p>` : html`
    <form method="post" action="/financeiro/acordo" class="grade" data-previa="acordo">${csrf(c)}<input type="hidden" name="${p.nome}" value="${p.id}">
      <div class="largo">${tabela(['Incluir', 'Descrição', 'Vencimento', 'Valor hoje'], linhas.map((k) => [
        html`<input type="checkbox" name="c" value="${k.id}" data-centavos="${encargos(k.valor_centavos, k.vencimento, h, cfg.multa_bp, cfg.juros_mes_bp).total}" ${k.vencimento < h ? 'checked' : ''} aria-label="Incluir ${k.descricao}">`,
        html`${k.descricao}${k.gateway_id ? html`<br><small>Já emitida no Asaas: cancele o boleto lá para não haver pagamento em dobro.</small>` : ''}`,
        dataBR(k.vencimento), moeda(encargos(k.valor_centavos, k.vencimento, h, cfg.multa_bp, cfg.juros_mes_bp).total)]))}</div>
      <label class="campo"><span>Valor total do acordo (vazio = soma marcada, com multa e juros)</span><input name="total" inputmode="decimal" placeholder="0,00"></label>
      <label class="campo"><span>Número de parcelas</span><input type="number" name="parcelas" min="1" max="36" value="3" required></label>
      <label class="campo"><span>Primeiro vencimento</span><input type="date" name="primeiro" required></label>
      <p class="largo previa" data-previa-saida aria-live="polite">Marque as cobranças para ver o valor das parcelas.</p>
      <div class="largo"><button class="btn">Fechar acordo</button></div></form>`));
}

async function fecharAcordo(c: Ctx) {
  const p = pagadorDaUrl(c, (n) => campo(c, n));
  const ids = c.form!.getAll('c').map(String);
  exigir(ids.length && ids.every((i) => UUID.test(i)), 'Marque ao menos uma cobrança.');
  const parcelas = Number(campo(c, 'parcelas'));
  exigir(Number.isInteger(parcelas) && parcelas >= 1 && parcelas <= 36, 'De 1 a 36 parcelas.');
  const primeiro = data(campo(c, 'primeiro'), 'data do primeiro vencimento');
  exigir(primeiro >= hoje(), 'O primeiro vencimento não pode ser no passado.');
  const informado = campo(c, 'total') ? centavos(campo(c, 'total'), 'valor do acordo') : null;
  await como(c, async (q) => {
    const [cfg] = await q('select multa_bp, juros_mes_bp from configuracoes');
    const antigas = await q(`update cobrancas set status = 'renegociada' where id = any($1::uuid[]) and ${p.col} = $2 and status = 'aberta' returning valor_centavos, vencimento`, [ids, p.id]);
    exigir(antigas.length === ids.length, 'Alguma cobrança mudou de situação. Abra o acordo de novo.');
    const original = antigas.reduce((s, k) => s + k.valor_centavos, 0);
    const total = informado ?? antigas.reduce((s, k) => s + encargos(k.valor_centavos, k.vencimento, hoje(), cfg!.multa_bp, cfg!.juros_mes_bp).total, 0);
    exigir(total >= parcelas * 100, 'Cada parcela precisa ser de pelo menos R$ 1,00.');
    const id = randomUUID();
    await q(`insert into acordos (id, ${p.col}, valor_original_centavos, valor_acordo_centavos, parcelas, criado_por) values ($1,$2,$3,$4,$5,$6)`, [id, p.id, original, total, parcelas, c.user!.id]);
    const base = Math.floor(total / parcelas);
    for (let i = 0; i < parcelas; i++) {
      const comp = somarMeses(primeiro.slice(0, 7), i);
      const dia = String(Math.min(28, Number(primeiro.slice(8)))).padStart(2, '0');
      await q(`insert into cobrancas (${p.col}, competencia, descricao, valor_centavos, vencimento, criado_por, acordo_id) values ($1,$2,$3,$4,$5,$6,$7)`,
        [p.id, comp, `Acordo ${id.slice(0, 6)} - parcela ${i + 1}/${parcelas}`, i ? base : total - base * (parcelas - 1), i ? `${comp}-${dia}` : primeiro, c.user!.id, id]);
    }
    await auditar(q, c, 'cobrancas.acordo', 'acordos', id, { cobrancas: ids.length, parcelas, total });
  });
  return ok(`/financeiro?${p.nome === 'aluno' ? `aluno=${p.id}` : ''}`, 'criado');
}

async function confirmarRascunhos(c: Ctx) {
  await como(c, async (q) => {
    const r = await q("update cobrancas set status = 'aberta' where status = 'rascunho' returning 1");
    await auditar(q, c, 'cobrancas.confirmar_rascunhos', 'cobrancas', null, { quantidade: r.length });
  });
  return ok('/financeiro');
}

// ---------- recibo ----------

async function recibo(c: Ctx) {
  const k = await como(c, async (q) => {
    const [r] = await q(`select k.numero, k.descricao, k.pago_em, k.valor_pago_centavos, k.forma, coalesce(a.nome, e.razao_social) as pagador,
        i.nome_instituicao, i.cnpj, i.endereco from cobrancas k left join alunos a on a.id=k.aluno_id left join empresas e on e.id=k.empresa_id
        cross join configuracoes i where k.id = $1 and k.status = 'paga'`, [c.params.id]);
    if (!r) throw naoEncontrado();
    await auditar(q, c, 'recibo.baixar', 'cobrancas', c.params.id);
    return r;
  });
  const pdf = pdfTexto([
    { t: k.nome_instituicao, tam: 16, negrito: true }, { t: [k.cnpj && `CNPJ ${k.cnpj}`, k.endereco].filter(Boolean).join(' - '), tam: 9 },
    { t: `RECIBO Nº ${k.numero}`, tam: 14, negrito: true, espaco: 24 },
    { t: `Recebemos referente a: ${k.pagador}`, espaco: 14 }, { t: `Valor: ${moeda(k.valor_pago_centavos).replace(/\u00a0/g, ' ')}`, negrito: true },
    { t: `Descrição: ${k.descricao}` }, { t: `Data do pagamento: ${dataBR(k.pago_em)}` }, { t: `Forma de pagamento: ${k.forma}` },
    { t: `Emitido em ${dataBR(hoje())}. Este recibo não substitui a nota fiscal.`, tam: 9, espaco: 36 },
  ]);
  return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="recibo-${k.numero}.pdf"` } });
}

// ---------- nota fiscal (Asaas) ----------

export function cartaoNfse(cfg: Row, c: Ctx): Html {
  const n = cfg.nfse ?? {};
  return cartao('Nota fiscal de serviço (pelo Asaas)', html`<p><small>Peça os dados ao seu contador. A emissão depende da prefeitura e o Asaas pode cobrar por nota.</small></p>
    ${formulario(c, { acao: '/configuracoes/nfse', botao: 'Salvar', compacto: true, campos: [
      { nome: 'codigo', rotulo: 'Código do serviço municipal', valor: n.codigo, max: 30 },
      { nome: 'nome', rotulo: 'Nome do serviço', valor: n.nome, max: 200 },
      { nome: 'iss', rotulo: 'ISS (%)', valor: n.iss ?? '' },
      { nome: 'reter', rotulo: 'Reter ISS', tipo: 'checkbox', valor: n.reter }] })}`);
}

async function salvarNfse(c: Ctx) {
  const iss = Number((campo(c, 'iss') || '0').replace(',', '.'));
  exigir(Number.isFinite(iss) && iss >= 0 && iss <= 10, 'ISS entre 0 e 10%.');
  const n = { codigo: campo(c, 'codigo').slice(0, 30), nome: campo(c, 'nome').slice(0, 200), iss, reter: campo(c, 'reter') === '1' };
  await como(c, async (q) => {
    await q('update configuracoes set nfse = $1::jsonb', [JSON.stringify(n)]);
    await auditar(q, c, 'configuracoes.nfse', 'configuracoes', null);
  });
  return ok('/configuracoes');
}

async function emitirNota(c: Ctx) {
  const api = c.app.config.asaas;
  exigir(api, 'Conecte o Asaas em Configurações.');
  c.app.limitador.consumir(`nota:${c.user!.id}`, 20, 60_000);
  const { k, n } = await como(c, async (q) => {
    const [k] = await q('select * from cobrancas where id = $1', [c.params.id]);
    if (!k) throw naoEncontrado();
    return { k, n: (await q('select nfse from configuracoes'))[0]!.nfse as Row };
  });
  exigir(n?.nome && n?.codigo, 'Preencha os dados da nota fiscal em Configurações.');
  exigir(k.gateway_id && !k.gateway_id.startsWith('emitindo:'), 'A nota sai de uma cobrança emitida pelo Asaas.');
  exigir(!k.nfse_numero, 'Esta cobrança já tem nota.');
  const reserva = await como(c, (q) => q("update cobrancas set nfse_numero = 'emitindo' where id = $1 and nfse_numero is null returning 1", [k.id]));
  exigir(reserva.length, 'A nota já está sendo emitida.');
  try {
    const r = await asaas<{ id: string }>(api, '/invoices', {
      payment: k.gateway_id, serviceDescription: k.descricao, observations: k.descricao, value: k.valor_centavos / 100, deductions: 0, effectiveDate: hoje(),
      municipalServiceCode: n.codigo, municipalServiceName: n.nome, taxes: { retainIss: !!n.reter, iss: n.iss, pis: 0, cofins: 0, csll: 0, inss: 0, ir: 0 },
    });
    await como(c, async (q) => {
      await q('update cobrancas set nfse_numero = $2 where id = $1', [k.id, `Asaas ${r.id}`.slice(0, 40)]);
      await auditar(q, c, 'cobrancas.emitir_nota', 'cobrancas', k.id);
    });
  } catch (e) {
    await como(c, (q) => q("update cobrancas set nfse_numero = null where id = $1 and nfse_numero = 'emitindo'", [k.id]));
    throw e;
  }
  return ok(`/financeiro/${k.id}`, 'enviado');
}

// ---------- campos extras da escola ----------

type CampoExtra = { chave: string; rotulo: string };

export function cartaoCamposExtras(cfg: Row, c: Ctx): Html {
  const campos = (cfg.campos_extras ?? []) as CampoExtra[];
  return cartao('Campos extras da ficha do aluno', html`
    <p><small>Ex.: tamanho do uniforme, rota do transporte. Não crie campos de saúde, religião ou outros dados sensíveis.</small></p>
    ${tabela(['Campo', ''], campos.map((f) => [f.rotulo, botaoPost(c, '/configuracoes/campos/remover', 'Remover', 'perigo', `Remover o campo "${f.rotulo}" da ficha?`, { chave: f.chave })]), 'Nenhum campo extra.')}
    ${formulario(c, { acao: '/configuracoes/campos', botao: 'Adicionar campo', compacto: true, campos: [{ nome: 'rotulo', rotulo: 'Nome do campo', obrigatorio: true, max: 60 }] })}`);
}

export async function fichaExtra(c: Ctx, q: Query, aluno: Row) {
  const campos = ((await q('select campos_extras from configuracoes'))[0]!.campos_extras ?? []) as CampoExtra[];
  const historico = await q('select periodo, curso, disciplina, nota, frequencia from historico_escolar where aluno_id = $1 order by periodo desc, disciplina', [aluno.id]);
  return html`
    ${campos.length ? cartao('Informações extras', pode(c.user!.papel, 'alunos.editar')
      ? formulario(c, { acao: `/alunos/${aluno.id}/extras`, compacto: true, campos: campos.map((f) => ({ nome: f.chave, rotulo: f.rotulo, valor: aluno.extras?.[f.chave] })) })
      : html`<dl class="detalhes">${campos.map((f) => html`<div><dt>${f.rotulo}</dt><dd>${aluno.extras?.[f.chave] || '—'}</dd></div>`)}</dl>`) : ''}
    ${historico.length ? cartao('Histórico escolar anterior', tabelaHistorico(historico)) : ''}`;
}
export const tabelaHistorico = (linhas: Row[]) =>
  tabela(['Período', 'Curso', 'Disciplina', 'Nota', 'Frequência'], linhas.map((h) => [h.periodo, h.curso ?? '—', h.disciplina, h.nota === null ? '—' : String(h.nota).replace('.', ','), h.frequencia === null ? '—' : `${h.frequencia}%`]));

async function salvarExtras(c: Ctx) {
  await como(c, async (q) => {
    const campos = ((await q('select campos_extras from configuracoes'))[0]!.campos_extras ?? []) as CampoExtra[];
    const valores = Object.fromEntries(campos.map((f) => [f.chave, campo(c, f.chave).slice(0, 200)]).filter(([, v]) => v));
    const r = await q('update alunos set extras = $2::jsonb where id = $1 and excluido_em is null returning 1', [c.params.id, JSON.stringify(valores)]);
    if (!r.length) throw naoEncontrado();
    await auditar(q, c, 'alunos.extras', 'alunos', c.params.id);
  });
  return ok(`/alunos/${c.params.id}`);
}

async function mudarCampos(c: Ctx, fn: (atuais: CampoExtra[]) => CampoExtra[]) {
  await como(c, async (q) => {
    const atuais = ((await q('select campos_extras from configuracoes'))[0]!.campos_extras ?? []) as CampoExtra[];
    await q('update configuracoes set campos_extras = $1::jsonb', [JSON.stringify(fn(atuais))]);
    await auditar(q, c, 'configuracoes.campos_extras', 'configuracoes', null);
  });
  return ok('/configuracoes');
}

// ---------- suporte autorizado pela escola ----------

export function cartaoSuporte(c: Ctx): Html {
  const ate = c.app.org!.suporte_ate ? new Date(c.app.org!.suporte_ate) : null;
  const ativo = !!ate && ate > new Date();
  return cartao('Acesso do suporte', html`
    <p>${ativo ? selo('pendente', `Autorizado até ${dataHora(ate)}`) : selo('ativo', 'Fechado')}</p>
    <p><small>Só com a sua autorização o suporte entra na sua escola, por 24 horas, com perfil de secretaria. Tudo fica registrado.</small></p>
    ${ativo ? botaoPost(c, '/configuracoes/suporte', 'Encerrar agora', 'perigo', undefined, { autorizar: '0' })
      : botaoPost(c, '/configuracoes/suporte', 'Autorizar por 24 horas', 'sec', 'Permitir que o suporte acesse os dados da escola por 24 horas?', { autorizar: '1' })}`);
}

async function autorizarSuporte(c: Ctx) {
  const autorizar = campo(c, 'autorizar') === '1';
  await c.app.raiz.esquema('plataforma').run('system', (q) =>
    q(`update organizacoes set suporte_ate = ${autorizar ? "now() + interval '24 hours'" : 'null'} where id = $1`, [c.app.org!.id]));
  await sistema(c, async (q) => {
    await auditar(q, c, autorizar ? 'suporte.autorizar' : 'suporte.encerrar', 'configuracoes', null);
    if (autorizar) await alertar(c.app, q, 'suporte', `${c.user!.nome} autorizou o acesso do suporte por 24 horas.`);
  });
  return ok('/configuracoes');
}

// ---------- alertas ----------

async function alertas(c: Ctx) {
  const linhas = await como(c, (q) => q('select em, tipo, detalhe, lido from alertas order by id desc limit 100'));
  return pagina(c, 'Alertas de segurança', cartao('Últimos alertas', tabela(['Quando', 'O que houve', 'Detalhe', ''],
    linhas.map((a) => [dataHora(a.em), TIPOS_ALERTA[a.tipo] ?? a.tipo, a.detalhe, a.lido ? '' : selo('pendente', 'Novo')]), 'Nenhum alerta.'),
    linhas.some((a) => !a.lido) ? botaoPost(c, '/alertas/lidos', 'Marcar como vistos') : undefined));
}

// ---------- ajuda ----------

const AJUDA: Record<string, [string, string][]> = {
  equipe: [
    ['Começar', 'Preencha Configurações, cadastre cursos e turmas (ou use Importar dados) e crie os usuários da equipe.'],
    ['Matricular', 'Cadastre o aluno, vincule o responsável e use Nova matrícula. As parcelas são geradas na hora.'],
    ['Cobrar', 'Em Cobranças, use Gerar em lote todo mês, ou ligue a geração automática em Automações e avisos.'],
    ['Receber', 'Abra a cobrança e use Dar baixa. Com o Asaas conectado, a baixa é automática.'],
    ['Documentos', 'Envie um a um, em lote (nome do arquivo com a matrícula, ex.: 1234_rg.pdf) ou fotografando pelo celular.'],
    ['Acesso das famílias', 'Na ficha do responsável, use Criar acesso e envie o link somente para a própria pessoa.'],
  ],
  portal: [
    ['Pagar', 'Em Pagamentos, baixe o boleto ou copie o código PIX. Depois de pago, o recibo aparece ali.'],
    ['Enviar documento', 'Em Documentos, escolha o arquivo ou fotografe. A secretaria confere e aprova.'],
    ['Assinar contrato', 'Abra o contrato, leia e aceite com a sua senha. Menores de idade: quem assina é o responsável.'],
    ['Instalar no celular', 'No navegador, abra o menu e toque em "Adicionar à tela inicial".'],
    ['Esqueci a senha', 'Peça um novo link à secretaria.'],
  ],
  professor: [['Chamada e notas', 'No Diário de classe, escolha a turma, registre a aula com as presenças e lance as avaliações.']],
};

async function ajuda(c: Ctx) {
  const papel = c.user!.papel;
  const itens = AJUDA[papel === 'professor' ? 'professor' : pode(papel, 'portal') ? 'portal' : 'equipe']!;
  const [cfg] = await sistema(c, (q) => q('select telefone, email_privacidade from configuracoes'));
  return pagina(c, 'Ajuda', html`${itens.map(([t, d]) => cartao(t, html`<p>${d}</p>`))}
    ${cartao('Fale com a secretaria', html`<p>${cfg!.telefone ?? 'Telefone não informado.'} ${cfg!.email_privacidade ? html`· ${cfg!.email_privacidade}` : ''}</p>`)}`);
}

export const rotasExtras: Rota[] = [
  rota('POST', '/financeiro/:id/desconto', 'financeiro.editar', descontar),
  rota('GET', '/financeiro/acordo', 'financeiro.editar', formAcordo),
  rota('POST', '/financeiro/acordo', 'financeiro.editar', fecharAcordo),
  rota('POST', '/financeiro/confirmar-rascunhos', 'financeiro.editar', confirmarRascunhos),
  rota('GET', '/financeiro/:id/recibo', 'financeiro.ler', recibo),
  rota('GET', '/portal/recibo/:id', 'portal', recibo),
  rota('POST', '/financeiro/:id/nota', 'financeiro.editar', emitirNota),
  rota('POST', '/configuracoes/nfse', 'configuracoes', salvarNfse),
  rota('POST', '/alunos/:id/extras', 'alunos.editar', salvarExtras),
  rota('POST', '/configuracoes/campos', 'configuracoes', (c) => {
    const rotulo = obrigatorio(campo(c, 'rotulo'), 'Nome do campo', 60);
    return mudarCampos(c, (atuais) => {
      exigir(atuais.length < 15, 'No máximo 15 campos extras.');
      exigir(!atuais.some((f) => f.rotulo.toLowerCase() === rotulo.toLowerCase()), 'Já existe um campo com esse nome.');
      return [...atuais, { chave: `x_${randomUUID().slice(0, 8)}`, rotulo }];
    });
  }),
  rota('POST', '/configuracoes/campos/remover', 'configuracoes', (c) => mudarCampos(c, (atuais) => atuais.filter((f) => f.chave !== campo(c, 'chave')))),
  rota('POST', '/configuracoes/suporte', 'configuracoes', autorizarSuporte),
  rota('GET', '/alertas', 'auditoria', alertas),
  rota('POST', '/alertas/lidos', 'auditoria', async (c) => {
    await como(c, (q) => q('update alertas set lido = true where not lido'));
    return ok('/alertas');
  }),
  rota('GET', '/ajuda', 'sessao', ajuda),
];
