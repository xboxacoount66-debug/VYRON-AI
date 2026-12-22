// A message thread with streaming, stop, regenerate and copy. Used by chat and every tool page.
import { el, state, api, streamChat, toast, copyText } from './core.js';
import { renderMarkdown } from './markdown.js';

export function createThread({ tool = null, conversationId = null, onBusy = () => {}, onConversation = () => {} } = {}) {
  const list = el('div', { className: 'messages' });
  let busy = false;
  let controller = null;
  let current = null;
  let lastPayload = null;

  const nearBottom = () => { const s = list.closest('.scroll'); return !s || s.scrollHeight - s.scrollTop - s.clientHeight < 120; };
  const toBottom = () => { const s = list.closest('.scroll'); if (s) s.scrollTop = s.scrollHeight; };

  function setText(node, text) {
    node.raw = text;
    const body = node.querySelector('.body');
    if (node.classList.contains('assistant')) body.innerHTML = renderMarkdown(text);
    else body.textContent = text;
  }

  function addMessage({ role, content, files = [], created_at = Date.now() }) {
    const node = el('article', { className: `msg ${role}` },
      el('div', { className: 'who' }, role === 'user' ? (state.settings.name || 'You') : 'VYRON',
        el('time', {}, new Date(created_at).toLocaleString())),
      files.length ? el('div', { className: 'chips' }, files.map((f) => el('span', { className: 'chip' }, `📎 ${f.name}`))) : null,
      el('div', { className: 'body' }),
      el('div', { className: 'actions' }));
    setText(node, content);
    const actions = node.querySelector('.actions');
    actions.append(el('button', { type: 'button', onclick: () => copyText(node.raw) }, 'Copy'));
    if (role === 'assistant') actions.append(el('button', { type: 'button', className: 'regen', onclick: () => run({ regenerate: true }) }, 'Regenerate'));
    else actions.append(el('button', { type: 'button', onclick: async () => {
      try { await api('memories', { method: 'POST', body: { content: node.raw.slice(0, 500) } }); toast('Saved to memory'); }
      catch (e) { toast(e.message); }
    } }, 'Remember'));
    list.append(node);
    return node;
  }

  function errorBox(message, retry) {
    const box = el('div', { className: 'error' }, el('p', {}, message),
      retry ? el('button', { type: 'button', onclick: () => { box.remove(); retry(); } }, 'Retry') : null);
    list.append(box);
  }

  async function run({ message, attachments = [], title, regenerate = false }) {
    if (busy) return false;
    busy = true;
    onBusy(true);
    list.querySelectorAll('.error').forEach((n) => n.remove());
    const previous = regenerate ? [...list.querySelectorAll('.msg.assistant')].pop() : null;
    let userNode = null;
    if (!regenerate) userNode = addMessage({ role: 'user', content: message || 'Please look at the attached file.', files: attachments });
    // Regenerate keeps the old answer until the new one starts arriving.
    const node = addMessage({ role: 'assistant', content: '' });
    node.classList.add('pending');
    node.querySelector('.body').append(el('span', { className: 'typing', role: 'status' }, el('i'), el('i'), el('i'), el('em', { className: 'status' }, 'VYRON is thinking…')));
    if (previous) previous.hidden = true;
    toBottom();

    const { model, length, tone, useMemory } = state.settings;
    lastPayload = { conversationId, tool, message, attachments, title, regenerate, model, length, tone, useMemory };
    controller = new AbortController();
    current = { node, text: '', messageId: null };
    let meta = null;
    let failure = null;
    let frame = 0;
    const paint = () => { frame = 0; const stick = nearBottom(); setText(node, current.text); if (stick) toBottom(); };
    let stopped = false;
    try {
      await streamChat(lastPayload, controller.signal, (event, data) => {
        if (event === 'meta') { meta = data; conversationId = data.conversationId; current.messageId = data.messageId; onConversation(data); }
        else if (event === 'delta') { current.text += data.text; if (!frame) frame = requestAnimationFrame(paint); }
        else if (event === 'status') { const label = node.querySelector('.status'); if (label) label.textContent = data.message; }
        else if (event === 'error') failure = data.message;
      });
    } catch (err) {
      if (err.name === 'AbortError') stopped = true;
      else failure = err.message;
    }
    cancelAnimationFrame(frame);
    node.classList.remove('pending');
    if (current.text) {
      setText(node, current.text);
      previous?.remove();
      if (stopped && current.messageId) {
        try { await api(`conversations/${conversationId}/stop`, { method: 'POST', body: { messageId: current.messageId, content: current.text } }); }
        catch (e) { toast(e.message); }
      }
    } else {
      node.remove();
      if (previous) previous.hidden = false;
    }
    if (failure) {
      // If the server stored the prompt, retry regenerates; otherwise it sends again.
      if (!meta) userNode?.remove();
      const retry = meta || regenerate ? () => run({ regenerate: true }) : () => run({ message, attachments, title });
      errorBox(failure, retry);
    }
    busy = false;
    controller = null;
    onBusy(false);
    onConversation(null);
    toBottom();
    return Boolean(meta);
  }

  return {
    element: list,
    send: run,
    stop: () => controller?.abort(),
    load(messages) { list.replaceChildren(); messages.forEach(addMessage); requestAnimationFrame(toBottom); },
    get busy() { return busy; },
    get conversationId() { return conversationId; },
  };
}
