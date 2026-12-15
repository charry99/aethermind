const B='https://aethermind-staging.alexagent690.workers.dev'; const out={};
async function req(m,p,{token,org,body,origin,cookie,csrf}={}){const u=B+p+(org?((p.includes('?')?'&':'?')+'orgId='+encodeURIComponent(org)):'');const r=await fetch(u,{method:m,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(origin?{Origin:origin}:{}),...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{})},body:body?JSON.stringify(body):undefined});let j={};try{j=await r.json()}catch{}return{status:r.status,j,headers:Object.fromEntries(r.headers),setCookie:r.headers.getSetCookie?r.headers.getSetCookie():[]}}
const ts=Date.now(), pw='Phase17-QA-pass-123';
async function reg(s){const email=`phase17-${ts}-${s}@example.com`;const r=await req('POST','/api/register',{body:{name:'P17 '+s,email,password:pw,orgName:'P17 '+s+' '+ts}});const l=await req('POST','/api/login',{body:{email,password:pw}});return{email,reg:r,login:l,org:r.j.org,token:l.j.token||l.j.session?.token}}
const home=await fetch(B+'/');out.home={status:home.status,csp:home.headers.get('content-security-policy'),hsts:!!home.headers.get('strict-transport-security')};
const h=await req('GET','/api/health');out.health={status:h.status,...h.j};
const A=await reg('a');out.register=A.reg.status;out.login=A.login.status;
out.setCookie=A.login.setCookie.map(c=>c.replace(/=[^;]+/,'=<redacted>'));
const cookie=A.login.setCookie.map(c=>c.split(';')[0]).join('; ');const csrf=(cookie.match(/am_csrf=([^;]+)/)||[])[1];out.csrfPresent=!!csrf;
const org=A.org?.id;
let r=await req('GET','/api/me',{cookie});out.meCookie=r.status;
r=await req('POST','/api/agents',{cookie,org,body:{name:'NoCSRF'}});out.writeNoCsrf={status:r.status,error:r.j.error};
r=await req('POST','/api/agents',{cookie,csrf,org,body:{name:'P17 Agent',capabilities:['verification'],category:'verification'}});out.agentCreate=r.status;const agent=r.j.agent;
r=await req('POST','/api/missions',{cookie,csrf,org,body:{title:'P17 mission',description:'live',capabilities:['verification'],budget:10,assignedAgentId:agent?.id}});out.missionCreate=r.status;out.missionResp=r.j;let mission=r.j.mission;out.flow=[];
for(const to of ['published','matched','accepted','running','submitted','verification','approved','settled']){const t=await req('POST','/api/missions/transition',{cookie,csrf,org,body:{missionId:mission?.id,to,expectedVersion:mission?.version}});out.flow.push(to+':'+t.status);if(t.j.mission)mission=t.j.mission;else break}
out.missionFinal=mission?.status;
// MFA gate + setup (do not confirm, secret not printed)
r=await req('POST','/api/account/mfa/setup',{cookie,csrf,body:{password:'wrong'}});out.mfaWrongPw={status:r.status,error:r.j.error};
r=await req('POST','/api/account/mfa/setup',{cookie,csrf,body:{password:pw}});out.mfaSetup={status:r.status,keys:Object.keys(r.j),hasSecret:!!(r.j.secret||r.j.otpauthUrl),recoveryCount:r.j.recoveryCodes?.length};
// reset generic unknown vs known
const r1=await req('POST','/api/account/password/request-reset',{body:{email:`nobody-${ts}@example.com`}});
const r2=await req('POST','/api/account/password/request-reset',{body:{email:A.email}});
out.resetGeneric={unknown:r1.status,known:r2.status,sameBody:JSON.stringify(r1.j)===JSON.stringify(r2.j),body:r1.j};
// sessions
r=await req('GET','/api/sessions',{cookie});out.sessions={status:r.status,count:r.j.sessions?.length};
// demo
const demo=await req('POST','/api/login',{body:{email:'demo@aethermind.local',password:'demo-password-123'}});out.demoLogin=demo.status;
const dcookie=demo.setCookie.map(c=>c.split(';')[0]).join('; ');const dcsrf=(dcookie.match(/am_csrf=([^;]+)/)||[])[1];
const dme=await req('GET','/api/me',{cookie:dcookie});const dorg=dme.j.orgs?.[0]?.id;
r=await req('GET','/api/agents?limit=1',{cookie:dcookie,org:dorg});out.demoRead=r.status;
r=await req('POST','/api/agents',{cookie:dcookie,csrf:dcsrf,org:dorg,body:{name:'Demo attack'}});out.demoWrite={status:r.status,error:r.j.error};
// logout revoke
r=await req('POST','/api/logout',{cookie,csrf,body:{}});out.logout=r.status;
r=await req('GET','/api/me',{cookie});out.meAfterLogout=r.status;
// lockout
const L=await reg('lock');out.lockStatuses=[];
for(let i=0;i<5;i++){const w=await req('POST','/api/login',{body:{email:L.email,password:'Wrong-pass-123'}});out.lockStatuses.push(w.status)}
const correct=await req('POST','/api/login',{body:{email:L.email,password:pw}});out.correctWhileLocked={status:correct.status,error:correct.j.error,retryAfter:correct.headers['retry-after']};
console.log(JSON.stringify(out,null,2));
