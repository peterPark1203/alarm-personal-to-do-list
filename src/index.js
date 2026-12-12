// 2026-12-12 16:43:47
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISS  = ['accounts.google.com', 'https://accounts.google.com'];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// ── Google ID 토큰 검증 (JWKS + WebCrypto) ────────────────
let jwksCache = { keys: null, exp: 0 };

async function getJwks() {
  if (jwksCache.keys && Date.now() < jwksCache.exp) return jwksCache.keys;
  const res = await fetch(GOOGLE_JWKS);
  if (!res.ok) throw new Error('jwks fetch failed');
  const body = await res.json();
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  jwksCache = {
    keys: body.keys,
    exp: Date.now() + (maxAge ? +maxAge[1] * 1000 : 3600_000),
  };
  return body.keys;
}

const b64urlToBytes = s => {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad + '='.repeat((4 - (pad.length % 4)) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};

async function verifyIdToken(token, clientId) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');

  const header  = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));

  const jwk = (await getJwks()).find(k => k.kid === header.kid);
  if (!jwk) throw new Error('unknown key id');

  const key = await crypto.subtle.importKey(
    'jwk', jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['verify']
  );

  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1])
  );
  if (!valid) throw new Error('bad signature');

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now)                   throw new Error('token expired');
  if (!GOOGLE_ISS.includes(payload.iss))    throw new Error('bad issuer');
  if (clientId && payload.aud !== clientId) throw new Error('bad audience');
  if (!payload.sub)                         throw new Error('no subject');

  return payload;
}

async function requireUser(req, env) {
  const auth = req.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m) return { error: json({ error: 'missing token' }, 401) };
  try {
    const p = await verifyIdToken(m[1], env.GOOGLE_CLIENT_ID);
    return { user: { sub: p.sub, email: p.email, name: p.name, picture: p.picture } };
  } catch (e) {
    return { error: json({ error: 'invalid token', detail: e.message }, 401) };
  }
}

// ── 동기화 병합: id 기준 합집합, updatedAt 큰 쪽 승리 ──────
const TOMBSTONE_TTL = 30 * 24 * 3600 * 1000;

function mergeTodos(a = [], b = []) {
  const map = new Map();
  for (const t of [...a, ...b]) {
    if (!t || !t.id) continue;
    const prev = map.get(t.id);
    if (!prev || (t.updatedAt || 0) > (prev.updatedAt || 0)) map.set(t.id, t);
  }
  const cutoff = Date.now() - TOMBSTONE_TTL;
  return [...map.values()].filter(t => !(t.deleted && (t.updatedAt || 0) < cutoff));
}

// ── API ───────────────────────────────────────────────────
async function handleApi(req, env, url) {
  if (url.pathname === '/api/config') {
    return json({ clientId: env.GOOGLE_CLIENT_ID || null });
  }

  if (url.pathname === '/api/todos') {
    const { user, error } = await requireUser(req, env);
    if (error) return error;
    const key = `todos:${user.sub}`;

    if (req.method === 'GET') {
      const stored = await env.TODOS.get(key, 'json');
      return json({ user, todos: stored?.todos ?? [], updatedAt: stored?.updatedAt ?? 0 });
    }

    if (req.method === 'PUT') {
      let incoming;
      try { incoming = await req.json(); }
      catch { return json({ error: 'bad json' }, 400); }
      if (!Array.isArray(incoming?.todos)) return json({ error: 'todos must be an array' }, 400);
      if (incoming.todos.length > 2000)    return json({ error: 'too many items' }, 413);

      const stored = await env.TODOS.get(key, 'json');
      const merged = mergeTodos(stored?.todos ?? [], incoming.todos);
      const payload = { todos: merged, updatedAt: Date.now() };
      await env.TODOS.put(key, JSON.stringify(payload));
      return json({ user, ...payload });
    }

    return json({ error: 'method not allowed' }, 405);
  }

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return handleApi(req, env, url);
    return env.ASSETS.fetch(req);
  },
};
