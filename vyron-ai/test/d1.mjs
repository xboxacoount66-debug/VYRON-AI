// Minimal in-memory D1 stand-in on node:sqlite, for tests only.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function createD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const prepare = (sql) => {
    let args = [];
    const exec = () => {
      const st = db.prepare(sql);
      if (/^\s*select|returning/i.test(sql)) return { results: st.all(...args).map((r) => ({ ...r })), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(st.run(...args).changes) } };
    };
    const api = {
      bind: (...a) => { args = a; return api; },
      first: async () => exec().results[0] ?? null,
      all: async () => exec(),
      run: async () => exec(),
      exec,
    };
    return api;
  };
  return { prepare, batch: async (list) => list.map((s) => s.exec()) };
}
