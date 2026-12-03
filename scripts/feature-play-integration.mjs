import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import router from '../src/modules/play/playRoutes.js';
import * as ordersController from '../src/modules/orders/orders.controller.js';
import { validateCoupon as validateLegacyCoupon } from '../src/modules/order/order.controller.js';

const rollback = new Error('ROLLBACK_PLAY');
const previousCouponFlag = process.env.PLAY_REWARD_COUPONS_ENABLED;

async function invoke(path, method, req) {
  const route = router.stack.find((item) => item.route?.path === path && item.route.methods[method])?.route;
  assert.ok(route, `Route ${method.toUpperCase()} ${path} exists`);
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  await route.stack.at(-1).handle(req, res, (error) => {
    throw error;
  });
  return res;
}

try {
  await transaction(async () => {
    const owner = (await query('SELECT id FROM "User" LIMIT 1')).rows[0];
    assert.ok(owner, 'Integration database has a user fixture');
    const req = { userId: owner.id, userRole: 'superadmin' };
    const config = {
      questions: [{ id: 'q1', prompt: 'What is two plus two?', options: ['Three', 'Four'], correctIndex: 1, points: 5 }],
      timeLimitSeconds: 300,
      maxAttempts: 1,
      passPercent: 70,
      eligibility: 'registered',
      visibility: 'public',
      leaderboard: true,
      rules: 'Free test activity. No real reward delivery.',
      opensAt: new Date(Date.now() - 60000).toISOString(),
      closesAt: new Date(Date.now() + 3600000).toISOString(),
    };

    const created = await invoke('/quizzes', 'post', { ...req, body: { title: 'Rollback Play', kind: 'quiz', config } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    const id = created.body.id;
    assert.equal((await invoke('/quizzes/:id/attempts', 'post', { ...req, params: { id }, body: { requestKey: randomUUID() } })).statusCode, 409);
    assert.equal((await invoke('/quizzes/:id/publication', 'post', { ...req, params: { id }, body: { status: 'published' } })).statusCode, 200);

    const key = randomUUID();
    const start = await invoke('/quizzes/:id/attempts', 'post', { ...req, params: { id }, body: { requestKey: key } });
    assert.equal(start.statusCode, 200, JSON.stringify(start.body));
    assert.equal(JSON.stringify(start.body).includes('correctIndex'), false);
    assert.equal((await invoke('/quizzes/:id/attempts', 'post', { ...req, params: { id }, body: { requestKey: key } })).body.id, start.body.id);

    const attemptId = start.body.id;
    assert.equal((await invoke('/attempts/:id/submit', 'post', {
      ...req,
      userId: 'not-owner',
      params: { id: attemptId },
      body: { answers: { q1: 1 } },
    })).statusCode, 404);
    const submission = await invoke('/attempts/:id/submit', 'post', { ...req, params: { id: attemptId }, body: { answers: { q1: 1 } } });
    assert.equal(submission.statusCode, 200);
    assert.equal(submission.body.score, 5);
    assert.equal(submission.body.passed, true);
    assert.equal((await invoke('/attempts/:id/submit', 'post', { ...req, params: { id: attemptId }, body: { answers: { q1: 0 } } })).statusCode, 409);
    assert.equal((await invoke('/quizzes/:id/attempts', 'post', { ...req, params: { id }, body: { requestKey: randomUUID() } })).statusCode, 409);
    assert.equal((await invoke('/quizzes/:id', 'put', { ...req, params: { id }, body: { title: 'Changed', kind: 'quiz', config } })).statusCode, 409);

    const report = await invoke('/quizzes/:id/report', 'get', { ...req, params: { id } });
    assert.equal(report.statusCode, 200);
    assert.equal(report.body.conversions.ticketPurchasers, 0);
    assert.equal(report.body.conversions.ratePercent, 0);

    const reward = await invoke('/quizzes/:id/rewards', 'post', {
      ...req,
      params: { id },
      body: {
        kind: 'badge',
        title: 'Test badge',
        quantity: 1,
        unitCostMinor: 0,
        budgetMinor: 0,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        terms: 'Test fixture only.',
        active: true,
      },
    });
    assert.equal(reward.statusCode, 201, JSON.stringify(reward.body));
    const claimed = await invoke('/rewards/:id/claim', 'post', { ...req, params: { id: reward.body.id }, body: {} });
    assert.equal(claimed.statusCode, 200, JSON.stringify(claimed.body));
    const replay = await invoke('/rewards/:id/claim', 'post', { ...req, params: { id: reward.body.id }, body: {} });
    assert.equal(replay.body.claim.id, claimed.body.claim.id);
    assert.equal((await query('SELECT claimed FROM play_rewards WHERE id=$1', [reward.body.id])).rows[0].claimed, 1);
    assert.equal((await invoke('/claims/:id/fulfill', 'post', { ...req, params: { id: claimed.body.claim.id }, body: { reference: 'test-fixture-reference' } })).statusCode, 200);
    assert.equal((await invoke('/claims/:id/fulfill', 'post', { ...req, params: { id: claimed.body.claim.id }, body: { reference: 'different-reference' } })).statusCode, 409);
    const board = await invoke('/quizzes/:id/leaderboard', 'get', { ...req, params: { id } });
    assert.equal(board.body.entries[0].score, 5);
    assert.equal(board.body.entries[0].user_id, undefined);

    const event = (await query(`SELECT id FROM "Event" WHERE "isPublished"=TRUE LIMIT 1`)).rows[0];
    assert.ok(event, 'Integration database has a published public event fixture');
    process.env.PLAY_REWARD_COUPONS_ENABLED = 'false';
    const capabilities = await invoke('/capabilities', 'get', { ...req });
    assert.equal(capabilities.body.couponRewardsEnabled, false);
    const discountConfig = { ...config, opensAt: new Date(Date.now() - 60000).toISOString() };
    const discountQuiz = await invoke('/quizzes', 'post', {
      ...req,
      body: { eventId: event.id, title: 'Rollback Discount Play', kind: 'quiz', config: discountConfig },
    });
    assert.equal(discountQuiz.statusCode, 201, JSON.stringify(discountQuiz.body));
    const discountQuizId = discountQuiz.body.id;
    assert.equal((await invoke('/quizzes/:id/publication', 'post', {
      ...req, params: { id: discountQuizId }, body: { status: 'published' },
    })).statusCode, 200);
    const disabledReward = await invoke('/quizzes/:id/rewards', 'post', {
      ...req,
      params: { id: discountQuizId },
      body: {
        kind: 'percentage_discount', title: 'Test discount', quantity: 1,
        unitCostMinor: 1000, budgetMinor: 1000, discountValue: 15,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        terms: 'One use by the qualifying account.', active: true,
      },
    });
    assert.equal(disabledReward.statusCode, 503);
    process.env.PLAY_REWARD_COUPONS_ENABLED = 'true';
    const discountAttempt = await invoke('/quizzes/:id/attempts', 'post', {
      ...req, params: { id: discountQuizId }, body: { requestKey: randomUUID() },
    });
    assert.equal(discountAttempt.statusCode, 200);
    assert.equal((await invoke('/attempts/:id/submit', 'post', {
      ...req, params: { id: discountAttempt.body.id }, body: { answers: { q1: 1 } },
    })).body.passed, true);
    const configuredDiscount = await invoke('/quizzes/:id/rewards', 'post', {
      ...req,
      params: { id: discountQuizId },
      body: {
        kind: 'percentage_discount', title: 'Test discount', quantity: 1,
        unitCostMinor: 1000, budgetMinor: 1000, discountValue: 15,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        terms: 'One use by the qualifying account.', active: true,
      },
    });
    assert.equal(configuredDiscount.statusCode, 201, JSON.stringify(configuredDiscount.body));
    const discountRewardId = configuredDiscount.body.id;
    const discountClaim = await invoke('/rewards/:id/claim', 'post', {
      ...req, params: { id: discountRewardId }, body: {},
    });
    assert.equal(discountClaim.statusCode, 200, JSON.stringify(discountClaim.body));
    assert.match(discountClaim.body.couponCode, /^GW[0-9A-F]{16}$/);
    const coupon = (await query('SELECT * FROM "Coupon" WHERE "playRewardClaimId"=$1', [
      discountClaim.body.claim.id,
    ])).rows[0];
    assert.equal(coupon.eligibleUserId, String(owner.id));
    assert.equal(Number(coupon.maxUses), 1);
    assert.equal(coupon.discountType, 'percentage');
    assert.equal(Number(coupon.discountValue), 15);
    const replayedDiscount = await invoke('/rewards/:id/claim', 'post', {
      ...req, params: { id: discountRewardId }, body: {},
    });
    assert.equal(replayedDiscount.body.couponCode, discountClaim.body.couponCode);
    assert.equal((await query('SELECT claimed FROM play_rewards WHERE id=$1', [discountRewardId])).rows[0].claimed, 1);
    const ownerPreview = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await ordersController.validateCoupon({
      userId: owner.id,
      body: { eventId: event.id, code: discountClaim.body.couponCode, totalAmount: 10000 },
    }, ownerPreview);
    assert.equal(ownerPreview.body.valid, true);
    const legacyPreview = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await validateLegacyCoupon({
      userId: owner.id,
      body: { eventId: event.id, code: discountClaim.body.couponCode, totalAmount: 10000 },
    }, legacyPreview, (error) => { throw error; });
    assert.equal(legacyPreview.statusCode, 404);
    const lockedCoupon = await query(
      `SELECT id FROM "Coupon" WHERE id=$1 LIMIT 1 FOR UPDATE`,
      [coupon.id],
    );
    assert.equal(lockedCoupon.rows.length, 1, 'Checkout can lock the issued coupon row');
    const reservedOrder = (await query(`SELECT id FROM "Order" WHERE "couponId" IS NULL LIMIT 1`)).rows[0];
    assert.ok(reservedOrder, 'Integration database has an unlinked order fixture');
    await query('UPDATE "Order" SET "couponId"=$1 WHERE id=$2', [coupon.id, reservedOrder.id]);
    const reservedPreview = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await ordersController.validateCoupon({
      userId: owner.id,
      body: { eventId: event.id, code: discountClaim.body.couponCode, totalAmount: 10000 },
    }, reservedPreview);
    assert.equal(reservedPreview.statusCode, 404, 'A submitted order reserves a one-use Play coupon');
    const otherUser = (await query('SELECT id FROM "User" WHERE id::text<>$1 LIMIT 1', [String(owner.id)])).rows[0];
    if (otherUser) {
      const otherPreview = { ...ownerPreview, statusCode: 200 };
      await ordersController.validateCoupon({
        userId: otherUser.id,
        body: { eventId: event.id, code: discountClaim.body.couponCode, totalAmount: 10000 },
      }, otherPreview);
      assert.equal(otherPreview.statusCode, 404);
    }

    // History survives closing an activity without exposing another account's records.
    await query("UPDATE play_quizzes SET status='closed' WHERE id=$1",[discountQuizId]);
    const history=await invoke('/events/:eventId/mine','get',{...req,params:{eventId:event.id},query:{page:'1'}});
    assert.equal(history.statusCode,200,JSON.stringify(history.body));
    const recovered=history.body.claims.find(c=>c.id===discountClaim.body.claim.id);
    assert.ok(recovered);assert.equal(recovered.coupon_code,discountClaim.body.couponCode);assert.equal(recovered.coupon_reserved,true);
    const privateHistory=await invoke('/events/:eventId/mine','get',{...req,userId:'not-owner',params:{eventId:event.id},query:{page:'1'}});
    assert.deepEqual(privateHistory.body.attempts,[]);assert.deepEqual(privateHistory.body.claims,[]);
    assert.equal((await invoke('/events/:eventId/mine','get',{...req,params:{eventId:event.id},query:{page:'-1'}})).statusCode,400);
    const restored=await invoke('/attempts/:id','get',{...req,params:{id:attemptId}});
    assert.equal(restored.statusCode,200);assert.equal(restored.body.answers.q1,1);assert.equal(restored.body.result.score,5);
    assert.equal(JSON.stringify(restored.body).includes('correctIndex'),false);
    assert.equal((await invoke('/attempts/:id','get',{...req,userId:'not-owner',params:{id:attemptId}})).statusCode,404);
    console.log('PASS: private Play history, closed-activity recovery, coupon reservation status, pagination validation and hidden answer keys.');
    console.log('PASS: Play scoring, limits, fulfillment, coupon feature gate, account-bound issuance, one-use settings and idempotent claim replay.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Play fixtures rolled back; no provider calls or messages.');
} finally {
  if (previousCouponFlag === undefined) delete process.env.PLAY_REWARD_COUPONS_ENABLED;
  else process.env.PLAY_REWARD_COUPONS_ENABLED = previousCouponFlag;
  await disconnectDb();
}
