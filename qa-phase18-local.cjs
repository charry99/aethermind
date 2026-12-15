// Phase 18 local visual QA: static assets + mocked API (no live email, no deploy).
const { chromium } = require('playwright-core');
const fs = require('fs'); const http = require('http'); const path = require('path');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(__dirname, 'public', p);
  if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
(async () => {
  await new Promise(r => server.listen(8798, r));
  const exe = fs.readdirSync(process.env.HOME + '/.cache/ms-playwright').filter(d => d.startsWith('chromium-')).sort().pop();
  const browser = await chromium.launch({ executablePath: `${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`, args: ['--no-sandbox', '--use-gl=swiftshader'] });
  const errors = []; const out = {};
  async function shot(name, w, h) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    page.on('console', m => { if (m.type() === 'error') errors.push(name + ': ' + m.text()); });
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    await page.route('**/api/**', route => {
      const url = route.request().url();
      const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.includes('/api/health')) return json(200, { ok: true, mode: 'staging', dataMode: 'normalized', finance: 'simulation-only', mainnet: false });
      return json(401, { error: 'sign in required' });
    });
    await page.goto('http://localhost:8798/?verifyToken=' + 'a'.repeat(64) + '#auth', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const skip = page.getByRole('button', { name: /skip intro/i });
    if (await skip.count()) { await skip.first().click().catch(() => {}); await page.waitForTimeout(800); }
    out[name] = await page.evaluate(() => ({
      urlHasToken: location.search.includes('verifyToken'),
      tokenPrefilled: document.getElementById('verifyToken').value.length === 64,
      recoveryMsg: document.getElementById('recoveryMsg').textContent,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    await page.locator('#auth').scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await page.screenshot({ path: 'screenshots/' + name });
    await page.close();
  }
  await shot('phase18-desktop.png', 1440, 1000);
  await shot('phase18-mobile.png', 390, 844);
  console.log(JSON.stringify({ out, consoleErrors: errors }, null, 2));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
