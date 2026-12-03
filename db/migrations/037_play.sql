BEGIN;
CREATE TABLE IF NOT EXISTS play_quizzes (
 id TEXT PRIMARY KEY,event_id TEXT,owner_id TEXT NOT NULL,
 title TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'quiz',status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN('draft','published','closed')),
 config JSONB NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS play_event_idx ON play_quizzes(event_id,status);
CREATE TABLE IF NOT EXISTS play_attempts (
 id TEXT PRIMARY KEY,quiz_id TEXT NOT NULL REFERENCES play_quizzes(id) ON DELETE CASCADE,user_id TEXT NOT NULL,
 request_key TEXT NOT NULL,revision INTEGER NOT NULL,snapshot JSONB NOT NULL,started_at TIMESTAMPTZ NOT NULL DEFAULT now(),expires_at TIMESTAMPTZ NOT NULL,
 submitted_at TIMESTAMPTZ,answers JSONB,score INTEGER,max_score INTEGER,passed BOOLEAN,result JSONB,
 UNIQUE(quiz_id,user_id,request_key)
);
CREATE INDEX IF NOT EXISTS play_user_attempts_idx ON play_attempts(quiz_id,user_id);
CREATE TABLE IF NOT EXISTS play_rewards (
 id TEXT PRIMARY KEY,quiz_id TEXT NOT NULL REFERENCES play_quizzes(id) ON DELETE CASCADE,kind TEXT NOT NULL,title TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity>0),claimed INTEGER NOT NULL DEFAULT 0 CHECK(claimed>=0 AND claimed<=quantity),
 unit_cost_minor BIGINT NOT NULL CHECK(unit_cost_minor>=0),budget_minor BIGINT NOT NULL CHECK(budget_minor>=0),spent_minor BIGINT NOT NULL DEFAULT 0 CHECK(spent_minor>=0 AND spent_minor<=budget_minor),
 expires_at TIMESTAMPTZ NOT NULL,terms TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT false,fulfillment_data JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS play_reward_claims (
 id TEXT PRIMARY KEY,reward_id TEXT NOT NULL REFERENCES play_rewards(id),user_id TEXT NOT NULL,
 attempt_id TEXT NOT NULL REFERENCES play_attempts(id),status TEXT NOT NULL DEFAULT 'allocated' CHECK(status IN('allocated','fulfilled','cancelled')),
 fulfillment_reference TEXT,fulfilled_by TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),fulfilled_at TIMESTAMPTZ,
 UNIQUE(reward_id,user_id)
);
CREATE TABLE IF NOT EXISTS play_audit (
 id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,quiz_id TEXT,action TEXT NOT NULL,details JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE play_quizzes DROP CONSTRAINT IF EXISTS play_quizzes_owner_id_fkey;
ALTER TABLE play_attempts DROP CONSTRAINT IF EXISTS play_attempts_user_id_fkey;
ALTER TABLE play_reward_claims DROP CONSTRAINT IF EXISTS play_reward_claims_user_id_fkey;
COMMIT;
