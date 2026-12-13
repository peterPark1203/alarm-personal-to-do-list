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

// ── 세션 쿠키 (HMAC 서명, 90일) ───────────────────────────
// 구글 ID 토큰은 1시간이면 만료되므로 로그인 때 한 번만 쓰고
// 이후에는 서버가 발급한 장기 세션으로 인증한다.
const SESSION_DAYS = 90;
const COOKIE = 'sess';

const b64url = bytes =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
  );
}

async function signSession(user, secret) {
  const payload = {
    sub: user.sub, email: user.email, name: user.name, picture: user.picture,
    exp: Date.now() + SESSION_DAYS * 86400_000,
  };
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig  = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(body));
  return body + '.' + b64url(sig);
}

async function readSession(req, secret) {
  const raw = (req.headers.get('cookie') || '')
    .split(';').map(s => s.trim())
    .find(s => s.startsWith(COOKIE + '='));
  if (!raw) return null;

  const [body, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!body || !sig) return null;

  const valid = await crypto.subtle.verify(
    'HMAC', await hmacKey(secret), b64urlToBytes(sig), new TextEncoder().encode(body)
  );
  if (!valid) return null;

  try {
    const p = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
    if (!p.exp || p.exp <= Date.now()) return null;
    return p;
  } catch { return null; }
}

const cookieHeader = (value, maxAge) =>
  `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

async function requireUser(req, env) {
  // 1순위: 세션 쿠키
  const sess = await readSession(req, env.SESSION_SECRET);
  if (sess) return { user: { sub: sess.sub, email: sess.email, name: sess.name, picture: sess.picture } };

  // 2순위: 구글 ID 토큰 (쿠키가 막힌 환경 대비)
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') || '');
  if (!m) return { error: json({ error: 'no session' }, 401) };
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

  // 로그인: 구글 ID 토큰 → 장기 세션 쿠키 교환
  if (url.pathname === '/api/session') {
    if (req.method === 'POST') {
      let body;
      try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
      if (!body?.credential) return json({ error: 'missing credential' }, 400);

      let p;
      try { p = await verifyIdToken(body.credential, env.GOOGLE_CLIENT_ID); }
      catch (e) { return json({ error: 'invalid token', detail: e.message }, 401); }

      const user = { sub: p.sub, email: p.email, name: p.name, picture: p.picture };
      const cookie = await signSession(user, env.SESSION_SECRET);
      const res = json({ user });
      res.headers.append('set-cookie', cookieHeader(cookie, SESSION_DAYS * 86400));
      return res;
    }

    if (req.method === 'GET') {
      const sess = await readSession(req, env.SESSION_SECRET);
      if (!sess) return json({ error: 'no session' }, 401);
      return json({ user: { sub: sess.sub, email: sess.email, name: sess.name, picture: sess.picture } });
    }

    if (req.method === 'DELETE') {
      const res = json({ ok: true });
      res.headers.append('set-cookie', cookieHeader('', 0));
      return res;
    }

    return json({ error: 'method not allowed' }, 405);
  }

  if (url.pathname === '/api/todos') {
    const { user, error } = await requireUser(req, env);
    if (error) return error;
    const key = `todos:${user.sub}`;

    if (req.method === 'GET') {
      const stored = await env.TODOS.get(key, 'json');
      return json({
        user,
        todos: stored?.todos ?? [],
        meta: stored?.meta ?? {},
        updatedAt: stored?.updatedAt ?? 0,
      });
    }

    if (req.method === 'PUT') {
      let incoming;
      try { incoming = await req.json(); }
      catch { return json({ error: 'bad json' }, 400); }
      if (!Array.isArray(incoming?.todos)) return json({ error: 'todos must be an array' }, 400);
      if (incoming.todos.length > 2000)    return json({ error: 'too many items' }, 413);

      const stored = await env.TODOS.get(key, 'json');
      const merged = mergeTodos(stored?.todos ?? [], incoming.todos);

      // 내보내기 메타(시트 ID, 마지막 내보낸 주차)는 기기 간 공유되어야 한다
      const meta = { ...(stored?.meta ?? {}), ...(incoming.meta ?? {}) };
      if (meta.lastExportedWeek && stored?.meta?.lastExportedWeek) {
        // 주차는 뒤로 가지 않게 큰 값을 유지
        meta.lastExportedWeek = [meta.lastExportedWeek, stored.meta.lastExportedWeek].sort().pop();
      }

      const payload = { todos: merged, meta, updatedAt: Date.now() };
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
