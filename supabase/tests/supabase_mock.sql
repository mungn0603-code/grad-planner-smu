-- 순수 Postgres(pgvector/pgvector:pg17)에 Supabase가 기본으로 주는 역할·auth 함수·기본 권한만 흉내 낸다.
-- 빈 DB에서 이 파일 → 마이그레이션 → chatbot_rls_and_rpc.sql 순서로 실행한다 (CI db 작업, pg_rpc_bench.py).
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_auth_admin nologin; exception when duplicate_object then null; end $$;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);

create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

grant usage on schema public, auth to anon, authenticated, service_role, supabase_auth_admin;
grant execute on all functions in schema auth to anon, authenticated, service_role;

-- Supabase 기본값과 같게: public에 새로 만드는 테이블·시퀀스·함수는 API 역할이 쓸 수 있다(행은 RLS가 거른다).
-- 마이그레이션의 revoke가 이 기본값을 실제로 덮는지까지 시험된다.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
