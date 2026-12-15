const {chromium}=require('playwright-core');
const fs=require('fs');
(async()=>{
 const exe=fs.readdirSync(process.env.HOME+'/.cache/ms-playwright').filter(d=>d.startsWith('chromium-')).sort().pop();
 const browser=await chromium.launch({executablePath:`${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`,args:['--no-sandbox','--use-gl=swiftshader']});
 const errors=[],report={};
 async function page(w,h){const p=await browser.newPage({viewport:{width:w,height:h}});
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('pageerror',e=>errors.push(e.message));return p}
 // desktop intro + hero
 let p=await page(1440,1000);
 const t0=Date.now();
 await p.goto('http://localhost:8791/',{waitUntil:'networkidle'});
 report.loadMs=Date.now()-t0;
 await p.waitForTimeout(1400);
 await p.screenshot({path:'screenshots/nexus-intro.png'});
 await p.getByRole('button',{name:'Enter the Universe'}).first().click();
 await p.waitForTimeout(1100);
 await p.getByRole('button',{name:'Enter the Universe'}).click(); // demo login in hero
 await p.waitForTimeout(5000);
 report.uMode=await p.locator('#uMode').innerText();
 report.hAgents=await p.locator('#hAgents').innerText();
 await p.screenshot({path:'screenshots/nexus-desktop.png'});
 // module screenshots + overflow
 for(const [id,name] of [['agents','nexus-agents'],['missions','nexus-missions'],['economy','nexus-economy'],['security','nexus-security'],['trust','nexus-trust'],['proof','nexus-proof']]){
   await p.locator('#'+id).scrollIntoViewIfNeeded();await p.waitForTimeout(900);
   await p.screenshot({path:'screenshots/'+name+'.png'});
 }
 report.overflowDesktop=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 report.sections=await p.evaluate(()=>[...document.querySelectorAll('section')].map(s=>s.id));
 report.navDead=await p.evaluate(()=>[...document.querySelectorAll('#mainNav a')].filter(a=>!document.querySelector(a.getAttribute('href'))).map(a=>a.getAttribute('href')));
 const txt=await p.locator('body').innerText();
 report.demoLabelled=txt.includes('DEMO');report.simLabelled=txt.includes('SIMULATION');report.sale=txt.includes('make an offer');
 report.trustSvg=await p.locator('#trustSvg').count();
 // full flow: create agent, mission, transition, swarm, ledger, scan, stop/release
 await p.locator('#agents').scrollIntoViewIfNeeded();
 await p.fill('#aName','Nexus QA Agent');await p.fill('#aCaps','research, verification');await p.fill('#aCat','researcher');await p.fill('#aDesc','QA created agent');
 await p.getByRole('button',{name:'Create agent'}).click();await p.waitForTimeout(1800);
 report.agentCreated=(await p.locator('#agentList').innerText()).includes('Nexus QA Agent');
 await p.fill('#mTitle','Nexus QA mission');await p.fill('#mCaps','research');
 await p.getByRole('button',{name:'Create draft'}).click();await p.waitForTimeout(1800);
 report.missionCreated=(await p.locator('#missionList').innerText()).includes('Nexus QA mission');
 await p.getByRole('button',{name:'Move to published'}).first().click();await p.waitForTimeout(1500);
 await p.getByRole('button',{name:'Run swarm sim'}).first().click();await p.waitForTimeout(2000);
 report.swarm=(await p.locator('#swarmOut').innerText()).slice(0,120);
 await p.getByRole('button',{name:'Authorize simulation entry'}).click();await p.waitForTimeout(1500);
 report.ledger=(await p.locator('#ledgerOut').innerText()).slice(0,100);
 await p.getByRole('button',{name:'Run security scan'}).click();await p.waitForTimeout(1800);
 await p.getByRole('button',{name:'Activate stop'}).click();await p.waitForTimeout(1500);
 report.stopActive=(await p.locator('#stopState').innerText()).includes('ACTIVE');
 await p.getByRole('button',{name:'Release stop'}).click();await p.waitForTimeout(1500);
 report.stopReleased=!(await p.locator('#stopState').innerText()).includes('ACTIVE');
 report.fps=await p.evaluate(()=>new Promise(res=>{let n=0;const s=performance.now();function f(){n++;if(performance.now()-s<2000)requestAnimationFrame(f);else res(Math.round(n/2))}requestAnimationFrame(f)}));
 await p.close();
 // mobile (intro skipped via session? new context shows intro)
 p=await page(390,844);
 await p.goto('http://localhost:8791/',{waitUntil:'networkidle'});
 await p.waitForTimeout(900);
 await p.getByRole('button',{name:'Skip intro'}).click();await p.waitForTimeout(1000);
 await p.getByRole('button',{name:'Enter the Universe'}).click();await p.waitForTimeout(4500);
 await p.screenshot({path:'screenshots/nexus-mobile.png'});
 await p.locator('#universeWrap').scrollIntoViewIfNeeded();await p.waitForTimeout(1200);
 await p.screenshot({path:'screenshots/nexus-mobile-universe.png'});
 report.overflowMobile=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 report.mobileUMode=await p.locator('#uMode').innerText();
 await p.close();
 // tablet
 p=await page(834,1112);
 await p.goto('http://localhost:8791/',{waitUntil:'networkidle'});
 await p.waitForTimeout(700);
 await p.getByRole('button',{name:'Skip intro'}).click();await p.waitForTimeout(900);
 await p.screenshot({path:'screenshots/nexus-tablet.png'});
 report.overflowTablet=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 await p.close();
 console.log(JSON.stringify({report,consoleErrors:errors},null,1));
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
