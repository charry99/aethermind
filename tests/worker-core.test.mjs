import test from 'node:test';
import assert from 'node:assert';
import * as core from '../worker/src/core.mjs';

test('worker core: register/login/tenant isolation', async () => {
  const s = core.emptyStore();
  const a = await core.register(s, { name: 'A', email: 'a@test.local', password: 'password-123', orgName: 'A Org' });
  const b = await core.register(s, { name: 'B', email: 'b@test.local', password: 'password-123', orgName: 'B Org' });
  const login = await core.login(s, 'a@test.local', 'password-123');
  assert.ok(login.token);
  assert.equal((await core.userForToken(s, login.token)).email, 'a@test.local');
  assert.equal(core.canAccess(s, a.user.id, b.org.id), false);
  await assert.rejects(() => core.login(s, 'a@test.local', 'wrong-password'), /invalid credentials/);
});
test('worker core: agent, mission lifecycle, swarm label, ledger, evidence, emergency stop', async () => {
  const s = core.emptyStore();
  const { user, org } = await core.register(s, { name: 'A', email: 'a2@test.local', password: 'password-123' });
  const agent = core.createAgent(s, org.id, user.id, { name: 'Verifier', capabilities: 'verification' });
  const m = core.createMission(s, org.id, user.id, { title: 'Check', assignedAgentId: agent.id, budget: 10 });
  await assert.rejects(() => core.transitionMission(s, org.id, user.id, m.id, 'approved'), /invalid transition/);
  for (const to of ['published', 'matched', 'accepted', 'running', 'submitted', 'verification', 'approved']) await core.transitionMission(s, org.id, user.id, m.id, to);
  assert.equal(agent.reputation, 5);
  const wf = await core.runSwarm(s, org.id, user.id, m.id);
  assert.match(wf.label, /SIMULATION/);
  const led = core.ledgerEntry(s, org.id, user.id, { missionId: m.id, amount: 10 });
  assert.equal(led.simulation, true);
  assert.equal(core.ledgerBalance(s, org.id).balanced, true);
  assert.equal(core.verifyEvidenceChain(s, org.id).ok, true);
  org.emergencyStop = true;
  assert.throws(() => core.createMission(s, org.id, user.id, { title: 'Blocked' }), /emergency stop/);
  assert.throws(() => core.ledgerEntry(s, org.id, user.id, { amount: 1 }), /emergency stop/);
});
test('worker core: demo seed labelled', async () => {
  const s = core.emptyStore();
  await core.seedDemo(s);
  assert.ok(s.orgs[0].demo);
  assert.ok(s.agents.every(a => a.demo));
  assert.equal(core.stats(s, s.orgs[0].id).agents, 6);
});
