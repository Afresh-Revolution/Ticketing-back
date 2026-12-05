import { query, createId } from '../../shared/config/db.js';

export const APP_UPDATE_GRACE_MS = 12 * 60 * 60 * 1000;

const STORE_URLS = {
  ios: process.env.APP_IOS_STORE_URL || 'https://apps.apple.com/app/gatewav/id6804691930',
  android: process.env.APP_ANDROID_STORE_URL || 'https://play.google.com/store/apps/details?id=com.gatewav.mobile',
};

function releaseConfig(platform) {
  const prefix = platform === 'ios' ? 'APP_IOS' : 'APP_ANDROID';
  const version = String(process.env[`${prefix}_LATEST_VERSION`] || '').trim();
  if (!/^\d+(\.\d+){0,3}$/.test(version)) return null;
  const rawAvailableAt = String(process.env[`${prefix}_AVAILABLE_AT`] || '').trim();
  const parsedAvailableAt = rawAvailableAt ? new Date(rawAvailableAt) : null;
  return {
    platform,
    version,
    availableAt: parsedAvailableAt && Number.isFinite(parsedAvailableAt.getTime()) ? parsedAvailableAt : null,
    storeUrl: STORE_URLS[platform],
  };
}

export function compareAppVersions(left, right) {
  const parse = (value) => String(value || '').match(/^\d+(?:\.\d+){0,3}/)?.[0]
    .split('.').map((part) => Number(part)) || null;
  const a = parse(left);
  const b = parse(right);
  if (!a) return -1;
  if (!b) return 1;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] || 0) - (b[index] || 0);
    if (delta) return delta < 0 ? -1 : 1;
  }
  return 0;
}

export function parseAppUpdateSource(source) {
  const [platform, version] = String(source || '').split('|');
  if (!['ios', 'android'].includes(platform) || !version) return null;
  return { platform, version };
}

export async function getActiveAppUpdate(platform) {
  const config = releaseConfig(platform);
  if (!config) return null;
  const result = await query(
    `INSERT INTO app_update_releases(platform,version,available_at,store_url)
     VALUES($1,$2,COALESCE($3::timestamptz,NOW()),$4)
     ON CONFLICT(platform,version) DO UPDATE SET
       available_at=COALESCE($3::timestamptz,app_update_releases.available_at),
       store_url=EXCLUDED.store_url
     RETURNING platform,version,available_at,store_url`,
    [config.platform, config.version, config.availableAt?.toISOString() || null, config.storeUrl],
  );
  return result.rows[0] || null;
}

export async function getAppUpdateStatus(platform, installedVersion) {
  const release = await getActiveAppUpdate(platform);
  if (!release) return { updateAvailable: false, reminderDue: false };
  const remindAt = new Date(new Date(release.available_at).getTime() + APP_UPDATE_GRACE_MS);
  const updateAvailable = compareAppVersions(installedVersion, release.version) < 0;
  return {
    updateAvailable,
    reminderDue: updateAvailable && Date.now() >= remindAt.getTime(),
    latestVersion: release.version,
    availableAt: new Date(release.available_at).toISOString(),
    remindAt: remindAt.toISOString(),
    storeUrl: release.store_url,
    message: 'Update GateWav to get the latest assistive features and improvements.',
  };
}

export async function getStaleDeviceTokens(userId, platform, latestVersion) {
  const rows = (await query(
    'SELECT token,app_version FROM push_tokens WHERE user_id=$1 AND platform=$2',
    [String(userId), platform],
  )).rows;
  return rows.filter((row) => !row.app_version || compareAppVersions(row.app_version, latestVersion) < 0);
}

export async function queueAvailableAppUpdateNotifications(now = new Date()) {
  for (const platform of ['ios', 'android']) {
    const release = await getActiveAppUpdate(platform);
    if (!release) continue;
    const notifyAt = new Date(new Date(release.available_at).getTime() + APP_UPDATE_GRACE_MS);
    if (notifyAt > now) continue;
    const devices = (await query(
      `SELECT user_id,app_version FROM push_tokens
       WHERE user_id IS NOT NULL AND platform=$1`,
      [platform],
    )).rows;
    const userIds = [...new Set(devices
      .filter((row) => !row.app_version || compareAppVersions(row.app_version, release.version) < 0)
      .map((row) => String(row.user_id)))];
    for (const userId of userIds) {
      await query(
        `INSERT INTO notification_deliveries
         (id,user_id,dedupe_key,kind,title,body,available_at,push_next_at,push_status,source_start)
         VALUES($1,$2,$3,'app_update','Updates available',$4,$5,$5,'queued',$6)
         ON CONFLICT(dedupe_key) DO NOTHING`,
        [
          createId(), userId, `app-update:${platform}:${release.version}:${userId}`,
          'A GateWav update is available. Update to get new assistive features and improvements.',
          notifyAt, `${platform}|${release.version}`,
        ],
      );
    }
  }
}
