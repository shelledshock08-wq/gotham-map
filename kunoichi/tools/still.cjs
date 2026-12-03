// Headless render check for the Authentic Kunoichi lens: serves the repo, opens the lens on a test image
// (?local&cpu&debug&mirror=0&src=...), takes a screenshot and prints the body-tracking state plus any
// page errors.
//
//   IMG=path/to/image node kunoichi/tools/still.cjs out.png [extraQuery]
//
// Needs kunoichi/vendor (node kunoichi/desktop/fetch-assets.mjs) and Playwright's Chromium.
// Runs with a desktop user agent, so mobile-only code paths are not exercised.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const IMG = path.resolve(process.env.IMG || path.join(__dirname, 'testmedia', 'pose.jpg'));
const OUT = path.resolve(process.argv[2] || 'still.png');
const EXTRA = process.argv[3] || '';
const PORT = Number(process.env.PORT || 8766);
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream',
};

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/testimg')) {
    res.writeHead(200, { 'content-type': IMG.endsWith('.png') ? 'image/png' : 'image/jpeg' });
    return res.end(fs.readFileSync(IMG));
  }
  const p = path.normalize(path.join(ROOT, decodeURIComponent(req.url.split('?')[0])));
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream' });
    res.end(d);
  });
});

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 520, height: 920 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/W1027|I1027|INFO:|GL Driver|gl_context|inference_feedback|xnnpack/i.test(m.text())) {
      errs.push('err: ' + m.text().slice(0, 200));
    }
  });
  const base = `http://127.0.0.1:${PORT}`;
  await page.goto(`${base}/kunoichi/index.html?local&cpu&debug&mirror=0&src=${base}/testimg${EXTRA}`);
  await page.waitForFunction(() => window.__lens && window.__lens.frames > 3, null, { timeout: 180000 });
  await page.waitForFunction(() => window.__lens.tracker.segState === 'ready' && window.__lens.state.maskOn >= 1, null, { timeout: 300000 });
  if (!/hands=0/.test(EXTRA)) await page.waitForFunction(() => window.__lens.tracker.handTask || !window.__lens.tracker.wantHands, null, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await page.evaluate(() => document.body.classList.add('clean'));
  await page.waitForTimeout(300);
  await page.screenshot({ path: OUT });
  console.log('body', JSON.stringify(await page.evaluate(() => window.__lens.body)), 'hands', await page.evaluate(() => window.__lens.hands), 'touch', await page.evaluate(() => window.__lens.touch), 'lag', await page.evaluate(() => window.__lens.lag), 'errors', errs.length ? JSON.stringify(errs) : 'none');
  await browser.close();
  server.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
