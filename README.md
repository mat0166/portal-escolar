# Portal Escolar

Secretaria, financeiro, pedagógico e portal de alunos, responsáveis e empresas parceiras.
Atende várias escolas na mesma instalação, cada uma com os dados separados, e tem um painel para você gerenciá-las.

## Testar no seu computador

Precisa do [Node.js](https://nodejs.org) 24.7 ou mais novo. No PowerShell, dentro da pasta do projeto:

```powershell
npm install
```
```powershell
npm run setup
```
```powershell
npm run demo
```
```powershell
npm start
```

Abra `http://localhost:3000/entrar?e=demo` (escola) ou `http://localhost:3000/plataforma` (gestor).
As contas de demonstração e senhas ficam em `data/demo-acessos.txt`. Para ver com 3.000 alunos: `npm run demo -- --grande` (em uma pasta `data` vazia).

## O que há nele

- **Escola:** alunos, matrículas, documentos (em lote e por foto), contratos, cobranças, acordos, recibos, empresas parceiras, diário e notas.
- **Família, aluno e empresa:** portal no celular, com ícone instalável.
- **Automação:** mensalidades, lembretes por e-mail e WhatsApp da escola, contrato na matrícula, relatório mensal, backup.
- **Plataforma:** várias escolas, cada uma com cores, logo, endereço e funções próprias; planos, mensalidade, bloqueio em etapas.
- **Trazer o que já existe:** importação de planilhas .xlsx e CSV, com conferência e desfazer.

Ainda **não foram testados com o serviço real**: Asaas (cobrança e nota fiscal), envio de e-mail, WhatsApp, leitura de documentos escaneados, Docker e PostgreSQL.

## Começar de verdade

1. Use uma instalação limpa, **sem** rodar `npm run demo`.
2. Com o servidor parado, rode `npm run operador`: informe seu nome e e-mail e abra o link gerado (depois de ligar o servidor).
3. Em `/plataforma`, crie a escola e envie o link de ativação ao administrador dela.
4. Guarde uma cópia do `.env` em um cofre de senhas. Sem as chaves, documentos e backups não abrem.
5. O login é só com senha: use senhas longas e únicas e, no `.env`, preencha `PLATAFORMA_IPS` para o painel do gestor abrir apenas do seu endereço.

## Enviar ao GitHub sem vazar nada

```powershell
git init
```
```powershell
npm run setup
```
```powershell
npm run checar
```

O `setup` liga um bloqueio que recusa o commit se houver chave, senha, e-mail real ou planilha. A mesma verificação roda no GitHub.

- Crie o repositório como **privado**.
- Ative o *secret scanning / push protection* se estiver disponível para você (é grátis em repositório público; em privado é um adicional pago).
- Em **Settings → Billing** do GitHub, confira que o limite de gastos está em zero.

## Para não ter cobrança surpresa

- O código **só cria e consulta cobranças** no Asaas. Não há saque, transferência, cartão nem compra.
- Nasce em modo de **testes**. Cobrança real exige `ASAAS_PERMITIR_PRODUCAO=sim` no servidor **e** a escola escolher "Produção".
- Limites: R$ 10.000 por cobrança e 300 emissões por dia por escola.
- Se a chave do Asaas vazar, quem a tiver pode agir fora do portal. No painel do Asaas, ative a [restrição por IP](https://docs.asaas.com/docs/whitelist-de-ips), mantenha a confirmação de saques e veja a [validação de saque](https://docs.asaas.com/docs/mecanismo-para-validacao-de-saque-via-webhooks).
- Contrate hospedagem de **preço fixo** e ligue os alertas de gasto do provedor.

## Publicar na internet (Docker)

> **Atenção:** estes arquivos ainda **não foram testados** em um servidor. Teste antes de usar com dados reais.

Precisa de um servidor com Docker, um domínio apontando para ele e as portas 80 e 443 abertas.

1. Gere o `.env` (se o servidor não tiver Node: `docker run --rm -v "$PWD":/app -w /app node:24-alpine node scripts/setup.ts`).
2. No `.env`, preencha `DOMINIO=portal.seudominio.com.br` e, se quiser, `PLATAFORMA_IPS` com o seu IP.
3. `docker compose up -d --build`
4. `docker compose exec app node scripts/operador.ts`

Envie os backups para **fora** do servidor: preencha `BACKUP_COPIA_URL` ou `BACKUP_COPIA_PASTA` no `.env`.

## Comandos

| Comando | Para quê |
|---|---|
| `npm test` | Testes de segurança e de telas |
| `npm run typecheck` | Conferir o código |
| `npm run checar` | Procurar chaves, senhas e e-mails |
| `npm run backup` | Backup cifrado (com o banco embutido, pare o servidor antes) |
| `npm run restore -- arquivo` | Restaurar em um banco vazio |
| `npm run retencao` | Descartar dados vencidos |
| `npm run trocar-chave` | Trocar as chaves do `.env` (servidor parado) |

