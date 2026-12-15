const {chromium}=require('playwright-core');
const fs=require('fs');
(async()=>{
 const exe=fs.readdirSync(process.env.HOME+'/.cache/ms-playwright').filter(d=>d.startsWith('chromium-')).sort().pop();
 const browser=await chromium.launch({executablePath:`${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`,args:['--no-sandbox','--use-gl=swiftshader']});
 const errors=[];
 async function shot(name,w,h,fn){
   const page=await browser.newPage({viewport:{width:w,height:h}});
   page.on('console',m=>{if(m.type()==='error')errors.push(name+': '+m.text())});
   page.on('pageerror',e=>errors.push(name+': '+e.message));
   await page.goto('http://localhost:8791/',{waitUntil:'networkidle'});
   await page.getByRole('button',{name:'Explore the DEMO Universe'}).click();
   await page.waitForTimeout(4500);
   if(fn)await fn(page);
   await page.screenshot({path:'screenshots/'+name});
   const txt=await page.locator('body').innerText();
   console.log(name,'demoVisible=',txt.includes('DEMO'),'agentsVisible=',txt.includes('Planner Prime'));
   await page.close();
 }
 await shot('phase12-desktop.png',1440,1000);
 await shot('phase12-hero.png',1440,1000,async p=>{await p.locator('#universeSec').scrollIntoViewIfNeeded();await p.waitForTimeout(1500)});
 await shot('phase12-mobile.png',390,844);
 console.log('consoleErrors=',JSON.stringify(errors));
 await browser.close();
})();
