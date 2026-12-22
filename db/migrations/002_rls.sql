-- Segunda camada de defesa: mesmo que uma tela tenha um bug, o banco só entrega
-- a cada perfil as linhas que ele pode ver. O app roda as consultas como app_user.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then create role app_user nologin; end if;
end $$;
grant app_user to current_user;
grant usage on schema __ORG__ to app_user;

create function app_uid() returns uuid language sql stable
  as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
create function app_papel() returns text language sql stable
  as $$ select coalesce(current_setting('app.papel', true), '') $$;
create function app_em(variadic p text[]) returns boolean language sql stable
  as $$ select app_papel() = any(p) $$;
create function app_portal() returns boolean language sql stable
  as $$ select app_papel() in ('aluno','responsavel') $$;

-- Funções "security definer" evitam recursão entre políticas.
create function app_alunos() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select id from alunos where usuario_id = app_uid() and excluido_em is null
  union
  select ar.aluno_id from aluno_responsaveis ar join responsaveis r on r.id = ar.responsavel_id
   where r.usuario_id = app_uid() and r.excluido_em is null
$$;
create function app_td_professor() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select td.id from turma_disciplinas td join professores p on p.id = td.professor_id
   where p.usuario_id = app_uid() and p.excluido_em is null
$$;
create function app_alunos_professor() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select m.aluno_id from matriculas m
    join turma_disciplinas td on td.turma_id = m.turma_id
    join professores p on p.id = td.professor_id
   where p.usuario_id = app_uid() and m.status = 'ativa'
$$;
create function app_aulas_professor() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select a.id from aulas a where a.turma_disciplina_id in (select app_td_professor())
$$;
create function app_avaliacoes_professor() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select a.id from avaliacoes a where a.turma_disciplina_id in (select app_td_professor())
$$;
create function app_empresa() returns uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select empresa_id from usuarios where id = app_uid() and papel = 'empresa' and ativo
$$;
create function app_alunos_empresa() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select id from alunos where empresa_id = app_empresa() and excluido_em is null
$$;
create function app_aulas_portal() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select p.aula_id from presencas p join alunos a on a.id = p.aluno_id
   where (app_portal() and p.aluno_id in (select app_alunos())) or (app_em('empresa') and a.empresa_id = app_empresa())
$$;
create function app_arquivos() returns setof uuid language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select d.arquivo_id from documentos d
   where d.excluido_em is null and d.visivel_portal
     and ((app_portal() and d.aluno_id in (select app_alunos())) or d.empresa_id = app_empresa())
  union
  select c.boleto_arquivo_id from cobrancas c
   where c.boleto_arquivo_id is not null and c.status <> 'cancelada'
     and ((app_portal() and c.aluno_id in (select app_alunos())) or c.empresa_id = app_empresa())
$$;
-- Menor de idade não assina contrato sozinho: só o responsável ou o aluno maior.
create function app_pode_aceitar(p_aluno uuid) returns boolean language sql stable security definer set search_path = __ORG__, pg_temp as $$
  select p_aluno in (select app_alunos()) and (
    app_papel() = 'responsavel'
    or exists (select 1 from alunos where id = p_aluno and data_nascimento <= current_date - interval '18 years')
  )
$$;

-- Auditoria encadeada por hash: adulteração ou remoção no meio fica detectável.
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
-- id do primeiro registro adulterado, ou null se a cadeia está íntegra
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

-- RLS ligado em TODAS as tabelas. Políticas valem só para app_user; outros papéis
-- do banco (ex.: anon/authenticated de um provedor) não enxergam nada.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = '__ORG__' loop
    execute format('alter table %I enable row level security', t.tablename);
  end loop;
end $$;

grant select on configuracoes to app_user;
-- os limites do plano não entram: só a plataforma muda
grant update (nome_instituicao, cnpj, endereco, telefone, encarregado, email_privacidade, multa_bp, juros_mes_bp, frequencia_minima, versao_politica) on configuracoes to app_user;
grant select, insert, update on empresas, responsaveis, alunos, professores, cursos, disciplinas,
  turmas, turma_disciplinas, matriculas, aulas, presencas, avaliacoes, notas, contratos_aprendizagem, comunicados,
  tipos_documento, documentos, modelos_contrato, cobrancas, solicitacoes, pedidos_lgpd, aluno_responsaveis to app_user;
grant select, insert on arquivos, consentimentos, contratos to app_user;
grant update (status, aceito_por, aceito_em, aceito_ip, aceito_nome) on contratos to app_user;
grant delete on aluno_responsaveis, turma_disciplinas, presencas, notas, comunicados, tipos_documento to app_user;
grant usage on all sequences in schema __ORG__ to app_user;

create policy ler on configuracoes for select to app_user using (app_papel() <> '');
create policy editar on configuracoes for update to app_user using (app_em('admin'));

create policy ler on alunos for select to app_user using (
  app_em('admin','secretaria','financeiro')
  or (app_portal() and id in (select app_alunos()))
  or (app_em('professor') and id in (select app_alunos_professor()))
  or (app_em('empresa') and id in (select app_alunos_empresa())));
create policy criar on alunos for insert to app_user with check (app_em('admin','secretaria'));
create policy editar on alunos for update to app_user using (app_em('admin','secretaria','financeiro'));

create policy ler on responsaveis for select to app_user using (app_em('admin','secretaria','financeiro') or usuario_id = app_uid());
create policy criar on responsaveis for insert to app_user with check (app_em('admin','secretaria'));
create policy editar on responsaveis for update to app_user using (app_em('admin','secretaria'));

create policy ler on aluno_responsaveis for select to app_user using (app_em('admin','secretaria','financeiro') or (app_portal() and aluno_id in (select app_alunos())));
create policy gerir on aluno_responsaveis for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on professores for select to app_user using (app_em('admin','secretaria') or usuario_id = app_uid());
create policy criar on professores for insert to app_user with check (app_em('admin','secretaria'));
create policy editar on professores for update to app_user using (app_em('admin','secretaria'));

create policy ler on cursos for select to app_user using (app_papel() <> '');
create policy gerir on cursos for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy ler on disciplinas for select to app_user using (app_papel() <> '');
create policy gerir on disciplinas for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy ler on turmas for select to app_user using (app_papel() <> '');
create policy gerir on turmas for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));
create policy ler on turma_disciplinas for select to app_user using (app_papel() <> '');
create policy gerir on turma_disciplinas for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on empresas for select to app_user using (app_em('admin','secretaria','financeiro') or id = app_empresa());
create policy gerir on empresas for all to app_user using (app_em('admin','secretaria','financeiro')) with check (app_em('admin','secretaria','financeiro'));

create policy ler on matriculas for select to app_user using (
  app_em('admin','secretaria','financeiro') or (app_portal() and aluno_id in (select app_alunos()))
  or (app_em('professor') and aluno_id in (select app_alunos_professor())));
create policy gerir on matriculas for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on aulas for select to app_user using (
  app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor()))
  or id in (select app_aulas_portal()));
create policy gerir on aulas for all to app_user
  using (app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor())))
  with check (app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor())));

create policy ler on presencas for select to app_user using (
  app_em('admin','secretaria') or (app_em('professor') and aula_id in (select app_aulas_professor()))
  or (app_portal() and aluno_id in (select app_alunos()))
  or (app_em('empresa') and aluno_id in (select app_alunos_empresa())));
create policy gerir on presencas for all to app_user
  using (app_em('admin','secretaria') or (app_em('professor') and aula_id in (select app_aulas_professor())))
  with check (app_em('admin','secretaria') or (app_em('professor') and aula_id in (select app_aulas_professor())));

create policy ler on avaliacoes for select to app_user using (
  app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor())) or app_portal());
create policy gerir on avaliacoes for all to app_user
  using (app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor())))
  with check (app_em('admin','secretaria') or (app_em('professor') and turma_disciplina_id in (select app_td_professor())));

create policy ler on notas for select to app_user using (
  app_em('admin','secretaria') or (app_em('professor') and avaliacao_id in (select app_avaliacoes_professor()))
  or (app_portal() and aluno_id in (select app_alunos())));
create policy gerir on notas for all to app_user
  using (app_em('admin','secretaria') or (app_em('professor') and avaliacao_id in (select app_avaliacoes_professor())))
  with check (app_em('admin','secretaria') or (app_em('professor') and avaliacao_id in (select app_avaliacoes_professor())));

create policy ler on contratos_aprendizagem for select to app_user using (
  app_em('admin','secretaria','financeiro') or (app_portal() and aluno_id in (select app_alunos()))
  or (app_em('empresa') and empresa_id = app_empresa()));
create policy gerir on contratos_aprendizagem for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on comunicados for select to app_user using (app_em('admin','secretaria') or publico in ('todos', app_papel()));
create policy gerir on comunicados for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on arquivos for select to app_user using (
  app_em('admin','secretaria') or enviado_por = app_uid()
  or (app_em('financeiro') and id in (select boleto_arquivo_id from cobrancas))
  or id in (select app_arquivos()));
create policy criar on arquivos for insert to app_user with check (enviado_por = app_uid() and not app_em('professor','empresa'));

create policy ler on tipos_documento for select to app_user using (app_papel() <> '');
create policy gerir on tipos_documento for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on documentos for select to app_user using (
  app_em('admin','secretaria')
  or (excluido_em is null and visivel_portal and ((app_portal() and aluno_id in (select app_alunos())) or empresa_id = app_empresa())));
create policy criar on documentos for insert to app_user with check (
  app_em('admin','secretaria')
  or (app_portal() and aluno_id in (select app_alunos()) and status = 'pendente' and visivel_portal and enviado_por = app_uid()));
create policy editar on documentos for update to app_user using (app_em('admin','secretaria'));

create policy gerir on modelos_contrato for all to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria'));

create policy ler on contratos for select to app_user using (app_em('admin','secretaria') or (app_portal() and aluno_id in (select app_alunos())));
create policy criar on contratos for insert to app_user with check (app_em('admin','secretaria'));
create policy cancelar on contratos for update to app_user using (app_em('admin','secretaria')) with check (app_em('admin','secretaria') and status = 'cancelado');
create policy aceitar on contratos for update to app_user
  using (status = 'pendente' and app_pode_aceitar(aluno_id))
  with check (status = 'aceito' and aceito_por = app_uid() and app_pode_aceitar(aluno_id));

create policy ler on cobrancas for select to app_user using (
  app_em('admin','secretaria','financeiro') or (app_portal() and aluno_id in (select app_alunos()))
  or (app_em('empresa') and empresa_id = app_empresa()));
create policy criar on cobrancas for insert to app_user with check (app_em('admin','secretaria','financeiro'));
create policy editar on cobrancas for update to app_user using (app_em('admin','secretaria','financeiro'));

create policy ler on solicitacoes for select to app_user using (app_em('admin','secretaria') or (app_portal() and aluno_id in (select app_alunos())));
create policy criar on solicitacoes for insert to app_user with check (
  app_portal() and aluno_id in (select app_alunos()) and solicitante_id = app_uid() and status = 'aberta');
create policy editar on solicitacoes for update to app_user using (app_em('admin','secretaria'));

create policy ler on pedidos_lgpd for select to app_user using (app_em('admin','secretaria') or usuario_id = app_uid());
create policy criar on pedidos_lgpd for insert to app_user with check (usuario_id = app_uid() and status = 'aberto');
create policy editar on pedidos_lgpd for update to app_user using (app_em('admin','secretaria'));

create policy ler on consentimentos for select to app_user using (app_em('admin') or usuario_id = app_uid());
create policy criar on consentimentos for insert to app_user with check (usuario_id = app_uid());

-- limites do plano: protegem a hospedagem de crescer (e custar) sem controle
create function limite_alunos() returns trigger language plpgsql security definer set search_path = __ORG__, pg_temp as $$
begin
  if current_setting('app.restaurando', true) is distinct from 'on'
     and (select count(*) from alunos where excluido_em is null) >= (select limite_alunos from configuracoes) then
    raise exception 'limite de alunos' using errcode = 'JAU01';
  end if;
  return new;
end $$;
create trigger alunos_limite before insert on alunos for each row execute function limite_alunos();
create function limite_armazenamento() returns trigger language plpgsql security definer set search_path = __ORG__, pg_temp as $$
begin
  if current_setting('app.restaurando', true) is distinct from 'on'
     and (select coalesce(sum(tamanho), 0) from arquivos) + new.tamanho > (select limite_armazenamento_mb from configuracoes)::bigint * 1048576 then
    raise exception 'limite de armazenamento' using errcode = 'JAU02';
  end if;
  return new;
end $$;
create trigger arquivos_limite before insert on arquivos for each row execute function limite_armazenamento();

revoke all on all functions in schema __ORG__ from public;
grant execute on all functions in schema __ORG__ to app_user;
