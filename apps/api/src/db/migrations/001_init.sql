-- Run as the database owner (superuser in dev/compose). The app connects as app_user,
-- which does not own any table, so row-level security always applies to it.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user LOGIN PASSWORD 'app_user' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

-- The current user for this transaction. Empty when not set, so policies match nothing.
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  live_version_id uuid,
  latest_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (id, user_id)
);
CREATE INDEX documents_user_idx ON documents(user_id);

CREATE TABLE document_versions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_no int NOT NULL,
  filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes int NOT NULL,
  file_bytes bytea NOT NULL,
  -- queued -> processing -> ready | failed ; replaced = finished after a newer upload
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'ready', 'failed', 'replaced')),
  error text,
  attempts int NOT NULL DEFAULT 0,
  lease_until timestamptz,
  page_count int,
  notices jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (id, user_id),
  UNIQUE (document_id, version_no),
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE
);
CREATE INDEX document_versions_queue_idx ON document_versions(status, lease_until);

ALTER TABLE documents
  ADD CONSTRAINT documents_live_fk FOREIGN KEY (live_version_id, user_id)
    REFERENCES document_versions(id, user_id) ON DELETE SET NULL (live_version_id),
  ADD CONSTRAINT documents_latest_fk FOREIGN KEY (latest_version_id, user_id)
    REFERENCES document_versions(id, user_id) ON DELETE SET NULL (latest_version_id);

CREATE TABLE chunks (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  ord int NOT NULL,
  label text NOT NULL,        -- "Doc name > Section heading" ; never part of a quote
  body text NOT NULL,         -- the text quotes are checked against
  kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'table')),
  page_start int,
  page_end int,
  embedding vector(768),
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', label || ' ' || body)) STORED,
  FOREIGN KEY (version_id, user_id) REFERENCES document_versions(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE
);
CREATE INDEX chunks_version_idx ON chunks(version_id, ord);
CREATE INDEX chunks_user_idx ON chunks(user_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin(tsv);

CREATE TABLE chats (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New chat',
  -- NULL means "all documents"
  document_ids uuid[],
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (id, user_id)
);
CREATE INDEX chats_user_idx ON chats(user_id);

CREATE TABLE messages (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  chat_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  -- user: {"text": "..."} ; assistant: AnswerContent (see docs/api.md)
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (id, user_id),
  FOREIGN KEY (chat_id, user_id) REFERENCES chats(id, user_id) ON DELETE CASCADE
);
CREATE INDEX messages_chat_idx ON messages(chat_id, created_at);

-- Every document version shown to the AI for an answer (not only the cited ones).
-- NO ACTION on version delete: deleting code must first blank the answers, which makes
-- a concurrent save-vs-delete race fail loudly instead of keeping deleted content.
CREATE TABLE message_sources (
  message_id uuid NOT NULL,
  version_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (message_id, version_id),
  FOREIGN KEY (message_id, user_id) REFERENCES messages(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (version_id, user_id) REFERENCES document_versions(id, user_id)
);
CREATE INDEX message_sources_version_idx ON message_sources(version_id);

CREATE TABLE usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL DEFAULT current_date,
  questions int NOT NULL DEFAULT 0,
  uploads int NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Global daily counter (not per user). Only reachable through SECURITY DEFINER functions.
CREATE TABLE global_usage (
  day date PRIMARY KEY DEFAULT current_date,
  ai_calls int NOT NULL DEFAULT 0,
  signups int NOT NULL DEFAULT 0
);

CREATE TABLE login_attempts (
  key text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_idx ON login_attempts(key, at);

-- Row-level security ------------------------------------------------------

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_self ON users USING (id = app_current_user_id()) WITH CHECK (id = app_current_user_id());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sessions', 'documents', 'document_versions', 'chunks', 'chats',
                           'messages', 'message_sources', 'usage']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id())',
                   t || '_owner', t);
  END LOOP;
END $$;

ALTER TABLE global_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE global_usage FORCE ROW LEVEL SECURITY;
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY;
-- no policies: app_user can't touch these directly

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, documents, document_versions, chunks,
  chats, messages, message_sources, usage TO app_user;
GRANT USAGE, SELECT ON SEQUENCE chunks_id_seq TO app_user;

-- Functions that must run before a user is known (sign-up, sign-in, session lookup)
-- or across users (the job queue). They return only what they must.

CREATE OR REPLACE FUNCTION auth_create_user(p_email text, p_hash text, p_daily_signup_cap int)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_count int;
BEGIN
  INSERT INTO global_usage(day, signups) VALUES (current_date, 1)
  ON CONFLICT (day) DO UPDATE SET signups = global_usage.signups + 1
  RETURNING signups INTO v_count;
  IF v_count > p_daily_signup_cap THEN
    RAISE EXCEPTION 'signup_cap' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO users(email, password_hash) VALUES (p_email, p_hash)
  ON CONFLICT (email) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id; -- NULL when the email is taken
END $$;

CREATE OR REPLACE FUNCTION auth_find_user(p_email text)
RETURNS TABLE(id uuid, password_hash text) LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT id, password_hash FROM users WHERE email = p_email
$$;

CREATE OR REPLACE FUNCTION auth_create_session(p_user uuid, p_token_hash text, p_expires timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (p_token_hash, p_user, p_expires)
$$;

CREATE OR REPLACE FUNCTION auth_session_user(p_token_hash text)
RETURNS TABLE(user_id uuid, email text) LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT s.user_id, u.email::text FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.expires_at > now()
$$;

CREATE OR REPLACE FUNCTION auth_delete_session(p_token_hash text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM sessions WHERE token_hash = p_token_hash
$$;

-- Returns true when the attempt is allowed. Records it either way.
CREATE OR REPLACE FUNCTION auth_login_attempt(p_key text, p_max int, p_window interval)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  DELETE FROM login_attempts WHERE at < now() - p_window;
  SELECT count(*) INTO v_n FROM login_attempts WHERE key = p_key;
  INSERT INTO login_attempts(key) VALUES (p_key);
  RETURN v_n < p_max;
END $$;

-- Global AI spending cap. Returns true when the call is allowed.
CREATE OR REPLACE FUNCTION usage_global_ai_call(p_cap int)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  INSERT INTO global_usage(day, ai_calls) VALUES (current_date, 1)
  ON CONFLICT (day) DO UPDATE SET ai_calls = global_usage.ai_calls + 1
  RETURNING ai_calls INTO v_n;
  RETURN v_n <= p_cap;
END $$;

-- Job queue: claim one job in a short transaction. Gives back the job's user so the
-- worker can then run as that user. Jobs past 3 attempts are marked failed.
CREATE OR REPLACE FUNCTION jobs_claim(p_lease interval)
RETURNS TABLE(version_id uuid, user_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE document_versions SET status = 'failed', error = 'Processing failed after 3 attempts.', lease_until = NULL
  WHERE status = 'processing' AND lease_until < now() AND attempts >= 3;

  RETURN QUERY
  UPDATE document_versions v SET status = 'processing', attempts = v.attempts + 1,
         lease_until = now() + p_lease
  WHERE v.id = (
    SELECT d.id FROM document_versions d
    WHERE d.status = 'queued' OR (d.status = 'processing' AND d.lease_until < now() AND d.attempts < 3)
    ORDER BY d.created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING v.id, v.user_id;
END $$;

REVOKE ALL ON FUNCTION auth_create_user, auth_find_user, auth_create_session, auth_session_user,
  auth_delete_session, auth_login_attempt, usage_global_ai_call, jobs_claim FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_create_user, auth_find_user, auth_create_session, auth_session_user,
  auth_delete_session, auth_login_attempt, usage_global_ai_call, jobs_claim TO app_user;
GRANT EXECUTE ON FUNCTION app_current_user_id TO app_user;
