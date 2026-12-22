import { auditar } from '../core/audit.ts';
import { sha256 } from '../core/crypto.ts';
import type { Query, Row } from '../core/db.ts';
import { gravarArquivo, lerArquivo, receberArquivo, respostaArquivo } from '../core/files.ts';
import { cpfMascarado, dataBR, dataHora, hoje } from '../core/format.ts';
import { html } from '../core/html.ts';
import { busca, campo, como, naoEncontrado, ok, redirecionar, rota, type Ctx, type Rota } from '../core/http.ts';
import { exigir, obrigatorio, umDe, uuid, UUID } from '../core/validate.ts';
import { alunoEscolhido, botaoPost, cartao, detalhes, formulario, link, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

const listaTipos = async (q: Query) => (await q('select id, nome from tipos_documento order by nome')).map((t) => ({ valor: t.id, texto: t.nome }));

async function documentos(c: Ctx) {
  const aluno = UUID.test(busca(c, 'aluno')) ? busca(c, 'aluno') : null;
  const status = ['pendente', 'aprovado', 'recusado'].includes(busca(c, 'status')) ? busca(c, 'status') : null;
  const r = await como(c, async (q) => ({
    docs: await q(`select d.id, d.titulo, d.status, d.visivel_portal, d.enviado_em, t.nome as tipo, a.id as aluno_id, a.nome as aluno, e.razao_social as empresa
                     from documentos d join tipos_documento t on t.id = d.tipo_id left join alunos a on a.id = d.aluno_id left join empresas e on e.id = d.empresa_id
                    where d.excluido_em is null and ($1::uuid is null or d.aluno_id = $1) and ($2::text is null or d.status = $2)
                    order by (d.status = 'pendente') desc, d.enviado_em desc limit 200`, [aluno, status]),
    escolhido: await alunoEscolhido(q, aluno ?? ''),
    tipos: await listaTipos(q),
    empresas: (await q('select id, razao_social from empresas where excluido_em is null order by 2')).map((e) => ({ valor: e.id, texto: e.razao_social })),
  }));
  return pagina(c, 'Documentos', html`
    <p class="acoes">${link('/documentos/lote', 'Enviar vários ou fotografar', 'btn sec mini')}${link('/documentos/fila', 'A classificar', 'btn sec mini')}</p>
    ${cartao('Enviar documento', formulario(c, { acao: '/documentos', upload: true, botao: 'Enviar', campos: [
      { nome: 'aluno', rotulo: 'Aluno', tipo: 'busca', fonte: 'alunos', ...r.escolhido },
      { nome: 'empresa', rotulo: 'ou Empresa', tipo: 'select', opcoes: r.empresas },
      { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, opcoes: r.tipos },
      { nome: 'titulo', rotulo: 'Título', obrigatorio: true },
      { nome: 'arquivo', rotulo: 'Arquivo', tipo: 'file', obrigatorio: true },
      { nome: 'visivel', rotulo: 'Visível no portal', tipo: 'checkbox', valor: true }] }))}
    ${cartao('Arquivos', html`
      <form class="filtros" method="get"><select name="status" aria-label="Situação"><option value="">Todas as situações</option>${['pendente', 'aprovado', 'recusado'].map((s) => html`<option ${s === status ? 'selected' : ''}>${s}</option>`)}</select>
        ${aluno ? html`<input type="hidden" name="aluno" value="${aluno}">` : ''}<button class="btn sec">Filtrar</button></form>
      ${tabela(['Titular', 'Tipo', 'Título', 'Enviado em', 'Situação', 'Ações'], r.docs.map((d) => [
        d.aluno_id ? link(`/alunos/${d.aluno_id}`, d.aluno) : d.empresa, d.tipo,
        html`${d.titulo}${d.visivel_portal ? '' : html` <small>(interno)</small>`}`, dataHora(d.enviado_em), selo(d.status),
        html`<div class="acoes"><a class="btn sec mini" href="/arquivos/documento/${d.id}">Baixar</a>
          ${d.status === 'pendente' ? html`${botaoPost(c, `/documentos/${d.id}/situacao`, 'Aprovar', 'sec', undefined, { status: 'aprovado' })}${botaoPost(c, `/documentos/${d.id}/situacao`, 'Recusar', 'sec', undefined, { status: 'recusado' })}` : ''}
          ${botaoPost(c, `/documentos/${d.id}/remover`, 'Excluir', 'perigo', 'Excluir este documento?')}</div>`]), 'Nenhum documento.')}`)}`);
}

async function enviarDocumento(c: Ctx) {
  const aluno = campo(c, 'aluno'), empresa = campo(c, 'empresa');
  exigir(!!aluno !== !!empresa, 'Escolha um aluno OU uma empresa.');
  const titulo = obrigatorio(campo(c, 'titulo'), 'Título', 120);
  const tipo = uuid(campo(c, 'tipo'), 'tipo');
  const arq = await receberArquivo(c, 'arquivo');
  await como(c, async (q) => {
    const arquivoId = await gravarArquivo(q, c, arq);
    const [d] = await q(`insert into documentos (aluno_id, empresa_id, tipo_id, arquivo_id, titulo, visivel_portal, enviado_por) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [aluno ? uuid(aluno, 'aluno') : null, empresa ? uuid(empresa, 'empresa') : null, tipo, arquivoId, titulo, campo(c, 'visivel') === '1', c.user!.id]);
    await auditar(q, c, 'documentos.enviar', 'documentos', d!.id);
  });
  return ok(`/documentos${aluno ? `?aluno=${aluno}` : ''}`, 'enviado');
}

/** Único caminho para um arquivo sair do servidor: confere a permissão (RLS) e registra quem baixou. */
async function baixar(c: Ctx, tipo: 'documento' | 'boleto') {
  const papel = c.user!.papel;
  c.app.limitador.consumir(`download:${c.user!.id}`, 60, 60_000);
  const arq = await como(c, async (q) => {
    const sql = tipo === 'documento'
      ? 'select f.* from documentos d join arquivos f on f.id = d.arquivo_id where d.id = $1 and d.excluido_em is null'
      : 'select f.* from cobrancas d join arquivos f on f.id = d.boleto_arquivo_id where d.id = $1';
    const [r] = await q(sql, [c.params.id]);
    // financeiro e professor não abrem prontuário de aluno
    if (!r || (tipo === 'documento' && (papel === 'financeiro' || papel === 'professor'))) throw naoEncontrado();
    await auditar(q, c, `${tipo}.baixar`, tipo === 'documento' ? 'documentos' : 'cobrancas', c.params.id);
    return r;
  });
  return respostaArquivo(arq, await lerArquivo(c.app, arq));
}

// ---------- contratos ----------

export async function preencher(q: Query, modelo: string, alunoId: string): Promise<string> {
  const [a] = await q(`select a.*, e.razao_social as empresa from alunos a left join empresas e on e.id = a.empresa_id where a.id = $1 and a.excluido_em is null`, [alunoId]);
  exigir(a, 'Aluno não encontrado.');
  const [r] = await q('select r.nome, r.cpf from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id where ar.aluno_id = $1 order by ar.financeiro desc limit 1', [alunoId]);
  const [m] = await q("select t.nome as turma, c.nome as curso from matriculas m join turmas t on t.id = m.turma_id join cursos c on c.id = t.curso_id where m.aluno_id = $1 and m.status = 'ativa' order by m.data desc limit 1", [alunoId]);
  const [cfg] = await q('select nome_instituicao, cnpj from configuracoes');
  const cpf = (v?: string) => (v ? v.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : '—');
  const valores: Record<string, string> = {
    'aluno.nome': a.nome, 'aluno.cpf': cpf(a.cpf), 'aluno.matricula': String(a.matricula), 'aluno.nascimento': dataBR(a.data_nascimento),
    'responsavel.nome': r?.nome ?? '—', 'responsavel.cpf': cpf(r?.cpf), curso: m?.curso ?? '—', turma: m?.turma ?? '—', empresa: a.empresa ?? '—',
    instituicao: cfg!.nome_instituicao, cnpj: cfg!.cnpj ?? '—', data: dataBR(hoje()),
  };
  return modelo.replace(/\{\{\s*([a-z.]+)\s*\}\}/g, (t, k) => valores[k] ?? t);
}

async function contratos(c: Ctx) {
  const aluno = UUID.test(busca(c, 'aluno')) ? busca(c, 'aluno') : null;
  const r = await como(c, async (q) => ({
    lista: await q(`select k.id, k.titulo, k.status, k.criado_em, k.aceito_em, a.nome as aluno from contratos k join alunos a on a.id = k.aluno_id
                     where ($1::uuid is null or k.aluno_id = $1) order by k.criado_em desc limit 200`, [aluno]),
    escolhido: await alunoEscolhido(q, aluno ?? ''),
    modelos: (await q('select id, nome from modelos_contrato where excluido_em is null order by nome')).map((m) => ({ valor: m.id, texto: m.nome })),
  }));
  return pagina(c, 'Contratos', html`
    ${cartao('Gerar contrato ou declaração', r.modelos.length ? formulario(c, { acao: '/contratos', botao: 'Gerar e enviar ao portal', compacto: true, campos: [
      { nome: 'aluno', rotulo: 'Aluno', tipo: 'busca', fonte: 'alunos', obrigatorio: true, ...r.escolhido },
      { nome: 'modelo', rotulo: 'Modelo', tipo: 'select', obrigatorio: true, opcoes: r.modelos }] })
      : html`<p class="vazio">Crie primeiro um <a href="/modelos/novo">modelo de contrato</a>.</p>`)}
    ${cartao('Emitidos', tabela(['Aluno', 'Título', 'Emitido em', 'Aceite', 'Situação', ''], r.lista.map((k) => [k.aluno, k.titulo, dataHora(k.criado_em), dataHora(k.aceito_em), selo(k.status), link(`/contratos/${k.id}`, 'Abrir')]), 'Nenhum contrato.'))}`);
}

export async function obterContrato(q: Query, id: string): Promise<Row> {
  const [k] = await q('select k.*, a.nome as aluno, a.cpf as aluno_cpf from contratos k join alunos a on a.id = k.aluno_id where k.id = $1', [id]);
  if (!k) throw naoEncontrado();
  return k;
}

export const corpoContrato = (k: Row) => html`
  ${cartao(k.titulo, html`<div class="texto-longo">${k.corpo}</div>`, html`<button type="button" class="btn sec mini" data-imprimir>Imprimir / salvar PDF</button>`)}
  ${cartao('Registro do documento', detalhes([
    ['Aluno', `${k.aluno} · ${cpfMascarado(k.aluno_cpf)}`], ['Situação', selo(k.status)], ['Emitido em', dataHora(k.criado_em)],
    ['Aceito por', k.aceito_nome], ['Aceito em', k.aceito_em ? dataHora(k.aceito_em) : null], ['Endereço IP do aceite', k.aceito_ip],
    ['Impressão digital (SHA-256)', k.sha256], ['Integridade', sha256(k.corpo) === k.sha256 ? 'Texto íntegro' : 'ATENÇÃO: texto alterado']]))}`;

export const rotasDocumentos: Rota[] = [
  rota('GET', '/documentos', 'documentos', documentos),
  rota('POST', '/documentos', 'documentos', enviarDocumento),
  rota('POST', '/documentos/:id/situacao', 'documentos', async (c) => {
    const s = umDe(campo(c, 'status'), ['aprovado', 'recusado']);
    await como(c, async (q) => {
      await q('update documentos set status = $2 where id = $1', [c.params.id, s]);
      await auditar(q, c, 'documentos.situacao', 'documentos', c.params.id, { status: s });
    });
    return redirecionar('/documentos?m=salvo');
  }),
  rota('POST', '/documentos/:id/remover', 'documentos', async (c) => {
    await como(c, async (q) => {
      await q('update documentos set excluido_em = now() where id = $1', [c.params.id]);
      await auditar(q, c, 'documentos.remover', 'documentos', c.params.id);
    });
    return redirecionar('/documentos?m=removido');
  }),
  rota('GET', '/arquivos/documento/:id', 'sessao', (c) => baixar(c, 'documento')),
  rota('GET', '/arquivos/boleto/:id', 'sessao', (c) => baixar(c, 'boleto')),

  rota('GET', '/contratos', 'contratos', contratos),
  rota('POST', '/contratos', 'contratos', async (c) => {
    const aluno = uuid(campo(c, 'aluno'), 'aluno'), modelo = uuid(campo(c, 'modelo'), 'modelo');
    const id = await como(c, async (q) => {
      const [m] = await q('select nome, corpo from modelos_contrato where id = $1 and excluido_em is null', [modelo]);
      exigir(m, 'Modelo não encontrado.');
      const corpo = await preencher(q, m.corpo, aluno);
      const [k] = await q('insert into contratos (aluno_id, titulo, corpo, sha256) values ($1,$2,$3,$4) returning id', [aluno, m.nome, corpo, sha256(corpo)]);
      await auditar(q, c, 'contratos.emitir', 'contratos', k!.id);
      return k!.id;
    });
    return ok(`/contratos/${id}`, 'criado');
  }),
  rota('GET', '/contratos/:id', 'contratos', async (c) => {
    const k = await como(c, (q) => obterContrato(q, c.params.id!));
    return pagina(c, 'Contrato', html`<p>${link('/contratos', '← Contratos')}</p>${corpoContrato(k)}
      ${k.status !== 'cancelado' ? botaoPost(c, `/contratos/${k.id}/cancelar`, 'Cancelar contrato', 'perigo', 'Cancelar este contrato?') : ''}`);
  }),
  rota('POST', '/contratos/:id/cancelar', 'contratos', async (c) => {
    await como(c, async (q) => {
      await q("update contratos set status = 'cancelado' where id = $1", [c.params.id]);
      await auditar(q, c, 'contratos.cancelar', 'contratos', c.params.id);
    });
    return ok(`/contratos/${c.params.id}`, 'cancelado');
  }),
];
