import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hoje } from '../src/core/format.ts';
import { ambiente } from './util.ts';

const CPF_RESP = '529.982.247-25';

describe('matrícula e parcelas', () => {
  it('aluno novo entra junto com a matrícula, e um erro volta sem gravar nada', async () => {
    const w = await ambiente();
    try {
      const sys = (sql: string, p: unknown[] = []) => w.escola.db.run('system', (q) => q(sql, p));
      const s = w.cliente();
      await s.entrar(w.demo.acessos.secretaria);
      assert.match((await s.get('/matriculas/nova')).texto, /Aluno novo\? Cadastre aqui mesmo/);
      const [t] = await sys("select id from turmas where nome = 'ADM Manhã'");
      const dados = { turma: t!.id as string, parcelas: '3', inicio: '2027-02', dia: '10', desconto: '10', novo_nome: 'Aluno Novo Teste', novo_nascimento: '2012-05-04', resp_nome: 'Resp Teste', resp_cpf: CPF_RESP, resp_parentesco: 'Mãe' };
      const contar = async () => (await sys("select count(*) as n from alunos where nome = 'Aluno Novo Teste'"))[0]!.n;

      // recusado com a tela aberta: volta só o recado, e o aluno não fica pela metade
      await sys('update turmas set vagas = 1 where id = $1', [t!.id]);
      const cheia = await s.post('/matriculas', dados, { headers: { 'x-portal-form': '1' } });
      assert.equal(cheia.status, 400);
      assert.match(JSON.parse(cheia.texto).erro, /Turma lotada/);
      assert.equal(await contar(), 0);
      await sys('update turmas set vagas = 500 where id = $1', [t!.id]);

      const feito = await s.post('/matriculas', dados, { headers: { 'x-portal-form': '1' } });
      assert.equal(feito.status, 200);
      assert.match(JSON.parse(feito.texto).ir, /^\/alunos\/[\w-]{36}\?m=matriculado$/);
      const parcelas = await sys("select k.valor_centavos from cobrancas k join alunos a on a.id = k.aluno_id where a.nome = 'Aluno Novo Teste'");
      assert.equal(parcelas.length, 3);
      assert.match((await s.get(JSON.parse(feito.texto).ir)).texto, /3x de R\$/);
      const [r] = await sys("select ar.financeiro from aluno_responsaveis ar join alunos a on a.id = ar.aluno_id where a.nome = 'Aluno Novo Teste'");
      assert.equal(r!.financeiro, true);

      // aluno já cadastrado e aluno novo ao mesmo tempo não passa
      const [a] = await sys('select id from alunos where excluido_em is null limit 1');
      assert.equal((await s.post('/matriculas', { ...dados, aluno: a!.id as string })).status, 400);
    } finally {
      await w.fechar();
    }
  });

  it('um botão envia ao Asaas todas as parcelas a vencer do aluno', async () => {
    const w = await ambiente();
    const original = globalThis.fetch;
    let criadas = 0;
    globalThis.fetch = (async (url: string) => new Response(JSON.stringify(url.endsWith('/customers') ? { id: 'cus_teste' } : { id: `pay_${++criadas}`, bankSlipUrl: 'https://exemplo.test/b' }))) as typeof fetch;
    try {
      const sys = (sql: string, p: unknown[] = []) => w.escola.db.run('system', (q) => q(sql, p));
      const admin = w.cliente();
      await admin.entrar(w.demo.acessos.admin);
      await admin.get('/configuracoes');
      await admin.post('/configuracoes/gateway', { chave: 'chave-ficticia-de-teste-nao-e-real-123', ambiente: 'sandbox', senha: w.demo.acessos.admin.senha });
      const [a] = await sys("select id from alunos where cpf is not null and excluido_em is null order by matricula limit 1");
      await sys("delete from cobrancas where aluno_id = $1 and status = 'aberta' and boleto_arquivo_id is null and acordo_id is null", [a!.id]);
      for (const m of ['2099-01', '2099-02', '2099-03'])
        await sys("insert into cobrancas (aluno_id, competencia, descricao, valor_centavos, vencimento) values ($1,$2,'Teste ' || $2, 10000, ($2 || '-10')::date)", [a!.id, m]);
      const aEnviar = (await sys("select count(*) as n from cobrancas where aluno_id = $1 and status = 'aberta' and gateway_id is null and vencimento >= $2", [a!.id, hoje()]))[0]!.n as number;
      assert.match((await admin.get(`/alunos/${a!.id}`)).texto, new RegExp(`Enviar ${aEnviar} parcela`));
      const r = await admin.post('/financeiro/emitir-aluno', { aluno: a!.id as string, tipo: 'BOLETO' });
      assert.equal(r.status, 200);
      assert.match(r.texto, new RegExp(`${aEnviar} de ${aEnviar} parcela`));
      assert.equal(criadas, aEnviar);
      // clicar de novo não cria cobrança em dobro
      assert.equal((await admin.post('/financeiro/emitir-aluno', { aluno: a!.id as string, tipo: 'BOLETO' })).status, 400);
      assert.equal(criadas, aEnviar);
    } finally {
      globalThis.fetch = original;
      await w.fechar();
    }
  });
});
