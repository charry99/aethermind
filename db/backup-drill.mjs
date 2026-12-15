// Backup/restore drill: restore a D1 SQL export into throwaway SQLite and verify.
// Usage: node db/backup-drill.mjs [path-to-backup.sql]
// Never touches staging/production. Prints counts only, never row contents.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openSqlite } from './sqlite-adapter.mjs';

const path = process.argv[2] || new URL('../backups/aethermind-db-20261215T053435Z.sql', import.meta.url).pathname;
if (!existsSync(path)) { console.error('backup not found:', path); process.exit(1); }
const sql = readFileSync(path, 'utf8');
console.log('file:', path);
console.log('bytes:', Buffer.byteLength(sql));
console.log('sha256:', createHash('sha256').update(sql).digest('hex'));
const db = openSqlite();
db.raw.exec(sql.replace(/^PRAGMA defer_foreign_keys=TRUE;$/m, 'PRAGMA defer_foreign_keys=ON;'));
const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
let total = 0;
for (const t of tables) {
  const c = db.raw.prepare(`SELECT COUNT(*) c FROM "${t}"`).get().c;
  total += c;
  console.log(`table ${t}: ${c} rows`);
}
const fk = db.raw.prepare('PRAGMA foreign_key_check').all();
console.log('foreign_key_violations:', fk.length);
console.log('total_rows:', total);
const integrity=db.raw.prepare('PRAGMA integrity_check').get();
const has=t=>tables.includes(t);
let ok=fk.length===0&&total>0&&Object.values(integrity)[0]==='ok';
if(has('organizations')){ for(const t of ['users','memberships','schema_migrations','evidence_records','ledger_journals','ledger_entries']) if(!has(t)) ok=false;
  const bal=db.raw.prepare('SELECT COALESCE(SUM(debit_minor),0) d,COALESCE(SUM(credit_minor),0) c FROM ledger_entries').get();
  console.log('ledger_balanced:',bal.d===bal.c); if(bal.d!==bal.c)ok=false;
  const gaps=db.raw.prepare('SELECT COUNT(*) c FROM evidence_records e WHERE e.seq>1 AND NOT EXISTS(SELECT 1 FROM evidence_records p WHERE p.org_id=e.org_id AND p.seq=e.seq-1)').get().c;
  console.log('evidence_seq_gaps:',gaps); if(gaps)ok=false;
  console.log('migrations:',db.raw.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r=>r.version).join(','));
} else if(!has('aethermind_entities')) ok=false;
console.log('integrity:',Object.values(integrity)[0]);
console.log(ok ? 'DRILL PASS' : 'DRILL FAIL');
process.exit(ok ? 0 : 1);
