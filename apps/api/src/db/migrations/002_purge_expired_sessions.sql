-- Expired sessions are never used again (auth_session_user checks expires_at), so remove
-- them whenever a new session starts instead of letting the table grow forever.

CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

CREATE OR REPLACE FUNCTION auth_create_session(p_user uuid, p_token_hash text, p_expires timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM sessions WHERE expires_at <= now();
  INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (p_token_hash, p_user, p_expires);
$$;

-- CREATE OR REPLACE keeps the existing privileges; restated so they are plain to see.
REVOKE ALL ON FUNCTION auth_create_session FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_create_session TO app_user;
