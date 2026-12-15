
'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const escAttr=s=>String(s??'').replace(/[^A-Za-z0-9_-]/g,'_');
const arr=v=>Array.isArray(v)?v:[];
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:0};
const fmtDate=v=>{if(!v)return '—';const d=new Date(v);return isNaN(d)?String(v):d.toLocaleString()};
const FLOW={draft:['published','cancelled'],published:['matched','cancelled','expired'],matched:['accepted','cancelled'],accepted:['running','cancelled'],running:['submitted','failed','suspended'],submitted:['verification','rejected'],verification:['approved','rejected','disputed'],approved:['settled','disputed'],settled:[],rejected:[],disputed:['approved','cancelled'],cancelled:[],expired:[],failed:['running','cancelled'],suspended:['running','cancelled']};
const MODES=[['universe','Universe'],['galaxy','Mission Galaxy'],['swarm','Swarm Lab'],['trust','Trust'],['economic','Economic'],['security','Security'],['intelligence','Intelligence']];
let token=false,orgId=localStorage.getItem('am_org')||'',mfaChallenge='';localStorage.removeItem('am_token');
let me=null,orgs=[],agents=[],missions=[],evidence=[],ledgerRows=[],ledgerBalance=null,evidenceChain=null,securityEvents=[],auditRows=[],licenses=[],editions={},statsData=null,healthData=null;
let selectedAgentId='',selectedMissionId='';
const optionalState={}; // key -> {status:'unknown|ok|unavailable|error', data, at, message}
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';clearTimeout(toast._t);toast._t=setTimeout(()=>t.style.display='none',4600)}
function busy(el,on,label){if(!el)return;if(on){el.dataset.prev=el.innerHTML;el.innerHTML='<span class="spinner" aria-hidden="true"></span>'+esc(label||'Loading…')}else if(el.dataset.prev!==undefined){el.innerHTML=el.dataset.prev;delete el.dataset.prev}}
function enterNexus(){sessionStorage.setItem('am_intro','1');const i=$('intro');if(!i)return;i.classList.add('gone');setTimeout(()=>i.remove(),950)}
function initChrome(){
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 if(reduced||sessionStorage.getItem('am_intro')||new URLSearchParams(location.search).has('perf')){const i=$('intro');if(i)i.remove()}
 else setTimeout(()=>{if($('intro'))enterNexus()},4200);
 const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)e.target.classList.add('in')}),{threshold:.04});
 document.querySelectorAll('.reveal').forEach(el=>io.observe(el));
 const links=[...document.querySelectorAll('#mainNav a')];
 const io2=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)links.forEach(a=>a.classList.toggle('active',a.getAttribute('href')==='#'+e.target.id))}),{rootMargin:'-35% 0px -55% 0px'});
 links.forEach(a=>{const s=document.querySelector(a.getAttribute('href'));if(s)io2.observe(s)});
 $('modeCards').innerHTML=MODES.map(([k,label])=>'<div class="card"><h3>'+esc(label)+'</h3><p class="mut">'+esc(modeBlurb(k))+'</p><button class="btn2 small" data-action="modeHash" data-arg0="'+k+'" data-arg1="nexus">Open '+esc(label)+'</button></div>').join('');
 applyPrefs(false);restoreSaleDraft();renderLocalViews();
}
function modeBlurb(k){return {universe:'Every agent as an instanced node around the NEXUS core.',galaxy:'Missions as worlds, sized by SIM-USD budget, coloured by status.',swarm:'Agents clustered by category with collaboration routes.',trust:'Agents weighted by reputation, linked by mission assignments.',economic:'Ledger accounts and mission budgets as economic bodies.',security:'Security events and unverified agents under observation.',intelligence:'Reputation intelligence with proof records in orbit.'}[k]||''}
/* ---------- API layer (resilient to parallel backend additions) ---------- */
function idemKey(){try{return crypto.randomUUID()}catch(e){return 'idem-'+Date.now()+'-'+Math.random().toString(16).slice(2)}}
async function api(path,opts={}){
 const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),opts.timeout||20000);
 try{
  const csrf=(document.cookie.match(/(?:^|; )am_csrf=([^;]*)/)||[])[1];
  const r=await fetch(path,{method:opts.method||'GET',signal:ctrl.signal,credentials:'same-origin',
   headers:{'Content-Type':'application/json',...((opts.method&&opts.method!=='GET'&&csrf)?{'X-CSRF-Token':decodeURIComponent(csrf)}:{}),...((opts.method&&opts.method!=='GET')?{'Idempotency-Key':opts.idem||idemKey()}:{})},
   body:opts.body!==undefined?JSON.stringify(opts.body):undefined});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const e=new Error(d.error||('HTTP '+r.status));e.status=r.status;e.data=d;throw e}
  return d;
 }catch(e){if(e.name==='AbortError')throw new Error('Request timed out: '+path);throw e}
 finally{clearTimeout(timer)}
}
const q=()=> '?orgId='+encodeURIComponent(orgId);
const OPTIONAL={
 onboarding:{path:'/api/onboarding',label:'Onboarding'},
 marketplace:{path:'/api/missions',label:'Marketplace'},
 workflows:{path:'/api/workflows/dependencies',label:'Workflow dependencies'},
 negotiations:{path:'/api/negotiations',label:'Negotiations'},
 alliances:{path:'/api/alliances',label:'Alliances'},
 governance:{path:'/api/governance',label:'Governance'},
 org:{path:'/api/org',label:'Organization'},
 analytics:{path:'/api/usage',label:'Usage analytics'},
 subscriptions:{path:'/api/subscription',label:'Subscription'},
 admin:{path:'/api/admin/overview',label:'Admin overview'},
 settings:{path:'/api/settings',label:'Settings'},
 reputation:{path:'/api/usage',label:'Reputation'}
};
async function syncOptional(key,announce){
 const spec=OPTIONAL[key];if(!spec)return null;
 if(!token){if(announce)toast('Sign in first, then sync '+spec.label);return null}
 try{
  const data=await api(spec.path+q());
  optionalState[key]={status:'ok',data,at:new Date().toISOString()};
  if(announce)toast(spec.label+' synced from server');
  mergeOptional(key,data);renderLocalViews();renderSyncNotes();
  return data;
 }catch(e){
  optionalState[key]={status:(e.status===404||e.status===405||e.status===501)?'unavailable':'error',at:new Date().toISOString(),message:e.message};
  if(announce)toast(spec.label+' endpoint '+(optionalState[key].status==='unavailable'?'not available yet — local labelled fallback stays active':'error: '+e.message));
  renderSyncNotes();renderLocalViews();
  return null;
 }
}
function syncNote(key){
 const s=optionalState[key];
 if(!s)return 'Optional endpoint <span class="mono">'+esc(OPTIONAL[key].path)+'</span> not probed yet. Press Sync to feature-detect it.';
 if(s.status==='ok')return '<span class="tag ok">SERVER SYNCED</span> '+esc(OPTIONAL[key].path)+' · '+esc(fmtDate(s.at));
 if(s.status==='unavailable')return '<span class="tag local">LOCAL ONLY</span> '+esc(OPTIONAL[key].path)+' is not available on this backend yet. Records below are stored in this browser only and are not server data.';
 return '<span class="tag bad">SYNC ERROR</span> '+esc(s.message||'unknown error')+' · local labelled fallback remains active.';
}
function renderSyncNotes(){
 const map={onboardSync:'onboarding',marketSync:'marketplace',repSync:'reputation',orgSync:'org',analyticsSync:'analytics',licSync:'subscriptions',adminSync:'admin',setMsg:'settings'};
 for(const[id,key]of Object.entries(map)){const el=$(id);if(el&&optionalState[key])el.innerHTML=syncNote(key)}
 const wf=$('wfMsg'),ng=$('ngMsg'),al=$('alMsg'),gov=$('govMsg');
 if(wf&&optionalState.workflows)wf.innerHTML=syncNote('workflows');
 if(ng&&optionalState.negotiations)ng.innerHTML=syncNote('negotiations');
 if(al&&optionalState.alliances)al.innerHTML=syncNote('alliances');
 if(gov&&optionalState.governance)gov.innerHTML=syncNote('governance');
}
function normalizeNegotiation(n){
 if(n.offers)return n;
 return{id:n.id,missionId:n.missionId,agentId:n.counterpartyAgentId,initiatorAgentId:n.initiatorAgentId,
  topic:n.topic,status:n.status==='proposed'?'open':n.status,createdAt:n.createdAt,source:'server',version:n.version,
  offers:[{amount:n.proposedAmount??n.amount??0,terms:(n.terms&&n.terms.note)||'',by:'server record',at:n.updatedAt||n.createdAt,kind:'offer'}]};
}
function normalizeAlliance(a){
 if(a.memberIds)return a;
 return{id:a.id,name:a.name,purpose:(a.terms&&a.terms.purpose)||'',memberIds:[a.agentAId,a.agentBId].filter(Boolean),
  status:a.status,createdAt:a.createdAt,source:'server',version:a.version};
}
function mergeOptional(key,data){
 const pick=(...names)=>{for(const n of names){if(Array.isArray(data&&data[n]))return data[n]}return null};
 const union=(storeKey,rows,norm)=>{const local=localStore.get(storeKey).filter(x=>x.source!=='server');
  const serverIds=new Set(rows.map(r=>r.id));localStore.set(storeKey,[...rows.map(norm),...local.filter(x=>!serverIds.has(x.id))])};
 if(key==='negotiations'){const rows=pick('negotiations','offers','items','data');if(rows)union('negotiations',rows,normalizeNegotiation)}
 if(key==='alliances'){const rows=pick('alliances','items','data');if(rows)union('alliances',rows,normalizeAlliance)}
 if(key==='governance'){const rows=pick('proposals','governance','items','data');if(rows)localStore.set('proposals',rows)}
 if(key==='workflows'&&Array.isArray(data&&data.dependencies)){
  const el=$('wfMsg');if(el)el.innerHTML='<span class="tag ok">SERVER</span> '+data.dependencies.length+' mission dependency record(s) on server.'}
 if(key==='subscriptions'&&data){
  const el=$('licSync');const sub=data.subscription;
  if(el)el.innerHTML='<span class="tag ok">SERVER</span> '+(sub?('Plan <b>'+esc(sub.plan)+'</b> · '+esc(sub.status)+' · payment '+esc(sub.paymentStatus||'none')+' · period ends '+esc(fmtDate(sub.currentPeriodEnd))):'No subscription configured. Selecting a plan records configuration only and charges nothing.')}
 if(key==='analytics'&&data&&data.usage){
  const el=$('analyticsSync');const u=data.usage;
  if(el)el.innerHTML='<span class="tag ok">SERVER USAGE</span> edition '+esc(u.edition)+' · agents '+esc(u.current.agents)+'/'+esc(u.limits.agents)+' · missions '+esc(u.current.missions)+'/'+esc(u.limits.missions)+' · seats '+esc(u.current.seats)+'/'+esc(u.limits.seats)}
 if(key==='org'&&data&&data.org){const el=$('orgSync');if(el)el.innerHTML='<span class="tag ok">SERVER</span> Organization settings version '+esc(data.version)}
}
async function optionalWrite(key,body){
 const spec=OPTIONAL[key];
 try{const data=await api(spec.path,{method:'POST',body:{orgId,...body}});
  optionalState[key]={status:'ok',data,at:new Date().toISOString()};renderSyncNotes();return{server:true,data}}
 catch(e){optionalState[key]={status:(e.status===404||e.status===405||e.status===501)?'unavailable':'error',at:new Date().toISOString(),message:e.message};renderSyncNotes();return{server:false,error:e}}
}
/* ---------- local labelled fallback store ---------- */
const localStore={
 key(k){return 'am_local_'+(orgId||'anon')+'_'+k},
 get(k){try{return JSON.parse(localStorage.getItem(this.key(k))||'[]')}catch(e){return[]}},
 set(k,v){try{localStorage.setItem(this.key(k),JSON.stringify(v))}catch(e){toast('Local storage full — draft not saved')}},
 push(k,item){const rows=this.get(k);rows.unshift(item);this.set(k,rows);return rows}
};
function localTag(key){const s=optionalState[key];return s&&s.status==='ok'?'<span class="tag ok">SERVER</span>':'<span class="tag local">LOCAL ONLY</span>'}
/* ---------- auth ---------- */
async function register(){
 try{await api('/api/register',{method:'POST',body:{name:$('rName').value,email:$('rEmail').value,password:$('rPw').value,orgName:$('rOrg').value}});
  $('authMsg').textContent='Workspace created. Signing in…';await login($('rEmail').value,$('rPw').value)}
 catch(e){$('authMsg').textContent=e.message;toast(e.message)}
}
async function login(email,password){
 try{const d=await api('/api/login',{method:'POST',body:{email,password}});
  if(d.mfaRequired){mfaChallenge=d.challenge;$('mfaLogin').hidden=false;$('authMsg').textContent='MFA required. Enter your TOTP or recovery code.';return}
  token=true;toast('Signed in as '+d.user.email);await loadAll(true)}
 catch(e){toast(e.message);if($('authMsg'))$('authMsg').textContent=e.message}
}
async function verifyMfaLogin(){
 try{const d=await api('/api/account/mfa/verify',{method:'POST',body:{challenge:mfaChallenge,code:$('mfaCode').value}});
  mfaChallenge='';$('mfaLogin').hidden=true;token=true;toast('Signed in as '+d.user.email);await loadAll(true)}
 catch(e){toast(e.message);$('authMsg').textContent=e.message}
}
async function requestPasswordReset(){try{const d=await api('/api/account/password/request-reset',{method:'POST',body:{email:$('resetEmail').value}});$('recoveryMsg').textContent=d.message}catch(e){$('recoveryMsg').textContent=e.message}}
async function resetPassword(){try{await api('/api/account/password/reset',{method:'POST',body:{token:$('resetToken').value,password:$('resetPw').value}});token=false;$('recoveryMsg').textContent='Password reset. All sessions revoked; sign in again.'}catch(e){$('recoveryMsg').textContent=e.message}}
async function verifyEmailToken(){try{await api('/api/account/email/verify',{method:'POST',body:{token:$('verifyToken').value}});$('recoveryMsg').textContent='Email verified.';loadAccountStatus()}catch(e){$('recoveryMsg').textContent=e.message}}
async function loadAccountStatus(){const el=$('accountOut');if(!el||!token)return;try{const d=await api('/api/account/status');
 const em=d.emailDelivery||{};const latest=em.latest?(' · last email: <b>'+esc(em.latest.status)+'</b>'+(em.latest.deliveryStatus?' ('+esc(em.latest.deliveryStatus)+')':'')+' · attempts '+esc(em.latest.attempts)):' · last email: none';
 el.innerHTML='Email verified: <b>'+(d.emailVerified?'yes':'no')+'</b> · MFA: <b>'+(d.mfaEnabled?'enabled':'disabled')+'</b> · recovery codes remaining: '+esc(d.recoveryCodesRemaining)
  +'<br>Email provider: <b>'+(em.providerConfigured?'configured':'not configured — emails are queued, not sent')+'</b> · delivery webhook: <b>'+(em.webhookConfigured?'configured':'not configured')+'</b>'+latest}catch(e){el.textContent='Account status unavailable: '+e.message}}
/* Phase 18 deep links: ?verifyToken= / ?resetToken= from email. Token is moved
   into the form and stripped from the URL/history immediately. */
function consumeEmailDeepLink(){try{const q=new URLSearchParams(location.search);
 const vt=q.get('verifyToken'),rt=q.get('resetToken');if(!vt&&!rt)return;
 if(vt&&$('verifyToken'))$('verifyToken').value=vt;
 if(rt&&$('resetToken'))$('resetToken').value=rt;
 q.delete('verifyToken');q.delete('resetToken');
 history.replaceState(null,'',location.pathname+(q.toString()?'?'+q.toString():'')+'#auth');
 const msg=$('recoveryMsg');if(msg)msg.textContent=vt?'Verification token loaded from email link. Press Verify email.':'Reset token loaded from email link. Enter a new password, then Reset password.';
 }catch(e){}}
async function requestEmailVerification(){try{const d=await api('/api/account/email/request',{method:'POST',body:{}});
 $('secMsg').textContent=d.alreadyVerified?'Email already verified.':('Verification email status: '+(d.email&&d.email.status)+' (sent only if provider configured)')}catch(e){toast(e.message)}}
async function setupMfa(){try{const d=await api('/api/account/mfa/setup',{method:'POST',body:{password:$('acctPw').value}});
 $('mfaSetupOut').innerHTML='Add this secret to your authenticator, then confirm a code. Shown once:<br><span class="mono">'+esc(d.secret)+'</span><br><span class="mono small">'+esc(d.otpauthUrl)+'</span>'}catch(e){toast(e.message)}}
async function confirmMfa(){try{const d=await api('/api/account/mfa/confirm',{method:'POST',body:{code:$('acctCode').value}});
 $('mfaSetupOut').innerHTML='MFA enabled. Recovery codes shown once; store them safely:<br><span class="mono">'+d.recoveryCodes.map(esc).join('<br>')+'</span>';loadAccountStatus()}catch(e){toast(e.message)}}
async function disableMfa(){try{await api('/api/account/mfa/disable',{method:'POST',body:{password:$('acctPw').value,code:$('acctCode').value}});
 $('mfaSetupOut').textContent='MFA disabled.';loadAccountStatus()}catch(e){toast(e.message)}}
async function loadSessions(){try{const d=await api('/api/sessions');
 $('sessionsOut').innerHTML=arr(d.sessions).map(x=>'<div class="row between"><span>'+esc(x.id)+(x.current?' · current':'')+' · '+esc(x.authMethod)+' · '+(x.revoked?'revoked':'active')+' · expires '+esc(fmtDate(x.expiresAt))+'</span>'+(x.revoked?'':'<button class="btn2 small" data-action="revokeSession" data-arg0="'+escAttr(x.id)+'">Revoke</button>')+'</div>').join('')||'No sessions.'}catch(e){toast(e.message)}}
async function revokeSession(sessionId){try{await api('/api/sessions/'+encodeURIComponent(sessionId)+'/revoke',{method:'POST',body:{}});loadSessions()}catch(e){toast(e.message)}}
async function logout(){try{await api('/api/logout',{method:'POST',body:{}})}catch(e){}token=false;orgId='';localStorage.removeItem('am_org');location.reload()}
function switchOrg(){orgId=$('orgSel').value;localStorage.setItem('am_org',orgId);selectedAgentId='';selectedMissionId='';loadAll(true)}
async function rotateSession(){try{await api('/api/session/rotate',{method:'POST',body:{}});token=true;$('secMsg').textContent='Session rotated at '+new Date().toLocaleTimeString();toast('Session rotated');loadSessions()}catch(e){toast(e.message)}}
async function revokeAllSessions(){if(!confirm('Revoke every session for your account, including this one?'))return;
 try{await api('/api/sessions/revoke-all',{method:'POST',body:{}});token=false;toast('All sessions revoked');setTimeout(()=>location.reload(),700)}catch(e){toast(e.message)}}
async function checkHealth(announce){
 try{healthData=await api('/api/health');
  $('healthNote').innerHTML='API <b>'+(healthData.ok?'online':'degraded')+'</b> · '+esc(healthData.mode||'staging')+' · data '+esc(healthData.dataMode||'—')+' · finance '+esc(healthData.finance||'simulation-only')+' · mainnet '+(healthData.mainnet?'on':'off');
  if(announce)toast('API health: '+(healthData.ok?'online':'degraded'));
 }catch(e){$('healthNote').textContent='API health check failed: '+e.message;if(announce)toast(e.message)}
 renderAdminState();
}
/* ---------- load + render all ---------- */
function publishState(){window.__agents=agents;window.__state={agents,missions,evidence,ledger:ledgerRows,security:securityEvents,audit:auditRows,stats:statsData,org:orgs.find(o=>o.id===orgId)||null,orgId};if(window.drawUniverse)drawUniverse()}
async function loadAll(announce){
 checkHealth(false);
 try{
  const meData=await api('/api/me');token=true;me=meData.user;orgs=arr(meData.orgs);$('who').textContent=me.email;
  if(!orgs.find(o=>o.id===orgId))orgId=(orgs[0]||{}).id||'';
  localStorage.setItem('am_org',orgId);
  const orgOpts=orgs.map(o=>'<option value="'+escAttr(o.id)+'" '+(o.id===orgId?'selected':'')+'>'+esc(o.name)+(o.demo?' · DEMO':'')+'</option>').join('');
  $('orgSel').innerHTML=orgOpts;$('orgSel2').innerHTML=orgOpts;
  const org=orgs.find(o=>o.id===orgId);
  $('orgNote').textContent=org?(org.demo?'DEMO workspace: seeded evaluation data, not real activity.':'Real workspace data only. Empty means empty.'):'No organization access.';
  if(org&&org.whiteLabel){$('wlBrand').value=org.whiteLabel.brand||'AETHERMIND NEXUS';$('wlAccent').value=org.whiteLabel.accent||'#d4af6a'}
  if(!orgId)throw new Error('No organization available for this account');
  const [s,a,m,ev,led,sec,lic,au]=await Promise.all([
   api('/api/stats'+q()),api('/api/agents'+q()+'&limit=200'),api('/api/missions'+q()+'&limit=200'),api('/api/evidence'+q()+'&limit=100'),
   api('/api/ledger'+q()+'&limit=200'),api('/api/security'+q()+'&limit=100'),api('/api/licenses'+q()),api('/api/audit'+q()+'&limit=100')]);
  statsData=s.stats;agents=arr(a.agents);missions=arr(m.missions);
  evidence=arr(ev.evidence);evidenceChain=ev.chain;
  ledgerRows=arr(led.ledger);ledgerBalance=led.balance;
  securityEvents=arr(sec.events);licenses=arr(lic.licenses);editions=lic.editions||{};auditRows=arr(au.audit);
  renderStats(org);renderAgentControls();renderAgents();renderMissionControls();renderMissions();renderMarketplace();
  renderExecution();renderProof();renderLedger();renderEconomy();renderSec();renderLicenses();
  renderDerived();renderOnboarding();renderOrg();renderReputation();renderDna();renderAudit();renderAdminState();renderLocalViews();loadAccountStatus();
  publishState();
  if(window.__syncedOrg!==orgId){window.__syncedOrg=orgId;
   ['negotiations','alliances','subscriptions','org','analytics'].forEach(k=>syncOptional(k,false));loadMembers(false);loadIntegrations(false)}
  if(announce)toast('Workspace data loaded');
 }catch(e){if(e.status===401){token=false;publishState();return}toast(e.message);$('orgNote').textContent='Load error: '+e.message}
}
function renderStats(org){
 const st=statsData||{};
 $('stats').innerHTML=[['Agents',st.agents],['Active',st.activeAgents],['Running missions',st.runningMissions],['Completed',st.completedMissions],['Pending approvals',st.pendingApprovals],['Sim settlements',st.settlementsSim],['Security events',st.securityEvents],['Evidence records',st.evidence]]
  .map(([k,v])=>'<div class="card"><div class="small">'+esc(k)+'</div><div class="stat">'+esc(v??'—')+'</div></div>').join('');
 $('hAgents').textContent=st.agents??'—';$('hMissions').textContent=st.runningMissions??'—';
 $('hEvidence').textContent=st.evidence??'—';$('hSecurity').textContent=st.securityEvents??'—';
 $('hNote').textContent=org&&org.demo?'DEMO workspace stats: seeded evaluation data, labelled DEMO.':'Live workspace stats from your data.';
 const stopHtml=st.emergencyStop?'<span class="tag bad">EMERGENCY STOP ACTIVE</span>':'<span class="tag ok">Governance normal</span>';
 $('stopState').innerHTML=stopHtml;$('govStop').innerHTML=stopHtml;
}
function agentName(id){const a=agents.find(x=>x.id===id);return a?a.name:(id?'Unknown agent':'Unassigned')}
function missionTitle(id){const m=missions.find(x=>x.id===id);return m?m.title:(id||'—')}
function fillSelect(id,rows,placeholder,labelFn){
 const el=$(id);if(!el)return;const prev=el.value;
 el.innerHTML=(placeholder!==null?'<option value="">'+esc(placeholder)+'</option>':'')+rows.map(r=>'<option value="'+escAttr(r.id)+'">'+esc(labelFn(r))+'</option>').join('');
 if(rows.some(r=>r.id===prev))el.value=prev;
}
function renderAgentControls(){
 const caps=[...new Set(agents.flatMap(a=>arr(a.capabilities)))].sort();
 const capSel=$('aCapFilter');const prevCap=capSel.value;
 capSel.innerHTML='<option value="">All capabilities</option>'+caps.map(c=>'<option>'+esc(c)+'</option>').join('');capSel.value=prevCap;
 fillSelect('mAgent',agents,'Unassigned',a=>a.name+(a.demo?' · DEMO':''));
 fillSelect('wfAgent',agents,'No specific agent',a=>a.name);
 fillSelect('ngAgent',agents,'Select agent',a=>a.name);
 fillSelect('ngInitiator',agents,'Select initiator',a=>a.name);
 fillSelect('dnaAgent',agents,'Select agent',a=>a.name+(a.demo?' · DEMO':''));
 if(!selectedAgentId&&agents[0])selectedAgentId=agents[0].id;
 if(selectedAgentId)$('dnaAgent').value=selectedAgentId;
 const members=$('alMembers');members.innerHTML=agents.map(a=>'<option value="'+escAttr(a.id)+'">'+esc(a.name)+' · '+esc(a.category)+'</option>').join('');
}
function renderMissionControls(){
 fillSelect('execMission',missions,'Select mission',m=>m.title+' · '+m.status);
 fillSelect('wfMission',missions,'Select mission',m=>m.title+' · '+m.status);
 fillSelect('wfDepMission',missions,'Select dependency mission',m=>m.title+' · '+m.status);
 fillSelect('ngMission',missions,'Select mission',m=>m.title+' · '+m.budget+' SIM-USD');
 fillSelect('dnaMission',missions,'Select mission',m=>m.title);
 fillSelect('fMission',missions,'No mission',m=>m.title);
 if(!selectedMissionId&&missions[0])selectedMissionId=missions[0].id;
 if(selectedMissionId){$('dnaMission').value=selectedMissionId;if(!$('execMission').value)$('execMission').value=selectedMissionId}
 const statuses=[...new Set(missions.map(m=>m.status))].sort();
 const mk=$('mkStatus');const prev=mk.value;
 mk.innerHTML='<option value="">All statuses</option>'+statuses.map(s=>'<option>'+esc(s)+'</option>').join('');mk.value=prev;
}


/* ---------- onboarding / org / derived ---------- */
function renderOnboarding(){
 const steps=[
  ['Sign in',!!me,me?esc(me.email):'Open DEMO or create a workspace','#auth','Access'],
  ['Register an agent',agents.length>0,agents.length?agents.length+' agent(s) in registry':'No agents yet','#agents','Agents'],
  ['Create a mission',missions.length>0,missions.length?missions.length+' mission(s) recorded':'No missions yet','#missions','Missions'],
  ['Run swarm simulation',evidence.some(e=>e.type==='swarm-run'),evidence.some(e=>e.type==='swarm-run')?'Swarm proof recorded':'No swarm-run evidence yet','#swarm','Swarm'],
  ['Generate proof',evidence.length>0,evidence.length?evidence.length+' evidence record(s), chain '+(evidenceChain&&evidenceChain.ok?'valid':'check vault'):'No evidence yet','#proof','Proof'],
  ['Review security',securityEvents.length>0,securityEvents.length?securityEvents.length+' security event(s) recorded':'Run a security scan','#security','Security'],
  ['Confirm license',licenses.length>0,licenses.length?licenses.map(l=>l.edition+' · '+l.status).join(', '):'No license record loaded','#license','License']
 ];
 const done=steps.filter(s=>s[1]).length;
 $('onboardOut').innerHTML='<p><b>'+done+' / '+steps.length+'</b> steps complete in this workspace '+(orgs.find(o=>o.id===orgId&&o.demo)?'<span class="tag">DEMO</span>':'')+'</p>'
  +'<div class="bar" style="height:6px;margin:10px 0 6px"><i style="width:'+Math.round(done/steps.length*100)+'%"></i></div>'
  +steps.map(([title,ok,detail,href,cta])=>'<div class="check"><span class="tag '+(ok?'ok':'')+'">'+(ok?'DONE':'OPEN')+'</span><div style="flex:1"><b>'+esc(title)+'</b><div class="small">'+detail+'</div></div><a class="btn2 small" href="'+href+'">'+esc(cta)+'</a></div>').join('')
  +'<p class="small">'+syncNote('onboarding')+'</p>';
}
function renderOrg(){
 const org=orgs.find(o=>o.id===orgId);
 if(!org){$('orgOut').innerHTML='<div class="state">No organization selected.</div>';return}
 $('orgOut').innerHTML='<dl class="kv">'
  +'<dt>Name</dt><dd><b>'+esc(org.name)+'</b>'+(org.demo?' <span class="tag">DEMO</span>':'')+'</dd>'
  +'<dt>Organization ID</dt><dd class="mono small">'+esc(org.id)+'</dd>'
  +'<dt>Edition</dt><dd>'+esc(org.edition||'—')+'</dd>'
  +'<dt>Emergency stop</dt><dd>'+(statsData&&statsData.emergencyStop?'<span class="tag bad">ACTIVE</span>':'<span class="tag ok">Off</span>')+'</dd>'
  +'<dt>White-label</dt><dd>'+esc(org.whiteLabel?org.whiteLabel.brand:'—')+' · '+esc(org.whiteLabel?org.whiteLabel.accent:'')+'</dd>'
  +'<dt>Created</dt><dd>'+esc(fmtDate(org.createdAt))+'</dd>'
  +'<dt>Your access</dt><dd>'+esc(me?me.email:'—')+' · tenant-scoped server-side</dd></dl>'
  +'<p class="small">Member roster loads from <span class="mono">/api/org/members</span> when normalized mode is on; otherwise nothing is invented. '+(optionalState.org?syncNote('org'):'Press Sync organization to probe <span class="mono">/api/orgs</span>.')+'</p>';
}
function renderDerived(){
 const maxRep=Math.max(1,...agents.map(a=>num(a.reputation)));
 $('intelOut').innerHTML=agents.length?agents.slice().sort((a,b)=>num(b.reputation)-num(a.reputation)).map(a=>'<div class="barRow"><span>'+esc(a.name)+(a.demo?' · DEMO':'')+'</span><span class="bar"><i style="width:'+Math.round(num(a.reputation)/maxRep*100)+'%"></i></span><b>'+esc(a.reputation)+'</b></div>').join(''):'<p class="mut">No agents yet.</p>';
 const stages=['draft','published','matched','accepted','running','submitted','verification','approved','settled'];
 const counts=stages.map(s=>missions.filter(m=>m.status===s).length);const mx=Math.max(1,...counts);
 $('analyticsOut').innerHTML=stages.map((s,i)=>'<div class="barRow"><span style="text-transform:capitalize">'+s+'</span><span class="bar"><i style="width:'+Math.round(counts[i]/mx*100)+'%"></i></span><b>'+counts[i]+'</b></div>').join('')
  +(missions.some(m=>!stages.includes(m.status))?'<p class="small">Branch states: '+esc([...new Set(missions.filter(m=>!stages.includes(m.status)).map(m=>m.status))].join(', '))+'</p>':'');
 const catCounts={};agents.forEach(a=>catCounts[a.category||'general']=(catCounts[a.category||'general']||0)+1);
 const catMx=Math.max(1,...Object.values(catCounts));
 $('analyticsCats').innerHTML=Object.keys(catCounts).length?Object.entries(catCounts).sort((a,b)=>b[1]-a[1]).map(([k,v])=>'<div class="barRow"><span>'+esc(k)+'</span><span class="bar"><i style="width:'+Math.round(v/catMx*100)+'%"></i></span><b>'+v+'</b></div>').join(''):'<p class="mut">No agents yet.</p>';
 const capCounts={};agents.forEach(a=>arr(a.capabilities).forEach(c=>capCounts[c]=(capCounts[c]||0)+1));
 const capMx=Math.max(1,...Object.values(capCounts));
 $('analyticsCaps').innerHTML=Object.keys(capCounts).length?Object.entries(capCounts).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k,v])=>'<div class="barRow"><span>'+esc(k)+'</span><span class="bar"><i style="width:'+Math.round(v/capMx*100)+'%"></i></span><b>'+v+'</b></div>').join(''):'<p class="mut">No capabilities recorded.</p>';
 $('analyticsCounts').innerHTML='<dl class="kv"><dt>Agents</dt><dd>'+agents.length+'</dd><dt>Missions</dt><dd>'+missions.length+'</dd><dt>Evidence</dt><dd>'+evidence.length+'</dd><dt>Ledger lines</dt><dd>'+ledgerRows.length+'</dd><dt>Security events</dt><dd>'+securityEvents.length+'</dd><dt>Audit events</dt><dd>'+auditRows.length+'</dd></dl>';
 $('activityOut').innerHTML=auditRows.length?'<div class="timeline">'+auditRows.slice(-5).reverse().map(x=>'<div class="small">'+esc(x.action)+'<br><span class="mut">'+esc(fmtDate(x.at))+'</span></div>').join('')+'</div>':'No activity yet.';
 renderTrust();
}
function renderTrust(){
 if(!agents.length){$('trustOut').innerHTML='<p class="mut">No agents yet. Register agents and assign missions to build trust edges.</p>';$('trustEdges').innerHTML='<p class="mut">No edges yet.</p>';return}
 const W=900,H=420,cx=W/2,cy=H/2,R=150,pos={};
 agents.forEach((a,i)=>{const t=i/agents.length*Math.PI*2-Math.PI/2;pos[a.id]=[cx+Math.cos(t)*R*1.55,cy+Math.sin(t)*R]});
 let edges='';
 missions.forEach(m=>{const aid=m.assignedAgentId||m.agentId;if(aid&&pos[aid])edges+='<line x1="'+cx+'" y1="'+cy+'" x2="'+pos[aid][0]+'" y2="'+pos[aid][1]+'" stroke="rgba(212,175,106,.55)"/><circle cx="'+(cx+pos[aid][0])/2+'" cy="'+(cy+pos[aid][1])/2+'" r="3" fill="#22d3ee"/>'});
 const nodes=agents.map(a=>'<g><circle cx="'+pos[a.id][0]+'" cy="'+pos[a.id][1]+'" r="'+(10+Math.min(14,num(a.reputation)/8))+'" fill="rgba(10,18,38,.9)" stroke="#d4af6a"/><text x="'+pos[a.id][0]+'" y="'+(pos[a.id][1]+34)+'" fill="#e8ecf4" font-size="12" text-anchor="middle">'+esc(a.name)+(a.demo?' · DEMO':'')+'</text><text x="'+pos[a.id][0]+'" y="'+(pos[a.id][1]+4)+'" fill="#f0d9a8" font-size="11" text-anchor="middle">'+esc(a.reputation)+'</text></g>').join('');
 $('trustOut').innerHTML='<svg id="trustSvg" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Trust graph of '+agents.length+' agents">'+edges+'<circle cx="'+cx+'" cy="'+cy+'" r="30" fill="none" stroke="#22d3ee"/><circle cx="'+cx+'" cy="'+cy+'" r="8" fill="#d4af6a"/><text x="'+cx+'" y="'+(cy+52)+'" fill="#9aa7bd" font-size="11" text-anchor="middle" letter-spacing="3">NEXUS CORE</text>'+nodes+'</svg><p class="small">Gold edges: real mission assignments ('+missions.filter(m=>m.assignedAgentId).length+' assigned of '+missions.length+' missions). Numbers: stored reputation.</p>';
 const assigned=missions.filter(m=>m.assignedAgentId);
 $('trustEdges').innerHTML=assigned.length?assigned.map(m=>'<div class="small" style="padding:7px 0;border-bottom:1px solid var(--line2)"><b>'+esc(agentName(m.assignedAgentId))+'</b> ← '+esc(m.title)+' <span class="tag">'+esc(m.status)+'</span></div>').join(''):'<p class="mut">No mission assignments yet, so no trust edges exist.</p>';
}
/* ---------- agents ---------- */
function filteredAgents(){
 const query=($('aSearch').value||'').toLowerCase(),cap=$('aCapFilter').value,sort=$('aSort').value;
 let rows=agents.filter(a=>(!query||(a.name+' '+(a.description||'')+' '+arr(a.capabilities).join(' ')+' '+a.category).toLowerCase().includes(query))&&(!cap||arr(a.capabilities).includes(cap)));
 rows.sort((a,b)=>sort==='name'?String(a.name).localeCompare(String(b.name)):sort==='completed'?num(b.completed)-num(a.completed):num(b.reputation)-num(a.reputation));
 return rows;
}
function renderAgents(){
 const rows=filteredAgents();
 $('agentList').innerHTML=!token?'<div class="state">Sign in to load the agent registry.</div>'
  :rows.length?'<div class="tableWrap"><table><thead><tr><th>Agent</th><th>Capabilities</th><th>Rep</th><th>Status</th><th></th></tr></thead><tbody>'
   +rows.map(x=>'<tr><td><b>'+esc(x.name)+'</b>'+(x.demo?' <span class="tag">DEMO</span>':'')+'<br><span class="small">'+esc(x.description||'')+'</span></td><td>'+arr(x.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')+'</td><td>'+esc(x.reputation)+'</td><td>'+esc(x.status)+'<br><span class="small">'+esc(x.verification)+'</span></td><td><button class="btn2 small" data-action="openAgent" data-arg0="'+escAttr(x.id)+'">Profile</button></td></tr>').join('')
   +'</tbody></table></div><p class="small">'+rows.length+' of '+agents.length+' agents shown.</p>'
  :'<div class="state">No agents match. Register your first agent or clear the search.</div>';
 if(selectedAgentId&&agents.some(a=>a.id===selectedAgentId))renderAgentProfile(selectedAgentId,false);
}
function agentDetailHtml(a){
 const mine=missions.filter(m=>m.assignedAgentId===a.id);
 return '<dl class="kv"><dt>Category</dt><dd>'+esc(a.category)+'</dd><dt>Status</dt><dd>'+esc(a.status)+'</dd>'
 +'<dt>Verification</dt><dd>'+esc(a.verification)+'</dd><dt>Reputation</dt><dd>'+esc(a.reputation)+'</dd>'
 +'<dt>Completed / failed</dt><dd>'+esc(a.completed??0)+' / '+esc(a.failed??0)+'</dd>'
 +'<dt>Capabilities</dt><dd>'+arr(a.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')+'</dd>'
 +'<dt>Protocols</dt><dd>'+(arr(a.protocols).length?arr(a.protocols).map(esc).join(', '):'—')+'</dd>'
 +'<dt>DNA risk</dt><dd>'+esc(a.dna?a.dna.risk:'—')+' · shadow mode '+(a.dna&&a.dna.shadowMode?'on':'off')+'</dd>'
 +'<dt>Last activity</dt><dd>'+esc(fmtDate(a.lastActivity))+'</dd><dt>Created</dt><dd>'+esc(fmtDate(a.createdAt))+'</dd>'
 +'<dt>Agent ID</dt><dd class="mono small">'+esc(a.id)+'</dd></dl>'
 +'<h4 style="font:700 12px var(--display);letter-spacing:.1em;text-transform:uppercase">Assigned missions ('+mine.length+')</h4>'
 +(mine.length?mine.map(m=>'<div class="small" style="padding:6px 0;border-bottom:1px solid var(--line2)"><b>'+esc(m.title)+'</b> <span class="tag">'+esc(m.status)+'</span> '+esc(m.budget)+' SIM-USD</div>').join(''):'<p class="mut small">No missions assigned to this agent.</p>')
 +'<div class="row" style="margin-top:14px"><button class="btn2 small" data-action="focusAgentInUniverse" data-arg0="'+escAttr(a.id)+'">Focus in Universe</button>'
 +'<button class="btn2 small" data-action="downloadAgent" data-arg0="'+escAttr(a.id)+'">Download profile JSON</button>'
 +'<a class="btn2 small" href="#dna" data-action="selectAgentDna" data-arg0="'+escAttr(a.id)+'">View DNA</a></div>';
}
function renderAgentProfile(id,scroll){
 const a=agents.find(x=>x.id===id);if(!a)return;selectedAgentId=id;
 $('agentProfile').innerHTML='<div class="missionCard"><div class="eyebrow">'+esc(a.category)+(a.demo?' · DEMO':'')+'</div><h4>'+esc(a.name)+'</h4><p class="mut">'+esc(a.description||'')+'</p>'+agentDetailHtml(a)+'</div>';
 if(scroll)$('agentProfile').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function openAgent(id){renderAgentProfile(id,true)}
function focusAgentInUniverse(id){if(window.focusNodeById)focusNodeById(id);location.hash='nexus'}
async function createAgent(){
 if(!token)return toast('Sign in first');
 if(!$('aName').value.trim())return toast('Agent name is required');
 try{const d=await api('/api/agents',{method:'POST',body:{orgId,name:$('aName').value,capabilities:$('aCaps').value,category:$('aCat').value||'general',description:$('aDesc').value,status:$('aStatus').value,risk:$('aRisk').value,protocols:$('aProtocols').value.split(',').map(s=>s.trim()).filter(Boolean)}});
  selectedAgentId=d.agent.id;toast('Agent created');await loadAll()}
 catch(e){toast(e.message)}
}
/* ---------- missions / marketplace / execution ---------- */
function missionCardHtml(m,compact){
 const nexts=FLOW[m.status]||[];
 return '<div class="missionCard"><h4>'+esc(m.title)+(m.demo?' <span class="tag">DEMO</span>':'')+'</h4>'
 +'<span class="tag">'+esc(m.status)+'</span><span class="tag cy">'+esc(m.budget)+' SIM-USD</span>'
 +arr(m.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')
 +'<p class="mut small">'+esc(m.description||'No description recorded.')+'</p>'
 +'<p class="small">Assigned: <b>'+esc(agentName(m.assignedAgentId))+'</b>'+(m.deadline?' · Deadline '+esc(m.deadline):'')+' · Created '+esc(fmtDate(m.createdAt))+'</p>'
 +'<div class="row">'
 +nexts.map(to=>'<button class="btn2 small" data-action="transition" data-arg0="'+escAttr(m.id)+'" data-arg1="'+escAttr(to)+'">Move to '+esc(to)+'</button>').join('')
 +'<button class="btn2 small" data-action="swarm" data-arg0="'+escAttr(m.id)+'">Run swarm sim</button>'
 +'<button class="btn2 small" data-action="openMission" data-arg0="'+escAttr(m.id)+'">Details</button>'
 +(compact?'<button class="btn2 small" data-action="negotiateFor" data-arg0="'+escAttr(m.id)+'">Negotiate</button>':'')
 +'</div></div>';
}
function renderMissions(){
 $('missionList').innerHTML=!token?'<div class="state">Sign in to load missions.</div>'
  :missions.length?'<div class="grid wide" style="border:0;background:none;gap:12px">'+missions.map(m=>missionCardHtml(m,false)).join('')+'</div>'
  :'<div class="state">No missions yet. Create a draft to begin the lifecycle.</div>';
 if(selectedMissionId&&missions.some(m=>m.id===selectedMissionId))renderMissionDetail(selectedMissionId,false);
}
function renderMarketplace(){
 const query=($('mkSearch').value||'').toLowerCase(),status=$('mkStatus').value,sort=$('mkSort').value;
 let rows=missions.filter(m=>(!query||(m.title+' '+(m.description||'')+' '+arr(m.capabilities).join(' ')).toLowerCase().includes(query))&&(!status||m.status===status));
 rows.sort((a,b)=>sort==='budget-desc'?num(b.budget)-num(a.budget):sort==='budget-asc'?num(a.budget)-num(b.budget):sort==='title'?String(a.title).localeCompare(String(b.title)):String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
 $('marketOut').innerHTML=!token?'<div class="state">Sign in to load marketplace missions.</div>'
  :rows.length?'<div class="grid wide" style="border:0;background:none;gap:12px">'+rows.map(m=>missionCardHtml(m,true)).join('')+'</div><p class="small">'+rows.length+' of '+missions.length+' missions shown. Budgets are SIM-USD.</p>'
  :'<div class="state">No missions match this filter. Create one in Mission Control.</div>';
}
function missionDetailHtml(m){
 const related=evidence.filter(e=>JSON.stringify(e.payload||e).includes(m.id));
 return '<dl class="kv"><dt>Status</dt><dd><span class="tag">'+esc(m.status)+'</span></dd><dt>Budget</dt><dd>'+esc(m.budget)+' '+esc(m.currency||'SIM-USD')+' (simulation)</dd>'
 +'<dt>Assigned agent</dt><dd>'+esc(agentName(m.assignedAgentId))+'</dd><dt>Capabilities</dt><dd>'+arr(m.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')+'</dd>'
 +'<dt>Deadline</dt><dd>'+esc(m.deadline||'—')+'</dd><dt>Created</dt><dd>'+esc(fmtDate(m.createdAt))+'</dd><dt>Mission ID</dt><dd class="mono small">'+esc(m.id)+'</dd></dl>'
 +'<h4 style="font:700 12px var(--display);letter-spacing:.1em;text-transform:uppercase">History</h4>'
 +(arr(m.history).length?'<div class="timeline">'+m.history.map(h=>'<div class="small"><b>'+esc(h.status)+'</b> · '+esc(fmtDate(h.at))+(h.note?' · '+esc(h.note):'')+'</div>').join('')+'</div>':'<p class="mut small">No history recorded.</p>')
 +'<h4 style="font:700 12px var(--display);letter-spacing:.1em;text-transform:uppercase">Related proof ('+related.length+')</h4>'
 +(related.length?related.map(e=>'<div class="small mono">'+esc(e.type)+' · '+esc(String(e.hash||'').slice(0,24))+'… · '+esc(fmtDate(e.at))+'</div>').join(''):'<p class="mut small">No evidence payload references this mission yet.</p>')
 +'<div class="row" style="margin-top:14px"><button class="btn2 small" data-action="swarm" data-arg0="'+escAttr(m.id)+'">Run swarm sim</button>'
 +'<button class="btn2 small" data-action="negotiateFor" data-arg0="'+escAttr(m.id)+'">Negotiate</button>'
 +'<button class="btn2 small" data-action="galaxyFocus" data-arg0="'+escAttr(m.id)+'">Focus in Galaxy</button>'
 +'<button class="btn2 small" data-action="downloadMission" data-arg0="'+escAttr(m.id)+'">Download mission JSON</button></div>';
}
function renderMissionDetail(id,scroll){
 const m=missions.find(x=>x.id===id);if(!m)return;selectedMissionId=id;
 $('missionDetail').innerHTML='<div class="missionCard"><div class="eyebrow">Mission details</div><h4>'+esc(m.title)+(m.demo?' · DEMO':'')+'</h4><p class="mut">'+esc(m.description||'')+'</p>'+missionDetailHtml(m)+'</div>';
 if(scroll)$('missionDetail').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function openMission(id){if(!id)return toast('Select a mission first');renderMissionDetail(id,true);$('execMission').value=id;renderExecution()}
function renderExecution(){
 const id=$('execMission').value||selectedMissionId;const m=missions.find(x=>x.id===id);
 if(!m){$('execOut').innerHTML='<div class="state">Select a mission to see execution state.</div>';return}
 selectedMissionId=m.id;
 $('execOut').innerHTML='<p><b>'+esc(m.title)+'</b> <span class="tag">'+esc(m.status)+'</span> <span class="tag cy">'+esc(m.budget)+' SIM-USD</span></p>'
 +'<p class="small">Assigned: '+esc(agentName(m.assignedAgentId))+' · Next allowed: '+esc((FLOW[m.status]||[]).join(', ')||'none (terminal)')+'</p>'
 +(arr(m.history).length?'<div class="timeline">'+m.history.map(h=>'<div class="small"><b>'+esc(h.status)+'</b> · '+esc(fmtDate(h.at))+'</div>').join('')+'</div>':'<p class="mut small">No transitions yet.</p>');
}
async function createMission(){
 if(!token)return toast('Sign in first');
 if(!$('mTitle').value.trim())return toast('Mission title is required');
 try{const d=await api('/api/missions',{method:'POST',body:{orgId,title:$('mTitle').value,description:$('mDesc').value,capabilities:$('mCaps').value,budget:$('mBudget').value,deadline:$('mDeadline').value||null,assignedAgentId:$('mAgent').value||null}});
  selectedMissionId=d.mission.id;toast('Mission draft created');await loadAll()}
 catch(e){toast(e.message)}
}
async function transition(id,to){
 try{await api('/api/missions/transition',{method:'POST',body:{orgId,missionId:id,to}});toast('Mission '+to);await loadAll()}
 catch(e){toast(e.message)}
}
async function swarm(id){
 if(!id)return toast('Select a mission first');
 $('swarmOut').innerHTML='<span class="spinner" aria-hidden="true"></span>Running deterministic swarm simulation…';
 try{const d=await api('/api/swarm/run',{method:'POST',body:{orgId,missionId:id}});
  $('swarmOut').innerHTML='<b>'+esc(d.workflow.label)+'</b><p class="small">Workflow '+esc(d.workflow.id)+' · '+esc(d.workflow.status)+' · '+esc(fmtDate(d.workflow.createdAt))+'</p>'
   +arr(d.workflow.steps).map(s=>'<div class="stepRow"><span class="tag">'+esc(s.role)+'</span><span class="small" style="flex:1">'+esc(s.output)+'</span><span class="tag ok">'+esc(s.status)+'</span></div>').join('');
  toast('Swarm simulation complete');await loadAll();
  $('swarm').scrollIntoView({behavior:'smooth'});
 }catch(e){$('swarmOut').innerHTML='<div class="state err">Swarm failed: '+esc(e.message)+'</div>';toast(e.message)}
}
function negotiateFor(missionId){
 $('ngMission').value=missionId;const m=missions.find(x=>x.id===missionId);
 if(m){$('ngAmount').value=m.budget;if(m.assignedAgentId)$('ngAgent').value=m.assignedAgentId}
 location.hash='negotiation';toast('Negotiation prefilled for '+missionTitle(missionId));
}


/* ---------- workflow builder ---------- */
let wfSteps=[];
function normalizeWorkflow(w){return{id:w.id||('wf_'+Date.now()),name:w.name||w.title||'Untitled workflow',missionId:w.missionId||'',steps:arr(w.steps).map(s=>({role:s.role||'researcher',agentId:s.agentId||'',task:s.task||s.output||'',dependsOn:s.dependsOn??null})),createdAt:w.createdAt||new Date().toISOString(),source:w.source||'server'}}
function wfAddStep(){
 const task=$('wfTask').value.trim();if(!task)return toast('Step task is required');
 const dep=$('wfDep').value?Number($('wfDep').value):null;
 if(dep!==null&&(dep<1||dep>wfSteps.length))return toast('Dependency must reference an existing step number');
 wfSteps.push({role:$('wfRole').value,agentId:$('wfAgent').value,task,dependsOn:dep});
 $('wfTask').value='';$('wfDep').value='';renderWfSteps();
}
function wfMove(i,dir){const j=i+dir;if(j<0||j>=wfSteps.length)return;[wfSteps[i],wfSteps[j]]=[wfSteps[j],wfSteps[i]];renderWfSteps()}
function wfRemove(i){wfSteps.splice(i,1);renderWfSteps()}
function wfClear(){wfSteps=[];$('wfName').value='';renderWfSteps();$('wfMsg').textContent='Builder cleared.'}
function wfValidate(announce){
 const problems=[];
 if(!wfSteps.length)problems.push('Add at least one step.');
 wfSteps.forEach((s,i)=>{if(s.dependsOn!==null&&s.dependsOn!==undefined){if(s.dependsOn<1||s.dependsOn>wfSteps.length)problems.push('Step '+(i+1)+' depends on missing step '+s.dependsOn+'.');if(s.dependsOn===i+1)problems.push('Step '+(i+1)+' depends on itself.')}});
 // cycle check on dependency edges (step -> dependsOn)
 const state=new Array(wfSteps.length).fill(0);let cycle=false;
 const visit=i=>{if(state[i]===1){cycle=true;return}if(state[i]===2)return;state[i]=1;const d=wfSteps[i].dependsOn;if(d)visit(d-1);state[i]=2};
 wfSteps.forEach((_,i)=>visit(i));
 if(cycle)problems.push('Dependency cycle detected.');
 if(announce)$('wfMsg').innerHTML=problems.length?'<span class="tag bad">INVALID</span> '+esc(problems.join(' ')):'<span class="tag ok">VALID DAG</span> '+wfSteps.length+' step(s), no cycles.';
 return problems;
}
function renderWfSteps(){
 $('wfSteps').innerHTML=wfSteps.length?wfSteps.map((s,i)=>'<div class="stepRow"><span class="tag">#'+(i+1)+'</span><span class="tag cy">'+esc(s.role)+'</span><span style="flex:1"><b>'+esc(s.task)+'</b><br><span class="small">'+(s.agentId?esc(agentName(s.agentId)):'Any agent')+(s.dependsOn?' · depends on #'+s.dependsOn:' · entry step')+'</span></span>'
  +'<button class="btn2 small" data-action="wfMove" data-arg0="'+i+'" data-arg1="-1" aria-label="Move step '+(i+1)+' up">↑</button><button class="btn2 small" data-action="wfMove" data-arg0="'+i+'" data-arg1="1" aria-label="Move step '+(i+1)+' down">↓</button><button class="btn2 small" data-action="wfRemove" data-arg0="'+i+'">Remove</button></div>').join('')
  :'<div class="state">No steps yet. Add a planner step to begin.</div>';
 renderSavedWorkflows();
}
function renderSavedWorkflows(){
 const rows=localStore.get('workflows');
 $('wfSaved').innerHTML=rows.length?rows.map((w,i)=>'<div class="stepRow"><span style="flex:1"><b>'+esc(w.name)+'</b> '+localTag('workflows')+'<br><span class="small">'+arr(w.steps).length+' step(s) · '+esc(fmtDate(w.createdAt))+(w.missionId?' · '+esc(missionTitle(w.missionId)):'')+'</span></span>'
  +'<button class="btn2 small" data-action="wfLoad" data-arg0="'+i+'">Load</button><button class="btn2 small" data-action="wfDelete" data-arg0="'+i+'">Delete</button></div>').join('')
  :'<div class="state">No saved workflows in this browser yet. '+syncNote('workflows')+'</div>';
}
function wfLoad(i){const w=localStore.get('workflows')[i];if(!w)return;$('wfName').value=w.name;wfSteps=arr(w.steps).map(s=>({...s}));if(w.missionId)$('wfMission').value=w.missionId;renderWfSteps();toast('Workflow loaded')}
function wfDelete(i){const rows=localStore.get('workflows');rows.splice(i,1);localStore.set('workflows',rows);renderSavedWorkflows();toast('Workflow deleted locally')}
async function wfSave(){
 if(wfValidate(true).length)return;
 const wf={id:'wf_'+Date.now().toString(36),name:$('wfName').value.trim()||'Untitled workflow',missionId:$('wfMission').value,steps:wfSteps.map(s=>({...s})),createdAt:new Date().toISOString()};
 localStore.push('workflows',{...wf,source:'local'});
 $('wfMsg').innerHTML='<span class="tag local">LOCAL ONLY</span> Step design saved in this browser. Server stores mission dependencies (below), not step designs.';
 renderSavedWorkflows();
}
async function wfRun(){
 if(wfValidate(true).length)return;
 const missionId=$('wfMission').value;if(!missionId)return toast('Select a mission to execute against');
 $('wfMsg').innerHTML='<span class="spinner" aria-hidden="true"></span>Executing workflow design against mission via swarm simulation…';
 await swarm(missionId);
 $('wfMsg').innerHTML='<span class="tag">SIMULATION</span> Execution used the server swarm simulation for mission '+esc(missionTitle(missionId))+'. Your '+wfSteps.length+' designed step(s) are the plan; server steps are shown in Swarm Laboratory.';
}
async function wfAddDependency(){
 const missionId=$('wfMission').value,dependsOnMissionId=$('wfDepMission').value;
 if(!missionId||!dependsOnMissionId)return toast('Select both missions');
 if(missionId===dependsOnMissionId)return toast('A mission cannot depend on itself');
 try{await api('/api/workflows/dependencies'+q(),{method:'POST',body:{orgId,missionId,dependsOnMissionId}});
  $('wfMsg').innerHTML='<span class="tag ok">SERVER</span> Dependency recorded: '+esc(missionTitle(missionId))+' depends on '+esc(missionTitle(dependsOnMissionId))+'.';
  toast('Mission dependency recorded')}
 catch(e){$('wfMsg').innerHTML='<span class="tag local">LOCAL ONLY</span> Dependency endpoint unavailable ('+esc(e.message)+'). Nothing was recorded on the server.';toast(e.message)}
}
/* ---------- negotiation ---------- */
async function ngCreate(){
 const missionId=$('ngMission').value,agentId=$('ngAgent').value,amount=num($('ngAmount').value);
 if(!missionId||!agentId)return toast('Select a mission and an agent');
 if(!(amount>=0))return toast('Offer must be zero or more SIM-USD');
 const initiatorAgentId=$('ngInitiator').value||(agents.find(a=>a.id!==agentId)||{}).id;
 if(!initiatorAgentId||initiatorAgentId===agentId)return toast('Initiator and counterparty agents must differ');
 const thread={id:'ng_'+Date.now().toString(36),missionId,agentId,initiatorAgentId,currency:'SIM-USD',status:'open',createdAt:new Date().toISOString(),
  topic:'Mission terms: '+missionTitle(missionId),
  offers:[{amount,terms:$('ngTerms').value,by:me?me.email:'you',at:new Date().toISOString(),kind:'offer'}]};
 const res=token?await optionalWrite('negotiations',{missionId,initiatorAgentId,counterpartyAgentId:agentId,
  topic:thread.topic,proposedAmount:amount,terms:{note:$('ngTerms').value}}):{server:false};
 if(res.server&&res.data&&res.data.negotiation){localStore.push('negotiations',normalizeNegotiation(res.data.negotiation))}
 else localStore.push('negotiations',{...thread,source:'local'});
 $('ngMsg').innerHTML=res.server?'<span class="tag ok">SERVER</span> Offer sent.':'<span class="tag local">LOCAL ONLY</span> Negotiation endpoint unavailable; thread kept in this browser.';
 renderNegotiations();
}
function ngAct(id,action){
 const rows=localStore.get('negotiations');const t=rows.find(x=>x.id===id);if(!t)return;
 if(action==='accept'){t.status='accepted';t.offers.push({amount:t.offers[t.offers.length-1].amount,terms:'Accepted',by:me?me.email:'you',at:new Date().toISOString(),kind:'accept'})}
 if(action==='reject'){t.status='rejected';t.offers.push({amount:t.offers[t.offers.length-1].amount,terms:'Rejected',by:me?me.email:'you',at:new Date().toISOString(),kind:'reject'})}
 if(action==='counter'){
  const input=$('ngCounter-'+id);const amount=num(input&&input.value);
  if(!(amount>=0)||!input.value)return toast('Enter a counter amount');
  t.status='countered';t.offers.push({amount,terms:'Counter-offer',by:me?me.email:'you',at:new Date().toISOString(),kind:'counter'});
 }
 localStore.set('negotiations',rows);renderNegotiations();
 toast('Negotiation '+action+' recorded '+(t.source==='server'?'':'locally'));
 if(token&&t.source==='server'){
  api('/api/negotiations/'+encodeURIComponent(id)+'/'+action+q(),{method:'POST',
   body:{orgId,proposedAmount:action==='counter'?num(($('ngCounter-'+id)||{}).value):undefined}})
   .then(()=>syncOptional('negotiations',false)).catch(e=>toast('Server negotiation action failed: '+e.message));
 }
}
function renderNegotiations(){
 const rows=localStore.get('negotiations');
 $('ngOut').innerHTML=rows.length?rows.map(t=>'<div class="missionCard" style="margin-bottom:12px"><h4>'+esc(missionTitle(t.missionId))+'</h4>'
  +'<span class="tag">'+esc(t.status)+'</span> '+localTag('negotiations')+' <span class="small">with '+esc(agentName(t.agentId))+' · SIM-USD simulation</span>'
  +arr(t.offers).map(o=>'<div class="small" style="padding:6px 0;border-bottom:1px solid var(--line2)"><b>'+esc(o.kind)+'</b> · '+esc(o.amount)+' SIM-USD · '+esc(o.by)+' · '+esc(fmtDate(o.at))+(o.terms?'<br>'+esc(o.terms):'')+'</div>').join('')
  +(t.status==='open'||t.status==='countered'?'<div class="row" style="margin-top:10px"><input id="ngCounter-'+escAttr(t.id)+'" type="number" min="0" placeholder="Counter SIM-USD" aria-label="Counter amount"><button class="btn2 small" data-action="ngAct" data-arg0="'+escAttr(t.id)+'" data-arg1="counter">Counter</button><button class="btn small" data-action="ngAct" data-arg0="'+escAttr(t.id)+'" data-arg1="accept">Accept</button><button class="btn2 small" data-action="ngAct" data-arg0="'+escAttr(t.id)+'" data-arg1="reject">Reject</button></div>':'')
  +'</div>').join('')
  :'<div class="state">No negotiation threads yet. Use Negotiate on a marketplace mission, or send an offer here. '+syncNote('negotiations')+'</div>';
}
/* ---------- alliances ---------- */
async function alCreate(){
 const name=$('alName').value.trim();if(!name)return toast('Alliance name is required');
 const members=[...$('alMembers').selectedOptions].map(o=>o.value);
 if(members.length<2)return toast('Select at least two member agents');
 const alliance={id:'al_'+Date.now().toString(36),name,purpose:$('alPurpose').value,memberIds:members,createdAt:new Date().toISOString()};
 let res={server:false};
 if(token){
  // Server alliances are agent pairs; create a star of pair alliances from member 1.
  let okCount=0;
  for(const other of members.slice(1)){
   const r=await optionalWrite('alliances',{name,agentAId:members[0],agentBId:other,terms:{purpose:alliance.purpose}});
   if(r.server){okCount++;if(r.data&&r.data.alliance)localStore.push('alliances',normalizeAlliance(r.data.alliance))}
  }
  res={server:okCount>0};
 }
 if(!res.server)localStore.push('alliances',{...alliance,source:'local'});
 $('alMsg').innerHTML=res.server?'<span class="tag ok">SERVER</span> Alliance created.':'<span class="tag local">LOCAL ONLY</span> Alliance endpoint unavailable; saved in this browser.';
 renderAlliances();
}
function alDelete(id){
 const row=localStore.get('alliances').find(a=>a.id===id);
 localStore.set('alliances',localStore.get('alliances').filter(a=>a.id!==id));renderAlliances();
 if(token&&row&&row.source==='server'){
  api('/api/alliances/'+encodeURIComponent(id)+'/end'+q(),{method:'POST',body:{orgId}})
   .then(()=>toast('Alliance ended on server')).catch(e=>toast('Server alliance end failed: '+e.message));
 }else toast('Alliance removed locally');
}
function renderAlliances(){
 const rows=localStore.get('alliances');
 $('alOut').innerHTML=rows.length?'<div class="grid wide" style="border:0;background:none;gap:12px">'+rows.map(a=>'<div class="missionCard"><h4>'+esc(a.name)+'</h4>'+localTag('alliances')
  +'<p class="mut small">'+esc(a.purpose||'No purpose recorded.')+'</p>'
  +'<p class="small">Members ('+arr(a.memberIds).length+'): '+arr(a.memberIds).map(id=>esc(agentName(id))).join(', ')+'</p>'
  +'<p class="small">Combined reputation (stored values): '+arr(a.memberIds).reduce((s,id)=>{const ag=agents.find(x=>x.id===id);return s+(ag?num(ag.reputation):0)},0)+'</p>'
  +'<div class="row"><button class="btn2 small" data-action="modeHash" data-arg0="swarm" data-arg1="nexus">View in Swarm Lab</button><button class="btn2 small" data-action="alDelete" data-arg0="'+escAttr(a.id)+'">Delete</button></div></div>').join('')+'</div>'
  :'<div class="state">No alliances yet. Select two or more real agents to form one. '+syncNote('alliances')+'</div>';
}
/* ---------- DNA ---------- */
async function sha256Hex(text){
 try{const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('')}
 catch(e){let h=0;for(const c of text)h=(h*31+c.charCodeAt(0))>>>0;return 'fallback-'+h.toString(16)}
}
function helixHtml(seedText){
 const bars=[];let x=0;for(const c of seedText)x=(x*33+c.charCodeAt(0))>>>0;
 for(let i=0;i<36;i++){x=(x*1103515245+12345)>>>0;bars.push(10+(x%64))}
 return '<div class="dnaHelix" aria-hidden="true">'+bars.map(h=>'<i style="height:'+h+'px"></i>').join('')+'</div>';
}
let dnaCache={};
async function renderDna(){
 const a=agents.find(x=>x.id===$('dnaAgent').value)||agents.find(x=>x.id===selectedAgentId);
 const m=missions.find(x=>x.id===$('dnaMission').value)||missions.find(x=>x.id===selectedMissionId);
 if(a){selectedAgentId=a.id;$('dnaAgent').value=a.id;
  const canonical=JSON.stringify({name:a.name,category:a.category,capabilities:arr(a.capabilities).slice().sort(),protocols:arr(a.protocols),risk:a.dna?a.dna.risk:null,verification:a.verification});
  const hash=await sha256Hex(canonical);dnaCache.agent={id:a.id,canonical:JSON.parse(canonical),sha256:hash};
  $('dnaAgentOut').innerHTML='<b>'+esc(a.name)+'</b>'+(a.demo?' <span class="tag">DEMO</span>':'')+helixHtml(canonical)
   +'<dl class="kv"><dt>Fingerprint</dt><dd class="mono small">'+esc(hash)+'</dd><dt>Capabilities</dt><dd>'+arr(a.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')+'</dd>'
   +'<dt>Risk / shadow</dt><dd>'+esc(a.dna?a.dna.risk:'—')+' / '+(a.dna&&a.dna.shadowMode?'on':'off')+'</dd><dt>Verification</dt><dd>'+esc(a.verification)+'</dd></dl>';
 }else $('dnaAgentOut').innerHTML='<div class="state">Sign in and select an agent.</div>';
 if(m){selectedMissionId=m.id;$('dnaMission').value=m.id;
  const canonical=JSON.stringify({title:m.title,capabilities:arr(m.capabilities).slice().sort(),budget:m.budget,currency:m.currency||'SIM-USD',assignedAgentId:m.assignedAgentId||null,deadline:m.deadline||null});
  const hash=await sha256Hex(canonical);dnaCache.mission={id:m.id,canonical:JSON.parse(canonical),sha256:hash};
  $('dnaMissionOut').innerHTML='<b>'+esc(m.title)+'</b>'+(m.demo?' <span class="tag">DEMO</span>':'')+helixHtml(canonical)
   +'<dl class="kv"><dt>Fingerprint</dt><dd class="mono small">'+esc(hash)+'</dd><dt>Requirements</dt><dd>'+arr(m.capabilities).map(c=>'<span class="tag">'+esc(c)+'</span>').join('')+'</dd>'
   +'<dt>Budget</dt><dd>'+esc(m.budget)+' SIM-USD</dd><dt>Status</dt><dd>'+esc(m.status)+'</dd></dl>';
 }else $('dnaMissionOut').innerHTML='<div class="state">Sign in and select a mission.</div>';
}
function downloadDna(){downloadJson('aethermind-dna.json',{generatedAt:new Date().toISOString(),note:'SHA-256 fingerprints computed in browser from record fields',...dnaCache});$('dnaMsg').textContent='DNA JSON downloaded.'}
/* ---------- reputation ---------- */
function renderReputation(){
 const query=($('repSearch').value||'').toLowerCase(),filter=$('repFilter').value;
 const rows=agents.filter(a=>(!query||a.name.toLowerCase().includes(query))&&(!filter||a.verification===filter)).slice().sort((a,b)=>num(b.reputation)-num(a.reputation));
 $('repOut').innerHTML=!token?'<div class="state">Sign in to load reputation records.</div>'
  :rows.length?'<div class="tableWrap"><table><thead><tr><th>#</th><th>Agent</th><th>Reputation</th><th>Completed</th><th>Failed</th><th>Verification</th><th>Last activity</th></tr></thead><tbody>'
   +rows.map((a,i)=>'<tr><td>'+(i+1)+'</td><td><b>'+esc(a.name)+'</b>'+(a.demo?' <span class="tag">DEMO</span>':'')+'</td><td>'+esc(a.reputation)+'</td><td>'+esc(a.completed??0)+'</td><td>'+esc(a.failed??0)+'</td><td>'+esc(a.verification)+'</td><td>'+esc(fmtDate(a.lastActivity))+'</td></tr>').join('')
   +'</tbody></table></div>'
  :'<div class="state">No agents match this reputation filter.</div>';
}
/* ---------- proof / economy / ledger ---------- */
function renderProof(){
 const query=($('proofSearch').value||'').toLowerCase();
 const rows=evidence.filter(e=>!query||JSON.stringify(e).toLowerCase().includes(query)).slice().reverse();
 $('proofOut').innerHTML=!token?'<div class="state">Hash-chained evidence loads after sign-in.</div>'
  :'<p>Chain valid: <b>'+esc(evidenceChain?evidenceChain.ok:'—')+'</b> · '+esc(evidenceChain?evidenceChain.count:evidence.length)+' records</p>'
   +(rows.length?rows.slice(0,50).map(e=>'<div class="small" style="padding:7px 0;border-bottom:1px solid var(--line2)"><b>'+esc(e.type)+'</b> · <span class="mono">'+esc(String(e.hash||'').slice(0,24))+'…</span> · prev <span class="mono">'+esc(String(e.prevHash||e.prev||'').slice(0,16))+'…</span> · '+esc(fmtDate(e.at))+'</div>').join('')
    :'<div class="state">No evidence records match.</div>');
}
async function downloadProof(){
 if(token){
  try{const report=await api('/api/evidence/report'+q());
   downloadJson('aethermind-evidence-report.json',report);
   $('proofMsg').textContent='Server evidence report downloaded ('+(report.count??evidence.length)+' records).';return}
  catch(e){/* fall through to local bundle */}
 }
 downloadJson('aethermind-proof.json',{exportedAt:new Date().toISOString(),orgId,chain:evidenceChain,evidence});
 $('proofMsg').textContent='Proof bundle downloaded from loaded records ('+evidence.length+' records).';
}
async function copyProofSummary(){
 const text='AETHERMIND proof chain · org '+orgId+' · valid '+(evidenceChain?evidenceChain.ok:'unknown')+' · records '+(evidenceChain?evidenceChain.count:evidence.length)+' · head '+(evidence.length?evidence[evidence.length-1].hash:'none');
 try{await navigator.clipboard.writeText(text);$('proofMsg').textContent='Chain summary copied.'}catch(e){$('proofMsg').textContent=text}
}
function renderEconomy(){
 const budgetTotal=missions.reduce((s,m)=>s+num(m.budget),0);
 const settled=missions.filter(m=>m.status==='settled').length;
 $('econStats').innerHTML=[
  ['Mission budgets (SIM-USD)',budgetTotal],['Settled missions',settled],
  ['Ledger debit',ledgerBalance?ledgerBalance.debit:'—'],['Ledger credit',ledgerBalance?ledgerBalance.credit:'—'],
  ['Balanced',ledgerBalance?String(ledgerBalance.balanced):'—'],['Ledger lines',ledgerRows.length]
 ].map(([k,v])=>'<div class="card"><div class="small">'+esc(k)+'</div><div class="stat" style="font-size:28px">'+esc(v)+'</div></div>').join('');
 const mx=Math.max(1,...missions.map(m=>num(m.budget)));
 $('econOut').innerHTML=missions.length?missions.slice().sort((a,b)=>num(b.budget)-num(a.budget)).map(m=>'<div class="barRow"><span>'+esc(m.title)+'</span><span class="bar"><i style="width:'+Math.round(num(m.budget)/mx*100)+'%"></i></span><b>'+esc(m.budget)+'</b></div>').join('')+'<p class="small">SIM-USD simulation budgets only. No real funds.</p>'
  :'<div class="state">No missions, so no budget exposure.</div>';
}
function renderLedger(){
 const accounts=[...new Set(ledgerRows.map(l=>l.account))].sort();
 const sel=$('ledAccount');const prev=sel.value;
 sel.innerHTML='<option value="">All accounts</option>'+accounts.map(a=>'<option>'+esc(a)+'</option>').join('');sel.value=prev;
 const query=($('ledSearch').value||'').toLowerCase(),account=sel.value;
 const rows=ledgerRows.filter(l=>(!account||l.account===account)&&(!query||JSON.stringify(l).toLowerCase().includes(query))).slice().reverse();
 $('ledgerOut').innerHTML=!token?'<div class="state">Ledger loads after sign-in.</div>'
  :'<p>Balanced: <b>'+esc(ledgerBalance?ledgerBalance.balanced:'—')+'</b> · Debit '+esc(ledgerBalance?ledgerBalance.debit:'—')+' · Credit '+esc(ledgerBalance?ledgerBalance.credit:'—')+' SIM-USD · SIMULATION</p>'
   +(rows.length?'<div class="tableWrap"><table><thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Memo</th><th>Transaction</th><th>At</th></tr></thead><tbody>'
    +rows.slice(0,100).map(l=>'<tr><td>'+esc(l.account)+'</td><td>'+esc(l.debit)+'</td><td>'+esc(l.credit)+'</td><td>'+esc(l.memo||'')+'</td><td class="mono small">'+esc(l.tx||l.id||'')+'</td><td>'+esc(fmtDate(l.at))+'</td></tr>').join('')
    +'</tbody></table></div><p class="small">'+rows.length+' of '+ledgerRows.length+' lines shown.</p>'
    :'<div class="state">No simulation entries match.</div>');
}
async function ledger(){
 if(!token)return toast('Sign in first');
 try{await api('/api/ledger',{method:'POST',body:{orgId,amount:$('fAmt').value,memo:$('fMemo').value,missionId:$('fMission').value||undefined}});
  toast('Simulation entry recorded');await loadAll()}
 catch(e){toast(e.message)}
}
function downloadLedger(){
 const head='id,tx,account,debit,credit,currency,missionId,memo,kind,at';
 const lines=ledgerRows.map(l=>[l.id,l.tx,l.account,l.debit,l.credit,l.currency||'SIM-USD',l.missionId||'',l.memo||'',l.kind||'',l.at||''].map(csvCell).join(','));
 downloadText('aethermind-ledger.csv',[head,...lines].join('\n'),'text/csv');toast('Ledger CSV downloaded');
}
function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}
/* ---------- security / governance ---------- */
function renderSec(events){
 if(events)securityEvents=events;
 const filter=$('secFilter')?$('secFilter').value:'',query=($('secSearch')?$('secSearch').value:'').toLowerCase();
 const rows=securityEvents.filter(e=>(!filter||e.severity===filter)&&(!query||JSON.stringify(e).toLowerCase().includes(query))).slice().reverse();
 $('secOut').innerHTML=!token?'<div class="state">Security events load after sign-in.</div>'
  :rows.length?rows.slice(0,50).map(e=>'<div class="small" style="padding:7px 0;border-bottom:1px solid var(--line2)"><span class="tag '+(e.severity==='high'||e.severity==='critical'?'bad':e.severity==='medium'?'local':'')+'">'+esc(e.severity)+'</span> <b>'+esc(e.rule)+'</b> · '+esc(e.evidence)+' · '+esc(fmtDate(e.at))+'</div>').join('')
  :'<div class="state">No security events match. Run a scan.</div>';
}
async function scan(){
 if(!token)return toast('Sign in first');
 try{const d=await api('/api/security/scan',{method:'POST',body:{orgId}});renderSec(d.events);toast(d.events.length+' events found');await loadAll()}
 catch(e){toast(e.message)}
}
async function stop(on){
 if(!token)return toast('Sign in first');
 if(on&&!confirm('Activate emergency stop? Missions, execution and settlement will be blocked.'))return;
 try{await api('/api/emergency-stop',{method:'POST',body:{orgId,on}});toast(on?'Emergency stop active':'Stop released');await loadAll()}
 catch(e){toast(e.message)}
}
async function govCreate(){
 const title=$('govTitle').value.trim();if(!title)return toast('Proposal title is required');
 const proposal={id:'gov_'+Date.now().toString(36),title,body:$('govBody').value,status:'open',votes:{for:0,against:0},voters:{},createdBy:me?me.email:'you',createdAt:new Date().toISOString()};
 const res=token?await optionalWrite('governance',proposal):{server:false};
 localStore.push('proposals',{...proposal,source:res.server?'server':'local'});
 $('govMsg').innerHTML=res.server?'<span class="tag ok">SERVER</span> Proposal submitted.':'<span class="tag local">LOCAL ONLY</span> Governance endpoint unavailable; proposal kept in this browser.';
 $('govTitle').value='';$('govBody').value='';renderGovernance();
}
function govVote(id,side){
 const rows=localStore.get('proposals');const p=rows.find(x=>x.id===id);if(!p)return;
 const voter=me?me.email:'you';p.voters=p.voters||{};p.votes=p.votes||{for:0,against:0};
 const prev=p.voters[voter];
 if(prev===side)return toast('You already voted '+side);
 if(prev)p.votes[prev]=Math.max(0,(p.votes[prev]||0)-1);
 p.voters[voter]=side;p.votes[side]=(p.votes[side]||0)+1;
 localStore.set('proposals',rows);renderGovernance();toast('Vote recorded locally');
 if(token)optionalWrite('governance',{id,action:'vote',side});
}
function govClose(id){
 const rows=localStore.get('proposals');const p=rows.find(x=>x.id===id);if(!p)return;
 p.status=(p.votes&&p.votes.for>p.votes.against)?'passed':'closed';
 localStore.set('proposals',rows);renderGovernance();toast('Proposal '+p.status);
}
function renderGovernance(){
 const rows=localStore.get('proposals');
 $('govOut').innerHTML=rows.length?rows.map(p=>'<div class="missionCard" style="margin-bottom:12px"><h4>'+esc(p.title)+'</h4>'
  +'<span class="tag">'+esc(p.status)+'</span> '+localTag('governance')+' <span class="small">by '+esc(p.createdBy||'—')+' · '+esc(fmtDate(p.createdAt))+'</span>'
  +'<p class="mut small">'+esc(p.body||'')+'</p><p class="small">For <b>'+esc(p.votes?p.votes.for:0)+'</b> · Against <b>'+esc(p.votes?p.votes.against:0)+'</b></p>'
  +(p.status==='open'?'<div class="row"><button class="btn small" data-action="govVote" data-arg0="'+escAttr(p.id)+'" data-arg1="for">Vote for</button><button class="btn2 small" data-action="govVote" data-arg0="'+escAttr(p.id)+'" data-arg1="against">Vote against</button><button class="btn2 small" data-action="govClose" data-arg0="'+escAttr(p.id)+'">Close proposal</button></div>':'')
  +'</div>').join('')
  :'<div class="state">No proposals yet. '+syncNote('governance')+'</div>';
}


/* ---------- licenses / admin / developer / settings / sale ---------- */
function renderLicenses(){
 $('licCurrent').innerHTML=licenses.length?licenses.map(l=>'<p><b style="text-transform:capitalize">'+esc(l.edition)+'</b> <span class="tag">'+esc(l.status)+'</span> <span class="small">'+esc(l.seats??'—')+' seats · expires '+esc(l.expiresAt?fmtDate(l.expiresAt):'—')+' · '+esc(l.note||'')+'</span></p>').join('')
  :'<div class="state">No license record for this tenant.</div>';
 $('licOut').textContent=licenses.map(l=>l.edition+' · '+l.status+' · '+(l.note||'')).join(' ');
 const org=orgs.find(o=>o.id===orgId);
 $('editions').innerHTML=Object.keys(editions).length?Object.entries(editions).map(([k,v])=>'<div class="card"><h3 style="text-transform:capitalize">'+esc(k)+(org&&org.edition===k?' <span class="tag ok">CURRENT</span>':'')+'</h3>'
  +'<p class="mut">'+esc(v.agents)+' agents · '+esc(v.missions)+' missions · '+esc(v.seats)+' seats</p>'
  +arr(v.features).map(f=>'<span class="tag">'+esc(f)+'</span>').join('')
  +'<p class="small">Price on request. No invented subscriptions. No payment is taken in this staging build.</p>'
  +'<div class="row"><button class="btn2 small" data-action="requestEdition" data-arg0="'+escAttr(k)+'">Request '+esc(k)+'</button></div></div>').join('')
  :'<div class="card"><div class="state">Editions load after sign-in.</div></div>';
}
async function requestEdition(edition){
 const res=token?await optionalWrite('subscriptions',{plan:edition}):{server:false};
 if(res.server){toast('Subscription plan configured on server — no payment taken');syncOptional('subscriptions',false)}
 else{
  const subject=encodeURIComponent('AETHERMIND '+edition+' edition inquiry');
  const body=encodeURIComponent('Hello, I would like pricing for the AETHERMIND NEXUS '+edition+' edition.\nOrganization: '+(orgs.find(o=>o.id===orgId)||{}).name+'\nContact: '+(me?me.email:''));
  location.href='mailto:alexagent690@gmail.com?subject='+subject+'&body='+body;
  toast('Subscription endpoint unavailable — opening email inquiry instead');
 }
}
function renderAudit(){
 const query=($('auditSearch').value||'').toLowerCase();
 const rows=auditRows.filter(x=>!query||JSON.stringify(x).toLowerCase().includes(query)).slice().reverse();
 $('auditOut').innerHTML=!token?'<div class="state">Audit events load after sign-in.</div>'
  :rows.length?rows.slice(0,60).map(x=>'<div class="small" style="padding:6px 0;border-bottom:1px solid var(--line2)">'+esc(fmtDate(x.at))+' · <b>'+esc(x.action)+'</b> · '+esc(x.detail||'')+'</div>').join('')
  :'<div class="state">No audit events match.</div>';
}
function renderAdminState(){
 const org=orgs.find(o=>o.id===orgId);
 $('adminState').innerHTML='<dl class="kv"><dt>API</dt><dd>'+(healthData?(healthData.ok?'online':'degraded')+' · '+esc(healthData.mode||'')+' · '+esc(healthData.dataMode||''):'not checked')+'</dd>'
 +'<dt>Tenant</dt><dd>'+esc(org?org.name:'—')+'</dd><dt>Emergency stop</dt><dd>'+(statsData&&statsData.emergencyStop?'ACTIVE':'off')+'</dd>'
 +'<dt>Finance</dt><dd>simulation-only · SIM-USD</dd><dt>Mainnet / real funds</dt><dd>off / off</dd></dl>';
}
function downloadAudit(){downloadJson('aethermind-audit.json',{exportedAt:new Date().toISOString(),orgId,audit:auditRows});toast('Audit JSON downloaded')}
function downloadAnalytics(){
 downloadJson('aethermind-analytics.json',{exportedAt:new Date().toISOString(),orgId,stats:statsData,
  agents:agents.length,missionsByStatus:Object.fromEntries([...new Set(missions.map(m=>m.status))].map(s=>[s,missions.filter(m=>m.status===s).length])),
  evidence:evidence.length,ledgerLines:ledgerRows.length,securityEvents:securityEvents.length});
 toast('Analytics JSON downloaded');
}
function exportAgents(){downloadJson('aethermind-agents.json',{exportedAt:new Date().toISOString(),orgId,agents});toast('Agents JSON downloaded')}
function exportWorkspace(){
 downloadJson('aethermind-workspace.json',{exportedAt:new Date().toISOString(),org:orgs.find(o=>o.id===orgId)||null,stats:statsData,agents,missions,evidence,ledger:ledgerRows,security:securityEvents,audit:auditRows,licenses,
  localOnly:{workflows:localStore.get('workflows'),negotiations:localStore.get('negotiations'),alliances:localStore.get('alliances'),proposals:localStore.get('proposals')}});
 $('setMsg').textContent='Workspace JSON exported. Local-only records are labelled inside the file.';
}
async function devSend(){
 const method=$('devMethod').value;let path=$('devPath').value.trim();
 if(!path.startsWith('/api/')){$('devOut').textContent='Path must start with /api/';return}
 let body;
 if(method==='POST'){try{body=JSON.parse($('devBody').value||'{}')}catch(e){$('devOut').textContent='Invalid JSON body: '+e.message;return}
  if(orgId&&body.orgId===undefined)body.orgId=orgId}
 else if(orgId&&!path.includes('orgId=')&&path!=='/api/health'&&path!=='/api/me')path+=(path.includes('?')?'&':'?')+'orgId='+encodeURIComponent(orgId);
 $('devOut').textContent='Sending '+method+' '+path+' …';
 try{const data=await api(path,{method,body});$('devOut').textContent=JSON.stringify(data,null,2).slice(0,12000)}
 catch(e){$('devOut').textContent='Error '+(e.status||'')+': '+e.message+'\n'+JSON.stringify(e.data||{},null,2)}
}
function downloadApiSpec(){
 downloadJson('aethermind-api-spec.json',{product:'AETHERMIND NEXUS',version:'staging',finance:'simulation-only',
  auth:'Authorization: Bearer <token>; tenant calls require orgId',
  endpoints:['GET /api/health','POST /api/register','POST /api/login','POST /api/logout','POST /api/session/rotate','POST /api/sessions/revoke-all','GET /api/me','GET /api/stats','GET /api/agents','POST /api/agents','GET /api/missions','POST /api/missions','POST /api/missions/transition','POST /api/swarm/run','GET /api/ledger','POST /api/ledger','GET /api/evidence','GET /api/security','POST /api/security/scan','GET /api/audit','GET /api/licenses','POST /api/whitelabel','POST /api/emergency-stop'],
  optionalFeatureDetected:Object.values(OPTIONAL).map(o=>o.path),
  note:'Client-generated spec from the live staging surface. Optional endpoints may 404 until the backend ships them.'});
 toast('API spec JSON downloaded');
}
async function whitelabel(){
 if(!token)return toast('Sign in first');
 try{const d=await api('/api/whitelabel',{method:'POST',body:{orgId,brand:$('wlBrand').value,accent:$('wlAccent').value}});
  toast('White-label config saved');await loadAll()}
 catch(e){toast(e.message)}
}
function applyPrefs(announce){
 let prefs={};try{prefs=JSON.parse(localStorage.getItem('am_prefs')||'{}')}catch(e){}
 if(prefs.accent){document.documentElement.style.setProperty('--gold',prefs.accent);$('setAccent').value=prefs.accent}
 document.body.classList.toggle('density-compact',prefs.density==='compact');
 if(prefs.density)$('setDensity').value=prefs.density;
 if(prefs.motion)$('setMotion').value=prefs.motion;
 document.body.classList.toggle('no-motion',prefs.motion==='reduce');
 if(window.setMotionPreference)setMotionPreference(prefs.motion||'auto');
 if(announce)toast('Preferences applied');
}
async function savePrefs(){
 const prefs={accent:$('setAccent').value,density:$('setDensity').value,motion:$('setMotion').value};
 localStorage.setItem('am_prefs',JSON.stringify(prefs));applyPrefs(true);
 if(token){
  try{await api('/api/settings/me',{method:'PUT',body:{settings:{aethermindPrefs:prefs}}});
   $('setMsg').innerHTML='<span class="tag ok">SERVER</span> Preferences saved to your user settings and this browser.';return}
  catch(e){/* legacy mode: local only */}
 }
 $('setMsg').innerHTML='<span class="tag local">LOCAL ONLY</span> Preferences saved in this browser.';
}
function clearLocalData(){
 if(!confirm('Clear local drafts (workflows, negotiations, alliances, proposals, sale draft, preferences) for this browser? Server data is untouched.'))return;
 Object.keys(localStorage).filter(k=>k.startsWith('am_local_')||k==='am_prefs'||k==='am_sale_draft').forEach(k=>localStorage.removeItem(k));
 renderLocalViews();applyPrefs(false);$('setMsg').textContent='Local drafts cleared. Server data untouched.';toast('Local drafts cleared');
}
function saleSummary(){
 return 'AETHERMIND NEXUS commercial inquiry\nName/company: '+$('saleName').value+'\nOffer: '+$('saleOffer').value+'\nTerms: '+$('saleTerms').value+'\nNote: staging product, $0 revenue, transfer after cleared escrow payment.';
}
function restoreSaleDraft(){
 try{const d=JSON.parse(localStorage.getItem('am_sale_draft')||'{}');
  if(d.name)$('saleName').value=d.name;if(d.offer)$('saleOffer').value=d.offer;if(d.terms)$('saleTerms').value=d.terms}catch(e){}
 ['saleName','saleOffer','saleTerms'].forEach(id=>$(id).addEventListener('input',()=>{
  localStorage.setItem('am_sale_draft',JSON.stringify({name:$('saleName').value,offer:$('saleOffer').value,terms:$('saleTerms').value}))}));
}
function saleCompose(){
 const subject=encodeURIComponent('AETHERMIND NEXUS offer');
 location.href='mailto:alexagent690@gmail.com?subject='+subject+'&body='+encodeURIComponent(saleSummary());
 $('saleMsg').textContent='Email draft opened in your mail client. Nothing was sent automatically.';
}
async function saleCopy(){
 try{await navigator.clipboard.writeText(saleSummary());$('saleMsg').textContent='Offer summary copied.'}
 catch(e){$('saleMsg').textContent=saleSummary()}
}
async function loadMembers(announce=true){
 if(!token){if(announce)toast('Sign in first');return}
 try{const d=await api('/api/org/members'+q());
  $('membersOut').innerHTML=arr(d.members).length?'<div class="tableWrap"><table><thead><tr><th>Member</th><th>Email</th><th>Role</th><th>Joined</th></tr></thead><tbody>'
   +d.members.map(m=>'<tr><td><b>'+esc(m.name)+'</b></td><td>'+esc(m.email)+'</td><td><span class="tag">'+esc(m.role)+'</span></td><td>'+esc(fmtDate(m.joinedAt))+'</td></tr>').join('')
   +'</tbody></table></div>':'<div class="state">No members returned.</div>';
  if(announce)toast(d.members.length+' member(s) loaded');
 }catch(e){$('membersOut').innerHTML='<div class="state">Members unavailable: '+esc(e.message)+' (normalized mode required). No roster is invented.</div>';
  if(announce)toast(e.message)}
}
async function createInvite(){
 if(!token)return toast('Sign in first');
 try{const d=await api('/api/org/invites'+q(),{method:'POST',body:{orgId,email:$('invEmail').value,role:$('invRole').value}});
  const invite=d.invite||d;
  $('invMsg').innerHTML='<span class="tag ok">SERVER</span> Invite created for '+esc(invite.email||$('invEmail').value)+' as '+esc(invite.role||$('invRole').value)+'.'
   +(d.token?' Token (shown once): <span class="mono">'+esc(d.token)+'</span>':' Token is shown only at creation; check the response in Developer explorer if needed.');
  toast('Invite created')}
 catch(e){$('invMsg').innerHTML='<span class="tag local">UNAVAILABLE</span> '+esc(e.message);toast(e.message)}
}
async function syncReputation(){
 const a=agents.find(x=>x.id===selectedAgentId)||agents[0];
 if(!token||!a)return toast('Sign in and select an agent first');
 try{const d=await api('/api/agents/'+encodeURIComponent(a.id)+'/reputation'+q());
  const r=d.reputation||d;
  $('repSync').innerHTML='<span class="tag ok">SERVER</span> '+esc(a.name)+': reputation '+esc(r.reputation)+' · completed '+esc(r.completed)+' · failed '+esc(r.failed)
   +(r.missions?' · missions total '+esc(r.missions.total)+' approved '+esc(r.missions.approved)+' disputed '+esc(r.missions.disputed):'');
  toast('Reputation breakdown loaded')}
 catch(e){$('repSync').innerHTML='<span class="tag local">LOCAL VIEW</span> Reputation breakdown endpoint unavailable ('+esc(e.message)+'); table shows stored agent values.';toast(e.message)}
}
/* ---------- downloads / dialog / local views ---------- */
function downloadText(name,text,type){
 const blob=new Blob([text],{type:type||'text/plain'});const url=URL.createObjectURL(blob);
 const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function downloadJson(name,data){downloadText(name,JSON.stringify(data,null,2),'application/json')}
function openDialog(title,html){$('dialogTitle').textContent=title;$('dialogBody').innerHTML=html;const d=$('detailDialog');if(d.showModal)d.showModal();else d.setAttribute('open','')}
function closeDialog(){const d=$('detailDialog');if(d.close)d.close();else d.removeAttribute('open')}
function renderSceneModelSummary(){
 const m=window.__AETHERMIND_3D_STATE__;const el=$('sceneModelOut');if(!el)return;
 if(!m){el.innerHTML='<div class="state">3D model not built yet (WebGL or data pending).</div>';return}
 el.innerHTML='<dl class="kv"><dt>Mode</dt><dd>'+esc(m.mode)+(m.synthetic?' <span class="tag local">SYNTHETIC TEST</span>':'')+(m.demo?' <span class="tag">DEMO</span>':'')+'</dd>'
 +'<dt>Nodes</dt><dd>'+m.nodes.length+' (each with source collection + id)</dd>'
 +'<dt>Routes</dt><dd>'+m.routes.length+' (each with source field/rule)</dd>'
 +'<dt>Particles</dt><dd>'+m.particleCount+' persisted event(s), '+m.particlesRendered+' rendered'+(m.particleCount>m.particlesRendered?' (render cap, labelled)':'')+'</dd>'
 +'<dt>Visual-only</dt><dd>'+esc(m.visualOnly.join(', '))+'</dd></dl>';
}
function downloadSceneModel(){
 if(!window.__AETHERMIND_3D_STATE__)return toast('3D model not built yet');
 downloadJson('aethermind-3d-state-model.json',window.__AETHERMIND_3D_STATE__);toast('3D state model downloaded');
}

/* ---------- Phase 15 integration gateway ---------- */
let integrationsData=null;
async function loadIntegrations(announce){
 const out=$('ixOut');if(!out)return;
 if(!token||!orgId){out.innerHTML='<div class="state">Sign in to load integration records.</div>';return}
 try{
  integrationsData=await api('/api/integrations'+q());
  renderIntegrations();
  if(announce)toast('Integrations synced from server');
 }catch(e){out.innerHTML='<div class="state">Integrations unavailable: '+esc(e.message)+'. No connection status is invented.</div>'}
}
function renderIntegrations(){
 const d=integrationsData;if(!d)return;
 const agents=arr(d.agents);
 $('ixOut').innerHTML=agents.length?agents.map(a=>'<div class="card" style="margin:0 0 12px"><h3>'+esc(a.name)+' '+(a.fixture?'<span class="tag local">TEST FIXTURE</span>':'<span class="tag ok">SERVER RECORD</span>')+'</h3>'
  +'<p class="mut small mono">'+esc(a.protocol)+' '+esc(a.protocolVersion)+' · '+esc(a.endpointUrl)+'</p>'
  +'<p class="small">Identity: <b>'+esc(a.identityStatus)+'</b> · Health: <b>'+esc(a.healthStatus)+'</b> · Reputation '+esc(a.reputation)+' · Completed '+esc(a.completed)+' · Failed '+esc(a.failed)+'</p>'
  +'<p class="small mut">Capabilities: '+esc(arr(a.capabilities).map(c=>c.name).join(', ')||'none recorded')+(a.lastError?' · Last error: '+esc(a.lastError):'')+'</p>'
  +'<div class="row"><button class="btn2 small" data-action="integrationAction" data-arg0="'+escAttr(a.id)+'" data-arg1="discover">Discover</button>'
  +'<button class="btn2 small" data-action="integrationAction" data-arg0="'+escAttr(a.id)+'" data-arg1="verify">Verify identity</button>'
  +'<button class="btn2 small" data-action="integrationAction" data-arg0="'+escAttr(a.id)+'" data-arg1="revoke">Revoke</button></div></div>').join('')
  :'<div class="state">No external agents registered in this workspace.</div>';
 const counts=d.negotiationCounts||{};
 $('ixCounts').textContent=Object.keys(counts).length?Object.entries(counts).map(([k,v])=>k+': '+v).join(' · '):'No external negotiations yet.';
 $('ixEvents').innerHTML=arr(d.recentEvents).length?arr(d.recentEvents).map(e=>'<div class="small mono">'+esc(fmtDate(e.at))+' · '+esc(e.event)+'</div>').join(''):'No integration events yet.';
}
async function registerIntegration(){
 const msg=$('ixMsg');
 try{
  const caps=$('ixCaps').value.split(',').map(x=>x.trim()).filter(Boolean).map(name=>({name}));
  const versions={a2a:'1.0',mcp:'2026-07-28',openapi:'3.1',webhook:'1.0'};
  const r=await api('/api/integrations/agents'+q(),{method:'POST',body:{name:$('ixName').value,protocol:$('ixProtocol').value,
   protocolVersion:versions[$('ixProtocol').value],endpointUrl:$('ixEndpoint').value,discoveryUrl:$('ixDiscovery').value||undefined,capabilities:caps}});
  msg.innerHTML='<span class="tag ok">REGISTERED UNVERIFIED</span> Publish challenge <span class="mono">'+esc(r.verificationChallenge)+'</span> as aethermindChallenge in the discovery document, then Verify identity.';
  await loadIntegrations(false);
 }catch(e){msg.innerHTML='<span class="tag bad">ERROR</span> '+esc(e.message)}
}
async function integrationAction(id,action){
 try{await api('/api/integrations/agents/'+encodeURIComponent(id)+'/'+action+q(),{method:'POST',body:{}});
  toast('Integration '+action+' done');await loadIntegrations(false);
 }catch(e){toast(e.message);await loadIntegrations(false)}
}

/* ---------- Phase 19 observability ---------- */
let opsData=null;
async function loadOps(announce){
 const out=$('opsOut');if(!out)return;
 if(!token){out.innerHTML='<div class="state">Sign in as platform admin to load ops data.</div>';return}
 try{
  const d=await api('/api/ops/dashboard');opsData=d.dashboard;renderOps();
  if(announce)toast('Ops dashboard synced from server');
 }catch(e){out.innerHTML='<div class="state">Ops dashboard unavailable: '+esc(e.message)+'. No metrics are invented.</div>'}
}
async function opsAction(kind){
 try{
  const r=await api(kind==='synthetic'?'/api/ops/synthetic':'/api/ops/alerts/evaluate',{method:'POST',body:{}});
  toast(kind==='synthetic'?('Synthetic check: '+r.health):('Alerts evaluated: '+r.firing.length+' firing'));
  await loadOps(false);
 }catch(e){toast(e.message)}
}
function renderOps(){
 const d=opsData,out=$('opsOut');if(!d||!out)return;
 const h=d.health||{},per=d.persisted||{},h24=per.last24h||{},syn=d.synthetic24h||{};
 const checks=arr(h.checks).map(c=>'<span class="tag '+(c.status==='ok'?'ok':c.status==='degraded'?'local':'bad')+'">'+esc(c.name)+' '+esc(c.status)+'</span>').join(' ');
 const alerts=arr(d.alerts).filter(a=>a.status==='firing');
 const routes=arr(per.byRoute24h).slice(0,8).map(r=>'<div class="small mono">'+esc(r.method)+' '+esc(r.route)+' · '+esc(r.requests)+' req · '+esc(r.errors)+' err · '+esc(r.avgDurationMs)+'ms avg</div>').join('');
 const errs=arr(d.recentErrors).slice(0,6).map(e=>'<div class="small mono">'+esc(fmtDate(e.at))+' · '+esc(e.method)+' '+esc(e.route)+' · '+esc(e.status)+' '+esc(e.errorCode)+'</div>').join('');
 const backups=arr(d.backups).slice(0,5).map(b=>'<div class="small">'+esc(b.kind)+' · '+esc(b.status)+' · '+esc(b.rows??'—')+' rows · '+esc(fmtDate(b.finishedAt))+'</div>').join('');
 out.innerHTML='<dl class="kv"><dt>Readiness</dt><dd>'+esc(h.status||'unknown')+'</dd>'
 +'<dt>Requests 24h</dt><dd>'+esc(h24.requests??0)+' · errors '+esc(h24.serverErrors??0)+' · rate '+esc(h24.errorRate??0)+'</dd>'
 +'<dt>Synthetic 24h</dt><dd>'+esc(syn.recordedChecks??0)+' recorded · ok rate '+(syn.okRate===null||syn.okRate===undefined?'no checks recorded':esc(syn.okRate))+'</dd>'
 +'<dt>Alert provider</dt><dd>'+(d.providers&&d.providers.alertWebhook?'configured':'not configured — alerts are recorded, not sent')+'</dd>'
 +'<dt>Firing alerts</dt><dd>'+alerts.length+'</dd></dl>'
 +'<p>'+checks+'</p>'
 +(alerts.length?alerts.map(a=>'<div class="small"><span class="tag bad">'+esc(a.severity)+'</span> '+esc(a.summary)+' · delivery '+esc(a.deliveryStatus)+'</div>').join(''):'<p class="small mut">No firing alerts recorded.</p>')
 +'<h3 style="margin-top:16px">Top routes 24h</h3>'+(routes||'<p class="small mut">No persisted requests yet.</p>')
 +'<h3 style="margin-top:16px">Recent errors</h3>'+(errs||'<p class="small mut">No error events recorded.</p>')
 +'<h3 style="margin-top:16px">Backup runs</h3>'+(backups||'<p class="small mut">No backup run recorded in ops ledger yet.</p>');
}
function renderLocalViews(){renderWfSteps();renderNegotiations();renderAlliances();renderGovernance()}
window.resetCam=window.resetCam||function(){};
window.camPreset=window.camPreset||function(){};
window.drawUniverse=window.drawUniverse||function(){};
window.setUniverseMode=window.setUniverseMode||function(){};
window.focusNodeById=window.focusNodeById||function(){};
window.toggleMotion=window.toggleMotion||function(){};
window.setQuality=window.setQuality||function(){};
window.toggleFullscreen=function(){const w=$('universeWrap');if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});else if(w.requestFullscreen)w.requestFullscreen().catch(e=>toast('Fullscreen unavailable: '+e.message))};
document.addEventListener('keydown',e=>{
 if(e.key==='Escape')closeDialog();
 if(e.key==='/'&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)){e.preventDefault();$('uSearch').focus()}
});
/* Phase 17 delegated actions: no inline handlers, CSP script-src 'self'. */
const NUMERIC_ACTIONS=new Set(['wfMove','wfRemove','wfLoad','wfDelete','selectFallbackNode']);
function actionArgs(el,action){
 const args=[];
 for(let i=0;i<4;i++){const v=el.dataset['arg'+i];if(v===undefined)break;
  if(v==='$thisValue')args.push(el.value);
  else if(v.startsWith('$valueOf:'))args.push(($(v.slice(9))||{}).value);
  else if(v==='true'||v==='false')args.push(v==='true');
  else if(NUMERIC_ACTIONS.has(action)&&/^-?\d+$/.test(v))args.push(Number(v));
  else args.push(v)}
 return args;
}
function runAction(action,el){
 const args=actionArgs(el,action);
 if(action==='modeHash'){window.setUniverseMode(args[0]);location.hash=args[1]||'nexus';return}
 if(action==='openHash'){const f=window[args[0]];if(f)f(args[1]);location.hash=args[2];return}
 if(action==='selectAgentDna'){selectedAgentId=args[0];renderDna();return}
 if(action==='downloadAgent'){downloadJson('aethermind-agent-'+args[0]+'.json',agents.find(x=>x.id===args[0]));return}
 if(action==='downloadMission'){downloadJson('aethermind-mission-'+args[0]+'.json',missions.find(x=>x.id===args[0]));return}
 if(action==='galaxyFocus'){window.setUniverseMode('galaxy');location.hash='nexus';setTimeout(()=>window.focusNodeById(args[0]),350);return}
 if(action==='switchOrg2'){$('orgSel').value=el.value;switchOrg();return}
 const fn=window[action];
 if(typeof fn==='function')fn(...args);
}
document.addEventListener('click',e=>{const el=e.target.closest('[data-action]');if(el)runAction(el.dataset.action,el)});
document.addEventListener('change',e=>{const el=e.target.closest('[data-change-action]');if(el)runAction(el.dataset.changeAction,el)});
document.addEventListener('input',e=>{const el=e.target.closest('[data-input-action]');if(el)runAction(el.dataset.inputAction,el)});

initChrome();
consumeEmailDeepLink();
loadAll();

