// Phase 12 data migration: legacy JSON document store -> normalized tables.
// Idempotent (INSERT OR IGNORE + schema_migrations), original data never deleted,
// duplicates/orphans reported and skipped, never silently merged.
// Usage (local rehearsal): node db/migrate.mjs --from data/db.json --to /tmp/aethermind.sqlite
import { readFileSync, existsSync } from 'node:fs';
import { applyMigration } from '../worker/src/db.mjs';
import { openSqlite } from './sqlite-adapter.mjs';

const KINDS = ['users', 'orgs', 'memberships', 'agents', 'missions', 'workflows', 'evidence', 'ledger', 'security', 'licenses', 'audit'];

export function auditStore(store) {
  const report = { counts: {}, duplicates: [], orphans: [], invalid: [] };
  for (const k of KINDS) {
    const rows = store[k] || [];
    report.counts[k] = rows.length;
    const seen = new Set();
    for (const r of rows) {
      if (!r.id) { report.invalid.push(`${k}: record without id`); continue; }
      if (seen.has(r.id)) report.duplicates.push(`${k}:${r.id}`);
      seen.add(r.id);
    }
  }
  const orgIds = new Set((store.orgs || []).map(o => o.id));
  const userIds = new Set((store.users || []).map(u => u.id));
  const agentIds = new Set((store.agents || []).map(a => a.id));
  const missionIds = new Set((store.missions || []).map(m => m.id));
  const emails = new Map();
  for (const u of store.users || []) {
    const e = String(u.email || '').toLowerCase();
    if (emails.has(e)) report.duplicates.push(`users:email:${e}`);
    emails.set(e, u.id);
    if (!u.passwordHash) report.invalid.push(`users:${u.id} missing passwordHash`);
  }
  for (const k of ['memberships', 'agents', 'missions', 'workflows', 'evidence', 'ledger', 'security', 'licenses', 'audit'])
    for (const r of store[k] || []) if (r.orgId && !orgIds.has(r.orgId)) report.orphans.push(`${k}:${r.id} -> missing org ${r.orgId}`);
  for (const m of store.memberships || []) if (!userIds.has(m.userId)) report.orphans.push(`memberships:${m.id} -> missing user ${m.userId}`);
  for (const m of store.missions || []) {
    if (m.assignedAgentId && !agentIds.has(m.assignedAgentId)) report.orphans.push(`missions:${m.id} -> missing agent ${m.assignedAgentId}`);
    const a = (store.agents || []).find(x => x.id === m.assignedAgentId);
    if (a && a.orgId !== m.orgId) report.invalid.push(`missions:${m.id} assigned agent belongs to another org`);
  }
  for (const w of store.workflows || []) if (w.missionId && !missionIds.has(w.missionId)) report.orphans.push(`workflows:${w.id} -> missing mission ${w.missionId}`);
  for (const l of store.ledger || []) {
    if (l.missionId && !missionIds.has(l.missionId)) report.orphans.push(`ledger:${l.id} -> missing mission ${l.missionId}`);
    if (!((l.debit > 0 && !l.credit) || (l.credit > 0 && !l.debit))) report.invalid.push(`ledger:${l.id} not one-sided`);
  }
  // Journal balance per tx
  const byTx = {};
  for (const l of store.ledger || []) { byTx[l.tx] ||= { d: 0, c: 0 }; byTx[l.tx].d += l.debit || 0; byTx[l.tx].c += l.credit || 0; }
  for (const [tx, v] of Object.entries(byTx)) if (Math.abs(v.d - v.c) > 1e-9) report.invalid.push(`ledger journal ${tx} unbalanced ${v.d} != ${v.c}`);
  report.sessions = Object.keys(store.sessions || {}).length;
  return report;
}

export async function migrateStore(db, store, schemaSql) {
  const audit = auditStore(store);
  const migration = await applyMigration(db, '0001_normalized_schema', schemaSql);
  const inserted = {}, skipped = {};
  const ins = async (kind, sql, binds) => {
    const r = await db.prepare(sql).bind(...binds).run();
    if (r.meta.changes) inserted[kind] = (inserted[kind] || 0) + 1;
    else skipped[kind] = (skipped[kind] || 0) + 1;
  };
  const at = new Date().toISOString();
  const orgIds = new Set((store.orgs || []).map(o => o.id));
  const userIds = new Set((store.users || []).map(u => u.id));
  for (const u of store.users || [])
    await ins('users', 'INSERT OR IGNORE INTO users(id,name,email,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)',
      [u.id, u.name, String(u.email).toLowerCase(), u.passwordHash, u.createdAt || at, u.createdAt || at]);
  for (const o of store.orgs || []) {
    await ins('orgs', 'INSERT OR IGNORE INTO organizations(id,name,edition,demo,emergency_stop,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      [o.id, o.name, o.edition || 'professional', o.demo ? 1 : 0, o.emergencyStop ? 1 : 0, o.createdAt || at, o.createdAt || at]);
    await ins('organization_settings', 'INSERT OR IGNORE INTO organization_settings(org_id,white_label_brand,white_label_accent,updated_at) VALUES(?,?,?,?)',
      [o.id, o.whiteLabel?.brand || 'AETHERMIND', o.whiteLabel?.accent || '#22d3ee', at]);
  }
  for (const m of store.memberships || []) {
    if (!orgIds.has(m.orgId) || !userIds.has(m.userId)) { skipped.memberships = (skipped.memberships || 0) + 1; continue; }
    await ins('memberships', 'INSERT OR IGNORE INTO memberships(id,org_id,user_id,role,created_at) VALUES(?,?,?,?,?)',
      [m.id, m.orgId, m.userId, m.role, at]);
  }
  for (const [tokenHash, s] of Object.entries(store.sessions || {})) {
    if (!userIds.has(s.userId)) { skipped.sessions = (skipped.sessions || 0) + 1; continue; }
    const created = s.createdAt || at;
    const expires = new Date(new Date(created).getTime() + 7 * 864e5).toISOString();
    await ins('sessions', 'INSERT OR IGNORE INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)',
      [tokenHash, s.userId, created, expires]);
  }
  for (const a of store.agents || []) {
    if (!orgIds.has(a.orgId)) { skipped.agents = (skipped.agents || 0) + 1; continue; }
    await ins('agents', `INSERT OR IGNORE INTO agents(id,org_id,owner_user_id,name,description,category,status,verification,protocols_json,dna_json,reputation,completed,failed,workload,demo,last_activity_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [a.id, a.orgId, userIds.has(a.owner) ? a.owner : null, a.name, a.description || '', a.category || 'general', a.status || 'available',
       a.verification || 'unverified', JSON.stringify(a.protocols || []), JSON.stringify(a.dna || {}), a.reputation || 0, a.completed || 0,
       a.failed || 0, a.workload || 0, a.demo ? 1 : 0, a.lastActivity || null, a.createdAt || at, a.createdAt || at]);
    for (const c of [...new Set(a.capabilities || [])])
      await ins('agent_capabilities', 'INSERT OR IGNORE INTO agent_capabilities(org_id,agent_id,capability) VALUES(?,?,?)', [a.orgId, a.id, c]);
  }
  const agentOrg = new Map((store.agents || []).map(a => [a.id, a.orgId]));
  for (const m of store.missions || []) {
    if (!orgIds.has(m.orgId)) { skipped.missions = (skipped.missions || 0) + 1; continue; }
    const assigned = m.assignedAgentId && agentOrg.get(m.assignedAgentId) === m.orgId ? m.assignedAgentId : null;
    await ins('missions', `INSERT OR IGNORE INTO missions(id,org_id,title,description,capabilities_json,budget_minor,currency,deadline,status,assigned_agent_id,deliverable,verification,created_by,demo,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [m.id, m.orgId, m.title, m.description || '', JSON.stringify(m.capabilities || []), Math.round((m.budget || 0) * 100),
       'SIM-USD', m.deadline || null, m.status, assigned, m.deliverable || null,
       typeof m.verification === 'string' ? m.verification : null, userIds.has(m.createdBy) ? m.createdBy : null,
       m.demo ? 1 : 0, m.createdAt || at, m.createdAt || at]);
    if (assigned) await ins('mission_assignments', 'INSERT OR IGNORE INTO mission_assignments(id,org_id,mission_id,agent_id,created_at) VALUES(?,?,?,?,?)',
      ['asn_' + m.id, m.orgId, m.id, assigned, m.createdAt || at]);
    let prevStatus = null;
    for (const [i, h] of (m.history || []).entries()) {
      await ins('mission_events', 'INSERT OR IGNORE INTO mission_events(id,org_id,mission_id,from_status,to_status,actor_user_id,note,created_at) VALUES(?,?,?,?,?,?,?,?)',
        [`mev_${m.id}_${i}`, m.orgId, m.id, prevStatus, h.status, userIds.has(h.by) ? h.by : null, h.note || '', h.at || at]);
      prevStatus = h.status;
    }
  }
  const missionOrg = new Map((store.missions || []).map(m => [m.id, m.orgId]));
  for (const w of store.workflows || []) {
    if (!orgIds.has(w.orgId)) { skipped.workflows = (skipped.workflows || 0) + 1; continue; }
    await ins('workflow_executions', `INSERT OR IGNORE INTO workflow_executions(id,org_id,mission_id,mode,label,steps_json,status,idempotency_key,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [w.id, w.orgId, missionOrg.get(w.missionId) === w.orgId ? w.missionId : null, w.mode, w.label,
       JSON.stringify(w.steps || []), w.status, w.idempotencyKey || null, userIds.has(w.createdBy) ? w.createdBy : null, w.createdAt || at]);
  }
  const seqByOrg = {};
  for (const e of store.evidence || []) {
    if (!orgIds.has(e.orgId)) { skipped.evidence = (skipped.evidence || 0) + 1; continue; }
    seqByOrg[e.orgId] = (seqByOrg[e.orgId] || 0) + 1;
    await ins('evidence', `INSERT OR IGNORE INTO evidence_records(id,org_id,actor_user_id,type,payload_json,prev_hash,hash,seq,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      [e.id, e.orgId, userIds.has(e.actor) ? e.actor : null, e.type, JSON.stringify(e.payload ?? {}), e.prevHash, e.hash, seqByOrg[e.orgId], e.at || at]);
  }
  const journals = {};
  for (const l of store.ledger || []) (journals[l.tx] ||= []).push(l);
  for (const [tx, rows] of Object.entries(journals)) {
    const firstRow = rows[0];
    if (!orgIds.has(firstRow.orgId)) { skipped.ledger = (skipped.ledger || 0) + rows.length; continue; }
    await ins('ledger_journals', 'INSERT OR IGNORE INTO ledger_journals(id,org_id,mission_id,kind,memo,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?)',
      [tx, firstRow.orgId, missionOrg.get(firstRow.missionId) === firstRow.orgId ? firstRow.missionId : null,
       firstRow.kind || 'escrow-sim', firstRow.memo || '', firstRow.idempotencyKey || null, firstRow.at || at]);
    for (const l of rows) {
      const accId = 'acc_' + l.orgId + '_' + l.account;
      await ins('ledger_accounts', 'INSERT OR IGNORE INTO ledger_accounts(id,org_id,code) VALUES(?,?,?)', [accId, l.orgId, l.account]);
      await ins('ledger', `INSERT OR IGNORE INTO ledger_entries(id,org_id,journal_id,account_id,debit_minor,credit_minor,created_at)
        VALUES(?,?,?,?,?,?,?)`,
        [l.id, l.orgId, tx, accId, Math.round((l.debit || 0) * 100), Math.round((l.credit || 0) * 100), l.at || at]);
    }
  }
  for (const s of store.security || []) {
    if (!orgIds.has(s.orgId)) { skipped.security = (skipped.security || 0) + 1; continue; }
    await ins('security', `INSERT OR IGNORE INTO security_events(id,org_id,severity,rule,resource,evidence,status,dedupe_key,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      [s.id, s.orgId, s.severity, s.rule, s.resource, s.evidence || '', s.status || 'open',
       s.status === 'open' ? `${s.rule}:${s.resource}` : null, s.at || at]);
  }
  for (const l of store.licenses || []) {
    if (!orgIds.has(l.orgId)) { skipped.licenses = (skipped.licenses || 0) + 1; continue; }
    await ins('licenses', 'INSERT OR IGNORE INTO licenses(id,org_id,edition,status,seats,expires_at,note,created_at) VALUES(?,?,?,?,?,?,?,?)',
      [l.id, l.orgId, l.edition, l.status, l.seats, l.expiresAt || null, l.note || '', at]);
  }
  for (const a of store.audit || []) {
    if (!orgIds.has(a.orgId)) { skipped.audit = (skipped.audit || 0) + 1; continue; }
    await ins('audit', 'INSERT OR IGNORE INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)',
      [a.id, a.orgId, userIds.has(a.actor) ? a.actor : null, a.action, a.detail || '', a.at || at]);
  }
  // Integrity verification
  const fk = (await db.prepare('PRAGMA foreign_key_check').all()).results;
  const counts = {};
  for (const t of ['organizations', 'users', 'memberships', 'sessions', 'agents', 'missions', 'workflow_executions', 'evidence_records', 'ledger_journals', 'ledger_entries', 'security_events', 'licenses', 'audit_records'])
    counts[t] = (await db.prepare(`SELECT COUNT(*) c FROM ${t}`).first()).c;
  const unbalanced = (await db.prepare(`SELECT journal_id FROM ledger_entries GROUP BY journal_id
    HAVING SUM(debit_minor) <> SUM(credit_minor)`).all()).results;
  return { audit, migration, inserted, skipped, integrity: { foreignKeyViolations: fk.length, unbalancedJournals: unbalanced.length, counts } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1]]); return acc;
  }, []));
  const from = args.from || 'data/db.json', to = args.to || '/tmp/aethermind-normalized.sqlite';
  if (!existsSync(from)) { console.error('source not found:', from); process.exit(1); }
  const store = JSON.parse(readFileSync(from, 'utf8'));
  const schema = readFileSync(new URL('./migrations/0001_normalized_schema.sql', import.meta.url), 'utf8');
  const db = openSqlite(to);
  const report = await migrateStore(db, store, schema);
  const schema2 = readFileSync(new URL('./migrations/0002_backend_upgrade.sql', import.meta.url), 'utf8');
  report.migration0002 = await applyMigration(db, '0002_backend_upgrade', schema2);
  console.log(JSON.stringify({ source: from, target: to, ...report }, null, 2));
  db.close();
}
