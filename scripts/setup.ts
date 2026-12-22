/** Cria o .env com chaves aleatórias. Não sobrescreve um .env existente. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) {
  console.log('.env já existe; nada foi alterado.');
} else {
  const nova = () => randomBytes(32).toString('base64');
  const env = readFileSync('.env.example', 'utf8')
    .replace(/^APP_KEY=.*$/m, `APP_KEY=${nova()}`)
    .replace(/^FILE_KEY=.*$/m, `FILE_KEY=${nova()}`)
    .replace(/^BACKUP_KEY=.*$/m, `BACKUP_KEY=${nova()}`)
    .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${randomBytes(24).toString('base64url')}`)
    .replace(/^PORTAL_DB_PASSWORD=.*$/m, `PORTAL_DB_PASSWORD=${randomBytes(24).toString('base64url')}`);
  writeFileSync('.env', env, { mode: 0o600 });
  console.log('.env criado. Guarde uma cópia das chaves em local seguro (um cofre de senhas).');
}

if (existsSync('.git')) {
  try {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks']);
    console.log('Proteção de commit ativada: chaves e e-mails reais são bloqueados.');
  } catch {
    console.log('Git não encontrado aqui: a proteção de commit não foi ligada.'); // ex.: dentro do contêiner, no servidor
  }
} else {
  console.log('Depois de criar o repositório (git init), rode "npm run setup" de novo para ativar a proteção de commit.');
}
