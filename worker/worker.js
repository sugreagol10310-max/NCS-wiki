const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
const LOCK_TTL_SECONDS = 20 * 60;

function cors(origin, env) {
  const allowed = env.ALLOWED_ORIGIN || '*';
  return {
    'Access-Control-Allow-Origin': allowed === '*' ? '*' : (origin === allowed ? origin : allowed),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function json(data, status, origin, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(origin, env) }
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin, env) });
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/check') {
      return json({ error: 'Not found' }, 404, origin, env);
    }
    if (env.ALLOWED_ORIGIN && env.ALLOWED_ORIGIN !== '*' && origin !== env.ALLOWED_ORIGIN) {
      return json({ error: 'Origin not allowed' }, 403, origin, env);
    }

    if (!env.NCS_REFRESH_KV || !env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO || !env.PAGES_META_URL) {
      return json({ error: 'Worker environment is incomplete' }, 500, origin, env);
    }

    let meta = null;
    try {
      const response = await fetch(`${env.PAGES_META_URL}?_=${Date.now()}`, { cache: 'no-store' });
      if (response.ok) meta = await response.json();
    } catch (_) {}

    const updatedAt = meta?.updatedAt || null;
    const age = updatedAt ? Date.now() - Date.parse(updatedAt) : Infinity;
    if (Number.isFinite(age) && age < THREE_HOURS_MS) {
      return json({ status: 'fresh', updatedAt, ageMs: age }, 200, origin, env);
    }

    const lockKey = 'ncs-wiki-refresh-lock';
    const existingLock = await env.NCS_REFRESH_KV.get(lockKey);
    if (existingLock) {
      return json({ status: 'already_running', updatedAt, ageMs: age }, 200, origin, env);
    }

    // Short-lived lock prevents many visitors from dispatching duplicate workflows.
    await env.NCS_REFRESH_KV.put(lockKey, new Date().toISOString(), { expirationTtl: LOCK_TTL_SECONDS });

    const api = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW_ID || 'refresh-ncs-data.yml'}/dispatches`;
    const dispatch = await fetch(api, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: env.GITHUB_BRANCH || 'main' })
    });

    if (!dispatch.ok) {
      await env.NCS_REFRESH_KV.delete(lockKey);
      const detail = await dispatch.text();
      return json({ status: 'dispatch_failed', httpStatus: dispatch.status, detail: detail.slice(0, 500), updatedAt }, 502, origin, env);
    }

    return json({ status: 'dispatched', updatedAt, ageMs: age }, 202, origin, env);
  }
};
