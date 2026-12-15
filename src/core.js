'use strict';
const crypto = require('crypto');
const id = p => p + '_' + crypto.randomBytes(8).toString('hex');
const now = () => new Date().toISOString();
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function hashPassword(pw){ const salt=crypto.randomBytes(16).toString('hex'); return salt+':'+crypto.scryptSync(pw,salt,64).toString('hex'); }
function verifyPassword(pw,stored){ if(!stored||!stored.includes(':'))return false; const [salt,h]=stored.split(':'); const c=crypto.scryptSync(pw,salt,64); return crypto.timingSafeEqual(c,Buffer.from(h,'hex')); }

const MISSION_FLOW = {draft:['published','cancelled'],published:['matched','cancelled','expired'],matched:['accepted','cancelled'],accepted:['running','cancelled'],running:['submitted','failed','suspended'],submitted:['verification','rejected'],verification:['approved','rejected','disputed'],approved:['settled','disputed'],settled:[],rejected:[],disputed:['approved','cancelled'],cancelled:[],expired:[],failed:['running','cancelled'],suspended:['running','cancelled']};
const EDITIONS = {starter:{agents:5,missions:20,seats:1,features:['universe','agents','missions']},professional:{agents:50,missions:500,seats:10,features:['universe','agents','missions','swarm','trust']},business:{agents:500,missions:5000,seats:50,features:['universe','agents','missions','swarm','trust','finance-sim','security']},enterprise:{agents:100000,missions:100000,seats:1000,features:['universe','agents','missions','swarm','trust','finance-sim','security','whitelabel','admin']}};

function emptyStore(){return {users:[],orgs:[],memberships:[],agents:[],missions:[],workflows:[],evidence:[],ledger:[],security:[],licenses:[],audit:[],sessions:{},emergencyStop:false};}
function audit(store,orgId,actor,action,detail){store.audit.push({id:id('aud'),orgId,actor,action,detail,at:now()});}
function orgAgents(store,orgId){return store.agents.filter(a=>a.orgId===orgId);}
function orgMissions(store,orgId){return store.missions.filter(m=>m.orgId===orgId);}
function canAccess(store,userId,orgId){return store.memberships.some(m=>m.userId===userId&&m.orgId===orgId);}
function roleOf(store,userId,orgId){const m=store.memberships.find(m=>m.userId===userId&&m.orgId===orgId);return m?m.role:null;}
function stopped(store,orgId){const o=store.orgs.find(x=>x.id===orgId);return !!(o&&o.emergencyStop);}

function register(store,{name,email,password,orgName}){
  if(!name||!email||!password||password.length<8) throw new Error('name, email and password (8+ chars) required');
  if(store.users.some(u=>u.email===email.toLowerCase())) throw new Error('email already registered');
  const user={id:id('usr'),name,email:email.toLowerCase(),passwordHash:hashPassword(password),createdAt:now()};
  const org={id:id('org'),name:orgName||(name+' Workspace'),edition:'professional',whiteLabel:{brand:'AETHERMIND',accent:'#22d3ee'},demo:false,emergencyStop:false,createdAt:now()};
  store.users.push(user);store.orgs.push(org);
  store.memberships.push({id:id('mem'),userId:user.id,orgId:org.id,role:'org-owner'});
  store.licenses.push({id:id('lic'),orgId:org.id,edition:org.edition,status:'trial-local',seats:EDITIONS[org.edition].seats,expiresAt:null,note:'Local evaluation license. No payment taken.'});
  audit(store,org.id,user.id,'org.created',org.name);
  return {user:{id:user.id,name:user.name,email:user.email},org};
}
function login(store,email,password){
  const u=store.users.find(x=>x.email===String(email).toLowerCase());
  if(!u||!verifyPassword(password,u.passwordHash)) throw new Error('invalid credentials');
  const token=crypto.randomBytes(32).toString('hex');
  store.sessions[hash(token)]={userId:u.id,createdAt:now(),expiresAt:new Date(Date.now()+7*864e5).toISOString()};
  return {token,user:{id:u.id,name:u.name,email:u.email}};
}
function userForToken(store,token){ if(!token)return null; const s=store.sessions[hash(token)]; if(!s||s.revokedAt||(s.expiresAt&&s.expiresAt<=now()))return null; return store.users.find(u=>u.id===s.userId)||null; }

function createAgent(store,orgId,actor,data){
  const org=store.orgs.find(o=>o.id===orgId); if(!org)throw new Error('org not found');
  const limit=EDITIONS[org.edition].agents;
  if(orgAgents(store,orgId).length>=limit) throw new Error('agent limit reached for edition '+org.edition);
  if(!data.name) throw new Error('agent name required');
  const caps=Array.isArray(data.capabilities)?data.capabilities:String(data.capabilities||'').split(',').map(s=>s.trim()).filter(Boolean);
  const agent={id:id('agt'),orgId,name:String(data.name).slice(0,80),owner:actor,description:String(data.description||'').slice(0,500),capabilities:caps,category:data.category||'general',status:data.status||'available',verification:data.verification||'unverified',protocols:data.protocols||[],reputation:0,completed:0,failed:0,workload:0,lastActivity:now(),createdAt:now(),demo:!!data.demo,
    dna:{capabilities:caps,category:data.category||'general',risk:data.risk||'standard',shadowMode:true}};
  store.agents.push(agent);audit(store,orgId,actor,'agent.created',agent.name);return agent;
}
function searchAgents(store,orgId,q='',cap=''){
  return orgAgents(store,orgId).filter(a=>(!q||(a.name+' '+a.description+' '+a.capabilities.join(' ')).toLowerCase().includes(q.toLowerCase()))&&(!cap||a.capabilities.includes(cap)))
    .sort((a,b)=>b.reputation-a.reputation);
}
function createMission(store,orgId,actor,data){
  if(stopped(store,orgId)) throw new Error('emergency stop active: new missions blocked');
  if(!data.title) throw new Error('mission title required');
  const m={id:id('mis'),orgId,title:String(data.title).slice(0,120),description:String(data.description||'').slice(0,1000),capabilities:Array.isArray(data.capabilities)?data.capabilities:String(data.capabilities||'').split(',').map(s=>s.trim()).filter(Boolean),budget:Number(data.budget)||0,currency:'SIM-USD',deadline:data.deadline||null,status:'draft',assignedAgentId:data.assignedAgentId||null,deliverable:null,verification:null,createdBy:actor,createdAt:now(),demo:!!data.demo,history:[{status:'draft',at:now(),by:actor}]};
  store.missions.push(m);audit(store,orgId,actor,'mission.created',m.title);return m;
}
function transitionMission(store,orgId,actor,missionId,to,note=''){
  const m=store.missions.find(x=>x.id===missionId&&x.orgId===orgId); if(!m)throw new Error('mission not found in org');
  if(stopped(store,orgId) && ['running','settled'].includes(to)) throw new Error('emergency stop active: execution/settlement blocked');
  const allowed=MISSION_FLOW[m.status]||[];
  if(!allowed.includes(to)) throw new Error(`invalid transition ${m.status} -> ${to}`);
  m.status=to;m.history.push({status:to,at:now(),by:actor,note});
  if(to==='approved'&&m.assignedAgentId){const a=store.agents.find(x=>x.id===m.assignedAgentId);if(a){a.completed++;a.reputation=Math.min(100,a.reputation+5);a.lastActivity=now();}}
  if(to==='failed'&&m.assignedAgentId){const a=store.agents.find(x=>x.id===m.assignedAgentId);if(a){a.failed++;a.reputation=Math.max(0,a.reputation-3);}}
  audit(store,orgId,actor,'mission.'+to,m.title);
  addEvidence(store,orgId,actor,'mission-transition',{missionId,to,note});
  return m;
}
function addEvidence(store,orgId,actor,type,payload){
  const prev=store.evidence.filter(e=>e.orgId===orgId).slice(-1)[0];
  const prevHash=prev?prev.hash:'GENESIS';
  const at=now();const body=JSON.stringify({orgId,actor,type,payload,prevHash,at});
  const ev={id:id('evd'),orgId,actor,type,payload,prevHash,hash:hash(body),at};
  store.evidence.push(ev);return ev;
}
function verifyEvidenceChain(store,orgId){
  const list=store.evidence.filter(e=>e.orgId===orgId);let prev='GENESIS';
  for(const e of list){if(e.prevHash!==prev)return {ok:false,at:e.id};if(hash(JSON.stringify({orgId,actor:e.actor,type:e.type,payload:e.payload,prevHash:e.prevHash,at:e.at}))!==e.hash)return {ok:false,at:e.id,reason:'hash mismatch'};prev=e.hash;}
  return {ok:true,count:list.length};
}
// Deterministic local swarm: clearly labelled simulation, no external agent/model calls.
function runSwarm(store,orgId,actor,missionId){
  if(stopped(store,orgId)) throw new Error('emergency stop active');
  const m=store.missions.find(x=>x.id===missionId&&x.orgId===orgId); if(!m)throw new Error('mission not found');
  const roles=['planner','researcher','developer','auditor','verifier'];
  const steps=roles.map((role,i)=>({role,status:'done',output:`[${role}] deterministic local step ${i+1} for "${m.title}": ${['plan drafted','requirements checked','deliverable assembled locally','policy scan passed','evidence hashed'][i]}`,at:now()}));
  const wf={id:id('wfl'),orgId,missionId,mode:'deterministic-local-simulation',label:'SIMULATION - no external agent or model was called',steps,status:'completed',createdBy:actor,createdAt:now()};
  store.workflows.push(wf);
  addEvidence(store,orgId,actor,'swarm-run',{missionId,workflowId:wf.id,mode:wf.mode});
  audit(store,orgId,actor,'swarm.run',m.title);
  return wf;
}
// Simulation-only double-entry ledger. No real funds, no chain writes.
function ledgerEntry(store,orgId,actor,{missionId,amount,memo}){
  if(stopped(store,orgId)) throw new Error('emergency stop active: payment authorization blocked');
  amount=Number(amount); if(!(amount>0))throw new Error('amount must be positive');
  const tx=id('simtx');
  const rows=[
    {id:id('led'),orgId,tx,account:'escrow-sim',debit:amount,credit:0,currency:'SIM-USD',missionId:missionId||null,memo:memo||'',simulation:true,at:now()},
    {id:id('led'),orgId,tx,account:'agent-earnings-sim',debit:0,credit:amount,currency:'SIM-USD',missionId:missionId||null,memo:memo||'',simulation:true,at:now()}];
  store.ledger.push(...rows);audit(store,orgId,actor,'ledger.sim-entry',tx);
  return {tx,rows,simulation:true,note:'Simulation only. No real funds moved.'};
}
function ledgerBalance(store,orgId){
  const rows=store.ledger.filter(l=>l.orgId===orgId);
  const debit=rows.reduce((s,r)=>s+r.debit,0),credit=rows.reduce((s,r)=>s+r.credit,0);
  return {debit,credit,balanced:Math.abs(debit-credit)<1e-9,entries:rows.length,currency:'SIM-USD',simulation:true};
}
function securityScan(store,orgId){
  const events=[];
  for(const a of orgAgents(store,orgId)) if(a.verification!=='verified') events.push({id:id('sec'),orgId,severity:'low',rule:'agent-unverified',resource:a.id,evidence:a.name+' is not verified',status:'open',at:now()});
  const titles={}; for(const m of orgMissions(store,orgId)){titles[m.title]=(titles[m.title]||0)+1;}
  for(const [t,c] of Object.entries(titles)) if(c>1) events.push({id:id('sec'),orgId,severity:'medium',rule:'duplicate-mission-title',resource:t,evidence:c+' missions share this title',status:'open',at:now()});
  store.security.push(...events);return events;
}
function stats(store,orgId){
  const agents=orgAgents(store,orgId),missions=orgMissions(store,orgId);
  return {agents:agents.length,activeAgents:agents.filter(a=>a.status==='active').length,availableAgents:agents.filter(a=>a.status==='available').length,
    runningMissions:missions.filter(m=>m.status==='running').length,completedMissions:missions.filter(m=>['approved','settled'].includes(m.status)).length,
    failedMissions:missions.filter(m=>m.status==='failed').length,pendingApprovals:missions.filter(m=>m.status==='verification').length,
    settlementsSim:store.ledger.filter(l=>l.orgId===orgId).length/2,securityEvents:store.security.filter(s=>s.orgId===orgId&&s.status==='open').length,
    evidence:store.evidence.filter(e=>e.orgId===orgId).length,emergencyStop:stopped(store,orgId)};
}
function seedDemo(store){
  if(store.orgs.some(o=>o.demo)) return null;
  const {user,org}=register(store,{name:'Demo Operator',email:'demo@aethermind.local',password:'demo-password-123',orgName:'DEMO Universe (labelled demo data)'});
  org.demo=true;org.edition='business';
  const defs=[['Planner Prime','planning,orchestration','planner'],['Research Relay','research,analysis','researcher'],['Builder Node','development,testing','developer'],['Sentinel Audit','security,audit','auditor'],['Verifier Core','verification,proof','verifier'],['Data Cartographer','data,analytics','analyst']];
  const agents=defs.map(([name,caps,cat],i)=>{const a=createAgent(store,org.id,user.id,{name,capabilities:caps,category:cat,description:'DEMO agent for product evaluation. Not a real external agent.',verification:'verified',status:i%2?'active':'available',demo:true});a.reputation=60+i*5;return a;});
  const m=createMission(store,org.id,user.id,{title:'DEMO: verify a sample deliverable',description:'Demo mission showing lifecycle, swarm simulation and proof vault.',capabilities:'verification',budget:250,assignedAgentId:agents[4].id,demo:true});
  transitionMission(store,org.id,user.id,m.id,'published');transitionMission(store,org.id,user.id,m.id,'matched');transitionMission(store,org.id,user.id,m.id,'accepted');transitionMission(store,org.id,user.id,m.id,'running');
  runSwarm(store,org.id,user.id,m.id);
  ledgerEntry(store,org.id,user.id,{missionId:m.id,amount:250,memo:'DEMO escrow simulation'});
  securityScan(store,org.id);
  const mem=store.memberships.find(m=>m.userId===user.id&&m.orgId===org.id); if(mem)mem.role='viewer';
  return {user,org};
}
module.exports={emptyStore,register,login,userForToken,canAccess,roleOf,createAgent,searchAgents,createMission,transitionMission,addEvidence,verifyEvidenceChain,runSwarm,ledgerEntry,ledgerBalance,securityScan,stats,seedDemo,orgAgents,orgMissions,EDITIONS,MISSION_FLOW,hash};
