// Node node:sqlite adapter exposing the Cloudflare D1 interface used by worker/src/db.mjs.
// Local tests / migration rehearsal only. Production path is real D1.
import { DatabaseSync } from 'node:sqlite';

export function openSqlite(path = ':memory:') {
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  const wrap = (sql, binds = []) => ({
    bind: (...b) => wrap(sql, b),
    run: async () => {
      const info = raw.prepare(sql).run(...binds.map(v => v === undefined ? null : v));
      return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
    },
    all: async () => ({ success: true, results: raw.prepare(sql).all(...binds.map(v => v === undefined ? null : v)) }),
    first: async () => raw.prepare(sql).get(...binds.map(v => v === undefined ? null : v)) ?? null,
    _sql: sql, _binds: binds,
  });
  let queue = Promise.resolve();
  return {
    raw,
    prepare: sql => wrap(sql),
    // Atomic: any failure rolls the whole batch back (mirrors D1 batch semantics).
    // Single connection: serialize batches like D1 does server-side.
    batch: stmts => (queue = queue.catch(() => {}).then(async () => { // a failed batch must not poison later batches
      raw.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        raw.exec('COMMIT');
        return out;
      } catch (e) { raw.exec('ROLLBACK'); throw e; }
    })),
    close: () => raw.close(),
  };
}
