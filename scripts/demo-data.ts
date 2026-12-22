/** Dados 100% fictícios para experimentar o portal e para os testes. `app` é o contexto de UMA escola. */
import { hashSenha, sha256, token } from '../src/core/crypto.ts';
import { gravarArquivo } from '../src/core/files.ts';
import { competenciaBR, hoje, somarDias, somarMeses } from '../src/core/format.ts';
import type { App, Ctx } from '../src/core/http.ts';

function digitos(base: number[], pesos: number[]) {
  const r = pesos.reduce((s, p, i) => s + p * base[i]!, 0) % 11;
  return r < 2 ? 0 : 11 - r;
}
export function cpfFicticio(n: number) {
  const b = String(100_200_300 + n * 7919).padStart(9, '0').split('').map(Number);
  b.push(digitos(b, [10, 9, 8, 7, 6, 5, 4, 3, 2]));
  b.push(digitos(b, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]));
  return b.join('');
}
export function cnpjFicticio(n: number) {
  const b = `${String(10_000_000 + n * 1234567).slice(0, 8)}0001`.split('').map(Number);
  const p = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  b.push(digitos(b, p));
  b.push(digitos(b, [6, ...p]));
  return b.join('');
}

export function pdfSimples(texto: string) {
  const limpo = texto.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '');
  const stream = `BT /F1 16 Tf 60 760 Td (${limpo}) Tj ET`;
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const pos = objs.map((o, i) => {
    const p = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return p;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${pos.map((p) => `${String(p).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

export type Acessos = Record<'admin' | 'secretaria' | 'financeiro' | 'professor' | 'responsavel' | 'aluno' | 'empresa' | 'outroResponsavel', { email: string; senha: string; id: string }>;

export async function popular(app: App, opcoes: { alunosExtras?: number } = {}) {
  const h = hoje();
  const acessos = {} as Acessos;
  const hashes: Record<string, { senha: string; hash: string }> = {};
  const papeis = ['admin', 'secretaria', 'financeiro', 'professor', 'responsavel', 'aluno', 'empresa', 'outroResponsavel'] as const;
  for (const p of papeis) {
    const senha = `Demo-${token(9)}-7a`;
    hashes[p] = { senha, hash: await hashSenha(senha) };
  }

  const ids = await app.db.run('system', async (q) => {
    if ((await q('select 1 from alunos limit 1')).length) throw new Error('A escola já tem alunos. Os dados de demonstração só entram em escola vazia.');
    const um = async (sql: string, p: unknown[]) => (await q(sql, p))[0]!.id as string;
    await q("update configuracoes set nome_instituicao='Escola Exemplo (demonstração)', cnpj='00.000.000/0001-91', endereco='Rua Exemplo, 100 — Cidade Exemplo/MG', encarregado='Pessoa Encarregada (exemplo)', email_privacidade='privacidade@exemplo.test'");

    const empresas = [];
    for (const [i, nome] of ['Mercado Exemplo Ltda', 'Indústria Modelo S.A.'].entries())
      empresas.push(await um('insert into empresas (razao_social, cnpj, email, contato_nome, valor_aprendiz_centavos) values ($1,$2,$3,$4,$5) returning id', [nome, cnpjFicticio(i + 1), `rh${i}@exemplo.test`, 'Contato RH', 45000]));

    const usuario = async (p: (typeof papeis)[number], nome: string, papel: string, empresa: string | null = null) => {
      const email = `${p.toLowerCase()}@exemplo.test`;
      // o administrador já existe (criado junto com a escola): só recebe a senha de demonstração
      const id = await um(`insert into usuarios (nome, email, papel, senha_hash, empresa_id) values ($1,$2,$3,$4,$5)
        on conflict (lower(email)) do update set senha_hash = excluded.senha_hash, nome = excluded.nome returning id`, [nome, email, papel, hashes[p]!.hash, empresa]);
      await q('delete from convites where usuario_id = $1', [id]);
      acessos[p] = { email, senha: hashes[p]!.senha, id };
      return id;
    };
    await usuario('admin', 'Ana Administradora', 'admin');
    await usuario('secretaria', 'Sérgio Secretaria', 'secretaria');
    await usuario('financeiro', 'Fábia Financeiro', 'financeiro');
    const uProf = await usuario('professor', 'Paulo Professor', 'professor');
    const uResp = await usuario('responsavel', 'Regina Responsável', 'responsavel');
    const uOutro = await usuario('outroResponsavel', 'Otávio Outro', 'responsavel');
    const uAluno = await usuario('aluno', 'Alice Aprendiz', 'aluno');
    await usuario('empresa', 'RH Mercado Exemplo', 'empresa', empresas[0]!);

    const cursoAdm = await um("insert into cursos (nome, carga_horaria, mensalidade_centavos) values ('Aprendizagem em Administração', 800, 28000) returning id", []);
    const cursoLog = await um("insert into cursos (nome, carga_horaria, mensalidade_centavos) values ('Aprendizagem em Logística', 720, 26000) returning id", []);
    const prof = await um("insert into professores (usuario_id, nome, email, especialidade) values ($1,'Paulo Professor','professor@exemplo.test','Gestão') returning id", [uProf]);
    const turmaA = await um("insert into turmas (curso_id, nome, turno, vagas, inicio, fim, status) values ($1,'ADM Manhã','Manhã',30,$2,$3,'em_andamento') returning id", [cursoAdm, somarDias(h, -150), somarDias(h, 200)]);
    const turmaB = await um("insert into turmas (curso_id, nome, turno, vagas, inicio, fim, status) values ($1,'LOG Tarde','Tarde',30,$2,$3,'em_andamento') returning id", [cursoLog, somarDias(h, -150), somarDias(h, 200)]);
    const discA = await um("insert into disciplinas (curso_id, nome) values ($1,'Rotinas administrativas') returning id", [cursoAdm]);
    const discB = await um("insert into disciplinas (curso_id, nome) values ($1,'Gestão de estoques') returning id", [cursoLog]);
    const tdA = await um('insert into turma_disciplinas (turma_id, disciplina_id, professor_id) values ($1,$2,$3) returning id', [turmaA, discA, prof]);
    await um('insert into turma_disciplinas (turma_id, disciplina_id) values ($1,$2) returning id', [turmaB, discB]);

    const nomes = ['Alice Aprendiz', 'Bruno Exemplo', 'Carla Fictícia', 'Diego Modelo', 'Elaine Teste', 'Fábio Amostra', 'Gabriela Demo', 'Heitor Exemplo', 'Isabela Fictícia', 'João Modelo', 'Karina Teste', 'Lucas Amostra', 'Marina Demo', 'Nicolas Exemplo', 'Olívia Fictícia', 'Pedro Modelo'];
    const alunos: string[] = [];
    for (const [i, nome] of nomes.entries()) {
      const emA = i % 3 !== 2;
      const nascimento = i === 0 ? '2004-03-10' : `${Number(h.slice(0, 4)) - 16}-0${(i % 9) + 1}-15`;
      const id = await um("insert into alunos (usuario_id, empresa_id, nome, cpf, data_nascimento, email, telefone, status) values ($1,$2,$3,$4,$5,$6,$7,'ativo') returning id",
        [i === 0 ? uAluno : null, empresas[i % 2]!, nome, cpfFicticio(i + 1), nascimento, `aluno${i}@exemplo.test`, `(34) 90000-00${String(i).padStart(2, '0')}`]);
      alunos.push(id);
      await q('insert into matriculas (aluno_id, turma_id, desconto_bp) values ($1,$2,$3)', [id, emA ? turmaA : turmaB, i % 5 === 0 ? 2000 : 0]);
      await q('insert into contratos_aprendizagem (aluno_id, empresa_id, inicio, fim, jornada) values ($1,$2,$3,$4,$5)', [id, empresas[i % 2], somarDias(h, -200), somarDias(h, i === 3 ? 20 : 300), '4h/dia']);
      // seis meses de mensalidades: a maioria paga, algumas atrasadas
      const valor = Math.round((emA ? 28000 : 26000) * (i % 5 === 0 ? 0.8 : 1));
      for (let m = -4; m <= 1; m++) {
        const comp = somarMeses(h.slice(0, 7), m);
        const venc = `${comp}-10`;
        const atrasa = (i % 4 === 1 && m >= -2) || (i === 7 && m >= -3);
        const paga = venc < h && !atrasa;
        await q('insert into cobrancas (aluno_id, competencia, descricao, valor_centavos, vencimento, status, pago_em, valor_pago_centavos, forma) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [id, comp, `Mensalidade ${competenciaBR(comp)}`, valor, venc, paga ? 'paga' : 'aberta', paga ? venc : null, paga ? valor : null, paga ? ['PIX', 'Boleto', 'Dinheiro'][i % 3] : null]);
      }
    }
    const resp = await um("insert into responsaveis (usuario_id, nome, cpf, email, telefone) values ($1,'Regina Responsável',$2,'responsavel@exemplo.test','(34) 98888-0000') returning id", [uResp, cpfFicticio(101)]);
    for (const a of [alunos[0]!, alunos[1]!]) await q("insert into aluno_responsaveis (aluno_id, responsavel_id, parentesco, financeiro) values ($1,$2,'Mãe',true)", [a, resp]);
    const outro = await um("insert into responsaveis (usuario_id, nome, cpf, email) values ($1,'Otávio Outro',$2,'outroresponsavel@exemplo.test') returning id", [uOutro, cpfFicticio(102)]);
    await q("insert into aluno_responsaveis (aluno_id, responsavel_id, parentesco, financeiro) values ($1,$2,'Pai',true)", [alunos[2]!, outro]);

    for (let s = 1; s <= 5; s++) {
      const aula = await um("insert into aulas (turma_disciplina_id, data, conteudo) values ($1,$2,$3) returning id", [tdA, somarDias(h, -7 * s), `Aula ${6 - s}: atendimento e arquivo`]);
      for (const [i, a] of alunos.entries()) if (i % 3 !== 2) await q('insert into presencas (aula_id, aluno_id, situacao) values ($1,$2,$3)', [aula, a, i === 4 && s < 4 ? 'falta' : 'presente']);
    }
    const prova = await um("insert into avaliacoes (turma_disciplina_id, titulo, data) values ($1,'Prova 1',$2) returning id", [tdA, somarDias(h, -14)]);
    for (const [i, a] of alunos.entries()) if (i % 3 !== 2) await q('insert into notas (avaliacao_id, aluno_id, nota) values ($1,$2,$3)', [prova, a, 6 + (i % 5)]);

    await q("insert into comunicados (titulo, corpo) values ('Bem-vindos ao novo portal', 'Aqui vocês acompanham pagamentos, documentos e contratos.')", []);
    const modelo = 'CONTRATO DE PRESTAÇÃO DE SERVIÇOS EDUCACIONAIS\n\n{{instituicao}}, CNPJ {{cnpj}}, e {{responsavel.nome}} (CPF {{responsavel.cpf}}), responsável por {{aluno.nome}} (CPF {{aluno.cpf}}), matrícula {{aluno.matricula}}, acordam a participação no curso {{curso}}, turma {{turma}}.\n\n(Texto de demonstração: substitua pelo contrato revisado pelo jurídico.)\n\nCidade Exemplo, {{data}}.';
    await q("insert into modelos_contrato (nome, corpo) values ('Contrato de prestação de serviços', $1)", [modelo]);
    const corpo = modelo.replace('{{instituicao}}', 'Escola Exemplo (demonstração)').replace(/\{\{[a-z.]+\}\}/g, '(preenchido)');
    for (const a of [alunos[1]!, alunos[2]!])
      await q("insert into contratos (aluno_id, titulo, corpo, sha256) values ($1,'Contrato de prestação de serviços',$2,$3)", [a, corpo, sha256(corpo)]);
    await q("insert into solicitacoes (aluno_id, solicitante_id, tipo, mensagem) values ($1,$2,'Declaração de matrícula','Preciso para a empresa.')", [alunos[1], uResp]);
    // volume grande, para sentir o portal com muitos alunos
    if (opcoes.alunosExtras) {
      await q('update configuracoes set limite_alunos = $1', [opcoes.alunosExtras + 1000]);
      await q(`insert into alunos (nome, data_nascimento, status, empresa_id)
        select (array['Ana','Beto','Caio','Duda','Enzo','Flora','Gael','Helena','Igor','Júlia','Kauã','Lara','Miguel','Nina','Otto','Pietra'])[1 + n % 16] || ' ' ||
               (array['Silva','Souza','Oliveira','Santos','Lima','Pereira','Costa','Almeida','Rocha','Dias','Moura','Nunes','Prado'])[1 + n % 13] || ' ' || n,
               date '2009-01-01' + (n % 700), 'ativo', case when n % 2 = 0 then $2::uuid else $3::uuid end
          from generate_series(1, $1) n`, [opcoes.alunosExtras, empresas[0], empresas[1]]);
      await q(`insert into matriculas (aluno_id, turma_id) select id, case when matricula % 2 = 0 then $1::uuid else $2::uuid end
        from alunos a where not exists (select 1 from matriculas m where m.aluno_id = a.id)`, [turmaA, turmaB]);
      // a escola de demonstração grande não pode nascer com turma estourada
      await q(`update turmas set vagas = (select count(*) from matriculas m where m.turma_id = turmas.id and m.status = 'ativa') + 40 where id in ($1,$2)`, [turmaA, turmaB]);
      await q(`insert into cobrancas (aluno_id, competencia, descricao, valor_centavos, vencimento, status, pago_em, valor_pago_centavos, forma)
        select a.id, to_char(m, 'YYYY-MM'), 'Mensalidade ' || to_char(m, 'MM/YYYY'), 28000, (m + interval '9 days')::date,
               case when pago then 'paga' else 'aberta' end, case when pago then (m + interval '9 days')::date end, case when pago then 28000 end, case when pago then 'PIX' end
          from alunos a
          cross join generate_series(date_trunc('month', current_date) - interval '4 months', date_trunc('month', current_date), interval '1 month') m
          cross join lateral (select (m + interval '9 days') < current_date and a.matricula % 7 <> 0 as pago) x
         where a.matricula > 16`);
    }
    return { alunos, secretaria: acessos.secretaria.id, tipos: await q('select id, nome from tipos_documento order by obrigatorio desc, nome'), cobranca: (await q('select id from cobrancas where aluno_id = $1 and status = \'aberta\' order by vencimento limit 1', [alunos[1]]))[0]!.id as string };
  });

  // documentos (arquivos cifrados em disco)
  const documentos: Record<string, string> = {};
  const c = { app, user: { id: ids.secretaria } } as unknown as Ctx;
  await app.db.run('system', async (q) => {
    for (const [chave, aluno, tipo] of [['meu', ids.alunos[0]!, 0], ['irmao', ids.alunos[1]!, 1], ['alheio', ids.alunos[2]!, 0]] as const) {
      const arq = await gravarArquivo(q, c, { nome: 'documento.pdf', mime: 'application/pdf', dados: pdfSimples(`Documento ficticio de demonstracao - ${chave}`) });
      documentos[chave] = (await q('insert into documentos (aluno_id, tipo_id, arquivo_id, titulo, enviado_por) values ($1,$2,$3,$4,$5) returning id', [aluno, ids.tipos[tipo]!.id, arq, ids.tipos[tipo]!.nome, ids.secretaria]))[0]!.id;
    }
    const boleto = await gravarArquivo(q, c, { nome: 'boleto.pdf', mime: 'application/pdf', dados: pdfSimples('Boleto ficticio de demonstracao') });
    await q('update cobrancas set boleto_arquivo_id = $2 where id = $1', [ids.cobranca, boleto]);
  });

  return { acessos, alunos: ids.alunos, documentos, cobranca: ids.cobranca, tipos: ids.tipos };
}
