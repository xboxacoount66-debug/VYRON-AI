// Provider adapters. Each one is: (env, model, system, messages, signal) => async iterator of text.
// Messages are [{role, content, files:[{name,mime,data}]}]. To add a provider, add an entry here.
import { HttpError } from './security.js';
import { decodeText } from './files.js';

export const FILE_CHAR_LIMIT = 30_000;
const clipFile = (text) => text.length > FILE_CHAR_LIMIT ? `${text.slice(0, FILE_CHAR_LIMIT)}\n[file cut here: it was too long to read in full]` : text;
const textOf = (m) => [
  ...(m.files || []).filter((f) => f.mime === 'text/plain')
    .map((f) => `<file name="${f.name}">\n${clipFile(decodeText(f.data))}\n</file>`),
  m.content,
].join('\n\n');
const binaries = (m) => (m.files || []).filter((f) => f.mime !== 'text/plain');

async function* sse(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? '\n' : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try { yield JSON.parse(data); } catch { /* keep-alive or partial noise */ }
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function post(url, headers, payload, signal) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal });
  if (!res.ok) {
    console.error('AI provider error', res.status, (await res.text()).slice(0, 500));
    const why = res.status === 401 || res.status === 403 ? 'The API key was rejected.'
      : res.status === 404 ? 'The model was not found. Check AI_MODEL.'
      : res.status === 429 ? 'The provider rate limit or quota was reached.'
      : 'Check the Worker logs for details.';
    const error = new HttpError(502, `AI provider returned ${res.status}. ${why}`);
    error.retryable = [429, 500, 502, 503, 504, 529].includes(res.status); // temporary problems only
    throw error;
  }
  return res.body;
}

// Turns a Workers AI failure into a clear message. The raw error is logged (no secrets in it), never sent to the browser.
export function workersAiError(err, model) {
  const detail = String(err?.message || err).slice(0, 300);
  console.error('Workers AI failure', { model, detail });
  let e;
  if (/5028|\b410\b|deprecat|no longer (available|supported)/i.test(detail))
    e = new HttpError(502, `The AI model "${model}" is no longer available from Cloudflare. Change AI_MODEL in the Worker settings.`);
  else if (/4006|neurons|daily (free )?(allocation|limit)/i.test(detail))
    e = new HttpError(429, 'The daily free Workers AI allowance is used up. Try again after it resets, or add a paid plan in Cloudflare.');
  else if (/3040|capacity|\b429\b|rate limit|too many/i.test(detail)) { e = new HttpError(503, 'The AI is busy right now.'); e.retryable = true; }
  else if (/5007|no such model|not found|\b404\b/i.test(detail))
    e = new HttpError(502, `The AI model "${model}" was not found. Check AI_MODEL.`);
  else { e = new HttpError(502, 'The AI model failed to respond.'); e.retryable = true; }
  return e;
}

export const PROVIDERS = {
  anthropic: {
    label: 'Anthropic', key: 'ANTHROPIC_API_KEY',
    async *stream(env, model, system, messages, signal) {
      const body = await post('https://api.anthropic.com/v1/messages',
        { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        {
          model, system, stream: true, max_tokens: Number(env.MAX_TOKENS) || 4096,
          messages: messages.map((m) => ({
            role: m.role,
            content: binaries(m).length ? [
              ...binaries(m).map((f) => ({
                type: f.mime === 'application/pdf' ? 'document' : 'image',
                source: { type: 'base64', media_type: f.mime, data: f.data },
              })),
              { type: 'text', text: textOf(m) },
            ] : textOf(m),
          })),
        }, signal);
      for await (const e of sse(body)) {
        if (e.type === 'error') throw new HttpError(502, 'The AI provider stopped with an error.');
        if (e.type === 'content_block_delta' && e.delta?.text) yield e.delta.text;
      }
    },
  },

  openai: {
    label: 'OpenAI-compatible', key: 'OPENAI_API_KEY',
    async *stream(env, model, system, messages, signal) {
      const base = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const body = await post(`${base}/chat/completions`, { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, {
        model, stream: true,
        messages: [{ role: 'system', content: system }, ...messages.map((m) => ({
          role: m.role,
          content: binaries(m).length ? [
            { type: 'text', text: textOf(m) },
            ...binaries(m).map((f) => f.mime === 'application/pdf'
              ? { type: 'file', file: { filename: f.name, file_data: `data:${f.mime};base64,${f.data}` } }
              : { type: 'image_url', image_url: { url: `data:${f.mime};base64,${f.data}` } }),
          ] : textOf(m),
        }))],
      }, signal);
      for await (const e of sse(body)) {
        if (e.error) throw new HttpError(502, 'The AI provider stopped with an error.');
        const text = e.choices?.[0]?.delta?.content;
        if (text) yield text;
      }
    },
  },

  'workers-ai': {
    label: 'Cloudflare Workers AI', binding: 'AI',
    async *stream(env, model, system, messages) {
      if (messages.at(-1) && binaries(messages.at(-1)).length)
        throw new HttpError(400, 'This model reads text files only. Choose an Anthropic or OpenAI model for PDFs and images.');
      let body;
      try {
        body = await env.AI.run(model, {
          stream: true, max_tokens: Number(env.MAX_TOKENS) || 2048, temperature: Number(env.TEMPERATURE) || 0.6,
          messages: [{ role: 'system', content: system }, ...messages.map((m) => ({ role: m.role, content: textOf(m) }))],
        });
      } catch (err) { throw workersAiError(err, model); }
      for await (const e of sse(body)) {
        const text = e.response ?? e.choices?.[0]?.delta?.content;
        if (text !== undefined && text !== null && text !== '') yield String(text);
      }
    },
  },
};

const configured = (env, p) => Object.hasOwn(PROVIDERS, p) && Boolean(env[PROVIDERS[p].key || PROVIDERS[p].binding]);

// Only server-listed models can be used, so the browser cannot pick arbitrary (costly) ones.
export function listModels(env) {
  const entries = [`${env.AI_PROVIDER || ''}:${env.AI_MODEL || ''}`, ...(env.AI_MODELS || '').split(',')];
  const out = new Map();
  for (const entry of entries) {
    const at = entry.indexOf(':');
    const provider = entry.slice(0, at).trim();
    const model = entry.slice(at + 1).trim();
    if (at < 1 || !model || !configured(env, provider)) continue;
    out.set(`${provider}:${model}`, { id: `${provider}:${model}`, provider, providerLabel: PROVIDERS[provider].label, model });
  }
  return [...out.values()];
}

export function pickModel(env, id) {
  const models = listModels(env);
  if (!models.length) throw new HttpError(503, 'No AI model is configured. Set AI_PROVIDER, AI_MODEL and the matching API key.', 'setup');
  return models.find((m) => m.id === id) || models[0];
}
