import { el } from './core.js';
import { createThread } from './thread.js';

const area = (id, label, placeholder) => ({ id, label, placeholder, type: 'textarea', required: true });
const select = (id, label, options) => ({ id, label, options, type: 'select' });

export const TOOLS = [
  { id: 'writer', icon: '✍', name: 'AI Writer', desc: 'Emails, posts, essays and more.', action: 'Write',
    fields: [area('topic', 'What should I write?', 'A thank-you email to a client…'), select('format', 'Format', ['Email', 'Blog post', 'Essay', 'Social post', 'Letter']), select('tone', 'Tone', ['Professional', 'Friendly', 'Persuasive', 'Casual'])],
    build: (v) => `Write a ${v.format.toLowerCase()} in a ${v.tone.toLowerCase()} tone.\n\n${v.topic}` },
  { id: 'coder', icon: '⌨', name: 'AI Coding Assistant', desc: 'Write, explain and debug code.', action: 'Run assistant',
    fields: [select('task', 'Task', ['Write code', 'Debug code', 'Explain code', 'Review code']), select('lang', 'Language', ['JavaScript', 'Python', 'HTML/CSS', 'TypeScript', 'SQL', 'Other']), area('code', 'Code or description', 'Paste code or describe what you need…')],
    build: (v) => `${v.task} (${v.lang}):\n\n${v.code}` },
  { id: 'homework', icon: '🎓', name: 'Homework Helper', desc: 'Understand it, step by step.', action: 'Help me learn',
    fields: [select('level', 'Level', ['Middle school', 'High school', 'College']), area('q', 'Your question', 'Why did the Roman Republic fall?')],
    build: (v) => `Level: ${v.level}\n\n${v.q}` },
  { id: 'math', icon: '∑', name: 'Math Solver', desc: 'Worked solutions with checks.', action: 'Solve',
    fields: [area('problem', 'Problem', 'Solve 2x² − 5x − 3 = 0')], build: (v) => `Solve this problem:\n\n${v.problem}` },
  { id: 'summarizer', icon: '≡', name: 'Text Summarizer', desc: 'Long text, short version.', action: 'Summarize',
    fields: [area('text', 'Text to summarize', 'Paste text here…'), select('shape', 'Shape', ['Bullet points', 'One paragraph', 'One sentence'])],
    build: (v) => `Summarize as ${v.shape.toLowerCase()}:\n\n${v.text}` },
  { id: 'translator', icon: '文', name: 'Translator', desc: 'Natural translations.', action: 'Translate',
    fields: [select('to', 'Translate into', ['Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Chinese', 'Japanese', 'Korean', 'Arabic', 'Hindi', 'English']), area('text', 'Text', 'Type or paste text…')],
    build: (v) => `Translate into ${v.to}:\n\n${v.text}` },
  { id: 'creative', icon: '✺', name: 'Creative Assistant', desc: 'Stories, names, scripts.', action: 'Create',
    fields: [select('kind', 'Type', ['Short story', 'Poem', 'Script', 'Product names', 'Character']), area('idea', 'Your idea', 'A lighthouse keeper on Mars…')],
    build: (v) => `Create: ${v.kind}\n\n${v.idea}` },
  { id: 'brainstorm', icon: '💡', name: 'Brainstorming Assistant', desc: 'Ideas, grouped and ranked.', action: 'Brainstorm',
    fields: [area('topic', 'Topic or problem', 'Ways to grow a local bakery…'), select('count', 'How many ideas', ['10', '20', '30'])],
    build: (v) => `Brainstorm ${v.count} ideas about:\n\n${v.topic}` },
];

export function toolsView() {
  return { node: el('div', { className: 'page' }, el('div', { className: 'scroll pad' }, el('h1', {}, 'AI Tools'),
    el('div', { className: 'grid' }, TOOLS.map((t) => el('a', { className: 'card', href: `#/tools/${t.id}` },
      el('span', { className: 'emoji' }, t.icon), el('b', {}, t.name), el('small', {}, t.desc)))))) };
}

export function toolView({ tool, onConversation }) {
  const inputs = {};
  const action = el('button', { type: 'submit', className: 'primary' }, tool.action);
  const followUp = el('a', { className: 'follow', hidden: true }, 'Continue in chat →');
  let thread;
  const output = el('div');
  const newThread = () => createThread({
    tool: tool.id,
    onConversation: (data) => {
      if (data) followUp.href = `#/c/${data.conversationId}`;
      onConversation(data);
    },
    onBusy: (busy) => { action.textContent = busy ? 'Stop' : tool.action; followUp.hidden = busy || !followUp.getAttribute('href'); },
  });

  const form = el('form', { className: 'tool-form', onsubmit: (e) => {
    e.preventDefault();
    if (thread?.busy) return thread.stop();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(Object.entries(inputs).map(([k, n]) => [k, n.value]));
    followUp.hidden = true;
    followUp.removeAttribute('href');
    thread = newThread();
    output.replaceChildren(thread.element);
    const main = values.topic || values.code || values.q || values.problem || values.text || values.idea;
    thread.send({ message: tool.build(values), title: `${tool.name}: ${main}` });
  } }, tool.fields.map((f) => {
    const node = f.type === 'select'
      ? el('select', {}, f.options.map((o) => el('option', {}, o)))
      : el('textarea', { rows: 5, placeholder: f.placeholder, required: f.required, maxLength: 90000 });
    inputs[f.id] = node;
    return el('label', {}, f.label, node);
  }), action);

  return { node: el('div', { className: 'page' }, el('div', { className: 'scroll pad narrow' },
    el('a', { href: '#/tools' }, '← All tools'), el('h1', {}, `${tool.icon} ${tool.name}`), el('p', { className: 'muted' }, tool.desc),
    form, output, followUp)), stop: () => thread?.stop() };
}
