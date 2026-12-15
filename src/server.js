'use strict';
const http=require('http'),fs=require('fs'),path=require('path');
const core=require('./core');
const ROOT=path.join(__dirname,'..');
const DB=process.env.AETHERMIND_DB||path.join(ROOT,'data','db.json');
let store;
try{store=JSON.parse(fs.readFileSync(DB,'utf8'));}catch{store=core.emptyStore();core.seedDemo(store);save();}
function save(){fs.mkdirSync(path.dirname(DB),{recursive:true});fs.writeFileSync(DB,JSON.stringify(store,null,2));}
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};
function send(res,code,obj){const b=JSON.stringify(obj);res.writeHead(code,{'Content-Type':'application/json','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()'});res.end(b);}
function body(req){return new Promise((resolve,reject)=>{let d='';req.on('data',c=>{d+=c;if(d.length>65536){req.destroy();reject(new Error('body too large'));return;}});req.on('end',()=>{try{resolve(d?JSON.parse(d):{});}catch{reject(new Error('invalid JSON'));}});});}
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');const p=url.pathname;
  try{
    if(p.startsWith('/api/')){
      if(req.method!=='GET'&&req.method!=='POST')return send(res,405,{error:'method not allowed'});
      if(req.method==='POST'){const o=req.headers.origin;if(o){try{if(new URL(o).host!==req.headers.host)return send(res,403,{error:'cross-origin request rejected'});}catch{return send(res,403,{error:'invalid origin'});}}
        if(!(req.headers['content-type']||'').includes('application/json'))return send(res,403,{error:'content-type must be application/json'});}
      const b=req.method==='POST'?await body(req):{};
      if(p==='/api/health')return send(res,200,{ok:true,product:'AETHERMIND',mode:'staging-local',mainnet:false,realFunds:false,finance:'simulation-only'});
      if(p==='/api/register'&&req.method==='POST'){const r=core.register(store,b);save();return send(res,201,r);}
      if(p==='/api/login'&&req.method==='POST'){const r=core.login(store,b.email,b.password);save();return send(res,200,r);}
      const token=(req.headers.authorization||'').replace('Bearer ','');
      const user=core.userForToken(store,token);
      if(!user)return send(res,401,{error:'sign in required'});
      const orgId=url.searchParams.get('orgId')||b.orgId;
      if(p==='/api/me'){const orgs=store.orgs.filter(o=>core.canAccess(store,user.id,o.id));return send(res,200,{user:{id:user.id,name:user.name,email:user.email},orgs,emergencyStop:false});}
      if(!orgId||!core.canAccess(store,user.id,orgId))return send(res,403,{error:'tenant access denied'});
      if(req.method!=='GET'&&!['org-owner','admin','operator','developer'].includes(core.roleOf(store,user.id,orgId)))return send(res,403,{error:'insufficient role: read-only role cannot write'});
      const org=store.orgs.find(o=>o.id===orgId);
      if(p==='/api/stats')return send(res,200,{org,stats:core.stats(store,orgId),ledger:core.ledgerBalance(store,orgId),evidenceChain:core.verifyEvidenceChain(store,orgId)});
      if(p==='/api/agents'&&req.method==='GET')return send(res,200,{agents:core.searchAgents(store,orgId,url.searchParams.get('q')||'',url.searchParams.get('cap')||'')});
      if(p==='/api/agents'&&req.method==='POST'){const a=core.createAgent(store,orgId,user.id,b);save();return send(res,201,{agent:a});}
      if(p==='/api/missions'&&req.method==='GET')return send(res,200,{missions:core.orgMissions(store,orgId)});
      if(p==='/api/missions'&&req.method==='POST'){const m=core.createMission(store,orgId,user.id,b);save();return send(res,201,{mission:m});}
      if(p==='/api/missions/transition'&&req.method==='POST'){const m=core.transitionMission(store,orgId,user.id,b.missionId,b.to,b.note);save();return send(res,200,{mission:m});}
      if(p==='/api/swarm/run'&&req.method==='POST'){const wf=core.runSwarm(store,orgId,user.id,b.missionId);save();return send(res,200,{workflow:wf});}
      if(p==='/api/ledger'&&req.method==='GET')return send(res,200,{ledger:store.ledger.filter(l=>l.orgId===orgId),balance:core.ledgerBalance(store,orgId),simulation:true});
      if(p==='/api/ledger'&&req.method==='POST'){const r=core.ledgerEntry(store,orgId,user.id,b);save();return send(res,201,r);}
      if(p==='/api/evidence')return send(res,200,{evidence:store.evidence.filter(e=>e.orgId===orgId).slice(-100),chain:core.verifyEvidenceChain(store,orgId)});
      if(p==='/api/security/scan'&&req.method==='POST'){const events=core.securityScan(store,orgId);save();return send(res,200,{events});}
      if(p==='/api/security')return send(res,200,{events:store.security.filter(s=>s.orgId===orgId).slice(-100)});
      if(p==='/api/audit')return send(res,200,{audit:store.audit.filter(a=>a.orgId===orgId).slice(-100)});
      if(p==='/api/licenses')return send(res,200,{licenses:store.licenses.filter(l=>l.orgId===orgId),editions:core.EDITIONS});
      if(p==='/api/whitelabel'&&req.method==='POST'){if(!['org-owner','admin'].includes(core.roleOf(store,user.id,orgId)))return send(res,403,{error:'owner/admin only'});org.whiteLabel={brand:String(b.brand||'AETHERMIND').slice(0,40),accent:String(b.accent||'#22d3ee').slice(0,20)};save();return send(res,200,{org});}
      if(p==='/api/emergency-stop'&&req.method==='POST'){if(!['org-owner','admin'].includes(core.roleOf(store,user.id,orgId)))return send(res,403,{error:'owner/admin only'});org.emergencyStop=!!b.on;save();return send(res,200,{emergencyStop:org.emergencyStop});}
      return send(res,404,{error:'not found'});
    }
    let file=p==='/'?'/index.html':p;
    const PUB=path.join(ROOT,'public');
    const full=path.normalize(path.join(PUB,file));
    if(!full.startsWith(PUB+path.sep))return send(res,403,{error:'forbidden'});
    fs.readFile(full,(err,data)=>{if(err){res.writeHead(404);return res.end('not found');}res.writeHead(200,{'Content-Type':MIME[path.extname(full)]||'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(data);});
  }catch(e){send(res,400,{error:e.message});}
});
const PORT=process.env.PORT||8791;
if(require.main===module)server.listen(PORT,'127.0.0.1',()=>console.log('AETHERMIND staging-local http://localhost:'+PORT));
module.exports={server};
