import { $, el, state, api, applySettings, setCode, toast, copyText } from './core.js';
import { chatView } from './chat.js';
import { TOOLS, toolsView, toolView } from './tools.js';
import { exploreView, settingsView } from './pages.js';

const app = $('#app');
const view = $('#view');
const mobile = matchMedia('(max-width: 800px)');
let current = null;
let activeId = null;
let routeToken = 0;
let pendingPrompt = '';

const goHome = () => (['', '#/'].includes(location.hash) ? (history.replaceState(null, '', '#/'), route()) : (location.hash = '#/'));
const closeDrawer = () => app.classList.remove('open');
$('#toggle').onclick = () => app.classList.toggle(mobile.matches ? 'open' : 'collapsed');
$('#scrim').onclick = closeDrawer;
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
$('#new-chat').onclick = () => { closeDrawer(); goHome(); };
view.addEventListener('click', (e) => {
  const button = e.target.closest('[data-copy-code]');
  if (button) copyText(button.closest('.code').querySelector('code').textContent);
});

function drawHistory() {
  $('#history').replaceChildren(...(state.conversations.length ? state.conversations.map((c) =>
    el('li', { className: c.id === activeId ? 'active' : '' },
      el('a', { href: `#/c/${c.id}`, onclick: closeDrawer }, c.title),
      el('button', { type: 'button', 'aria-label': `Rename ${c.title}`, onclick: () => rename(c) }, '✎'),
      el('button', { type: 'button', 'aria-label': `Delete ${c.title}`, onclick: () => remove(c) }, '✕')))
    : [el('li', { className: 'muted' }, 'No conversations yet')]));
}

async function refreshHistory() {
  try { state.conversations = (await api('conversations')).conversations; drawHistory(); }
  catch (e) { toast(e.message); }
}

async function rename(c) {
  const title = prompt('Rename conversation', c.title)?.trim();
  if (!title) return;
  try { await api(`conversations/${c.id}`, { method: 'PATCH', body: { title: title.slice(0, 100) } }); refreshHistory(); }
  catch (e) { toast(e.message); }
}

async function remove(c) {
  if (state.settings.confirmDelete && !confirm(`Delete "${c.title}"?`)) return;
  try {
    if (c.id === activeId) current?.stop?.();
    await api(`conversations/${c.id}`, { method: 'DELETE' });
    if (c.id === activeId) { activeId = null; goHome(); }
    refreshHistory();
  } catch (e) { toast(e.message); }
}

// Called while streaming (data) and after it ends (null).
function onConversation(data) {
  if (data && /^(#\/(c\/.*)?)?$/.test(location.hash)) {
    activeId = data.conversationId;
    history.replaceState(null, '', `#/c/${activeId}`); // no hashchange, so the stream keeps running
  }
  refreshHistory();
}

function show(next, title) {
  current = next;
  view.replaceChildren(next.node);
  $('#page-title').textContent = title;
}

async function route() {
  const token = ++routeToken;
  const [, page = '', arg] = location.hash.split('/');
  current?.stop?.();
  closeDrawer();
  activeId = page === 'c' ? arg : null;
  drawHistory();
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));

  if (page === 'tools') {
    const tool = TOOLS.find((t) => t.id === arg);
    return show(tool ? toolView({ tool, onConversation }) : toolsView(), tool?.name || 'AI Tools');
  }
  if (page === 'explore') return show(exploreView({ startChat: (text) => { pendingPrompt = text; location.hash = '#/'; } }), 'Explore');
  if (page === 'settings') return show(settingsView({ refreshHistory }), 'Settings');
  if (page === 'c') {
    try {
      const data = await api(`conversations/${encodeURIComponent(arg)}`);
      if (token === routeToken) show(chatView({ id: arg, data, onConversation }), data.conversation.title);
    } catch (e) {
      if (token === routeToken && e.code !== 'auth') { toast(e.message); location.hash = '#/'; }
    }
    return;
  }
  show(chatView({ onConversation }), 'VYRON AI');
  if (pendingPrompt) {
    const input = $('textarea', view);
    input.value = pendingPrompt;
    pendingPrompt = '';
    input.focus();
  }
}

function gate(title, message, withInput) {
  const input = el('input', { type: 'password', placeholder: 'Access code', 'aria-label': 'Access code', autocomplete: 'current-password' });
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); setCode(input.value.trim()); start(); } },
    el('img', { src: '/logo.svg', alt: '', width: 64, height: 64 }), el('h1', {}, title), el('p', {}, message),
    withInput ? input : null, el('button', { className: 'primary' }, withInput ? 'Unlock' : 'Try again'));
  $('#gate')?.remove();
  document.body.append(el('div', { id: 'gate' }, form));
  if (withInput) input.focus();
}

async function start() {
  try {
    state.config = await api('config');
  } catch (e) {
    if (e.code === 'setup') return gate('Setup needed', `${e.message} See README.md.`, false);
    if (e.code === 'auth') return gate('VYRON AI', state.code ? 'That code did not work.' : 'Enter your access code.', true);
    return gate('Cannot start', e.message, Boolean(e.status === 429));
  }
  $('#gate')?.remove();
  await refreshHistory();
  await route();
  if (!state.config.models.length) toast('No AI model is configured yet. See Settings.');
}

addEventListener('vyron:auth', () => gate('VYRON AI', 'Enter your access code.', true));
addEventListener('hashchange', () => { if (state.config) route(); });
applySettings();
start();
