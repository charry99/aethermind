import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as core from '../worker/src/core.mjs';
import * as repo from '../worker/src/db.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { migrateStore, auditStore } from '../db/migrate.mjs';

const schema = readFileSync(new URL('../db/migrations/0001_normalized_schema.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../db/migrations/0001_rollback.sql', import.meta.url), 'utf8');

async function freshDb() {
  const db = openSqlite();
  await repo.applyMigration(db, '0001_normalized_schema', schema);
  return db;
}
async function twoOrgs(db) {
  const a = await repo.register(db, { name: 'A', email: 'a@p12.local', password: 'password-123', orgName: 'Org A' });
  const b = await repo.register(db, { name: 'B', email: 'b@p12.local', password: 'password-123', orgName: 'Org B' });
  return { a, b };
}

test('migration applies once, idempotent replay, checksum guard', async () => {
  const db = openSqlite();
  const r1 = await repo.applyMigration(db, '0001_normalized_schema', schema);
  assert.equal(r1.applied, true);
  const r2 = await repo.applyMigration(db, '0001_normalized_schema', schema);
  assert.equal(r2.applied, false); assert.equal(r2.idempotentReplay, true);
  await assert.rejects(() => repo.applyMigration(db, '0001_normalized_schema', schema + '\n-- tampered'), /checksum mismatch/);
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  for (const t of ['organizations','users','memberships','sessions','agents','agent_capabilities','missions','mission_assignments','mission_events','workflow_definitions','workflow_executions','reputation_events','evidence_records','ledger_accounts','ledger_entries','security_events','audit_records','licenses','organization_settings'])
    assert.ok(tables.includes(t), 'missing table ' + t);
});

test('rollback drops only normalized tables, legacy untouched', async () => {
  const db = await freshDb();
  await db.prepare('CREATE TABLE aethermind_entities(kind TEXT,id TEXT,org_id TEXT,doc TEXT,PRIMARY KEY(kind,id))').run();
  await db.prepare("INSERT INTO aethermind_entities VALUES('orgs','org_x',NULL,'{}')").run();
  await db.batch(repo.splitSql(rollback).map(s => db.prepare(s)));
  const left = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(left.includes('aethermind_entities'));
  assert.ok(!left.includes('organizations'));
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM aethermind_entities').first()).c, 1);
});

test('JSON store migration: counts, integrity, idempotent rerun, original preserved', async () => {
  const store = core.emptyStore();
  await core.seedDemo(store);
  const other = await core.register(store, { name: 'Real', email: 'real@p12.local', password: 'password-123' });
  core.createAgent(store, other.org.id, other.user.id, { name: 'Real Agent', capabilities: 'research' });
  const snapshot = JSON.stringify(store);
  const db = openSqlite();
  const r1 = await migrateStore(db, store, schema);
  assert.equal(r1.integrity.foreignKeyViolations, 0);
  assert.equal(r1.integrity.unbalancedJournals, 0);
  assert.equal(r1.integrity.counts.organizations, 2);
  assert.equal(r1.integrity.counts.agents, 7);
  assert.equal(r1.audit.duplicates.length, 0);
  assert.equal(r1.audit.orphans.length, 0);
  const r2 = await migrateStore(db, store, schema);
  assert.deepEqual(r2.integrity.counts, r1.integrity.counts, 'rerun must not duplicate');
  assert.equal(JSON.stringify(store), snapshot, 'source store untouched');
  // migrated demo evidence chain still verifies (hashes preserved)
  const demoOrg = store.orgs.find(o => o.demo);
  assert.equal((await repo.verifyEvidenceChain(db, demoOrg.id)).ok, true);
  assert.equal((await repo.ledgerBalance(db, demoOrg.id)).balanced, true);
});

test('migration audit detects duplicates, orphans, unbalanced, cross-org assignment', () => {
  const store = core.emptyStore();
  store.orgs.push({ id: 'org_1', name: 'X', edition: 'starter' });
  store.users.push({ id: 'usr_1', email: 'dup@x.local', passwordHash: 'h' }, { id: 'usr_1', email: 'dup@x.local', passwordHash: 'h' });
  store.agents.push({ id: 'agt_1', orgId: 'org_missing', name: 'Ghost' }, { id: 'agt_2', orgId: 'org_1', name: 'Real' });
  store.missions.push({ id: 'mis_1', orgId: 'org_1', title: 'M', status: 'draft', assignedAgentId: 'agt_1' });
  store.ledger.push({ id: 'led_1', orgId: 'org_1', tx: 'tx1', account: 'escrow-sim', debit: 10, credit: 0 },
                    { id: 'led_2', orgId: 'org_1', tx: 'tx1', account: 'agent-earnings-sim', debit: 0, credit: 9 });
  const r = auditStore(store);
  assert.ok(r.duplicates.length >= 2);
  assert.ok(r.orphans.some(o => o.includes('agt_1')));
  assert.ok(r.invalid.some(i => i.includes('unbalanced')));
  assert.ok(r.invalid.some(i => i.includes('another org')));
});

test('concurrent optimistic update: one writer wins, stale writer conflicts, no lost update', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const agent = await repo.createAgent(db, a.org.id, a.user.id, { name: 'Worker' });
  const read1 = await repo.getAgent(db, a.org.id, agent.id);
  const read2 = await repo.getAgent(db, a.org.id, agent.id);
  await repo.updateAgent(db, a.org.id, agent.id, read1.version, { status: 'active' });
  await assert.rejects(() => repo.updateAgent(db, a.org.id, agent.id, read2.version, { status: 'suspended' }), /version conflict/);
  const final = await repo.getAgent(db, a.org.id, agent.id);
  assert.equal(final.status, 'active'); assert.equal(final.version, read1.version + 1);
});

test('concurrent mission transition: exactly one lands, one event, reputation once', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const agent = await repo.createAgent(db, a.org.id, a.user.id, { name: 'W' });
  const m = await repo.createMission(db, a.org.id, a.user.id, { title: 'Race', assignedAgentId: agent.id });
  for (const to of ['published','matched','accepted','running','submitted','verification'])
    await repo.transitionMission(db, a.org.id, a.user.id, m.id, to);
  const cur = await repo.getMission(db, a.org.id, m.id);
  const results = await Promise.allSettled([
    repo.transitionMission(db, a.org.id, a.user.id, m.id, 'approved', '', { expectedVersion: cur.version }),
    repo.transitionMission(db, a.org.id, a.user.id, m.id, 'approved', '', { expectedVersion: cur.version }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
  const after = await repo.getMission(db, a.org.id, m.id);
  assert.equal(after.status, 'approved');
  assert.equal(after.history.filter(h => h.status === 'approved').length, 1);
  assert.equal((await repo.getAgent(db, a.org.id, agent.id)).completed, 1);
});

test('concurrent agent creates: none lost (entity writes, no whole-store overwrite)', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    repo.createAgent(db, a.org.id, a.user.id, { name: 'Agent ' + i, capabilities: 'research' })));
  assert.equal((await repo.searchAgents(db, a.org.id)).length, 20);
  assert.equal((await repo.searchAgents(db, a.org.id, '', 'research')).length, 20);
});

test('idempotency: agent/mission/swarm/ledger/transition replays return original', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const a1 = await repo.createAgent(db, a.org.id, a.user.id, { name: 'Once' }, 'k-agent');
  const a2 = await repo.createAgent(db, a.org.id, a.user.id, { name: 'Once' }, 'k-agent');
  assert.equal(a1.id, a2.id);
  const m1 = await repo.createMission(db, a.org.id, a.user.id, { title: 'Once' }, 'k-mission');
  const m2 = await repo.createMission(db, a.org.id, a.user.id, { title: 'Once' }, 'k-mission');
  assert.equal(m1.id, m2.id);
  const w1 = await repo.runSwarm(db, a.org.id, a.user.id, m1.id, 'k-swarm');
  const w2 = await repo.runSwarm(db, a.org.id, a.user.id, m1.id, 'k-swarm');
  assert.equal(w1.id, w2.id);
  const l1 = await repo.ledgerEntry(db, a.org.id, a.user.id, { missionId: m1.id, amount: 10, idempotencyKey: 'k-ledger' });
  const l2 = await repo.ledgerEntry(db, a.org.id, a.user.id, { missionId: m1.id, amount: 10, idempotencyKey: 'k-ledger' });
  assert.equal(l1.tx, l2.tx); assert.equal(l2.idempotentReplay, true);
  await repo.transitionMission(db, a.org.id, a.user.id, m1.id, 'published', '', { idempotencyKey: 'k-trans' });
  const replay = await repo.transitionMission(db, a.org.id, a.user.id, m1.id, 'published', '', { idempotencyKey: 'k-trans' });
  assert.equal(replay.history.filter(h => h.status === 'published').length, 1);
  assert.equal((await repo.stats(db, a.org.id)).agents, 1);
});

test('financial integrity: unbalanced rejected, duplicate settlement rejected, balanced atomic', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const m = await repo.createMission(db, a.org.id, a.user.id, { title: 'Pay sim', budget: 50 });
  await assert.rejects(() => repo.postJournal(db, a.org.id, a.user.id, {
    missionId: m.id, entries: [{ account: 'escrow-sim', debitMinor: 5000, creditMinor: 0 },
                               { account: 'agent-earnings-sim', debitMinor: 0, creditMinor: 4999 }] }), /unbalanced/);
  await assert.rejects(() => repo.postJournal(db, a.org.id, a.user.id, {
    entries: [{ account: 'x', debitMinor: 100, creditMinor: 100 }, { account: 'y', debitMinor: 0, creditMinor: 100 }] }), /one-sided/);
  await db.prepare("UPDATE missions SET status='approved' WHERE id=?").bind(m.id).run();
  await repo.ledgerEntry(db, a.org.id, a.user.id, { missionId: m.id, amount: 50, kind: 'settlement' });
  await assert.rejects(() => repo.ledgerEntry(db, a.org.id, a.user.id, { missionId: m.id, amount: 50, kind: 'settlement' }),
    /duplicate settlement/);
  const bal = await repo.ledgerBalance(db, a.org.id);
  assert.equal(bal.balanced, true); assert.equal(bal.debit, 50); assert.equal(bal.simulation, true);
  const rows = await repo.listLedger(db, a.org.id);
  assert.ok(rows.every(r => r.currency === 'SIM-USD' && r.simulation === true));
});

test('cross-tenant attacks: every read/write path denied or empty for other org', async () => {
  const db = await freshDb(); const { a, b } = await twoOrgs(db);
  const agent = await repo.createAgent(db, a.org.id, a.user.id, { name: 'Secret Agent', capabilities: 'research' });
  const m = await repo.createMission(db, a.org.id, a.user.id, { title: 'Secret Mission', assignedAgentId: agent.id });
  await repo.ledgerEntry(db, a.org.id, a.user.id, { missionId: m.id, amount: 5 });
  await repo.appendEvidence(db, a.org.id, a.user.id, 'secret', { x: 1 });
  await repo.securityScan(db, a.org.id);
  // membership / session
  assert.equal(await repo.canAccess(db, b.user.id, a.org.id), false);
  assert.equal(await repo.roleOf(db, b.user.id, a.org.id), null);
  assert.deepEqual((await repo.orgsForUser(db, b.user.id)).map(o => o.id), [b.org.id]);
  // reads scoped to B org see nothing of A
  assert.equal(await repo.getAgent(db, b.org.id, agent.id), null);
  assert.equal(await repo.getMission(db, b.org.id, m.id), null);
  assert.equal((await repo.searchAgents(db, b.org.id)).length, 0);
  assert.equal((await repo.listMissions(db, b.org.id)).length, 0);
  assert.equal((await repo.listLedger(db, b.org.id)).length, 0);
  assert.equal((await repo.listEvidence(db, b.org.id)).length, 0);
  assert.equal((await repo.listAudit(db, b.org.id)).every(x => x.orgId === b.org.id), true);
  assert.equal((await repo.stats(db, b.org.id)).agents, 0);
  // writes with A ids under B org rejected
  await assert.rejects(() => repo.transitionMission(db, b.org.id, b.user.id, m.id, 'published'), /not found in org/);
  await assert.rejects(() => repo.runSwarm(db, b.org.id, b.user.id, m.id), /mission not found/);
  await assert.rejects(() => repo.ledgerEntry(db, b.org.id, b.user.id, { missionId: m.id, amount: 1 }), /mission not found in org/);
  await assert.rejects(() => repo.createMission(db, b.org.id, b.user.id, { title: 'Steal', assignedAgentId: agent.id }), /assigned agent not found in org/);
  await assert.rejects(() => repo.updateAgent(db, b.org.id, agent.id, 1, { status: 'suspended' }), /conflict or not found/);
  await assert.rejects(() => repo.setEmergencyStop(db, a.org.id, b.user.id, true), /owner\/admin only/);
  await assert.rejects(() => repo.setWhiteLabel(db, a.org.id, b.user.id, { brand: 'Hacked' }), /owner\/admin only/);
  // A data unchanged
  assert.equal((await repo.getMission(db, a.org.id, m.id)).status, 'draft');
  assert.equal((await repo.getAgent(db, a.org.id, agent.id)).status, 'available');
});

test('session expiry and revocation', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const { token } = await repo.login(db, 'a@p12.local', 'password-123');
  assert.equal((await repo.userForToken(db, token)).email, 'a@p12.local');
  await repo.revokeSession(db, token);
  assert.equal(await repo.userForToken(db, token), null);
  const again = await repo.login(db, 'a@p12.local', 'password-123');
  await db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
  assert.equal(await repo.userForToken(db, again.token), null);
});

test('emergency stop blocks mission/swarm/ledger, release restores', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const m = await repo.createMission(db, a.org.id, a.user.id, { title: 'M' });
  await repo.setEmergencyStop(db, a.org.id, a.user.id, true);
  await assert.rejects(() => repo.createMission(db, a.org.id, a.user.id, { title: 'X' }), /emergency stop/);
  await assert.rejects(() => repo.runSwarm(db, a.org.id, a.user.id, m.id), /emergency stop/);
  await assert.rejects(() => repo.ledgerEntry(db, a.org.id, a.user.id, { amount: 1 }), /emergency stop/);
  await repo.setEmergencyStop(db, a.org.id, a.user.id, false);
  assert.ok(await repo.createMission(db, a.org.id, a.user.id, { title: 'Y' }));
});

test('failure recovery: batch atomicity rolls back partial writes', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  const before = (await repo.searchAgents(db, a.org.id)).length;
  await assert.rejects(() => db.batch([
    db.prepare(`INSERT INTO agents(id,org_id,name,created_at,updated_at) VALUES('agt_partial',?,'Partial',?,?)`)
      .bind(a.org.id, new Date().toISOString(), new Date().toISOString()),
    db.prepare('INSERT INTO agents(id,org_id,name,created_at,updated_at) VALUES(?,?,?,?,?)')
      .bind('agt_bad', 'org_missing', 'Bad FK', new Date().toISOString(), new Date().toISOString()),
  ]), /FOREIGN KEY|constraint/i);
  assert.equal((await repo.searchAgents(db, a.org.id)).length, before, 'partial agent must be rolled back');
  // duplicate email registration leaves no orphan org
  const orgsBefore = (await db.prepare('SELECT COUNT(*) c FROM organizations').first()).c;
  await assert.rejects(() => repo.register(db, { name: 'Dup', email: 'a@p12.local', password: 'password-123' }), /registration failed/);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM organizations').first()).c, orgsBefore);
});

test('evidence chain: concurrent appends serialize, tamper detected', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  await Promise.all(Array.from({ length: 10 }, (_, i) => repo.appendEvidence(db, a.org.id, a.user.id, 'burst', { i })));
  const chain = await repo.verifyEvidenceChain(db, a.org.id);
  assert.equal(chain.ok, true); assert.equal(chain.count, 10);
  await db.prepare("UPDATE evidence_records SET payload_json='{\"i\":999}' WHERE org_id=? AND seq=3").bind(a.org.id).run();
  assert.equal((await repo.verifyEvidenceChain(db, a.org.id)).ok, false);
});

test('security scan dedupes open events on rerun', async () => {
  const db = await freshDb(); const { a } = await twoOrgs(db);
  await repo.createAgent(db, a.org.id, a.user.id, { name: 'Unverified' });
  assert.equal((await repo.securityScan(db, a.org.id)).length, 1);
  assert.equal((await repo.securityScan(db, a.org.id)).length, 0);
  assert.equal((await repo.listSecurity(db, a.org.id)).length, 1);
});

test('core defect regressions: cross-org agent, duplicate settlement, swarm idempotency', async () => {
  const s = core.emptyStore();
  const a = await core.register(s, { name: 'A', email: 'ca@p12.local', password: 'password-123' });
  const b = await core.register(s, { name: 'B', email: 'cb@p12.local', password: 'password-123' });
  const agentB = core.createAgent(s, b.org.id, b.user.id, { name: 'B agent' });
  assert.throws(() => core.createMission(s, a.org.id, a.user.id, { title: 'X', assignedAgentId: agentB.id }), /assigned agent not found in org/);
  const m = core.createMission(s, a.org.id, a.user.id, { title: 'M' });
  core.ledgerEntry(s, a.org.id, a.user.id, { missionId: m.id, amount: 10, kind: 'settlement' });
  assert.throws(() => core.ledgerEntry(s, a.org.id, a.user.id, { missionId: m.id, amount: 10, kind: 'settlement' }), /duplicate settlement/);
  assert.throws(() => core.ledgerEntry(s, b.org.id, b.user.id, { missionId: m.id, amount: 1 }), /mission not found in org/);
  const w1 = await core.runSwarm(s, a.org.id, a.user.id, m.id, 'dup-key');
  const w2 = await core.runSwarm(s, a.org.id, a.user.id, m.id, 'dup-key');
  assert.equal(w1.id, w2.id);
});

test('schema-sql module in sync with migration file', async () => {
  const { SCHEMA_0001 } = await import('../worker/src/schema-sql.mjs');
  assert.equal(SCHEMA_0001, schema);
});

test('worker handler normalized mode: full flow + cross-tenant 403', async () => {
  const worker = (await import('../worker/src/index.mjs')).default;
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized',
    ASSETS: { fetch: async () => new Response('asset') } };
  const call = async (path, opts = {}) => {
    const r = await worker.fetch(new Request('http://local' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}),
                 ...(opts.idem ? { 'Idempotency-Key': opts.idem } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined }), env);
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const health = await call('/api/health');
  assert.equal(health.body.dataMode, 'normalized'); assert.equal(health.body.realFunds, false);
  const demo = await call('/api/login', { method: 'POST', body: { email: 'demo@aethermind.local', password: 'demo-password-123' } });
  assert.ok(demo.body.token);
  const me = await call('/api/me', { token: demo.body.token });
  const orgId = me.body.orgs[0].id;
  assert.equal(me.body.orgs[0].demo, true);
  const agents = await call('/api/agents?orgId=' + orgId, { token: demo.body.token });
  assert.equal(agents.body.agents.length, 6);
  const stats = await call('/api/stats?orgId=' + orgId, { token: demo.body.token });
  assert.equal(stats.body.stats.agents, 6); assert.equal(stats.body.evidenceChain.ok, true);
  // second tenant cannot read demo org
  await call('/api/register', { method: 'POST', body: { name: 'Eve', email: 'eve@p12.local', password: 'password-123' } });
  const eve = await call('/api/login', { method: 'POST', body: { email: 'eve@p12.local', password: 'password-123' } });
  const denied = await call('/api/agents?orgId=' + orgId, { token: eve.body.token });
  assert.equal(denied.status, 403);
  // public demo is read-only
  const demoWrite = await call('/api/agents', { method: 'POST', token: demo.body.token, body: { orgId, name: 'Nope' } });
  assert.equal(demoWrite.status, 403);
  // idempotent agent create through handler (own org)
  const eveOrg = (await call('/api/me', { token: eve.body.token })).body.orgs[0].id;
  const c1 = await call('/api/agents', { method: 'POST', token: eve.body.token, idem: 'handler-k1', body: { orgId: eveOrg, name: 'Handler Agent' } });
  const c2 = await call('/api/agents', { method: 'POST', token: eve.body.token, idem: 'handler-k1', body: { orgId: eveOrg, name: 'Handler Agent' } });
  assert.equal(c1.body.agent.id, c2.body.agent.id);
});
