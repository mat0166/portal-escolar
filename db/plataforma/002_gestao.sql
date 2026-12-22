-- Gestão comercial das escolas: identidade visual, módulos, planos, mensalidades e bloqueio em etapas.
alter table organizacoes
  add column cor_principal text check (cor_principal ~ '^#[0-9a-f]{6}$'),
  add column cor_secundaria text check (cor_secundaria ~ '^#[0-9a-f]{6}$'),
  add column versao int not null default 1,
  add column dominio text unique check (dominio ~ '^[a-z0-9.-]{4,120}$'),
  add column documento text,
  add column modulos text[] not null default '{matriculas,documentos,contratos,financeiro,empresas,pedagogico,comunicados,solicitacoes}',
  add column plano_id uuid,
  add column teste_ate date,
  add column mensalidade_centavos int not null default 0 check (mensalidade_centavos >= 0),
  add column dia_vencimento int not null default 10 check (dia_vencimento between 1 and 28),
  add column aviso_dias int not null default 5 check (aviso_dias >= 1),
  add column consulta_dias int not null default 15 check (consulta_dias >= 1),
  add column suspensao_dias int not null default 30 check (suspensao_dias >= 1),
  add column bloqueio_automatico boolean not null default true,
  add column bloqueio text not null default 'nenhum' check (bloqueio in ('nenhum','aviso','consulta','suspensa')),
  add column suporte_ate timestamptz,
  add column encerrada_em timestamptz,
  add column gateway_cliente_id text;
alter table organizacoes drop constraint organizacoes_status_check;
alter table organizacoes add constraint organizacoes_status_check check (status in ('ativa','suspensa','encerrada'));

create table logos (organizacao_id uuid primary key references organizacoes on delete cascade, mime text not null, dados text not null);
create table planos (
  id uuid primary key default gen_random_uuid(), nome text not null unique, modulos text[] not null,
  limite_alunos int not null check (limite_alunos > 0), limite_mb int not null check (limite_mb > 0),
  mensalidade_centavos int not null default 0 check (mensalidade_centavos >= 0)
);
insert into planos (nome, modulos, limite_alunos, limite_mb) values
  ('Básico', '{matriculas,documentos,financeiro,comunicados}', 200, 2048),
  ('Completo', '{matriculas,documentos,contratos,financeiro,empresas,pedagogico,comunicados,solicitacoes}', 1000, 10240);
create table faturas (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references organizacoes on delete cascade,
  competencia text not null check (competencia ~ '^[0-9]{4}-[0-9]{2}$'),
  valor_centavos int not null check (valor_centavos > 0),
  vencimento date not null,
  status text not null default 'aberta' check (status in ('aberta','paga','cancelada')),
  pago_em date, gateway_id text unique, link_pagamento text,
  criada_em timestamptz not null default now()
);
create unique index faturas_unica on faturas (organizacao_id, competencia) where status <> 'cancelada';
create table avisos_gerais (id bigserial primary key, titulo text not null, corpo text not null, ate date not null, criado_em timestamptz not null default now());
create table segredos (chave text primary key, valor text not null);
create table alertas (id bigserial primary key, em timestamptz not null default now(), tipo text not null, usuario_id uuid, detalhe text, lido boolean not null default false);
create table dispositivos (usuario_id uuid not null references usuarios on delete cascade, token_hash text not null, visto_em timestamptz not null default now(), primary key (usuario_id, token_hash));

do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = '__ORG__' loop
    execute format('alter table %I enable row level security', t.tablename);
  end loop;
end $$;
