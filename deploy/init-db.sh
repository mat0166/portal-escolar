#!/bin/sh
# Cria o usuário do portal SEM superpoderes. Roda só na primeira vez que o banco é criado.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=senha="$PORTAL_DB_PASSWORD" <<'SQL'
create role portal login createrole nosuperuser nobypassrls password :'senha';
grant create on database portal to portal;
SQL
