// Shared state, DOM helpers and API client.
export const $ = (sel, root = document) => root.querySelector(sel);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* private mode */ } },
};

const DEFAULTS = { theme: 'dark', accent: '#873BFF', model: '', length: 'balanced', tone: 'default',
  enterToSend: true, timestamps: false, compact: false, confirmDelete: true, useMemory: true, name: '' };
let saved = {};
try { saved = JSON.parse(storage.get('vyron.settings') || '{}'); } catch { /* reset */ }

export const state = { settings: { ...DEFAULTS, ...saved }, code: storage.get('vyron.code') || '', config: null, conversations: [] };

export function saveSettings(patch) {
  Object.assign(state.settings, patch);
  storage.set('vyron.settings', JSON.stringify(state.settings));
  applySettings();
}

export function applySettings() {
  const s = state.settings;
  const root = document.documentElement;
  root.dataset.theme = s.theme;
  root.style.setProperty('--accent', /^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent : DEFAULTS.accent);
  root.classList.toggle('compact', s.compact);
  root.classList.toggle('timestamps', s.timestamps);
  $('#profile-name').textContent = s.name || 'You';
  $('#avatar').textContent = (s.name || 'You')[0].toUpperCase();
}

export function setCode(code) {
  state.code = code;
  code ? storage.set('vyron.code', code) : storage.remove('vyron.code');
}

export async function request(path, { method = 'GET', body, signal } = {}) {
  const headers = { Authorization: `Bearer ${state.code}` };
  if (body) headers['Content-Type'] = 'application/json';
  const base = String(window.VYRON_CONFIG?.API_URL || '').replace(/\/$/, '');
  if (!base) throw new Error('The VYRON API URL is not configured.');
  let res;
  try {
    res = await fetch(`${base}/api/${path}`, { method, headers, body: body && JSON.stringify(body), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('Cannot reach the server. Check your connection.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const error = new Error(data.error || `Request failed (${res.status})`);
    Object.assign(error, { status: res.status, code: data.code });
    if (data.code === 'auth') dispatchEvent(new CustomEvent('vyron:auth'));
    throw error;
  }
  return res;
}

export const api = async (path, options) => (await request(path, options)).json();

export async function streamChat(body, signal, onEvent) {
  const res = await request('chat', { method: 'POST', body, signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (!event || !data) continue;
      if (event === 'done' || event === 'error') finished = true;
      onEvent(event, JSON.parse(data));
    }
  }
  if (!finished) onEvent('error', { message: 'The connection dropped before the reply finished.' });
}

let toastTimer;
export function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3500);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch { toast('Copy is not available in this browser'); }
}
