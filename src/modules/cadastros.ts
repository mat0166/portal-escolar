/** Cadastros declarativos: cada recurso descreve campos e permissões; telas, validação,
 *  SQL parametrizado e auditoria são iguais para todos. */
import { auditar } from '../core/audit.ts';
import type { Query, Row } from '../core/db.ts';
import { cpfMascarado, dataBR, hoje, moeda, nomeStatus } from '../core/format.ts';
import { fichaExtra } from './extras.ts';
import { enviarParcelas } from './financeiro.ts';
import { html, Html } from '../core/html.ts';
import { busca, campo, como, naoEncontrado, ok, redirecionar, rota, type Ctx, type Rota } from '../core/http.ts';
import { pode, type Permissao } from '../core/permissions.ts';
import { cnpjValido, cpfValido, dataValida, exigir, paraCentavos, soDigitos, UUID } from '../core/validate.ts';
import { botaoPost, cartao, formulario, link, paginacao, selo, tabela, type Campo } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

type Tipo = 'text' | 'email' | 'tel' | 'date' | 'number' | 'money' | 'textarea' | 'select' | 'checkbox' | 'cpf' | 'cnpj' | 'ref';
export type Col = {
  nome: string;
  rotulo: string;
  tipo?: Tipo;
  obrigatorio?: boolean;
  listar?: boolean;
  opcoes?: string[];
  /** SQL fixo que devolve (id, texto) para listas de escolha */
  ref?: string;
  padrao?: unknown;
  max?: number;
  ajuda?: string;
};
export type Recurso = {
  chave: string;
  tabela: string;
  titulo: string;
  singular: string;
  ler: Permissao;
  editar: Permissao;
  campos: Col[];
  buscarEm: string[];
  ordem: string;
  /** true = exclusão lógica; false = apaga de verdade */
  arquivar: boolean;
  nomeDe: (r: Row) => string;
  extras?: (c: Ctx, q: Query, r: Row) => Promise<unknown>;
  topo?: (c: Ctx) => unknown;
};

const REF = {
  cursos: 'select id, nome as texto from cursos where excluido_em is null order by nome',
  empresas: 'select id, razao_social as texto from empresas where excluido_em is null order by razao_social',
  alunos: "select id, nome || ' (mat. ' || matricula || ')' as texto from alunos where excluido_em is null order by nome",
};

const textoOpcao = (v: string) => (v === 'aluno' ? 'Alunos' : v === 'responsavel' ? 'Responsáveis' : v === 'empresa' ? 'Empresas' : nomeStatus(v));

async function carregarOpcoes(q: Query, campos: Col[], linhas: Row[] = []) {
  const m: Record<string, { valor: string; texto: string }[]> = {};
  for (const f of campos) {
    if (f.tipo === 'ref') {
      // alunos podem ser milhares: só busca os nomes que aparecem na tela
      const r = f.ref === REF.alunos
        ? await q("select id, nome as texto from alunos where id = any($1::uuid[])", [linhas.map((l) => l[f.nome]).filter(Boolean)])
        : await q(f.ref!);
      m[f.nome] = r.map((x) => ({ valor: x.id, texto: x.texto }));
    }
    if (f.tipo === 'select') m[f.nome] = f.opcoes!.map((v) => ({ valor: v, texto: textoOpcao(v) }));
  }
  return m;
}

function paraCampo(f: Col, valor: unknown, opcoes: Record<string, { valor: string; texto: string }[]>): Campo {
  if (f.ref === REF.alunos) {
    const atual = opcoes[f.nome]?.find((o) => o.valor === valor);
    return { nome: f.nome, rotulo: f.rotulo, tipo: 'busca', fonte: 'alunos', obrigatorio: f.obrigatorio, valor: atual?.valor, texto: atual?.texto };
  }
  const tipo = f.tipo === 'cpf' || f.tipo === 'cnpj' ? 'text' : f.tipo === 'ref' ? 'select' : f.tipo;
  return { nome: f.nome, rotulo: f.rotulo, tipo, obrigatorio: f.obrigatorio, opcoes: opcoes[f.nome], valor: valor ?? f.padrao, max: f.max, ajuda: f.ajuda };
}

export function lerFormulario(c: Ctx, campos: Col[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of campos) {
    const s = campo(c, f.nome);
    if (f.tipo === 'checkbox') {
      out[f.nome] = s === '1';
      continue;
    }
    if (!s) {
      exigir(!f.obrigatorio, `Preencha: ${f.rotulo}.`);
      out[f.nome] = f.tipo === 'money' ? 0 : (f.padrao ?? null);
      continue;
    }
    exigir(s.length <= (f.max ?? (f.tipo === 'textarea' ? 2000 : 200)), `${f.rotulo}: texto longo demais.`);
    let v: unknown = s;
    if (f.tipo === 'cpf') exigir(cpfValido((v = soDigitos(s)) as string), 'CPF inválido.');
    else if (f.tipo === 'cnpj') exigir(cnpjValido((v = soDigitos(s)) as string), 'CNPJ inválido.');
    else if (f.tipo === 'date') exigir(dataValida(s), `${f.rotulo}: data inválida.`);
    else if (f.tipo === 'email') exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((v = s.toLowerCase()) as string), 'E-mail inválido.');
    else if (f.tipo === 'number') exigir(/^\d{1,6}$/.test(s) && Number.isInteger((v = Number(s))), `${f.rotulo}: use um número.`);
    else if (f.tipo === 'money') exigir((v = paraCentavos(s)) !== null, `${f.rotulo}: valor inválido.`);
    else if (f.tipo === 'select') exigir(f.opcoes!.includes(s), `${f.rotulo}: opção inválida.`);
    else if (f.tipo === 'ref') exigir(UUID.test(s), `${f.rotulo}: escolha um item.`);
    out[f.nome] = v;
  }
  return out;
}

function mostrar(f: Col, v: unknown, opcoes: Record<string, { valor: string; texto: string }[]>): unknown {
  if (v === null || v === undefined || v === '') return '—';
  if (f.tipo === 'cpf') return cpfMascarado(v as string);
  if (f.tipo === 'date') return dataBR(v as string);
  if (f.tipo === 'money') return moeda(v as number);
  if (f.tipo === 'checkbox') return v ? 'Sim' : 'Não';
  if (f.tipo === 'ref') return opcoes[f.nome]?.find((o) => o.valor === v)?.texto ?? '—';
  if (f.nome === 'status' || f.nome === 'publico') return selo(v as string, textoOpcao(v as string));
  return v as string;
}

async function obter(q: Query, r: Recurso, id: string) {
  const [linha] = await q(`select * from ${r.tabela} where id = $1${r.arquivar ? ' and excluido_em is null' : ''}`, [id]);
  if (!linha) throw naoEncontrado();
  return linha;
}

function rotasDo(r: Recurso): Rota[] {
  const base = `/${r.chave}`;

  const listar = async (c: Ctx) => {
    const termo = busca(c, 'q');
    const p = Math.max(1, Math.min(500, Number(busca(c, 'p')) || 1));
    const params: unknown[] = [];
    const onde = r.arquivar ? ['excluido_em is null'] : ['true'];
    if (termo) {
      params.push(`%${termo.replace(/[\\%_]/g, '\\$&')}%`);
      onde.push('(' + r.buscarEm.map((col) => `${col}::text ilike $1`).join(' or ') + ')');
    }
    // filtro rápido por situação, quando o cadastro tem
    const situacoes = r.campos.find((f) => f.nome === 'status')?.opcoes ?? [];
    const status = situacoes.includes(busca(c, 'status')) ? busca(c, 'status') : '';
    if (status) onde.push(`status = $${params.push(status)}`);
    const where = onde.join(' and ');
    const { linhas, opcoes, total } = await como(c, async (q) => {
      const linhas = await q(`select * from ${r.tabela} where ${where} order by ${r.ordem} limit 26 offset ${(p - 1) * 25}`, params);
      return {
        linhas,
        opcoes: await carregarOpcoes(q, r.campos.filter((f) => f.listar && (f.tipo === 'ref' || f.tipo === 'select')), linhas),
        total: (await q(`select count(*) as n from ${r.tabela} where ${where}`, params))[0]!.n as number,
      };
    });
    const cols = r.campos.filter((f) => f.listar);
    const editor = pode(c.user!.papel, r.editar);
    const chip = (valor: string, texto: string) =>
      html`<a href="${base}?${new URLSearchParams({ ...(termo ? { q: termo } : {}), ...(valor ? { status: valor } : {}) }).toString()}" class="${valor === status ? 'atual' : ''}">${texto}</a>`;
    return pagina(c, r.titulo, html`
      ${r.topo?.(c) ?? ''}
      ${cartao('Lista', html`
        ${situacoes.length ? html`<nav class="chips">${chip('', 'Todos')}${situacoes.map((s) => chip(s, textoOpcao(s)))}</nav>` : ''}
        ${r.buscarEm.length ? html`<form class="filtros" method="get"><input name="q" value="${termo}" placeholder="Buscar…" aria-label="Buscar">${status ? html`<input type="hidden" name="status" value="${status}">` : ''}<button class="btn sec">Buscar</button></form>` : ''}
        ${tabela([...(r.chave === 'alunos' ? ['Matrícula'] : []), ...cols.map((f) => f.rotulo), ''],
          linhas.slice(0, 25).map((l) => [...(r.chave === 'alunos' ? [l.matricula] : []), ...cols.map((f) => mostrar(f, l[f.nome], opcoes)), link(`${base}/${l.id}`, 'Abrir', 'btn sec mini')]),
          termo || status ? 'Nada encontrado com esse filtro.' : 'Nada por aqui ainda.')}
        ${paginacao(c, p, linhas.length > 25, total)}`,
        editor ? link(`${base}/novo`, `+ Novo ${r.singular}`, 'btn') : undefined)}`);
  };

  const novo = async (c: Ctx) => {
    const opcoes = await como(c, (q) => carregarOpcoes(q, r.campos));
    return pagina(c, `Novo ${r.singular}`, cartao('Dados', formulario(c, { acao: base, campos: r.campos.map((f) => paraCampo(f, undefined, opcoes)) })));
  };

  const criar = async (c: Ctx) => {
    const dados = lerFormulario(c, r.campos);
    const cols = Object.keys(dados);
    const id = await como(c, async (q) => {
      const [n] = await q(`insert into ${r.tabela} (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning id`, cols.map((k) => dados[k]));
      await auditar(q, c, `${r.tabela}.criar`, r.tabela, n!.id);
      return n!.id as string;
    });
    return ok(`${base}/${id}`, 'criado');
  };

  const ver = async (c: Ctx) => {
    const editor = pode(c.user!.papel, r.editar);
    const corpo = await como(c, async (q) => {
      const linha = await obter(q, r, c.params.id!);
      const opcoes = await carregarOpcoes(q, r.campos, [linha]);
      const extras = r.extras ? await r.extras(c, q, linha) : '';
      return { linha, opcoes, extras };
    });
    const { linha, opcoes, extras } = corpo;
    return pagina(c, r.nomeDe(linha), html`
      <p>${link(base, `← ${r.titulo}`)}</p>
      ${editor
        ? cartao('Dados', formulario(c, { acao: `${base}/${linha.id}`, campos: r.campos.map((f) => paraCampo(f, linha[f.nome] ?? '', opcoes)) }),
            botaoPost(c, `${base}/${linha.id}/remover`, 'Remover', 'perigo', `Remover este ${r.singular}?`))
        : cartao('Dados', html`<dl class="detalhes">${r.campos.map((f) => html`<div><dt>${f.rotulo}</dt><dd>${mostrar(f, linha[f.nome], opcoes)}</dd></div>`)}</dl>`)}
      ${extras as Html}`);
  };

  const salvar = async (c: Ctx) => {
    const dados = lerFormulario(c, r.campos);
    const cols = Object.keys(dados);
    await como(c, async (q) => {
      const antes = await obter(q, r, c.params.id!);
      await q(`update ${r.tabela} set ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [antes.id, ...cols.map((k) => dados[k])]);
      // registra só QUAIS campos mudaram, sem os valores (minimização)
      const mudou = cols.filter((k) => String(antes[k] ?? '') !== String(dados[k] ?? ''));
      await auditar(q, c, `${r.tabela}.editar`, r.tabela, antes.id, { campos: mudou });
    });
    return ok(`${base}/${c.params.id}`);
  };

  const remover = async (c: Ctx) => {
    await como(c, async (q) => {
      const linha = await obter(q, r, c.params.id!);
      if (r.arquivar) await q(`update ${r.tabela} set excluido_em = now() where id = $1`, [linha.id]);
      else await q(`delete from ${r.tabela} where id = $1`, [linha.id]);
      await auditar(q, c, `${r.tabela}.remover`, r.tabela, linha.id);
    });
    return ok(base, 'removido');
  };

  return [
    rota('GET', base, r.ler, listar),
    rota('GET', `${base}/novo`, r.editar, novo),
    rota('POST', base, r.editar, criar),
    rota('GET', `${base}/:id`, r.ler, ver),
    rota('POST', `${base}/:id`, r.editar, salvar),
    rota('POST', `${base}/:id/remover`, r.editar, remover),
  ];
}

// ---------- extras das fichas ----------

const botaoAcesso = (c: Ctx, tipo: string, r: Row) =>
  pode(c.user!.papel, 'acessos')
    ? cartao('Acesso ao portal', html`<p>${r.usuario_id ? 'Já possui usuário. Gere um novo link se a pessoa esqueceu a senha.' : 'Ainda sem usuário. É preciso ter e-mail ou CPF no cadastro.'}</p>
        ${botaoPost(c, `/acessos/${tipo}/${r.id}`, r.usuario_id ? 'Gerar novo link de senha' : 'Criar acesso', 'sec')}`)
    : '';

async function extrasAluno(c: Ctx, q: Query, a: Row) {
  const papel = c.user!.papel;
  const resp = await q(`select r.id, r.nome, r.telefone, ar.parentesco, ar.financeiro from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id where ar.aluno_id = $1 and r.excluido_em is null order by r.nome`, [a.id]);
  const mats = await q(`select t.nome as turma, c.nome as curso, m.data, m.status from matriculas m join turmas t on t.id = m.turma_id join cursos c on c.id = t.curso_id where m.aluno_id = $1 order by m.data desc`, [a.id]);
  const [fin] = pode(papel, 'financeiro.ler') && c.app.org!.modulos.includes('financeiro')
    ? await q(`select count(*) filter (where status='aberta' and vencimento < $2) as vencidas, coalesce(sum(valor_centavos) filter (where status='aberta'),0)::bigint as aberto,
        count(*) filter (where status='aberta') as parcelas, min(valor_centavos) filter (where status='aberta') as menor, max(valor_centavos) filter (where status='aberta') as maior,
        count(*) filter (where status='aberta' and gateway_id is null and vencimento >= $2) as enviar from cobrancas where aluno_id = $1`, [a.id, hoje()])
    : [undefined];
  return html`
    ${cartao('Responsáveis', html`
      ${tabela(['Nome', 'Parentesco', 'Telefone', 'Financeiro', ''], resp.map((r) => [link(`/responsaveis/${r.id}`, r.nome), r.parentesco, r.telefone ?? '—', r.financeiro ? 'Sim' : 'Não',
        pode(papel, 'alunos.editar') ? botaoPost(c, `/alunos/${a.id}/desvincular`, 'Desvincular', 'sec', 'Desvincular este responsável?', { responsavel: r.id }) : '']), 'Nenhum responsável vinculado.')}
      ${pode(papel, 'alunos.editar') ? html`<h3>Vincular responsável</h3>${formulario(c, { acao: `/alunos/${a.id}/vincular`, botao: 'Vincular', compacto: true, campos: [
        { nome: 'responsavel', rotulo: 'Responsável', tipo: 'busca', fonte: 'responsaveis', obrigatorio: true },
        { nome: 'parentesco', rotulo: 'Parentesco', obrigatorio: true, valor: 'Mãe' },
        { nome: 'financeiro', rotulo: 'É o responsável financeiro', tipo: 'checkbox' }] })}
        <p><a href="/responsaveis/novo">Cadastrar novo responsável</a></p>` : ''}`)}
    ${cartao('Matrículas', tabela(['Curso', 'Turma', 'Data', 'Situação'], mats.map((m) => [m.curso, m.turma, dataBR(m.data), selo(m.status)]), 'Sem matrícula.'),
      pode(papel, 'academico') ? link(`/matriculas/nova?aluno=${a.id}`, 'Matricular', 'btn sec mini') : undefined)}
    <div class="duas">
      ${fin ? cartao('Financeiro', html`<p>Em aberto: <b>${moeda(fin.aberto)}</b>${fin.parcelas ? html` em <b>${fin.menor === fin.maior ? `${fin.parcelas}x de ${moeda(fin.menor)}` : `${fin.parcelas} parcela(s), de ${moeda(fin.menor)} a ${moeda(fin.maior)}`}</b>` : ''} · Vencidas: <b>${fin.vencidas}</b></p>${enviarParcelas(c, a.id, fin.enviar)}${link(`/financeiro?aluno=${a.id}`, 'Ver cobranças')}${fin.vencidas && pode(papel, 'financeiro.editar') ? html` · ${link(`/financeiro/acordo?aluno=${a.id}`, 'Fazer acordo')}` : ''}`) : ''}
      ${pode(papel, 'documentos') ? cartao('Documentos e contratos', html`<p>${link(`/documentos?aluno=${a.id}`, 'Documentos do aluno')} · ${link(`/contratos?aluno=${a.id}`, 'Contratos')} · ${link(`/relatorios/boletim/${a.id}`, 'Boletim')}</p>`) : ''}
    </div>
    ${await fichaExtra(c, q, a)}
    ${botaoAcesso(c, 'aluno', a)}
    ${pode(papel, 'lgpd.anonimizar') ? cartao('LGPD — anonimizar titular', html`<p>Apaga dados pessoais e documentos de forma <b>irreversível</b>. Cobranças e contratos são mantidos pelo prazo legal.</p>
      ${formulario(c, { acao: `/lgpd/anonimizar/${a.id}`, botao: 'Anonimizar', compacto: true, campos: [{ nome: 'confirmacao', rotulo: `Digite a matrícula (${a.matricula}) para confirmar`, obrigatorio: true }] })}`) : ''}`;
}

async function extrasTurma(c: Ctx, q: Query, t: Row) {
  const vinc = await q(`select td.id, d.nome as disciplina, p.nome as professor from turma_disciplinas td join disciplinas d on d.id = td.disciplina_id left join professores p on p.id = td.professor_id where td.turma_id = $1 order by d.nome`, [t.id]);
  const alunos = await q(`select a.id, a.nome, a.matricula, m.status from matriculas m join alunos a on a.id = m.aluno_id where m.turma_id = $1 order by a.nome`, [t.id]);
  const editar = pode(c.user!.papel, 'cadastros.editar');
  const discs = editar ? await q('select id, nome from disciplinas where curso_id = $1 and excluido_em is null order by nome', [t.curso_id]) : [];
  const profs = editar ? await q("select id, nome from professores where excluido_em is null and status = 'ativo' order by nome") : [];
  return html`
    ${cartao('Disciplinas e professores', html`${tabela(['Disciplina', 'Professor', ''], vinc.map((v) => [v.disciplina, v.professor ?? '—', link(`/diario/${v.id}`, 'Diário')]), 'Nenhuma disciplina nesta turma.')}
      ${editar ? formulario(c, { acao: `/turmas/${t.id}/disciplinas`, botao: 'Adicionar / trocar professor', compacto: true, campos: [
        { nome: 'disciplina', rotulo: 'Disciplina do curso', tipo: 'select', obrigatorio: true, opcoes: discs.map((d) => ({ valor: d.id, texto: d.nome })) },
        { nome: 'professor', rotulo: 'Professor', tipo: 'select', opcoes: profs.map((p) => ({ valor: p.id, texto: p.nome })) }] }) : ''}`)}
    ${cartao('Alunos', tabela(['Matrícula', 'Aluno', 'Situação'], alunos.map((a) => [a.matricula, link(`/alunos/${a.id}`, a.nome), selo(a.status)]), 'Nenhum aluno matriculado.'),
      link(`/relatorios/ata/${t.id}`, 'Ata de resultados', 'btn sec mini'))}`;
}

export const RECURSOS: Recurso[] = [
  {
    chave: 'alunos', tabela: 'alunos', titulo: 'Alunos', singular: 'aluno', ler: 'alunos.ler', editar: 'alunos.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome', 'cpf', 'matricula'], nomeDe: (r) => r.nome, extras: extrasAluno,
    campos: [
      { nome: 'nome', rotulo: 'Nome completo', obrigatorio: true, listar: true },
      { nome: 'cpf', rotulo: 'CPF', tipo: 'cpf', listar: true },
      { nome: 'rg', rotulo: 'RG', max: 20, ajuda: 'Preencha só se for necessário.' },
      { nome: 'data_nascimento', rotulo: 'Data de nascimento', tipo: 'date', obrigatorio: true },
      { nome: 'email', rotulo: 'E-mail', tipo: 'email' },
      { nome: 'telefone', rotulo: 'Telefone', tipo: 'tel' },
      { nome: 'endereco', rotulo: 'Endereço' },
      { nome: 'empresa_id', rotulo: 'Empresa parceira', tipo: 'ref', ref: REF.empresas },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['pre', 'ativo', 'trancado', 'concluido', 'desligado'], padrao: 'pre', obrigatorio: true, listar: true },
      { nome: 'observacoes', rotulo: 'Observações administrativas', tipo: 'textarea', ajuda: 'Não registre dados de saúde ou outros dados sensíveis aqui.' },
    ],
  },
  {
    chave: 'responsaveis', tabela: 'responsaveis', titulo: 'Responsáveis', singular: 'responsável', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome', 'cpf', 'email'], nomeDe: (r) => r.nome,
    campos: [
      { nome: 'nome', rotulo: 'Nome completo', obrigatorio: true, listar: true },
      { nome: 'cpf', rotulo: 'CPF', tipo: 'cpf', obrigatorio: true, listar: true },
      { nome: 'telefone', rotulo: 'Telefone', tipo: 'tel', listar: true },
      { nome: 'email', rotulo: 'E-mail', tipo: 'email', listar: true },
      { nome: 'endereco', rotulo: 'Endereço' },
    ],
    extras: async (c, q, r) => {
      const alunos = await q('select a.id, a.nome, ar.parentesco from aluno_responsaveis ar join alunos a on a.id = ar.aluno_id where ar.responsavel_id = $1 and a.excluido_em is null', [r.id]);
      return html`${cartao('Alunos vinculados', tabela(['Aluno', 'Parentesco'], alunos.map((a) => [link(`/alunos/${a.id}`, a.nome), a.parentesco]), 'Nenhum. Vincule pela ficha do aluno.'))}${botaoAcesso(c, 'responsavel', r)}`;
    },
  },
  {
    chave: 'professores', tabela: 'professores', titulo: 'Professores', singular: 'professor', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome', 'email'], nomeDe: (r) => r.nome, extras: async (c, _q, r) => botaoAcesso(c, 'professor', r),
    campos: [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, listar: true },
      { nome: 'email', rotulo: 'E-mail', tipo: 'email', listar: true },
      { nome: 'telefone', rotulo: 'Telefone', tipo: 'tel' },
      { nome: 'especialidade', rotulo: 'Especialidade', listar: true },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['ativo', 'inativo'], padrao: 'ativo', obrigatorio: true, listar: true },
    ],
  },
  {
    chave: 'empresas', tabela: 'empresas', titulo: 'Empresas parceiras', singular: 'empresa', ler: 'empresas.ler', editar: 'empresas.editar', arquivar: true,
    ordem: 'razao_social', buscarEm: ['razao_social', 'nome_fantasia', 'cnpj'], nomeDe: (r) => r.razao_social,
    campos: [
      { nome: 'razao_social', rotulo: 'Razão social', obrigatorio: true, listar: true },
      { nome: 'nome_fantasia', rotulo: 'Nome fantasia' },
      { nome: 'cnpj', rotulo: 'CNPJ', tipo: 'cnpj', obrigatorio: true, listar: true },
      { nome: 'email', rotulo: 'E-mail', tipo: 'email' },
      { nome: 'telefone', rotulo: 'Telefone', tipo: 'tel' },
      { nome: 'endereco', rotulo: 'Endereço' },
      { nome: 'contato_nome', rotulo: 'Pessoa de contato' },
      { nome: 'valor_aprendiz_centavos', rotulo: 'Valor mensal por aprendiz (R$)', tipo: 'money', listar: true },
      { nome: 'dia_vencimento', rotulo: 'Dia do vencimento (1 a 28)', tipo: 'number', padrao: 10, obrigatorio: true },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['ativa', 'inativa'], padrao: 'ativa', obrigatorio: true, listar: true },
    ],
    extras: async (c, q, r) => {
      const ap = await q("select a.id, a.nome, k.fim from contratos_aprendizagem k join alunos a on a.id = k.aluno_id where k.empresa_id = $1 and k.status = 'ativo' and k.excluido_em is null order by a.nome", [r.id]);
      return html`${cartao('Aprendizes ativos', tabela(['Aprendiz', 'Contrato até'], ap.map((a) => [link(`/alunos/${a.id}`, a.nome), dataBR(a.fim)]), 'Nenhum contrato ativo.'))}${botaoAcesso(c, 'empresa', { ...r, usuario_id: null })}`;
    },
  },
  {
    chave: 'cursos', tabela: 'cursos', titulo: 'Cursos', singular: 'curso', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome'], nomeDe: (r) => r.nome,
    campos: [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, listar: true },
      { nome: 'carga_horaria', rotulo: 'Carga horária (h)', tipo: 'number', listar: true },
      { nome: 'mensalidade_centavos', rotulo: 'Mensalidade (R$)', tipo: 'money', listar: true },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['ativo', 'inativo'], padrao: 'ativo', obrigatorio: true, listar: true },
      { nome: 'descricao', rotulo: 'Descrição', tipo: 'textarea' },
    ],
  },
  {
    chave: 'disciplinas', tabela: 'disciplinas', titulo: 'Disciplinas', singular: 'disciplina', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome'], nomeDe: (r) => r.nome,
    campos: [
      { nome: 'curso_id', rotulo: 'Curso', tipo: 'ref', ref: REF.cursos, obrigatorio: true, listar: true },
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, listar: true },
      { nome: 'carga_horaria', rotulo: 'Carga horária (h)', tipo: 'number', listar: true },
    ],
  },
  {
    chave: 'turmas', tabela: 'turmas', titulo: 'Turmas', singular: 'turma', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'nome', buscarEm: ['nome'], nomeDe: (r) => r.nome, extras: extrasTurma,
    campos: [
      { nome: 'curso_id', rotulo: 'Curso', tipo: 'ref', ref: REF.cursos, obrigatorio: true, listar: true },
      { nome: 'nome', rotulo: 'Nome da turma', obrigatorio: true, listar: true },
      { nome: 'turno', rotulo: 'Turno', listar: true },
      { nome: 'horario', rotulo: 'Horário' },
      { nome: 'dias', rotulo: 'Dias da semana' },
      { nome: 'vagas', rotulo: 'Vagas', tipo: 'number' },
      { nome: 'inicio', rotulo: 'Início', tipo: 'date' },
      { nome: 'fim', rotulo: 'Término', tipo: 'date' },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['aberta', 'em_andamento', 'encerrada'], padrao: 'aberta', obrigatorio: true, listar: true },
    ],
  },
  {
    chave: 'estagios', tabela: 'contratos_aprendizagem', titulo: 'Contratos de aprendizagem', singular: 'contrato', ler: 'cadastros.ler', editar: 'cadastros.editar', arquivar: true,
    ordem: 'fim', buscarEm: [], nomeDe: () => 'Contrato de aprendizagem',
    campos: [
      { nome: 'aluno_id', rotulo: 'Aprendiz', tipo: 'ref', ref: REF.alunos, obrigatorio: true, listar: true },
      { nome: 'empresa_id', rotulo: 'Empresa', tipo: 'ref', ref: REF.empresas, obrigatorio: true, listar: true },
      { nome: 'inicio', rotulo: 'Início', tipo: 'date', obrigatorio: true, listar: true },
      { nome: 'fim', rotulo: 'Fim (altere para renovar)', tipo: 'date', obrigatorio: true, listar: true },
      { nome: 'jornada', rotulo: 'Jornada' },
      { nome: 'status', rotulo: 'Situação', tipo: 'select', opcoes: ['ativo', 'encerrado'], padrao: 'ativo', obrigatorio: true, listar: true },
      { nome: 'desligamento', rotulo: 'Data do desligamento', tipo: 'date' },
    ],
  },
  {
    chave: 'comunicados', tabela: 'comunicados', titulo: 'Comunicados', singular: 'comunicado', ler: 'cadastros.editar', editar: 'cadastros.editar', arquivar: false,
    ordem: 'criado_em desc', buscarEm: ['titulo'], nomeDe: (r) => r.titulo,
    campos: [
      { nome: 'titulo', rotulo: 'Título', obrigatorio: true, listar: true },
      { nome: 'publico', rotulo: 'Quem vê', tipo: 'select', opcoes: ['todos', 'aluno', 'responsavel', 'empresa'], padrao: 'todos', obrigatorio: true, listar: true },
      { nome: 'corpo', rotulo: 'Mensagem', tipo: 'textarea', obrigatorio: true },
    ],
  },
  {
    chave: 'tipos-documento', tabela: 'tipos_documento', titulo: 'Tipos de documento', singular: 'tipo', ler: 'documentos', editar: 'documentos', arquivar: false,
    ordem: 'nome', buscarEm: ['nome'], nomeDe: (r) => r.nome,
    campos: [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, listar: true },
      { nome: 'obrigatorio', rotulo: 'Obrigatório na matrícula', tipo: 'checkbox', listar: true },
    ],
  },
  {
    chave: 'modelos', tabela: 'modelos_contrato', titulo: 'Modelos de contrato', singular: 'modelo', ler: 'contratos', editar: 'contratos', arquivar: true,
    ordem: 'nome', buscarEm: ['nome'], nomeDe: (r) => r.nome,
    campos: [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, listar: true },
      { nome: 'corpo', rotulo: 'Texto', tipo: 'textarea', obrigatorio: true, max: 30_000, ajuda: 'Campos automáticos: {{aluno.nome}} {{aluno.cpf}} {{aluno.matricula}} {{aluno.nascimento}} {{responsavel.nome}} {{responsavel.cpf}} {{curso}} {{turma}} {{empresa}} {{instituicao}} {{cnpj}} {{data}}' },
    ],
  },
];

async function vincular(c: Ctx) {
  const resp = campo(c, 'responsavel');
  exigir(UUID.test(resp), 'Escolha o responsável.');
  await como(c, async (q) => {
    await q(`insert into aluno_responsaveis (aluno_id, responsavel_id, parentesco, financeiro) values ($1,$2,$3,$4)
             on conflict (aluno_id, responsavel_id) do update set parentesco = $3, financeiro = $4`,
      [c.params.id, resp, campo(c, 'parentesco').slice(0, 40) || 'Responsável', campo(c, 'financeiro') === '1']);
    await auditar(q, c, 'alunos.vincular_responsavel', 'alunos', c.params.id, { responsavel: resp });
  });
  return ok(`/alunos/${c.params.id}`);
}

export const rotasCadastros: Rota[] = [
  ...RECURSOS.flatMap(rotasDo),
  rota('POST', '/alunos/:id/vincular', 'alunos.editar', vincular),
  rota('POST', '/alunos/:id/desvincular', 'alunos.editar', async (c) => {
    const resp = campo(c, 'responsavel');
    exigir(UUID.test(resp), 'Responsável inválido.');
    await como(c, async (q) => {
      await q('delete from aluno_responsaveis where aluno_id = $1 and responsavel_id = $2', [c.params.id, resp]);
      await auditar(q, c, 'alunos.desvincular_responsavel', 'alunos', c.params.id, { responsavel: resp });
    });
    return redirecionar(`/alunos/${c.params.id}?m=removido`);
  }),
  rota('POST', '/turmas/:id/disciplinas', 'cadastros.editar', async (c) => {
    const d = campo(c, 'disciplina'), p = campo(c, 'professor');
    exigir(UUID.test(d) && (!p || UUID.test(p)), 'Escolha a disciplina.');
    await como(c, async (q) => {
      await q(`insert into turma_disciplinas (turma_id, disciplina_id, professor_id) values ($1,$2,$3)
               on conflict (turma_id, disciplina_id) do update set professor_id = $3`, [c.params.id, d, p || null]);
      await auditar(q, c, 'turmas.disciplina', 'turmas', c.params.id);
    });
    return ok(`/turmas/${c.params.id}`);
  }),
];
