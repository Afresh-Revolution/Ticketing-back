CREATE TABLE IF NOT EXISTS "EventSurvey" (
  id TEXT PRIMARY KEY,
  "eventId" TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  questions JSONB NOT NULL CHECK (jsonb_typeof(questions) = 'array'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  "createdBy" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "EventSurveyResponse" (
  id TEXT PRIMARY KEY,
  "surveyId" TEXT NOT NULL REFERENCES "EventSurvey"(id) ON DELETE CASCADE,
  "userId" INTEGER NOT NULL,
  answers JSONB NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  "submittedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("surveyId", "userId")
);

CREATE INDEX IF NOT EXISTS event_survey_event_status_idx
  ON "EventSurvey" ("eventId", status);
