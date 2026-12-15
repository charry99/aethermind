
import * as THREE from '/vendor/three.module.js';
const canvas=document.getElementById('universe'),wrap=document.getElementById('universeWrap');
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const params=new URLSearchParams(location.search);
const perfCount=params.has('perf')?Math.max(1,Math.min(5000,parseInt(params.get('perf'),10)||500)):0;
const systemReduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let motionPref='auto',paused=false;
const reduced=()=>paused||motionPref==='reduce'||(motionPref==='auto'&&systemReduced);
const MODES=[['universe','Universe'],['galaxy','Mission Galaxy'],['swarm','Swarm Lab'],['trust','Trust'],['economic','Economic'],['security','Security'],['intelligence','Intelligence']];
let currentMode=params.get('mode')&&MODES.some(m=>m[0]===params.get('mode'))?params.get('mode'):'universe';
let quality='auto',qualityLevel=perfCount?1:2; // 0 low 1 balanced 2 high
const CAT_COLORS={planner:0x22d3ee,researcher:0xa78bfa,developer:0x34d399,auditor:0xd4af6a,verifier:0xf0d9a8,analyst:0x60a5fa,general:0xe8ecf4};
const STATUS_COLORS={draft:0x9aa7bd,published:0x60a5fa,matched:0x22d3ee,accepted:0xa78bfa,running:0x34d399,submitted:0xfbbf24,verification:0xf0d9a8,approved:0x34d399,settled:0xd4af6a,failed:0xfb7185,rejected:0xfb7185,cancelled:0x64748b,expired:0x64748b,disputed:0xfb7185,suspended:0xfbbf24,active:0x34d399,available:0x22d3ee,paused:0xfbbf24,offline:0x64748b,low:0x60a5fa,medium:0xfbbf24,high:0xfb7185,critical:0xbe123c};
function hashStr(s){let h=2166136261;for(const c of String(s)){h^=c.charCodeAt(0);h=Math.imul(h,16777619)}return (h>>>0)/4294967295}
function state(){return window.__state||{agents:window.__agents||[],missions:[],evidence:[],ledger:[],security:[],audit:[]}}
function node(id,label,type,sub,color,size,status,fields,source){return{id:String(id),label:String(label||id),type,sub:sub||'',color:color??0xe8ecf4,size:size||1,status:status||'',fields:fields||[],source:source||{collection:'unknown',id:String(id)}}}
const src=(collection,record,fields)=>({collection,id:String(record&&record.id!==undefined?record.id:collection),demo:!!(record&&record.demo),fields:fields||[]});
function buildNodes(recordsOverride,modeOverride){
 const mode=modeOverride||currentMode;
 if(perfCount&&!recordsOverride){
  const nodes=[],edges=[];
  for(let i=0;i<perfCount;i++){
   const cat=Object.keys(CAT_COLORS)[i%7];
   nodes.push(node('perf-'+i,'Synthetic test node '+(i+1),'perf-test',cat,CAT_COLORS[cat],.55+hashStr('p'+i)*.5,i%5===0?'active':'available',
    [['Source','PERF TEST — synthetic, not real data'],['Index',String(i+1)],['Category',cat]],{collection:'synthetic-perf-harness',id:'perf-'+i,synthetic:true,fields:[]}));
   if(i>0)edges.push([i-1,i,0x8b5cf6]);
   if(i%17===0&&i>0)edges.push([0,i,0xd4af6a]);
  }
  return{nodes,edges,unit:'synthetic test nodes'};
 }
 const s=recordsOverride||state(),agents=s.agents||[],missions=s.missions||[],evidence=s.evidence||[],ledger=s.ledger||[],security=s.security||[];
 const agentNode=(a,size)=>node(a.id,a.name+(a.demo?' · DEMO':''),a.category||'general',(a.status||'')+' · rep '+(a.reputation??0),CAT_COLORS[a.category]||CAT_COLORS.general,size||(.8+Math.min(1.1,(a.reputation||0)/70)),a.status,
  [['Category',a.category],['Status',a.status],['Verification',a.verification],['Reputation',a.reputation],['Completed / failed',(a.completed??0)+' / '+(a.failed??0)],['Capabilities',(a.capabilities||[]).join(', ')],['Description',a.description||'']],src('agents',a,['category','status','verification','reputation','completed','failed','capabilities','demo']));
 const missionNode=(m,size)=>node(m.id,m.title+(m.demo?' · DEMO':''),'mission',m.status+' · '+m.budget+' SIM-USD',STATUS_COLORS[m.status]||0xe8ecf4,size||(.75+Math.min(1.5,Math.log10(1+(m.budget||0))*.55)),m.status,
  [['Status',m.status],['Budget',(m.budget)+' SIM-USD (simulation)'],['Assigned',agentLabel(m.assignedAgentId)],['Capabilities',(m.capabilities||[]).join(', ')],['Deadline',m.deadline||'—'],['Description',m.description||'']],src('missions',m,['status','budget','assignedAgentId','capabilities','deadline','demo']));
 function agentLabel(id){const a=agents.find(x=>x.id===id);return a?a.name:(id||'Unassigned')}
 let nodes=[],edges=[],unit='nodes';
 const idxById=new Map();
 const add=n=>{idxById.set(n.id,nodes.length);nodes.push(n);return nodes.length-1};
 const link=(a,b,color)=>{const i=idxById.get(String(a)),j=idxById.get(String(b));if(i!==undefined&&j!==undefined&&i!==j)edges.push([i,j,color||0x8b5cf6])};
 if(mode==='universe'){
  unit='agents';agents.forEach(a=>add(agentNode(a)));
  agents.forEach((a,i)=>{edges.push([i,-1,CAT_COLORS[a.category]||0xd4af6a]);
   const shared=agents.findIndex((b,j)=>j>i&&(b.capabilities||[]).some(c=>(a.capabilities||[]).includes(c)));
   if(shared>i)edges.push([i,shared,0x8b5cf6])});
 }else if(mode==='galaxy'){
  unit='missions';missions.forEach(m=>add(missionNode(m)));agents.forEach(a=>add(agentNode(a,.62)));
  missions.forEach(m=>{if(m.assignedAgentId)link(m.id,m.assignedAgentId,0xd4af6a);edges.push([idxById.get(String(m.id)),-1,STATUS_COLORS[m.status]||0x8b5cf6])});
 }else if(mode==='swarm'){
  unit='agents';agents.forEach(a=>add(agentNode(a)));
  const byCat={};agents.forEach((a,i)=>{(byCat[a.category||'general']=byCat[a.category||'general']||[]).push(i)});
  Object.values(byCat).forEach(list=>{for(let k=1;k<list.length;k++)edges.push([list[k-1],list[k],0x22d3ee]);if(list.length>2)edges.push([list[list.length-1],list[0],0x8b5cf6])});
  missions.forEach(m=>{if(m.assignedAgentId&&idxById.has(String(m.assignedAgentId)))edges.push([idxById.get(String(m.assignedAgentId)),-1,0xd4af6a])});
 }else if(mode==='trust'){
  unit='agents';agents.forEach(a=>add(agentNode(a,.7+Math.min(1.6,(a.reputation||0)/55))));
  missions.forEach(m=>{if(m.assignedAgentId&&idxById.has(String(m.assignedAgentId)))edges.push([idxById.get(String(m.assignedAgentId)),-1,0xd4af6a])});
  agents.forEach((a,i)=>{const j=agents.findIndex((b,k)=>k>i&&b.verification==='verified'&&a.verification==='verified');if(j>i)edges.push([i,j,0x34d399])});
 }else if(mode==='economic'){
  unit='economic bodies';
  const accounts={};ledger.forEach(l=>{accounts[l.account]=accounts[l.account]||{debit:0,credit:0,lines:0};accounts[l.account].debit+=Number(l.debit)||0;accounts[l.account].credit+=Number(l.credit)||0;accounts[l.account].lines++});
  Object.entries(accounts).forEach(([name,v])=>add(node('acct:'+name,name,'ledger account','D'+v.debit+' · C'+v.credit+' SIM-USD',0xd4af6a,1+Math.min(1.4,Math.log10(1+v.debit+v.credit)*.5),'',
   [['Debit',v.debit+' SIM-USD'],['Credit',v.credit+' SIM-USD'],['Lines',v.lines],['Finance','Simulation only']],{collection:'ledger',id:'account:'+name,fields:['account','debit','credit','missionId']})));
  missions.forEach(m=>add(missionNode(m)));
  ledger.forEach(l=>{if(l.missionId)link(l.missionId,'acct:'+l.account,0xd4af6a)});
  missions.forEach(m=>edges.push([idxById.get(String(m.id)),-1,0x8b5cf6]));
 }else if(mode==='security'){
  unit='security bodies';
  security.forEach(e=>add(node(e.id,e.rule,'security event',e.severity+' · '+(e.status||'open'),STATUS_COLORS[e.severity]||0xfb7185,1.05,e.severity,
   [['Severity',e.severity],['Rule',e.rule],['Evidence',e.evidence],['Resource',e.resource||'—'],['At',e.at||'—']],src('security',e,['severity','rule','resource','status']))));
  agents.filter(a=>a.verification!=='verified').forEach(a=>add(agentNode(a,.8)));
  security.forEach(e=>{if(e.resource)link(e.id,e.resource,0xfb7185);edges.push([idxById.get(String(e.id)),-1,0xfb7185])});
  if(!nodes.length)agents.forEach(a=>add(agentNode(a,.8)));
 }else{ // intelligence
  unit='intelligence bodies';
  agents.forEach(a=>add(agentNode(a,.75+Math.min(1.5,(a.reputation||0)/60))));
  evidence.slice(-80).forEach(e=>add(node(e.id||('ev-'+e.hash),e.type,'proof record',String(e.hash||'').slice(0,12)+'…',0x22d3ee,.55,'',
   [['Type',e.type],['Hash',e.hash||'—'],['Previous',e.prevHash||e.prev||'—'],['At',e.at||'—']],src('evidence',e,['type','hash','prevHash','payload']))));
  evidence.slice(-80).forEach(e=>{const payload=JSON.stringify(e.payload||{});
   const a=agents.find(x=>payload.includes(x.id));if(a)link(e.id||('ev-'+e.hash),a.id,0x22d3ee);
   edges.push([idxById.get(String(e.id||('ev-'+e.hash))),-1,0x334155])});
 }
 return{nodes,edges,unit};
}
function routeSource(nodes,a,b,mode,s){
 const from=nodes[a],to=b===-1?{id:'NEXUS_CORE',label:'NEXUS core (workspace)',source:{collection:'org',id:s.orgId||'workspace'}}:nodes[b];
 let rule='derived-link',field='id';
 if(b===-1){rule='workspace-membership';field='orgId'}
 else if(mode==='galaxy'||mode==='trust'){rule='mission-assignment';field='missions[].assignedAgentId'}
 else if(mode==='universe'){rule='shared-capability (derived)';field='agents[].capabilities'}
 else if(mode==='swarm'){rule='same-category (derived)';field='agents[].category'}
 else if(mode==='economic'){rule='ledger-journal-link';field='ledger[].missionId + ledger[].account'}
 else if(mode==='security'){rule='security-resource';field='security[].resource'}
 else if(mode==='intelligence'){rule='evidence-payload-reference';field='evidence[].payload'}
 return{fromId:from.id,toId:to.id,rule,field,activity:false,
  note:b===-1?'Tenant membership only; not activity':'Relationship derived from the named persisted field'};
}
function eventParticles(nodes,s,mode){
 // One particle per persisted event. No events -> no particles. Never invented.
 const idx=new Map(nodes.map((n,i)=>[n.id,i]));
 const events=[];
 (s.missions||[]).forEach(m=>(m.history||[]).forEach((hh,k)=>events.push({
  collection:'missions.history',id:m.id+'#'+k,type:'mission-'+hh.status,at:hh.at||null,missionId:m.id,
  fromId:idx.has(String(m.id))?String(m.id):'NEXUS_CORE',toId:'NEXUS_CORE'})));
 (s.evidence||[]).forEach(e=>{const payload=JSON.stringify(e.payload||{});
  const ref=[...(s.agents||[]),...(s.missions||[])].find(r=>payload.includes(r.id));
  events.push({collection:'evidence',id:String(e.id||e.hash||e.type),type:e.type,at:e.at||null,
   fromId:ref&&idx.has(String(ref.id))?String(ref.id):'NEXUS_CORE',toId:'NEXUS_CORE'})});
 (s.audit||[]).forEach((a,k)=>events.push({collection:'audit',id:String(a.id||('audit-'+k)),type:a.action,at:a.at||null,
  fromId:'NEXUS_CORE',toId:'NEXUS_CORE'}));
 return events;
}
function buildSceneModel(records,modeOverride){
 const mode=modeOverride||currentMode;
 const s=records||state();
 const built=perfCount&&!records?buildNodes():buildNodes(s,mode);
 const particles=perfCount&&!records
  ?Array.from({length:Math.min(perfCount,120)},(_,i)=>({collection:'synthetic-perf-harness',id:'perf-particle-'+i,type:'synthetic-test',at:null,fromId:'perf-'+i,toId:'NEXUS_CORE',synthetic:true}))
  :eventParticles(built.nodes,s,mode);
 const model={
  product:'AETHERMIND NEXUS',mode,generatedAt:new Date().toISOString(),
  synthetic:!!(perfCount&&!records),demo:!!(s.org&&s.org.demo),
  sourceCounts:{agents:(s.agents||[]).length,missions:(s.missions||[]).length,evidence:(s.evidence||[]).length,
   ledger:(s.ledger||[]).length,security:(s.security||[]).length,audit:(s.audit||[]).length},
  nodes:built.nodes.map(n=>({id:n.id,label:n.label,type:n.type,status:n.status,source:n.source})),
  routes:built.edges.map(([a,b])=>routeSource(built.nodes,a,b,mode,s)),
  particleCount:particles.length,
  particlesRendered:Math.min(particles.length,600),
  particles:particles.slice(0,1000).map(e=>({sourceEvent:e,fromId:e.fromId,toId:e.toId,
   animation:'travel (speed visual-only; existence and count are event-derived)'})),
  animations:[
   {name:'node pulse',kind:'state',source:'agents[].status / missions[].status / security[].severity',rule:'pulses only for active, running, verification, high or critical records'},
   {name:'node size',kind:'state',source:'agents[].reputation / missions[].budget / ledger debit+credit',rule:'encoded from stored numeric field'},
   {name:'node colour',kind:'state',source:'agents[].category / missions[].status / security[].severity',rule:'encoded from stored categorical field'},
   {name:'particles',kind:'state',source:'missions[].history[] + evidence[] + audit[]',rule:'one per persisted event; zero events means zero particles'},
   {name:'core shader, rings, starfield, dust, glow, halo, node bobbing, camera easing, particle speed',kind:'visual-only',source:null,rule:'decorative idle motion; represents no activity or metric'}
  ],
  visualOnly:['core shader','orbit rings','starfield','dust','glow','halos','node bobbing','camera easing','particle speed'],
  caps:{evidenceNodes:'latest 80 evidence records in Intelligence mode',particlesRendered:600,modelParticlesListed:1000}
 };
 return model;
}
window.buildSceneModel=buildSceneModel;
function layout(nodes,modeOverride){
 const mode=modeOverride||currentMode;
 const cats=[...new Set(nodes.map(n=>n.type))];
 return nodes.map((n,i)=>{
  const h1=hashStr(n.id+'a'),h2=hashStr(n.id+'b'),h3=hashStr(n.id+'c');
  if(mode==='galaxy'&&n.type==='mission'){
   const t=i/Math.max(1,nodes.length)*Math.PI*5.2,r=6+t*1.12;
   return new THREE.Vector3(Math.cos(t)*r,(h2-.5)*7,Math.sin(t)*r);
  }
  if(mode==='swarm'){
   const ci=Math.max(0,cats.indexOf(n.type)),ca=ci/Math.max(1,cats.length)*Math.PI*2;
   const cx=Math.cos(ca)*12,cz=Math.sin(ca)*12,la=h1*Math.PI*2,lr=2.5+h2*5.5;
   return new THREE.Vector3(cx+Math.cos(la)*lr,(h3-.5)*9,cz+Math.sin(la)*lr);
  }
  if(mode==='economic'){
   const ring=n.type==='ledger account'?8.5:16,ang=h1*Math.PI*2;
   return new THREE.Vector3(Math.cos(ang)*ring,(h2-.5)*(n.type==='ledger account'?5:11),Math.sin(ang)*ring);
  }
  if(mode==='security'&&n.type==='security event'){
   const ang=i/Math.max(1,nodes.length)*Math.PI*2;
   return new THREE.Vector3(Math.cos(ang)*17,(h2-.5)*10,Math.sin(ang)*17);
  }
  const ang=(i/Math.max(1,nodes.length))*Math.PI*2+h1*.7;
  const rad=mode==='trust'?18-Math.min(8,(parseFloat((n.fields.find(f=>f[0]==='Reputation')||[])[1])||0)/9):10+(i%4)*2.9+h2*1.6;
  return new THREE.Vector3(Math.cos(ang)*rad,((i*37)%13-6)*1.15+(h3-.5)*2,Math.sin(ang)*rad);
 });
}
/* mode buttons */
$('uModes').innerHTML=MODES.map(([k,label])=>'<button type="button" data-mode="'+k+'" aria-pressed="'+(k===currentMode)+'" data-action="setUniverseMode" data-arg0="'+k+'">'+esc(label)+'</button>').join('');
let renderer=null,webglOk=true;
try{
 renderer=new THREE.WebGLRenderer({canvas,antialias:!perfCount&&innerWidth>=700,alpha:true,powerPreference:'high-performance'});
 if(!renderer.getContext())throw new Error('no WebGL context');
}catch(e){webglOk=false}
let scene,camera,core,coreMat,cage,rings=[],stars,dust,group=null,inst=null,halos=null,routes=null,packets=null;
let nodes=[],edges=[],positions=[],baseScales=[],selected=-1,hovered=-1,transition=null,packetData=[],visibleSetCache=new Set();
let theta=.6,phi=1.08,radius=44,target=new THREE.Vector3(),camGoal=null;
const dummy=typeof THREE!=='undefined'?new THREE.Object3D():null;
function glowTexture(){
 const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d');
 const gr=g.createRadialGradient(64,64,0,64,64,64);
 gr.addColorStop(0,'rgba(255,255,255,.95)');gr.addColorStop(.35,'rgba(255,255,255,.32)');gr.addColorStop(1,'rgba(255,255,255,0)');
 g.fillStyle=gr;g.fillRect(0,0,128,128);return new THREE.CanvasTexture(c);
}
function makePoints(n,size,spread,opacity){
 const g=new THREE.BufferGeometry(),p=new Float32Array(n*3);
 for(let i=0;i<n;i++){const r=spread[0]+Math.random()*(spread[1]-spread[0]),t=Math.random()*6.283,ph=Math.acos(2*Math.random()-1);
  p[i*3]=r*Math.sin(ph)*Math.cos(t);p[i*3+1]=r*Math.cos(ph)*.62;p[i*3+2]=r*Math.sin(ph)*Math.sin(t)}
 g.setAttribute('position',new THREE.BufferAttribute(p,3));
 return new THREE.Points(g,new THREE.PointsMaterial({color:0xcfe4ff,size,transparent:true,opacity,depthWrite:false}));
}
function initScene(){
 scene=new THREE.Scene();scene.fog=new THREE.FogExp2(0x02030a,.0055);
 camera=new THREE.PerspectiveCamera(52,2,.1,700);
 scene.add(new THREE.AmbientLight(0xaab8ff,.6));
 const gold=new THREE.PointLight(0xd4af6a,1500);gold.position.set(15,17,11);scene.add(gold);
 const cyan=new THREE.PointLight(0x22d3ee,950);cyan.position.set(-17,-6,13);scene.add(cyan);
 coreMat=new THREE.ShaderMaterial({transparent:true,uniforms:{uTime:{value:0},uTint:{value:new THREE.Color(0xd4af6a)}},
  vertexShader:'varying vec3 vN;varying vec3 vP;void main(){vN=normalize(normalMatrix*normal);vP=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader:'uniform float uTime;uniform vec3 uTint;varying vec3 vN;varying vec3 vP;void main(){float f=pow(1.0-abs(vN.z),2.2);float bands=.5+.5*sin(vP.y*4.0-uTime*1.4);vec3 col=mix(vec3(.05,.25,.38),uTint,f*.85+bands*.18);col+=vec3(.13,.83,.93)*f*.7;gl_FragColor=vec4(col,.92);}'});
 core=new THREE.Mesh(new THREE.IcosahedronGeometry(2.7,4),coreMat);scene.add(core);
 cage=new THREE.Mesh(new THREE.IcosahedronGeometry(3.9,1),new THREE.MeshBasicMaterial({color:0xd4af6a,wireframe:true,transparent:true,opacity:.32}));scene.add(cage);
 const glowTex=glowTexture();
 const coreGlow=new THREE.Sprite(new THREE.SpriteMaterial({map:glowTex,color:0xf0d9a8,transparent:true,opacity:.8,depthWrite:false}));
 coreGlow.scale.set(22,22,1);coreGlow.name='coreGlow';scene.add(coreGlow);
 [[6.2,0xd4af6a],[8.6,0x22d3ee],[11.2,0x8b5cf6],[14.2,0xe8ecf4]].forEach(([r,c],i)=>{
  const ring=new THREE.Mesh(new THREE.TorusGeometry(r,.032,8,200),new THREE.MeshBasicMaterial({color:c,transparent:true,opacity:.55}));
  ring.rotation.set(i*.62,i*1.05,i*.3);ring.userData.spin=.0011+i*.0008;scene.add(ring);rings.push(ring)});
 const mobile=innerWidth<700;
 stars=makePoints(mobile?700:1600,.3,[74,180],.8);scene.add(stars);
 dust=makePoints(mobile?220:520,.15,[15,60],.55);dust.material.color.set(0xd4af6a);scene.add(dust);
 group=new THREE.Group();scene.add(group);
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();webglOk=false;showFallback('WebGL context lost. Records remain available below and in the registry views.')});
}
function cam(){if(!camera)return;camera.position.set(target.x+radius*Math.sin(phi)*Math.sin(theta),target.y+radius*Math.cos(phi),target.z+radius*Math.sin(phi)*Math.cos(theta));camera.lookAt(target)}
window.resetCam=()=>{camGoal={theta:.6,phi:1.08,radius:44,target:new THREE.Vector3()};selected=-1;renderInspect()};
window.camPreset=p=>{camGoal=p==='core'?{theta:.2,phi:1.25,radius:17,target:new THREE.Vector3()}:p==='wide'?{theta:1.4,phi:.72,radius:66,target:new THREE.Vector3()}:{theta:.6,phi:1.08,radius:44,target:new THREE.Vector3()}};
window.setMotionPreference=p=>{motionPref=p||'auto'};
window.toggleMotion=()=>{paused=!paused;$('uPause').textContent=paused?'Resume motion':'Pause motion';$('uPause').setAttribute('aria-pressed',String(paused))};
window.setQuality=q=>{quality=q;if(q==='high')qualityLevel=2;else if(q==='balanced')qualityLevel=1;else if(q==='low')qualityLevel=0;applyQuality();drawUniverse()};
function applyQuality(){
 if(!renderer)return;
 const dprCap=qualityLevel===2?2:qualityLevel===1?1.5:.75;
 renderer.setPixelRatio(Math.min(devicePixelRatio||1,innerWidth<700?Math.min(dprCap,1.5):dprCap));
 if(stars)stars.visible=qualityLevel>0;
 if(dust)dust.visible=qualityLevel===2;
 if(packets)packets.visible=qualityLevel>0;
 if(halos)halos.visible=qualityLevel>0;
 const glowEl=scene&&scene.getObjectByName('coreGlow');if(glowEl)glowEl.visible=qualityLevel>0;
 resize();
}
window.setUniverseMode=m=>{
 if(!MODES.some(x=>x[0]===m))return;currentMode=m;selected=-1;
 document.querySelectorAll('#uModes button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===m)));
 drawUniverse();
};
function filteredIndices(){
 const query=($('uSearch').value||'').toLowerCase(),filter=$('uFilter').value;
 return nodes.map((n,i)=>i).filter(i=>{const n=nodes[i];
  return(!query||(n.label+' '+n.type+' '+n.sub).toLowerCase().includes(query))&&(!filter||n.type===filter||n.status===filter)});
}
function disposeGroup(){
 if(!group)return;
 group.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.material){(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>{if(m.map)m.map.dispose();m.dispose()})}});
 scene.remove(group);group=new THREE.Group();scene.add(group);
 inst=halos=routes=packets=null;packetData=[];
}
function drawUniverse(){
 const built=buildNodes();nodes=built.nodes;edges=built.edges;
 const sceneModel=buildSceneModel();window.__AETHERMIND_3D_STATE__=sceneModel;
 if(window.renderSceneModelSummary)renderSceneModelSummary();
 const allPositions=layout(nodes);
 const visible=filteredIndices();
 const visibleSet=new Set(visible);visibleSetCache=visibleSet;
 // filter options from real node types/statuses
 const types=[...new Set(nodes.flatMap(n=>[n.type,n.status]).filter(Boolean))].sort();
 const prevFilter=$('uFilter').value;
 $('uFilter').innerHTML='<option value="">All types</option>'+types.map(t=>'<option'+(t===prevFilter?' selected':'')+'>'+esc(t)+'</option>').join('');
 $('uNodeSel').innerHTML='<option value="">Select node…</option>'+visible.slice(0,1000).map(i=>'<option value="'+esc(nodes[i].id)+'">'+esc(nodes[i].label)+'</option>').join('');
 const modeLabel=(MODES.find(m=>m[0]===currentMode)||[])[1]||currentMode;
 $('uMode').textContent=perfCount?('PERF TEST · '+perfCount+' SYNTHETIC')
  :('3D · '+modeLabel+' · '+visible.length+' '+built.unit);
 $('uHint').textContent=perfCount?'PERF TEST HARNESS · SYNTHETIC NODES ONLY · FPS SHOWN TOP-LEFT OF INSPECTOR'
  :(modeLabel.toUpperCase()+' · PARTICLES = PERSISTED EVENTS · IDLE MOTION VISUAL-ONLY · DRAG ORBIT · CLICK NODE');
 if(!webglOk||!renderer){showFallback();return}
 $('uFallback').classList.remove('on');
 const prevPos=new Map();
 if(positions.length&&window.__lastNodeIds)window.__lastNodeIds.forEach((id,i)=>{if(positions[i])prevPos.set(id,positions[i].clone())});
 positions=allPositions;baseScales=nodes.map(n=>n.size);
 window.__lastNodeIds=nodes.map(n=>n.id);
 disposeGroup();
 const count=nodes.length;
 if(count){
  const detail=count>180?0:count>60?1:2;
  const geo=new THREE.IcosahedronGeometry(1,detail);
  const mat=new THREE.MeshLambertMaterial({color:0xffffff,emissive:0x111827});
  inst=new THREE.InstancedMesh(geo,mat,count);
  inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const col=new THREE.Color();
  nodes.forEach((n,i)=>{
   dummy.position.copy(positions[i]);dummy.rotation.set(hashStr(n.id)*3,hashStr(n.id+'r')*3,0);
   const s=visibleSet.has(i)?baseScales[i]*.58:0.0001;dummy.scale.setScalar(s);dummy.updateMatrix();
   inst.setMatrixAt(i,dummy.matrix);
   col.setHex(n.color);if(!visibleSet.has(i))col.multiplyScalar(.15);inst.setColorAt(i,col);
  });
  inst.instanceMatrix.needsUpdate=true;if(inst.instanceColor)inst.instanceColor.needsUpdate=true;
  group.add(inst);
  // halos as one Points cloud
  const hp=new Float32Array(count*3),hc=new Float32Array(count*3);
  nodes.forEach((n,i)=>{hp.set([positions[i].x,positions[i].y,positions[i].z],i*3);
   col.setHex(n.color);hc.set([col.r,col.g,col.b],i*3)});
  const hg=new THREE.BufferGeometry();
  hg.setAttribute('position',new THREE.BufferAttribute(hp,3));
  hg.setAttribute('color',new THREE.BufferAttribute(hc,3));
  halos=new THREE.Points(hg,new THREE.PointsMaterial({size:1.45,map:glowTexture(),vertexColors:true,transparent:true,opacity:.34,depthWrite:false,blending:THREE.AdditiveBlending}));
  halos.visible=qualityLevel>0;group.add(halos);
  // routes as one LineSegments
  const routeEdges=edges.filter(([a,b])=>visibleSet.has(a)&&(b===-1||visibleSet.has(b))).slice(0,4000);
  const rp=new Float32Array(routeEdges.length*6),rc=new Float32Array(routeEdges.length*6);
  routeEdges.forEach(([a,b,color],k)=>{
   const pa=positions[a],pb=b===-1?new THREE.Vector3():positions[b];
   // slight arc lift via midpoint is approximated by two segments in packet path; line stays straight for perf
   rp.set([pa.x,pa.y,pa.z,pb.x,pb.y,pb.z],k*6);
   col.setHex(color);rc.set([col.r,col.g,col.b,col.r*.4,col.g*.4,col.b*.4],k*6);
  });
  const rg=new THREE.BufferGeometry();
  rg.setAttribute('position',new THREE.BufferAttribute(rp,3));
  rg.setAttribute('color',new THREE.BufferAttribute(rc,3));
  routes=new THREE.LineSegments(rg,new THREE.LineBasicMaterial({vertexColors:true,transparent:true,opacity:.4}));
  group.add(routes);
  // packets travelling routes
  // Particles: exactly one per persisted event (render-capped, labelled in model).
  const idxByNodeId=new Map(nodes.map((n,i)=>[n.id,i]));
  const eventList=sceneModel.particles.slice(0,qualityLevel===0?120:600);
  packetData=eventList.map((p,k)=>{
   const a=p.fromId==='NEXUS_CORE'?-1:(idxByNodeId.get(p.fromId)??-1);
   const b=p.toId==='NEXUS_CORE'?-1:(idxByNodeId.get(p.toId)??-1);
   return{a,b,off:hashStr('pkt'+p.sourceEvent.id),speed:.05+hashStr('sp'+k)*.09,sourceEvent:p.sourceEvent};
  }).filter(p=>p.a!==-1||p.b!==-1);
  const packetCount=packetData.length;
  const pp=new Float32Array(Math.max(1,packetCount)*3);
  const pg=new THREE.BufferGeometry();pg.setAttribute('position',new THREE.BufferAttribute(pp,3));
  packets=new THREE.Points(pg,new THREE.PointsMaterial({color:0xf0d9a8,size:.55,map:glowTexture(),transparent:true,opacity:.95,depthWrite:false,blending:THREE.AdditiveBlending}));
  packets.visible=qualityLevel>0;group.add(packets);
 }
 const tint={universe:0xd4af6a,galaxy:0x8b5cf6,swarm:0x22d3ee,trust:0x34d399,economic:0xd4af6a,security:0xfb7185,intelligence:0x60a5fa}[currentMode];
 if(coreMat)coreMat.uniforms.uTint.value.setHex(tint);
 if(cage)cage.material.color.setHex(tint);
 if(!reduced()&&prevPos.size&&count){
  transition={start:performance.now(),from:nodes.map((n,i)=>prevPos.get(n.id)||positions[i].clone()),to:positions.map(p=>p.clone())};
 }else transition=null;
 if(selected>=count)selected=-1;
 renderInspect();
}
window.drawUniverse=drawUniverse;
function renderInspect(){
 const el=$('inspect');
 if(perfCount&&selected<0){
  el.innerHTML='<div class="eyebrow">Perf test harness</div><h3>'+perfCount+' synthetic test nodes</h3><p class="mut">These nodes are generated only for frame-rate measurement. They are not agents, missions or workspace data.</p><p class="small" id="perfStats">Measuring…</p>';
  return;
 }
 if(selected<0||!nodes[selected]){
  el.innerHTML='<h3>Inspect</h3><p class="mut">'+(nodes.length?'Select a node, use the node list, or press arrow keys on the canvas.':'No records for this environment yet. Sign in or open the DEMO workspace.')+'</p>';
  return;
 }
 const n=nodes[selected];
 el.innerHTML='<div class="eyebrow">'+esc(n.type)+'</div><h3>'+esc(n.label)+'</h3><p class="mut">'+esc(n.sub)+'</p>'
  +'<p class="small">Source: <span class="mono">'+esc(n.source.collection)+' / '+esc(n.source.id)+'</span>'+(n.source.demo?' <span class="tag">DEMO</span>':'')+(n.source.synthetic?' <span class="tag local">SYNTHETIC TEST</span>':'')+'</p>'
  +'<dl class="kv">'+n.fields.filter(f=>f[1]!==''&&f[1]!==undefined&&f[1]!==null).map(f=>'<dt>'+esc(f[0])+'</dt><dd>'+esc(f[1])+'</dd>').join('')+'</dl>'
  +'<div class="row" style="margin-top:12px"><button class="btn2 small" data-action="focusSelectedNode">Focus</button>'
  +(n.type!=='mission'&&n.type!=='proof record'&&n.type!=='security event'&&n.type!=='ledger account'?'<button class="btn2 small" data-action="openHash" data-arg0="openAgent" data-arg1="'+escAttr(n.id)+'" data-arg2="agents">Agent profile</button>':'')
  +(n.type==='mission'?'<button class="btn2 small" data-action="openHash" data-arg0="openMission" data-arg1="'+escAttr(n.id)+'" data-arg2="missions">Mission details</button>':'')
  +'</div>';
}
window.focusSelectedNode=()=>{if(selected>=0&&positions[selected])camGoal={theta,phi,radius:20,target:positions[selected].clone()}};
window.focusNodeById=id=>{
 if(!id)return;
 const i=nodes.findIndex(n=>n.id===String(id));
 if(i<0){drawUniverse()}
 const j=nodes.findIndex(n=>n.id===String(id));
 if(j<0)return;
 selected=j;$('uNodeSel').value=nodes[j].id;renderInspect();
 if(positions[j])camGoal={theta,phi,radius:20,target:positions[j].clone()};
};
function showFallback(message){
 const built=nodes.length?{nodes}:{nodes:buildNodes().nodes};
 nodes=built.nodes;
 $('uMode').textContent='WebGL unavailable — node list fallback';
 $('uFallback').classList.add('on');
 $('uFallback').innerHTML='<h3 style="font:700 16px var(--display);letter-spacing:.08em;text-transform:uppercase">3D unavailable</h3>'
  +'<p class="mut">'+esc(message||'Your browser could not create a WebGL context. Every record below is still available, and all registry views work without 3D.')+'</p>'
  +(nodes.length?nodes.slice(0,200).map((n,i)=>'<button class="btn2 small nodeBtn" data-action="selectFallbackNode" data-arg0="'+i+'">'+esc(n.label)+'</button>').join('')
   :'<div class="state">No records loaded yet. Sign in or open the DEMO workspace.</div>');
 renderInspect();
}
window.selectFallbackNode=i=>{selected=i;renderInspect()};
/* interaction */
let drag=null,pan=false,pinch=0,moved=0;
canvas.addEventListener('pointerdown',e=>{drag=[e.clientX,e.clientY];pan=e.shiftKey||e.button===2;moved=0;canvas.setPointerCapture(e.pointerId)});
canvas.addEventListener('contextmenu',e=>e.preventDefault());
addEventListener('pointerup',()=>drag=null);
canvas.addEventListener('pointermove',e=>{
 if(drag){
  const dx=e.clientX-drag[0],dy=e.clientY-drag[1];moved+=Math.abs(dx)+Math.abs(dy);
  if(pan&&camera){const right=new THREE.Vector3().setFromMatrixColumn(camera.matrix,0),up=new THREE.Vector3().setFromMatrixColumn(camera.matrix,1);
   target.addScaledVector(right,-dx*.045).addScaledVector(up,dy*.045)}
  else{theta-=dx*.005;phi=Math.max(.16,Math.min(2.9,phi-dy*.005))}
  drag=[e.clientX,e.clientY];camGoal=null;cam();return;
 }
});
canvas.addEventListener('wheel',e=>{e.preventDefault();radius=Math.max(11,Math.min(110,radius+e.deltaY*.032));camGoal=null;cam()},{passive:false});
canvas.addEventListener('touchmove',e=>{
 if(e.touches.length===2){const d=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
  if(pinch)radius=Math.max(13,Math.min(100,radius+(pinch-d)*.08));pinch=d;cam()}
},{passive:true});
canvas.addEventListener('touchend',()=>pinch=0);
const ray=new THREE.Raycaster(),mouse=new THREE.Vector2();
canvas.addEventListener('click',e=>{
 if(moved>6||!inst||!camera)return;
 const r=canvas.getBoundingClientRect();
 mouse.set(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1);
 ray.setFromCamera(mouse,camera);
 const hit=ray.intersectObject(inst)[0];
 if(hit&&hit.instanceId!==undefined){selected=hit.instanceId;$('uNodeSel').value=nodes[selected].id;renderInspect();window.focusSelectedNode()}
});
canvas.addEventListener('keydown',e=>{
 if(!nodes.length)return;
 if(e.key==='ArrowRight'||e.key==='ArrowDown'){e.preventDefault();selected=(selected+1)%nodes.length;renderInspect();$('uNodeSel').value=nodes[selected].id}
 if(e.key==='ArrowLeft'||e.key==='ArrowUp'){e.preventDefault();selected=(selected-1+nodes.length)%nodes.length;renderInspect();$('uNodeSel').value=nodes[selected].id}
 if(e.key==='Enter'){e.preventDefault();window.focusSelectedNode()}
 if(e.key==='Escape'){selected=-1;window.resetCam()}
});
function resize(){
 if(!renderer||!camera)return;
 const w=wrap.clientWidth,h=wrap.clientHeight;if(!w||!h)return;
 renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
}
addEventListener('resize',resize);
new ResizeObserver(resize).observe(wrap);
document.addEventListener('fullscreenchange',()=>setTimeout(resize,60));
let visible=true;
new IntersectionObserver(es=>visible=es[0].isIntersecting).observe(wrap);
let lastStateSig='',frames=0,fpsStart=performance.now(),fps=0,frameMs=0,lastT=0,adaptAt=0;
window.__perf={get fps(){return fps},get frameMs(){return frameMs},get nodes(){return nodes.length},get mode(){return currentMode},synthetic:perfCount};
function loop(t){
 requestAnimationFrame(loop);
 if(!webglOk||!renderer||!visible||document.hidden){lastT=t;return;}
 const dt=lastT?t-lastT:16.7;lastT=t;
 frames++;frameMs=frameMs*.92+dt*.08;
 if(t-fpsStart>=500){fps=Math.round(frames*1000/(t-fpsStart));frames=0;fpsStart=t;
  $('uPerf').textContent='FPS '+fps+' · '+frameMs.toFixed(1)+' ms · '+nodes.length+' nodes'+(perfCount?' · SYNTHETIC TEST':'');
  const ps=$('perfStats');if(ps)ps.textContent='FPS '+fps+' · avg frame '+frameMs.toFixed(2)+' ms · draw calls '+(renderer.info.render.calls)+' · triangles '+(renderer.info.render.triangles)+' · quality level '+qualityLevel;
  if(quality==='auto'&&t-adaptAt>1200){
   if(fps<28&&qualityLevel>0){qualityLevel--;applyQuality();adaptAt=t}
   else if(fps>57&&qualityLevel<2&&nodes.length<700){qualityLevel++;applyQuality();adaptAt=t}
  }
 }
 // pick up fresh workspace data without a hard dependency on load order
 const s=state();
 const sig=[(s.agents||[]).length,(s.missions||[]).length,(s.evidence||[]).length,(s.ledger||[]).length,(s.security||[]).length,s.orgId||''].join(':');
 if(sig!==lastStateSig){lastStateSig=sig;drawUniverse()}
 if(camGoal){
  theta+=(camGoal.theta-theta)*.07;phi+=(camGoal.phi-phi)*.07;radius+=(camGoal.radius-radius)*.07;
  target.lerp(camGoal.target,.07);cam();
  if(Math.abs(camGoal.radius-radius)<.05&&target.distanceTo(camGoal.target)<.05)camGoal=null;
 }
 if(transition&&inst){
  const k=Math.min(1,(t-transition.start)/900),ease=1-Math.pow(1-k,3);
  nodes.forEach((n,i)=>{positions[i].lerpVectors(transition.from[i],transition.to[i],ease)});
  if(k>=1)transition=null;
  drawUniversePositions(t);
 }else if(inst&&!reduced()){
  drawUniversePositions(t);
 }
 if(!reduced()){
  coreMat.uniforms.uTime.value=t*.001;
  core.rotation.y=t*.00022;cage.rotation.y=-t*.00016;cage.rotation.x=t*.00007;
  stars.rotation.y=t*.000008;if(dust)dust.rotation.y=-t*.00002;
  rings.forEach(r=>{r.rotation.z+=r.userData.spin;r.rotation.x+=r.userData.spin*.35});
  const glow=scene.getObjectByName('coreGlow');
  if(glow){const p=21+Math.sin(t*.0011)*2.4;glow.scale.set(p,p,1)}
  if(packets&&packetData.length){
   const attr=packets.geometry.getAttribute('position');
   packetData.forEach((p,k)=>{
    const a=p.a===-1?new THREE.Vector3():positions[p.a],b=p.b===-1?new THREE.Vector3():positions[p.b];
    if(!a||!b)return;
    const u=(t*.0001*p.speed*10+p.off)%1;
    const lift=Math.sin(u*Math.PI)*2.4;
    attr.setXYZ(k,a.x+(b.x-a.x)*u,a.y+(b.y-a.y)*u+lift,a.z+(b.z-a.z)*u);
   });
   attr.needsUpdate=true;
  }
 }
 renderer.render(scene,camera);
}
function drawUniversePositions(t){
 if(!inst)return;
 const visibleSet=visibleSetCache;
 const step=nodes.length>1200?3:1;
 const frame=Math.floor(t/16);
 nodes.forEach((n,i)=>{
  if(step>1&&(i+frame)%step!==0&&i!==selected)return;
  const active=['active','running','verification','high','critical'].includes(n.status);
  if(!transition&&!active&&i!==selected)return; // static nodes keep their instance matrix
  const pulse=reduced()?1:(i===selected?1.35+Math.sin(t*.005)*.12:active?1+Math.sin(t*.003+i)*.13:1);
  dummy.position.copy(positions[i]);
  if(!reduced()&&active)dummy.position.y+=Math.sin(t*.0016+i*1.7)*.22;
  dummy.rotation.set(hashStr(n.id)*3+(reduced()?0:t*.0004),hashStr(n.id+'r')*3,0);
  dummy.scale.setScalar(visibleSet.has(i)?baseScales[i]*.58*pulse:.0001);
  dummy.updateMatrix();inst.setMatrixAt(i,dummy.matrix);
 });
 inst.instanceMatrix.needsUpdate=true;
 if(halos){
  const attr=halos.geometry.getAttribute('position');
  nodes.forEach((n,i)=>attr.setXYZ(i,positions[i].x,positions[i].y,positions[i].z));
  attr.needsUpdate=true;
 }
}
if(webglOk){
 initScene();applyQuality();resize();cam();drawUniverse();requestAnimationFrame(loop);
}else{
 drawUniverse();
}

