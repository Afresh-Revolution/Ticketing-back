export function statusForTransfer(status) {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'success') return 'completed';
  if (normalized === 'failed' || normalized === 'reversed') return 'rejected';
  return 'pending';
}
