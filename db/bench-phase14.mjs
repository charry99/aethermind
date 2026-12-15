// Phase 14 bottleneck measurement (local node:sqlite, isolated in-memory DB).
// Direct inserts bypass edition limits to model enterprise-scale registries.
// Numbers are local measurements only, NOT production capacity claims.
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import { openSqlite } from './sqlite-adapter.mjs';
const sql = f => readFileSync(new URL('./migrations/' + f, import.meta.url), 'utf8');
const db = openSqlite();
for (const [v, f] of [['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],['0004_scalability_jobs','0004_scalability_jobs.sql']])
  await repo.applyMigration(db, v, sql(f));
const { user, org } = await repo.register(db, { name:'Bench', email:'bench@p14.local', password:'password-123', orgName:'Bench Org' });
const N = Number(process.argv[2] || 2000), at = new Date().toISOString();
const stmts = [];
for (let i=0;i<N;i++) stmts.push(db.prepare("INSERT INTO agents(id,org_id,owner_user_id,name,description,category,status,verification,created_at,updated_at) VALUES(?,?,?,?,?,'general','available','unverified',?,?)")
  .bind('agt_b'+i, org.id, user.id, 'Agent '+i, 'bench agent '+i, at, at));
for (let i=0;i<N;i++) stmts.push(db.prepare("INSERT INTO missions(id,org_id,title,status,created_by,created_at,updated_at) VALUES(?,?,?,'draft',?,?,?)")
  .bind('mis_b'+i, org.id, 'Mission '+i, user.id, at, at));
for (let i=0;i<200;i++) stmts.push(db.prepare("INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)")
  .bind('aud_b'+i, org.id, user.id, 'bench', '', at));
await db.batch(stmts);
async function time(label, fn, reps=5){ const ts=[]; let out; for(let i=0;i<reps;i++){const t=performance.now(); out=await fn(); ts.push(performance.now()-t);} ts.sort((a,b)=>a-b);
  console.log(JSON.stringify({label, rows:Array.isArray(out)?out.length:(out?.agents??out?.count??null), medianMs:+ts[reps>>1].toFixed(2), minMs:+ts[0].toFixed(2), bytes:JSON.stringify(out).length})); return out; }
console.log(JSON.stringify({seed:{agents:N,missions:N,audit:200}, runtime:'node:sqlite in-memory, single process'}));
await time('searchAgents page100 (was unbounded)', ()=>repo.searchAgents(db,org.id));
await time('searchAgents q SQL-side', ()=>repo.searchAgents(db,org.id,'Agent 1999'));
await time('listMissions page100 (was unbounded)', ()=>repo.listMissions(db,org.id));
await time('stats single aggregate query', ()=>repo.stats(db,org.id));
await time('listAudit LIMIT100', ()=>repo.listAudit(db,org.id));
await time('verifyEvidenceChain (0 records)', ()=>repo.verifyEvidenceChain(db,org.id));
await time('login PBKDF2', ()=>repo.login(db,'bench@p14.local','password-123'), 3);
const plan = async (label,q,...b)=>console.log(label, JSON.stringify((await db.prepare('EXPLAIN QUERY PLAN '+q).bind(...b).all()).results.map(r=>r.detail)));
await plan('plan agents org order reputation','SELECT * FROM agents WHERE org_id=? ORDER BY reputation DESC',org.id);
await plan('plan missions org order created','SELECT * FROM missions WHERE org_id=? ORDER BY created_at',org.id);
await plan('plan ledger org order created','SELECT * FROM ledger_entries WHERE org_id=? ORDER BY created_at,rowid',org.id);
