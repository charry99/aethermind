const {chromium}=require('playwright-core');const fs=require('fs');
(async()=>{
 const exe=fs.readdirSync(process.env.HOME+'/.cache/ms-playwright').filter(d=>d.startsWith('chromium-')).sort().pop();
 const browser=await chromium.launch({executablePath:`${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`,args:['--no-sandbox','--use-gl=swiftshader']});
 const errors=[],report={};
 async function shot(w,h,name,mobile){
  const p=await browser.newPage({viewport:{width:w,height:h}});
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('pageerror',e=>errors.push(e.message));
  await p.goto('http://localhost:8791/',{waitUntil:'networkidle'});
  await p.waitForTimeout(1200);
  if(mobile){await p.getByRole('button',{name:'Skip intro'}).click();}
  else{await p.getByRole('button',{name:'Enter the Universe'}).first().click();}
  await p.waitForTimeout(900);
  await p.getByRole('button',{name:'Enter the Universe'}).last().click();
  await p.waitForTimeout(4500);
  report[name+'Overflow']=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  report[name+'HeroFont']=await p.evaluate(()=>getComputedStyle(document.querySelector('.hero h1')).fontFamily);
  report[name+'NavFont']=await p.evaluate(()=>getComputedStyle(document.querySelector('nav a')).fontFamily);
  report[name+'BodyFont']=await p.evaluate(()=>getComputedStyle(document.body).fontFamily);
  report[name+'OrbitronLoaded']=await p.evaluate(()=>document.fonts.check("900 30px Orbitron"));
  await p.screenshot({path:'screenshots/'+name+'.png'});
  if(!mobile){await p.locator('#agents').scrollIntoViewIfNeeded();await p.waitForTimeout(900);await p.screenshot({path:'screenshots/live-nexus-tech-agents.png'});}
  await p.close();
 }
 await shot(1440,1000,'live-nexus-tech-desktop',false);
 await shot(390,844,'live-nexus-tech-mobile',true);
 report.errors=errors;
 console.log(JSON.stringify(report,null,2));
 await browser.close();
})();
