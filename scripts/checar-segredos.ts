/** Impede que chaves, senhas, e-mails reais ou planilhas de alunos entrem no Git.
 *  Uso: node scripts/checar-segredos.ts            (tudo o que iria para o repositório)
 *       node scripts/checar-segredos.ts --staged   (só o que está no commit; usado pelo pre-commit)
 *  Nunca imprime o segredo encontrado, só o arquivo e a linha. */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const PADROES: [string, RegExp][] = [
  ['chave do Asaas', /\$aact_[A-Za-z0-9_=:+/-]{20,}/],
  ['chave privada', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['token do GitHub', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['chave da AWS', /\bAKIA[0-9A-Z]{16}\b/],
  ['chave do Google', /\bAIza[0-9A-Za-z_-]{35}/],
  ['chave secreta de API', /\bsk[-_](live|proj|ant)[-_][A-Za-z0-9_-]{16,}/],
  ['token JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['senha ou chave preenchida', /^\s*(export\s+)?(APP_KEY|FILE_KEY|BACKUP_KEY|POSTGRES_PASSWORD|PORTAL_DB_PASSWORD|DATABASE_URL|ASAAS_API_KEY)=(?!\$\{)\S/],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Domínios reservados para exemplos: nunca pertencem a uma pessoa. */
const EMAIL_FICTICIO = /(\.(test|example|invalid|localhost)|@example\.(com|org|net))$|^git@github\.com$/i;
const ARQUIVO_PROIBIDO = /(^|\/)\.env(\.(?!example$)[^/]*)?$|\.(pem|key|p12|pfx|csv|xlsx|sqlite|db|bak)$|(^|\/)(data|backups)\//i;

export function examinar(caminho: string, conteudo: string): string[] {
  if (ARQUIVO_PROIBIDO.test(caminho)) return [`${caminho}  este tipo de arquivo não pode ir para o repositório`];
  if (conteudo.includes('\0') || caminho.endsWith('package-lock.json')) return [];
  const achados: string[] = [];
  conteudo.split(/\r?\n/).forEach((linha, i) => {
    for (const [nome, re] of PADROES) if (re.test(linha)) achados.push(`${caminho}:${i + 1}  ${nome}`);
    if ((linha.match(EMAIL) ?? []).some((e) => !EMAIL_FICTICIO.test(e))) achados.push(`${caminho}:${i + 1}  e-mail que parece real`);
  });
  return achados;
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function percorrer(pasta = '.'): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', '.git', 'data', 'backups', '.env'].includes(e.name)) return [];
    const caminho = pasta === '.' ? e.name : `${pasta}/${e.name}`;
    return e.isDirectory() ? percorrer(caminho) : [caminho];
  });
}

if (import.meta.main) {
  const noCommit = process.argv.includes('--staged');
  const arquivos = noCommit ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0')
    : existsSync('.git') ? git('ls-files', '-co', '--exclude-standard', '-z').split('\0')
    : percorrer();
  const achados = arquivos.filter(Boolean).flatMap((a) => examinar(a, noCommit ? git('show', `:${a}`) : existsSync(a) ? readFileSync(a, 'utf8') : ''));
  if (achados.length) {
    console.error(`BLOQUEADO: encontrei ${achados.length} problema(s).\n${achados.join('\n')}\n\nRemova o conteúdo antes de enviar. Se uma chave real já foi enviada alguma vez, troque-a: apagar o arquivo não basta.`);
    process.exit(1);
  }
  console.log(`Nenhuma chave, senha ou e-mail real em ${arquivos.filter(Boolean).length} arquivo(s).`);
}
