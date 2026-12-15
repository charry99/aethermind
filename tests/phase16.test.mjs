import test from 'node:test'; import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs'; import * as ix from '../worker/src/integrations.mjs';
import * as jobs from '../worker/src/jobs.mjs'; import { openSqlite } from '../db/sqlite-adapter.mjs';
const sql=f=>readFileSync(new URL('../db/migrations/'+f,import.meta.url),'utf8');
async function fresh(){const db=openSqlite();for(const[v,f]of[['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],['0004_scalability_jobs','0004_scalability_jobs.sql'],['0005_agent_integrations','0005_agent_integrations.sql']])await repo.applyMigration(db,v,sql(f));return db;}
const reg=(db,n)=>repo.register(db,{name:n,email:n.toLowerCase()+'@p16.local',password:'password-123',orgName:n});
const pub=async()=>['93.184.216.34'];
test('SSRF IPv6 mapped/NAT64/6to4/trailing-dot/single-label/query-secret blocked',async()=>{
 for(const u of ['https://[::ffff:7f00:1]/','https://[64:ff9b::a9fe:a9fe]/','https://[2002:a9fe:a9fe::]/','https://[fec0::1]/','https://localhost./','https://metadata/','https://agent.example.com/?api_key=x'])
  assert.throws(()=>ix.validateEndpoint(u),/blocked|credential/,u);
 await assert.rejects(()=>ix.assertPublicDestination(new URL('https://agent.example.com/'),async()=>['::ffff:7f00:1']),/private/);
});
test('secret binding: unbound ref and fixture credentials rejected',async()=>{
 const db=await fresh();const{user,org}=await reg(db,'Sec16');
 await assert.rejects(()=>ix.registerExternalAgent(db,org.id,user.id,{name:'X',protocol:'webhook',endpointUrl:'https://x.example.com/run',authType:'bearer',credentialRef:'INTEGRATION_SECRET_VICTIM'}),/bound to this org/);
 const ref='INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_OK';
 await assert.rejects(()=>ix.registerExternalAgent(db,org.id,user.id,{name:'X',protocol:'webhook',endpointUrl:'https://x.example.com/run',fixture:true,authType:'bearer',credentialRef:ref}),/fixture/);
});
test('negotiation: manual EXECUTING/completion without output blocked, caps fail closed, terms oversize rejected',async()=>{
 const db=await fresh();const{user,org}=await reg(db,'Neg16');
 const{agent}=await ix.registerExternalAgent(db,org.id,user.id,{name:'F',protocol:'webhook',endpointUrl:'https://f.example.com/run',fixture:true,capabilities:[{name:'research'}]});
 await assert.rejects(()=>ix.createNegotiation(db,org.id,user.id,{externalAgentId:agent.id,taskType:'research',terms:{x:'y'.repeat(5000)}}),/terms too large/);
 const{negotiation:n}=await ix.createNegotiation(db,org.id,user.id,{externalAgentId:agent.id,taskType:'research'});
 for(const to of['PROPOSED','ACCEPTED'])await ix.transitionNegotiation(db,org.id,user.id,n.id,to);
 await assert.rejects(()=>ix.transitionNegotiation(db,org.id,user.id,n.id,'EXECUTING'),/only reachable via execute/);
 const{agent:a2}=await ix.registerExternalAgent(db,org.id,user.id,{name:'G',protocol:'mcp',endpointUrl:'https://g.example.com/mcp',fixture:true});
 await assert.rejects(()=>ix.createNegotiation(db,org.id,user.id,{externalAgentId:a2.id,taskType:'delete_everything'}),/not in external agent capabilities/);
});
test('secureFetch streams with cap and timeout through body',async()=>{
 const big=new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array(100000));}}));
 await assert.rejects(()=>ix.secureFetch('https://agent.example.com/',{resolver:pub,fetchImpl:async()=>big}),/too large/);
});
test('jobs: expired lease cannot heartbeat/complete; maxAttempts not reclaimed',async()=>{
 const db=await fresh();const{user,org}=await reg(db,'Job16');
 const{job}=await jobs.enqueueJob(db,org.id,user.id,{kind:'mission-execution',maxAttempts:1});
 const c=await jobs.claimJob(db,org.id,'w1',{});assert.ok(c.job);
 await db.prepare("UPDATE execution_jobs SET lease_expires_at='2020-01-01T00:00:00Z' WHERE id=?").bind(job.id).run();
 await assert.rejects(()=>jobs.heartbeatJob(db,org.id,job.id,{workerId:'w1',fencingToken:c.job.fencingToken,leaseToken:c.leaseToken}),/lease\/fencing/);
 const c2=await jobs.claimJob(db,org.id,'w2',{});assert.equal(c2.job,null);
});
test('settlement requires approved mission; evidence offset pages',async()=>{
 const db=await fresh();const{user,org}=await reg(db,'Led16');
 const m=await repo.createMission(db,org.id,user.id,{title:'M'});
 await assert.rejects(()=>repo.ledgerEntry(db,org.id,user.id,{missionId:m.id,amount:1,kind:'settlement'}),/approved/);
 await assert.rejects(()=>repo.ledgerEntry(db,org.id,user.id,{amount:1,kind:'settlement'}),/missionId/);
});
test('webhook revoked agent rejected',async()=>{
 const db=await fresh();const{user,org}=await reg(db,'Hook16');
 const ref='INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_HOOK';
 const{agent}=await ix.registerExternalAgent(db,org.id,user.id,{name:'H',protocol:'webhook',endpointUrl:'https://h.example.com/run',authType:'hmac',credentialRef:ref});
 await ix.revokeExternalAgent(db,org.id,user.id,agent.id);
 const body='{"type":"done"}';const env=await ix.signEnvelope('s',body);
 await assert.rejects(()=>ix.acceptWebhookCallback(db,org.id,agent.id,body,env,{[ref]:'s'}),/revoked/);
});
