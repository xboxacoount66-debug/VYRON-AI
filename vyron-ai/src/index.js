import { listModels } from './ai.js';
import { handleChat, getConversation, saveReply } from './chat.js';
import { handleImage } from './images.js';
import { HttpError, json, readJson, requireId, requireText, authenticate } from './security.js';

export const VERSION = '1.0.0';

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  const method = request.method;
  const [resource, id, action] = url.pathname.slice(5).split('/');

  if (!env.DB) throw new HttpError(503, 'The D1 database binding "DB" is missing.', 'setup');
  const owner = await authenticate(request, env);
  const db = env.DB;

  if (resource === 'config' && method === 'GET')
    return json({ version: VERSION, models: listModels(env), features: { images: Boolean(env.AI) } });

  if (resource === 'images' && id === 'generate' && method === 'POST') return handleImage(request, env, owner);

  if (resource === 'chat' && method === 'POST') return handleChat(request, env, ctx, owner);

  if (resource === 'conversations') {
    if (!id && method === 'GET') {
      const { results } = await db.prepare('SELECT id, title, tool, created_at, updated_at FROM conversations WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 200').bind(owner).all();
      return json({ conversations: results });
    }
    if (!id && method === 'DELETE') {
      await db.batch([
        db.prepare('DELETE FROM attachments WHERE message_id IN (SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.owner_id = ?)').bind(owner),
        db.prepare('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE owner_id = ?)').bind(owner),
        db.prepare('DELETE FROM conversations WHERE owner_id = ?').bind(owner),
      ]);
      return json({ ok: true });
    }
    const conversation = await getConversation(db, owner, id);
    if (!action && method === 'GET') {
      const [messages, files] = await db.batch([
        db.prepare('SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY rowid').bind(id),
        db.prepare('SELECT a.message_id, a.name, a.mime FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.conversation_id = ?').bind(id),
      ]);
      return json({
        conversation: { id, title: conversation.title, tool: conversation.tool },
        messages: messages.results.map((m) => ({ ...m, files: files.results.filter((f) => f.message_id === m.id) })),
      });
    }
    if (!action && method === 'PATCH') {
      const title = requireText((await readJson(request)).title, 100, 'Title').trim();
      await db.prepare('UPDATE conversations SET title = ? WHERE id = ?').bind(title, id).run();
      return json({ ok: true });
    }
    if (!action && method === 'DELETE') {
      await db.batch([
        db.prepare('DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)').bind(id),
        db.prepare('DELETE FROM messages WHERE conversation_id = ?').bind(id),
        db.prepare('DELETE FROM conversations WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }
    if (action === 'stop' && method === 'POST') {
      const body = await readJson(request);
      const messageId = requireId(body.messageId);
      const content = requireText(body.content, 200_000, 'Content');
      const existing = await db.prepare('SELECT conversation_id, role FROM messages WHERE id = ?').bind(messageId).first();
      if (existing && (existing.conversation_id !== id || existing.role !== 'assistant')) throw new HttpError(400, 'Invalid message');
      await saveReply(db, id, messageId, content, true);
      return json({ ok: true });
    }
  }

  if (resource === 'memories') {
    if (!id && method === 'GET') {
      const { results } = await db.prepare('SELECT id, content, updated_at FROM memories WHERE owner_id = ? ORDER BY updated_at DESC').bind(owner).all();
      return json({ memories: results });
    }
    if (!id && method === 'POST') {
      const content = requireText((await readJson(request)).content, 500, 'Memory').trim();
      const { n } = await db.prepare('SELECT COUNT(*) AS n FROM memories WHERE owner_id = ?').bind(owner).first();
      if (n >= 50) throw new HttpError(409, 'Memory is full (50). Delete one first.');
      const now = Date.now();
      await db.prepare('INSERT INTO memories (id, owner_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), owner, content, now, now).run();
      return json({ ok: true }, 201);
    }
    if (id && (method === 'PATCH' || method === 'DELETE')) {
      requireId(id);
      const statement = method === 'DELETE'
        ? db.prepare('DELETE FROM memories WHERE id = ? AND owner_id = ?').bind(id, owner)
        : db.prepare('UPDATE memories SET content = ?, updated_at = ? WHERE id = ? AND owner_id = ?')
          .bind(requireText((await readJson(request)).content, 500, 'Memory').trim(), Date.now(), id, owner);
      const { meta } = await statement.run();
      if (!meta.changes) throw new HttpError(404, 'Memory not found');
      return json({ ok: true });
    }
  }

  throw new HttpError(404, 'Not found');
}

// CORS: browsers may call the API only from the GitHub Pages site (or ALLOWED_ORIGIN, comma separated) or this Worker's own origin.
// Requests with no Origin header (not a browser page) are still allowed; they need the access code like everything else.
const DEFAULT_ORIGIN = 'https://xboxacoount66-debug.github.io';
const allowedOrigins = (env) => (env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);

async function handle(request, env, ctx) {
  try {
    return await route(request, env, ctx);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, code: err.code }, err.status);
    console.error(err);
    const setup = /no such table/i.test(err?.message || '');
    return json({ error: setup ? 'Database tables are missing. Run schema.sql against D1.' : 'Something went wrong.', code: setup ? 'setup' : undefined }, setup ? 503 : 500);
  }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin');
    const allowed = Boolean(origin) && (origin === new URL(request.url).origin || allowedOrigins(env).includes(origin));
    if (origin && !allowed) return json({ error: 'Origin not allowed' }, 403); // also rejects preflights from other sites

    const cors = allowed ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    } : null;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors || {} });

    const response = await handle(request, env, ctx);
    if (!cors) return response;
    const out = new Response(response.body, response); // copy so headers can be added
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
