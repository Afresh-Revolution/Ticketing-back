BEGIN;
CREATE TABLE IF NOT EXISTS wavi_requests (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL,
 request_key TEXT NOT NULL,conversation_key TEXT NOT NULL,message_hash TEXT NOT NULL,message TEXT,
 status TEXT NOT NULL DEFAULT 'running' CHECK(status IN('running','completed','failed')),
 response JSONB,provider TEXT NOT NULL,models JSONB NOT NULL DEFAULT '[]',
 input_tokens INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0,
 tool_count INTEGER NOT NULL DEFAULT 0,error_code TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),finished_at TIMESTAMPTZ,
 UNIQUE(user_id,request_key)
);
CREATE INDEX IF NOT EXISTS wavi_user_usage_idx ON wavi_requests(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS wavi_usage_idx ON wavi_requests(created_at);
ALTER TABLE wavi_requests DROP CONSTRAINT IF EXISTS wavi_requests_user_id_fkey;
COMMIT;
