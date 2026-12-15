// Restore rehearsal + migration rehearsal from a D1 export, then emit
// normalized INSERT OR IGNORE SQL for remote apply. Original export untouched.
// Usage: node db/rehearse-staging.mjs backups/<export>.sql /tmp/normalized-apply.sql
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { migrateStore } from './migrate.mjs';
import { openSqlite } from './sqlite-adapter.mjs';

const [exportPath, outSql] = process.argv.slice(2);
if (!exportPath || !outSql) { console.error('usage: rehearse-staging.mjs <export.sql> <out.sql>'); process.exit(1); }

// 1. Restore rehearsal: import export into a fresh local DB, count rows.
const restoredPath = '/tmp/aethermind-restore-rehearsal.sqlite';
rmSync(restoredPath, { force: true });
const restored = new DatabaseSync(restoredPath);
restored.exec(readFileSync(exportPath, 'utf8'));
const entities = restored.prepare('SELECT kind, doc FROM aethermind_entities').all();
const meta = restored.prepare("SELECT v FROM aethermind_meta WHERE k='state'").get();
const byKind = {};
const store = { sessions: {}, emergencyStop: false };
for (const r of entities) { byKind[r.kind] = (byKind[r.kind] || 0) + 1; (store[r.kind] ||= []).push(JSON.parse(r.doc)); }
if (meta) { const s = JSON.parse(meta.v); store.sessions = s.sessions || {}; store.emergencyStop = !!s.emergencyStop; }
console.log('RESTORE OK entities=', entities.length, JSON.stringify(byKind), 'sessions=', Object.keys(store.sessions).length);

// 2. Migration rehearsal twice (idempotency) into normalized schema.
const targetPath = '/tmp/aethermind-normalized-rehearsal.sqlite';
rmSync(targetPath, { force: true });
const schema = readFileSync(new URL('./migrations/0001_normalized_schema.sql', import.meta.url), 'utf8');
const db = openSqlite(targetPath);
const r1 = await migrateStore(db, store, schema);
const r2 = await migrateStore(db, store, schema);
console.log('MIGRATION run1 integrity=', JSON.stringify(r1.integrity));
console.log('MIGRATION run1 audit dup=', r1.audit.duplicates.length, 'orphans=', r1.audit.orphans.length, 'invalid=', r1.audit.invalid.length);
if (r1.audit.invalid.length) console.log('INVALID:', r1.audit.invalid);
if (r1.audit.orphans.length) console.log('ORPHANS:', r1.audit.orphans);
console.log('MIGRATION run2 inserted=', JSON.stringify(r2.inserted), 'integrity=', JSON.stringify(r2.integrity));
if (r1.integrity.foreignKeyViolations || r1.integrity.unbalancedJournals) { console.error('INTEGRITY FAIL'); process.exit(2); }
db.close();

// 3. Emit normalized data as INSERT OR IGNORE for remote D1 apply (schema first).
const src = new DatabaseSync(targetPath, { readOnly: true });
const tables = src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
const esc = v => v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
// FK-safe order: parents first.
const order = ['schema_migrations','organizations','users','memberships','sessions','organization_settings','agents','agent_capabilities','missions','mission_assignments','mission_events','workflow_definitions','workflow_executions','reputation_events','evidence_records','ledger_accounts','ledger_journals','ledger_entries','security_events','audit_records','licenses','idempotency_keys'];
let sql = '-- AETHERMIND normalized data migrated from staging legacy export (idempotent)\nPRAGMA defer_foreign_keys=TRUE;\n';
let total = 0;
for (const t of order) {
  if (!tables.includes(t)) continue;
  const cols = src.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  for (const row of src.prepare(`SELECT * FROM ${t}`).all()) {
    sql += `INSERT OR IGNORE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(c => esc(row[c])).join(',')});\n`;
    total++;
  }
}
writeFileSync(outSql, sql);
console.log('APPLY SQL rows=', total, 'bytes=', sql.length, '->', outSql);
