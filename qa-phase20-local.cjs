process.env.NODE_PATH = process.env.HOME + '/workspace/playwright-tools/node_modules';
require('module').Module._initPaths();
const { chromium } = require('playwright-core');
const fs=require('fs'),http=require('http'),path=require('path');
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png'};
const server=http.createServer((req,res)=>{let p=decodeURIComponent(new URL(req.url,'http://x').pathname);
 if(p.endsWith('/'))p+='index.html';
 const f=path.join(__dirname,'public',p);
 if(!f.startsWith(path.join(__dirname,'public'))||!fs.existsSync(f)){res.writeHead(404);return res.end('nf')}
 res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(res)});
(async()=>{await new Promise(r=>server.listen(8801,r));
 const exe=fs.readdirSync(process.env.HOME+'/.cache/ms-playwright').filter(d=>d.startsWith('chromium-')).sort().pop();
 const browser=await chromium.launch({executablePath:`${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`,args:['--no-sandbox']});
 const errors=[],out={};
 for(const [name,w,h] of [['desktop',1440,1000],['mobile',390,844]]){
  const ctx=await browser.newContext({viewport:{width:w,height:h}});const page=await ctx.newPage();
  page.on('console',m=>{if(m.type()==='error')errors.push(name+': '+m.text())});
  page.on('pageerror',e=>errors.push(name+': '+e.message));
  await page.goto('http://localhost:8801/sale/',{waitUntil:'networkidle'});
  out[name]=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth,
    h1:document.querySelector('h1').textContent.trim(),offer:!!document.getElementById('oCompose')}));
  await page.screenshot({path:`screenshots/phase20-sale-${name}.png`});await page.fill('#oName','QA Buyer');await page.fill('#oOffer','Test offer');
  await page.click('#oCopy');await page.waitForTimeout(300);
  out[name].msg=await page.textContent('#oMsg');
  await ctx.close();}
 console.log(JSON.stringify({out,errors},null,1));
 await browser.close();server.close()})().catch(e=>{console.error(e);process.exit(1)});
