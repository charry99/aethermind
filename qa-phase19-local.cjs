// Phase 19 local visual QA: static assets + mocked ops API (labelled mock data,
// shape copied from opsDashboard()). No deploy, no live data claim.
process.env.NODE_PATH = process.env.HOME + '/workspace/playwright-tools/node_modules';
require('module').Module._initPaths();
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
const dashboard = { schemaApplied: true,
  health: { status: 'degraded', checks: [
    { name: 'database', status: 'ok' }, { name: 'migrations', status: 'ok' },
    { name: 'tables', status: 'ok' }, { name: 'email_outbox', status: 'degraded' },
    { name: 'jobs', status: 'ok' }, { name: 'ledger', status: 'ok' }, { name: 'providers', status: 'ok' }] },
  persisted: { last24h: { requests: 128, serverErrors: 2, errorRate: 0.0156 },
    byRoute24h: [{ method: 'GET', route: '/api/health/ready', requests: 60, errors: 0, avgDurationMs: 4.2 },
      { method: 'GET', route: '/api/ops/dashboard', requests: 12, errors: 0, avgDurationMs: 18.5 }] },
  recentErrors: [{ at: new Date().toISOString(), method: 'POST', route: '/api/missions', status: 500, errorCode: 'http_500' }],
  alerts: [{ severity: 'medium', status: 'firing', summary: 'Email outbox has dead letters', deliveryStatus: 'not_configured' }],
  synthetic24h: { recordedChecks: 24, okChecks: 23, okRate: 0.9583 },
  backups: [{ kind: 'drill', status: 'success', rows: 934, finishedAt: new Date().toISOString() }],
  providers: { alertWebhook: false } };
(async () => {
  await new Promise(r => server.listen(8799, r));
  const exe = fs.readdirSync(process.env.HOME + '/.cache/ms-playwright').filter(d => d.startsWith('chromium-')).sort().pop();
  const browser = await chromium.launch({ executablePath: `${process.env.HOME}/.cache/ms-playwright/${exe}/chrome-linux64/chrome`, args: ['--no-sandbox', '--use-gl=swiftshader'] });
  const errors = []; const out = {};
  async function shot(name, w, h) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    await ctx.addCookies([{ name: 'am_csrf', value: 'qa-csrf', domain: 'localhost', path: '/' }]);
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.push(name + ': ' + m.text()); });
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    await page.route('**/api/**', route => {
      const url = route.request().url();
      const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.includes('/api/ops/dashboard')) return json(200, { dashboard });
      if (url.includes('/api/health')) return json(200, { ok: true, mode: 'staging', dataMode: 'normalized', finance: 'simulation-only', mainnet: false });
      if (url.includes('/api/me')) return json(200, { user: { id: 'usr_qa', name: 'QA Admin', email: 'qa@example.local' }, orgs: [], platformAdmin: true });
      return json(401, { error: 'sign in required' });
    });
    await page.goto('http://localhost:8799/#admin', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const skip = page.getByRole('button', { name: /skip intro/i });
    if (await skip.count()) { await skip.first().click().catch(() => {}); await page.waitForTimeout(600); }
    await page.evaluate(() => window.loadOps(false));
    await page.waitForTimeout(500);
    out[name] = await page.evaluate(() => ({
      opsText: document.getElementById('opsOut').textContent.slice(0, 400),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    await page.locator('#opsOut').scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'screenshots/' + name });
    await ctx.close();
  }
  await shot('phase19-desktop.png', 1440, 1000);
  await shot('phase19-mobile.png', 390, 844);
  console.log(JSON.stringify({ out, consoleErrors: errors }, null, 2));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
