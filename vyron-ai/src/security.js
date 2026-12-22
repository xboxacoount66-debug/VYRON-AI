export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function requireId(value) {
  if (typeof value !== 'string' || !ID_RE.test(value)) throw new HttpError(400, 'Invalid identifier');
  return value;
}

export function requireText(value, max, label = 'Text') {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label} is required`);
  if (value.length > max) throw new HttpError(413, `${label} is too long (max ${max} characters)`);
  return value;
}

export async function readJson(request, maxBytes = 3_000_000) {
  if (!(request.headers.get('Content-Type') || '').includes('application/json'))
    throw new HttpError(415, 'Expected application/json');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Empty body');
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) throw new HttpError(413, 'Request is too large');
    chunks.push(value);
  }
  try {
    const body = JSON.parse(await new Blob(chunks).text());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw new HttpError(400, 'Invalid JSON'); }
}

export async function rateLimit(db, key, limit, windowMs = 60_000, message = 'Too many requests. Wait a minute and try again.') {
  const now = Date.now();
  const row = await db.prepare(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ? THEN ? ELSE reset_at END
     RETURNING count`).bind(key, now + windowMs, now, now, now + windowMs).first();
  if (row.count > limit) throw new HttpError(429, message);
}

const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

async function matchesCode(given, expected) {
  const [a, b] = await Promise.all([sha(given), sha(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Separate access codes map to separate owner IDs. Each account's conversations
// and memories are isolated by the owner_id used throughout the existing API.
export async function authenticate(request, env) {
  if (!env.ACCESS_CODE) throw new HttpError(503, 'ACCESS_CODE is not set on the server.', 'setup');
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  const ownerMatch = await matchesCode(given, env.ACCESS_CODE);
  if (ownerMatch) return 'owner';

  if (env.FRIEND_ACCESS_CODE) {
    const friendMatch = await matchesCode(given, env.FRIEND_ACCESS_CODE);
    if (friendMatch) return 'owen';
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  await rateLimit(env.DB, `auth:${ip}`, 10);
  throw new HttpError(401, 'Wrong access code', 'auth');
}
