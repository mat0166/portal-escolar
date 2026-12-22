# Segurança

## Encontrou uma falha?
Use **Security → Report a vulnerability** no GitHub (relato privado). Não abra issue pública.

## Nunca envie para o repositório
`.env`, chaves de API, senhas, pasta `data/`, backups, planilhas ou documentos de alunos.
O bloqueio automático (`npm run checar`, gancho de commit e verificação no GitHub) ajuda, mas não substitui o cuidado.

## Se uma chave vazar
1. Revogue ou gere outra **imediatamente** no serviço de origem. Apagar o arquivo não basta: o histórico do Git guarda tudo.
2. Troque também as chaves do `.env` com `npm run trocar-chave`.
