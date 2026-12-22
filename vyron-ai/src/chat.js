import { PROVIDERS, pickModel, FILE_CHAR_LIMIT } from './ai.js';
import { buildSystem, TOOLS } from './prompts.js';
import { validateAttachments } from './files.js';
import { HttpError, SECURITY_HEADERS, readJson, requireId, requireText, rateLimit } from './security.js';

const HISTORY_MESSAGES = 30;
const DEFAULT_CONTEXT_CHARS = 40_000; // roughly 10k tokens; override with MAX_CONTEXT_CHARS
const RETRY_ATTEMPTS = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isRetryable = (err) => err?.retryable === true || (!(err instanceof HttpError) && err?.name !== 'AbortError');

// Cut the middle out of one long text so the start and the end both survive.
function clip(text, max) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  return `${text.slice(0, head)}\n\n[… ${text.length - max} characters left out because the message was too long …]\n\n${text.slice(text.length - (max - head))}`;
}
const sizeOf = (m) => m.content.length + (m.files || []).reduce((n, f) => n + (f.mime === 'text/plain' ? Math.min(Math.floor(f.data.length * 0.75), FILE_CHAR_LIMIT) : 0), 0);

// Keep the newest messages that fit the budget. The newest message is always kept (shortened if it alone is too big).
export function fitContext(messages, budget) {
  const kept = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const size = sizeOf(m);
    if (!kept.length) {
      const room = Math.max(2000, budget - (size - m.content.length));
      kept.unshift(m.content.length > room ? { ...m, content: clip(m.content, room) } : m);
      used += Math.min(size, budget);
    } else if (used + size <= budget) { kept.unshift(m); used += size; }
    else break;
  }
  while (kept.length > 1 && kept[0].role === 'assistant') kept.shift(); // a conversation must start with the user
  return kept;
}

export async function getConversation(db, owner, id) {
  const row = await db.prepare('SELECT * FROM conversations WHERE id = ? AND owner_id = ?').bind(requireId(id), owner).first();
  if (!row) throw new HttpError(404, 'Conversation not found');
  return row;
}

// Writes the reply and drops any older reply to the same prompt (regenerate).
// overwrite=true is used by Stop, so the text the user saw wins over the server's copy.
export function saveReply(db, conversationId, messageId, content, overwrite = false) {
  const now = Date.now();
  return db.batch([
    db.prepare(`DELETE FROM messages WHERE conversation_id = ? AND role = 'assistant' AND id != ?
      AND rowid > (SELECT MAX(rowid) FROM messages WHERE conversation_id = ? AND role = 'user')`).bind(conversationId, messageId, conversationId),
    db.prepare(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)
      ON CONFLICT(id) DO ${overwrite ? 'UPDATE SET content = excluded.content' : 'NOTHING'}`).bind(messageId, conversationId, content, now),
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').bind(now, conversationId),
  ]);
}

async function loadHistory(db, conversationId, regenerate, budget) {
  const { results } = await db.prepare(
    'SELECT id, role, content FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?')
    .bind(conversationId, HISTORY_MESSAGES).all();
  let rows = results;
  if (regenerate) while (rows[0]?.role === 'assistant') rows = rows.slice(1);
  rows = rows.reverse();
  while (rows[0]?.role === 'assistant') rows.shift();
  // Providers require alternating roles; a stopped or failed turn can leave two user messages in a row.
  const merged = [];
  const marks = rows.map(() => '?').join(',');
  const stored = rows.length
    ? (await db.prepare(`SELECT message_id, name, mime, data FROM attachments WHERE message_id IN (${marks})`).bind(...rows.map((m) => m.id)).all()).results
    : [];
  for (const m of rows) {
    const files = stored.filter((f) => f.message_id === m.id);
    const prev = merged.at(-1);
    if (prev?.role === m.role) { prev.content += `\n\n${m.content}`; prev.files.push(...files); }
    else merged.push({ role: m.role, content: m.content, files });
  }
  return fitContext(merged, budget);
}

export async function handleChat(request, env, ctx, owner) {
  const db = env.DB;
  const body = await readJson(request);
  await rateLimit(db, `chat:${owner}`, Number(env.RATE_LIMIT_PER_MINUTE) || 20);
  const model = pickModel(env, body.model); // fail before storing anything
  const regenerate = body.regenerate === true;
  const tool = Object.hasOwn(TOOLS, body.tool) ? body.tool : null;

  let conversation = body.conversationId ? await getConversation(db, owner, body.conversationId) : null;
  let userMessage = null;

  if (regenerate) {
    if (!conversation) throw new HttpError(400, 'Nothing to regenerate');
  } else {
    const files = validateAttachments(body.attachments);
    const content = files.length && !body.message?.trim() ? 'Please look at the attached file.' : requireText(body.message, 100_000, 'Message');
    const now = Date.now();
    const writes = [];
    if (!conversation) {
      const title = (String(body.title || content).replace(/\s+/g, ' ').trim()).slice(0, 60);
      conversation = { id: crypto.randomUUID(), title, tool, created_at: now, updated_at: now };
      writes.push(db.prepare('INSERT INTO conversations (id, owner_id, title, tool, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(conversation.id, owner, title, tool, now, now));
    }
    userMessage = { id: crypto.randomUUID(), content };
    writes.push(db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
      .bind(userMessage.id, conversation.id, content, now));
    for (const f of files)
      writes.push(db.prepare('INSERT INTO attachments (id, message_id, name, mime, data) VALUES (?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), userMessage.id, f.name, f.mime, f.data));
    writes.push(db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').bind(now, conversation.id));
    await db.batch(writes);
  }

  const history = await loadHistory(db, conversation.id, regenerate, Number(env.MAX_CONTEXT_CHARS) || DEFAULT_CONTEXT_CHARS);
  if (!history.length) throw new HttpError(400, 'Nothing to answer');
  const memories = body.useMemory === false ? [] :
    (await db.prepare('SELECT content FROM memories WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 50').bind(owner).all()).results.map((r) => r.content);
  const system = buildSystem(env, { tool: conversation.tool, length: body.length, tone: body.tone, memories });

  const messageId = crypto.randomUUID();
  const abort = new AbortController();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  let gone = false;
  const send = async (event, data) => {
    if (gone) return;
    try { await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
    catch { gone = true; abort.abort(); }
  };
  writer.closed.catch(() => { gone = true; abort.abort(); });

  ctx.waitUntil((async () => {
    let reply = '';
    let failure = null;
    await send('meta', { conversationId: conversation.id, title: conversation.title, messageId, userMessageId: userMessage?.id });
    try {
      // Temporary failures (busy, 5xx, network) are retried, but only before any text has been sent.
      for (let attempt = 1; ; attempt++) {
        try {
          for await (const text of PROVIDERS[model.provider].stream(env, model.model, system, history, abort.signal)) {
            reply += text;
            await send('delta', { text });
            if (gone) break;
          }
          break;
        } catch (err) {
          if (reply || gone || attempt >= RETRY_ATTEMPTS || !isRetryable(err)) throw err;
          console.error('AI request failed, retrying', { provider: model.provider, model: model.model, attempt, detail: String(err?.message || err).slice(0, 200) });
          await send('status', { message: `The AI is busy. Trying again (${attempt}/${RETRY_ATTEMPTS - 1})…` });
          await sleep((env.RETRY_DELAY_MS === undefined ? 700 : Number(env.RETRY_DELAY_MS)) * attempt);
        }
      }
      if (!reply && !gone) failure = 'The model returned an empty reply. Try rephrasing or try again.';
    } catch (err) {
      if (!gone) {
        console.error('AI request failed', { provider: model.provider, model: model.model, detail: String(err?.message || err).slice(0, 300) });
        failure = err instanceof HttpError ? err.message : 'The AI request failed. Try again in a moment.';
      }
    }
    try {
      if (reply) await saveReply(db, conversation.id, messageId, reply);
    } catch (err) {
      console.error(err);
      failure = 'The reply could not be saved.';
    }
    if (failure) await send('error', { message: failure });
    else await send('done', {});
    if (!gone) await writer.close().catch(() => {});
  })());

  return new Response(readable, { headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8' } });
}
