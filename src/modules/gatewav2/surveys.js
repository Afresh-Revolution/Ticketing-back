import { createId, query } from '../../shared/config/db.js';
import { assertManager, httpError, userIdOf } from './access.js';
import { publicEventDetail } from './discover.js';

const TYPES = new Set(['rating', 'choice', 'text']);

function bounded(value, field, max, required = false) {
  const text = String(value ?? '').trim();
  if ((required && text.length < 2) || text.length > max) throw httpError(400, `${field} is invalid`);
  return text;
}

function normalizeQuestions(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 40) {
    throw httpError(400, 'A survey must have 1 to 40 questions');
  }
  const seen = new Set();
  return input.map((item) => {
    const id = String(item?.id || '');
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(id) || seen.has(id)) throw httpError(400, 'Survey question IDs must be unique');
    seen.add(id);
    const prompt = bounded(item.prompt, 'Question', 500, true);
    const type = String(item.type || '');
    if (!TYPES.has(type)) throw httpError(400, 'Choose rating, choice or text question type');
    const question = { id, prompt, type };
    if (type === 'choice') {
      if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 12) {
        throw httpError(400, 'Choice questions require 2 to 12 options');
      }
      question.options = [...new Set(item.options.map((option) => bounded(option, 'Option', 120, true)))];
      if (question.options.length !== item.options.length) throw httpError(400, 'Choice options must be unique');
    }
    return question;
  });
}

function normalizeAnswers(questions, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Answers must be an object');
  const keys = Object.keys(input);
  if (keys.length !== questions.length || keys.some((key) => !questions.some((question) => question.id === key))) {
    throw httpError(400, 'Provide exactly one answer for every survey question');
  }
  const answers = {};
  for (const question of questions) {
    const answer = input[question.id];
    if (question.type === 'rating') {
      if (!Number.isInteger(answer) || answer < 1 || answer > 5) throw httpError(400, 'Ratings must be whole numbers from 1 to 5');
      answers[question.id] = answer;
    } else if (question.type === 'choice') {
      if (!question.options.includes(answer)) throw httpError(400, 'Select one of the listed survey options');
      answers[question.id] = answer;
    } else {
      answers[question.id] = bounded(answer, 'Text response', 2000);
    }
  }
  return answers;
}

export async function createSurvey(req, eventId, body = {}) {
  await assertManager(req, eventId);
  const title = bounded(body.title, 'Survey title', 160, true);
  const questions = normalizeQuestions(body.questions);
  const status = body.status === 'published' ? 'published' : 'draft';
  const result = await query(
    `INSERT INTO "EventSurvey" (id, "eventId", title, questions, status, "createdBy")
     VALUES ($1,$2,$3,$4::jsonb,$5,$6)
     RETURNING id, "eventId", title, questions, status`,
    [createId(), String(eventId), title, JSON.stringify(questions), status, userIdOf(req)],
  );
  return { survey: result.rows[0] };
}

export async function updateSurvey(req, eventId, surveyId, body = {}) {
  await assertManager(req, eventId);
  const current = (await query(
    `SELECT * FROM "EventSurvey" WHERE id=$1 AND "eventId"=$2 LIMIT 1`,
    [String(surveyId), String(eventId)],
  )).rows[0];
  if (!current) throw httpError(404, 'Survey not found');
  const status = body.status == null ? current.status : String(body.status);
  if (!['draft', 'published', 'closed'].includes(status)) throw httpError(400, 'Survey status is invalid');
  const title = body.title == null ? current.title : bounded(body.title, 'Survey title', 160, true);
  if (body.questions != null) {
    const responses = Number((await query(
      `SELECT COUNT(*)::int AS count FROM "EventSurveyResponse" WHERE "surveyId"=$1`,
      [String(surveyId)],
    )).rows[0].count);
    if (responses > 0) throw httpError(409, 'Questions cannot change after responses have been submitted');
  }
  const questions = body.questions == null ? current.questions : normalizeQuestions(body.questions);
  const result = await query(
    `UPDATE "EventSurvey" SET title=$3, questions=$4::jsonb, status=$5, "updatedAt"=NOW()
     WHERE id=$1 AND "eventId"=$2 RETURNING id, title, questions, status`,
    [String(surveyId), String(eventId), title, JSON.stringify(questions), status],
  );
  return { survey: result.rows[0] };
}

export async function listPublishedSurveys(req, eventId) {
  if (!(await publicEventDetail(eventId))) throw httpError(404, 'Event not found');
  const result = await query(
    `SELECT s.id, s.title, s.questions,
       EXISTS (SELECT 1 FROM "EventSurveyResponse" r WHERE r."surveyId"=s.id AND r."userId"=$2) AS submitted
     FROM "EventSurvey" s WHERE s."eventId"=$1 AND s.status='published'
     ORDER BY s."createdAt"`,
    [String(eventId), userIdOf(req) ?? -1],
  );
  return { surveys: result.rows || [] };
}

export async function submitSurvey(req, eventId, surveyId, body = {}) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to submit event feedback');
  const survey = (await query(
    `SELECT id, questions FROM "EventSurvey" WHERE id=$1 AND "eventId"=$2 AND status='published'`,
    [String(surveyId), String(eventId)],
  )).rows[0];
  if (!survey) throw httpError(404, 'Published survey not found');
  const attended = (await query(
    `SELECT 1 FROM "AttendanceStamp" WHERE "eventId"=$1 AND "userId"=$2 LIMIT 1`,
    [String(eventId), userId],
  )).rows[0];
  if (!attended) throw httpError(403, 'Verified event attendance is required');
  const answers = normalizeAnswers(survey.questions, body.answers);
  const result = await query(
    `INSERT INTO "EventSurveyResponse" (id, "surveyId", "userId", answers)
     VALUES ($1,$2,$3,$4::jsonb)
     ON CONFLICT ("surveyId", "userId") DO NOTHING
     RETURNING id, "submittedAt"`,
    [createId(), survey.id, userId, JSON.stringify(answers)],
  );
  if (result.rows[0]) return { submitted: true, replayed: false };
  return { submitted: true, replayed: true };
}

export async function surveyReport(req, eventId, surveyId) {
  await assertManager(req, eventId);
  const survey = (await query(
    `SELECT id, title, questions FROM "EventSurvey" WHERE id=$1 AND "eventId"=$2`,
    [String(surveyId), String(eventId)],
  )).rows[0];
  if (!survey) throw httpError(404, 'Survey not found');
  const count = Number((await query(
    `SELECT COUNT(*)::int AS count FROM "EventSurveyResponse" WHERE "surveyId"=$1`,
    [survey.id],
  )).rows[0].count);
  const questions = [];
  for (const question of survey.questions) {
    const values = (await query(
      `SELECT answers->>$2 AS value, COUNT(*)::int AS count
       FROM "EventSurveyResponse" WHERE "surveyId"=$1 AND answers ? $2
       GROUP BY answers->>$2 ORDER BY value`,
      [survey.id, question.id],
    )).rows;
    if (question.type === 'text') {
      questions.push({ id: question.id, prompt: question.prompt, type: question.type, responseCount: values.reduce((sum, item) => sum + Number(item.count), 0) });
      continue;
    }
    const counts = Object.fromEntries(values.map((item) => [item.value, Number(item.count)]));
    const ratingAverage = question.type === 'rating' && count
      ? Number((values.reduce((sum, item) => sum + Number(item.value) * Number(item.count), 0) / count).toFixed(2))
      : null;
    questions.push({
      id: question.id,
      prompt: question.prompt,
      type: question.type,
      counts,
      ...(question.type === 'rating' ? { average: ratingAverage } : {}),
    });
  }
  return { survey: { id: survey.id, title: survey.title }, responseCount: count, questions };
}
