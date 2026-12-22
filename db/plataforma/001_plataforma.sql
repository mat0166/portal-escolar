-- Esquema da plataforma: só quem administra o serviço. Não guarda nenhum dado de aluno.
create table configuracoes (
  id boolean primary key default true check (id),
  nome_instituicao text not null default 'Plataforma',
  versao_politica text not null default '1.0'
);
insert into configuracoes default values;

create table usuarios (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  email text,
  cpf text,
  papel text not null check (papel = 'operador'),
  senha_hash text,
  empresa_id uuid,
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

create table organizacoes (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$'),
  nome text not null,
  status text not null default 'ativa' check (status in ('ativa','suspensa')),
  contato_nome text, contato_email text,
  asaas_chave text,               -- cifrada; a chave que decifra fica só no .env
  asaas_ambiente text not null default 'sandbox' check (asaas_ambiente in ('sandbox','producao')),
  asaas_webhook_hash text,
  criada_em timestamptz not null default now()
);

create function app_uid() returns uuid language sql stable
  as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;

create function auditar(p_acao text, p_entidade text, p_entidade_id text, p_detalhe jsonb, p_ip text, p_usuario uuid)
returns void language plpgsql security definer set search_path = __ORG__, pg_temp as $$
declare ant text; novo_em timestamptz := clock_timestamp(); uid uuid := coalesce(app_uid(), p_usuario);
begin
  perform pg_advisory_xact_lock(871001);
  select hash into ant from auditoria order by id desc limit 1;
  ant := coalesce(ant, '');
  insert into auditoria (em, usuario_id, acao, entidade, entidade_id, detalhe, ip, hash_anterior, hash)
  values (novo_em, uid, p_acao, p_entidade, p_entidade_id, coalesce(p_detalhe, '{}'), p_ip, ant,
    encode(sha256(convert_to(ant || '|' || extract(epoch from novo_em)::text || '|' || coalesce(uid::text,'') || '|' || p_acao || '|' ||
      coalesce(p_entidade,'') || '|' || coalesce(p_entidade_id,'') || '|' || coalesce(p_detalhe,'{}')::text, 'UTF8')), 'hex'));
end $$;
create function auditoria_integra() returns bigint language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select id from (
    select id, hash, hash_anterior, lag(hash) over (order by id) as esperado,
      encode(sha256(convert_to(hash_anterior || '|' || extract(epoch from em)::text || '|' || coalesce(usuario_id::text,'') || '|' || acao || '|' ||
        coalesce(entidade,'') || '|' || coalesce(entidade_id,'') || '|' || detalhe::text, 'UTF8')), 'hex') as recalculado
    from auditoria) x
  where hash <> recalculado or (esperado is not null and hash_anterior <> esperado)
  order by id limit 1
$$;
create function auditoria_imutavel() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.retencao', true) = 'on' then return old; end if;
  raise exception 'A trilha de auditoria não pode ser alterada';
end $$;
create trigger auditoria_so_inclusao before update or delete on auditoria for each row execute function auditoria_imutavel();

do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = '__ORG__' loop
    execute format('alter table %I enable row level security', t.tablename);
  end loop;
end $$;
revoke all on all functions in schema __ORG__ from public;
