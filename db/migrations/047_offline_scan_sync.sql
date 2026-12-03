ALTER TABLE "ScanLog" ADD COLUMN IF NOT EXISTS "offlineScanId" TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS offline_scan_syncs (
  scan_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'accepted', 'conflict')),
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ
);

ALTER TABLE offline_scan_syncs ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;
UPDATE offline_scan_syncs SET scanned_at = created_at WHERE scanned_at IS NULL;
ALTER TABLE offline_scan_syncs ALTER COLUMN scanned_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS offline_scan_syncs_event_time_idx
  ON offline_scan_syncs (event_id, created_at DESC);
