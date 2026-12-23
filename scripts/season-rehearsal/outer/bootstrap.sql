-- Roles, schemas and settings a Supabase project has before the public schema exists.
-- Read from production 22/12 (pg_roles, pg_db_role_setting, pg_extension); no player data.
-- Runs as the superuser supabase_admin. `postgres` is an ordinary owner role, as in production,
-- so a missing privilege shows up here too.
CREATE ROLE postgres LOGIN CREATEDB CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE dashboard_user NOLOGIN;
CREATE ROLE codex_readonly NOLOGIN;
CREATE ROLE cz_monitor NOLOGIN NOINHERIT;
CREATE ROLE cz_direct NOLOGIN NOINHERIT;
CREATE ROLE supabase_auth_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_storage_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_realtime_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_read_only_user NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
GRANT anon, authenticated, service_role, authenticator, codex_readonly, cz_monitor, cz_direct TO postgres;
GRANT pg_monitor, pg_read_all_data, pg_signal_backend TO postgres;
ALTER DATABASE postgres OWNER TO postgres;

-- supautils and safeupdate are not in this image (docs: known gaps).
ALTER ROLE anon SET statement_timeout = '3s';
ALTER ROLE authenticated SET statement_timeout = '8s';
ALTER ROLE service_role SET statement_timeout = '60s';
ALTER ROLE authenticator SET statement_timeout = '8s';
ALTER ROLE authenticator SET lock_timeout = '8s';
ALTER ROLE postgres SET search_path = "$user", public, extensions;
ALTER ROLE supabase_admin SET search_path = "$user", public, auth, extensions;

CREATE SCHEMA extensions AUTHORIZATION postgres;
GRANT USAGE ON SCHEMA extensions TO PUBLIC;
CREATE EXTENSION btree_gist WITH SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION pg_stat_statements WITH SCHEMA extensions;

CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(),
  last_sign_in_at timestamptz, email_confirmed_at timestamptz,
  raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}');
GRANT SELECT, REFERENCES ON auth.users TO postgres;
GRANT ALL ON auth.users TO service_role;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
       nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt() ->> 'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt() ->> 'role' $$;

-- The mark every later script asks for. Production has no such schema.
CREATE SCHEMA rehearsal;
GRANT USAGE ON SCHEMA rehearsal TO postgres;
CREATE TABLE rehearsal.marker (this_is_the_copy boolean PRIMARY KEY CHECK (this_is_the_copy));
INSERT INTO rehearsal.marker VALUES (true);
