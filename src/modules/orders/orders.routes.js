import { feeQuote } from './paymentFees.js';
import manualPayments from './manualPayments.js';
import * as payments from './payments.js';
import { transaction, query } from '../../shared/config/db.js';
import express from 'express';
import * as ordersController from './orders.controller.js';
import { getMyOrders } from '../user/user.controller.js';
import { optionalAuth, requireAuth } from '../../middleware/auth.js';

const router = express.Router();
router.use(manualPayments);
router.get('/payment-fee',feeQuote);

router.get('/', requireAuth, getMyOrders);
router.get('/manual-payment-details', ordersController.getManualPaymentDetailsHandler);
router.post('/', optionalAuth, async (req,res) => {
  try {
    let status=200, body;
    await transaction(async () => {
      await ordersController.createOrder(req,{status(code){status=code;return this;},json(data){body=data;return this;}});
      if(status>=400) throw Object.assign(new Error(body?.error||'Order failed'),{statusCode:status});
    });
    res.status(status).json(body);
  } catch(e) {res.status(e.statusCode||500).json({error:e.message});}
});
router.post('/validate-coupon', optionalAuth, ordersController.validateCoupon);
router.post('/coupon-preview', optionalAuth, ordersController.validateCoupon);
router.post('/initialize-payment', optionalAuth, payments.initialize);
router.post('/verify', async(req,res)=>{
  try {
    const found=await query('SELECT id FROM payment_attempts WHERE reference=$1',[String(req.body?.reference||'')]);
    return found.rows.length ? payments.verify(req,res) : ordersController.verifyOrder(req,res);
  } catch(e) {res.status(500).json({error:'Could not verify payment'});}
});
router.get('/payment-plans', requireAuth, payments.myPlans);
router.get('/:id/payment-summary', optionalAuth, payments.summary);
router.post('/manual-payment-notify', optionalAuth, ordersController.notifyManualPayment);
router.get('/:id/status', ordersController.getPaymentStatus);
// Webhook is mounted in index.js with express.raw for signature verification.

export default router;
