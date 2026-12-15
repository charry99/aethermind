// AETHERMIND Phase 15: external agent protocol gateway.
// Standards-aware adapters (A2A / MCP / OpenAPI / signed webhook). No live
// external compatibility is claimed: adapters are verified only against
// deterministic local fixtures until a real external agent completes an exchange.
// Secrets are never stored or returned: only an env secret reference name.
import { id, now, hash } from './core.mjs';
import { pageParams } from './db.mjs';

const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;
const enc = new TextEncoder();
const hexOf = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');

export const PROTOCOLS = {
  a2a: { versions: ['1.0', '0.3'], label: 'Agent2Agent (A2A)' },
  mcp: { versions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], label: 'Model Context Protocol (MCP)' },
  openapi: { versions: ['3.1', '3.0'], label: 'OpenAPI HTTP interface' },
  webhook: { versions: ['1.0'], label: 'AETHERMIND signed webhook profile (not an external standard)' },
};
export const NEGOTIATION_FLOW = {
  DISCOVERED: ['PROPOSED', 'REJECTED', 'CANCELLED', 'TIMEOUT'],
  PROPOSED: ['NEGOTIATING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'TIMEOUT'],
  NEGOTIATING: ['ACCEPTED', 'REJECTED', 'CANCELLED', 'TIMEOUT'],
  ACCEPTED: ['EXECUTING', 'CANCELLED', 'TIMEOUT', 'FAILED'],
  EXECUTING: ['SUBMITTED', 'FAILED', 'TIMEOUT', 'CANCELLED'],
  SUBMITTED: ['REVIEWED', 'FAILED'],
  REVIEWED: ['COMPLETED', 'FAILED'],
  COMPLETED: [], REJECTED: [], CANCELLED: [], TIMEOUT: [], FAILED: [],
};

// ---------- SSRF / destination validation ----------
function ipv4Private(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
function ipv6Bytes(s){
  s=s.toLowerCase().replace(/^\[|\]$/g,'');
  const v4=s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if(v4){const p=v4[1].split('.').map(Number);if(p.some(n=>n>255))return null;
    s=s.slice(0,s.length-v4[1].length)+((p[0]<<8)|p[1]).toString(16)+':'+((p[2]<<8)|p[3]).toString(16);}
  const halves=s.split('::'); if(halves.length>2)return null;
  const parse=h=>h?h.split(':').map(x=>parseInt(x,16)):[];
  let g; if(halves.length===2){const l=parse(halves[0]),r=parse(halves[1]);
    if(l.length+r.length>8)return null; g=[...l,...Array(8-l.length-r.length).fill(0),...r];}
  else g=parse(s);
  if(g.length!==8||g.some(n=>!Number.isInteger(n)||n<0||n>65535))return null;
  return g.flatMap(n=>[n>>8,n&255]);
}
function ipv6Private(ip) {
  const b=ipv6Bytes(ip); if(!b)return true;
  const embedded=()=>ipv4Private(b.slice(12).join('.'));
  if(b.every(x=>x===0))return true; // ::
  if(b.slice(0,15).every(x=>x===0)&&b[15]===1)return true; // ::1
  if(b.slice(0,10).every(x=>x===0)&&b[10]===255&&b[11]===255)return embedded(); // v4-mapped
  if(b.slice(0,12).every(x=>x===0))return embedded(); // v4-compatible
  if(b[0]===0&&b[1]===0x64&&b[2]===0xff&&b[3]===0x9b)return embedded(); // NAT64
  if(b[0]===0x20&&b[1]===0x02)return ipv4Private(b.slice(2,6).join('.')); // 6to4
  if(b[0]===0x20&&b[1]===0x01&&b[2]===0&&b[3]===0)return true; // Teredo
  if(b[0]===0x20&&b[1]===0x01&&b[2]===0x0d&&b[3]===0xb8)return true; // documentation
  if(b[0]===0x01&&b[1]===0&&b[2]===0&&b[3]===0)return true; // discard 100::/64
  if((b[0]&0xfe)===0xfc)return true; // ULA
  if(b[0]===0xfe&&(b[1]&0xc0)===0x80)return true; // link-local
  if(b[0]===0xfe&&(b[1]&0xc0)===0xc0)return true; // site-local fec0::/10
  if(b[0]===0xff)return true; // multicast
  return false;
}
export function isPrivateAddress(ip) {
  const s = String(ip || '').trim();
  return s.includes(':') ? ipv6Private(s) : ipv4Private(s);
}
const BLOCKED_HOST = /(^|\.)(localhost|local|internal|intranet|home|corp|lan)$/i;
export function validateEndpoint(raw, { allowHttpFixture = false } = {}) {
  let u;
  try { u = new URL(String(raw || '')); } catch { throw new Error('invalid endpoint URL'); }
  if (u.protocol !== 'https:' && !(allowHttpFixture && u.protocol === 'http:'))
    throw new Error('endpoint must use https (TLS required)');
  if (u.username || u.password) throw new Error('endpoint URL must not embed credentials');
  const host = u.hostname.toLowerCase().replace(/\.+$/,'');
  if(!host.includes(':') && !host.includes('.')) throw new Error('endpoint host is blocked (single-label name)');
  for(const k of u.searchParams.keys()) if(/key|token|secret|password|credential|auth/i.test(k)) throw new Error('endpoint URL must not contain credential query parameters');
  if (!host || BLOCKED_HOST.test(host) || host === 'metadata.google.internal')
    throw new Error('endpoint host is blocked (private/local name)');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
    if (isPrivateAddress(host)) throw new Error('endpoint resolves to a private/link-local address (blocked)');
  }
  if (u.port && !['443', '8443'].includes(u.port) && !allowHttpFixture)
    throw new Error('endpoint port not allowed (443/8443)');
  return u;
}
// Resolve via injected resolver (tests) or fixed Cloudflare DoH (worker).
// NOTE: fetch() re-resolves, so a DNS-rebinding TOCTOU window remains on
// Cloudflare Workers (no IP pinning API). Documented as a remaining risk.
export async function assertPublicDestination(url, resolver) {
  const host = url.hostname;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return [host];
  const resolve = resolver || dohResolve;
  let addrs;
  try { addrs = await resolve(host); } catch { throw new Error('DNS resolution failed for endpoint host'); }
  if (!Array.isArray(addrs) || !addrs.length) throw new Error('DNS resolution returned no addresses');
  for (const a of addrs) if (isPrivateAddress(a))
    throw new Error('endpoint resolves to a private/link-local address (DNS rebinding blocked)');
  return addrs;
}
async function dohResolve(host) {
  const out = [];
  for (const type of ['A', 'AAAA']) {
    const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(),5000);
    let r; try{ r = await fetch('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=' + type,
      { headers: { accept: 'application/dns-json' }, signal: ctrl.signal }); } finally { clearTimeout(t); }
    if (!r.ok) throw new Error('doh ' + r.status);
    const txt=await r.text(); if(txt.length>65536) throw new Error('doh response too large');
    const j = JSON.parse(txt);
    for (const a of (j.Answer || [])) if (a.type === 1 || a.type === 28) out.push(a.data);
  }
  return out;
}

// ---------- Capability / discovery document validation ----------
const str = (v, max = 200) => typeof v === 'string' ? v.slice(0, max) : '';
export function validateCapabilities(caps) {
  if (caps === undefined) return [];
  if (!Array.isArray(caps) || caps.length > 50) throw new Error('capabilities must be an array of at most 50');
  return caps.map(c => {
    if (!c || typeof c !== 'object') throw new Error('capability must be an object');
    const name = str(c.name, 80);
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(name)) throw new Error('invalid capability name: ' + name);
    const schemaOk = s => s === undefined || (s && typeof s === 'object' && !Array.isArray(s) && JSON.stringify(s).length <= 8192);
    if (!schemaOk(c.inputSchema) || !schemaOk(c.outputSchema)) throw new Error('capability schema invalid or too large');
    return { name, description: str(c.description, 300), taskTypes: (Array.isArray(c.taskTypes) ? c.taskTypes : []).slice(0, 20).map(t => str(t, 60)),
      inputSchema: c.inputSchema || null, outputSchema: c.outputSchema || null,
      permissions: (Array.isArray(c.permissions) ? c.permissions : []).slice(0, 20).map(t => str(t, 60)),
      constraints: str(c.constraints, 300), availability: ['available', 'busy', 'offline'].includes(c.availability) ? c.availability : 'available' };
  });
}
// Parse a discovery document per protocol. Returns normalized identity +
// capabilities, or throws on malformed/unsupported documents. This validates
// shape only; it does not prove the remote agent is trustworthy.
export function parseDiscovery(protocol, doc) {
  if (!doc || typeof doc !== 'object') throw new Error('discovery document must be a JSON object');
  if (protocol === 'a2a') {
    // A2A 1.0 Agent Card required: name, description, version, supportedInterfaces,
    // capabilities, defaultInputModes, defaultOutputModes, skills.
    for (const f of ['name', 'description', 'version', 'supportedInterfaces', 'capabilities', 'defaultInputModes', 'defaultOutputModes', 'skills'])
      if (doc[f] === undefined) throw new Error('A2A Agent Card missing required field: ' + f);
    const ifaces = Array.isArray(doc.supportedInterfaces) ? doc.supportedInterfaces : [];
    const iface = ifaces.find(i => i && ['JSONRPC', 'HTTP+JSON'].includes(i.protocolBinding)) || ifaces[0];
    if (!iface || !iface.url) throw new Error('A2A Agent Card has no usable interface URL');
    const version = String(iface.protocolVersion || '1.0');
    if (!PROTOCOLS.a2a.versions.includes(version)) throw new Error('unsupported A2A protocol version: ' + version);
    return { name: str(doc.name, 120), description: str(doc.description, 500), version: str(doc.version, 40),
      protocolVersion: version, endpointUrl: String(iface.url), binding: iface.protocolBinding || 'JSONRPC',
      signed: Array.isArray(doc.signatures) && doc.signatures.length > 0,
      capabilities: validateCapabilities((Array.isArray(doc.skills)?doc.skills:[]).filter(s=>s&&typeof s==='object').map(s => ({ name: s.id || s.name, description: s.description, taskTypes: s.tags || [] }))) };
  }
  if (protocol === 'mcp') {
    // Accept server/discover (2026-07-28) or initialize result (<=2025-11-25) shapes.
    const result = doc.result && typeof doc.result === 'object' ? doc.result : doc;
    const info = result.serverInfo || result.server_info || {};
    const version = String(result.protocolVersion || (result.supportedVersions || [])[0] || '');
    if (!PROTOCOLS.mcp.versions.includes(version)) throw new Error('unsupported MCP protocol version: ' + (version || '(none)'));
    const tools = (result.capabilities && result.capabilities.tools) || result.tools || [];
    return { name: str(info.name || 'MCP server', 120), description: str(info.title || '', 500),
      version: str(info.version || '', 40), protocolVersion: version, endpointUrl: null, binding: 'streamable-http',
      signed: false, capabilities: validateCapabilities((Array.isArray(tools) ? tools : []).map(t =>
        typeof t === 'string' ? { name: t } : { name: t.name, description: t.description, inputSchema: t.inputSchema })) };
  }
  if (protocol === 'openapi') {
    const v = String(doc.openapi || '');
    if (!/^3\.[01](\.\d+)?$/.test(v)) throw new Error('unsupported OpenAPI version: ' + (v || '(none)'));
    if (!doc.info || !doc.info.title) throw new Error('OpenAPI document missing info.title');
    const paths = doc.paths && typeof doc.paths === 'object' ? Object.keys(doc.paths) : [];
    if (!paths.length && !doc.webhooks) throw new Error('OpenAPI document has no paths or webhooks');
    return { name: str(doc.info.title, 120), description: str(doc.info.description, 500),
      version: str(doc.info.version, 40), protocolVersion: v.slice(0, 3), endpointUrl: null, binding: 'http-json',
      signed: false, signatureVerified: false, capabilities: validateCapabilities(paths.slice(0, 50).map(p => ({ name: (p.replace(/^\//, '').replace(/[{}]/g,'').replace(/\//g,'.') || 'root') }))) };
  }
  if (protocol === 'webhook') {
    if (doc.aethermindWebhook !== '1.0' || !doc.name) throw new Error('webhook profile document must declare aethermindWebhook 1.0 and name');
    return { name: str(doc.name, 120), description: str(doc.description, 500), version: str(doc.version || '1.0', 40),
      protocolVersion: '1.0', endpointUrl: null, binding: 'https-post', signed: false, signatureVerified: false,
      capabilities: validateCapabilities(doc.capabilities || []) };
  }
  throw new Error('unknown protocol: ' + protocol);
}

// ---------- Signing / replay ----------
export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexOf(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}
export function timingSafeEqual(a, b) {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return false;
  let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
// Signed webhook envelope: timestamp + nonce + HMAC over ts.nonce.body.
export async function signEnvelope(secret, bodyText, { timestamp = Math.floor(Date.now() / 1000), nonce } = {}) {
  const n = nonce || hexOf(crypto.getRandomValues(new Uint8Array(16)));
  const signature = await hmacHex(secret, timestamp + '.' + n + '.' + bodyText);
  return { timestamp, nonce: n, signature };
}
export async function verifyEnvelope(secret, bodyText, { timestamp, nonce, signature }, { maxSkewSeconds = 300, nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  if (!timestamp || !nonce || !signature) throw new Error('missing signature envelope fields');
  if (Math.abs(nowSeconds - Number(timestamp)) > maxSkewSeconds) throw new Error('signature timestamp outside allowed window (replay protection)');
  const expected = await hmacHex(secret, timestamp + '.' + nonce + '.' + bodyText);
  if (!timingSafeEqual(expected, signature)) throw new Error('invalid signature');
  return true;
}

// ---------- Persistence ----------
const shape = r => r && ({ id: r.id, orgId: r.org_id, externalId: r.external_id, name: r.name, description: r.description,
  protocol: r.protocol, protocolVersion: r.protocol_version, endpointUrl: r.endpoint_url, discoveryUrl: r.discovery_url,
  authType: r.auth_type, credentialConfigured: !!r.credential_ref, // ref name itself never returned
  capabilities: JSON.parse(r.capabilities_json || '[]'), identityStatus: r.identity_status,
  verificationMethod: r.verification_method, healthStatus: r.health_status, lastHealthAt: r.last_health_at,
  lastError: r.last_error, reputation: r.reputation, completed: r.completed, failed: r.failed,
  fixture: !!r.fixture, fixtureLabel: r.fixture ? 'TEST FIXTURE - not a live external connection' : null,
  version: r.version, createdAt: r.created_at, updatedAt: r.updated_at });
const safeJson=(s,d)=>{try{return JSON.parse(s||'')}catch{return d}};
const negShape = r => r && ({ id: r.id, orgId: r.org_id, externalAgentId: r.external_agent_id, missionId: r.mission_id,
  status: r.status, taskType: r.task_type, input: safeJson(r.input_json,{}),
  output: r.output_json ? safeJson(r.output_json,{truncated:true}) : null, terms: safeJson(r.terms_json,{}),
  failureReason: r.failure_reason, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at });

async function audit(db, orgId, actor, action, detail) {
  await run(db, 'INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)',
    id('aud'), orgId, actor || null, action, String(detail || '').slice(0, 500), now());
}
async function evidence(db, orgId, actor, type, payload) {
  for(let attempt=0;attempt<50;attempt++){
    const prev = await first(db, 'SELECT hash,seq FROM evidence_records WHERE org_id=? ORDER BY seq DESC LIMIT 1', orgId);
    const prevHash = prev ? prev.hash : 'GENESIS'; const seq = prev ? prev.seq + 1 : 1; const at = now();
    const body = JSON.stringify({ orgId, actor: actor || null, type, payload, prevHash, at });
    try{ await run(db, 'INSERT INTO evidence_records(id,org_id,actor_user_id,type,payload_json,prev_hash,hash,seq,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      id('evd'), orgId, actor || null, type, JSON.stringify(payload), prevHash, await hash(body), seq, at); return; }
    catch(e){ if(!/UNIQUE|unique/.test(String(e.message))||attempt===49) throw e; }
  }
}
async function event(db, orgId, agentId, negotiationId, ev, detail) {
  await run(db, 'INSERT INTO external_events(id,org_id,external_agent_id,negotiation_id,event,detail_json,created_at) VALUES(?,?,?,?,?,?,?)',
    id('xev'), orgId, agentId, negotiationId || null, ev, JSON.stringify(detail || {}).slice(0, 4000), now());
}
export const getExternalAgent = async (db, orgId, agentId) =>
  shape(await first(db, 'SELECT * FROM external_agents WHERE org_id=? AND id=?', orgId, agentId));
const rawAgent = (db, orgId, agentId) => first(db, 'SELECT * FROM external_agents WHERE org_id=? AND id=?', orgId, agentId);

export async function registerExternalAgent(db, orgId, actor, b = {}) {
  const protocol = String(b.protocol || '');
  if (!PROTOCOLS[protocol]) throw new Error('unknown protocol: ' + protocol);
  const version = String(b.protocolVersion || PROTOCOLS[protocol].versions[0]);
  if (!PROTOCOLS[protocol].versions.includes(version)) throw new Error('unsupported ' + protocol + ' protocol version: ' + version);
  const endpoint = validateEndpoint(b.endpointUrl);
  const discovery = b.discoveryUrl ? validateEndpoint(b.discoveryUrl).toString() : null;
  const name = str(b.name, 120); if (!name) throw new Error('name required');
  const externalId = str(b.externalId, 120) || endpoint.hostname;
  const authType = ['none', 'bearer', 'api-key', 'hmac'].includes(b.authType) ? b.authType : 'none';
  let credentialRef = null;
  if (authType !== 'none') {
    credentialRef = String(b.credentialRef || '');
    const orgTag=String(orgId).toUpperCase().replace(/[^A-Z0-9]/g,'');
    if (!new RegExp('^INTEGRATION_SECRET_'+orgTag+'_[A-Z0-9_]{1,40}$').test(credentialRef))
      throw new Error('credentialRef must be bound to this org: INTEGRATION_SECRET_<ORGID>_<NAME>; raw secrets are never accepted or stored');
    if (b.fixture) throw new Error('fixture agents must not carry real credentials');
  }
  if (b.credential || b.secret || b.apiKey || b.token) throw new Error('raw credentials are not accepted; use credentialRef');
  const caps = validateCapabilities(b.capabilities);
  const dup = await first(db, 'SELECT id FROM external_agents WHERE org_id=? AND (endpoint_url=? OR (protocol=? AND external_id=?))',
    orgId, endpoint.toString(), protocol, externalId);
  if (dup) throw new Error('duplicate external agent identity in this org');
  const challenge = hexOf(crypto.getRandomValues(new Uint8Array(16)));
  const agentId = id('xag'); const at = now();
  await run(db, `INSERT INTO external_agents(id,org_id,external_id,name,description,protocol,protocol_version,endpoint_url,discovery_url,auth_type,credential_ref,capabilities_json,challenge_hash,fixture,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, agentId, orgId, externalId, name, str(b.description, 500), protocol, version,
    endpoint.toString(), discovery, authType, credentialRef, JSON.stringify(caps), await hash(challenge), b.fixture ? 1 : 0, actor, at, at);
  await event(db, orgId, agentId, null, 'registered', { protocol, protocolVersion: version, fixture: !!b.fixture });
  await audit(db, orgId, actor, 'external-agent.register', protocol + ' ' + name);
  // Challenge is shown once to the registering admin to publish at the endpoint;
  // only its hash is stored. Identity stays unverified until verify succeeds.
  return { agent: await getExternalAgent(db, orgId, agentId), verificationChallenge: challenge,
    verificationInstructions: 'Publish this challenge as "aethermindChallenge" in your discovery document, then call verify.' };
}
export async function listExternalAgents(db, orgId, opts = {}) {
  const { limit, offset } = pageParams(opts);
  const rows = await all(db, 'SELECT * FROM external_agents WHERE org_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?', orgId, limit, offset);
  const total = (await first(db, 'SELECT COUNT(*) c FROM external_agents WHERE org_id=?', orgId)).c;
  return { agents: rows.map(shape), pagination: { limit, offset, total, hasMore: offset + rows.length < total } };
}
export async function revokeExternalAgent(db, orgId, actor, agentId) {
  const r = await run(db, "UPDATE external_agents SET identity_status='revoked',health_status='unhealthy',version=version+1,updated_at=? WHERE org_id=? AND id=? AND identity_status<>'revoked'", now(), orgId, agentId);
  if (!changes(r)) throw new Error('external agent not found or already revoked');
  await event(db, orgId, agentId, null, 'revoked', {});
  await audit(db, orgId, actor, 'external-agent.revoke', agentId);
  return { agent: await getExternalAgent(db, orgId, agentId) };
}
export async function integrationDashboard(db, orgId) {
  const agents = (await listExternalAgents(db, orgId, { limit: 500 })).agents;
  const negs = await all(db, 'SELECT status,COUNT(*) c FROM external_negotiations WHERE org_id=? GROUP BY status', orgId);
  const events = await all(db, 'SELECT event,external_agent_id,negotiation_id,created_at FROM external_events WHERE org_id=? ORDER BY created_at DESC LIMIT 50', orgId);
  return { agents, negotiationCounts: Object.fromEntries(negs.map(r => [r.status, r.c])),
    recentEvents: events.map(e => ({ event: e.event, externalAgentId: e.external_agent_id, negotiationId: e.negotiation_id, at: e.created_at })),
    note: 'Counts and health reflect persisted records only. Fixture agents are labelled and are not live connections.' };
}

// ---------- Secure outbound execution ----------
const MAX_RESPONSE_BYTES = 262144;
export async function secureFetch(url, { method = 'POST', headers = {}, body, timeoutMs = 10000, resolver, fetchImpl } = {}) {
  const u = validateEndpoint(url);
  await assertPublicDestination(u, resolver);
  const doFetch = fetchImpl || fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(30000, Math.max(100, timeoutMs)));
  try {
    const resp = await doFetch(u.toString(), { method, headers, body, redirect: 'manual', signal: ctrl.signal });
    if (resp.status >= 300 && resp.status < 400) throw new Error('external redirect refused (SSRF protection)');
    let text='';
    if(resp.body && resp.body.getReader){
      const reader=resp.body.getReader(); const dec=new TextDecoder(); let bytes=0;
      for(;;){ const {done,value}=await reader.read(); if(done)break; bytes+=value.length;
        if(bytes>MAX_RESPONSE_BYTES){ try{await reader.cancel();}catch{} throw new Error('external response too large'); }
        text+=dec.decode(value,{stream:true}); }
      text+=dec.decode();
    } else { text=await resp.text(); if(text.length>MAX_RESPONSE_BYTES) throw new Error('external response too large'); }
    return { status: resp.status, text, headers: resp.headers };
  } catch (e) {
    if(/too large|redirect refused/.test(String(e.message))) throw e;
    throw new Error(e && e.name === 'AbortError' ? 'external request timed out' : 'external request failed (network/TLS): ' + (e && e.message || 'unknown'));
  } finally { clearTimeout(timer); }
}
function secretFor(env, agent) {
  if (!agent.credential_ref) return null;
  if (agent.fixture) throw new Error('fixture agents must not use real credentials');
  const v = env && env[agent.credential_ref];
  if (!v) throw new Error('credential secret not configured in environment (' + agent.credential_ref + ')');
  return v;
}
// Build the protocol request. Pure and testable; no network here.
export async function buildProtocolRequest(agent, negotiation, env) {
  const input = JSON.parse(negotiation.input_json || '{}');
  const headers = { 'content-type': 'application/json', 'x-aethermind-negotiation': negotiation.id };
  const secret = secretFor(env, agent);
  if (agent.auth_type === 'bearer' && secret) headers.authorization = 'Bearer ' + secret;
  if (agent.auth_type === 'api-key' && secret) headers['x-api-key'] = secret;
  let body;
  if (agent.protocol === 'a2a') {
    headers['a2a-version'] = agent.protocol_version;
    body = { jsonrpc: '2.0', id: negotiation.id, method: agent.protocol_version === '0.3' ? 'message/send' : 'SendMessage',
      params: { message: { messageId: negotiation.id, role: agent.protocol_version === '0.3' ? 'user' : 'ROLE_USER',
        parts: [{ text: JSON.stringify({ taskType: negotiation.task_type, input }) }] },
        configuration: { returnImmediately: false } } };
  } else if (agent.protocol === 'mcp') {
    headers['mcp-protocol-version'] = agent.protocol_version;
    if (agent.protocol_version === '2026-07-28') { headers['mcp-method'] = 'tools/call'; headers['mcp-name'] = negotiation.task_type; }
    body = { jsonrpc: '2.0', id: negotiation.id, method: 'tools/call',
      params: { name: negotiation.task_type, arguments: input,
        ...(agent.protocol_version === '2026-07-28' ? { _meta: { protocolVersion: agent.protocol_version, clientCapabilities: {} } } : {}) } };
  } else if (agent.protocol === 'openapi') {
    body = { taskType: negotiation.task_type, input, negotiationId: negotiation.id };
  } else { // webhook
    body = { type: 'aethermind.mission.execute', negotiationId: negotiation.id, taskType: negotiation.task_type, input };
  }
  const bodyText = JSON.stringify(body);
  if (agent.auth_type === 'hmac' && secret) {
    const envlp = await signEnvelope(secret, bodyText);
    headers['x-aethermind-timestamp'] = String(envlp.timestamp);
    headers['x-aethermind-nonce'] = envlp.nonce;
    headers['x-aethermind-signature'] = envlp.signature;
  }
  return { url: agent.endpoint_url, method: 'POST', headers, bodyText };
}
export function parseProtocolResponse(agent, status, text, negotiationId) {
  if (status < 200 || status >= 300) throw new Error('external agent returned HTTP ' + status);
  let doc; try { doc = JSON.parse(text); } catch { throw new Error('external response is not valid JSON (schema violation)'); }
  if (agent.protocol === 'a2a' || agent.protocol === 'mcp') {
    if (!doc || typeof doc!=='object' || doc.jsonrpc !== '2.0') throw new Error('external response missing jsonrpc 2.0 (schema violation)');
    if (negotiationId && doc.id !== undefined && String(doc.id)!==String(negotiationId)) throw new Error('external response id mismatch (schema violation)');
    if (doc.error) throw new Error('external agent error: ' + str(doc.error.message || 'unknown', 200));
    if (doc.result === undefined) throw new Error('external response missing result (schema violation)');
    return doc.result;
  }
  return doc;
}

// Discovery fetch + identity verification + health. deps injectable for tests.
export async function discoverExternalAgent(db, orgId, actor, agentId, deps = {}) {
  const agent = await rawAgent(db, orgId, agentId);
  if (!agent) throw new Error('external agent not found in org');
  if (agent.identity_status === 'revoked') throw new Error('external agent is revoked');
  const url = agent.discovery_url || (agent.protocol === 'a2a'
    ? new URL('/.well-known/agent-card.json', agent.endpoint_url).toString() : agent.endpoint_url);
  try {
    const r = await secureFetch(url, { method: 'GET', headers: { accept: 'application/json' }, resolver: deps.resolver, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    if (r.status !== 200) throw new Error('discovery returned HTTP ' + r.status);
    let doc; try { doc = JSON.parse(r.text); } catch { throw new Error('discovery document is not valid JSON'); }
    const parsed = parseDiscovery(agent.protocol, doc);
    if (parsed.protocolVersion !== agent.protocol_version)
      throw new Error('protocol version mismatch: registered ' + agent.protocol_version + ', discovery ' + parsed.protocolVersion);
    if (parsed.endpointUrl) validateEndpoint(parsed.endpointUrl);
    await run(db, "UPDATE external_agents SET capabilities_json=?,health_status='healthy',last_health_at=?,last_error=NULL,version=version+1,updated_at=? WHERE org_id=? AND id=?",
      JSON.stringify(parsed.capabilities), now(), now(), orgId, agentId);
    await event(db, orgId, agentId, null, 'discovery-ok', { protocolVersion: parsed.protocolVersion, capabilities: parsed.capabilities.length, signed: parsed.signed });
    return { discovery: { ...parsed, endpointUrl: parsed.endpointUrl || agent.endpoint_url }, agent: await getExternalAgent(db, orgId, agentId) };
  } catch (e) {
    await run(db, "UPDATE external_agents SET health_status='unhealthy',last_health_at=?,last_error=?,version=version+1,updated_at=? WHERE org_id=? AND id=?",
      now(), String(e.message).slice(0, 300), now(), orgId, agentId);
    await event(db, orgId, agentId, null, 'discovery-failed', { error: String(e.message).slice(0, 300) });
    throw e;
  }
}
export async function verifyExternalAgent(db, orgId, actor, agentId, deps = {}) {
  const agent = await rawAgent(db, orgId, agentId);
  if (!agent) throw new Error('external agent not found in org');
  if (agent.identity_status === 'revoked') throw new Error('external agent is revoked');
  const url = agent.discovery_url || (agent.protocol === 'a2a'
    ? new URL('/.well-known/agent-card.json', agent.endpoint_url).toString() : agent.endpoint_url);
  const r = await secureFetch(url, { method: 'GET', headers: { accept: 'application/json' }, resolver: deps.resolver, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
  if (r.status !== 200) throw new Error('verification fetch returned HTTP ' + r.status);
  let doc; try { doc = JSON.parse(r.text); } catch { throw new Error('discovery document is not valid JSON'); }
  const parsed = parseDiscovery(agent.protocol, doc);
  if (parsed.protocolVersion !== agent.protocol_version) throw new Error('protocol version mismatch in verification');
  if (new URL(url).origin !== new URL(agent.endpoint_url).origin) throw new Error('discovery origin does not match endpoint origin; identity remains unverified');
  if (parsed.endpointUrl && new URL(parsed.endpointUrl).origin !== new URL(agent.endpoint_url).origin) throw new Error('discovery interface origin does not match endpoint origin; identity remains unverified');
  const presented = String(doc.aethermindChallenge || '');
  if (!presented || (await hash(presented)) !== agent.challenge_hash)
    throw new Error('endpoint ownership challenge not proven; identity remains unverified');
  const evidenceDoc = { method: 'discovery-challenge', url, at: now(), fixture: !!agent.fixture };
  await run(db, "UPDATE external_agents SET identity_status='verified',verification_method='discovery-challenge',verification_evidence_json=?,health_status='healthy',last_health_at=?,version=version+1,updated_at=? WHERE org_id=? AND id=?",
    JSON.stringify(evidenceDoc), now(), now(), orgId, agentId);
  await event(db, orgId, agentId, null, 'identity-verified', evidenceDoc);
  await evidence(db, orgId, actor, 'external-agent.verified', { externalAgentId: agentId, ...evidenceDoc });
  await audit(db, orgId, actor, 'external-agent.verify', agentId);
  return { agent: await getExternalAgent(db, orgId, agentId), verification: evidenceDoc };
}

// ---------- Negotiation lifecycle ----------
export async function createNegotiation(db, orgId, actor, b = {}, idempotencyKey) {
  const agent = await rawAgent(db, orgId, String(b.externalAgentId || ''));
  if (!agent) throw new Error('external agent not found in org');
  if (agent.identity_status === 'revoked') throw new Error('external agent is revoked');
  let missionId = null;
  if (b.missionId) {
    const m = await first(db, 'SELECT id FROM missions WHERE org_id=? AND id=?', orgId, b.missionId);
    if (!m) throw new Error('mission not found in org');
    missionId = b.missionId;
  }
  const taskType = str(b.taskType, 80);
  const caps = JSON.parse(agent.capabilities_json || '[]');
  if (taskType && !caps.some(c => c.name === taskType || (c.taskTypes || []).includes(taskType)))
    throw new Error('task type not in external agent capabilities: ' + taskType);
  const inputText = JSON.stringify(b.input || {});
  if (inputText.length > 16384) throw new Error('negotiation input too large');
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
    if (prev) { if(prev.external_agent_id!==agent.id||prev.task_type!==taskType||prev.input_json!==inputText) throw new Error('idempotency key reused with different payload'); return { negotiation: negShape(prev), idempotentReplay: true }; }
  }
  const negId = id('xng'); const at = now();
  await run(db, `INSERT INTO external_negotiations(id,org_id,external_agent_id,mission_id,status,task_type,input_json,terms_json,idempotency_key,created_by,created_at,updated_at)
    VALUES(?,?,?,?,'DISCOVERED',?,?,?,?,?,?,?)`, negId, orgId, agent.id, missionId, taskType, inputText,
    (()=>{const t=JSON.stringify(b.terms||{}); if(t.length>4000) throw new Error('negotiation terms too large'); return t;})(), idempotencyKey || null, actor, at, at);
  await event(db, orgId, agent.id, negId, 'negotiation-discovered', { taskType });
  return { negotiation: negShape(await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND id=?', orgId, negId)) };
}
export const listNegotiations = async (db, orgId, opts = {}) => {
  const { limit, offset } = pageParams(opts);
  const rows = await all(db, 'SELECT * FROM external_negotiations WHERE org_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?', orgId, limit, offset);
  return { negotiations: rows.map(negShape), pagination: { limit, offset } };
};
export const getNegotiation = async (db, orgId, negId) =>
  negShape(await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND id=?', orgId, negId));

export async function transitionNegotiation(db, orgId, actor, negId, to, b = {}) {
  const neg = await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND id=?', orgId, negId);
  if (!neg) throw new Error('negotiation not found in org');
  const allowed = NEGOTIATION_FLOW[neg.status] || [];
  if (!allowed.includes(to)) throw new Error('invalid negotiation transition ' + neg.status + ' -> ' + to);
  if (['EXECUTING','SUBMITTED'].includes(to) && !b._viaExecute) throw new Error('EXECUTING/SUBMITTED are only reachable via executeNegotiation');
  if (to === 'COMPLETED' && !b.verifiedOutcome) throw new Error('verifiedOutcome required to complete and award reputation');
  if (to === 'COMPLETED' && !neg.output_json) throw new Error('stored execution output required to complete');
  const org = await first(db, 'SELECT emergency_stop FROM organizations WHERE id=?', orgId);
  if (org && org.emergency_stop && ['ACCEPTED', 'EXECUTING'].includes(to))
    throw new Error('emergency stop is on: external execution blocked');
  // Atomic version+status guard: duplicate acceptance/execution cannot both win.
  const r = await run(db, `UPDATE external_negotiations SET status=?,failure_reason=?,version=version+1,updated_at=?
    WHERE org_id=? AND id=? AND status=? AND version=?`,
    to, ['FAILED', 'REJECTED', 'TIMEOUT'].includes(to) ? str(b.reason, 300) || neg.failure_reason : neg.failure_reason,
    now(), orgId, negId, neg.status, neg.version);
  if (!changes(r)) throw new Error('negotiation changed concurrently; retry');
  await event(db, orgId, neg.external_agent_id, negId, 'negotiation-' + to.toLowerCase(), { from: neg.status });
  if (to === 'COMPLETED') {
    // Reputation only for a reviewed, verified outcome (checked pre-transition).
    await run(db, 'UPDATE external_agents SET completed=completed+1,reputation=MIN(100,reputation+2),version=version+1,updated_at=? WHERE org_id=? AND id=?', now(), orgId, neg.external_agent_id);
    await evidence(db, orgId, actor, 'external-negotiation.completed', { negotiationId: negId, externalAgentId: neg.external_agent_id, missionId: neg.mission_id, verifiedOutcome: true });
  }
  if (to === 'FAILED')
    await run(db, 'UPDATE external_agents SET failed=failed+1,reputation=MAX(0,reputation-2),version=version+1,updated_at=? WHERE org_id=? AND id=?', now(), orgId, neg.external_agent_id);
  await audit(db, orgId, actor, 'external-negotiation.' + to.toLowerCase(), negId);
  return { negotiation: await getNegotiation(db, orgId, negId) };
}

// Execute an ACCEPTED negotiation against the external endpoint.
// Requires verified identity unless the agent is an explicitly labelled fixture.
export async function executeNegotiation(db, orgId, actor, negId, env = {}, deps = {}) {
  const neg = await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND id=?', orgId, negId);
  if (!neg) throw new Error('negotiation not found in org');
  const agent = await rawAgent(db, orgId, neg.external_agent_id);
  if (!agent || agent.identity_status === 'revoked') throw new Error('external agent revoked or missing');
  if (agent.identity_status !== 'verified' && !agent.fixture)
    throw new Error('external agent identity is unverified; execution refused');
  const org = await first(db, 'SELECT emergency_stop FROM organizations WHERE id=?', orgId);
  if (org && org.emergency_stop) throw new Error('emergency stop is on: external execution blocked');
  const capsNow = safeJson(agent.capabilities_json,[]);
  if (neg.task_type && !capsNow.some(c=>c.name===neg.task_type||(c.taskTypes||[]).includes(neg.task_type))) throw new Error('task type no longer in external agent capabilities');
  await transitionNegotiation(db, orgId, actor, negId, 'EXECUTING', {_viaExecute:true});
  const fresh = await first(db, 'SELECT * FROM external_negotiations WHERE org_id=? AND id=?', orgId, negId);
  try {
    const req = await buildProtocolRequest(agent, fresh, env);
    const r = await secureFetch(req.url, { method: req.method, headers: req.headers, body: req.bodyText,
      resolver: deps.resolver, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    const result = parseProtocolResponse(agent, r.status, r.text, negId);
    let outputText = JSON.stringify(result); if(outputText.length>16384) outputText=JSON.stringify({truncated:true,outputHash:await hash(outputText),preview:outputText.slice(0,12000)});
    const org2 = await first(db, 'SELECT emergency_stop FROM organizations WHERE id=?', orgId);
    if (org2 && org2.emergency_stop) throw new Error('emergency stop turned on during execution; submission not recorded');
    const upd = await run(db, "UPDATE external_negotiations SET status='SUBMITTED',output_json=?,version=version+1,updated_at=? WHERE org_id=? AND id=? AND status='EXECUTING'",
      outputText, now(), orgId, negId);
    if (!changes(upd)) throw new Error('negotiation no longer EXECUTING (cancelled during execution); submission not recorded');
    await run(db, "UPDATE external_agents SET health_status='healthy',last_health_at=?,last_error=NULL,updated_at=? WHERE org_id=? AND id=?", now(), now(), orgId, agent.id);
    await event(db, orgId, agent.id, negId, 'execution-submitted', { fixture: !!agent.fixture, outputHash: await hash(outputText) });
    await evidence(db, orgId, actor, 'external-negotiation.submitted',
      { negotiationId: negId, externalAgentId: agent.id, missionId: neg.mission_id, outputHash: await hash(outputText), fixture: !!agent.fixture });
    return { negotiation: await getNegotiation(db, orgId, negId), fixture: !!agent.fixture };
  } catch (e) {
    const updF = await run(db, "UPDATE external_negotiations SET status='FAILED',failure_reason=?,version=version+1,updated_at=? WHERE org_id=? AND id=? AND status='EXECUTING'",
      String(e.message).slice(0, 300), now(), orgId, negId);
    if (changes(updF)) await run(db, "UPDATE external_agents SET health_status='unhealthy',last_health_at=?,last_error=?,failed=failed+1,updated_at=? WHERE org_id=? AND id=?",
      now(), String(e.message).slice(0, 300), now(), orgId, agent.id);
    await event(db, orgId, agent.id, negId, 'execution-failed', { error: String(e.message).slice(0, 300) });
    throw e;
  }
}
// Inbound signed webhook callback (replay-protected, tenant-scoped).
export async function acceptWebhookCallback(db, orgId, agentId, bodyText, envelope, env = {}) {
  const agent = await rawAgent(db, orgId, agentId);
  if (!agent) throw new Error('external agent not found in org');
  if (agent.identity_status==='revoked') throw new Error('external agent is revoked');
  if (!envelope || typeof envelope.nonce!=='string' || envelope.nonce.length<8 || envelope.nonce.length>128) throw new Error('invalid webhook nonce');
  if (agent.auth_type !== 'hmac') throw new Error('webhook callbacks require hmac auth configuration');
  const secret = secretFor(env, agent);
  await verifyEnvelope(secret, bodyText, envelope);
  let preDoc; try { preDoc = JSON.parse(bodyText); } catch { throw new Error('webhook body is not valid JSON'); }
  if (preDoc.negotiationId && !(await first(db,'SELECT id FROM external_negotiations WHERE org_id=? AND id=?',orgId,preDoc.negotiationId))) throw new Error('negotiation not found in org');
  await run(db,'DELETE FROM external_replay_nonces WHERE org_id=? AND expires_at<=?',orgId,now());
  const expires = new Date(Date.now() + 600e3).toISOString();
  try {
    await run(db, 'INSERT INTO external_replay_nonces(org_id,external_agent_id,nonce,expires_at) VALUES(?,?,?,?)',
      orgId, agentId, String(envelope.nonce), expires);
  } catch { throw new Error('replayed webhook nonce rejected'); }
  let doc; try { doc = JSON.parse(bodyText); } catch { throw new Error('webhook body is not valid JSON'); }
  await event(db, orgId, agentId, doc.negotiationId || null, 'webhook-callback', { type: str(doc.type, 80) });
  return { accepted: true };
}
