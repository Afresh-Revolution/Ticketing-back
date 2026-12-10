import { prepareOrder, confirmOrder, lockEvent, assertCapacity } from './payments.js';
import { validSignature } from './paymentRules.js';
import crypto from 'crypto';
import { query, createId, transaction } from '../../shared/config/db.js';
import { config, getManualPaymentDetails } from '../../shared/config/env.js';
import { sendEmail, sendTicketEmail } from '../../shared/services/email.service.js';
import {
  buildTicketEmailPayload,
  loadEventForTicketEmail,
  loadOrderTicketItems,
} from '../../shared/utils/ticketEmailContext.js';
import { normalizeBuyerEmail } from '../../shared/utils/email.js';
import { eventModel } from '../event/event.model.js';

/** GET /api/orders/manual-payment-details – bank transfer info from backend env. */
export function getManualPaymentDetailsHandler(_req, res) {
  return res.json(getManualPaymentDetails());
}

function applyCouponDiscount(totalAmount, coupon) {
  const amount = Math.max(0, Number(totalAmount) || 0);
  if (!coupon) {
    return { originalAmount: amount, discountAmount: 0, finalAmount: amount };
  }
  let discountAmount = 0;
  if (coupon.discountType === 'fixed') {
    discountAmount = Math.max(0, Number(coupon.discountValue) || 0);
  } else {
    const percentage = Math.max(0, Math.min(100, Number(coupon.discountValue) || 0));
    discountAmount = Math.round((amount * percentage) / 100);
  }
  discountAmount = Math.min(amount, discountAmount);
  return {
    originalAmount: amount,
    discountAmount,
    finalAmount: Math.max(0, amount - discountAmount),
  };
}

async function getValidCoupon(eventId, code, { userId = null, lockForRedemption = false } = {}) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  if (!eventId || !normalizedCode) return null;

  const couponResult = await query(
    `SELECT id, "eventId", code, name, "discountType", "discountValue", "maxUses", "usedCount", "isActive", "expiresAt",
            "eligibleUserId", "playRewardClaimId"
     FROM "Coupon"
     WHERE "eventId"::text = $1 AND UPPER(code) = $2
     LIMIT 1 ${lockForRedemption ? 'FOR UPDATE' : ''}`,
    [String(eventId), normalizedCode]
  ).catch((e) => {
    if (e?.code === '42P01') return { rows: [] };
    throw e;
  });
  const coupon = couponResult?.rows?.[0];
  if (!coupon) return null;
  if (coupon.eligibleUserId != null && String(coupon.eligibleUserId) !== String(userId ?? '')) return null;
  if (!coupon.isActive) return null;
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() <= Date.now()) return null;
  if (coupon.maxUses != null && Number(coupon.usedCount) >= Number(coupon.maxUses)) return null;
  if (coupon.playRewardClaimId) {
    const reserved = await query(
      `SELECT id FROM "Order" WHERE "couponId"=$1 LIMIT 1`,
      [coupon.id],
    );
    if (reserved.rows.length) return null;
  }
  return coupon;
}

function resolveCouponPreviewInput(body = {}) {
  const eventId = body.eventId ?? body.event_id ?? body.event ?? null;
  const code = body.code ?? body.couponCode ?? body.coupon_code ?? body.coupon ?? null;
  const totalAmount =
    body.totalAmount ??
    body.total ??
    body.amount ??
    body.subtotal ??
    body.baseAmount ??
    null;
  return { eventId, code, totalAmount };
}

function resolveOrderCouponInput(body = {}) {
  const couponCode = body.couponCode ?? body.code ?? body.coupon_code ?? body.coupon ?? null;
  const originalAmount =
    body.originalAmount ??
    body.subtotal ??
    body.baseAmount ??
    body.amount ??
    body.totalAmount ??
    null;
  return { couponCode, originalAmount };
}

function generateTicketCode() {
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

function generatePaystackReference() {
  return `ord_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function resolveOrderItemTicketTypeId(eventId, item = {}) {
  const directId = item.ticketTypeId ?? item.ticketTypeID ?? item.ticketId ?? item.id ?? null;
  if (directId != null && String(directId).trim() !== '') return String(directId).trim();

  const ticketName = item.ticketType ?? item.ticketName ?? item.name ?? null;
  if (ticketName == null || String(ticketName).trim() === '') return null;

  const result = await query(
    `SELECT "id"
     FROM "TicketType"
     WHERE "eventId"::text = $1
       AND LOWER(TRIM(COALESCE("name", ''))) = LOWER(TRIM($2))
     LIMIT 1`,
    [String(eventId), String(ticketName)]
  ).catch((e) => {
    if (e?.code === '42P01') return { rows: [] };
    throw e;
  });
  return result.rows?.[0]?.id ? String(result.rows[0].id) : null;
}

async function calculateOrderItems(eventId, items) {
  const requestedByTicketId = new Map();
  for (const item of items) {
    const quantity = Number(item?.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
      throw Object.assign(new Error('Each ticket quantity must be a positive whole number'), { statusCode: 400 });
    }
    const ticketTypeId = await resolveOrderItemTicketTypeId(eventId, item);
    if (!ticketTypeId) {
      throw Object.assign(new Error('One or more ticket types are invalid for this event'), { statusCode: 400 });
    }
    requestedByTicketId.set(
      ticketTypeId,
      (requestedByTicketId.get(ticketTypeId) || 0) + quantity
    );
  }

  if([...requestedByTicketId.values()].reduce((sum,n)=>sum+n,0)>100)throw Object.assign(new Error('Maximum 100 tickets per order'),{statusCode:400});
  const ticketTypeIds = [...requestedByTicketId.keys()];
  const { rows: ticketRows } = await query(
    `SELECT tt."id", tt."name", tt."price", tt."quantity", tt.type, tt.sales_from,tt.sales_until,
            COALESCE(sold."sold", 0)::int AS "sold"
     FROM "TicketType" tt
     LEFT JOIN (
       SELECT oi."ticketTypeId", COALESCE(SUM(oi."quantity"), 0)::int AS "sold"
       FROM "OrderItem" oi
       INNER JOIN "Order" o ON o."id" = oi."orderId"
       WHERE LOWER(TRIM(COALESCE(o."status", ''))) IN
         ('paid', 'completed', 'success', 'changed', 'true')
       GROUP BY oi."ticketTypeId"
     ) sold ON sold."ticketTypeId" = tt."id"
     WHERE tt."eventId"::text = $1
       AND tt."id"::text = ANY($2::text[])`,
    [String(eventId), ticketTypeIds]
  );
  if (ticketRows.length !== ticketTypeIds.length) {
    throw Object.assign(new Error('One or more ticket types are invalid for this event'), { statusCode: 400 });
  }

  const { rows: tierRows } = await query(
    `SELECT "ticketTypeId", "minimumQuantity", "discountPercent"
     FROM "TicketDiscountTier"
     WHERE "ticketTypeId" = ANY($1::text[])
     ORDER BY "minimumQuantity" ASC`,
    [ticketTypeIds]
  ).catch((error) => {
    if (error?.code === '42P01') return { rows: [] };
    throw error;
  });
  const tiersByTicketId = tierRows.reduce((result, tier) => {
    const key = String(tier.ticketTypeId);
    if (!result[key]) result[key] = [];
    result[key].push(tier);
    return result;
  }, {});

  let originalAmount = 0;
  let quantityDiscountAmount = 0;
  const pricedItems = ticketRows.map((ticket) => {
    if (ticket.type === 'reservation') throw Object.assign(new Error('Reservations are not sold as tickets. Contact the organizer to reserve.'), { statusCode: 400 });
    if((ticket.sales_from&&new Date(ticket.sales_from)>new Date())||(ticket.sales_until&&new Date(ticket.sales_until)<=new Date()))throw Object.assign(new Error('This ticket tier is not currently on sale'),{statusCode:409});
    const ticketTypeId = String(ticket.id);
    const quantity = requestedByTicketId.get(ticketTypeId);
    if (Number(ticket.price) === 0) {
      throw Object.assign(new Error('This ticket is sold out'), { statusCode: 409 });
    }
    const available = Math.max(0, Number(ticket.quantity) - Number(ticket.sold));
    if (quantity > available) {
      throw Object.assign(
        new Error(`Only ${available} ${ticket.name || 'ticket'} ticket(s) remain`),
        { statusCode: 409 }
      );
    }
    const unitPrice = Math.max(0, Number(ticket.price) || 0);
    const lineOriginalAmount = unitPrice * quantity;
    const applicableTier = (tiersByTicketId[ticketTypeId] || [])
      .filter((tier) => quantity >= Number(tier.minimumQuantity))
      .at(-1);
    const discountPercent = applicableTier
      ? Math.max(0, Math.min(100, Number(applicableTier.discountPercent) || 0))
      : 0;
    const lineDiscountAmount = Math.round((lineOriginalAmount * discountPercent) / 100);
    originalAmount += lineOriginalAmount;
    quantityDiscountAmount += lineDiscountAmount;
    return {
      ticketTypeId,
      quantity,
      unitPrice,
      discountPercent,
      lineOriginalAmount,
      lineDiscountAmount,
      lineFinalAmount: lineOriginalAmount - lineDiscountAmount,
    };
  });

  return {
    items: pricedItems,
    originalAmount,
    quantityDiscountAmount,
    amountAfterQuantityDiscount: originalAmount - quantityDiscountAmount,
  };
}

function resolvePaystackChannels() {
  const raw = process.env.PAYSTACK_CHANNELS;
  const allowed = new Set(['card', 'bank', 'ussd', 'qr', 'mobile_money', 'bank_transfer', 'eft']);
  const fallback = ['card', 'bank', 'ussd'];
  const allowTransfer = process.env.PAYSTACK_ENABLE_TRANSFER === '1';
  if (!raw || !raw.trim()) return fallback;
  const parsed = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => allowed.has(value))
    .filter((value) => (allowTransfer ? true : value !== 'bank_transfer'));
  return parsed.length > 0 ? parsed : fallback;
}

async function getOrderById(orderId) {
  const result = await query(
    `SELECT id, "eventId", "fullName", email, "totalAmount", status, reference, "ticketCode"
     FROM "Order"
     WHERE id::text = $1
     LIMIT 1`,
    [String(orderId)]
  ).catch((e) => {
    if (e?.code === '42P01') return { rows: [] };
    throw e;
  });
  return result.rows?.[0] || null;
}

async function getOrderByReference(reference) {
  if (!reference) return null;
  const result = await query(
    `SELECT id, "eventId", "fullName", email, "totalAmount", status, reference, "ticketCode"
     FROM "Order"
     WHERE reference::text = $1
     LIMIT 1`,
    [String(reference)]
  ).catch((e) => {
    if (e?.code === '42P01') return { rows: [] };
    throw e;
  });
  return result.rows?.[0] || null;
}

/**
 * Mark order paid, bump coupon usage, issue ticket code + email.
 * Idempotent if already paid (ensures ticket code; does not re-email).
 */
async function fulfillPaidOrder(order, reference) {
  return transaction(() => confirmOrder(order.id, reference));
}

/** Reject ticket purchases after the event's last day (endDate/recurrenceUntil, else date). */
async function assertEventOnSale(eventId) {
  const result = await query(
    `SELECT id, date, "endDate", "isRecurring", "recurrenceUntil", "listingStatus"
     FROM "Event" WHERE id::text = $1 LIMIT 1`,
    [String(eventId)]
  ).catch((e) => {
    if (e?.code === '42P01' || e?.code === '42703') {
      return query(
        `SELECT id, date, "endDate" FROM "Event" WHERE id::text = $1 LIMIT 1`,
        [String(eventId)]
      ).catch((err) => {
        if (err?.code === '42P01') return { rows: [] };
        throw err;
      });
    }
    throw e;
  });
  const event = result.rows?.[0];
  if (!event) {
    const err = new Error('Event not found');
    err.statusCode = 404;
    throw err;
  }
  if (event.listingStatus === 'postponed') {
    throw Object.assign(new Error('This event has been postponed. Ticket sales are paused.'), { statusCode: 409 });
  }
  const ref =
    (event.isRecurring && event.recurrenceUntil) || event.endDate || event.date;
  if (!ref) return;
  const end = new Date(ref);
  if (Number.isNaN(end.getTime())) return;
  end.setHours(23, 59, 59, 999);
  if (end.getTime() < Date.now()) {
    const err = new Error('This event has ended. Ticket sales are closed.');
    err.statusCode = 400;
    throw err;
  }
}

async function ensureOrderTicketCode(orderId, currentTicketCode) {
  if (currentTicketCode) return currentTicketCode;
  let ticketCode = generateTicketCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const updated = await query(
        `UPDATE "Order"
         SET "ticketCode" = COALESCE("ticketCode", $1), "updatedAt" = NOW()
         WHERE id::text = $2
         RETURNING "ticketCode"`,
        [ticketCode, String(orderId)]
      );
      return updated.rows?.[0]?.ticketCode || ticketCode;
    } catch (e) {
      if (e?.code === '23505') {
        ticketCode = generateTicketCode();
        continue;
      }
      throw e;
    }
  }
  throw new Error('Failed to generate a unique ticket code');
}

export async function sendOrderTicket(order,deliveryJob=null) {
  if (!order?.email) throw new Error('Confirmed buyer email is missing');
  const ticketCode = await ensureOrderTicketCode(order.id, order.ticketCode);
  const [eventRow, ticketItems] = await Promise.all([
    loadEventForTicketEmail(order.eventId),
    loadOrderTicketItems(order.id),
  ]);
  try {
    await sendTicketEmail(
      { ...buildTicketEmailPayload({
        order: { ...order, ticketTypes: ticketItems.map((i) => i.name) },
        ticketCode,
        eventRow,
        ticketItems,
      }), deliveryJob }
    );
  } catch (emailErr) {
    throw emailErr;
  }
}

async function verifyWithPaystack(reference) {
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.paystackSecretKey}`,
      'Content-Type': 'application/json',
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.status !== true) {
    const err = new Error(data?.message || 'Paystack verification failed');
    err.statusCode = 400;
    throw err;
  }
  return data?.data || null;
}

/** POST /api/orders - create order (eventId, items, totalAmount, fullName, email, phone?, address?) */
export async function createOrder(req, res) {
  try {
    const { eventId, items, fullName, email, phone, address } = req.body || {};
    const { couponCode } = resolveOrderCouponInput(req.body || {});
    const userId = req.user?.id ?? req.userId ?? null;
    const buyerEmail = normalizeBuyerEmail(email);
    if (!eventId || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'eventId and items required' });
    }

    if (typeof fullName !== 'string' || !fullName.trim() || fullName.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail || '') || items.length > 30) {
      return res.status(400).json({error:'Provide a valid name, email and ticket selection'});
    }
    await lockEvent(eventId);
    await assertEventOnSale(eventId);
    const { assertPurchasable, rememberCheckout } = await import('../gatewav2/organizer.js');
    await assertPurchasable(eventId, req.body?.sessionId);

    const requestedTypeIds = items.map((item) => String(item?.ticketTypeId || item?.ticketId || '')).filter(Boolean);
    if (requestedTypeIds.length) {
      const requestedTypes = await query(
        `SELECT id, type FROM "TicketType" WHERE "eventId"::text=$1 AND id::text=ANY($2::text[])`,
        [String(eventId), requestedTypeIds],
      );
      if (requestedTypes.rows.some((ticket) => ticket.type === 'reservation')) {
        return res.status(400).json({ error: 'Reservations are not sold as tickets. Contact the organizer to reserve.' });
      }
    }

    const itemPricing = await calculateOrderItems(eventId, items);
    const coupon = couponCode
      ? await getValidCoupon(eventId, couponCode, { userId, lockForRedemption: true })
      : null;
    if (couponCode && !coupon) {
      return res.status(400).json({ error: 'Invalid or expired coupon code' });
    }
    const couponPricing = applyCouponDiscount(
      itemPricing.amountAfterQuantityDiscount,
      coupon
    );
    const totalDiscountAmount =
      itemPricing.quantityDiscountAmount + couponPricing.discountAmount;

    const isFreeOrder = Number(couponPricing.finalAmount) === 0;
    const orderStatus = 'pending';
    const orderId = createId();
    const ref = isFreeOrder
      ? `free_${Date.now()}`
      : `order_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const result = await query(
      `INSERT INTO "Order" ("id", "eventId", "userId", "fullName", "email", "phone", "address", "totalAmount", "status", "reference", "couponId", "couponCode", "originalAmount", "discountAmount", "quantityDiscountAmount")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING "id", "reference", "status", "totalAmount", "couponCode", "originalAmount", "discountAmount", "quantityDiscountAmount"`,
      [
        orderId,
        eventId,
        userId,
        (fullName || '').trim() || null,
        buyerEmail || null,
        (phone || '').trim() || null,
        (address || '').trim() || null,
        couponPricing.finalAmount,
        orderStatus,
        ref,
        coupon?.id ?? null,
        coupon?.code ?? null,
        itemPricing.originalAmount,
        totalDiscountAmount,
        itemPricing.quantityDiscountAmount,
      ]
    ).catch((e) => {
      if (e.code === '42P01') return null;
      throw e;
    });
    if (!result || result.rows.length === 0) {
      return res.status(501).json({ error: 'Orders table not configured' });
    }
    const row = result.rows[0];

    // Persist per-ticket breakdown so sold counters can increment by ticket type when order becomes paid.
    for (const item of itemPricing.items) {
      await query(
        `INSERT INTO "OrderItem" ("id", "orderId", "ticketTypeId", "quantity", "price")
         VALUES ($1, $2, $3, $4, $5)`,
        [createId(), row.id, item.ticketTypeId, item.quantity, item.unitPrice]
      ).catch((e) => {
        if (e?.code === '42P01') return null;
        throw e;
      });
    }

    await rememberCheckout(row.id, req.body).catch((err) => {
      console.error('[orders] attribution', err?.message || err);
    });

    const orderAccessToken = await prepareOrder(row.id, req.body);
    await assertCapacity({id:row.id});
    if (isFreeOrder) {
      await confirmOrder(row.id, ref);
      row.status = 'paid';
    }

    return res.status(201).json({
      id: row.id,
      orderAccessToken,
      reference: row.reference,
      status: row.status,
      totalAmount: row.totalAmount,
      couponCode: row.couponCode ?? null,
      originalAmount: row.originalAmount ?? row.totalAmount,
      discountAmount: row.discountAmount ?? 0,
      quantityDiscountAmount: row.quantityDiscountAmount ?? 0,
      pricing: {
        originalAmount: itemPricing.originalAmount,
        quantityDiscountAmount: itemPricing.quantityDiscountAmount,
        couponDiscountAmount: couponPricing.discountAmount,
        discountAmount: totalDiscountAmount,
        finalAmount: Number(row.totalAmount),
        items: itemPricing.items,
      },
    });
  } catch (err) {
    console.error('createOrder', err);
    return res.status(Number(err?.statusCode) || 500).json({ error: err.message || 'Failed to create order' });
  }
}

/** POST /api/orders/validate-coupon - body: eventId, code, totalAmount */
export async function validateCoupon(req, res) {
  try {
    const { eventId, code, totalAmount } = resolveCouponPreviewInput(req.body || {});
    if (!eventId || !code || totalAmount == null) {
      return res.status(400).json({ error: 'eventId, code and totalAmount required' });
    }

    const coupon = await getValidCoupon(eventId, code, { userId: req.user?.id ?? req.userId ?? null });
    if (!coupon) {
      return res.status(404).json({ error: 'Coupon not found or no longer valid' });
    }

    const pricing = applyCouponDiscount(Number(totalAmount), coupon);
    return res.json({
      valid: true,
      coupon: {
        id: coupon.id,
        eventId: coupon.eventId,
        code: coupon.code,
        name: coupon.name,
        discountType: coupon.discountType,
        discountValue: Number(coupon.discountValue) || 0,
      },
      pricing,
    });
  } catch (err) {
    console.error('validateCoupon', err);
    return res.status(500).json({ error: err.message || 'Failed to validate coupon' });
  }
}

/** POST /api/orders/initialize-payment - body: email, amount (in naira), optional reference/metadata */
export async function initializePayment(req, res) {
  try {
    const { email, amount, totalAmount, reference, metadata, orderId, callbackUrl } = req.body || {};
    let resolvedEmail = email;
    let resolvedAmount = amount ?? totalAmount;
    let resolvedReference = reference;

    // Support order-first checkout flow: frontend sends orderId and backend derives amount/email.
    if (orderId) {
      const order = await getOrderById(orderId);
      if (!order) return res.status(404).json({ error: 'Order not found' });
      if (String(order.status || '').toLowerCase() === 'paid') {
        return res.status(400).json({ error: 'Order is already paid' });
      }
      resolvedEmail = resolvedEmail || order.email;
      resolvedAmount = resolvedAmount ?? order.totalAmount;
      resolvedReference = resolvedReference || order.reference || generatePaystackReference();

      // Keep order reference synchronized with Paystack reference for easier verify flow.
      await query(
        `UPDATE "Order"
         SET reference = $1, "updatedAt" = NOW()
         WHERE id::text = $2`,
        [resolvedReference, String(orderId)]
      ).catch(() => null);
    }

    const numericAmount = Number(resolvedAmount);
    if (!resolvedEmail || Number.isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: 'Provide either orderId or email and amount' });
    }
    if (!config.paystackSecretKey) {
      return res.status(500).json({
        error: 'PAYSTACK_SECRET_KEY is not configured',
        hint: 'Set PAYSTACK_SECRET_KEY in Ticketing-back/.env and restart backend',
      });
    }

    const amountKobo = Math.round(numericAmount * 100);
    const txRef = String(resolvedReference || generatePaystackReference());
    const channels = resolvePaystackChannels();

    // Local dev helper: bypass Paystack network call when explicitly enabled.
    if (process.env.PAYSTACK_MOCK_INIT === '1') {
      const mockUrl = callbackUrl
        ? `${callbackUrl}${callbackUrl.includes('?') ? '&' : '?'}reference=${encodeURIComponent(txRef)}&trxref=${encodeURIComponent(txRef)}&status=success`
        : `${config.frontendBaseUrl}/#/payment-success?reference=${encodeURIComponent(txRef)}&trxref=${encodeURIComponent(txRef)}&status=success`;
      return res.json({
        message: 'Payment initialized (mock mode)',
        authorizationUrl: mockUrl,
        authorization_url: mockUrl,
        accessCode: `mock_${txRef}`,
        access_code: `mock_${txRef}`,
        reference: txRef,
        mock: true,
      });
    }

    const paystackRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.paystackSecretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: String(resolvedEmail).trim(),
        amount: amountKobo,
        reference: txRef,
        currency: 'NGN',
        channels,
        callback_url: callbackUrl || undefined,
        metadata: {
          ...(metadata && typeof metadata === 'object' ? metadata : {}),
          orderId: orderId ? String(orderId) : undefined,
        },
      }),
    });

    const data = await paystackRes.json().catch(() => ({}));
    if (!paystackRes.ok || !data?.status || !data?.data) {
      return res.status(400).json({ error: data?.message || 'Failed to initialize payment' });
    }

    return res.json({
      message: 'Payment initialized',
      authorizationUrl: data.data.authorization_url,
      authorization_url: data.data.authorization_url,
      accessCode: data.data.access_code,
      access_code: data.data.access_code,
      reference: data.data.reference || txRef,
    });
  } catch (err) {
    console.error('initializePayment', err);
    return res.status(500).json({ error: err.message || 'Failed to initialize payment' });
  }
}

/** GET /api/orders/:id/status – current order status, including a manual approval. */
export async function getPaymentStatus(req, res) {
  try {
    const order = await getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const status = String(order.status || 'pending').toLowerCase();
    return res.json({ id: String(order.id), status, approved: status === 'paid' });
  } catch (err) {
    console.error('getPaymentStatus', err);
    return res.status(500).json({ error: 'Could not read payment status' });
  }
}

/** POST /api/orders/verify - body: orderId and/or reference (falls back to order.reference) */
export async function verifyOrder(req, res) {
  try {
    const { orderId } = req.body || {};
    let reference = req.body?.reference;
    let order = orderId ? await getOrderById(orderId) : null;
    if (!order && reference) {
      order = await getOrderByReference(String(reference).trim());
    }
    if (!order) {
      return res.status(orderId || reference ? 404 : 400).json({
        error: orderId || reference ? 'Order not found' : 'orderId is required',
      });
    }

    const resolvedOrderId = order.id;
    reference = String(reference || order.reference || '').trim();

    if (String(order.status || '').toLowerCase() === 'paid') {
      await fulfillPaidOrder(order, reference || order.reference);
      return res.json({
        message: 'Verified',
        orderId: resolvedOrderId,
        status: 'paid',
        reference: reference || order.reference || null,
      });
    }

    if (!reference) {
      return res.status(400).json({
        error: 'Payment reference not found for this order yet. Try again in a moment.',
      });
    }

    if (reference !== order.reference) return res.status(409).json({error:'Payment reference does not belong to this order'});
    const isMockReference = false;
    if (!isMockReference) {
      if (!config.paystackSecretKey) {
        return res.status(500).json({ error: 'PAYSTACK_SECRET_KEY is not configured' });
      }
      const paystackData = await verifyWithPaystack(reference);
      if (String(paystackData?.status || '').toLowerCase() !== 'success') {
        return res.status(400).json({
          error: 'Payment was not successful',
          status: String(paystackData?.status || 'failed'),
        });
      }
      const paidAmountKobo = Number(paystackData?.amount || 0);
      const expectedAmountKobo = Math.round((Number(order.totalAmount) || 0) * 100);
      if (paidAmountKobo !== expectedAmountKobo || paystackData.currency !== 'NGN' || paystackData.reference !== reference || paystackData.domain !== (config.paystackSecretKey.startsWith('sk_live_') ? 'live' : 'test')) {
        return res.status(400).json({ error: 'Payment amount does not match order amount' });
      }
    }

    await fulfillPaidOrder(order, reference);
    return res.json({ message: 'Verified', orderId: resolvedOrderId, status: 'paid', reference });
  } catch (err) {
    console.error('verifyOrder', err);
    const statusCode = Number(err?.statusCode) || 500;
    return res.status(statusCode).json({ error: err.message || 'Verification failed' });
  }
}

/**
 * POST /api/orders/paystack-webhook
 * Paystack charge.success → auto-mark paid + issue ticket (no admin approval).
 * Expects raw JSON body when mounted with express.raw.
 */
export async function paystackWebhook(req, res) {
  try {
    const secret = config.paystackSecretKey;
    const signature = String(req.headers['x-paystack-signature'] || '');
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));

    if (!validSignature(rawBody,signature,secret)) return res.status(401).json({error:"Invalid Paystack signature"});
    if (secret) {
      const hash = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
      if (!signature || hash !== signature) {
        return res.status(401).json({ error: 'Invalid Paystack signature' });
      }
    }

    const payload = JSON.parse(rawBody.toString('utf8') || '{}');
    const event = String(payload?.event || '');
    const data = payload?.data || {};

    if (event !== 'charge.success') {
      return res.json({ received: true, ignored: true });
    }

    const reference = String(data.reference || '').trim();
    const customFields = Array.isArray(data.metadata?.custom_fields) ? data.metadata.custom_fields : [];
    const metadataOrderId =
      data.metadata?.orderId ||
      data.metadata?.order_id ||
      customFields.find((field) =>
        ['orderid', 'order_id'].includes(String(field?.variable_name || field?.display_name || '').toLowerCase())
      )?.value;
    let order = metadataOrderId ? await getOrderById(String(metadataOrderId)) : null;
    if (!order && reference) order = await getOrderByReference(reference);
    if (!order) {
      console.warn('[paystackWebhook] No order for reference', reference);
      return res.json({ received: true, orderFound: false });
    }

    if (!reference || order.reference !== reference) return res.status(409).json({error:'Reference mismatch'});
    if (data.currency !== 'NGN' || data.domain !== (secret.startsWith('sk_live_') ? 'live' : 'test')) return res.status(409).json({error:'Currency or environment mismatch'});
    if (reference) {
      const receipt = await query(
        `INSERT INTO "WebhookReceipt" (id, provider, reference, event)
         VALUES ($1, 'paystack', $2, $3)
         ON CONFLICT (provider, reference, event) DO NOTHING
         RETURNING id`,
        [createId(), reference, event],
      ).catch(() => null);
      if (receipt && !receipt.rows?.length && String(order.status || '').toLowerCase() === 'paid') {
        return res.json({ received: true, duplicate: true, orderId: order.id });
      }
    }

    if (String(data.status || '').toLowerCase() === 'success') {
      const paidAmountKobo = Number(data.amount || 0);
      const expectedAmountKobo = Math.round((Number(order.totalAmount) || 0) * 100);
      if (!Number.isSafeInteger(paidAmountKobo) || paidAmountKobo !== expectedAmountKobo) {
        console.warn('[paystackWebhook] Amount mismatch', {
          orderId: order.id,
          paidAmountKobo,
          expectedAmountKobo,
        });
        return res.status(400).json({ error: 'Amount mismatch' });
      }
      await fulfillPaidOrder(order, reference || order.reference);
    }

    return res.json({ received: true, orderId: order.id, status: 'paid' });
  } catch (err) {
    console.error('paystackWebhook', err);
    return res.status(500).json({ error: err.message || 'Webhook failed' });
  }
}

/** POST /api/orders/manual-payment-notify - body: orderId, email */
export async function notifyManualPayment(req, res) {
  try {
    const { orderId, email } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ error: 'orderId is required' });
    }

    const order = await getOrderById(orderId);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const buyerEmail = String(email || order.email || '').trim() || 'N/A';

    const eventMeta = await loadEventForTicketEmail(order.eventId);
    const notifyTo =
      (await eventModel.getOwnerEmail(order.eventId)) ||
      config.manualPaymentNotifyEmail ||
      null;
    if (!notifyTo) {
      return res.status(500).json({
        error: 'Could not notify organizer: no owner email for this event',
      });
    }
    const subject = `Payment requested (${String(order.id)})`;
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto;">
        <h2 style="color:#791A94;">Payment Notice</h2>
        <p>A buyer clicked "Paid" on checkout and reported a completed transfer.</p>
        <ul>
          <li><strong>Order ID:</strong> ${String(order.id)}</li>
          <li><strong>Event:</strong> ${String(eventMeta?.title || 'Unknown event')}</li>
          <li><strong>Amount:</strong> ₦${Number(order.totalAmount || 0).toLocaleString()}</li>
          <li><strong>Buyer name:</strong> ${String(order.fullName || 'N/A')}</li>
          <li><strong>Buyer email:</strong> ${buyerEmail}</li>
          <li><strong>Status:</strong> ${String(order.status || 'pending')}</li>
          <li><strong>Reference:</strong> ${String(order.reference || '')}</li>
        </ul>
      </div>
    `;
    await sendEmail({ to: notifyTo, subject, html });

    return res.json({ message: 'Manual payment notice sent' });
  } catch (err) {
    console.error('notifyManualPayment', err);
    return res.status(500).json({ error: err.message || 'Failed to send manual payment notice' });
  }
}
