import { el, state, toast, api } from './core.js';
import { createThread } from './thread.js';

const SUGGESTIONS = ['Explain something complicated.', 'Help me write something.', 'Build a website.', 'Brainstorm new ideas.'];
const TYPES = { txt: 'text/plain', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const IMAGE_PROMPT_MAX = 1000;

const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1] || '');
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

export function chatView({ id, data, onConversation }) {
  let files = [];
  let mode = 'chat'; // 'chat' | 'image'
  let imageJob = null; // AbortController while an image is being generated
  const imagesOn = Boolean(state.config?.features?.images);

  const welcome = el('section', { className: 'welcome' },
    el('img', { src: './logo.svg', alt: 'VYRON AI logo', width: 72, height: 72 }),
    el('p', { className: 'tagline' }, 'INTELLIGENCE REDEFINED.'),
    el('h1', {}, 'Welcome to VYRON AI'),
    el('p', {}, 'Your ideas. Your questions. Your intelligence.'),
    el('p', { className: 'ask' }, 'What can I help you with today?'),
    el('div', { className: 'grid' },
      SUGGESTIONS.map((s) => el('button', { type: 'button', className: 'card', onclick: () => { setMode('chat'); input.value = s; submit(); } }, s)),
      imagesOn ? el('button', { type: 'button', className: 'card accent', onclick: () => { setMode('image'); input.focus(); } }, '🎨 Generate an image') : null));

  const thread = createThread({
    conversationId: id,
    tool: data?.conversation.tool || null,
    onConversation,
    onBusy: () => drawControls(),
  });
  const busy = () => thread.busy || Boolean(imageJob);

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
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && state.settings.enterToSend) { e.preventDefault(); if (!busy()) submit(); }
  });
  const send = el('button', { type: 'submit', className: 'send', 'aria-label': 'Send' }, '↑');
  const attach = el('button', { type: 'button', className: 'icon', 'aria-label': 'Attach file', onclick: () => picker.click() }, '📎');

  // Mode switch: Chat | Generate Image (the image option only appears when the server has Workers AI)
  const chatTab = el('button', { type: 'button', 'aria-pressed': 'true', onclick: () => setMode('chat') }, '💬 Chat');
  const imageTab = el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => setMode('image') }, '🎨 Generate Image');
  const hint = el('p', { className: 'modehint', hidden: true }, 'Describe the image you want. Images are not saved to your history, so download the ones you like.');
  const modebar = el('div', { className: 'modebar', hidden: !imagesOn }, chatTab, imageTab, hint);

  function drawControls() {
    const working = busy();
    const image = mode === 'image';
    chatTab.setAttribute('aria-pressed', String(!image));
    imageTab.setAttribute('aria-pressed', String(image));
    chatTab.disabled = imageTab.disabled = working;
    hint.hidden = !image;
    attach.hidden = image;
    chips.hidden = image;
    input.placeholder = image ? 'Describe the image… e.g. a glowing purple crystal cave' : 'Message VYRON…';
    input.maxLength = image ? IMAGE_PROMPT_MAX : 100000;
    send.classList.toggle('wide', image && !working);
    send.textContent = working ? '■' : image ? 'Generate' : '↑';
    send.setAttribute('aria-label', working ? 'Stop' : image ? 'Generate image' : 'Send');
  }
  function setMode(next) { if (busy() || !imagesOn && next === 'image') return; mode = next; drawControls(); }

  const scrollDown = () => { const s = thread.element.closest('.scroll'); if (s) s.scrollTop = s.scrollHeight; };

  // ---- image generation -------------------------------------------------------------
  function downloadImage(url, mime) {
    const link = el('a', { href: url, download: `vyron-image-${Date.now()}.${mime === 'image/png' ? 'png' : 'jpg'}` });
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function generate(prompt, { again = false } = {}) {
    if (busy()) return;
    welcome.hidden = true;
    if (!again) thread.element.append(el('article', { className: 'msg user' }, el('div', { className: 'who' }, state.settings.name || 'You'), el('div', { className: 'body' }, `🎨 ${prompt}`)));
    const body = el('div', { className: 'body' }, el('div', { className: 'imgbox', role: 'status' }, el('div', { className: 'spinner' }), el('p', {}, 'Generating your image…'), el('small', {}, 'This usually takes 5–20 seconds')));
    const card = el('article', { className: 'msg imgcard' }, el('div', { className: 'who' }, 'VYRON'), body);
    thread.element.append(card);
    imageJob = new AbortController();
    drawControls();
    scrollDown();
    try {
      const result = await api('images/generate', { method: 'POST', body: { prompt }, signal: imageJob.signal });
      if (!/^image\/(jpeg|png)$/.test(result.mime) || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.image)) throw new Error('The server sent an invalid image.');
      const url = `data:${result.mime};base64,${result.image}`;
      body.replaceChildren(el('figure', { className: 'imgres' },
        el('img', { src: url, alt: prompt }),
        el('figcaption', {}, prompt),
        el('div', { className: 'imgactions' },
          el('button', { type: 'button', className: 'primary', onclick: () => downloadImage(url, result.mime) }, '⬇ Download image'),
          el('button', { type: 'button', onclick: () => { card.querySelectorAll('.imgactions button').forEach((b) => { b.disabled = true; }); generate(prompt, { again: true }); } }, '↻ New variation'),
          el('button', { type: 'button', onclick: () => { setMode('image'); input.value = prompt; resize(); input.focus(); } }, '✎ Edit prompt'))));
    } catch (err) {
      if (err.name === 'AbortError') body.replaceChildren(el('p', { className: 'muted' }, 'Image generation cancelled.'));
      else {
        body.replaceChildren(el('div', { className: 'error' }, el('p', {}, err.message),
          el('button', { type: 'button', onclick: () => { card.remove(); generate(prompt, { again: true }); } }, 'Try again')));
        if (!input.value) { input.value = prompt; resize(); } // let the user edit a blocked or failed prompt
      }
    }
    imageJob = null;
    drawControls();
    scrollDown();
  }

  // ---- sending ----------------------------------------------------------------------
  async function submit() {
    if (busy()) return;
    const message = input.value.trim();
    if (mode === 'image') {
      if (!message) { toast('Describe the image first'); return; }
      if (message.length > IMAGE_PROMPT_MAX) { toast(`Keep the prompt under ${IMAGE_PROMPT_MAX} characters`); return; }
      input.value = '';
      resize();
      return generate(message);
    }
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

  const form = el('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); if (thread.busy) thread.stop(); else if (imageJob) imageJob.abort(); else submit(); } },
    modebar,
    chips,
    el('div', { className: 'row' }, attach, input, send, picker));

  if (data) { welcome.hidden = true; thread.load(data.messages); }
  drawControls();
  return { node: el('div', { className: 'page chat' }, el('div', { className: 'scroll' }, welcome, thread.element), form), stop: () => { thread.stop(); imageJob?.abort(); } };
}
