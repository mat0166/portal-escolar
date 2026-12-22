/** Funções de gestão, importação, automações e as novas proteções. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { rodarEscola } from '../src/core/automacoes.ts';
import { problemaSenha } from '../src/core/crypto.ts';
import { gerarFatura, recalcularBloqueio } from '../src/core/faturamento.ts';
import { lerArquivo } from '../src/core/files.ts';
import { ESCOLA, fazerBackup, PLATAFORMA, testarRestauracao } from '../src/core/manutencao.ts';
import { hoje, somarDias } from '../src/core/format.ts';
import { entregar } from '../src/core/mensagens.ts';
import { contextoOrg, buscarOrg } from '../src/core/orgs.ts';
import { trocarChaves } from '../src/core/rotacao.ts';
import { lerSegredo } from '../src/core/segredos.ts';
import { iconePng } from '../src/core/tema.ts';
import { gerarZip, lerZip } from '../src/core/zip.ts';
import { ipPublico } from '../src/integrations/email.ts';
import { casarNome } from '../src/modules/lote.ts';
import { pdfSimples } from '../scripts/demo-data.ts';
import { ambiente, Cliente, ORIGEM } from './util.ts';

type Env = Awaited<ReturnType<typeof ambiente>>;
let env: Env;
before(async () => {
  env = await ambiente();
});
after(() => env.fechar());

const sys = <T = any>(sql: string, p: unknown[] = []) => env.escola.db.run('system', (q) => q<T>(sql, p));
const plat = <T = any>(sql: string, p: unknown[] = []) => env.app.db.run('system', (q) => q<T>(sql, p));
const n = async (sql: string, p: unknown[] = []) => Number((await sys<{ n: number }>(sql, p))[0]!.n);
/** O contexto da escola como está agora (módulos, bloqueio...). */
const escolaAtual = async () => contextoOrg(env.app, (await buscarOrg(env.app, 'demo'))!);

async function como(papel: keyof Env['demo']['acessos']) {
  const c = env.cliente();
  await c.entrar(env.demo.acessos[papel]);
  return c;
}
async function gestor() {
  const c = env.cliente();
  await c.entrar(env.operador, null);
  return c;
}
const postPares = (c: Cliente, caminho: string, pares: [string, string][]) =>
  c.pedir(caminho, { method: 'POST', body: new URLSearchParams([['_csrf', c.csrf], ...pares]).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGEM } });
const juntar = async (g: AsyncGenerator<Buffer>) => {
  const partes: Buffer[] = [];
  for await (const p of g) partes.push(p);
  return Buffer.concat(partes);
};
const escola = () => `/plataforma/escolas/${env.org.id}`;

describe('escola sob medida', () => {
  const identidade = (g: Cliente, extra: Record<string, string>) =>
    g.enviar(`${escola()}/identidade`, { nome: 'Escola Demo', contato_email: 'admin@exemplo.test', cor1: '#aa0033', cor2: '#005577', ...extra }, { campo: 'logo', nome: 'l.png', dados: iconePng(64, '#aa0033') });

  it('nome, cores, logo e ícone próprios', async () => {
    const g = await gestor();
    await g.get(escola());
    assert.equal((await identidade(g, {})).status, 303);
    const anonimo = env.cliente();
    assert.match((await anonimo.get('/tema-escola.css?e=demo')).texto, /#aa0033/);
    assert.equal((await anonimo.get('/logo-escola?e=demo')).res.headers.get('content-type'), 'image/png');
    assert.equal((await anonimo.get('/icone-192.png?e=demo')).status, 200);
    assert.match((await anonimo.get('/manifest.webmanifest?e=demo')).texto, /Escola Demo/);
    const tela = (await anonimo.get('/entrar?e=demo')).texto;
    assert.match(tela, /tema-escola\.css/);
    assert.doesNotMatch(tela, /style="/);
  });

  it('endereço próprio abre só aquela escola e confere a origem', async () => {
    const g = await gestor();
    await g.get(escola());
    assert.equal((await identidade(g, { dominio: 'portal.escola.test' })).status, 303);
    const c = env.cliente();
    const aqui = { headers: { host: 'portal.escola.test' } };
    assert.match((await c.pedir('/entrar', aqui)).texto, /Escola Demo/);
    assert.equal((await c.pedir('/plataforma/entrar', aqui)).status, 404);
    assert.equal((await c.get('/interno/dominio?domain=portal.escola.test')).status, 200);
    assert.equal((await c.get('/interno/dominio?domain=outro.escola.test')).status, 404);
    const u = env.demo.acessos.admin;
    const entrar = (origin: string) => c.post('/entrar', { identificador: u.email, senha: u.senha }, { semCsrf: true, headers: { host: 'portal.escola.test', origin } });
    assert.equal((await entrar('http://malicioso.test')).status, 403);
    assert.equal((await entrar('http://portal.escola.test')).status, 303);
  });

  it('função desligada some do menu e é bloqueada no servidor', async () => {
    const g = await gestor();
    await g.get(escola());
    const antes = (await plat('select modulos from organizacoes where id = $1', [env.org.id]))[0]!.modulos as string[];
    await postPares(g, `${escola()}/modulos`, antes.filter((m) => m !== 'financeiro').map((m) => ['m', m]));
    const admin = await como('admin');
    assert.equal((await admin.get('/financeiro')).status, 404);
    assert.doesNotMatch((await admin.get('/')).texto, /href="\/financeiro/);
    const familia = await como('responsavel');
    assert.equal((await familia.get('/portal/pagamentos')).status, 404);
    assert.equal((await familia.get('/portal')).status, 200);
    await g.get(escola());
    await postPares(g, `${escola()}/modulos`, antes.map((m) => ['m', m]));
    assert.equal((await admin.get('/financeiro')).status, 200);
  });

  it('mensalidade em atraso: avisa, depois só consulta, depois suspende; pagando, volta', async () => {
    const g = await gestor();
    await g.get(escola());
    assert.equal((await g.post(`${escola()}/cobranca`, { mensalidade: '150,00', dia: '10', aviso: '5', consulta: '15', suspensao: '30', automatico: '1' })).status, 303);
    const [o] = await plat('select * from organizacoes where id = $1', [env.org.id]);
    assert.ok(await gerarFatura(env.app, o));
    assert.equal(await gerarFatura(env.app, o), null, 'uma fatura por mês');
    assert.equal(await gerarFatura(env.app, { ...o, teste_ate: somarDias(hoje(), 3) }), null, 'no teste grátis não cobra');
    const [f] = await plat('select id from faturas where organizacao_id = $1', [env.org.id]);
    const atrasar = async (dias: number) => {
      await plat('update faturas set vencimento = $2 where id = $1', [f!.id, somarDias(hoje(), -dias)]);
      return recalcularBloqueio(env.app, env.org.id);
    };
    const admin = await como('admin');
    const familia = await como('responsavel');
    assert.equal(await atrasar(6), 'aviso');
    assert.equal((await admin.get('/')).status, 200);
    assert.equal(await atrasar(20), 'consulta');
    await admin.get('/comunicados/novo');
    assert.equal((await admin.post('/comunicados', { titulo: 'x', corpo: 'y' })).status, 403);
    assert.equal((await familia.get('/portal')).status, 200);
    assert.equal(await atrasar(40), 'suspensa');
    assert.equal((await admin.get('/')).local, '/exportar');
    assert.equal((await admin.get('/exportar')).status, 200);
    assert.equal((await familia.get('/portal')).status, 403);
    await g.get(escola());
    assert.equal((await g.post(`${escola()}/faturas/${f!.id}`, { acao: 'paga' })).status, 303);
    assert.equal((await familia.get('/portal')).status, 200);
  });

  it('suporte só entra quando a escola autoriza, e não leva dados', async () => {
    const g = await gestor();
    await g.get(escola());
    assert.equal((await g.post(`${escola()}/suporte`)).status, 400);
    const admin = await como('admin');
    await admin.get('/configuracoes');
    assert.equal((await admin.post('/configuracoes/suporte', { autorizar: '1' })).status, 303);
    await g.get(escola());
    const r = await g.post(`${escola()}/suporte`);
    assert.equal(r.status, 303);
    assert.equal((await g.get('/alunos')).status, 200);
    assert.equal((await g.get('/exportar')).status, 403);
    assert.equal((await g.get('/configuracoes')).status, 403, 'entra como secretaria');
    await admin.get('/configuracoes');
    await admin.post('/configuracoes/suporte', { autorizar: '0' });
    assert.equal((await g.get('/alunos')).local, '/entrar', 'acesso cortado na hora');
    assert.ok(await n("select count(*) as n from alertas where tipo = 'suporte'"));
  });
});

describe('trazer os dados que a escola já tem', () => {
  const enviar = async (c: Cliente, tipo: string, nome: string, dados: Buffer) => {
    await c.get('/importar');
    const r = await c.enviar('/importar', { tipo, autorizo: '1' }, { campo: 'arquivo', nome, dados });
    assert.equal(r.status, 303, r.texto.match(/role="alert">[^<]*/)?.[0]);
    return r.local!;
  };
  const alunos = () => n('select count(*) as n from alunos where excluido_em is null');

  it('CSV: mostra os erros antes, grava o que está certo, não duplica e desfaz', async () => {
    const c = await como('secretaria');
    const csv = Buffer.from('Nome completo;CPF;Nascimento;Telefone\nImportada Um;529.982.247-25;15/03/2008;34 90000-1111\nImportado Ruim;111.111.111-11;01/01/2008;\nImportado Dois;;39522;');
    const antes = await alunos();
    const caminho = await enviar(c, 'alunos', 'alunos.csv', csv);
    const previa = await c.get(caminho);
    assert.match(previa.texto, /CPF inválido/);
    assert.equal(await alunos(), antes, 'nada é gravado antes da confirmação');
    assert.equal((await c.post(`${caminho}/executar`)).status, 303);
    assert.equal(await alunos(), antes + 2);
    assert.equal((await sys("select data_nascimento as d from alunos where nome = 'Importado Dois'"))[0]!.d, '2008-03-15', 'data do Excel');

    const outra = await enviar(c, 'alunos', 'de-novo.csv', Buffer.from('Nome;CPF;Telefone\nImportada Um;52998224725;34 90000-2222'));
    await c.get(outra);
    await c.post(`${outra}/executar`);
    assert.equal(await alunos(), antes + 2, 'mesmo CPF atualiza');
    assert.equal((await sys("select telefone from alunos where cpf = '52998224725'"))[0]!.telefone, '34 90000-2222');
    await c.get(outra);
    await c.post(`${outra}/desfazer`);
    assert.equal((await sys("select telefone from alunos where cpf = '52998224725'"))[0]!.telefone, '34 90000-1111', 'volta o valor anterior');
    await c.get(caminho);
    await c.post(`${caminho}/desfazer`);
    assert.equal(await alunos(), antes);
  });

  it('Excel (.xlsx): responsáveis ligados ao aluno pela matrícula', async () => {
    const [a] = await sys('select matricula from alunos where excluido_em is null order by matricula limit 1');
    const linhas = [['Nome do responsável', 'Matrícula do aluno', 'Parentesco', 'Financeiro'], ['Responsável Planilha', String(a!.matricula), 'Tia', 'sim']];
    const aba = `<worksheet><sheetData>${linhas.map((l, r) => `<row r="${r + 1}">${l.map((v, i) => `<c r="${String.fromCharCode(65 + i)}${r + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
    const xlsx = await juntar(gerarZip([['xl/worksheets/sheet1.xml', Buffer.from(aba)]]));
    const c = await como('secretaria');
    const caminho = await enviar(c, 'responsaveis', 'resp.xlsx', xlsx);
    await c.get(caminho);
    await c.post(`${caminho}/executar`);
    assert.equal(await n("select count(*) as n from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id where r.nome = 'Responsável Planilha' and ar.financeiro"), 1);
  });

  it('documentos em lote: o nome do arquivo escolhe a ficha; o resto vai para a fila', async () => {
    const tipos = await sys('select id, nome from tipos_documento');
    const alunosBase = await sys('select id, matricula, cpf, nome from alunos where excluido_em is null');
    const a = alunosBase[0]!;
    assert.equal(casarNome(`${a.matricula}_rg.pdf`, alunosBase as any, tipos as any).tipo?.nome, 'Documento de identidade');
    assert.equal(casarNome(`${a.cpf} comprovante.jpg`, alunosBase as any, tipos as any).aluno?.id, a.id);
    const c = await como('secretaria');
    await c.get('/documentos/lote');
    const docs = () => n('select count(*) as n from documentos where aluno_id = $1', [a.id]);
    const antes = await docs();
    const mandar = (nome: string) => c.enviar('/documentos/lote/arquivo', {}, { campo: 'arquivo', nome, dados: pdfSimples(nome) });
    await mandar(`${a.matricula}_rg.pdf`);
    assert.equal(await docs(), antes + 1);
    await mandar('digitalizado.pdf');
    const [f] = await sys('select id from fila_documentos');
    await c.get('/documentos/fila');
    assert.equal((await c.get(`/documentos/fila/${f!.id}/ver`)).status, 200);
    assert.equal((await c.post(`/documentos/fila/${f!.id}`, { aluno: a.id, tipo: tipos[0]!.id })).status, 303);
    assert.equal(await docs(), antes + 2);
    assert.equal(await n('select count(*) as n from fila_documentos'), 0);

    // duas fotos do celular viram um PDF
    const jpg = Buffer.from('ffd8ffc0001108000100010301220002110103110100ffda000c03010002110311003f00ffd9', 'hex');
    await c.get('/documentos/lote');
    const corpo = new FormData();
    for (const [k, v] of Object.entries({ _csrf: c.csrf, aluno: a.id, tipo: tipos[0]!.id, titulo: 'Fotos' })) corpo.set(k, String(v));
    corpo.append('foto', new Blob([new Uint8Array(jpg)]), '1.jpg');
    corpo.append('foto', new Blob([new Uint8Array(jpg)]), '2.jpg');
    assert.equal((await c.pedir('/documentos/fotos', { method: 'POST', body: corpo, headers: { origin: ORIGEM } })).status, 303);
    const [doc] = await sys("select f.* from documentos d join arquivos f on f.id = d.arquivo_id where d.titulo = 'Fotos'");
    const pdf = await lerArquivo(env.escola, doc);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.match(pdf.toString('latin1'), /\/Count 2/);
  });
});

describe('financeiro', () => {
  it('acordo, desconto, recibo e rascunhos invisíveis para a família', async () => {
    const s = await como('secretaria');
    const [aluno] = await sys("select aluno_id as id from cobrancas where status = 'aberta' and vencimento < $1 and aluno_id is not null limit 1", [hoje()]);
    const abertas = await sys("select id from cobrancas where aluno_id = $1 and status = 'aberta' and vencimento < $2", [aluno!.id, hoje()]);
    await s.get(`/financeiro/acordo?aluno=${aluno!.id}`);
    const r = await postPares(s, '/financeiro/acordo', [['aluno', aluno!.id], ...abertas.map((k) => ['c', k.id] as [string, string]), ['total', '500,00'], ['parcelas', '3'], ['primeiro', somarDias(hoje(), 10)]]);
    assert.equal(r.status, 303, r.texto.match(/role="alert">[^<]*/)?.[0]);
    assert.equal(await n("select count(*) as n from cobrancas where id = any($1::uuid[]) and status = 'renegociada'", [abertas.map((k) => k.id)]), abertas.length);
    assert.equal(await n('select sum(valor_centavos) as n from cobrancas where acordo_id is not null and aluno_id = $1', [aluno!.id]), 50_000);

    const [parcela] = await sys('select id, valor_centavos as v from cobrancas where acordo_id is not null and aluno_id = $1 limit 1', [aluno!.id]);
    await s.get(`/financeiro/${parcela!.id}`);
    assert.equal((await s.post(`/financeiro/${parcela!.id}/desconto`, { desconto: '10,00', motivo: 'bolsa' })).status, 303);
    assert.equal(await n('select valor_centavos as n from cobrancas where id = $1', [parcela!.id]), parcela!.v - 1000);

    await s.get(`/financeiro/${parcela!.id}`);
    await s.post(`/financeiro/${parcela!.id}/pagar`, { data: hoje(), valor: '100,00', forma: 'PIX' });
    const recibo = await s.get(`/financeiro/${parcela!.id}/recibo`);
    assert.equal(recibo.res.headers.get('content-type'), 'application/pdf');

    await sys("update cobrancas set status = 'rascunho' where id in (select id from cobrancas where status = 'aberta' limit 100)");
    const familia = await env.escola.db.run({ id: env.demo.acessos.responsavel.id, papel: 'responsavel' }, (q) => q("select count(*) as n from cobrancas where status = 'rascunho'"));
    assert.equal(Number(familia[0]!.n), 0);
    await s.get('/financeiro');
    await s.post('/financeiro/confirmar-rascunhos');
    assert.equal(await n("select count(*) as n from cobrancas where status = 'rascunho'"), 0);
  });

  it('contrato nasce junto com a matrícula quando a escola escolhe um modelo', async () => {
    await sys('update configuracoes set modelo_matricula_id = (select id from modelos_contrato limit 1)');
    const [a] = await sys("insert into alunos (nome, data_nascimento) values ('Nova Matriculada', '2008-05-05') returning id");
    const [t] = await sys('select id from turmas limit 1');
    const s = await como('secretaria');
    await s.get('/matriculas/nova');
    assert.equal((await s.post('/matriculas', { aluno: a!.id, turma: t!.id, parcelas: '2', inicio: hoje().slice(0, 7), dia: '10' })).status, 303);
    assert.equal(await n('select count(*) as n from contratos where aluno_id = $1', [a!.id]), 1);
    await sys('update configuracoes set modelo_matricula_id = null');
  });
});

describe('automações', () => {
  const enviados: string[] = [];
  const envio = { email: async (_c: unknown, para: string) => void enviados.push(para), whatsapp: async (_c: unknown, para: string) => void enviados.push(para) };

  it('lembretes e mensalidades rodam uma vez só, respeitando o teto do dia', async () => {
    const app = await escolaAtual();
    await sys("update configuracoes set canal_email = true, lembretes = true, dias_depois = 1, geracao_mensalidades = 'conferir', dia_geracao = 1, limite_mensagens_dia = 2");
    const admin = await como('admin');
    await admin.get('/automacoes');
    assert.equal((await admin.post('/automacoes/email', { host: 'localhost.localdomain', porta: '587', usuario: 'u', senha_canal: 'segredo-do-email', remetente: 'escola@exemplo.test', senha: env.demo.acessos.admin.senha })).status, 400);
    const { gravarSegredo } = await import('../src/core/segredos.ts');
    await sys('delete from mensagens');
    await env.escola.db.run('system', (q) => gravarSegredo(q, 'smtp', { host: 'smtp.exemplo.test', porta: 587, usuario: 'u', senha: 'segredo-do-email', remetente: 'escola@exemplo.test' }, app.config.appKey, env.org.id));
    await rodarEscola(app, envio);
    const fila = await n("select count(*) as n from mensagens where referencia like 'antes:%' or referencia like 'depois:%'");
    assert.ok(fila > 0);
    assert.ok(enviados.length <= 2, 'teto diário');
    const total = await n('select count(*) as n from mensagens');
    const cobrancas = await n('select count(*) as n from cobrancas');
    await rodarEscola(app, envio);
    assert.equal(await n('select count(*) as n from mensagens'), total, 'sem repetir');
    assert.equal(await n('select count(*) as n from cobrancas'), cobrancas);
    await sys("update configuracoes set limite_mensagens_dia = 200");
    await entregar(app, envio);
    assert.ok(enviados.length > 2);
    const tela = (await admin.get('/automacoes')).texto;
    assert.doesNotMatch(tela, /segredo-do-email/, 'a senha nunca volta para a tela');
    assert.doesNotMatch(JSON.stringify(await sys('select valor from segredos')), /segredo-do-email/);
  });

  it('o servidor de e-mail não pode apontar para a rede interna', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(ipPublico(ip), false, ip);
    assert.ok(ipPublico('8.8.8.8'));
  });
});

describe('cópia de segurança completa', () => {
  it('toda tabela entra no backup, e ele volta inteiro', async () => {
    const fora = new Set(['_migracoes', 'sessoes', 'convites', 'dispositivos']); // temporários: não se restauram
    const tabelas = async (esquema: string) =>
      (await sys<{ t: string }>("select table_name as t from information_schema.tables where table_schema = $1 and table_type = 'BASE TABLE'", [esquema])).map((r) => r.t).filter((t) => !fora.has(t));
    for (const [esquema, lista] of [['org_demo', ESCOLA], ['plataforma', PLATAFORMA]] as const) {
      const faltando = (await tabelas(esquema)).filter((t) => !lista.includes(t));
      assert.deepEqual(faltando, [], `tabela fora do backup em ${esquema}`);
    }
    const chave = env.app.config.backupKey ?? Buffer.alloc(32, 3);
    const arquivo = await fazerBackup(env.app.raiz, env.app.config.dataDir, chave, join(env.dir, 'copia'));
    const r = await testarRestauracao(chave, arquivo);
    assert.ok(r.escolas >= 1 && r.documentos > 0, JSON.stringify(r));
  });
});

describe('proteções novas', () => {
  it('senhas muito comuns são recusadas', () => {
    for (const s of ['Flamengo@2026', 'S3nh@123456', 'mudar@123456', 'Escola2026!!', 'abcdefgh123']) assert.ok(problemaSenha(s), s);
    assert.equal(problemaSenha('Girafa-Lenta-Azul-72'), null);
  });

  it('avisa acesso de aparelho novo e conta bloqueada', async () => {
    await como('secretaria');
    const antes = await n("select count(*) as n from alertas where tipo = 'novo_aparelho'");
    await como('secretaria'); // outro navegador, sem o cookie do aparelho
    assert.ok((await n("select count(*) as n from alertas where tipo = 'novo_aparelho'")) > antes);
    const c = env.cliente();
    for (let i = 0; i < 5; i++) await c.post('/entrar?e=demo', { identificador: env.demo.acessos.financeiro.email, senha: 'errada' }, { semCsrf: true });
    assert.equal(await n("select count(*) as n from alertas where tipo = 'conta_bloqueada'"), 1);
  });

  it('a escola leva os próprios dados, sem senhas', async () => {
    const admin = await como('admin');
    await admin.get('/exportar');
    assert.equal((await admin.post('/exportar/dados', { senha: 'errada' })).status, 400);
    const baixar = async (caminho: string, campos: Record<string, string>) => {
      await admin.get('/exportar');
      const r = await admin.post(caminho, { ...campos, senha: env.demo.acessos.admin.senha });
      assert.equal(r.res.headers.get('content-type'), 'application/zip');
      return lerZip(Buffer.from(await r.res.arrayBuffer()), () => true);
    };
    const dados = await baixar('/exportar/dados', {});
    assert.ok(dados.has('alunos.csv') && dados.has('cobrancas.csv'));
    assert.doesNotMatch(dados.get('usuarios.csv')!.toString(), /senha_hash|argon2/);
    assert.ok((await baixar('/exportar/documentos', { parte: '1' })).size > 0);
  });

  it('troca de chaves: documentos e senhas continuam abrindo', async () => {
    const c = env.app.config;
    const novas = { appKey: Buffer.alloc(32, 9), fileKey: Buffer.alloc(32, 8), backupKey: null };
    const r = await trocarChaves(env.app.raiz, c.dataDir, c, novas);
    assert.ok(r.documentos > 0 && r.segredos > 0);
    const app = contextoOrg({ ...env.app, config: { ...c, ...novas, backupKey: c.backupKey } }, (await buscarOrg(env.app, 'demo'))!);
    for (const a of await sys('select * from arquivos')) await lerArquivo(app, a);
    assert.ok(await env.escola.db.run('system', (q) => lerSegredo(q, 'smtp', app.config.appKey, env.org.id)));
    const denovo = await trocarChaves(env.app.raiz, c.dataDir, c, novas);
    assert.deepEqual([denovo.documentos, denovo.segredos], [0, 0], 'rodar de novo não estraga nada');
    await trocarChaves(env.app.raiz, c.dataDir, { ...c, ...novas, backupKey: c.backupKey }, { appKey: c.appKey, fileKey: c.fileKey });
  });

  it('excluir uma escola exige encerrar antes, o código e a senha', async () => {
    const g = await gestor();
    const [plano] = await plat("select id from planos where nome = 'Básico'");
    await g.get('/plataforma/escolas/nova');
    await g.post('/plataforma/escolas', { nome: 'Temporária', slug: 'temporaria', admin_nome: 'T', admin_email: 't@exemplo.test', plano: plano!.id });
    const [o] = await plat("select id from organizacoes where slug = 'temporaria'");
    const base = `/plataforma/escolas/${o!.id}`;
    const excluir = async (codigo: string, senha: string) => {
      await g.get(base);
      return g.post(`${base}/excluir`, { codigo, senha });
    };
    assert.equal((await excluir('temporaria', env.operador.senha)).status, 400);
    await g.get(base);
    await g.post(`${base}/encerrar`);
    assert.equal((await excluir('outra', env.operador.senha)).status, 400);
    assert.equal((await excluir('temporaria', 'senha-errada')).status, 400);
    assert.equal((await excluir('temporaria', env.operador.senha)).status, 303);
    assert.equal(await buscarOrg(env.app, 'temporaria'), null);
  });
});
