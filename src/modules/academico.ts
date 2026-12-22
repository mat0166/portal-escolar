import { auditar } from '../core/audit.ts';
import type { Query } from '../core/db.ts';
import { dataBR, diasEntre, hoje, moeda, nomeStatus } from '../core/format.ts';
import { html } from '../core/html.ts';
import { busca, campo, como, naoEncontrado, ok, rota, type Ctx, type Rota } from '../core/http.ts';
import { data, exigir, obrigatorio, paraCentavos, umDe, uuid, UUID } from '../core/validate.ts';
import { alunoEscolhido, botaoPost, cartao, csrf, entrada, formulario, link, paginacao, selo, tabela } from '../ui/components.ts';
import { sha256 } from '../core/crypto.ts';
import { preencher } from './documentos.ts';
import { pagina } from '../ui/layout.ts';
import { gerarParcelas } from './cobrancas.ts';
import { lerFormulario, type Col } from './cadastros.ts';
import { pode } from '../core/permissions.ts';

// ---------- matrículas ----------

async function listaMatriculas(c: Ctx) {
  const n = Math.max(1, Math.min(2000, Number(busca(c, 'p')) || 1));
  const linhas = await como(c, (q) =>
    q(`select m.id, a.id as aluno_id, a.nome, a.matricula, t.nome as turma, c.nome as curso, m.data, m.status
         from matriculas m join alunos a on a.id = m.aluno_id join turmas t on t.id = m.turma_id join cursos c on c.id = t.curso_id
        where a.excluido_em is null order by m.data desc, a.nome limit 51 offset ${(n - 1) * 50}`));
  return pagina(c, 'Matrículas', cartao('Lista', html`${tabela(['Aluno', 'Curso', 'Turma', 'Data', 'Situação', ''],
    linhas.slice(0, 50).map((m) => [link(`/alunos/${m.aluno_id}`, m.nome), m.curso, m.turma, dataBR(m.data), selo(m.status),
      html`<form method="post" action="/matriculas/${m.id}/situacao" class="filtros">${csrf(c)}<select name="status" aria-label="Situação">${['ativa', 'trancada', 'concluida', 'cancelada'].map((s) => html`<option value="${s}" ${s === m.status ? 'selected' : ''}>${nomeStatus(s)}</option>`)}</select><button class="btn sec mini">Alterar</button></form>`]),
    'Nenhuma matrícula.')}${paginacao(c, n, linhas.length > 50)}`, link('/matriculas/nova', 'Nova matrícula', 'btn')));
}

async function novaMatricula(c: Ctx) {
  const { aluno, turmas } = await como(c, async (q) => ({
    aluno: await alunoEscolhido(q, busca(c, 'aluno')),
    turmas: await q(`select t.id, t.nome, c.nome as curso, c.mensalidade_centavos, t.vagas,
                             (select count(*) from matriculas m where m.turma_id = t.id and m.status = 'ativa') as ocupadas
                        from turmas t join cursos c on c.id = t.curso_id
                       where t.excluido_em is null and t.status <> 'encerrada' order by c.nome, t.nome`),
  }));
  const vagas = (t: (typeof turmas)[number]) => (!t.vagas ? '' : t.ocupadas >= t.vagas ? ' · LOTADA' : ` · ${t.vagas - t.ocupadas} vaga(s)`);
  const lotada = turmas.some((t) => t.vagas && t.ocupadas >= t.vagas);
  return pagina(c, 'Nova matrícula', cartao('Matrícula e plano de pagamento', html`
    <form method="post" action="/matriculas" class="grade" data-previa="mensalidade">${csrf(c)}
      ${entrada({ nome: 'aluno', rotulo: 'Aluno já cadastrado', tipo: 'busca', fonte: 'alunos', largo: true, ...aluno })}
      ${pode(c.user!.papel, 'alunos.editar') ? html`<details class="largo bloco-novo"><summary>Aluno novo? Cadastre aqui mesmo</summary>
        <div class="grade">
          ${[...ALUNO_NOVO, ...PAGADOR].map((f) => html`${f.nome === 'resp_nome' ? html`<p class="largo"><b>Responsável que paga</b> (deixe vazio se for o próprio aluno)</p>` : ''}${entrada({ nome: f.nome, rotulo: f.rotulo, tipo: f.tipo === 'cpf' ? 'text' : (f.tipo as 'date' | 'tel' | 'email' | undefined), valor: f.padrao })}`)}
        </div></details>` : ''}
      ${entrada({ nome: 'turma', rotulo: 'Turma', tipo: 'select', obrigatorio: true, largo: true, opcoes: turmas.map((t) => ({ valor: t.id, texto: `${t.curso} — ${t.nome} · ${moeda(t.mensalidade_centavos)}/mês${vagas(t)}`, centavos: t.mensalidade_centavos, desativada: !!t.vagas && t.ocupadas >= t.vagas })) })}
      ${lotada ? html`<p class="largo dica">Turma lotada? Aumente o número de vagas em <a href="/turmas">Turmas</a>.</p>` : ''}
      ${entrada({ nome: 'desconto', rotulo: 'Bolsa / desconto (%)', tipo: 'number', valor: 0 })}
      ${entrada({ nome: 'parcelas', rotulo: 'Número de parcelas (0 = nenhuma)', tipo: 'number', valor: 12, obrigatorio: true })}
      ${entrada({ nome: 'inicio', rotulo: 'Primeiro mês', tipo: 'month', valor: hoje().slice(0, 7), obrigatorio: true })}
      ${entrada({ nome: 'dia', rotulo: 'Dia do vencimento (1 a 28)', tipo: 'number', valor: 10, obrigatorio: true })}
      ${c.app.org!.modulos.includes('financeiro') ? html`<p class="largo previa" data-previa-saida aria-live="polite">Escolha a turma para ver o valor das parcelas.</p>` : ''}
      <div class="largo"><button class="btn">Matricular</button></div>
    </form>`));
}

/** Campos do cadastro rápido dentro da matrícula. */
const ALUNO_NOVO: Col[] = [
  { nome: 'novo_nome', rotulo: 'Nome completo do aluno', obrigatorio: true },
  { nome: 'novo_nascimento', rotulo: 'Data de nascimento', tipo: 'date', obrigatorio: true },
  { nome: 'novo_cpf', rotulo: 'CPF do aluno', tipo: 'cpf' },
  { nome: 'novo_telefone', rotulo: 'Telefone', tipo: 'tel' },
  { nome: 'novo_email', rotulo: 'E-mail', tipo: 'email' },
];
const PAGADOR: Col[] = [
  { nome: 'resp_nome', rotulo: 'Nome do responsável', obrigatorio: true },
  { nome: 'resp_cpf', rotulo: 'CPF do responsável', tipo: 'cpf', obrigatorio: true },
  { nome: 'resp_telefone', rotulo: 'Telefone do responsável', tipo: 'tel' },
  { nome: 'resp_email', rotulo: 'E-mail do responsável', tipo: 'email' },
  { nome: 'resp_parentesco', rotulo: 'Parentesco', padrao: 'Responsável' },
];

async function matricular(c: Ctx) {
  const preencheu = (campos: Col[]) => campos.some((f) => !f.padrao && campo(c, f.nome));
  const querNovo = preencheu(ALUNO_NOVO) || preencheu(PAGADOR);
  exigir(!(querNovo && campo(c, 'aluno')), 'Escolha um aluno já cadastrado OU preencha um aluno novo, não os dois.');
  exigir(!querNovo || pode(c.user!.papel, 'alunos.editar'), 'Seu perfil não pode cadastrar alunos.');
  const novo = querNovo ? lerFormulario(c, ALUNO_NOVO) : null;
  const resp = preencheu(PAGADOR) ? lerFormulario(c, PAGADOR) : null;
  let aluno = novo ? '' : uuid(campo(c, 'aluno'), 'aluno');
  const turma = uuid(campo(c, 'turma'), 'turma');
  const desconto = Number(campo(c, 'desconto') || 0);
  const parcelas = Number(campo(c, 'parcelas') || 0);
  const dia = Number(campo(c, 'dia') || 10);
  const inicio = campo(c, 'inicio');
  exigir(desconto >= 0 && desconto <= 100, 'O desconto vai de 0 a 100%.');
  exigir(Number.isInteger(parcelas) && parcelas >= 0 && parcelas <= 36, 'Gere de 0 a 36 parcelas.');
  exigir(Number.isInteger(dia) && dia >= 1 && dia <= 28, 'O dia do vencimento vai de 1 a 28.');
  exigir(/^\d{4}-(0[1-9]|1[0-2])$/.test(inicio), 'Competência inválida.');
  await como(c, async (q) => {
    if (novo) {
      if (novo.novo_cpf) {
        const [ja] = await q('select nome from alunos where cpf = $1 and excluido_em is null', [novo.novo_cpf]);
        exigir(!ja, `Já existe um aluno com esse CPF: ${ja?.nome}. Escolha em "Aluno já cadastrado".`);
      }
      const [n] = await q("insert into alunos (nome, data_nascimento, cpf, telefone, email, status) values ($1,$2,$3,$4,$5,'ativo') returning id",
        [novo.novo_nome, novo.novo_nascimento, novo.novo_cpf, novo.novo_telefone, novo.novo_email]);
      aluno = n!.id;
      await auditar(q, c, 'alunos.criar', 'alunos', aluno);
      if (resp) {
        // irmãos: se o responsável já existe, só vincula
        let [r] = await q('select id from responsaveis where cpf = $1 and excluido_em is null', [resp.resp_cpf]);
        if (!r) {
          [r] = await q('insert into responsaveis (nome, cpf, telefone, email) values ($1,$2,$3,$4) returning id', [resp.resp_nome, resp.resp_cpf, resp.resp_telefone, resp.resp_email]);
          await auditar(q, c, 'responsaveis.criar', 'responsaveis', r!.id);
        }
        await q('insert into aluno_responsaveis (aluno_id, responsavel_id, parentesco, financeiro) values ($1,$2,$3,true)', [aluno, r!.id, resp.resp_parentesco]);
      }
    }
    const [t] = await q('select t.vagas, c.nome, c.mensalidade_centavos, (select count(*) from matriculas where turma_id = t.id and status = \'ativa\') as ocupadas from turmas t join cursos c on c.id = t.curso_id where t.id = $1', [turma]);
    exigir(t, 'Turma não encontrada.');
    exigir(!t.vagas || t.ocupadas < t.vagas, `Turma lotada (${t.ocupadas} de ${t.vagas} vagas). Aumente as vagas em Turmas ou escolha outra.`);
    const [m] = await q('insert into matriculas (aluno_id, turma_id, desconto_bp) values ($1,$2,$3) returning id', [aluno, turma, Math.round(desconto * 100)]);
    await q("update alunos set status = 'ativo' where id = $1 and status = 'pre'", [aluno]);
    const valor = Math.round(t.mensalidade_centavos * (1 - desconto / 100));
    const n = parcelas && valor > 0 && c.app.org!.modulos.includes('financeiro') ? await gerarParcelas(q, { alunoId: aluno, inicio, parcelas, dia, valor, descricao: `Mensalidade ${t.nome}`, por: c.user!.id }) : 0;
    await auditar(q, c, 'matriculas.criar', 'matriculas', m!.id, { parcelas: n });
    // contrato gerado sozinho, se a escola escolheu um modelo em Automações
    const [modelo] = c.app.org!.modulos.includes('contratos')
      ? await q('select x.nome, x.corpo from configuracoes i join modelos_contrato x on x.id = i.modelo_matricula_id where x.excluido_em is null') : [];
    if (modelo) {
      const corpo = await preencher(q, modelo.corpo, aluno);
      const [k] = await q('insert into contratos (aluno_id, titulo, corpo, sha256) values ($1,$2,$3,$4) returning id', [aluno, modelo.nome, corpo, sha256(corpo)]);
      await auditar(q, c, 'contratos.emitir', 'contratos', k!.id, { automatico: true });
    }
  });
  return ok(`/alunos/${aluno}`, 'matriculado');
}

// ---------- diário de classe ----------

async function obterTd(q: Query, c: Ctx, id: string) {
  const restricao = c.user!.papel === 'professor' ? 'and td.id in (select app_td_professor())' : '';
  const [td] = await q(`select td.id, td.turma_id, t.nome as turma, d.nome as disciplina from turma_disciplinas td
    join turmas t on t.id = td.turma_id join disciplinas d on d.id = td.disciplina_id where td.id = $1 ${restricao}`, [id]);
  if (!td) throw naoEncontrado();
  return td;
}

async function listaDiario(c: Ctx) {
  const restricao = c.user!.papel === 'professor' ? 'and td.id in (select app_td_professor())' : '';
  const linhas = await como(c, (q) =>
    q(`select td.id, t.nome as turma, d.nome as disciplina, p.nome as professor from turma_disciplinas td
        join turmas t on t.id = td.turma_id join disciplinas d on d.id = td.disciplina_id left join professores p on p.id = td.professor_id
       where t.excluido_em is null ${restricao} order by t.nome, d.nome`));
  return pagina(c, 'Diário de classe', cartao('Minhas turmas', tabela(['Turma', 'Disciplina', 'Professor', ''],
    linhas.map((l) => [l.turma, l.disciplina, l.professor ?? (c.user!.papel === 'professor' ? c.user!.nome : '—'), link(`/diario/${l.id}`, 'Abrir diário')]),
    'Nenhuma turma atribuída.')));
}

async function verDiario(c: Ctx) {
  const r = await como(c, async (q) => ({
    td: await obterTd(q, c, c.params.id!),
    aulas: await q(`select a.id, a.data, a.tipo, a.conteudo, count(p.*) filter (where p.situacao = 'presente') as presentes, count(p.*) as total
                      from aulas a left join presencas p on p.aula_id = a.id where a.turma_disciplina_id = $1 group by a.id order by a.data desc`, [c.params.id]),
    avals: await q('select id, titulo, data, nota_maxima from avaliacoes where turma_disciplina_id = $1 order by data', [c.params.id]),
  }));
  return pagina(c, `${r.td.disciplina} — ${r.td.turma}`, html`
    <p>${link('/diario', '← Diário')}</p>
    ${cartao('Registrar aula', formulario(c, { acao: `/diario/${r.td.id}/aulas`, botao: 'Registrar e fazer chamada', campos: [
      { nome: 'data', rotulo: 'Data da aula', tipo: 'date', obrigatorio: true, valor: hoje() },
      { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', obrigatorio: true, valor: 'normal', opcoes: [{ valor: 'normal', texto: 'Aula normal' }, { valor: 'reposicao', texto: 'Reposição' }] },
      { nome: 'conteudo', rotulo: 'Conteúdo ministrado', tipo: 'textarea', obrigatorio: true },
      { nome: 'observacoes', rotulo: 'Observações / próxima aula', tipo: 'textarea' }] }))}
    ${cartao('Aulas', tabela(['Data', 'Conteúdo', 'Presença', ''], r.aulas.map((a) => [dataBR(a.data), a.conteudo.slice(0, 80), `${a.presentes}/${a.total}`, link(`/diario/aula/${a.id}`, 'Chamada')]), 'Nenhuma aula registrada.'))}
    ${cartao('Avaliações', html`${tabela(['Avaliação', 'Data', 'Nota máxima', ''], r.avals.map((a) => [a.titulo, dataBR(a.data), a.nota_maxima, link(`/diario/avaliacao/${a.id}`, 'Lançar notas')]), 'Nenhuma avaliação.')}
      ${formulario(c, { acao: `/diario/${r.td.id}/avaliacoes`, botao: 'Criar avaliação', compacto: true, campos: [
        { nome: 'titulo', rotulo: 'Título', obrigatorio: true }, { nome: 'data', rotulo: 'Data', tipo: 'date', obrigatorio: true, valor: hoje() },
        { nome: 'maxima', rotulo: 'Nota máxima', tipo: 'number', obrigatorio: true, valor: 10 }] })}`)}`);
}

async function criarAula(c: Ctx) {
  const d = data(campo(c, 'data'));
  const tipo = umDe(campo(c, 'tipo'), ['normal', 'reposicao']);
  const conteudo = obrigatorio(campo(c, 'conteudo'), 'Conteúdo', 2000);
  const id = await como(c, async (q) => {
    const td = await obterTd(q, c, c.params.id!);
    const [a] = await q('insert into aulas (turma_disciplina_id, data, tipo, conteudo, observacoes, criada_por) values ($1,$2,$3,$4,$5,$6) returning id',
      [td.id, d, tipo, conteudo, campo(c, 'observacoes').slice(0, 2000) || null, c.user!.id]);
    await auditar(q, c, 'aulas.criar', 'aulas', a!.id);
    return a!.id;
  });
  return ok(`/diario/aula/${id}`, 'criado');
}

async function obterAula(q: Query, c: Ctx) {
  const [a] = await q('select * from aulas where id = $1', [c.params.id]);
  if (!a) throw naoEncontrado();
  return { aula: a, td: await obterTd(q, c, a.turma_disciplina_id) };
}
const alunosDaTurma = (q: Query, turmaId: string) =>
  q("select a.id, a.nome, a.matricula from matriculas m join alunos a on a.id = m.aluno_id where m.turma_id = $1 and m.status = 'ativa' and a.excluido_em is null order by a.nome", [turmaId]);

async function verAula(c: Ctx) {
  const r = await como(c, async (q) => {
    const { aula, td } = await obterAula(q, c);
    return { aula, td, alunos: await alunosDaTurma(q, td.turma_id), marcas: await q('select aluno_id, situacao from presencas where aula_id = $1', [aula.id]) };
  });
  const marca = new Map(r.marcas.map((m) => [m.aluno_id, m.situacao]));
  const retroativa = diasEntre(r.aula.data, hoje()) > 7;
  return pagina(c, `Chamada de ${dataBR(r.aula.data)}`, html`
    <p>${link(`/diario/${r.td.id}`, `← ${r.td.disciplina} — ${r.td.turma}`)}</p>
    <form method="post" action="/diario/aula/${r.aula.id}">${csrf(c)}
      ${cartao('Lista de chamada', tabela(['Matrícula', 'Aluno', 'Presença'], r.alunos.map((a) => [a.matricula, a.nome,
        html`${['presente', 'falta', 'justificada'].map((s) => html`<label class="marcar"><input type="radio" name="p_${a.id}" value="${s}" ${(marca.get(a.id) ?? 'presente') === s ? 'checked' : ''}> ${s}</label> `)}`]), 'Nenhum aluno ativo nesta turma.'))}
      ${cartao('Conteúdo', html`<div class="grade">
        <label class="campo largo"><span>Conteúdo ministrado</span><textarea name="conteudo" required maxlength="2000">${r.aula.conteudo}</textarea></label>
        ${retroativa ? html`<label class="campo largo"><span>Justificativa da edição retroativa (obrigatória após 7 dias)</span><input name="justificativa" required maxlength="300"></label>` : ''}
        <div class="largo"><button class="btn">Salvar chamada</button></div></div>`)}
    </form>`);
}

async function salvarAula(c: Ctx) {
  const conteudo = obrigatorio(campo(c, 'conteudo'), 'Conteúdo', 2000);
  const justificativa = campo(c, 'justificativa').slice(0, 300);
  await como(c, async (q) => {
    const { aula, td } = await obterAula(q, c);
    exigir(diasEntre(aula.data, hoje()) <= 7 || justificativa.length >= 5, 'Justifique a edição retroativa.');
    await q('update aulas set conteudo = $2 where id = $1', [aula.id, conteudo]);
    for (const a of await alunosDaTurma(q, td.turma_id)) {
      const s = campo(c, `p_${a.id}`);
      if (!['presente', 'falta', 'justificada'].includes(s)) continue;
      await q('insert into presencas (aula_id, aluno_id, situacao) values ($1,$2,$3) on conflict (aula_id, aluno_id) do update set situacao = $3', [aula.id, a.id, s]);
    }
    await auditar(q, c, 'aulas.chamada', 'aulas', aula.id, justificativa ? { justificativa } : {});
  });
  return ok(`/diario/aula/${c.params.id}`);
}

async function obterAval(q: Query, c: Ctx) {
  const [a] = await q('select * from avaliacoes where id = $1', [c.params.id]);
  if (!a) throw naoEncontrado();
  return { aval: a, td: await obterTd(q, c, a.turma_disciplina_id) };
}

async function verAvaliacao(c: Ctx) {
  const r = await como(c, async (q) => {
    const { aval, td } = await obterAval(q, c);
    return { aval, td, alunos: await alunosDaTurma(q, td.turma_id), notas: await q('select aluno_id, nota from notas where avaliacao_id = $1', [aval.id]) };
  });
  const nota = new Map(r.notas.map((n) => [n.aluno_id, n.nota]));
  return pagina(c, `Notas — ${r.aval.titulo}`, html`
    <p>${link(`/diario/${r.td.id}`, `← ${r.td.disciplina} — ${r.td.turma}`)}</p>
    <form method="post" action="/diario/avaliacao/${r.aval.id}">${csrf(c)}
    ${cartao(`Nota máxima: ${r.aval.nota_maxima}`, html`${tabela(['Matrícula', 'Aluno', 'Nota'], r.alunos.map((a) => [a.matricula, a.nome,
      html`<input name="n_${a.id}" inputmode="decimal" value="${nota.has(a.id) ? String(nota.get(a.id)).replace('.', ',') : ''}" aria-label="Nota de ${a.nome}">`]))}
      <p><button class="btn">Salvar notas</button></p>`)}</form>`);
}

async function salvarNotas(c: Ctx) {
  await como(c, async (q) => {
    const { aval, td } = await obterAval(q, c);
    for (const a of await alunosDaTurma(q, td.turma_id)) {
      const s = campo(c, `n_${a.id}`);
      if (!s) {
        await q('delete from notas where avaliacao_id = $1 and aluno_id = $2', [aval.id, a.id]);
        continue;
      }
      const v = paraCentavos(s);
      exigir(v !== null && v / 100 <= aval.nota_maxima, `Nota inválida para ${a.nome}.`);
      await q('insert into notas (avaliacao_id, aluno_id, nota) values ($1,$2,$3) on conflict (avaliacao_id, aluno_id) do update set nota = $3', [aval.id, a.id, v / 100]);
    }
    await auditar(q, c, 'notas.lancar', 'avaliacoes', aval.id);
  });
  return ok(`/diario/avaliacao/${c.params.id}`);
}

export const rotasAcademico: Rota[] = [
  rota('GET', '/matriculas', 'academico', listaMatriculas),
  rota('GET', '/matriculas/nova', 'academico', novaMatricula),
  rota('POST', '/matriculas', 'academico', matricular),
  rota('POST', '/matriculas/:id/situacao', 'academico', async (c) => {
    const s = umDe(campo(c, 'status'), ['ativa', 'trancada', 'concluida', 'cancelada']);
    await como(c, async (q) => {
      await q('update matriculas set status = $2 where id = $1', [c.params.id, s]);
      await auditar(q, c, 'matriculas.situacao', 'matriculas', c.params.id, { status: s });
    });
    return ok('/matriculas');
  }),
  rota('GET', '/diario', 'diario', listaDiario),
  rota('GET', '/diario/:id', 'diario', verDiario),
  rota('POST', '/diario/:id/aulas', 'diario', criarAula),
  rota('GET', '/diario/aula/:id', 'diario', verAula),
  rota('POST', '/diario/aula/:id', 'diario', salvarAula),
  rota('POST', '/diario/:id/avaliacoes', 'diario', async (c) => {
    const titulo = obrigatorio(campo(c, 'titulo'), 'Título', 100);
    const d = data(campo(c, 'data'));
    const max = Number(campo(c, 'maxima'));
    exigir(max > 0 && max <= 100, 'Nota máxima entre 1 e 100.');
    await como(c, async (q) => {
      const td = await obterTd(q, c, c.params.id!);
      const [a] = await q('insert into avaliacoes (turma_disciplina_id, titulo, data, nota_maxima) values ($1,$2,$3,$4) returning id', [td.id, titulo, d, max]);
      await auditar(q, c, 'avaliacoes.criar', 'avaliacoes', a!.id);
    });
    return ok(`/diario/${c.params.id}`, 'criado');
  }),
  rota('GET', '/diario/avaliacao/:id', 'diario', verAvaliacao),
  rota('POST', '/diario/avaliacao/:id', 'diario', salvarNotas),
];
