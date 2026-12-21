import { el, state, toast } from './core.js';
import { createThread } from './thread.js';

const SUGGESTIONS = ['Explain something complicated.', 'Help me write something.', 'Build a website.', 'Brainstorm new ideas.'];
const TYPES = { txt: 'text/plain', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1] || '');
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

export function chatView({ id, data, onConversation }) {
  let files = [];
  const welcome = el('section', { className: 'welcome' },
    el('img', { src: '/logo.svg', alt: 'VYRON AI logo', width: 72, height: 72 }),
    el('p', { className: 'tagline' }, 'INTELLIGENCE REDEFINED.'),
    el('h1', {}, 'Welcome to VYRON AI'),
    el('p', {}, 'Your ideas. Your questions. Your intelligence.'),
    el('p', { className: 'ask' }, 'What can I help you with today?'),
    el('div', { className: 'grid' }, SUGGESTIONS.map((s) =>
      el('button', { type: 'button', className: 'card', onclick: () => { input.value = s; submit(); } }, s))));

  const thread = createThread({
    conversationId: id,
    tool: data?.conversation.tool || null,
    onConversation,
    onBusy: (busy) => { send.textContent = busy ? '■' : '↑'; send.setAttribute('aria-label', busy ? 'Stop generating' : 'Send'); },
  });

  const chips = el('div', { className: 'chips' });
  const drawChips = () => chips.replaceChildren(...files.map((f, i) =>
    el('button', { type: 'button', className: 'chip', title: 'Remove', onclick: () => { files.splice(i, 1); drawChips(); } }, `📎 ${f.name} ✕`)));

  const picker = el('input', { type: 'file', hidden: true, multiple: true, accept: '.txt,.pdf,.png,.jpg,.jpeg,.gif,.webp', onchange: async () => {
    for (const file of picker.files) {
      const mime = TYPES[file.name.split('.').pop().toLowerCase()];
      if (!mime) { toast(`${file.name}: only TXT, PDF and images`); continue; }
      if (file.size > (mime === 'text/plain' ? 200_000 : 1_000_000)) { toast(`${file.name} is too large`); continue; }
      if (files.length >= 3) { toast('At most 3 files'); break; }
      files.push({ name: file.name, mime, data: await toBase64(file) });
    }
    picker.value = '';
    drawChips();
  } });

  const input = el('textarea', { rows: 1, placeholder: 'Message VYRON…', 'aria-label': 'Message', maxLength: 100000 });
  const resize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
  input.addEventListener('input', resize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && state.settings.enterToSend) { e.preventDefault(); if (!thread.busy) submit(); }
  });
  const send = el('button', { type: 'submit', className: 'send', 'aria-label': 'Send' }, '↑');

  async function submit() {
    if (thread.busy) return;
    const message = input.value.trim();
    if (!message && !files.length) return;
    const attachments = files;
    files = [];
    input.value = '';
    drawChips();
    resize();
    welcome.hidden = true;
    const stored = await thread.send({ message, attachments });
    if (!stored) { // nothing was saved: give the text back
      input.value ||= message;
      files = attachments;
      drawChips();
      resize();
    }
  }

  const form = el('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); thread.busy ? thread.stop() : submit(); } },
    chips,
    el('div', { className: 'row' },
      el('button', { type: 'button', className: 'icon', 'aria-label': 'Attach file', onclick: () => picker.click() }, '📎'),
      input, send, picker));

  if (data) { welcome.hidden = true; thread.load(data.messages); }
  return { node: el('div', { className: 'page chat' }, el('div', { className: 'scroll' }, welcome, thread.element), form), stop: thread.stop };
}
