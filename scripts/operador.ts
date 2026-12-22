/** Cria o gestor da plataforma (você). O e-mail é digitado aqui e vai só para o banco, nunca para o código.
 *  Com o banco embutido, pare o servidor antes de rodar. */
import { createInterface } from 'node:readline/promises';
import { montar } from '../src/app.ts';
import { carregarConfig } from '../src/config.ts';
import { sha256, token } from '../src/core/crypto.ts';
import { linkAtivacao } from '../src/core/orgs.ts';

const config = carregarConfig();
const { app } = await montar(config);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const nome = (await rl.question('Seu nome: ')).trim();
const email = (await rl.question('Seu e-mail: ')).trim().toLowerCase();
rl.close();
if (!nome || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Nome ou e-mail inválido.');

const t = token();
await app.db.run('system', async (q) => {
  const [u] = await q("insert into usuarios (nome, email, papel) values ($1, $2, 'operador') on conflict (lower(email)) do update set ativo = true returning id", [nome, email]);
  await q('delete from convites where usuario_id = $1', [u!.id]);
  await q("insert into convites (token_hash, usuario_id, expira_em) values ($1, $2, now() + interval '72 hours')", [sha256(t), u!.id]);
  await q("select auditar('plataforma.operador_criado', 'usuarios', $1, '{}'::jsonb, null, $1::uuid)", [u!.id]);
});
await app.raiz.close();
console.log(`\nAbra este link (vale 72h) com o servidor ligado para criar sua senha:\n${linkAtivacao(config, null, t)}\n`);
