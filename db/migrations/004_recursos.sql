-- Importação, automações, acordos, histórico escolar, alertas e campos extras.
alter table configuracoes
  add column geracao_mensalidades text not null default 'desligada' check (geracao_mensalidades in ('desligada','conferir','automatica')),
  add column dia_geracao int not null default 1 check (dia_geracao between 1 and 28),
  add column dia_vencimento int not null default 10 check (dia_vencimento between 1 and 28),
  add column lembretes boolean not null default false,
  add column dias_antes int not null default 3 check (dias_antes between 0 and 30),
  add column dias_depois int not null default 5 check (dias_depois between 1 and 60),
  add column avisar_documentos boolean not null default false,
  add column avisar_contratos boolean not null default false,
  add column relatorio_mensal boolean not null default false,
  add column modelo_matricula_id uuid,
  add column limite_mensagens_dia int not null default 200 check (limite_mensagens_dia between 0 and 10000),
  add column canal_email boolean not null default false,
  add column canal_whatsapp boolean not null default false,
  add column nfse jsonb not null default '{}',
  add column campos_extras jsonb not null default '[]';
grant update (geracao_mensalidades, dia_geracao, dia_vencimento, lembretes, dias_antes, dias_depois, avisar_documentos, avisar_contratos,
  relatorio_mensal, modelo_matricula_id, limite_mensagens_dia, nfse, campos_extras) on configuracoes to app_user;

alter table alunos add column extras jsonb not null default '{}', add column importacao_id uuid;
alter table responsaveis add column importacao_id uuid;
alter table empresas add column importacao_id uuid;
alter table professores add column importacao_id uuid;
alter table cursos add column importacao_id uuid;
alter table turmas add column importacao_id uuid;
alter table matriculas add column importacao_id uuid;

alter table cobrancas drop constraint cobrancas_status_check;
alter table cobrancas add constraint cobrancas_status_check check (status in ('rascunho','aberta','paga','cancelada','renegociada'));
alter table cobrancas add column desconto_centavos int not null default 0 check (desconto_centavos >= 0),
  add column desconto_motivo text, add column acordo_id uuid, add column importacao_id uuid;
-- rascunhos (mensalidades ainda não conferidas) não aparecem para famílias nem empresas
drop policy ler on cobrancas;
create policy ler on cobrancas for select to app_user using (
  app_em('admin','secretaria','financeiro') or (status <> 'rascunho' and (
    (app_portal() and aluno_id in (select app_alunos())) or (app_em('empresa') and empresa_id = app_empresa()))));

create table acordos (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid references alunos, empresa_id uuid references empresas,
  valor_original_centavos int not null, valor_acordo_centavos int not null, parcelas int not null,
  criado_por uuid, criado_em timestamptz not null default now(),
  check (num_nonnulls(aluno_id, empresa_id) = 1)
);
create table historico_escolar (
  id uuid primary key default gen_random_uuid(),
  aluno_id uuid not null references alunos,
  periodo text not null, curso text, disciplina text not null,
  nota numeric(5,2), frequencia int check (frequencia between 0 and 100),
  importacao_id uuid,
  unique (aluno_id, periodo, disciplina)
);
create table importacoes (
  id uuid primary key default gen_random_uuid(),
  tipo text not null, arquivo text not null,
  status text not null default 'analise' check (status in ('analise','executando','concluida','desfeita')),
  cabecalho jsonb not null default '[]', linhas jsonb, mapa jsonb not null default '{}',
  total int not null default 0, processadas int not null default 0, criados int not null default 0,
  atualizados int not null default 0, ignorados int not null default 0,
  antes jsonb not null default '[]',
  criado_por uuid not null, criado_em timestamptz not null default now()
);
create table fila_documentos (
  id uuid primary key default gen_random_uuid(),
  arquivo_id uuid not null references arquivos,
  nome_original text not null,
  aluno_sugerido uuid, tipo_sugerido uuid,
  enviado_por uuid not null, enviado_em timestamptz not null default now()
);
create table mensagens (
  id uuid primary key default gen_random_uuid(),
  canal text not null check (canal in ('email','whatsapp')),
  destino text not null, nome text, assunto text not null, corpo text not null,
  referencia text not null,
  status text not null default 'pendente' check (status in ('pendente','enviada','falhou')),
  tentativas int not null default 0, erro text,
  criada_em timestamptz not null default now(), enviada_em timestamptz,
  unique (canal, referencia)  -- nada é enviado em dobro
);
create table automacoes (
  id bigserial primary key, em timestamptz not null default now(),
  chave text unique, nome text not null, ok boolean not null, detalhe text
);
create table segredos (chave text primary key, valor text not null);
create table alertas (id bigserial primary key, em timestamptz not null default now(), tipo text not null, usuario_id uuid, detalhe text, lido boolean not null default false);
create table dispositivos (usuario_id uuid not null references usuarios on delete cascade, token_hash text not null, visto_em timestamptz not null default now(), primary key (usuario_id, token_hash));

do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = '__ORG__' loop
    execute format('alter table %I enable row level security', t.tablename);
  end loop;
end $$;

grant select, insert, update on acordos, historico_escolar, importacoes, fila_documentos to app_user;
grant delete on fila_documentos to app_user;
grant select on mensagens, automacoes to app_user;
grant select, update on alertas to app_user;
grant usage on all sequences in schema __ORG__ to app_user;

create policy gerir on acordos for all to app_user using (app_em('admin','secretaria','financeiro')) with check (app_em('admin','secretaria','financeiro'));
create policy ler on historico_escolar for select to app_user using (app_em('admin','secretaria') or (app_portal() and aluno_id in (select app_alunos())));
create policy gerir on historico_escolar for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy gerir on importacoes for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy gerir on fila_documentos for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy ler on mensagens for select to app_user using (app_em('admin','secretaria'));
create policy ler on automacoes for select to app_user using (app_em('admin','secretaria'));
create policy ler on alertas for select to app_user using (app_em('admin'));
create policy editar on alertas for update to app_user using (app_em('admin'));
