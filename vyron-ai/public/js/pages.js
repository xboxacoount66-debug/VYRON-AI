import { el, state, api, saveSettings, setCode, toast } from './core.js';

const IDEAS = ['Plan a three-course dinner for six', 'Teach me the basics of investing', 'Design a 4-week study plan', 'Turn my notes into a project outline', 'Practice a job interview with me', 'Explain how the internet works'];
const SOON = ['VYRON Voice', 'Image Generator', 'Web Research', 'Advanced Memory', 'AI Agents', 'Custom Personalities', 'User Accounts'];

export function exploreView({ startChat }) {
  return { node: el('div', { className: 'page' }, el('div', { className: 'scroll pad' }, el('h1', {}, 'Explore'),
    el('h2', {}, 'Try asking'), el('div', { className: 'grid' }, IDEAS.map((i) => el('button', { type: 'button', className: 'card', onclick: () => startChat(i) }, i))),
    el('h2', {}, 'On the roadmap (not in version 1.0)'), el('div', { className: 'chips' }, SOON.map((s) => el('span', { className: 'chip muted' }, s))))) };
}

export function settingsView({ refreshHistory }) {
  const s = state.settings;
  const models = state.config?.models || [];
  const section = (title, ...children) => el('section', { className: 'panel' }, el('h2', {}, title), children);
  const field = (label, control) => el('label', { className: 'setting' }, el('span', {}, label), control);
  const choice = (key, options) => el('select', { onchange: (e) => saveSettings({ [key]: e.target.value }) },
    options.map(([value, label]) => el('option', { value, selected: s[key] === value }, label)));
  const toggle = (key) => el('input', { type: 'checkbox', checked: s[key], onchange: (e) => saveSettings({ [key]: e.target.checked }) });

  const active = models.find((m) => m.id === s.model) || models[0];
  const providers = [...new Map(models.map((m) => [m.provider, m.providerLabel]))];
  const modelSelect = el('select', { onchange: (e) => saveSettings({ model: e.target.value }) });
  const fillModels = (provider) => modelSelect.replaceChildren(...models.filter((m) => m.provider === provider)
    .map((m) => el('option', { value: m.id, selected: m.id === active?.id }, m.model)));
  fillModels(active?.provider);
  const providerSelect = el('select', { onchange: (e) => { fillModels(e.target.value); saveSettings({ model: modelSelect.value }); } },
    providers.map(([value, label]) => el('option', { value, selected: value === active?.provider }, label)));

  const memoryList = el('ul', { className: 'memories' });
  async function loadMemories() {
    try {
      const { memories } = await api('memories');
      memoryList.replaceChildren(...(memories.length ? memories.map((m) => {
        const text = el('input', { value: m.content, maxLength: 500, 'aria-label': 'Memory' });
        const act = (method, body, done) => async () => {
          try { await api(`memories/${m.id}`, { method, body }); toast(done); loadMemories(); } catch (e) { toast(e.message); }
        };
        return el('li', {}, text,
          el('button', { type: 'button', onclick: () => act('PATCH', { content: text.value }, 'Saved')() }, 'Save'),
          el('button', { type: 'button', className: 'danger', onclick: act('DELETE', undefined, 'Deleted') }, 'Delete'));
      }) : [el('li', { className: 'muted' }, 'No saved memories yet.')]));
    } catch (e) { memoryList.replaceChildren(el('li', { className: 'muted' }, e.message)); }
  }
  loadMemories();
  const newMemory = el('input', { placeholder: 'e.g. I prefer metric units', maxLength: 500, 'aria-label': 'New memory' });
  const addMemory = el('form', { className: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    if (!newMemory.value.trim()) return;
    try { await api('memories', { method: 'POST', body: { content: newMemory.value } }); newMemory.value = ''; loadMemories(); }
    catch (err) { toast(err.message); }
  } }, newMemory, el('button', { type: 'submit' }, 'Add'));

  return { node: el('div', { className: 'page' }, el('div', { className: 'scroll pad narrow' }, el('h1', {}, 'Settings'),
    section('Profile', field('Your name', el('input', { value: s.name, maxLength: 40, oninput: (e) => saveSettings({ name: e.target.value }) }))),
    section('Appearance',
      field('Theme', choice('theme', [['dark', 'Dark'], ['light', 'Light']])),
      field('Accent color', el('input', { type: 'color', value: s.accent, oninput: (e) => saveSettings({ accent: e.target.value }) }))),
    section('AI', models.length
      ? [field('AI provider', providerSelect), field('Model', modelSelect)]
      : el('p', { className: 'error' }, 'No AI model is configured. See the API setup section of the README.'),
      field('Response length', choice('length', [['concise', 'Concise'], ['balanced', 'Balanced'], ['detailed', 'Detailed']])),
      field('Tone', choice('tone', [['default', 'Default'], ['casual', 'Casual'], ['formal', 'Formal'], ['technical', 'Technical']]))),
    section('Chat',
      field('Press Enter to send', toggle('enterToSend')),
      field('Confirm before deleting', toggle('confirmDelete')),
      field('Show message times', toggle('timestamps')),
      field('Compact messages', toggle('compact'))),
    section('Memory', field('Use saved memories in replies', toggle('useMemory')), addMemory, memoryList),
    section('Application',
      el('p', {}, 'VYRON AI — Intelligence redefined.'),
      el('p', { className: 'muted' }, `Version ${state.config?.version || '1.0.0'}`),
      el('button', { type: 'button', className: 'danger', onclick: async () => {
        if (!confirm('Delete ALL conversations? This cannot be undone.')) return;
        try { await api('conversations', { method: 'DELETE' }); toast('Chat history cleared'); refreshHistory(); }
        catch (e) { toast(e.message); }
      } }, 'Clear chat history'),
      el('button', { type: 'button', onclick: () => { setCode(''); location.reload(); } }, 'Lock (forget access code)')))) };
}
