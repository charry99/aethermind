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
console.log(fk.length === 0 && total > 0 ? 'DRILL PASS' : 'DRILL FAIL');
process.exit(fk.length === 0 && total > 0 ? 0 : 1);
