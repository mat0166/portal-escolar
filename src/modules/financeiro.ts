import { auditar } from '../core/audit.ts';
import { iguais, sha256 } from '../core/crypto.ts';
import type { Query, Row } from '../core/db.ts';
import { gravarArquivo, receberArquivo } from '../core/files.ts';
import { competenciaBR, dataBR, encargos, hoje, moeda } from '../core/format.ts';
import { gerarFaturasEmpresas, gerarMensalidades } from './cobrancas.ts';
import { html, Html, urlSegura } from '../core/html.ts';
import { busca, campo, como, Erro, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { centavos, data, exigir, obrigatorio, umDe, uuid, UUID } from '../core/validate.ts';
import { asaas } from '../integrations/asaas.ts';
import { alunoEscolhido, botaoPost, cartao, csrf, detalhes, formulario, link, numero, paginacao, seloCobranca, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';
import { pode } from '../core/permissions.ts';

export const FORMAS = ['PIX', 'Boleto', 'Cartão', 'Dinheiro', 'Transferência'] as const;
const competenciaValida = (s: string) => {
  exigir(/^\d{4}-(0[1-9]|1[0-2])$/.test(s), 'Competência inválida.');
  return s;
};

export const SQL_COBRANCA = `select k.*, coalesce(a.nome, e.razao_social) as pagador, a.id as aluno_ref
  from cobrancas k left join alunos a on a.id = k.aluno_id left join empresas e on e.id = k.empresa_id`;

async function lista(c: Ctx) {
  const h = hoje();
  const status = ['aberta', 'vencida', 'paga', 'cancelada', 'rascunho', 'renegociada'].includes(busca(c, 'status')) ? busca(c, 'status') : '';
  const comp = /^\d{4}-\d{2}$/.test(busca(c, 'competencia')) ? busca(c, 'competencia') : '';
  const aluno = UUID.test(busca(c, 'aluno')) ? busca(c, 'aluno') : '';
  const termo = busca(c, 'q');
  const p = Math.max(1, Math.min(1000, Number(busca(c, 'p')) || 1));
  const params: unknown[] = [h];
  const onde = ['$1::date is not null'];
  const add = (sql: string, v: unknown) => onde.push(sql.replaceAll('?', `$${params.push(v)}`));
  if (status === 'vencida') onde.push("k.status = 'aberta' and k.vencimento < $1");
  else if (status === 'aberta') onde.push("k.status = 'aberta' and k.vencimento >= $1");
  else if (status) add('k.status = ?', status);
  if (comp) add('k.competencia = ?', comp);
  if (aluno) add('k.aluno_id = ?', aluno);
  if (termo) add('(a.nome ilike ? or e.razao_social ilike ?)', `%${termo.replace(/[\\%_]/g, '\\$&')}%`);
  const where = onde.join(' and ');
  const r = await como(c, async (q) => ({
    linhas: await q(`${SQL_COBRANCA} where ${where} order by k.vencimento desc, pagador limit 51 offset ${(p - 1) * 50}`, params),
    tot: (await q(`select coalesce(sum(k.valor_centavos) filter (where k.status='aberta' and k.vencimento >= $1),0)::bigint as a_vencer,
        coalesce(sum(k.valor_centavos) filter (where k.status='aberta' and k.vencimento < $1),0)::bigint as vencido,
        coalesce(sum(k.valor_pago_centavos) filter (where k.status='paga'),0)::bigint as recebido
      from cobrancas k left join alunos a on a.id = k.aluno_id left join empresas e on e.id = k.empresa_id where ${where}`, params))[0]!,
    rascunhos: (await q("select count(*) as n from cobrancas where status = 'rascunho'"))[0]!.n as number,
    aEnviar: aluno ? (await q("select count(*) as n from cobrancas where aluno_id = $1 and status = 'aberta' and gateway_id is null and vencimento >= $2", [aluno, h]))[0]!.n as number : 0,
  }));
  return pagina(c, 'Cobranças', html`
    ${r.rascunhos && pode(c.user!.papel, 'financeiro.editar') ? html`<div class="aviso atencao">${r.rascunhos} cobrança(s) aguardando conferência; as famílias ainda não veem. ${link('/financeiro?status=rascunho', 'Conferir')}
      ${botaoPost(c, '/financeiro/confirmar-rascunhos', 'Liberar todas', 'sec', 'Liberar todas as cobranças em rascunho para as famílias?')}</div>` : ''}
    ${r.aEnviar ? enviarParcelas(c, aluno, r.aEnviar) : ''}
    <div class="numeros">${numero('A vencer', moeda(r.tot.a_vencer))}${numero('Vencido', moeda(r.tot.vencido), '', 'critico')}${numero('Recebido', moeda(r.tot.recebido), '', 'bom')}</div>
    ${cartao('Lançamentos', html`
      <form class="filtros" method="get">
        <input name="q" value="${termo}" placeholder="Aluno ou empresa" aria-label="Aluno ou empresa">
        <select name="status" aria-label="Situação"><option value="">Todas</option>${[['aberta', 'A vencer'], ['vencida', 'Vencidas'], ['paga', 'Pagas'], ['rascunho', 'Aguardando conferência'], ['renegociada', 'Renegociadas'], ['cancelada', 'Canceladas']].map(([v, t]) => html`<option value="${v}" ${v === status ? 'selected' : ''}>${t}</option>`)}</select>
        <input type="month" name="competencia" value="${comp}" aria-label="Competência">
        ${aluno ? html`<input type="hidden" name="aluno" value="${aluno}">` : ''}<button class="btn sec">Filtrar</button></form>
      ${tabela(['Nº', 'Pagador', 'Descrição', 'Vencimento', 'Valor', 'Situação', ''], r.linhas.slice(0, 50).map((k) => [k.numero, k.pagador, k.descricao, dataBR(k.vencimento), moeda(k.valor_centavos), seloCobranca(k as any, h), link(`/financeiro/${k.id}`, 'Abrir')]), 'Nenhuma cobrança.')}
      ${paginacao(c, p, r.linhas.length > 50)}`,
      html`${link('/financeiro/nova', 'Cobrança avulsa', 'btn sec')}${link('/financeiro/lote', 'Gerar em lote', 'btn')}`)}`);
}

async function formNova(c: Ctx) {
  const r = await como(c, async (q) => ({
    aluno: await alunoEscolhido(q, busca(c, 'aluno')),
    empresas: (await q('select id, razao_social from empresas where excluido_em is null order by 2')).map((e) => ({ valor: e.id, texto: e.razao_social })),
  }));
  return pagina(c, 'Cobrança avulsa', cartao('Dados', formulario(c, { acao: '/financeiro', botao: 'Criar', campos: [
    { nome: 'aluno', rotulo: 'Aluno', tipo: 'busca', fonte: 'alunos', ...r.aluno },
    { nome: 'empresa', rotulo: 'ou Empresa', tipo: 'select', opcoes: r.empresas },
    { nome: 'descricao', rotulo: 'Descrição', obrigatorio: true },
    { nome: 'valor', rotulo: 'Valor (R$)', tipo: 'money', obrigatorio: true },
    { nome: 'vencimento', rotulo: 'Vencimento', tipo: 'date', obrigatorio: true },
    { nome: 'competencia', rotulo: 'Competência', tipo: 'month', obrigatorio: true, valor: hoje().slice(0, 7) }] })));
}

async function criar(c: Ctx) {
  const aluno = campo(c, 'aluno'), empresa = campo(c, 'empresa');
  exigir(!!aluno !== !!empresa, 'Escolha um aluno OU uma empresa.');
  const dados = [aluno ? uuid(aluno, 'aluno') : null, empresa ? uuid(empresa, 'empresa') : null, competenciaValida(campo(c, 'competencia')),
    obrigatorio(campo(c, 'descricao'), 'Descrição', 120), centavos(campo(c, 'valor')), data(campo(c, 'vencimento'), 'data de vencimento'), c.user!.id];
  const id = await como(c, async (q) => {
    const [k] = await q('insert into cobrancas (aluno_id, empresa_id, competencia, descricao, valor_centavos, vencimento, criado_por) values ($1,$2,$3,$4,$5,$6,$7) returning id', dados);
    await auditar(q, c, 'cobrancas.criar', 'cobrancas', k!.id);
    return k!.id;
  });
  return ok(`/financeiro/${id}`, 'criado');
}

async function formLote(c: Ctx) {
  const turmas = await como(c, (q) => q('select t.id, t.nome, c.nome as curso from turmas t join cursos c on c.id = t.curso_id where t.excluido_em is null order by 3, 2'));
  const comp = hoje().slice(0, 7);
  return pagina(c, 'Gerar em lote', html`
    <p>Gerar de novo a mesma competência não duplica cobranças.</p>
    ${cartao('Mensalidades dos alunos (valor do curso, menos a bolsa)', formulario(c, { acao: '/financeiro/lote/alunos', botao: 'Gerar mensalidades', compacto: true, campos: [
      { nome: 'turma', rotulo: 'Turma (vazio = todas)', tipo: 'select', opcoes: turmas.map((t) => ({ valor: t.id, texto: `${t.curso} — ${t.nome}` })) },
      { nome: 'competencia', rotulo: 'Competência', tipo: 'month', valor: comp, obrigatorio: true },
      { nome: 'dia', rotulo: 'Dia do vencimento', tipo: 'number', valor: 10, obrigatorio: true }] }))}
    ${cartao('Faturas das empresas (aprendizes ativos × valor por aprendiz)', formulario(c, { acao: '/financeiro/lote/empresas', botao: 'Gerar faturas', compacto: true, campos: [
      { nome: 'competencia', rotulo: 'Competência', tipo: 'month', valor: comp, obrigatorio: true }] }))}`);
}

async function loteAlunos(c: Ctx) {
  const comp = competenciaValida(campo(c, 'competencia'));
  const dia = Number(campo(c, 'dia'));
  exigir(Number.isInteger(dia) && dia >= 1 && dia <= 28, 'O dia do vencimento vai de 1 a 28.');
  const turma = campo(c, 'turma') ? uuid(campo(c, 'turma'), 'turma') : null;
  await como(c, async (q) => {
    const criadas = await gerarMensalidades(q, { comp, dia, turma, por: c.user!.id });
    await auditar(q, c, 'cobrancas.lote_alunos', 'cobrancas', null, { competencia: comp, criadas });
  });
  return ok(`/financeiro?competencia=${comp}`, 'criado');
}

async function loteEmpresas(c: Ctx) {
  const comp = competenciaValida(campo(c, 'competencia'));
  await como(c, async (q) => {
    const criadas = await gerarFaturasEmpresas(q, { comp, por: c.user!.id });
    await auditar(q, c, 'cobrancas.lote_empresas', 'cobrancas', null, { competencia: comp, criadas });
  });
  return ok(`/financeiro?competencia=${comp}`, 'criado');
}

async function obter(q: Query, id: string): Promise<Row> {
  const [k] = await q(`${SQL_COBRANCA} where k.id = $1`, [id]);
  if (!k) throw naoEncontrado();
  return k;
}

async function ver(c: Ctx) {
  const { k, cfg } = await como(c, async (q) => ({ k: await obter(q, c.params.id!), cfg: (await q('select multa_bp, juros_mes_bp, nfse from configuracoes'))[0]! }));
  const editar = pode(c.user!.papel, 'financeiro.editar');
  const h = hoje();
  const e = encargos(k.valor_centavos, k.vencimento, h, cfg.multa_bp, cfg.juros_mes_bp);
  const aberta = k.status === 'aberta';
  const url = urlSegura(k.link_pagamento);
  return pagina(c, `Cobrança nº ${k.numero}`, html`
    <p>${link('/financeiro', '← Cobranças')}</p>
    ${cartao(k.descricao, html`${detalhes([
      ['Pagador', k.aluno_ref ? link(`/alunos/${k.aluno_ref}`, k.pagador) : k.pagador], ['Situação', seloCobranca(k as any, h)],
      ['Competência', competenciaBR(k.competencia)], ['Vencimento', dataBR(k.vencimento)], ['Valor', moeda(k.valor_centavos)],
      ...(aberta && e.atraso ? [['Atraso', `${e.atraso} dia(s)`], ['Multa + juros', moeda(e.multa + e.juros)], ['Total hoje', moeda(e.total)]] as [string, unknown][] : []),
      ...(k.status === 'paga' ? [['Pago em', dataBR(k.pago_em)], ['Valor pago', moeda(k.valor_pago_centavos)], ['Forma', k.forma]] as [string, unknown][] : []),
      ...(k.status === 'cancelada' ? [['Motivo do cancelamento', k.cancelado_motivo]] as [string, unknown][] : []),
      ...(k.desconto_centavos ? [['Desconto concedido', `${moeda(k.desconto_centavos)} — ${k.desconto_motivo}`]] as [string, unknown][] : []),
      ['NFS-e', k.nfse_numero]])}
      <p class="acoes">${k.boleto_arquivo_id ? link(`/arquivos/boleto/${k.id}`, 'Baixar boleto', 'btn sec mini') : ''}${url ? html`<a class="btn sec mini" href="${url}" rel="noreferrer" target="_blank">Abrir no gateway</a>` : ''}
        ${k.pix_copia_cola ? html`<button type="button" class="btn sec mini" data-copiar="${k.pix_copia_cola}">Copiar PIX</button>` : ''}
        ${k.status === 'paga' ? link(`/financeiro/${k.id}/recibo`, 'Baixar recibo', 'btn sec mini') : ''}
        ${editar && aberta ? link(`/financeiro/acordo?${k.aluno_id ? `aluno=${k.aluno_id}` : `empresa=${k.empresa_id}`}`, 'Fazer acordo', 'btn sec mini') : ''}
        ${editar && c.app.config.asaas && cfg.nfse?.codigo && k.gateway_id && !k.nfse_numero && (aberta || k.status === 'paga') ? botaoPost(c, `/financeiro/${k.id}/nota`, 'Emitir nota fiscal', 'sec', 'Emitir a nota fiscal desta cobrança pelo Asaas?') : ''}</p>`)}
    ${editar && (aberta || k.status === 'rascunho') && !k.gateway_id ? cartao('Dar desconto', formulario(c, { acao: `/financeiro/${k.id}/desconto`, botao: 'Aplicar desconto', compacto: true, campos: [
      { nome: 'desconto', rotulo: 'Desconto (R$)', tipo: 'money', obrigatorio: true }, { nome: 'motivo', rotulo: 'Motivo', obrigatorio: true }] })) : ''}
    ${editar && k.status === 'rascunho' ? cartao('Cancelar', formulario(c, { acao: `/financeiro/${k.id}/cancelar`, botao: 'Cancelar cobrança', compacto: true, campos: [{ nome: 'motivo', rotulo: 'Motivo', obrigatorio: true }] })) : ''}
    ${aberta && editar ? html`<div class="duas">
      ${cartao('Registrar pagamento', formulario(c, { acao: `/financeiro/${k.id}/pagar`, botao: 'Dar baixa', compacto: true, campos: [
        { nome: 'data', rotulo: 'Data', tipo: 'date', obrigatorio: true, valor: h },
        { nome: 'valor', rotulo: 'Valor pago (R$)', tipo: 'money', obrigatorio: true, valor: e.total },
        { nome: 'forma', rotulo: 'Forma', tipo: 'select', obrigatorio: true, valor: 'PIX', opcoes: FORMAS.map((f) => ({ valor: f, texto: f })) }] }))}
      ${cartao('Boleto em PDF', formulario(c, { acao: `/financeiro/${k.id}/boleto`, upload: true, botao: 'Anexar', compacto: true, campos: [{ nome: 'arquivo', rotulo: 'Arquivo', tipo: 'file', obrigatorio: true }] }))}
      ${c.app.config.asaas && !k.gateway_id ? cartao('Emitir no Asaas', formulario(c, { acao: `/financeiro/${k.id}/emitir`, botao: 'Emitir', compacto: true, campos: [
        { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, valor: 'BOLETO', opcoes: [{ valor: 'BOLETO', texto: 'Boleto' }, { valor: 'PIX', texto: 'PIX' }] }] })) : ''}
      ${cartao('Cancelar', formulario(c, { acao: `/financeiro/${k.id}/cancelar`, botao: 'Cancelar cobrança', compacto: true, campos: [{ nome: 'motivo', rotulo: 'Motivo', obrigatorio: true }] }))}
    </div>` : ''}
    ${editar && k.status === 'paga' ? cartao('Nota fiscal / estorno', html`${formulario(c, { acao: `/financeiro/${k.id}/nfse`, botao: 'Salvar número', compacto: true, campos: [{ nome: 'nfse', rotulo: 'Número da NFS-e', valor: k.nfse_numero }] })}
      ${botaoPost(c, `/financeiro/${k.id}/estornar`, 'Desfazer baixa', 'perigo', 'Voltar esta cobrança para em aberto?')}`) : ''}`);
}

/** Atualiza só se a cobrança ainda estiver na situação esperada (evita baixa em dobro). */
async function mudar(c: Ctx, acao: string, sql: string, params: unknown[], detalhe: object = {}) {
  await como(c, async (q) => {
    const r = await q(sql, [c.params.id, ...params]);
    exigir(r.length, 'A situação desta cobrança mudou. Atualize a página.');
    await auditar(q, c, acao, 'cobrancas', c.params.id, detalhe);
  });
}

async function pagadorGateway(q: Query, k: Row): Promise<Row> {
  if (k.empresa_id) {
    const [e] = await q('select id, razao_social as nome, cnpj as doc, email, gateway_cliente_id from empresas where id = $1', [k.empresa_id]);
    return { tabela: 'empresas', ...e! };
  }
  const [a] = await q('select id, nome, cpf as doc, email, gateway_cliente_id from alunos where id = $1', [k.aluno_id]);
  const [r] = await q('select r.nome, r.cpf as doc, r.email from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id where ar.aluno_id = $1 and ar.financeiro limit 1', [k.aluno_id]);
  return { tabela: 'alunos', ...a!, ...(r ?? {}), id: a!.id, gateway_cliente_id: a!.gateway_cliente_id };
}

async function emitir(c: Ctx) {
  c.app.limitador.consumir(`emitir:${c.user!.id}`, 30, 60_000);
  await emitirUma(c, c.params.id!, umDe(campo(c, 'tipo'), ['BOLETO', 'PIX']));
  return ok(`/financeiro/${c.params.id}`);
}

/** Envia uma cobrança ao Asaas, respeitando o teto de valor e o limite diário. */
async function emitirUma(c: Ctx, id: string, tipo: string) {
  const cfg = c.app.config.asaas;
  exigir(cfg, 'Peça ao administrador para conectar o Asaas em Configurações.');
  const { k, p, taxas } = await como(c, async (q) => {
    const k = await obter(q, id);
    return { k, p: await pagadorGateway(q, k), taxas: (await q('select multa_bp, juros_mes_bp, limite_emissoes_dia, teto_cobranca_centavos from configuracoes'))[0]! };
  });
  // freios contra erro ou abuso: valor máximo por cobrança e quantidade por dia
  exigir(k.valor_centavos <= taxas.teto_cobranca_centavos, `Valor acima do teto por cobrança (${moeda(taxas.teto_cobranca_centavos)}).`);
  const [dia] = await sistema(c, (q) => q("select count(*) as n from auditoria where acao = 'cobrancas.emitir' and em > now() - interval '24 hours'"));
  exigir(dia!.n < taxas.limite_emissoes_dia, 'Limite diário de emissões atingido. Tente amanhã ou fale com a plataforma.');
  exigir(k.status === 'aberta' && !k.gateway_id, 'Esta cobrança já foi emitida ou baixada.');
  exigir(p.doc, 'O pagador precisa ter CPF/CNPJ no cadastro.');
  const reserva = `emitindo:${k.id}`;
  await como(c, async (q) => {
    const r = await q("update cobrancas set gateway_id = $2 where id = $1 and gateway_id is null and status = 'aberta' returning 1", [k.id, reserva]);
    exigir(r.length, 'Esta cobrança já está sendo emitida.');
  });
  try {
    const cliente = p.gateway_cliente_id ?? (await asaas<{ id: string }>(cfg, '/customers', { name: p.nome, cpfCnpj: p.doc, email: p.email ?? undefined, externalReference: p.id })).id;
    const pg = await asaas<{ id: string; invoiceUrl?: string; bankSlipUrl?: string }>(cfg, '/payments', {
      customer: cliente, billingType: tipo, value: k.valor_centavos / 100, dueDate: k.vencimento, description: k.descricao, externalReference: k.id,
      fine: { value: taxas.multa_bp / 100 }, interest: { value: taxas.juros_mes_bp / 100 },
    });
    await como(c, async (q) => {
      await q(`update ${p.tabela} set gateway_cliente_id = $2 where id = $1`, [p.id, cliente]);
      await q('update cobrancas set gateway_id = $2, link_pagamento = $3 where id = $1', [k.id, pg.id, pg.bankSlipUrl ?? pg.invoiceUrl ?? null]);
      await auditar(q, c, 'cobrancas.emitir', 'cobrancas', k.id, { tipo });
    });
    if (tipo === 'PIX') {
      const pix = (await asaas<{ payload?: string }>(cfg, `/payments/${pg.id}/pixQrCode`)).payload ?? null;
      await como(c, (q) => q('update cobrancas set pix_copia_cola = $2 where id = $1', [k.id, pix]));
    }
  } catch (e) {
    await como(c, (q) => q('update cobrancas set gateway_id = null where id = $1 and gateway_id = $2', [k.id, reserva]));
    throw e;
  }
}

/** Botão único para mandar ao Asaas as parcelas a vencer de um aluno. */
export function enviarParcelas(c: Ctx, aluno: string, quantas: number): Html | string {
  if (!quantas || !pode(c.user!.papel, 'financeiro.editar')) return '';
  if (!c.app.config.asaas)
    return html`<p class="dica">Para gerar boleto ou PIX automático, ${pode(c.user!.papel, 'configuracoes') ? link('/configuracoes', 'conecte a conta do Asaas') : 'peça ao administrador para conectar o Asaas'}.</p>`;
  return html`<form method="post" action="/financeiro/emitir-aluno" class="filtros" data-confirmar="Enviar ${quantas} parcela(s) a vencer para o Asaas?">${csrf(c)}<input type="hidden" name="aluno" value="${aluno}">
    <select name="tipo" aria-label="Tipo de cobrança"><option value="BOLETO">Boleto</option><option value="PIX">PIX</option></select><button class="btn sec">Enviar ${quantas} parcela(s) ao Asaas</button></form>`;
}

async function emitirDoAluno(c: Ctx) {
  exigir(c.app.config.asaas, 'Peça ao administrador para conectar o Asaas em Configurações.');
  c.app.limitador.consumir(`emitir-aluno:${c.user!.id}`, 10, 60_000);
  const aluno = uuid(campo(c, 'aluno'), 'aluno');
  const tipo = umDe(campo(c, 'tipo'), ['BOLETO', 'PIX']);
  const lista = await como(c, (q) => q("select id from cobrancas where aluno_id = $1 and status = 'aberta' and gateway_id is null and vencimento >= $2 order by vencimento limit 36", [aluno, hoje()]));
  exigir(lista.length, 'Não há parcelas a vencer para enviar.');
  let enviadas = 0;
  let problema = '';
  for (const k of lista) {
    try {
      await emitirUma(c, k.id, tipo);
      enviadas++;
    } catch (e) {
      // para na primeira recusa: o que já foi continua valendo e o botão envia só o restante
      const motivo = e instanceof Erro ? e.message : 'Não foi possível falar com o Asaas.';
      if (!enviadas) throw new Erro(e instanceof Erro ? e.status : 502, motivo);
      problema = motivo;
      break;
    }
  }
  return pagina(c, 'Envio ao Asaas', cartao('Resultado', html`
    <p class="aviso ${problema ? 'atencao' : 'bom'}">${enviadas} de ${lista.length} parcela(s) enviada(s).${problema ? ` Parou porque: ${problema}` : ''}</p>
    <p class="acoes">${link(`/financeiro?aluno=${aluno}`, 'Ver cobranças', 'btn')} ${link(`/alunos/${aluno}`, 'Voltar ao aluno', 'btn sec')}</p>`));
}

const PAGOS = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

/** Aviso do Asaas. O token autentica; o conteúdo NÃO é confiado: a situação é reconsultada na API. */
async function webhook(c: Ctx) {
  const cfg = c.app.config.asaas;
  if (!cfg?.webhookHash) throw new Erro(503, 'Integração não configurada.');
  c.app.limitador.consumir(`webhook:${c.ip}`, 300, 60_000);
  if (!iguais(sha256(c.req.headers.get('asaas-access-token') ?? ''), cfg.webhookHash)) throw new Erro(401, 'Não autorizado.');
  const corpo = (await c.req.json().catch(() => null)) as { id?: string; event?: string; payment?: { id?: string } } | null;
  const pid = corpo?.payment?.id;
  if (!pid || !/^[\w-]{3,60}$/.test(pid)) return new Response('ok');
  const evento = String(corpo?.id ?? `${corpo?.event}:${pid}`).slice(0, 120);
  const [visto] = await sistema(c, (q) => q('select 1 from webhook_eventos where id = $1', [evento]));
  if (visto) return new Response('ok');
  const real = await asaas<{ status: string; value: number; paymentDate?: string; clientPaymentDate?: string; billingType?: string; deleted?: boolean }>(cfg, `/payments/${pid}`);
  await sistema(c, async (q) => {
    const novo = await q('insert into webhook_eventos (id) values ($1) on conflict do nothing returning 1', [evento]);
    if (!novo.length) return;
    let mudou: Row[] = [];
    if (PAGOS.includes(real.status) && !real.deleted) {
      const forma = real.billingType === 'PIX' ? 'PIX' : real.billingType === 'BOLETO' ? 'Boleto' : 'Cartão';
      mudou = await q(`update cobrancas set status = 'paga', pago_em = $2, valor_pago_centavos = $3, forma = $4 where gateway_id = $1 and status in ('aberta','renegociada') returning id`,
        [pid, real.clientPaymentDate ?? real.paymentDate ?? hoje(), Math.round(real.value * 100), forma]);
    } else if (['REFUNDED', 'CHARGEBACK_REQUESTED'].includes(real.status)) {
      mudou = await q(`update cobrancas set status = 'aberta', pago_em = null, valor_pago_centavos = null, forma = null where gateway_id = $1 and status = 'paga' returning id`, [pid]);
    }
    for (const m of mudou) await auditar(q, c, 'cobrancas.webhook', 'cobrancas', m.id, { situacao: real.status });
  });
  return new Response('ok');
}

export const rotasFinanceiro: Rota[] = [
  rota('GET', '/financeiro', 'financeiro.ler', lista),
  rota('GET', '/financeiro/nova', 'financeiro.editar', formNova),
  rota('POST', '/financeiro', 'financeiro.editar', criar),
  rota('GET', '/financeiro/lote', 'financeiro.editar', formLote),
  rota('POST', '/financeiro/lote/alunos', 'financeiro.editar', loteAlunos),
  rota('POST', '/financeiro/lote/empresas', 'financeiro.editar', loteEmpresas),
  rota('GET', '/financeiro/:id', 'financeiro.ler', ver),
  rota('POST', '/financeiro/:id/pagar', 'financeiro.editar', async (c) => {
    const d = data(campo(c, 'data'), 'data de pagamento');
    exigir(d <= hoje(), 'A data do pagamento não pode ser futura.');
    const v = centavos(campo(c, 'valor'), 'valor pago');
    const forma = umDe(campo(c, 'forma'), FORMAS);
    await mudar(c, 'cobrancas.pagar', "update cobrancas set status='paga', pago_em=$2, valor_pago_centavos=$3, forma=$4 where id=$1 and status='aberta' returning 1", [d, v, forma], { valor: v, forma });
    return ok(`/financeiro/${c.params.id}`, 'pago');
  }),
  rota('POST', '/financeiro/:id/cancelar', 'financeiro.editar', async (c) => {
    const motivo = obrigatorio(campo(c, 'motivo'), 'Motivo', 200);
    await mudar(c, 'cobrancas.cancelar', "update cobrancas set status='cancelada', cancelado_motivo=$2 where id=$1 and status in ('aberta','rascunho') returning 1", [motivo]);
    return ok(`/financeiro/${c.params.id}`, 'cancelado');
  }),
  rota('POST', '/financeiro/:id/estornar', 'financeiro.editar', async (c) => {
    await mudar(c, 'cobrancas.desfazer_baixa', "update cobrancas set status='aberta', pago_em=null, valor_pago_centavos=null, forma=null where id=$1 and status='paga' returning 1", []);
    return ok(`/financeiro/${c.params.id}`);
  }),
  rota('POST', '/financeiro/:id/nfse', 'financeiro.editar', async (c) => {
    await mudar(c, 'cobrancas.nfse', 'update cobrancas set nfse_numero=$2 where id=$1 returning 1', [campo(c, 'nfse').slice(0, 40) || null]);
    return ok(`/financeiro/${c.params.id}`);
  }),
  rota('POST', '/financeiro/:id/boleto', 'financeiro.editar', async (c) => {
    const arq = await receberArquivo(c, 'arquivo');
    await como(c, async (q) => {
      await obter(q, c.params.id!);
      const id = await gravarArquivo(q, c, arq);
      await q('update cobrancas set boleto_arquivo_id = $2 where id = $1', [c.params.id, id]);
      await auditar(q, c, 'cobrancas.anexar_boleto', 'cobrancas', c.params.id);
    });
    return ok(`/financeiro/${c.params.id}`, 'enviado');
  }),
  rota('POST', '/financeiro/:id/emitir', 'financeiro.editar', emitir),
  rota('POST', '/financeiro/emitir-aluno', 'financeiro.editar', emitirDoAluno),
  rota('POST', '/api/webhooks/asaas', 'publico', webhook, { semCsrf: true }),
];
