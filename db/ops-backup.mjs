// Phase 19 backup drill automation (local only, never touches staging data).
// Usage: node db/ops-backup.mjs <backup.sql> [--record-db <sqlite-file>]
// Restores the export into throwaway SQLite, verifies integrity/FK/ledger/
// evidence sequence, prints one JSON line, and optionally records the run in
// a local database that already has migration 0008 (ops_backup_runs).
// Recording into live staging is done by a platform admin via
// POST /api/ops/backup-runs with the JSON fields printed here.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openSqlite } from './sqlite-adapter.mjs';

const args = process.argv.slice(2);
const path = args.find(a => !a.startsWith('--'));
const recordIdx = args.indexOf('--record-db');
const recordDbPath = recordIdx >= 0 ? args[recordIdx + 1] : null;
if (!path || !existsSync(path)) {
  console.error(JSON.stringify({ ok: false, error: 'backup file not found', path: path || null }));
  process.exit(1);
}
const startedAt = new Date().toISOString();
const sql = readFileSync(path, 'utf8');
const sha256 = createHash('sha256').update(sql).digest('hex');
let result;
try {
  const db = openSqlite();
  db.raw.exec(sql.replace(/^PRAGMA defer_foreign_keys=TRUE;$/m, 'PRAGMA defer_foreign_keys=ON;'));
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  let rows = 0;
  for (const t of tables) rows += db.raw.prepare(`SELECT COUNT(*) c FROM "${t}"`).get().c;
  const fk = db.raw.prepare('PRAGMA foreign_key_check').all().length;
  const integrity = Object.values(db.raw.prepare('PRAGMA integrity_check').get())[0];
  let ok = fk === 0 && rows > 0 && integrity === 'ok';
  let ledgerBalanced = null, evidenceSeqGaps = null, migrations = [];
  if (tables.includes('organizations')) {
    for (const t of ['users', 'memberships', 'schema_migrations', 'evidence_records', 'ledger_journals', 'ledger_entries'])
      if (!tables.includes(t)) ok = false;
    if (tables.includes('ledger_entries')) {
      const bal = db.raw.prepare('SELECT COALESCE(SUM(debit_minor),0) d,COALESCE(SUM(credit_minor),0) c FROM ledger_entries').get();
      ledgerBalanced = bal.d === bal.c; if (!ledgerBalanced) ok = false;
    }
    if (tables.includes('evidence_records')) {
      evidenceSeqGaps = db.raw.prepare(`SELECT COUNT(*) c FROM evidence_records e
        WHERE e.seq>1 AND NOT EXISTS(SELECT 1 FROM evidence_records p WHERE p.org_id=e.org_id AND p.seq=e.seq-1)`).get().c;
      if (evidenceSeqGaps) ok = false;
    }
    if (tables.includes('schema_migrations'))
      migrations = db.raw.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r => r.version);
  } else if (!tables.includes('aethermind_entities')) ok = false;
  result = { ok, kind: 'drill', status: ok ? 'success' : 'failed', rows, sha256,
    bytes: Buffer.byteLength(sql), tables: tables.length, fkViolations: fk, integrity,
    ledgerBalanced, evidenceSeqGaps, migrations, startedAt, finishedAt: new Date().toISOString(),
    locationLabel: path.split('/').slice(-2).join('/') };
} catch (e) {
  result = { ok: false, kind: 'drill', status: 'failed', rows: null, sha256,
    error: String(e?.name || 'Error'), startedAt, finishedAt: new Date().toISOString(),
    locationLabel: path.split('/').slice(-2).join('/') };
}
if (recordDbPath) {
  const { default: Database } = await import('node:sqlite').catch(() => ({}));
  if (!Database) { console.error('node:sqlite unavailable for --record-db'); process.exit(2); }
  const local = new Database(recordDbPath);
  const has = local.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ops_backup_runs'").get();
  if (!has) { console.error('record db has no ops_backup_runs (apply migration 0008 first)'); process.exit(2); }
  local.prepare(`INSERT INTO ops_backup_runs(id,kind,status,rows,sha256,location_label,detail,started_at,finished_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('bak_' + sha256.slice(0, 20), result.kind, result.status,
    result.rows, result.sha256, result.locationLabel, 'local drill automation',
    result.startedAt, result.finishedAt);
  result.recordedLocally = true;
}
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
