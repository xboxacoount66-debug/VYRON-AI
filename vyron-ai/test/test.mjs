// Run with: npm test  (Node 22+). The AI provider is faked here only; the app itself never fakes replies.
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { renderMarkdown } from '../public/js/markdown.js';
import { createD1 } from './d1.mjs';

let upstream;
let lastSent;
const sseBody = (text) => new Response(text).body;
globalThis.fetch = async (url, init) => { lastSent = { url, body: JSON.parse(init.body) }; return upstream(); };
const ok = (words) => () => new Response(sseBody(words.map((w) =>
  `data: ${JSON.stringify({ type: 'content_block_delta', delta: { text: w } })}\n\n`).join('')));

const env = { DB: createD1(), ACCESS_CODE: 'secret', AI_PROVIDER: 'anthropic', AI_MODEL: 'test-model', ANTHROPIC_API_KEY: 'sk-test' };
const jobs = [];
const ctx = { waitUntil: (p) => jobs.push(p) };

async function call(path, { method = 'GET', body, code = 'secret', e = env } = {}) {
  const res = await worker.fetch(new Request(`https://x/api/${path}`, {
    method, headers: { Authorization: `Bearer ${code}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  }), e, ctx);
  const text = await res.text();
  await Promise.all(jobs);
  return { status: res.status, text, data: res.headers.get('content-type').includes('json') ? JSON.parse(text) : null };
}
const meta = (r) => JSON.parse(r.text.match(/event: meta\ndata: (.*)/)[1]);
const get = async (id) => (await call(`conversations/${id}`)).data.messages;
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('✓', name); }
console.error = () => {};

let id;
await test('rejects wrong code and missing setup', async () => {
  assert.equal((await call('config', { code: 'no' })).status, 401);
  assert.equal((await call('config', { e: { ...env, ACCESS_CODE: '' } })).data.code, 'setup');
});
await test('no API key gives a setup error and stores nothing', async () => {
  const r = await call('chat', { method: 'POST', body: { message: 'hi' }, e: { ...env, ANTHROPIC_API_KEY: '' } });
  assert.equal(r.data.code, 'setup');
  assert.equal((await call('conversations')).data.conversations.length, 0);
});
await test('config never exposes secrets', async () => {
  assert.ok(!(await call('config')).text.includes('sk-test'));
});
await test('streams, saves and keeps context', async () => {
  upstream = ok(['Hel', 'lo']);
  const r = await call('chat', { method: 'POST', body: { message: 'first' } });
  assert.match(r.text, /event: delta[\s\S]*event: done/);
  id = meta(r).conversationId;
  await call('chat', { method: 'POST', body: { message: 'second', conversationId: id } });
  assert.deepEqual(lastSent.body.messages.map((m) => m.content), ['first', 'Hello', 'second']);
  assert.equal((await get(id)).length, 4);
});
await test('regenerate replaces the last reply', async () => {
  upstream = ok(['New answer']);
  await call('chat', { method: 'POST', body: { regenerate: true, conversationId: id } });
  const m = await get(id);
  assert.equal(m.length, 4);
  assert.equal(m.at(-1).content, 'New answer');
});
await test('failed regenerate keeps the old reply; errors hide provider detail', async () => {
  upstream = () => new Response('internal sk-test detail', { status: 401 });
  const r = await call('chat', { method: 'POST', body: { regenerate: true, conversationId: id } });
  assert.match(r.text, /API key was rejected/);
  assert.ok(!r.text.includes('detail'));
  assert.equal((await get(id)).at(-1).content, 'New answer');
});
await test('stop stores exactly the partial text', async () => {
  upstream = ok(['a long full reply']);
  const r = await call('chat', { method: 'POST', body: { message: 'third', conversationId: id } });
  await call(`conversations/${id}/stop`, { method: 'POST', body: { messageId: meta(r).messageId, content: 'a long' } });
  const m = await get(id);
  assert.equal(m.length, 6);
  assert.equal(m.at(-1).content, 'a long');
});
await test('tool prompt, preferences and memory reach the model', async () => {
  upstream = ok(['x']);
  await call('memories', { method: 'POST', body: { content: 'I like metric' } });
  await call('chat', { method: 'POST', body: { message: 'hola', tool: 'translator', length: 'concise' } });
  for (const part of ['VYRON Translator', 'Keep answers short', 'I like metric']) assert.ok(lastSent.body.system.includes(part), part);
});
await test('memories edit and delete', async () => {
  const [m] = (await call('memories')).data.memories;
  await call(`memories/${m.id}`, { method: 'PATCH', body: { content: 'changed' } });
  assert.equal((await call('memories')).data.memories[0].content, 'changed');
  assert.equal((await call(`memories/${m.id}`, { method: 'DELETE' })).status, 200);
});
await test('attachments are content-checked', async () => {
  const send = (mime, data) => call('chat', { method: 'POST', body: { message: 'f', attachments: [{ name: 'a', mime, data: btoa(data) }] } });
  assert.equal((await send('image/png', 'not a png')).status, 415);
  assert.equal((await send('text/html', '<b>')).status, 415);
  assert.equal((await send('text/plain', 'x'.repeat(200_001))).status, 413);
  assert.equal((await send('application/pdf', '%PDF-1.4')).status, 200);
  assert.equal(lastSent.body.messages[0].content[0].type, 'document');
  await send('text/plain', 'file words');
  assert.ok(lastSent.body.messages[0].content.includes('file words'));
});
await test('OpenAI-compatible and Workers AI adapters parse their streams', async () => {
  upstream = () => new Response(sseBody('data: {"choices":[{"delta":{"content":"oa"}}]}\n\ndata: [DONE]\n\n'));
  const openai = { ...env, AI_PROVIDER: 'openai', AI_MODEL: 'm', OPENAI_API_KEY: 'k' };
  assert.match((await call('chat', { method: 'POST', body: { message: 'q' }, e: openai })).text, /"oa"/);
  const cf = { ...env, AI_PROVIDER: 'workers-ai', AI_MODEL: '@cf/m', AI: { run: async () => sseBody('data: {"response":"cf"}\n\ndata: [DONE]\n\n') } };
  assert.match((await call('chat', { method: 'POST', body: { message: 'q' }, e: cf })).text, /"cf"/);
});
await test('rename, bad ids, delete, clear', async () => {
  await call(`conversations/${id}`, { method: 'PATCH', body: { title: 'Renamed' } });
  assert.ok((await call('conversations')).data.conversations.some((c) => c.title === 'Renamed'));
  assert.equal((await call("conversations/1' OR 1=1")).status, 400);
  assert.equal((await call(`conversations/${crypto.randomUUID()}`)).status, 404);
  await call(`conversations/${id}`, { method: 'DELETE' });
  assert.equal((await call(`conversations/${id}`)).status, 404);
  await call('conversations', { method: 'DELETE' });
  assert.equal((await call('conversations')).data.conversations.length, 0);
});
await test('markdown escapes HTML and unsafe links', async () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](https://a.com/"onclick=1)\n```<script>\n<script>\n```');
  assert.ok(!/<img|<script|href="javascript|"onclick/.test(html), html);
});
console.log(`${passed} tests passed`);
