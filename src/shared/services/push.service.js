import { query, transaction, createId } from '../config/db.js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export async function savePushToken({ token, email, userId, appVersion, platform }) {
  const value = String(token || '').trim();
  if (!value.startsWith('ExponentPushToken[') && !value.startsWith('ExpoPushToken[')) return;
  const normalizedEmail = String(email || '').trim().toLowerCase() || null;
  await query(
    `INSERT INTO push_tokens (token, email, user_id, trending_enabled, app_version, platform, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (token) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, push_tokens.email),
           user_id = COALESCE(EXCLUDED.user_id, push_tokens.user_id),
           trending_enabled = EXCLUDED.trending_enabled,
           app_version = COALESCE(EXCLUDED.app_version, push_tokens.app_version),
           platform = COALESCE(EXCLUDED.platform, push_tokens.platform),
           updated_at = NOW()`,
    // The account-wide push switch is the only push opt-in. Once a device is
    // registered, it receives all notification categories.
    [value, normalizedEmail, userId != null ? String(userId) : null, true,
      /^\d+(\.\d+){0,3}$/.test(String(appVersion || '')) ? String(appVersion) : null,
      ['ios', 'android'].includes(String(platform || '').toLowerCase()) ? String(platform).toLowerCase() : null]
  );
}

/** Queue a trending announcement; additional newly trending events are spaced one day apart. */
export async function queueTrendingEventPush(eventId, eventTitle) {
  if (!eventId || !eventTitle) return;
  await transaction(async () => {
    const scheduled = await query(
      `SELECT MAX(available_at) AS last_at FROM notification_deliveries
       WHERE kind='trending' AND push_status NOT IN ('suppressed','expired','failed')`,
    );
    const lastAt = scheduled.rows?.[0]?.last_at;
    const result = await query(
      `SELECT DISTINCT user_id FROM push_tokens
       WHERE user_id IS NOT NULL ORDER BY user_id`,
    );
    if (!result.rows.length) return;
    const deliveryAt = lastAt
      ? new Date(Math.max(Date.now(), new Date(lastAt).getTime() + 24 * 60 * 60 * 1000))
      : new Date();
    for (const { user_id: userId } of result.rows) {
      await query(
        `INSERT INTO notification_deliveries
         (id,user_id,event_id,dedupe_key,kind,title,body,available_at,push_next_at,push_status)
         VALUES($1,$2,$3,$4,'trending','Trending this week',$5,$6,$6,'queued')
         ON CONFLICT(dedupe_key) DO NOTHING`,
        [createId(),String(userId),String(eventId),`trending:${eventId}:${userId}`,`${eventTitle} is trending on GateWav.`,deliveryAt],
      );
    }
  });
}

export async function sendPushToEmail(email, { title, body, data }) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || !title) return;
  let rows = [];
  try {
    const result = await query(
      `SELECT token FROM push_tokens WHERE email = $1 AND user_id IS NOT NULL`,
      [normalized]
    );
    rows = result.rows || [];
  } catch (err) {
    console.error('[push] lookup:', err.message);
    return;
  }
  if (!rows.length) return;
  for (let index = 0; index < rows.length; index += 100) {
    const batch = rows.slice(index, index + 100);
    const messages = batch.map((row) => ({
      to: row.token,
      title,
      body: body || '',
      data: data || {},
      channelId: 'updates',
      sound: 'default',
    }));
    try {
      const res = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(15000),
      });
      const result = await res.json();
      if (!res.ok || !Array.isArray(result.data) || result.data.length !== batch.length) {
        throw new Error(`Expo push returned ${res.status}`);
      }
      for (let i = 0; i < result.data.length; i += 1) {
        const ticket = result.data[i];
        if (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
          await query('DELETE FROM push_tokens WHERE token = $1', [batch[i].token]);
        } else if (ticket.status !== 'ok') {
          console.error('[push] provider rejected notification:', ticket.message || ticket.details?.error || 'unknown');
        }
      }
    } catch (err) {
      console.error('[push] send:', err.message);
    }
  }
}

export function paymentDecisionCopy(status, subject) {
  const next = String(status || '').toLowerCase();
  if (next === 'paid' || next === 'approved') {
    return {
      title: 'Payment approved',
      body: `Your ${subject} payment was approved.`,
    };
  }
  if (next === 'cancelled' || next === 'rejected') {
    return {
      title: 'Payment not approved',
      body: `Your ${subject} payment was not approved.`,
    };
  }
  return {
    title: 'Payment update',
    body: `Your ${subject} payment is now ${next || 'updated'}.`,
  };
}
