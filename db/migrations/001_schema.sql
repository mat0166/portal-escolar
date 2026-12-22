-- Dinheiro sempre em centavos (inteiro). Exclusão é lógica (excluido_em).

create table configuracoes (
  id boolean primary key default true check (id),
  nome_instituicao text not null default 'Escola Exemplo',
  cnpj text, endereco text, telefone text,
  encarregado text, email_privacidade text,
  multa_bp int not null default 200 check (multa_bp between 0 and 200),       -- máx. 2% (CDC art. 52)
  juros_mes_bp int not null default 100 check (juros_mes_bp between 0 and 100), -- máx. 1% ao mês
  frequencia_minima int not null default 75 check (frequencia_minima between 0 and 100),
  versao_politica text not null default '1.0',
  limite_alunos int not null default 500 check (limite_alunos > 0),
  limite_armazenamento_mb int not null default 2048 check (limite_armazenamento_mb > 0),
  limite_emissoes_dia int not null default 300 check (limite_emissoes_dia >= 0),
  teto_cobranca_centavos int not null default 1000000 check (teto_cobranca_centavos > 0)
);
insert into configuracoes default values;

create table empresas (
  id uuid primary key default gen_random_uuid(),
  razao_social text not null, nome_fantasia text, cnpj text not null,
  email text, telefone text, endereco text, contato_nome text,
  valor_aprendiz_centavos int not null default 0 check (valor_aprendiz_centavos >= 0),
  dia_vencimento int not null default 10 check (dia_vencimento between 1 and 28),
  status text not null default 'ativa' check (status in ('ativa','inativa')),
  gateway_cliente_id text,
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create unique index empresas_cnpj on empresas (cnpj) where excluido_em is null;

create table usuarios (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  email text,
  cpf text,
  papel text not null check (papel in ('admin','secretaria','financeiro','professor','responsavel','aluno','empresa')),
  senha_hash text,
  empresa_id uuid references empresas,
  ativo boolean not null default true,
  falhas int not null default 0,
  bloqueado_ate timestamptz,
  ultimo_login timestamptz,
  criado_em timestamptz not null default now()
);
create unique index usuarios_email on usuarios (lower(email));
create unique index usuarios_cpf on usuarios (cpf);

create table sessoes (
  token_hash text primary key,
  usuario_id uuid not null references usuarios on delete cascade,
  csrf text not null,
  criada_em timestamptz not null default now(),
  usada_em timestamptz not null default now(),
  ip text
);
create table convites (
  token_hash text primary key,
  usuario_id uuid not null references usuarios on delete cascade,
  expira_em timestamptz not null,
  usado_em timestamptz
);

create table responsaveis (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid references usuarios,
  nome text not null, cpf text, email text, telefone text, endereco text,
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create unique index responsaveis_cpf on responsaveis (cpf) where excluido_em is null;

create table alunos (
  id uuid primary key default gen_random_uuid(),
  matricula serial unique,
  usuario_id uuid references usuarios,
  empresa_id uuid references empresas,
  nome text not null, cpf text, rg text, data_nascimento date,
  email text, telefone text, endereco text, observacoes text,
  status text not null default 'pre' check (status in ('pre','ativo','trancado','concluido','desligado')),
  gateway_cliente_id text,
  anonimizado_em timestamptz,
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create unique index alunos_cpf on alunos (cpf) where excluido_em is null;

create table aluno_responsaveis (
  aluno_id uuid not null references alunos,
  responsavel_id uuid not null references responsaveis,
  parentesco text not null default 'Responsável',
  financeiro boolean not null default false,
  primary key (aluno_id, responsavel_id)
);

create table professores (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid references usuarios,
  nome text not null, email text, telefone text, especialidade text,
  status text not null default 'ativo' check (status in ('ativo','inativo')),
  excluido_em timestamptz, criado_em timestamptz not null default now()
);

create table cursos (
  id uuid primary key default gen_random_uuid(),
  nome text not null, descricao text, carga_horaria int,
  mensalidade_centavos int not null default 0 check (mensalidade_centavos >= 0),
  status text not null default 'ativo' check (status in ('ativo','inativo')),
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create table disciplinas (
  id uuid primary key default gen_random_uuid(),
  curso_id uuid not null references cursos,
  nome text not null, carga_horaria int,
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create table turmas (
  id uuid primary key default gen_random_uuid(),
  curso_id uuid not null references cursos,
  nome text not null, turno text, horario text, dias text,
  vagas int check (vagas > 0), inicio date, fim date,
  status text not null default 'aberta' check (status in ('aberta','em_andamento','encerrada')),
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create table turma_disciplinas (
  id uuid primary key default gen_random_uuid(),
  turma_id uuid not null references turmas,
  disciplina_id uuid not null references disciplinas,
  professor_id uuid references professores,
  unique (turma_id, disciplina_id)
);
create table matriculas (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null references alunos,
  turma_id uuid not null references turmas,
  data date not null default current_date,
  desconto_bp int not null default 0 check (desconto_bp between 0 and 10000),
  status text not null default 'ativa' check (status in ('ativa','trancada','concluida','cancelada')),
  unique (aluno_id, turma_id)
);

create table aulas (
  id uuid primary key default gen_random_uuid(),
  turma_disciplina_id uuid not null references turma_disciplinas,
  data date not null,
  tipo text not null default 'normal' check (tipo in ('normal','reposicao')),
  conteudo text not null, observacoes text,
  criada_por uuid, criada_em timestamptz not null default now()
);
create table presencas (
  aula_id uuid not null references aulas,
  aluno_id uuid not null references alunos,
  situacao text not null check (situacao in ('presente','falta','justificada')),
  primary key (aula_id, aluno_id)
);
create table avaliacoes (
  id uuid primary key default gen_random_uuid(),
  turma_disciplina_id uuid not null references turma_disciplinas,
  titulo text not null, data date not null,
  nota_maxima numeric(5,2) not null default 10 check (nota_maxima > 0)
);
create table notas (
  avaliacao_id uuid not null references avaliacoes,
  aluno_id uuid not null references alunos,
  nota numeric(5,2) not null check (nota >= 0),
  primary key (avaliacao_id, aluno_id)
);

create table contratos_aprendizagem (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null references alunos,
  empresa_id uuid not null references empresas,
  inicio date not null, fim date not null,
  jornada text,
  status text not null default 'ativo' check (status in ('ativo','encerrado')),
  desligamento date,
  excluido_em timestamptz, criado_em timestamptz not null default now(),
  check (fim >= inicio)
);

create table comunicados (
  id uuid primary key default gen_random_uuid(),
  titulo text not null, corpo text not null,
  publico text not null default 'todos' check (publico in ('todos','aluno','responsavel','empresa')),
  criado_em timestamptz not null default now()
);

create table arquivos (
  id uuid primary key default gen_random_uuid(),
  nome text not null, mime text not null, tamanho int not null, sha256 text not null,
  enviado_por uuid not null, enviado_em timestamptz not null default now()
);
create table tipos_documento (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique,
  obrigatorio boolean not null default false
);
insert into tipos_documento (nome, obrigatorio) values
  ('Documento de identidade', true), ('CPF', true), ('Comprovante de residência', true),
  ('Declaração escolar', false), ('Boletim / histórico', false), ('Ficha de matrícula', false),
  ('Contrato assinado', false), ('Ata', false), ('Outros', false);

create table documentos (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid references alunos,
  empresa_id uuid references empresas,
  tipo_id uuid not null references tipos_documento,
  arquivo_id uuid not null references arquivos,
  titulo text not null,
  status text not null default 'aprovado' check (status in ('pendente','aprovado','recusado')),
  visivel_portal boolean not null default true,
  enviado_por uuid not null,
  enviado_em timestamptz not null default now(),
  excluido_em timestamptz,
  check (num_nonnulls(aluno_id, empresa_id) = 1)
);

create table modelos_contrato (
  id uuid primary key default gen_random_uuid(),
  nome text not null, corpo text not null,
  excluido_em timestamptz, criado_em timestamptz not null default now()
);
create table contratos (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null references alunos,
  titulo text not null, corpo text not null, sha256 text not null,
  status text not null default 'pendente' check (status in ('pendente','aceito','cancelado')),
  criado_em timestamptz not null default now(),
  aceito_por uuid, aceito_em timestamptz, aceito_ip text, aceito_nome text
);

create table cobrancas (
  id uuid primary key default gen_random_uuid(),
  numero serial unique,
  aluno_id uuid references alunos,
  empresa_id uuid references empresas,
  descricao text not null, competencia text not null check (competencia ~ '^[0-9]{4}-[0-9]{2}$'),
  valor_centavos int not null check (valor_centavos > 0),
  vencimento date not null,
  status text not null default 'aberta' check (status in ('aberta','paga','cancelada')),
  pago_em date, valor_pago_centavos int, forma text,
  gateway_id text unique, link_pagamento text, pix_copia_cola text,
  boleto_arquivo_id uuid references arquivos,
  nfse_numero text,
  cancelado_motivo text,
  criado_por uuid, criado_em timestamptz not null default now(),
  check (num_nonnulls(aluno_id, empresa_id) = 1)
);
-- impede cobrar duas vezes a mesma coisa ao gerar em lote
create unique index cobrancas_unica on cobrancas (coalesce(aluno_id, empresa_id), competencia, descricao) where status <> 'cancelada';
create index cobrancas_venc on cobrancas (status, vencimento);

create table solicitacoes (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null references alunos,
  solicitante_id uuid not null,
  tipo text not null, mensagem text,
  status text not null default 'aberta' check (status in ('aberta','em_analise','concluida','recusada')),
  resposta text,
  criada_em timestamptz not null default now(), respondida_em timestamptz
);

create table pedidos_lgpd (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null references usuarios,
  tipo text not null check (tipo in ('acesso','correcao','exclusao','portabilidade','revogacao')),
  detalhe text,
  status text not null default 'aberto' check (status in ('aberto','concluido','recusado')),
  resposta text,
  prazo date not null default (current_date + 15),
  criado_em timestamptz not null default now(), respondido_em timestamptz
);
create table consentimentos (
  id bigserial primary key,
  usuario_id uuid not null references usuarios,
  finalidade text not null check (finalidade in ('politica','comunicacoes','imagem')),
  concedido boolean not null,
  versao text not null, ip text,
  criado_em timestamptz not null default now()
);

create table auditoria (
  id bigserial primary key,
  em timestamptz not null default clock_timestamp(),
  usuario_id uuid,
  acao text not null, entidade text, entidade_id text,
  detalhe jsonb not null default '{}',
  ip text,
  hash_anterior text not null, hash text not null
);
create table webhook_eventos (
  id text primary key,
  recebido_em timestamptz not null default now()
);
