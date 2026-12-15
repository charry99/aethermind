import test from 'node:test'; import assert from 'node:assert';
import { openSqlite } from '../db/sqlite-adapter.mjs'; import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';
let seq=0;
async function setup(){_resetRateLimits();const db=openSqlite();const env={aethermind_db:db,AETHERMIND_DATA_MODE:'normalized',ASSETS:{fetch:async()=>new Response('ok')}};const ip='10.9.'+(++seq)+'.1';
 const call=async(path,{method='GET',token,body}={})=>{const r=await worker.fetch(new Request('https://staging.test'+path,{method,headers:{'Content-Type':'application/json','cf-connecting-ip':ip,...(token?{Authorization:'Bearer '+token}:{})},body:body!==undefined?JSON.stringify(body):undefined}),env);let data;try{data=await r.json()}catch{data=null}return{status:r.status,data}};
 const mk=async(email)=>{const reg=await call('/api/register',{method:'POST',body:{name:email,email,password:'password-123',orgName:email}});const login=await call('/api/login',{method:'POST',body:{email,password:'password-123'}});return{token:login.data.token,user:reg.data.user,org:reg.data.org}};
 const a=await mk('owner@audit.local'),b=await mk('member@audit.local');
 const inv=await call('/api/org/invites',{method:'POST',token:a.token,body:{orgId:a.org.id,email:'member@audit.local',role:'viewer'}});
 await call('/api/org/invites/accept',{method:'POST',token:b.token,body:{token:inv.data.token}});
 return{db,call,a,b};}
test('viewer cannot write base routes; verified/demo not self-assertable',async()=>{const{call,a,b}=await setup();
 for(const [p,body] of [['/api/agents',{name:'x'}],['/api/missions',{title:'x'}],['/api/ledger',{amount:1}],['/api/security/scan',{}],['/api/swarm/run',{missionId:'x'}]]){
  const r=await call(p,{method:'POST',token:b.token,body:{orgId:a.org.id,...body}});assert.equal(r.status,403,p);}
 const ag=await call('/api/agents',{method:'POST',token:a.token,body:{orgId:a.org.id,name:'Claim',verification:'verified',demo:true}});
 assert.equal(ag.data.agent.verification,'unverified');assert.equal(ag.data.agent.demo,false);});
test('admin cannot self-promote to owner or remove owner',async()=>{const{call,a,b}=await setup();
 await call(`/api/org/members/${b.user.id}`,{method:'PATCH',token:a.token,body:{orgId:a.org.id,role:'admin'}});
 let r=await call(`/api/org/members/${b.user.id}`,{method:'PATCH',token:b.token,body:{orgId:a.org.id,role:'org-owner'}});assert.ok([400,403].includes(r.status));
 r=await call(`/api/org/members/${a.user.id}`,{method:'DELETE',token:b.token,body:{orgId:a.org.id}});assert.equal(r.status,400);});
test('api keys are non-admin and die on creator suspension',async()=>{const{db,call,a}=await setup();
 const k=await call('/api/api-keys',{method:'POST',token:a.token,body:{orgId:a.org.id,name:'k',scopes:['read','write']}});const secret=k.data.secret;assert.ok(secret);
 for(const p of ['/api/api-keys','/api/org/members','/api/org/invites','/api/settings']){
  const r=await call(p+'?orgId='+a.org.id,{token:secret});assert.equal(r.status,403,p);}
 let r=await call('/api/emergency-stop',{method:'POST',token:secret,body:{orgId:a.org.id,on:true}});assert.equal(r.status,403);
 r=await call('/api/agents',{method:'POST',token:secret,body:{orgId:a.org.id,name:'KeyAgent'}});assert.equal(r.status,201);
 await db.prepare("UPDATE users SET status='suspended' WHERE id=?").bind(a.user.id).run();
 r=await call('/api/agents',{method:'POST',token:secret,body:{orgId:a.org.id,name:'AfterSuspend'}});assert.equal(r.status,401);});
test('public demo read-only',async()=>{const{call}=await setup();
 const demo=await call('/api/login',{method:'POST',body:{email:'demo@aethermind.local',password:'demo-password-123'}});
 const me=await call('/api/me',{token:demo.data.token});const orgId=me.data.orgs[0].id;
 const r=await call('/api/api-keys',{method:'POST',token:demo.data.token,body:{orgId,name:'x',scopes:['write']}});assert.equal(r.status,403);});
test('concurrent refunds cannot over-refund; evidence sequence gap detected',async()=>{const{db,call,a}=await setup();
 const led=await call('/api/ledger',{method:'POST',token:a.token,body:{orgId:a.org.id,amount:100,memo:'x'}});const tx=led.data.tx;
 const rs=await Promise.all([1,2].map(i=>call('/api/ledger/refund',{method:'POST',token:a.token,body:{orgId:a.org.id,journalId:tx,amount:80}})));
 assert.equal(rs.filter(r=>r.status===201).length,1,JSON.stringify(rs));
 const bal=await call('/api/ledger?orgId='+a.org.id,{token:a.token});assert.equal(bal.data.balance.balanced,true);
 const m=await call('/api/missions',{method:'POST',token:a.token,body:{orgId:a.org.id,title:'Ev'}});
 for(const to of ['published','matched','accepted']) await call('/api/missions/transition',{method:'POST',token:a.token,body:{orgId:a.org.id,missionId:m.data.mission.id,to}});
 await db.prepare("DELETE FROM evidence_records WHERE org_id=? AND seq=2").bind(a.org.id).run();
 const ev=await call('/api/evidence?orgId='+a.org.id,{token:a.token});
 assert.equal(ev.data.chain.ok,false);assert.match(ev.data.chain.reason,/sequence gap|prev_hash/);});
