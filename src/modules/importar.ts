/** Traz os dados que a escola já tem: planilha .xlsx ou .csv, escolha de colunas, prévia, gravação em partes e desfazer. */
import { auditar } from '../core/audit.ts';
import type { Query, Row } from '../core/db.ts';
import { dataHora, somarDias } from '../core/format.ts';
import { html } from '../core/html.ts';
import { campo, naoEncontrado, ok, redirecionar, rota, sistema, type Ctx, type Rota } from '../core/http.ts';
import { lerPlanilha, montarCsv } from '../core/planilha.ts';
import { cnpjValido, cpfValido, dataValida, exigir, paraCentavos, soDigitos, umDe } from '../core/validate.ts';
import { botaoPost, cartao, csrf, formulario, link, numero, selo, tabela } from '../ui/components.ts';
import { pagina } from '../ui/layout.ts';

type Formato = 'texto' | 'data' | 'dinheiro' | 'cpf' | 'cnpj' | 'numero' | 'email' | 'simnao' | 'situacao_aluno' | 'situacao_cobranca';
type Coluna = { chave: string; rotulo: string; formato?: Formato; obrigatorio?: boolean; outros?: string[]; exemplo: string };
type Tipo = { nome: string; colunas: Coluna[] };

const ALUNO_REF: Coluna[] = [
  { chave: 'aluno_matricula', rotulo: 'Matrícula do aluno', formato: 'numero', outros: ['matricula', 'ra', 'codigo do aluno'], exemplo: '1' },
  { chave: 'aluno_cpf', rotulo: 'CPF do aluno', formato: 'cpf', outros: ['cpf aluno', 'cpf'], exemplo: '' },
];

export const TIPOS: Record<string, Tipo> = {
  alunos: { nome: 'Alunos', colunas: [
    { chave: 'nome', rotulo: 'Nome', obrigatorio: true, outros: ['nome completo', 'aluno', 'nome do aluno'], exemplo: 'Maria da Silva' },
    { chave: 'matricula', rotulo: 'Matrícula', formato: 'numero', outros: ['ra', 'codigo'], exemplo: '' },
    { chave: 'cpf', rotulo: 'CPF', formato: 'cpf', exemplo: '' },
    { chave: 'data_nascimento', rotulo: 'Data de nascimento', formato: 'data', outros: ['nascimento', 'dt nascimento', 'data nasc'], exemplo: '15/03/2008' },
    { chave: 'email', rotulo: 'E-mail', formato: 'email', exemplo: 'maria@exemplo.test' },
    { chave: 'telefone', rotulo: 'Telefone', outros: ['celular', 'whatsapp', 'fone'], exemplo: '(34) 90000-0000' },
    { chave: 'rg', rotulo: 'RG', exemplo: '' },
    { chave: 'endereco', rotulo: 'Endereço', exemplo: 'Rua Exemplo, 10' },
    { chave: 'status', rotulo: 'Situação', formato: 'situacao_aluno', outros: ['status'], exemplo: 'ativo' },
  ] },
  responsaveis: { nome: 'Responsáveis', colunas: [
    { chave: 'nome', rotulo: 'Nome do responsável', obrigatorio: true, outros: ['nome', 'responsavel'], exemplo: 'João da Silva' },
    { chave: 'cpf', rotulo: 'CPF do responsável', formato: 'cpf', outros: ['cpf responsavel'], exemplo: '' },
    { chave: 'email', rotulo: 'E-mail', formato: 'email', exemplo: 'joao@exemplo.test' },
    { chave: 'telefone', rotulo: 'Telefone', outros: ['celular', 'whatsapp'], exemplo: '(34) 90000-0001' },
    ...ALUNO_REF,
    { chave: 'parentesco', rotulo: 'Parentesco', exemplo: 'Pai' },
    { chave: 'financeiro', rotulo: 'Responsável financeiro (sim/não)', formato: 'simnao', outros: ['financeiro'], exemplo: 'sim' },
  ] },
  turmas: { nome: 'Cursos, turmas e matrículas', colunas: [
    { chave: 'curso', rotulo: 'Curso', obrigatorio: true, exemplo: 'Administração' },
    { chave: 'turma', rotulo: 'Turma', obrigatorio: true, exemplo: 'ADM 2026 manhã' },
    { chave: 'turno', rotulo: 'Turno', exemplo: 'Manhã' },
    { chave: 'mensalidade', rotulo: 'Mensalidade do curso (R$)', formato: 'dinheiro', outros: ['mensalidade', 'valor'], exemplo: '250,00' },
    ...ALUNO_REF,
    { chave: 'desconto', rotulo: 'Bolsa (%)', formato: 'numero', outros: ['desconto', 'bolsa'], exemplo: '0' },
  ] },
  cobrancas: { nome: 'Mensalidades e pagamentos', colunas: [
    ...ALUNO_REF,
    { chave: 'descricao', rotulo: 'Descrição', obrigatorio: true, outros: ['referencia', 'historico'], exemplo: 'Mensalidade março' },
    { chave: 'valor', rotulo: 'Valor (R$)', formato: 'dinheiro', obrigatorio: true, exemplo: '250,00' },
    { chave: 'vencimento', rotulo: 'Vencimento', formato: 'data', obrigatorio: true, exemplo: '10/03/2026' },
    { chave: 'situacao', rotulo: 'Situação (aberta, paga, cancelada)', formato: 'situacao_cobranca', outros: ['situacao', 'status'], exemplo: 'paga' },
    { chave: 'pago_em', rotulo: 'Data do pagamento', formato: 'data', outros: ['pagamento', 'data pagamento'], exemplo: '09/03/2026' },
    { chave: 'valor_pago', rotulo: 'Valor pago (R$)', formato: 'dinheiro', exemplo: '250,00' },
    { chave: 'forma', rotulo: 'Forma de pagamento', outros: ['forma'], exemplo: 'PIX' },
  ] },
  empresas: { nome: 'Empresas parceiras', colunas: [
    { chave: 'razao_social', rotulo: 'Razão social', obrigatorio: true, outros: ['empresa', 'nome'], exemplo: 'Mercado Exemplo Ltda' },
    { chave: 'cnpj', rotulo: 'CNPJ', formato: 'cnpj', obrigatorio: true, exemplo: '' },
    { chave: 'contato_nome', rotulo: 'Pessoa de contato', outros: ['contato'], exemplo: 'Ana (RH)' },
    { chave: 'email', rotulo: 'E-mail', formato: 'email', exemplo: 'rh@exemplo.test' },
    { chave: 'telefone', rotulo: 'Telefone', exemplo: '(34) 3000-0000' },
    { chave: 'valor_aprendiz', rotulo: 'Valor por aprendiz (R$)', formato: 'dinheiro', exemplo: '450,00' },
  ] },
  professores: { nome: 'Professores', colunas: [
    { chave: 'nome', rotulo: 'Nome', obrigatorio: true, outros: ['professor'], exemplo: 'Paulo Souza' },
    { chave: 'email', rotulo: 'E-mail', formato: 'email', exemplo: 'paulo@exemplo.test' },
    { chave: 'telefone', rotulo: 'Telefone', exemplo: '(34) 90000-0002' },
    { chave: 'especialidade', rotulo: 'Especialidade', outros: ['disciplina', 'area'], exemplo: 'Matemática' },
  ] },
  historico: { nome: 'Notas e frequência anteriores', colunas: [
    ...ALUNO_REF,
    { chave: 'periodo', rotulo: 'Período (ano ou semestre)', obrigatorio: true, outros: ['periodo', 'ano', 'semestre'], exemplo: '2025' },
    { chave: 'curso', rotulo: 'Curso', exemplo: 'Administração' },
    { chave: 'disciplina', rotulo: 'Disciplina', obrigatorio: true, outros: ['materia'], exemplo: 'Informática' },
    { chave: 'nota', rotulo: 'Nota final', formato: 'numero', outros: ['media'], exemplo: '8,5' },
    { chave: 'frequencia', rotulo: 'Frequência (%)', formato: 'numero', outros: ['presenca'], exemplo: '92' },
  ] },
};

export const normalizar = (s: string) => s.normalize('NFD').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

/** Sugere qual coluna da planilha é cada informação, pelo nome. */
export function mapearSozinho(colunas: Coluna[], cabecalho: string[]) {
  const nomes = cabecalho.map(normalizar);
  const usados = new Set<number>();
  const mapa: Record<string, number> = {};
  for (const exato of [true, false]) {
    for (const col of colunas) {
      if (mapa[col.chave] !== undefined) continue;
      const alvos = exato ? [col.chave, col.rotulo] : (col.outros ?? []);
      const i = nomes.findIndex((n, idx) => !usados.has(idx) && alvos.some((a) => normalizar(a) === n));
      if (i >= 0) { mapa[col.chave] = i; usados.add(i); }
    }
  }
  return mapa;
}

/** Datas do Excel chegam como número de dias desde 1899-12-30. */
export function lerData(s: string) {
  if (/^\d{4,5}(\.\d+)?$/.test(s) && Number(s) > 1 && Number(s) < 80_000) return somarDias('1899-12-30', Math.floor(Number(s)));
  const br = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  const iso = br ? `${br[3]}-${br[2]!.padStart(2, '0')}-${br[1]!.padStart(2, '0')}` : s.slice(0, 10);
  return dataValida(iso) ? iso : null;
}
const dinheiro = (s: string) => (/^\d+\.\d{3,}$/.test(s) ? Math.round(Number(s) * 100) : paraCentavos(s));

function converter(col: Coluna, s: string): { v?: unknown; erro?: string } {
  const ruim = { erro: `${col.rotulo} inválido(a): "${s.slice(0, 30)}"` };
  switch (col.formato) {
    case 'data': { const d = lerData(s); return d ? { v: d } : ruim; }
    case 'dinheiro': { const v = dinheiro(s); return v !== null && v >= 0 ? { v } : ruim; }
    case 'cpf': { const d = soDigitos(s).padStart(11, '0'); return cpfValido(d) ? { v: d } : ruim; }
    case 'cnpj': { const d = soDigitos(s).padStart(14, '0'); return cnpjValido(d) ? { v: d } : ruim; }
    case 'numero': { const n = Number(s.replace('%', '').replace(',', '.')); return Number.isFinite(n) && n >= 0 && n < 1e9 ? { v: n } : ruim; }
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? { v: s.toLowerCase() } : ruim;
    case 'simnao': return { v: /^(s|sim|x|1|true|verdadeiro)$/i.test(s) };
    case 'situacao_aluno': {
      const v = ({ pre: 'pre', prematricula: 'pre', ativo: 'ativo', matriculado: 'ativo', trancado: 'trancado', concluido: 'concluido', formado: 'concluido', desligado: 'desligado', inativo: 'desligado', evadido: 'desligado' } as Record<string, string>)[normalizar(s)];
      return v ? { v } : ruim;
    }
    case 'situacao_cobranca': {
      const v = ({ aberta: 'aberta', aberto: 'aberta', emaberto: 'aberta', pendente: 'aberta', atrasada: 'aberta', vencida: 'aberta', paga: 'paga', pago: 'paga', quitado: 'paga', quitada: 'paga', cancelada: 'cancelada', cancelado: 'cancelada' } as Record<string, string>)[normalizar(s)];
      return v ? { v } : ruim;
    }
    default: return s.length <= 300 ? { v: s } : { erro: `${col.rotulo}: texto longo demais.` };
  }
}

type Linha = { n: number; d: Record<string, any>; erros: string[] };
type Base = { porMatricula: Map<number, Row>; porCpf: Map<string, Row>; livres: number };

async function carregarBase(q: Query): Promise<Base> {
  const alunos = await q('select id, matricula, cpf from alunos where excluido_em is null');
  const [cfg] = await q('select limite_alunos from configuracoes');
  return {
    porMatricula: new Map(alunos.map((a) => [a.matricula, a])),
    porCpf: new Map(alunos.filter((a) => a.cpf).map((a) => [a.cpf, a])),
    livres: cfg!.limite_alunos - alunos.length,
  };
}
const acharAluno = (b: Base, d: Record<string, any>) => (d.aluno_matricula ? b.porMatricula.get(d.aluno_matricula) : undefined) ?? (d.aluno_cpf ? b.porCpf.get(d.aluno_cpf) : undefined);

/** Converte e confere todas as linhas sem gravar nada. */
export function conferir(tipo: string, linhas: string[][], mapa: Record<string, number>, extras: { chave: string; rotulo: string }[], base: Base) {
  const colunas = [...TIPOS[tipo]!.colunas, ...(tipo === 'alunos' ? extras.map((e) => ({ chave: e.chave, rotulo: e.rotulo, exemplo: '' }) as Coluna) : [])];
  const vistos = new Set<string>();
  let novos = 0, existentes = 0;
  const out: Linha[] = linhas.map((l, i) => {
    const d: Record<string, any> = {}, erros: string[] = [];
    for (const col of colunas) {
      const bruto = mapa[col.chave] === undefined ? '' : (l[mapa[col.chave]!] ?? '').trim();
      if (!bruto) {
        if (col.obrigatorio) erros.push(`Falta ${col.rotulo}.`);
        continue;
      }
      const r = converter(col, bruto);
      if (r.erro) erros.push(r.erro);
      else d[col.chave] = r.v;
    }
    const exigeAluno = tipo === 'cobrancas' || tipo === 'historico';
    if (!erros.length && ['responsaveis', 'turmas', 'cobrancas', 'historico'].includes(tipo)) {
      const informou = d.aluno_matricula || d.aluno_cpf;
      if (informou && !acharAluno(base, d)) erros.push('Aluno não encontrado: importe os alunos antes.');
      if (!informou && exigeAluno) erros.push('Informe a matrícula ou o CPF do aluno.');
    }
    if (tipo === 'alunos' && !erros.length) {
      const porMat = d.matricula ? base.porMatricula.get(d.matricula) : undefined;
      const porCpf = d.cpf ? base.porCpf.get(d.cpf) : undefined;
      if (porMat && d.cpf && porMat.cpf && porMat.cpf !== d.cpf) erros.push(`A matrícula ${d.matricula} já é de outro CPF.`);
      if (porCpf && d.matricula && porCpf.matricula !== d.matricula) erros.push(`Este CPF já está na matrícula ${porCpf.matricula}.`);
      for (const k of [d.cpf && `c${d.cpf}`, d.matricula && `m${d.matricula}`].filter(Boolean) as string[]) {
        if (vistos.has(k)) erros.push('Repetido na própria planilha.');
        vistos.add(k);
      }
      if (!erros.length) porMat || porCpf ? existentes++ : novos++;
    }
    return { n: i + 2, d, erros };
  });
  if (tipo === 'alunos' && novos > base.livres) out.unshift({ n: 0, d: {}, erros: [`O plano só permite mais ${Math.max(0, base.livres)} aluno(s), e a planilha tem ${novos} novos.`] });
  return { linhas: out, novos, existentes };
}

// ---------- gravação ----------

type Passo = { criados: number; atualizados: number; ignorados: number; antes: object[] };

/** Atualiza só o que veio preenchido e guarda o valor anterior, para poder desfazer. */
async function atualizar(q: Query, p: Passo, tabela: string, id: string, novos: Record<string, unknown>) {
  const cols = Object.keys(novos).filter((k) => novos[k] !== undefined);
  if (!cols.length) return;
  const [velho] = await q(`select ${cols.join(',')} from ${tabela} where id = $1`, [id]);
  await q(`update ${tabela} set ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...cols.map((k) => novos[k])]);
  p.antes.push({ t: tabela, id, v: velho });
  p.atualizados++;
}
async function inserir(q: Query, p: Passo, tabela: string, valores: Record<string, unknown>, conflito = '') {
  const cols = Object.keys(valores).filter((k) => valores[k] !== undefined);
  const r = await q(`insert into ${tabela} (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) ${conflito} returning id`, cols.map((k) => valores[k]));
  if (r.length) p.criados++;
  else p.ignorados++;
  return r[0]?.id as string | undefined;
}

const GRAVAR: Record<string, (q: Query, p: Passo, d: Record<string, any>, base: Base, imp: string, extras: string[]) => Promise<void>> = {
  async alunos(q, p, d, base, imp, extras) {
    const existente = (d.matricula ? base.porMatricula.get(d.matricula) : undefined) ?? (d.cpf ? base.porCpf.get(d.cpf) : undefined);
    const comuns = { nome: d.nome, cpf: d.cpf, rg: d.rg, data_nascimento: d.data_nascimento, email: d.email, telefone: d.telefone, endereco: d.endereco, status: d.status };
    const extra = Object.fromEntries(extras.filter((k) => d[k]).map((k) => [k, d[k]]));
    if (existente) {
      const [a] = await q('select extras from alunos where id = $1', [existente.id]);
      await atualizar(q, p, 'alunos', existente.id, { ...comuns, extras: Object.keys(extra).length ? { ...a!.extras, ...extra } : undefined });
      return;
    }
    const id = await inserir(q, p, 'alunos', { ...comuns, matricula: d.matricula, extras: extra, importacao_id: imp });
    const [a] = await q('select id, matricula, cpf from alunos where id = $1', [id]);
    if (d.matricula) await q("select setval(pg_get_serial_sequence('alunos', 'matricula'), (select max(matricula) from alunos))");
    base.porMatricula.set(a!.matricula, a!);
    if (a!.cpf) base.porCpf.set(a!.cpf, a!);
  },
  async responsaveis(q, p, d, base, imp) {
    const [existe] = d.cpf
      ? await q('select id from responsaveis where cpf = $1 and excluido_em is null', [d.cpf])
      : await q('select id from responsaveis where lower(nome) = lower($1) and excluido_em is null and ($2::text is null or email = $2) limit 1', [d.nome, d.email ?? null]);
    let id = existe?.id as string | undefined;
    if (id) await atualizar(q, p, 'responsaveis', id, { nome: d.nome, email: d.email, telefone: d.telefone });
    else id = await inserir(q, p, 'responsaveis', { nome: d.nome, cpf: d.cpf, email: d.email, telefone: d.telefone, importacao_id: imp });
    const a = acharAluno(base, d);
    if (!a) return;
    const novo = await q(`insert into aluno_responsaveis (aluno_id, responsavel_id, parentesco, financeiro) values ($1,$2,$3,$4) on conflict do nothing returning 1`,
      [a.id, id, (d.parentesco ?? 'Responsável').slice(0, 40), !!d.financeiro]);
    if (novo.length) p.antes.push({ t: 'vinculo', aluno: a.id, responsavel: id });
  },
  async turmas(q, p, d, base, imp) {
    let [curso] = await q('select id from cursos where lower(nome) = lower($1) and excluido_em is null limit 1', [d.curso]);
    curso ??= { id: await inserir(q, p, 'cursos', { nome: d.curso, mensalidade_centavos: d.mensalidade ?? 0, importacao_id: imp }) };
    let [turma] = await q('select id from turmas where curso_id = $1 and lower(nome) = lower($2) and excluido_em is null limit 1', [curso.id, d.turma]);
    turma ??= { id: await inserir(q, p, 'turmas', { curso_id: curso.id, nome: d.turma, turno: d.turno, importacao_id: imp }) };
    const a = acharAluno(base, d);
    if (!a) return;
    await inserir(q, p, 'matriculas', { aluno_id: a.id, turma_id: turma.id, desconto_bp: Math.min(10_000, Math.round((d.desconto ?? 0) * 100)), importacao_id: imp }, 'on conflict do nothing');
    const [al] = await q('select status from alunos where id = $1', [a.id]);
    if (al!.status === 'pre') await atualizar(q, p, 'alunos', a.id, { status: 'ativo' });
  },
  async cobrancas(q, p, d, base, imp) {
    const paga = d.situacao === 'paga';
    exigir(d.valor > 0, 'Há uma cobrança com valor zero.');
    await inserir(q, p, 'cobrancas', {
      aluno_id: acharAluno(base, d)!.id, descricao: d.descricao.slice(0, 120), competencia: d.vencimento.slice(0, 7), valor_centavos: d.valor,
      vencimento: d.vencimento, status: d.situacao ?? 'aberta', pago_em: paga ? (d.pago_em ?? d.vencimento) : undefined,
      valor_pago_centavos: paga ? (d.valor_pago ?? d.valor) : undefined, forma: paga ? (d.forma ?? 'Dinheiro').slice(0, 30) : undefined, importacao_id: imp,
    }, 'on conflict do nothing');
  },
  async empresas(q, p, d, _b, imp) {
    const dados = { razao_social: d.razao_social, contato_nome: d.contato_nome, email: d.email, telefone: d.telefone, valor_aprendiz_centavos: d.valor_aprendiz };
    const [e] = await q('select id from empresas where cnpj = $1 and excluido_em is null', [d.cnpj]);
    if (e) await atualizar(q, p, 'empresas', e.id, dados);
    else await inserir(q, p, 'empresas', { ...dados, cnpj: d.cnpj, importacao_id: imp });
  },
  async professores(q, p, d, _b, imp) {
    const [e] = d.email
      ? await q('select id from professores where lower(email) = $1 and excluido_em is null limit 1', [d.email])
      : await q('select id from professores where lower(nome) = lower($1) and excluido_em is null limit 1', [d.nome]);
    const dados = { nome: d.nome, email: d.email, telefone: d.telefone, especialidade: d.especialidade };
    if (e) await atualizar(q, p, 'professores', e.id, dados);
    else await inserir(q, p, 'professores', { ...dados, importacao_id: imp });
  },
  async historico(q, p, d, base, imp) {
    const nota = d.nota === undefined ? undefined : Math.min(999, d.nota);
    const freq = d.frequencia === undefined ? undefined : Math.min(100, Math.round(d.frequencia));
    const aluno = acharAluno(base, d)!.id;
    const [e] = await q('select id from historico_escolar where aluno_id = $1 and periodo = $2 and disciplina = $3', [aluno, d.periodo, d.disciplina]);
    if (e) await atualizar(q, p, 'historico_escolar', e.id, { curso: d.curso, nota, frequencia: freq });
    else await inserir(q, p, 'historico_escolar', { aluno_id: aluno, periodo: d.periodo, curso: d.curso, disciplina: d.disciplina, nota, frequencia: freq, importacao_id: imp });
  },
};

const POR_VEZ = 500;

async function obter(q: Query, id: string) {
  const [i] = await q('select * from importacoes where id = $1', [id]);
  if (!i) throw naoEncontrado();
  return i;
}
const extrasDaEscola = async (q: Query) => ((await q('select campos_extras from configuracoes'))[0]!.campos_extras ?? []) as { chave: string; rotulo: string }[];

async function executar(c: Ctx) {
  await sistema(c, async (q) => {
    const [i] = await q("select * from importacoes where id = $1 and status in ('analise','executando') for update", [c.params.id]);
    exigir(i && i.linhas, 'Esta importação já terminou.');
    const extras = await extrasDaEscola(q);
    const base = await carregarBase(q);
    // a conferência de repetidos vale para a planilha inteira; o limite do plano o banco garante
    const { linhas } = conferir(i.tipo, i.linhas, i.mapa, extras, i.processadas ? { porMatricula: new Map(), porCpf: new Map(), livres: Infinity } : base);
    const validas = i.processadas
      ? (i.linhas as string[][]).map((l, n) => conferir(i.tipo, [l], i.mapa, extras, { ...base, livres: Infinity }).linhas.at(-1)!).map((x, n) => ({ ...x, n: n + 2 }))
      : linhas.filter((l) => l.n);
    const p: Passo = { criados: 0, atualizados: 0, ignorados: 0, antes: [] };
    const ate = Math.min(validas.length, i.processadas + POR_VEZ);
    for (const l of validas.slice(i.processadas, ate)) {
      if (l.erros.length) { p.ignorados++; continue; }
      await GRAVAR[i.tipo]!(q, p, l.d, base, i.id, extras.map((e) => e.chave));
    }
    const fim = ate >= i.total;
    await q(`update importacoes set processadas = $2, criados = criados + $3, atualizados = atualizados + $4, ignorados = ignorados + $5,
        antes = antes || $6::jsonb, status = $7, linhas = case when $7 = 'concluida' then null else linhas end where id = $1`,
      [i.id, ate, p.criados, p.atualizados, p.ignorados, JSON.stringify(p.antes), fim ? 'concluida' : 'executando']);
    if (fim) await auditar(q, c, 'importacao.concluir', 'importacoes', i.id, { tipo: i.tipo, linhas: i.total });
  });
  return redirecionar(`/importar/${c.params.id}`);
}

async function desfazer(c: Ctx) {
  const r = await sistema(c, async (q) => {
    const [i] = await q("select * from importacoes where id = $1 and status in ('concluida','executando') for update", [c.params.id]);
    exigir(i, 'Não há o que desfazer.');
    // primeiro os vínculos e lançamentos, depois os cadastros; o que já ganhou outros lançamentos fica
    for (const a of i.antes as any[]) if (a.t === 'vinculo') await q('delete from aluno_responsaveis where aluno_id = $1 and responsavel_id = $2', [a.aluno, a.responsavel]);
    let removidos = 0, mantidos = 0;
    const apagar = async (tabela: string, condicao = 'true') => {
      const [t] = await q(`select count(*) as n from ${tabela} where importacao_id = $1`, [i.id]);
      const n = (await q(`delete from ${tabela} x where x.importacao_id = $1 and (${condicao}) returning 1`, [i.id])).length;
      removidos += n;
      mantidos += t!.n - n;
    };
    const semUso = (...pares: [string, string][]) => pares.map(([t, col]) => `not exists (select 1 from ${t} u where u.${col} = x.id)`).join(' and ');
    await apagar('cobrancas', 'x.gateway_id is null');
    await apagar('matriculas');
    await apagar('historico_escolar');
    await apagar('alunos', semUso(['matriculas', 'aluno_id'], ['cobrancas', 'aluno_id'], ['documentos', 'aluno_id'], ['contratos', 'aluno_id'], ['presencas', 'aluno_id'], ['notas', 'aluno_id'],
      ['solicitacoes', 'aluno_id'], ['contratos_aprendizagem', 'aluno_id'], ['acordos', 'aluno_id'], ['historico_escolar', 'aluno_id'], ['aluno_responsaveis', 'aluno_id']));
    await apagar('responsaveis', `x.usuario_id is null and ${semUso(['aluno_responsaveis', 'responsavel_id'])}`);
    await apagar('turmas', semUso(['matriculas', 'turma_id'], ['turma_disciplinas', 'turma_id']));
    await apagar('cursos', semUso(['turmas', 'curso_id'], ['disciplinas', 'curso_id']));
    await apagar('empresas', semUso(['alunos', 'empresa_id'], ['cobrancas', 'empresa_id'], ['documentos', 'empresa_id'], ['contratos_aprendizagem', 'empresa_id'], ['usuarios', 'empresa_id'], ['acordos', 'empresa_id']));
    await apagar('professores', `x.usuario_id is null and ${semUso(['turma_disciplinas', 'professor_id'])}`);
    // devolve os valores que foram sobrescritos, do mais recente para o mais antigo
    for (const a of (i.antes as any[]).filter((x) => x.t !== 'vinculo').reverse()) {
      if (!['alunos', 'responsaveis', 'empresas', 'professores', 'historico_escolar'].includes(a.t)) continue;
      const cols = Object.keys(a.v).filter((k) => /^[a-z_]+$/.test(k));
      await q(`update ${a.t} set (${cols.join(',')}) = (select ${cols.join(',')} from json_populate_record(null::${a.t}, $2::json)) where id = $1`, [a.id, JSON.stringify(a.v)])
        .catch(() => { throw new Error('Não foi possível restaurar os valores anteriores.'); });
    }
    await q("update importacoes set status = 'desfeita', linhas = null, antes = '[]' where id = $1", [i.id]);
    await auditar(q, c, 'importacao.desfazer', 'importacoes', i.id, { removidos, mantidos });
    return { removidos, mantidos };
  });
  return pagina(c, 'Importação desfeita', html`<p class="aviso bom">${r.removidos} registro(s) removido(s). Os valores alterados voltaram ao que eram.</p>
    ${r.mantidos ? html`<p class="aviso atencao">${r.mantidos} registro(s) foram mantidos porque já têm outros lançamentos.</p>` : ''}<p>${link('/importar', 'Voltar', 'btn')}</p>`);
}

// ---------- telas ----------

async function inicio(c: Ctx) {
  const anteriores = await sistema(c, (q) => q('select id, tipo, arquivo, status, total, criados, atualizados, criado_em from importacoes order by criado_em desc limit 30'));
  return pagina(c, 'Importar dados', html`
    <p>Comece pelos <b>alunos</b>; os demais usam a matrícula ou o CPF deles. Para documentos, use ${link('/documentos/lote', 'Enviar documentos em lote')}.</p>
    ${cartao('1. Baixe um modelo (ou use a planilha que a escola já tem)', html`<p class="opcoes">${Object.entries(TIPOS).map(([k, t]) => link(`/importar/modelo/${k}`, t.nome, 'btn sec mini'))}</p>`)}
    ${cartao('2. Envie a planilha (.xlsx ou .csv, até 8 MB)', html`<form method="post" action="/importar" enctype="multipart/form-data" class="grade">${csrf(c)}
      <label class="campo"><span>O que há na planilha</span><select name="tipo" required>${Object.entries(TIPOS).map(([k, t]) => html`<option value="${k}">${t.nome}</option>`)}</select></label>
      <label class="campo"><span>Arquivo</span><input type="file" name="arquivo" accept=".xlsx,.csv" required></label>
      <label class="marcar largo"><input type="checkbox" name="autorizo" value="1" required> <span>A escola autorizou o uso destes dados no portal.</span></label>
      <div class="largo"><button class="btn">Enviar e conferir</button></div></form>
      <p><small>Nada é gravado antes de você conferir. Depois de importar, apague a planilha do computador e não a envie por WhatsApp ou e-mail.</small></p>`)}
    ${cartao('Importações anteriores', tabela(['Quando', 'Tipo', 'Arquivo', 'Linhas', 'Novos', 'Atualizados', 'Situação', ''], anteriores.map((i) => [
      dataHora(i.criado_em), TIPOS[i.tipo]?.nome ?? i.tipo, i.arquivo, i.total, i.criados, i.atualizados,
      selo(i.status === 'concluida' ? 'concluida' : i.status === 'desfeita' ? 'cancelada' : 'pendente', { analise: 'Aguardando conferência', executando: 'Pela metade', concluida: 'Concluída', desfeita: 'Desfeita' }[i.status as string]!),
      i.status === 'desfeita' ? '' : link(`/importar/${i.id}`, 'Abrir', 'btn sec mini')]), 'Nenhuma importação.'))}`);
}

async function enviar(c: Ctx) {
  c.app.limitador.consumir(`importar:${c.user!.id}`, 20, 10 * 60_000);
  const tipo = umDe(campo(c, 'tipo'), Object.keys(TIPOS));
  exigir(campo(c, 'autorizo') === '1', 'Confirme que a escola autorizou o uso dos dados.');
  const f = c.form!.get('arquivo');
  exigir(f && typeof f !== 'string' && f.size > 0 && f.size <= 8 * 1024 * 1024, 'Envie uma planilha de até 8 MB.');
  const [cabecalho, ...linhas] = lerPlanilha(Buffer.from(await (f as File).arrayBuffer()));
  const id = await sistema(c, async (q) => {
    const extras = tipo === 'alunos' ? await extrasDaEscola(q) : [];
    const mapa = mapearSozinho([...TIPOS[tipo]!.colunas, ...extras.map((e) => ({ ...e, exemplo: '' }))], cabecalho!);
    const [i] = await q(`insert into importacoes (tipo, arquivo, cabecalho, linhas, mapa, total, criado_por) values ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7) returning id`,
      [tipo, (f as File).name.slice(0, 120), JSON.stringify(cabecalho), JSON.stringify(linhas), JSON.stringify(mapa), linhas.length, c.user!.id]);
    await auditar(q, c, 'importacao.enviar', 'importacoes', i!.id, { tipo, linhas: linhas.length });
    return i!.id;
  });
  return redirecionar(`/importar/${id}`);
}

async function ver(c: Ctx) {
  const { i, extras, base } = await sistema(c, async (q) => {
    const i = await obter(q, c.params.id!);
    return { i, extras: await extrasDaEscola(q), base: await carregarBase(q) };
  });
  const tipo = TIPOS[i.tipo]!;
  const voltar = html`<p>${link('/importar', '← Importações')}</p>`;
  if (i.status === 'concluida' || i.status === 'desfeita')
    return pagina(c, `Importação — ${tipo.nome}`, html`${voltar}
      ${i.status === 'concluida' ? html`<p class="aviso bom">Importação concluída.</p>
        <div class="numeros">${numero('Novos', String(i.criados), '', 'bom', 'check')}${numero('Atualizados', String(i.atualizados))}${numero('Ignorados', String(i.ignorados), 'com erro ou já existentes')}</div>
        ${botaoPost(c, `/importar/${i.id}/desfazer`, 'Desfazer esta importação', 'perigo', 'Desfazer a importação inteira?')}` : html`<p class="aviso info">Importação desfeita.</p>`}`);
  if (i.status === 'executando')
    return pagina(c, `Importando — ${tipo.nome}`, cartao(`${i.processadas} de ${i.total} linhas`, html`
      <progress max="${i.total}" value="${i.processadas}">${i.processadas} de ${i.total}</progress>
      <form method="post" action="/importar/${i.id}/executar" data-continuar>${csrf(c)}<p><button class="btn">Continuar</button></p></form>
      ${botaoPost(c, `/importar/${i.id}/desfazer`, 'Parar e desfazer', 'perigo', 'Parar e desfazer o que já entrou?')}`));
  const colunas = [...tipo.colunas, ...(i.tipo === 'alunos' ? extras.map((e) => ({ ...e, exemplo: '' }) as Coluna) : [])];
  const cab = i.cabecalho as string[];
  const r = conferir(i.tipo, i.linhas, i.mapa, extras, base);
  const comErro = r.linhas.filter((l) => l.n && l.erros.length);
  const bloqueio = r.linhas.find((l) => !l.n)?.erros[0];
  const certas = r.linhas.filter((l) => l.n && !l.erros.length).length;
  return pagina(c, `Conferir — ${tipo.nome}`, html`${voltar}
    ${cartao('3. Qual coluna é o quê', html`<form method="post" action="/importar/${i.id}/colunas">${csrf(c)}<div class="mapa">${colunas.map((col) => html`
      <label class="campo"><span>${col.rotulo}${col.obrigatorio ? html` <b>*</b>` : ''}</span><select name="${col.chave}"><option value="">— não importar —</option>
      ${cab.map((h, n) => html`<option value="${n}" ${i.mapa[col.chave] === n ? 'selected' : ''}>${h || `coluna ${n + 1}`}</option>`)}</select></label>`)}</div>
      <p><button class="btn sec">Conferir de novo</button></p></form>`)}
    ${cartao('4. Prévia (5 primeiras linhas)', tabela(cab.map((h, n) => h || `coluna ${n + 1}`), (i.linhas as string[][]).slice(0, 5).map((l) => cab.map((_, n) => l[n] ?? ''))))}
    ${bloqueio ? html`<p class="aviso critico" role="alert">${bloqueio} Envie menos linhas ou peça para aumentar o limite do plano.</p>` : ''}
    <div class="numeros">${numero('Linhas prontas', String(certas), i.tipo === 'alunos' ? `${r.novos} novos · ${r.existentes} atualizações` : '', 'bom', 'check')}${numero('Linhas com erro', String(comErro.length), 'ficam de fora', comErro.length ? 'critico' : '', 'alerta')}</div>
    ${comErro.length ? cartao('O que corrigir', tabela(['Linha', 'Problema'], comErro.slice(0, 100).map((l) => [l.n, l.erros.join(' ')]))) : ''}
    ${certas && !bloqueio ? html`<form method="post" action="/importar/${i.id}/executar">${csrf(c)}<button class="btn">Importar ${certas} linha(s)</button></form>` : bloqueio ? '' : html`<p class="aviso critico">Nada pronto para importar. Ajuste as colunas ou a planilha.</p>`}
    ${botaoPost(c, `/importar/${i.id}/descartar`, 'Descartar esta planilha', 'sec')}`);
}

export const rotasImportar: Rota[] = [
  rota('GET', '/importar', 'importar', inicio),
  rota('POST', '/importar', 'importar', enviar),
  rota('GET', '/importar/modelo/:tipo', 'importar', async (c) => {
    const t = TIPOS[c.params.tipo!];
    if (!t) throw naoEncontrado();
    return new Response(montarCsv(t.colunas.map((x) => x.rotulo), [t.colunas.map((x) => x.exemplo)]), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="modelo-${c.params.tipo}.csv"` },
    });
  }),
  rota('GET', '/importar/:id', 'importar', ver),
  rota('POST', '/importar/:id/colunas', 'importar', async (c) => {
    await sistema(c, async (q) => {
      const i = await obter(q, c.params.id!);
      exigir(i.status === 'analise', 'Esta importação já começou.');
      const chaves = [...TIPOS[i.tipo]!.colunas, ...(await extrasDaEscola(q))].map((x) => x.chave);
      const mapa = Object.fromEntries(chaves.map((k) => [k, campo(c, k)]).filter(([, v]) => /^\d{1,3}$/.test(v!)).map(([k, v]) => [k, Number(v)]));
      await q('update importacoes set mapa = $2::jsonb where id = $1', [i.id, JSON.stringify(mapa)]);
    });
    return redirecionar(`/importar/${c.params.id}`);
  }),
  rota('POST', '/importar/:id/executar', 'importar', executar),
  rota('POST', '/importar/:id/desfazer', 'importar', desfazer),
  rota('POST', '/importar/:id/descartar', 'importar', async (c) => {
    await sistema(c, (q) => q("update importacoes set status = 'desfeita', linhas = null where id = $1 and status = 'analise'", [c.params.id]));
    return ok('/importar', 'removido');
  }),
];
