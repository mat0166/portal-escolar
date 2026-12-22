/** Área do aluno, dos pais/responsáveis e das empresas. Cada consulta passa pelo RLS. */
import { auditar } from '../core/audit.ts';
import { conferirSenha, sha256 } from '../core/crypto.ts';
import type { Query, Row } from '../core/db.ts';
import { gravarArquivo, receberArquivo } from '../core/files.ts';
import { dataBR, dataHora, encargos, hoje, moeda } from '../core/format.ts';
import { html, urlSegura } from '../core/html.ts';
import { campo, como, Erro, naoEncontrado, ok, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { exigir, obrigatorio, umDe, uuid } from '../core/validate.ts';
import { botaoPost, cartao, formulario, link, numero, selo, seloCobranca, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';
import { corpoContrato, obterContrato } from './documentos.ts';
import { boletimDe, tabelaBoletim } from './painel.ts';
import { tabelaHistorico } from './extras.ts';

const TIPOS_SOLICITACAO = ['Declaração de matrícula', 'Declaração de frequência', 'Histórico / boletim', 'Segunda via de boleto', 'Negociação de pagamento', 'Atualização cadastral', 'Outro'];

const ehEmpresa = (c: Ctx) => c.user!.papel === 'empresa';
const soFamilia = (c: Ctx) => {
  if (ehEmpresa(c)) throw new Erro(403, 'Disponível apenas para alunos e responsáveis.');
};
const tem = (c: Ctx, m: string) => c.app.org!.modulos.includes(m);
const meusAlunos = (q: Query) => q('select id, nome, matricula from alunos where id in (select app_alunos()) order by nome');
const minhasCobrancas = (q: Query) =>
  q(`select k.*, coalesce(a.nome, e.razao_social) as pagador from cobrancas k left join alunos a on a.id=k.aluno_id left join empresas e on e.id=k.empresa_id
      where k.status in ('aberta','paga') and (k.aluno_id in (select app_alunos()) or k.empresa_id = app_empresa()) order by (k.status='aberta') desc, k.vencimento`);

/** Os meios de pagamento disponíveis para uma cobrança em aberto. */
function botoesPagar(k: Row, tamanho = 'mini') {
  const url = urlSegura(k.link_pagamento);
  return html`${k.boleto_arquivo_id ? link(`/arquivos/boleto/${k.id}`, 'Baixar boleto', `btn ${tamanho}`) : ''}
    ${k.pix_copia_cola ? html`<button type="button" class="btn sec ${tamanho}" data-copiar="${k.pix_copia_cola}">Copiar PIX</button>` : ''}
    ${url ? html`<a class="btn sec ${tamanho}" href="${url}" target="_blank" rel="noreferrer">Pagar online</a>` : ''}
    ${!k.boleto_arquivo_id && !url && !k.pix_copia_cola ? html`<small>Procure a secretaria</small>` : ''}`;
}

function tabelaPagamentos(c: Ctx, linhas: Row[], cfg: Row, variosNomes: boolean) {
  const h = hoje();
  return tabela([...(variosNomes ? ['Aluno'] : []), 'Descrição', 'Vencimento', 'Valor', 'Situação', 'Pagar'], linhas.map((k) => {
    const e = encargos(k.valor_centavos, k.vencimento, h, cfg.multa_bp, cfg.juros_mes_bp);
    const url = urlSegura(k.link_pagamento);
    const aberta = k.status === 'aberta';
    return [...(variosNomes ? [k.pagador] : []), k.descricao, dataBR(k.vencimento),
      html`${moeda(k.valor_centavos)}${aberta && e.atraso ? html`<br><small>Hoje: ${moeda(e.total)} (multa e juros)</small>` : ''}${k.status === 'paga' ? html`<br><small>Pago em ${dataBR(k.pago_em)}</small>` : ''}`,
      seloCobranca(k as any, h),
      aberta ? html`<div class="acoes">${botoesPagar(k)}</div>` : link(`/portal/recibo/${k.id}`, 'Recibo', 'btn sec mini')];
  }), 'Nenhuma cobrança.');
}

async function inicioPortal(c: Ctx) {
  const h = hoje();
  const r = await como(c, async (q) => ({
    alunos: await meusAlunos(q),
    cobrancas: await minhasCobrancas(q),
    cfg: (await q('select multa_bp, juros_mes_bp from configuracoes'))[0]!,
    avisos: await q('select titulo, corpo, criado_em from comunicados order by criado_em desc limit 5'),
    contratos: await q("select k.id, k.titulo, a.nome from contratos k join alunos a on a.id=k.aluno_id where k.status='pendente' and k.aluno_id in (select app_alunos())"),
    faltando: await q(`select a.nome, string_agg(t.nome, ', ') as docs from alunos a cross join tipos_documento t
        where a.id in (select app_alunos()) and t.obrigatorio and not exists (select 1 from documentos d where d.aluno_id=a.id and d.tipo_id=t.id and d.status <> 'recusado' and d.excluido_em is null) group by a.nome`),
    empresa: ehEmpresa(c) ? await q(`select a.nome, k.inicio, k.fim,
        (select round(100.0 * count(*) filter (where p.situacao <> 'falta') / nullif(count(*),0)) from presencas p where p.aluno_id=a.id) as freq
        from contratos_aprendizagem k join alunos a on a.id=k.aluno_id where k.empresa_id = app_empresa() and k.status='ativo' and k.excluido_em is null order by a.nome`) : [],
  }));
  const abertas = r.cobrancas.filter((k) => k.status === 'aberta');
  const vencidas = abertas.filter((k) => k.vencimento < h);
  const proxima = abertas.find((k) => k.vencimento >= h);
  // em destaque: o atraso mais antigo ou, se estiver em dia, o próximo vencimento
  const destaque = vencidas[0] ?? proxima;
  const total = destaque ? encargos(destaque.valor_centavos, destaque.vencimento, h, r.cfg.multa_bp, r.cfg.juros_mes_bp).total : 0;
  const fin = tem(c, 'financeiro');
  return pagina(c, `Olá, ${c.user!.nome.split(' ')[0]}`, html`
    ${!fin ? '' : destaque ? html`<section class="cartao destaque ${vencidas.length ? 'atrasado' : ''}">
        <span>${vencidas.length ? 'Pagamento em atraso' : 'Próximo pagamento'}</span><strong>${moeda(total)}</strong>
        <p>${destaque.descricao} · ${destaque.pagador}<br>${vencidas.length ? 'Venceu' : 'Vence'} em ${dataBR(destaque.vencimento)}${total > destaque.valor_centavos ? ' · valor com multa e juros' : ''}</p>
        <div class="acoes">${botoesPagar(destaque, '')}</div></section>` : html`<p class="aviso bom">Nenhum pagamento em aberto. Tudo em dia!</p>`}
    ${fin && vencidas.length ? html`<p class="aviso critico">Há ${vencidas.length} pagamento(s) vencido(s). ${link('/portal/pagamentos', 'Ver agora')}</p>` : ''}
    ${(tem(c, 'contratos') ? r.contratos : []).map((k) => html`<p class="aviso atencao">Contrato aguardando aceite: ${link(`/portal/contratos/${k.id}`, `${k.titulo} — ${k.nome}`)}</p>`)}
    ${(tem(c, 'documentos') ? r.faltando : []).map((f) => html`<p class="aviso atencao">${f.nome}: falta enviar ${f.docs}. ${link('/portal/documentos', 'Enviar')}</p>`)}
    ${!fin ? '' : html`<div class="numeros">
      ${numero('Próximo vencimento', proxima ? dataBR(proxima.vencimento) : '—', proxima ? moeda(proxima.valor_centavos) : 'Nada a vencer', '', 'relogio')}
      ${numero('Em atraso', String(vencidas.length), moeda(vencidas.reduce((s, k) => s + k.valor_centavos, 0)), vencidas.length ? 'critico' : 'bom', vencidas.length ? 'alerta' : 'check')}
    </div>`}
    ${ehEmpresa(c)
      ? cartao('Aprendizes', tabela(['Nome', 'Início', 'Fim', 'Frequência'], r.empresa.map((a) => [a.nome, dataBR(a.inicio), dataBR(a.fim), a.freq === null ? '—' : `${a.freq}%`]), 'Nenhum contrato ativo.'))
      : cartao('Alunos', tabela(['Matrícula', 'Nome'], r.alunos.map((a) => [a.matricula, a.nome]), 'Nenhum aluno vinculado. Fale com a secretaria.'))}
    ${tem(c, 'comunicados') ? cartao('Comunicados', r.avisos.length ? html`${r.avisos.map((a) => html`<h3>${a.titulo} <small>${dataHora(a.criado_em)}</small></h3><p class="texto-longo">${a.corpo}</p>`)}` : html`<p class="vazio">Sem comunicados.</p>`) : ''}`);
}

async function pagamentosPortal(c: Ctx) {
  const r = await como(c, async (q) => ({ linhas: await minhasCobrancas(q), cfg: (await q('select multa_bp, juros_mes_bp from configuracoes'))[0]! }));
  const nomes = new Set(r.linhas.map((l) => l.pagador)).size > 1;
  return pagina(c, ehEmpresa(c) ? 'Faturas' : 'Pagamentos', cartao('Cobranças', tabelaPagamentos(c, r.linhas, r.cfg, nomes)));
}

async function documentosPortal(c: Ctx) {
  const r = await como(c, async (q) => ({
    alunos: await meusAlunos(q),
    tipos: await q('select id, nome from tipos_documento order by obrigatorio desc, nome'),
    docs: await q(`select d.id, d.titulo, d.status, d.enviado_em, t.nome as tipo, a.nome as aluno from documentos d join tipos_documento t on t.id=d.tipo_id left join alunos a on a.id=d.aluno_id
        where d.excluido_em is null and (d.aluno_id in (select app_alunos()) or d.empresa_id = app_empresa()) order by d.enviado_em desc`),
    contratos: await q('select k.id, k.titulo, k.status, k.criado_em, a.nome as aluno from contratos k join alunos a on a.id=k.aluno_id where k.aluno_id in (select app_alunos()) order by k.criado_em desc'),
  }));
  return pagina(c, 'Documentos e contratos', html`
    ${ehEmpresa(c) || !tem(c, 'contratos') ? '' : cartao('Contratos e declarações', tabela(['Aluno', 'Título', 'Emitido em', 'Situação', ''], r.contratos.map((k) => [k.aluno, k.titulo, dataHora(k.criado_em), selo(k.status), link(`/portal/contratos/${k.id}`, k.status === 'pendente' ? 'Ler e aceitar' : 'Abrir')]), 'Nenhum contrato.'))}
    ${!tem(c, 'documentos') ? '' : cartao('Arquivos', tabela(['Aluno', 'Tipo', 'Título', 'Enviado em', 'Situação', ''], r.docs.map((d) => [d.aluno ?? '—', d.tipo, d.titulo, dataHora(d.enviado_em), selo(d.status), link(`/arquivos/documento/${d.id}`, 'Baixar', 'btn sec mini')]), 'Nenhum documento.'))}
    ${tem(c, 'documentos') && !ehEmpresa(c) && r.alunos.length ? cartao('Enviar documento à secretaria', formulario(c, { acao: '/portal/documentos', upload: true, botao: 'Enviar', campos: [
      { nome: 'aluno', rotulo: 'Aluno', tipo: 'select', obrigatorio: true, opcoes: r.alunos.map((a) => ({ valor: a.id, texto: a.nome })), valor: r.alunos.length === 1 ? r.alunos[0]!.id : '' },
      { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, opcoes: r.tipos.map((t) => ({ valor: t.id, texto: t.nome })) },
      { nome: 'arquivo', rotulo: 'Arquivo', tipo: 'file', obrigatorio: true }] })) : ''}`);
}

async function enviarPortal(c: Ctx) {
  soFamilia(c);
  c.app.limitador.consumir(`upload:${c.user!.id}`, 15, 10 * 60_000);
  const aluno = uuid(campo(c, 'aluno'), 'aluno'), tipo = uuid(campo(c, 'tipo'), 'tipo');
  const arq = await receberArquivo(c, 'arquivo');
  await como(c, async (q) => {
    exigir((await q('select 1 from alunos where id = $1 and id in (select app_alunos())', [aluno])).length, 'Aluno inválido.');
    const [t] = await q('select nome from tipos_documento where id = $1', [tipo]);
    exigir(t, 'Tipo inválido.');
    const arquivo = await gravarArquivo(q, c, arq);
    // sem "returning": o RLS já conferiu a inclusão
    await q(`insert into documentos (aluno_id, tipo_id, arquivo_id, titulo, status, visivel_portal, enviado_por) values ($1,$2,$3,$4,'pendente',true,$5)`, [aluno, tipo, arquivo, t.nome, c.user!.id]);
    await auditar(q, c, 'portal.enviar_documento', 'alunos', aluno);
  });
  return ok('/portal/documentos', 'enviado');
}

async function verContrato(c: Ctx, erro = '') {
  soFamilia(c);
  const { k, pode } = await como(c, async (q) => {
    const k = await obterContrato(q, c.params.id!);
    return { k, pode: (await q('select app_pode_aceitar($1) as p', [k.aluno_id]))[0]!.p as boolean };
  });
  return pagina(c, 'Contrato', html`
    <p>${link('/portal/documentos', '← Documentos')}</p>
    ${erro ? html`<p class="aviso critico" role="alert">${erro}</p>` : ''}
    ${corpoContrato(k)}
    ${k.status !== 'pendente' ? '' : !pode
      ? html`<p class="aviso atencao">Menores de 18 anos não assinam sozinhos: o aceite deve ser feito pelo responsável.</p>`
      : cartao('Aceite eletrônico', html`<form method="post" action="/portal/contratos/${k.id}/aceitar" class="grade">
          <input type="hidden" name="_csrf" value="${c.sessao!.csrf}"><input type="hidden" name="sha" value="${k.sha256}">
          <label class="marcar largo"><input type="checkbox" name="li" value="1" required> <span>Li o texto acima por inteiro e concordo com ele.</span></label>
          <label class="campo"><span>Confirme sua senha</span><input type="password" name="senha" required autocomplete="current-password"></label>
          <div class="largo"><button class="btn">Aceitar contrato</button></div></form>`)}`, erro ? 400 : 200);
}

async function aceitar(c: Ctx) {
  soFamilia(c);
  c.app.limitador.consumir(`aceite:${c.user!.id}`, 6, 15 * 60_000);
  if (!campo(c, 'li')) return verContrato(c, 'Marque que leu e concorda.');
  const [u] = await sistema(c, (q) => q('select senha_hash from usuarios where id = $1', [c.user!.id]));
  if (!(await conferirSenha(c.form!.get('senha')?.toString() ?? '', u!.senha_hash))) return verContrato(c, 'Senha incorreta.');
  await como(c, async (q) => {
    const k = await obterContrato(q, c.params.id!);
    exigir(campo(c, 'sha') === k.sha256 && sha256(k.corpo) === k.sha256, 'O documento mudou. Abra novamente.');
    const r = await q(`update contratos set status='aceito', aceito_por=$2, aceito_em=now(), aceito_ip=$3, aceito_nome=$4 where id=$1 and status='pendente' returning 1`, [k.id, c.user!.id, c.ip, c.user!.nome]);
    if (!r.length) throw new Erro(403, 'Você não pode aceitar este contrato.');
    await auditar(q, c, 'contratos.aceitar', 'contratos', k.id, { sha256: k.sha256 });
  });
  return ok(`/portal/contratos/${c.params.id}`, 'aceito');
}

async function academico(c: Ctx) {
  soFamilia(c);
  const r = await como(c, async (q) => {
    const alunos = await meusAlunos(q);
    const boletins: [Row, Row[], Row[]][] = [];
    for (const a of alunos) boletins.push([a, await boletimDe(q, a.id),
      await q('select periodo, curso, disciplina, nota, frequencia from historico_escolar where aluno_id = $1 order by periodo desc, disciplina', [a.id])]);
    return boletins;
  });
  return pagina(c, 'Frequência e notas', html`${r.length ? r.map(([a, l, h]) => cartao(a.nome, html`${tabelaBoletim(l)}${h.length ? html`<h3>Períodos anteriores</h3>${tabelaHistorico(h)}` : ''}`)) : html`<p class="vazio">Nenhum aluno vinculado.</p>`}`);
}

async function solicitacoesPortal(c: Ctx) {
  soFamilia(c);
  const r = await como(c, async (q) => ({
    alunos: await meusAlunos(q),
    lista: await q('select s.*, a.nome from solicitacoes s join alunos a on a.id=s.aluno_id where s.aluno_id in (select app_alunos()) order by s.criada_em desc'),
  }));
  return pagina(c, 'Solicitações', html`
    ${r.alunos.length ? cartao('Nova solicitação', formulario(c, { acao: '/portal/solicitacoes', botao: 'Enviar', campos: [
      { nome: 'aluno', rotulo: 'Aluno', tipo: 'select', obrigatorio: true, opcoes: r.alunos.map((a) => ({ valor: a.id, texto: a.nome })), valor: r.alunos.length === 1 ? r.alunos[0]!.id : '' },
      { nome: 'tipo', rotulo: 'O que você precisa', tipo: 'select', obrigatorio: true, opcoes: TIPOS_SOLICITACAO.map((t) => ({ valor: t, texto: t })) },
      { nome: 'mensagem', rotulo: 'Detalhes', tipo: 'textarea', max: 1000 }] })) : ''}
    ${cartao('Minhas solicitações', tabela(['Aluno', 'Pedido', 'Enviado em', 'Situação', 'Resposta'], r.lista.map((s) => [s.nome, s.tipo, dataHora(s.criada_em), selo(s.status), s.resposta ?? '—']), 'Nenhuma solicitação.'))}`);
}

// ---------- lado da secretaria ----------
async function filaSolicitacoes(c: Ctx) {
  const lista = await como(c, (q) => q(`select s.*, a.nome from solicitacoes s join alunos a on a.id=s.aluno_id order by (s.status in ('aberta','em_analise')) desc, s.criada_em desc limit 200`));
  return pagina(c, 'Solicitações de alunos e responsáveis', html`${lista.length ? lista.map((s) => cartao(`${s.tipo} — ${s.nome}`, html`
    <p>${selo(s.status)} <small>${dataHora(s.criada_em)}</small></p>${s.mensagem ? html`<p class="texto-longo">${s.mensagem}</p>` : ''}
    ${formulario(c, { acao: `/solicitacoes/${s.id}`, botao: 'Responder', compacto: true, campos: [
      { nome: 'status', rotulo: 'Situação', tipo: 'select', obrigatorio: true, valor: s.status === 'aberta' ? 'em_analise' : s.status, opcoes: [{ valor: 'em_analise', texto: 'Em análise' }, { valor: 'concluida', texto: 'Concluída' }, { valor: 'recusada', texto: 'Recusada' }] },
      { nome: 'resposta', rotulo: 'Resposta', valor: s.resposta, max: 500 }] })}`)) : html`<p class="vazio">Nenhuma solicitação.</p>`}`);
}

export const rotasPortal: Rota[] = [
  rota('GET', '/portal', 'portal', inicioPortal),
  rota('GET', '/portal/pagamentos', 'portal', pagamentosPortal),
  rota('GET', '/portal/documentos', 'portal', documentosPortal),
  rota('POST', '/portal/documentos', 'portal', enviarPortal),
  rota('GET', '/portal/contratos/:id', 'portal', (c) => verContrato(c)),
  rota('POST', '/portal/contratos/:id/aceitar', 'portal', aceitar),
  rota('GET', '/portal/academico', 'portal', academico),
  rota('GET', '/portal/solicitacoes', 'portal', solicitacoesPortal),
  rota('POST', '/portal/solicitacoes', 'portal', async (c) => {
    soFamilia(c);
    c.app.limitador.consumir(`solicitacao:${c.user!.id}`, 10, 60 * 60_000);
    const aluno = uuid(campo(c, 'aluno'), 'aluno');
    const tipo = umDe(campo(c, 'tipo'), TIPOS_SOLICITACAO);
    await como(c, async (q) => {
      exigir((await q('select 1 from alunos where id = $1 and id in (select app_alunos())', [aluno])).length, 'Aluno inválido.');
      await q('insert into solicitacoes (aluno_id, solicitante_id, tipo, mensagem) values ($1,$2,$3,$4)', [aluno, c.user!.id, tipo, campo(c, 'mensagem').slice(0, 1000) || null]);
      await auditar(q, c, 'portal.solicitar', 'alunos', aluno);
    });
    return ok('/portal/solicitacoes', 'enviado');
  }),
  rota('GET', '/solicitacoes', 'solicitacoes', filaSolicitacoes),
  rota('POST', '/solicitacoes/:id', 'solicitacoes', async (c) => {
    const s = umDe(campo(c, 'status'), ['em_analise', 'concluida', 'recusada']);
    await como(c, async (q) => {
      const r = await q('update solicitacoes set status=$2, resposta=$3, respondida_em=now() where id=$1 returning 1', [c.params.id, s, campo(c, 'resposta').slice(0, 500) || null]);
      if (!r.length) throw naoEncontrado();
      await auditar(q, c, 'solicitacoes.responder', 'solicitacoes', c.params.id, { status: s });
    });
    return ok('/solicitacoes');
  }),
];
