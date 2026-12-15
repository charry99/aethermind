const B='https://aethermind-staging.alexagent690.workers.dev';
const out={};
async function req(method,path,{token,org,body,origin}={}){
 const u=B+path+(org?((path.includes('?')?'&':'?')+'orgId='+encodeURIComponent(org)):'');
 const r=await fetch(u,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(origin?{Origin:origin}:{})},body:body?JSON.stringify(body):undefined});
 let j={}; try{j=await r.json()}catch{}
 return {status:r.status,j,headers:Object.fromEntries(r.headers)};
}
const ts=Date.now();
async function reg(suffix){
 const email=`phase16-${ts}-${suffix}@example.com`;
 const r=await req('POST','/api/register',{body:{name:'Phase16 QA '+suffix,email,password:'Phase16-QA-pass-123',orgName:'Phase16 QA '+suffix+' '+ts}});
 if(r.status!==201) throw new Error('register '+suffix+' '+r.status+' '+JSON.stringify(r.j));
 const l=await req('POST','/api/login',{body:{email,password:'Phase16-QA-pass-123'}});
 if(l.status!==200) throw new Error('login '+suffix+' '+l.status+' '+JSON.stringify(l.j));
 return {...r.j,...l.j,org:r.j.org};
}
const health=await req('GET','/api/health'); out.health={status:health.status,ok:health.j.ok,mode:health.j.mode,mainnet:health.j.mainnet,realFunds:health.j.realFunds,finance:health.j.finance,csp:!!health.headers['content-security-policy'],hsts:!!health.headers['strict-transport-security']};
const A=await reg('a'), C=await reg('b');
const tokA=A.token||A.session?.token, orgA=A.org?.id||A.orgs?.[0]?.id;
const tokC=C.token||C.session?.token, orgC=C.org?.id||C.orgs?.[0]?.id;
out.register={a:!!tokA&&!!orgA,b:!!tokC&&!!orgC};
// secret exfiltration attempts
let r=await req('POST','/api/integrations/agents',{token:tokA,org:orgA,body:{name:'Attack secret',protocol:'webhook',endpointUrl:'https://example.com/run',authType:'bearer',credentialRef:'INTEGRATION_SECRET_VICTIM',fixture:true}});
out.secretUnboundRef={status:r.status,error:r.j.error};
const bound='INTEGRATION_SECRET_'+orgA.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_HOOK';
r=await req('POST','/api/integrations/agents',{token:tokA,org:orgA,body:{name:'Fixture cred attack',protocol:'webhook',endpointUrl:'https://example.com/run',authType:'bearer',credentialRef:bound,fixture:true}});
out.secretFixtureCred={status:r.status,error:r.j.error};
// license self-grant
r=await req('POST','/api/licenses',{token:tokA,org:orgA,body:{edition:'enterprise'}});
out.licenseSelfGrant={status:r.status,error:r.j.error};
// agent+mission flow
r=await req('POST','/api/agents',{token:tokA,org:orgA,body:{name:'Phase16 Agent',capabilities:['verification'],category:'verification'}});
out.agentCreate=r.status; const agent=r.j.agent;
r=await req('POST','/api/missions',{token:tokA,org:orgA,body:{title:'Phase16 live mission',description:'live retest',capabilities:['verification'],budget:10,assignedAgentId:agent?.id}});
out.missionCreate=r.status; let mission=r.j.mission;
out.missionFlow=[];
for(const to of ['published','matched','accepted','running','submitted','verification','approved','settled']){
 const t=await req('POST','/api/missions/transition',{token:tokA,org:orgA,body:{missionId:mission.id,to,expectedVersion:mission.version,note:'phase16 live'}});
 out.missionFlow.push(to+':'+t.status); if(t.j.mission) mission=t.j.mission; else break;
}
out.missionFinal=mission?.status;
// cross-tenant: B token against A org, and B fetching A mission via list
r=await req('GET','/api/missions',{token:tokC,org:orgA}); out.crossTenantOrg=r.status;
r=await req('GET','/api/integrations/agents',{token:tokC,org:orgA}); out.crossTenantIntegrations=r.status;
// emergency stop
r=await req('POST','/api/emergency-stop',{token:tokA,org:orgA,body:{on:true}}); out.emergencyOn=r.status;
r=await req('POST','/api/missions',{token:tokA,org:orgA,body:{title:'Blocked mission',budget:1}}); out.emergencyBlocksMission={status:r.status,error:r.j.error};
r=await req('POST','/api/emergency-stop',{token:tokA,org:orgA,body:{on:false}}); out.emergencyOff=r.status;
// demo read-only
const demo=await req('POST','/api/login',{body:{email:'demo@aethermind.local',password:'demo-password-123'}});
const dtok=demo.j.token||demo.j.session?.token; const me=await req('GET','/api/me',{token:dtok}); const dorg=me.j.orgs?.[0]?.id; out.demoOrgs=me.j.orgs?.length;
out.demoLogin=demo.status;
r=await req('POST','/api/agents',{token:dtok,org:dorg,body:{name:'Demo attack'}}); out.demoWrite={status:r.status,error:r.j.error};
r=await req('GET','/api/agents?limit=1',{token:dtok,org:dorg}); out.demoRead=r.status;
// CSRF cross origin
r=await req('POST','/api/agents',{token:tokA,org:orgA,origin:'https://evil.example.com',body:{name:'CSRF'}}); out.csrf={status:r.status,error:r.j.error};
// logout revoke
const tmp=await reg('c'); const ttok=tmp.token||tmp.session?.token;
await req('POST','/api/logout',{token:ttok,body:{}});
r=await req('GET','/api/me',{token:ttok}); out.logoutRevokes=r.status;
console.log(JSON.stringify(out,null,2));
