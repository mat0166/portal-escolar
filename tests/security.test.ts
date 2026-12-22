import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { carregarConfig } from '../src/config.ts';
import { abrirDb } from '../src/core/db.ts';
import { limparJpeg } from '../src/core/files.ts';
import { fazerBackup, restaurar } from '../src/core/manutencao.ts';
import { contextoOrg, criarOrganizacao } from '../src/core/orgs.ts';
import { Limitador } from '../src/core/ratelimit.ts';
import { examinar } from '../scripts/checar-segredos.ts';
import { asaas } from '../src/integrations/asaas.ts';
import { celulaCsv } from '../src/modules/painel.ts';
import { pdfSimples } from '../scripts/demo-data.ts';
import { ambiente, chaves } from './util.ts';

let env: Awaited<ReturnType<typeof ambiente>>;
before(async () => {
  env = await ambiente();
});
after(() => env.fechar());

const como = (papel: keyof typeof env.demo.acessos, sql: string, p: unknown[] = []) =>
  env.escola.db.run({ id: env.demo.acessos[papel].id, papel: papel === 'outroResponsavel' ? 'responsavel' : papel }, (q) => q(sql, p));
const sys = (sql: string, p: unknown[] = []) => env.escola.db.run('system', (q) => q(sql, p));
const logado = async (papel: keyof typeof env.demo.acessos) => {
  const c = env.cliente();
  await c.entrar(env.demo.acessos[papel]);
  return c;
};

describe('acesso anônimo e cabeçalhos', () => {
  it('área restrita manda para o login', async () => {
    for (const p of ['/', '/alunos', '/portal', '/financeiro', `/arquivos/documento/${env.demo.documentos.meu}`]) {
      const r = await env.cliente().get(p);
      assert.equal(r.local, '/entrar', p);
    }
  });
  it('envia cabeçalhos de segurança', async () => {
    const h = (await env.cliente().get('/entrar')).res.headers;
    assert.match(h.get('content-security-policy')!, /default-src 'self'/);
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.equal(h.get('cache-control'), 'no-store');
  });
  it('não existe auto-cadastro', async () => {
    assert.equal((await env.cliente().get('/cadastrar')).status, 404);
  });
  it('produção recusa http', () => {
    assert.throws(() => carregarConfig({ ...chaves(), NODE_ENV: 'production', APP_URL: 'http://escola.test' }), /https/);
  });
});

describe('login', () => {
  it('bloqueia a conta depois de 5 erros, mesmo com a senha certa', async () => {
    const c = env.cliente();
    const u = env.demo.acessos.empresa;
    for (let i = 0; i < 5; i++) assert.equal((await c.post('/entrar?e=demo', { identificador: u.email, senha: 'errada-123456' }, { semCsrf: true })).status, 401);
    assert.equal((await c.post('/entrar?e=demo', { identificador: u.email, senha: u.senha }, { semCsrf: true })).status, 401);
    await sys('update usuarios set bloqueado_ate = null, falhas = 0 where id = $1', [u.id]);
    assert.equal((await c.post('/entrar?e=demo', { identificador: u.email, senha: u.senha }, { semCsrf: true })).status, 303);
  });
  it('conta inexistente e senha errada dão a mesma resposta', async () => {
    const a = await env.cliente().post('/entrar?e=demo', { identificador: 'ninguem@exemplo.test', senha: 'x1234567890' }, { semCsrf: true });
    const b = await env.cliente().post('/entrar?e=demo', { identificador: env.demo.acessos.aluno.email, senha: 'x1234567890' }, { semCsrf: true });
    assert.equal(a.status, b.status);
    assert.equal(a.texto, b.texto);
  });
  it('equipe entra só com a senha, sem código, e sai quando fica parada', async () => {
    const c = env.cliente();
    const u = env.demo.acessos.financeiro;
    const r = await c.post('/entrar?e=demo', { identificador: u.email, senha: u.senha }, { semCsrf: true });
    assert.equal(r.local, '/');
    assert.equal((await c.get('/financeiro')).status, 200);
    assert.equal((await c.get('/conta/mfa')).status, 404);
    await sys("update sessoes set usada_em = now() - interval '31 minutes' where usuario_id = $1", [u.id]);
    assert.equal((await c.get('/financeiro')).local, '/entrar');
  });
  it('link de ativação exige senha forte e só funciona uma vez', async () => {
    const admin = await logado('admin');
    await admin.get('/usuarios');
    const r = await admin.post('/usuarios', { nome: 'Nova Pessoa', email: 'nova@exemplo.test', papel: 'secretaria' });
    const link = new URL(/<code>(http[^<]+\/ativar\/[^<]+)<\/code>/.exec(r.texto)![1]!);
    const caminho = link.pathname + link.search;
    const c = env.cliente();
    const enviar = (senha: string) => c.post(caminho, { senha, senha2: senha, ciente: '1' }, { semCsrf: true });
    assert.equal((await enviar('curta1')).status, 400);
    assert.equal((await enviar('Uma-Frase-Longa-42')).status, 303);
    assert.equal((await enviar('Outra-Frase-Longa-42')).status, 410);
  });
});

describe('CSRF, XSS, injeção', () => {
  it('POST sem token ou de outro site é recusado', async () => {
    const c = await logado('secretaria');
    const dados = { titulo: 'x', corpo: 'y', publico: 'todos' };
    assert.equal((await c.post('/comunicados', dados, { semCsrf: true })).status, 403);
    assert.equal((await c.post('/comunicados', dados, { headers: { origin: 'https://malicioso.test' } })).status, 403);
    assert.equal((await c.post('/comunicados', dados, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    await c.get('/comunicados/novo');
    assert.equal((await c.post('/comunicados', dados)).status, 303);

    const nome = '<script>alert(1)</script>';
    await c.get('/alunos/novo');
    const novo = await c.post('/alunos', { nome, data_nascimento: '2008-01-01', status: 'pre' });
    const ficha = await c.get(novo.local!);
    assert.ok(!ficha.texto.includes(nome));
    assert.ok(ficha.texto.includes('&lt;script&gt;'));
    const busca = await c.get(`/alunos?q=${encodeURIComponent("' or 1=1; drop table alunos; --")}`);
    assert.equal(busca.status, 200);
    assert.match(busca.texto, /Nada encontrado/);
  });
  it('planilha exportada não executa fórmulas', () => {
    assert.equal(celulaCsv('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  });
});

describe('cada um só vê o que é seu', () => {
  it('perfis da equipe respeitam o menor privilégio', async () => {
    const fin = env.cliente();
    await fin.entrar(env.demo.acessos.financeiro);
    for (const p of ['/alunos/novo', '/documentos', '/contratos', '/usuarios', '/auditoria', '/configuracoes', '/lgpd']) assert.equal((await fin.get(p)).status, 403, p);
    assert.equal((await fin.get(`/arquivos/documento/${env.demo.documentos.meu}`)).status, 404);
    const prof = await logado('professor');
    for (const p of ['/alunos', '/financeiro', '/documentos', '/relatorios/inadimplencia']) assert.equal((await prof.get(p)).status, 403, p);
    assert.equal((await prof.get('/diario')).status, 200);
  });
  it('família não entra na área administrativa', async () => {
    const r = await logado('responsavel');
    for (const p of ['/alunos', '/financeiro', '/documentos', '/usuarios', '/relatorios/pagamentos', `/alunos/${env.demo.alunos[0]}`]) assert.equal((await r.get(p)).status, 403, p);
  });
  it('trocar o ID na URL não abre dados de outra família', async () => {
    const r = await logado('responsavel');
    assert.equal((await r.get(`/arquivos/documento/${env.demo.documentos.meu}`)).status, 200);
    assert.equal((await r.get(`/arquivos/boleto/${env.demo.cobranca}`)).status, 200);
    assert.equal((await r.get(`/arquivos/documento/${env.demo.documentos.alheio}`)).status, 404);
    const [alheio] = await sys('select id from contratos where aluno_id = $1', [env.demo.alunos[2]]);
    assert.equal((await r.get(`/portal/contratos/${alheio!.id}`)).status, 404);

    const outro = await logado('outroResponsavel');
    assert.equal((await outro.get(`/arquivos/boleto/${env.demo.cobranca}`)).status, 404);
    assert.equal((await outro.get(`/arquivos/documento/${env.demo.documentos.meu}`)).status, 404);
    assert.ok(!(await outro.get('/portal/pagamentos')).texto.includes('Alice Aprendiz'));

    await outro.get('/portal/solicitacoes');
    assert.equal((await outro.post('/portal/solicitacoes', { aluno: env.demo.alunos[0]!, tipo: 'Outro' })).status, 400);
    await outro.get('/portal/documentos');
    const up = await outro.enviar('/portal/documentos', { aluno: env.demo.alunos[0]!, tipo: env.demo.tipos[0]!.id }, { campo: 'arquivo', nome: 'a.pdf', dados: pdfSimples('x') });
    assert.equal(up.status, 400);
  });
  it('o próprio banco barra, mesmo sem a tela', async () => {
    assert.equal((await como('responsavel', 'select id from alunos')).length, 2);
    assert.equal((await como('outroResponsavel', 'select id from alunos')).length, 1);
    assert.equal((await como('responsavel', 'select distinct aluno_id from cobrancas')).length, 2);
    assert.equal((await como('professor', 'select id from cobrancas')).length, 0);
    assert.equal((await como('professor', 'select id from documentos')).length, 0);
    assert.equal((await como('responsavel', "update cobrancas set status = 'paga' returning id")).length, 0);
    assert.equal((await como('outroResponsavel', 'select id from arquivos')).length, 1);
    await assert.rejects(como('responsavel', 'select * from usuarios'), /permission denied/);
    await assert.rejects(como('responsavel', 'select * from sessoes'), /permission denied/);
    await assert.rejects(como('secretaria', "update auditoria set acao = 'x'"), /permission denied/);
  });
});

describe('contratos', () => {
  it('aceite exige senha, e o texto não pode mais mudar', async () => {
    const [k] = await sys('select id, sha256 from contratos where aluno_id = $1', [env.demo.alunos[1]]);
    const r = await logado('responsavel');
    await r.get(`/portal/contratos/${k!.id}`);
    const dados = { li: '1', sha: k!.sha256, senha: 'errada-000000' };
    assert.match((await r.post(`/portal/contratos/${k!.id}/aceitar`, dados)).texto, /Senha incorreta/);
    assert.equal((await r.post(`/portal/contratos/${k!.id}/aceitar`, { ...dados, senha: env.demo.acessos.responsavel.senha })).status, 303);
    const [depois] = await sys('select status, aceito_nome from contratos where id = $1', [k!.id]);
    assert.equal(depois!.status, 'aceito');
    await assert.rejects(como('secretaria', "update contratos set corpo = 'outro texto' where id = $1", [k!.id]), /permission denied/);
  });
  it('aluno menor de idade não assina sozinho', async () => {
    const [k] = await sys("insert into contratos (aluno_id, titulo, corpo, sha256) values ($1,'t','c','h') returning id", [env.demo.alunos[0]]);
    await sys("update alunos set data_nascimento = current_date - interval '15 years' where id = $1", [env.demo.alunos[0]]);
    const aceitar = () => como('aluno', "update contratos set status='aceito', aceito_por=$2 where id=$1 returning id", [k!.id, env.demo.acessos.aluno.id]);
    assert.equal((await aceitar()).length, 0);
    await sys("update alunos set data_nascimento = '2004-03-10' where id = $1", [env.demo.alunos[0]]);
    assert.equal((await aceitar()).length, 1);
  });
});

describe('arquivos', () => {
  it('recusa arquivo disfarçado e grava cifrado', async () => {
    const r = await logado('responsavel');
    await r.get('/portal/documentos');
    const campos = { aluno: env.demo.alunos[0]!, tipo: env.demo.tipos[0]!.id };
    const falso = await r.enviar('/portal/documentos', campos, { campo: 'arquivo', nome: 'virus.pdf', dados: Buffer.from('<html><script>x</script>') });
    assert.equal(falso.status, 400);
    assert.equal((await r.enviar('/portal/documentos', campos, { campo: 'arquivo', nome: 'ok.pdf', dados: pdfSimples('conteudo secreto') })).status, 303);
    const pasta = join(env.dir, 'orgs', 'demo', 'arquivos');
    for (const f of readdirSync(pasta)) {
      const bruto = readFileSync(join(pasta, f));
      assert.ok(!bruto.includes('%PDF') && !bruto.includes('secreto'));
    }
  });
  it('remove EXIF de fotos', () => {
    const exif = Buffer.from([0xff, 0xe1, 0x00, 0x08, ...Buffer.from('GPS-XY')]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), exif, Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0xff, 0xd9])]);
    assert.ok(!limparJpeg(jpg).includes('GPS'));
  });
});

describe('financeiro', () => {
  it('gerar em lote duas vezes não duplica e não há baixa em dobro', async () => {
    const c = await logado('secretaria').catch(() => null);
    const s = env.cliente();
    await s.entrar(env.demo.acessos.secretaria);
    void c;
    await s.get('/financeiro/lote');
    const contar = async () => (await sys('select count(*) as n from cobrancas'))[0]!.n;
    await s.post('/financeiro/lote/alunos', { competencia: '2031-03', dia: '10' });
    const n1 = await contar();
    await s.post('/financeiro/lote/alunos', { competencia: '2031-03', dia: '10' });
    assert.equal(await contar(), n1);
    await s.post('/financeiro/lote/empresas', { competencia: '2031-03' });
    const [k] = await sys("select id from cobrancas where competencia = '2031-03' limit 1");
    await s.get(`/financeiro/${k!.id}`);
    const pagar = () => s.post(`/financeiro/${k!.id}/pagar`, { data: '2020-01-01', valor: '100,00', forma: 'PIX' });
    assert.equal((await pagar()).status, 303);
    assert.equal((await pagar()).status, 400);
  });
});

describe('pagamentos: chave, limites e webhook', () => {
  const CHAVE = 'chave-ficticia-de-teste-nao-e-real-123';
  it('a chave fica cifrada, nunca volta para a tela e o aviso é conferido no gateway', async () => {
    const w = await ambiente();
    const original = globalThis.fetch;
    let situacao = 'PENDING';
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: situacao, value: 280, billingType: 'PIX', paymentDate: '2026-01-02' }))) as typeof fetch;
    try {
      const admin = w.cliente();
      await admin.entrar(w.demo.acessos.admin);
      await admin.get('/configuracoes');
      assert.match((await admin.post('/configuracoes/gateway', { chave: CHAVE, ambiente: 'sandbox', senha: 'errada-0000000' })).texto, /Senha incorreta/);
      assert.equal((await admin.post('/configuracoes/gateway', { chave: CHAVE, ambiente: 'producao', senha: w.demo.acessos.admin.senha })).status, 400, 'cobrança real travada no servidor');
      const tela = await admin.post('/configuracoes/gateway', { chave: CHAVE, ambiente: 'sandbox', senha: w.demo.acessos.admin.senha });
      assert.equal(tela.status, 200);
      const webhook = /class="chave">([\w-]{30,})</.exec(tela.texto)![1]!;
      assert.ok(!(await admin.get('/configuracoes')).texto.includes(CHAVE));
      const [o] = await w.app.db.run('system', (q) => q("select asaas_chave, asaas_webhook_hash from organizacoes where slug = 'demo'"));
      assert.ok(o!.asaas_chave && !Buffer.from(o!.asaas_chave, 'base64').includes(CHAVE));
      assert.notEqual(o!.asaas_webhook_hash, webhook);

      await w.escola.db.run('system', (q) => q("update cobrancas set gateway_id = 'pay_teste' where id = $1", [w.demo.cobranca]));
      const avisar = (token: string, id: string, escola = 'demo') =>
        w.tratar(new Request(`http://localhost:3000/api/webhooks/asaas?e=${escola}`, {
          method: 'POST', headers: { 'asaas-access-token': token, 'content-type': 'application/json' },
          body: JSON.stringify({ id, event: 'PAYMENT_RECEIVED', payment: { id: 'pay_teste', value: 1 } }),
        }), '9.9.9.9');
      const noBanco = async () => (await w.escola.db.run('system', (q) => q('select status, valor_pago_centavos from cobrancas where id = $1', [w.demo.cobranca])))[0]!;
      assert.equal((await avisar('errado', 'e1')).status, 401);
      assert.equal((await avisar(webhook, 'e2')).status, 200);
      assert.equal((await noBanco()).status, 'aberta', 'aviso falso não dá baixa');
      situacao = 'RECEIVED';
      assert.equal((await avisar(webhook, 'e3')).status, 200);
      assert.deepEqual(await noBanco(), { status: 'paga', valor_pago_centavos: 28000 });
      assert.equal((await avisar(webhook, 'e3')).status, 200);
      assert.equal((await avisar(webhook, 'e4', 'nao-existe')).status, 404);
    } finally {
      globalThis.fetch = original;
      await w.fechar();
    }
  });
  it('o portal não consegue transferir, sacar nem comprar nada no gateway', async () => {
    const cfg = { apiKey: 'x', baseUrl: 'https://gateway.invalid', webhookHash: '' };
    const nunca = (async () => assert.fail('não deveria sair da máquina')) as unknown as typeof fetch;
    for (const caminho of ['/transfers', '/anticipations', '/creditCard/tokenize', '/payments/x/payWithCreditCard'])
      await assert.rejects(asaas(cfg, caminho, { value: 1 }, nunca), /não permitida/, caminho);
  });
});

describe('auditoria, backup e LGPD', () => {
  it('adulteração da trilha é detectada', async () => {
    assert.equal((await sys('select auditoria_integra() as id'))[0]!.id, null);
    await assert.rejects(sys("update auditoria set acao = 'apagado'"), /não pode ser alterada/);
    await sys('alter table auditoria disable trigger auditoria_so_inclusao');
    const [alvo] = await sys('select id, acao from auditoria order by id limit 1 offset 1');
    await sys("update auditoria set acao = 'adulterado' where id = $1", [alvo!.id]);
    assert.equal((await sys('select auditoria_integra() as id'))[0]!.id, alvo!.id);
    await sys('update auditoria set acao = $2 where id = $1', [alvo!.id, alvo!.acao]);
    await sys('alter table auditoria enable trigger auditoria_so_inclusao');
  });
  it('backup cifrado restaura em banco vazio', async () => {
    const chave = env.app.config.backupKey!;
    const arq = await fazerBackup(env.app.raiz, env.dir, chave, join(env.dir, 'backups'));
    assert.ok(!readFileSync(arq).includes('Alice'));
    const novo = await abrirDb({ databaseUrl: null, dataDir: null });
    const destino = join(env.dir, 'restaurado');
    await restaurar(novo, destino, chave, arq);
    for (const t of ['alunos', 'usuarios', 'cobrancas', 'documentos', 'auditoria']) {
      const n = async (db: typeof novo) => (await db.esquema('org_demo').run('system', (q) => q(`select count(*) as n from ${t}`)))[0]!.n;
      assert.equal(await n(novo), await n(env.app.raiz), t);
    }
    assert.equal((await novo.esquema('org_demo').run('system', (q) => q('select auditoria_integra() as id')))[0]!.id, null);
    assert.equal(readdirSync(join(destino, 'orgs', 'demo', 'arquivos')).length, readdirSync(join(env.dir, 'orgs', 'demo', 'arquivos')).length);
    await novo.close();
  });
  it('anonimização apaga dados pessoais e mantém o financeiro', async () => {
    const admin = env.cliente();
    await admin.entrar(env.demo.acessos.admin);
    const id = env.demo.alunos[0]!;
    const [a] = await sys('select matricula from alunos where id = $1', [id]);
    const antes = readdirSync(join(env.dir, 'orgs', 'demo', 'arquivos')).length;
    assert.equal((await admin.post(`/lgpd/anonimizar/${id}`, { confirmacao: '999999' })).status, 400);
    assert.equal((await admin.post(`/lgpd/anonimizar/${id}`, { confirmacao: String(a!.matricula) })).status, 303);
    const [depois] = await sys('select nome, cpf, data_nascimento from alunos where id = $1', [id]);
    assert.match(depois!.nome, /anonimizado/);
    assert.equal(depois!.cpf, null);
    assert.ok(readdirSync(join(env.dir, 'orgs', 'demo', 'arquivos')).length < antes);
    assert.equal((await sys('select ativo, email from usuarios where id = $1', [env.demo.acessos.aluno.id]))[0]!.ativo, false);
    assert.ok((await sys('select count(*) as n from cobrancas where aluno_id = $1', [id]))[0]!.n > 0);
  });
});

describe('várias escolas e o painel da plataforma', () => {
  let outra: Awaited<ReturnType<typeof criarOrganizacao>>;
  before(async () => {
    outra = await criarOrganizacao(env.app, { slug: 'outra-escola', nome: 'Outra Escola', adminNome: 'Ana Administradora', adminEmail: 'admin@exemplo.test' });
  });

  it('sessão de uma escola não vale na outra, nem trocando o cookie', async () => {
    const c = await logado('responsavel');
    assert.equal((await c.get('/portal')).status, 200);
    c.cookie = c.cookie.replace('sid=demo.', 'sid=outra-escola.');
    assert.equal((await c.get('/portal')).local, '/entrar');
  });
  it('o banco da outra escola não reconhece usuários desta', async () => {
    const b = contextoOrg(env.app, outra.org).db;
    for (const papel of ['admin', 'secretaria'] as const) {
      const ator = { id: env.demo.acessos[papel].id, papel: 'admin' };
      for (const t of ['alunos', 'cobrancas', 'configuracoes', 'cursos'])
        assert.equal((await b.run(ator, (q) => q(`select * from ${t}`))).length, 0, `${papel} ${t}`);
    }
    assert.equal((await b.run('system', (q) => q('select 1 from alunos'))).length, 0);
  });
  it('o papel vem do banco: mentir o perfil não adianta', async () => {
    const linhas = await env.escola.db.run({ id: env.demo.acessos.responsavel.id, papel: 'admin' }, (q) => q('select id from alunos'));
    assert.equal(linhas.length, 2);
  });
  it('administrador de escola não entra no painel da plataforma', async () => {
    const c = await logado('admin').catch(() => null);
    const a = env.cliente();
    await a.entrar(env.demo.acessos.admin);
    void c;
    assert.equal((await a.get('/plataforma')).local, '/plataforma/entrar');
    a.cookie = a.cookie.replace('sid=demo.', 'psid=');
    assert.equal((await a.get('/plataforma')).local, '/plataforma/entrar');
    assert.equal((await env.cliente().post('/plataforma/entrar', { identificador: env.demo.acessos.admin.email, senha: env.demo.acessos.admin.senha }, { semCsrf: true })).status, 401);
  });
  it('o gestor administra as escolas sem ver dados de alunos, e a suspensão corta o acesso', async () => {
    const g = env.cliente();
    const r = await g.entrar(env.operador, null);
    assert.equal(r.local, '/plataforma');
    const painel = await g.get('/plataforma');
    assert.equal(painel.status, 200);
    assert.match(painel.texto, /Escola Demo/);
    assert.ok(!painel.texto.includes('Alice') && !painel.texto.includes('Aprendiz</'));
    assert.equal((await g.get('/alunos')).local, '/entrar');

    await g.get('/plataforma/escolas/nova');
    const [plano] = await env.app.db.run('system', (q) => q("select id from planos where nome = 'Básico'"));
    const nova = await g.post('/plataforma/escolas', { nome: 'Colégio Novo', slug: 'colegio-novo', admin_nome: 'Nora Nova', admin_email: 'nora@exemplo.test', plano: plano!.id });
    assert.equal(nova.status, 200);
    const link = new URL(/<code>(http[^<]+)<\/code>/.exec(nova.texto)![1]!);
    assert.equal((await env.cliente().get(link.pathname + link.search)).status, 200);
    assert.equal((await g.post('/plataforma/escolas', { nome: 'x', slug: '../x', admin_nome: 'x', admin_email: 'x@exemplo.test', plano: plano!.id })).status, 400);

    const familia = await logado('responsavel');
    await g.get(`/plataforma/escolas/${env.org.id}`);
    assert.equal((await g.post(`/plataforma/escolas/${env.org.id}/status`, { status: 'suspensa' })).status, 303);
    assert.equal((await familia.get('/portal')).status, 403);
    await g.post(`/plataforma/escolas/${env.org.id}/status`, { status: 'ativa' });
    assert.equal((await familia.get('/portal')).local, '/entrar', 'sessões antigas continuam encerradas');
  });
  it('limites do plano são impostos pelo banco e a escola não consegue mudá-los', async () => {
    const [n] = await sys('select count(*) as n from alunos where excluido_em is null');
    await sys('update configuracoes set limite_alunos = $1', [n!.n]);
    await assert.rejects(como('secretaria', "insert into alunos (nome, data_nascimento) values ('Excedente', '2008-01-01')"), /limite de alunos/);
    await assert.rejects(como('admin', 'update configuracoes set limite_alunos = 99999'), /permission denied/);
    await sys('update configuracoes set limite_alunos = 500');
  });
});

describe('busca rápida', () => {
  it('só quem pode ver alunos consegue buscar', async () => {
    const s = env.cliente();
    await s.entrar(env.demo.acessos.secretaria);
    const r = await s.get('/api/busca/alunos?q=bru');
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.texto)[0].texto, 'Bruno Exemplo');
    assert.equal(JSON.parse((await s.get('/api/busca/alunos?q=%25')).texto).length, 0);
    for (const papel of ['responsavel', 'professor'] as const) assert.equal((await (await logado(papel)).get('/api/busca/alunos?q=bru')).status, 403, papel);
  });
});

it('bloqueador: chave, e-mail real e planilha não entram no repositório', () => {
  // montados em pedaços para este próprio arquivo não ser acusado
  const falsa = '$' + 'aact_' + 'x'.repeat(40);
  assert.equal(examinar('src/a.ts', `const k = '${falsa}';`).length, 1);
  assert.ok(!examinar('src/a.ts', `const k = '${falsa}';`)[0]!.includes('xxxx'), 'o segredo nunca é impresso');
  assert.equal(examinar('src/a.ts', 'contato: alguem' + '@' + 'escola.com.br').length, 1);
  assert.equal(examinar('.env.example', 'APP_KEY=' + 'abc123').length, 1);
  assert.equal(examinar('.env', '').length, 1);
  assert.equal(examinar('alunos.csv', '').length, 1);
  assert.equal(examinar('.env.example', 'APP_KEY=\nASAAS_PERMITIR_PRODUCAO=').length, 0);
  assert.equal(examinar('db/x.sql', 'gestor@exemplo.test').length, 0);
});

it('limite de tentativas continua valendo mesmo com a memória cheia', () => {
  const l = new Limitador(100);
  for (let i = 0; i < 5; i++) l.consumir('login:alvo', 5, 60_000);
  for (let i = 0; i < 1000; i++) {
    l.consumir(`lixo:${i}`, 5, 60_000);
    if (i % 50 === 0) assert.throws(() => l.consumir('login:alvo', 5, 60_000));
  }
  assert.ok(l.mapa.size <= 100);
});

it('o banco não precisa de superusuário (um ataque ao banco fica contido)', async () => {
  const a = await ambiente();
  const [r] = await a.escola.db.run('system', (q) => q("select current_user as usuario, rolsuper, rolbypassrls from pg_roles where rolname = current_user"));
  assert.deepEqual([r!.usuario, r!.rolsuper, r!.rolbypassrls], ['portal', false, false]);
  await a.fechar();
});

