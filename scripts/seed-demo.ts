/** npm run demo — só em desenvolvimento. Cria você como gestor da plataforma e duas escolas fictícias.
 *  `npm run demo -- --grande` acrescenta 3.000 alunos. Pare o servidor antes (banco embutido). */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { montar } from '../src/app.ts';
import { carregarConfig } from '../src/config.ts';
import { hashSenha, token } from '../src/core/crypto.ts';
import { contextoOrg, criarOrganizacao } from '../src/core/orgs.ts';
import { popular } from './demo-data.ts';

const config = carregarConfig();
if (config.producao) throw new Error('Dados de demonstração não entram em produção.');
const { app } = await montar(config);

const senhaGestor = `Demo-${token(9)}-7a`;
await app.db.run('system', async (q) => {
  if ((await q('select 1 from organizacoes limit 1')).length) throw new Error('Já existem escolas neste banco. A demonstração só entra em banco vazio.');
  await q("insert into usuarios (nome, email, papel, senha_hash) values ('Gestor da Plataforma', 'gestor@exemplo.test', 'operador', $1)", [await hashSenha(senhaGestor)]);
});

let texto = 'Contas de DEMONSTRAÇÃO (dados fictícios). Não use em produção.\n\n' +
  `PAINEL DA PLATAFORMA  ${new URL('/plataforma', config.appUrl).href}\n${'gestor'.padEnd(18)} ${'gestor@exemplo.test'.padEnd(34)} ${senhaGestor}\n`;

for (const [slug, nome, extras] of [['demo', 'Escola Exemplo (demonstração)', process.argv.includes('--grande') ? 3000 : 0], ['escola-modelo', 'Escola Modelo (demonstração)', 0]] as const) {
  const { org } = await criarOrganizacao(app, { slug, nome, adminNome: 'Ana Administradora', adminEmail: 'admin@exemplo.test' });
  const { acessos } = await popular(contextoOrg(app, org), { alunosExtras: extras });
  texto += `\n${nome}  ${new URL(`/entrar?e=${slug}`, config.appUrl).href}\n` +
    Object.entries(acessos).map(([p, a]) => `${p.padEnd(18)} ${a.email.padEnd(34)} ${a.senha}`).join('\n') + '\n';
}

mkdirSync(config.dataDir, { recursive: true });
const arquivo = join(config.dataDir, 'demo-acessos.txt');
writeFileSync(arquivo, texto, { mode: 0o600 });
await app.raiz.close();
console.log(`Pronto. E-mails e senhas de demonstração em: ${arquivo}`);
