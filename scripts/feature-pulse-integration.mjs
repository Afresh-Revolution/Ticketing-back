import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import router from '../src/modules/gatewav2/routes.js';

const rollback = new Error('ROLLBACK_TEST');
async function invoke(path, method, req) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route;
  let finish;
  let timer;
  const completed = new Promise((resolve) => { finish = resolve; });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    set() { return this; },
    json(body) { this.body = body; finish(); return this; },
  };
  await route.stack.at(-1).handle(req, res, (error) => { throw error; });
  await Promise.race([completed, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Pulse route timed out: ${method} ${path}`)), 10000);
  })]);
  clearTimeout(timer);
  return res;
}

try {
  await transaction(async () => {
    const user = (await query('SELECT id FROM "User" LIMIT 1')).rows[0];
    const event = (await query('SELECT id FROM "Event" LIMIT 1')).rows[0];
    assert.ok(user && event, 'Pulse integration needs an existing user and event');
    const eventId = String(event.id);
    await query(`UPDATE "Event" SET title=$2,date=CURRENT_DATE+30,"endDate"=NULL,"isPublished"=true,
                 "listingStatus"='published',"isRecurring"=false WHERE id=$1`,
      [eventId, `Pulse integration ${randomUUID()}`]);
    const manager = { userId: user.id, userRole: 'superadmin', params: { id: eventId } };
    const announcement = await invoke('/events/:id/pulse/announcements', 'post', {
      ...manager,
      body: { title: 'Gate update', body: 'Use the east entrance.', kind: 'logistics' },
    });
    assert.equal(announcement.statusCode, 201, JSON.stringify(announcement.body));
    const submitted = await invoke('/events/:id/pulse/questions', 'post', {
      ...manager,
      body: { body: 'Where is the accessible entrance?' },
    });
    assert.equal(submitted.statusCode, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.status, 'pending');
    const pending = await invoke('/events/:id/pulse', 'get', manager);
    assert.equal(pending.body.canManage, true);
    const pendingQuestion = pending.body.questions.find((question) => question.id === submitted.body.id);
    assert.equal(pendingQuestion.status, 'pending');
    assert.equal(pendingQuestion.body, 'Where is the accessible entrance?');
    assert.equal(pending.body.announcements[0].id, announcement.body.id);
    const poll = await invoke('/events/:id/pulse/polls', 'post', {
      ...manager,
      body: { question: 'Which day is best?', options: ['Friday', 'Saturday'] },
    });
    assert.equal(poll.statusCode, 201, JSON.stringify(poll.body));
    const moderated = await invoke('/events/:id/pulse/questions/:questionId/moderation', 'post', {
      ...manager,
      params: { id: eventId, questionId: submitted.body.id },
      body: { status: 'approved' },
    });
    assert.equal(moderated.body.status, 'approved');
    const approved = await invoke('/events/:id/pulse', 'get', manager);
    assert.equal(approved.body.questions.find((question) => question.id === submitted.body.id).status, 'approved');
    const publicRequest = { userId: user.id, params: { id: eventId } };
    const initialPoll = (await invoke('/events/:id/pulse', 'get', publicRequest)).body.polls.find((row) => row.id === poll.body.id);
    assert.equal(initialPoll.options.reduce((total, option) => total + option.votes, 0), 0);
    const firstOption = initialPoll.options[0];
    const secondOption = initialPoll.options[1];
    await invoke('/events/:id/pulse/polls/:pollId/vote', 'post', {
      ...publicRequest, params: { id: eventId, pollId: poll.body.id }, body: { optionId: firstOption.id },
    });
    await invoke('/events/:id/pulse/polls/:pollId/vote', 'post', {
      ...publicRequest, params: { id: eventId, pollId: poll.body.id }, body: { optionId: secondOption.id },
    });
    const votedPoll = (await invoke('/events/:id/pulse', 'get', publicRequest)).body.polls.find((row) => row.id === poll.body.id);
    assert.equal(votedPoll.options[0].votes, 0);
    assert.equal(votedPoll.options[1].votes, 1);
    assert.equal(votedPoll.options[1].hasVoted, true);
    const vote = await invoke('/events/:id/pulse/questions/:questionId/vote', 'post', {
      ...publicRequest, params: { id: eventId, questionId: submitted.body.id },
    });
    assert.equal(vote.body.voted, true);
    await invoke('/events/:id/pulse/questions/:questionId/vote', 'post', {
      ...publicRequest, params: { id: eventId, questionId: submitted.body.id },
    });
    let feed = await invoke('/events/:id/pulse', 'get', publicRequest);
    let questionRow = feed.body.questions.find((question) => question.id === submitted.body.id);
    assert.equal(questionRow.votes, 1);
    assert.equal(questionRow.hasVoted, true);
    const unvote = await invoke('/events/:id/pulse/questions/:questionId/vote', 'delete', {
      ...publicRequest, params: { id: eventId, questionId: submitted.body.id },
    });
    assert.equal(unvote.body.voted, false, JSON.stringify(unvote.body));
    const remainingVotes = await query('SELECT count(*)::int AS count FROM event_pulse_question_votes WHERE question_id=$1', [submitted.body.id]);
    assert.equal(remainingVotes.rows[0].count, 0, JSON.stringify(remainingVotes.rows[0]));
    feed = await invoke('/events/:id/pulse', 'get', publicRequest);
    questionRow = feed.body.questions.find((question) => question.id === submitted.body.id);
    assert.equal(questionRow.votes, 0, JSON.stringify(questionRow));
    assert.equal(questionRow.hasVoted, false);
    const unauthorized = await invoke('/events/:id/pulse/announcements', 'post', {
      userId: 99999999, params: { id: eventId },
      body: { title: 'No access', body: 'This must not publish.', kind: 'update' },
    });
    assert.equal(unauthorized.statusCode, 403);
    await invoke('/events/:id/pulse/announcements/:announcementId/archive', 'post', {
      ...manager, params: { id: eventId, announcementId: announcement.body.id },
    });
    await invoke('/events/:id/pulse/polls/:pollId/close', 'post', {
      ...manager, params: { id: eventId, pollId: poll.body.id },
    });
    feed = await invoke('/events/:id/pulse', 'get', publicRequest);
    assert.ok(!feed.body.announcements.some((item) => item.id === announcement.body.id));
    assert.ok(!feed.body.polls.some((item) => item.id === poll.body.id));
    console.log('PASS: public Pulse feed, organizer-only announcements/moderation, pending Q&A, and replay-safe votes.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Pulse fixtures rolled back.');
} finally {
  await disconnectDb();
}
