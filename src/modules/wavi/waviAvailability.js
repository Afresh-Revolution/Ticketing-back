
// A configured key alone does not establish that the provider can serve requests.
// Cache and coalesce checks to avoid charging for a probe on every profile visit.
let cached = null;
let pending = null;
const identity = env => [env.OPENAI_API_KEY, env.WAVI_MODEL_ROUTINE || 'gpt-5-mini'].join(':');
export function markWaviUnavailable(env = process.env) {
  cached = { key: identity(env), available: false, until: Date.now() + 60000 };
}
export async function checkWaviAvailability(env = process.env) {
  if (env.WAVI_ENABLED !== 'true' || !env.OPENAI_API_KEY || (env.WAVI_PROVIDER || 'openai') !== 'openai') return false;
  const key = identity(env);
  if (cached?.key === key && cached.until > Date.now()) return cached.available;
  if (pending?.key === key) return pending.promise;
  const task = { key };
  task.promise = (async () => {
    let available = false;
    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: env.WAVI_MODEL_ROUTINE || 'gpt-5-mini', input: 'Reply OK.', max_output_tokens: 16, store: false }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      available = response.ok && !data.error && (data.status === 'completed' || data.status === 'incomplete');
    } catch { /* Unknown availability remains hidden. */ }
    // A chat failure that arrived during the probe takes precedence.
    if (cached?.key === key && cached.available === false && cached.until > Date.now()) return false;
    cached = { key, available, until: Date.now() + (available ? 300000 : 60000) };
    return available;
  })().finally(() => { if (pending === task) pending = null; });
  pending = task;
  return task.promise;
}
