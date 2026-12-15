const {chromium}=require('/home/hatch/workspace/playwright-tools/node_modules/playwright-core');
const fs=require('fs');
(async()=>{
 const exe=fs.readdirSync(process.env.HOME+'/.cache/ms-playwright').filter(d=>d.startsWith('chromium-')).sort().pop();
 const browser=await chromium.launch({executablePath:`${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`,args:['--no-sandbox','--use-gl=swiftshader']});
 const errors=[],report={};
 async function shot(w,h,name,mobile){
  const p=await browser.newPage({viewport:{width:w,height:h}});
  p.on('console',m=>{if(m.type()==='error')errors.push(name+': '+m.text())});
  p.on('pageerror',e=>errors.push(name+': '+e.message));
  // Identical deployed assets served locally (headless Chromium cannot reach workers.dev
  // through VM proxy); API calls routed to the live Worker.
  await p.route('**/api/**',async route=>{
    const u=new URL(route.request().url());
    const live='https://aethermind-staging.alexagent690.workers.dev'+u.pathname+u.search;
    try{
      const r=await fetch(live,{method:route.request().method(),headers:{'Content-Type':'application/json',...(route.request().headers().authorization?{Authorization:route.request().headers().authorization}:{})},body:route.request().postData()||undefined});
      route.fulfill({status:r.status,contentType:'application/json',body:await r.text()});
    }catch(e){route.fulfill({status:502,body:'{}'});}
  });
  await p.goto('http://localhost:8791/',{waitUntil:'networkidle'});
  await p.waitForTimeout(1200);
  if(mobile){await p.getByRole('button',{name:'Skip intro'}).click();}
  else{await p.getByRole('button',{name:'Enter the Universe'}).first().click();}
  await p.waitForTimeout(900);
  await p.getByRole('button',{name:'Enter the Universe'}).last().click();
  await p.waitForTimeout(4500);
  report[name+'Overflow']=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  report[name+'HeroFont']=await p.evaluate(()=>getComputedStyle(document.querySelector('.hero h1')).fontFamily);
  await p.screenshot({path:'screenshots/'+name+'.png'});
  await p.close();
 }
 await shot(1440,1000,'live-phase13-desktop',false);
 await shot(390,844,'live-phase13-mobile',true);
 report.errors=errors;
 console.log(JSON.stringify(report,null,2));
 await browser.close();
})();
