/** Abre todas as telas com cada perfil: nenhuma pode quebrar (500). */
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { ROTAS, ROTAS_PLATAFORMA } from '../src/app.ts';
import { pode } from '../src/core/permissions.ts';
import { ambiente } from './util.ts';

let env: Awaited<ReturnType<typeof ambiente>>;
before(async () => {
  env = await ambiente();
  // deixa uma importação em conferência e um arquivo na fila, para essas telas terem o que mostrar
  const a = env.cliente();
  await a.entrar(env.demo.acessos.admin);
  await a.get('/importar');
  const csv = 'Nome;Data de nascimento\nTeste Importado;01/01/2008';
  assert.equal((await a.enviar('/importar', { tipo: 'alunos', autorizo: '1' }, { campo: 'arquivo', nome: 'a.csv', dados: Buffer.from(csv) })).status, 303);
  await a.get('/documentos/lote');
  assert.equal((await a.enviar('/documentos/lote/arquivo', {}, { campo: 'arquivo', nome: 'sem-dono.pdf', dados: Buffer.from('%PDF-1.4 teste') })).status, 303);
});
after(() => env.fechar());

const TABELA: Record<string, string> = {
  alunos: 'alunos', responsaveis: 'responsaveis', professores: 'professores', empresas: 'empresas', cursos: 'cursos', disciplinas: 'disciplinas',
  turmas: 'turmas', estagios: 'contratos_aprendizagem', comunicados: 'comunicados', 'tipos-documento': 'tipos_documento', modelos: 'modelos_contrato',
  financeiro: 'cobrancas', contratos: 'contratos', diario: 'turma_disciplinas', '/diario/aula': 'aulas', '/diario/avaliacao': 'avaliacoes',
  '/relatorios/boletim': 'alunos', '/relatorios/ata': 'turmas', '/importar': 'importacoes', '/documentos/fila': 'fila_documentos',
};

for (const papel of ['admin', 'secretaria', 'financeiro', 'professor', 'responsavel', 'aluno', 'empresa'] as const) {
  it(`telas de ${papel}`, async () => {
    const c = env.cliente();
    await c.entrar(env.demo.acessos[papel]);
    let abertas = 0;
    for (const r of ROTAS.filter((r) => r.metodo === 'GET')) {
      if (r.acesso !== 'publico' && r.acesso !== 'sessao' && !pode(papel, r.acesso)) continue;
      let caminho = r.regex.source.slice(1, -1).replace(/\\\//g, '/');
      if (caminho.startsWith('/ativar') || caminho.startsWith('/arquivos') || caminho === '/entrar/codigo') continue;
      if (caminho.startsWith('/importar/modelo/')) caminho = '/importar/modelo/alunos';
      else if (caminho === '/financeiro/acordo') {
        const [a] = await env.escola.db.run('system', (q) => q('select id from alunos limit 1'));
        caminho += `?aluno=${a!.id}`;
      } else if (caminho.endsWith('/recibo') || caminho.startsWith('/portal/recibo/')) {
        // recibo só existe para cobrança paga que a pessoa pode ver
        const [k] = await env.escola.db.run({ id: env.demo.acessos[papel].id, papel }, (q) => q("select id from cobrancas where status = 'paga' limit 1"));
        if (!k) continue;
        caminho = caminho.replace(/\(.*\)/, k.id);
      } else if (r.chaves.length) {
        const base = caminho.slice(0, caminho.indexOf('(') - 1);
        const tabela = TABELA[base] ?? TABELA[base.split('/')[1]!] ?? 'contratos';
        const [linha] = await env.escola.db.run('system', (q) =>
          base === '/portal/contratos'
            ? q('select k.id from contratos k join aluno_responsaveis ar on ar.aluno_id = k.aluno_id join responsaveis x on x.id = ar.responsavel_id where x.usuario_id = $1 limit 1', [env.demo.acessos.responsavel.id])
            : q(`select id from ${tabela} limit 1`));
        if (base === '/portal/contratos' && papel !== 'responsavel') continue;
        caminho = caminho.replace(/\(.*\)/, linha!.id);
      }
      const res = await c.get(caminho);
      const esperado = papel === 'empresa' && ['/portal/academico', '/portal/solicitacoes'].includes(caminho) ? [403] : [200];
      // só estas podem redirecionar: já logado ou início de outro perfil
      if (['/', '/entrar'].includes(caminho) && res.status === 303) {
        assert.ok(res.local !== '/entrar', `${papel} ${caminho}: login incompleto`);
        continue;
      }
      assert.ok(esperado.includes(res.status), `${papel} ${caminho} -> ${res.status}\n${res.texto.match(/role="alert">[^<]*/)?.[0] ?? ''}`);
      abertas++;
    }
    assert.ok(abertas > 5);
    if (['admin', 'secretaria', 'financeiro'].includes(papel)) {
      for (const p of ['/relatorios/pagamentos?csv=1', '/relatorios/inadimplencia?csv=1']) assert.equal((await c.get(p)).status, 200, p);
    }
  });
}

it('telas do gestor da plataforma', async () => {
  const c = env.cliente();
  await c.entrar(env.operador, null);
  for (const r of ROTAS_PLATAFORMA.filter((r) => r.metodo === 'GET' && r.acesso === 'plataforma')) {
    const caminho = '/plataforma' + r.regex.source.slice(1, -1).replace(/\\\//g, '/').replace(/\(.*\)/, env.org.id).replace(/\/$/, '');
    assert.equal((await c.get(caminho)).status, 200, caminho);
  }
});
