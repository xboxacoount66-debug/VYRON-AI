// Small safe Markdown renderer: every piece of model text is HTML-escaped before tags are added.
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function inline(text) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  let s = text.replace(/\u0000/g, '')
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${esc(code)}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_, label, url) =>
      keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`));
  s = esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\s][^*\n]*)\*/g, '<em>$1</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
}

const LIST = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function renderMarkdown(source) {
  const lines = source.replace(/\r/g, '').split('\n');
  let out = '';
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (fence) {
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      i++;
      out += `<div class="code"><div><span>${esc(fence[2] || 'code')}</span><button type="button" data-copy-code>Copy</button></div><pre><code>${esc(code.join('\n'))}</code></pre></div>`;
    } else if (!line.trim()) {
      i++;
    } else if (/^#{1,6}\s/.test(line)) {
      const level = Math.min(line.indexOf(' ') + 1, 6);
      out += `<h${level}>${inline(line.replace(/^#+\s+/, ''))}</h${level}>`;
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out += '<hr>'; i++;
    } else if (/^>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^>/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ''));
      out += `<blockquote>${renderMarkdown(quote.join('\n'))}</blockquote>`;
    } else if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-*:?\s*)*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|')) {
      const head = cells(line);
      let rows = '';
      for (i += 2; i < lines.length && lines[i].includes('|'); i++)
        rows += `<tr>${cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`;
      out += `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (LIST.test(line)) {
      const ordered = /\d/.test(line.match(LIST)[2]);
      const start = ordered ? ` start="${parseInt(line.match(LIST)[2], 10)}"` : '';
      let items = '';
      while (i < lines.length && LIST.test(lines[i])) {
        const [, indent, , text] = lines[i++].match(LIST);
        items += `<li${indent.length > 1 ? ' class="nested"' : ''}>${inline(text)}</li>`;
      }
      out += ordered ? `<ol${start}>${items}</ol>` : `<ul>${items}</ul>`;
    } else {
      const para = [line];
      for (i++; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|\s*(```|~~~))/.test(lines[i]) && !LIST.test(lines[i]); i++) para.push(lines[i]);
      out += `<p>${para.map(inline).join('<br>')}</p>`;
    }
  }
  return out;
}
