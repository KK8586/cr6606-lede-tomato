// Run with: node tests/browser.test.mjs
// CI installs a pinned Playwright package and its Chromium browser beforehand.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const www = new URL('../package/tomato-manager/files/www/', import.meta.url);
const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/index.html', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8']
].map(async ([url, file, type]) => [url, { body: await readFile(new URL(file, www)), type }])));

const zero = '0'.repeat(32);
const password = randomBytes(16).toString('hex'); // Mock fixture, never a device credential.
const token = randomBytes(16).toString('hex');
const xss = '<img src=x onerror="globalThis.__xssExecuted=true">';
const saveError = `Cannot commit hostname configuration ${xss}`;
const state = { active: false, expired: false, failSave: false, hostname: 'mock-cr6606', destroyed: 0 };
const calls = [];
const serverErrors = [];
const pageErrors = [];
let browser;
let page;

function respond(response, id, code, data = {}) {
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, result: [code, data] }));
}

const server = createServer(async (request, response) => {
  try {
    if (request.url === '/ubus' && request.method === 'POST') {
      assert.equal(request.headers.cookie, undefined, 'RPC must not use cookie credentials');
      assert.match(request.headers['content-type'] ?? '', /^application\/json(?:;|$)/);
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        assert.ok(body.length <= 8192, 'Unexpectedly large mock RPC request');
      }
      const rpc = JSON.parse(body);
      assert.equal(rpc.jsonrpc, '2.0');
      assert.equal(rpc.method, 'call');
      assert.equal(rpc.params.length, 4);
      const [sid, object, method, args] = rpc.params;
      calls.push(`${object}.${method}`); // Do not retain passwords or tokens in diagnostics.
      if (object === 'session' && method === 'login') {
        assert.equal(sid, zero);
        assert.equal(args.username, 'root');
        assert.equal(args.timeout, 300);
        if (args.password !== password) return respond(response, rpc.id, 6);
        state.active = true;
        state.expired = false;
        return respond(response, rpc.id, 0, { ubus_rpc_session: token, timeout: 300 });
      }
      assert.equal(sid, token, 'Protected RPC must use the issued session');
      if (!state.active || state.expired) return respond(response, rpc.id, 6);
      if (object === 'session' && method === 'destroy') {
        state.active = false;
        state.destroyed++;
        return respond(response, rpc.id, 0);
      }
      if (object === 'system' && method === 'board') {
        return respond(response, rpc.id, 0, { model: xss, kernel: 'mock-kernel', release: { description: 'Mock LEDE browser fixture' } });
      }
      if (object === 'system' && method === 'info') {
        return respond(response, rpc.id, 0, { hostname: state.hostname, uptime: 3661, memory: { available: 67108864 }, load: [65536, 32768, 0] });
      }
      if (object === 'network.interface.wan' && method === 'status') {
        return respond(response, rpc.id, 0, { up: true, proto: 'dhcp', l3_device: 'mock-wan', 'ipv4-address': [{ address: '192.0.2.2', mask: 24 }] });
      }
      if (object === 'tomato.manager' && method === 'get_hostname') {
        assert.deepEqual(args, {});
        return respond(response, rpc.id, 0, { ok: true, hostname: state.hostname, runtime: state.hostname });
      }
      if (object === 'tomato.manager' && method === 'set_hostname') {
        assert.deepEqual(Object.keys(args), ['hostname']);
        assert.match(args.hostname, /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/);
        if (state.failSave) return respond(response, rpc.id, 0, { ok: false, error: saveError, hostname: state.hostname, runtime: state.hostname });
        state.hostname = args.hostname;
        return respond(response, rpc.id, 0, { ok: true, hostname: state.hostname, runtime: state.hostname });
      }
      assert.fail(`Unexpected RPC method: ${object}.${method}`);
    }
    const asset = request.method === 'GET' ? assets.get(request.url) : undefined;
    if (asset) {
      // Serve the original HTML unchanged: its CSP remains enabled in Chromium.
      response.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
      response.end(asset.body);
    } else {
      response.writeHead(404);
      response.end('Not found');
    }
  } catch (error) {
    serverErrors.push(error);
    if (!response.headersSent) response.writeHead(500);
    response.end('Mock server assertion failed');
  }
});

async function waitText(id, expected) {
  await page.waitForFunction(({ id, expected }) => document.getElementById(id)?.textContent.includes(expected), { id, expected });
}
async function expectHidden(id, expected) {
  await page.waitForFunction(({ id, expected }) => document.getElementById(id)?.hidden === expected, { id, expected });
}
async function login() {
  await page.locator('#password').fill(password);
  await page.locator('#login-button').click();
  await expectHidden('dashboard', false);
  await waitText('global-message', '状态已更新');
  await page.waitForFunction(() => !document.getElementById('refresh-button').disabled);
}

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(); // No bypassCSP option or injected application script.
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await expectHidden('dashboard', true);
  assert.match(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /script-src 'self'/);
  assert.equal(await page.locator('#login-button').isVisible(), true);

  // An incorrect password never reveals the dashboard or system data.
  await page.locator('#password').fill(`incorrect-${randomBytes(8).toString('hex')}`);
  await page.locator('#login-button').click();
  await waitText('login-message', '会话已失效或权限不足');
  await expectHidden('dashboard', true);
  assert.equal(await page.locator('#system-rows').textContent(), '');

  // Login and actual DOM rendering of overview/WAN and hostile device strings.
  await login();
  await expectHidden('login-view', true);
  assert.ok((await page.locator('#system-rows').textContent()).includes(xss));
  assert.ok((await page.locator('#wan-rows').textContent()).includes('192.0.2.2/24'));
  assert.equal(await page.locator('#system-rows img').count(), 0);
  assert.equal(await page.evaluate(() => globalThis.__xssExecuted), undefined);

  await page.locator('#nav-hostname').click();
  await expectHidden('hostname-page', false);
  await expectHidden('overview-page', true);
  assert.equal(await page.locator('#nav-hostname').getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('#hostname').inputValue(), 'mock-cr6606');

  // Successful save must update persistent and runtime values in the rendered UI.
  await page.locator('#hostname').fill('browser-cr6606');
  await page.locator('#save-button').click();
  await waitText('save-message', '已保存并生效：browser-cr6606');
  assert.equal(state.hostname, 'browser-cr6606');
  assert.equal(await page.locator('#hostname-rows td').allTextContents().then(values => values.join('|')), 'browser-cr6606|browser-cr6606');

  // HTTP/RPC success with business failure must never appear as saved.
  state.failSave = true;
  await page.locator('#hostname').fill('must-not-be-saved');
  await page.locator('#save-button').click();
  await waitText('save-message', saveError);
  const failureMessage = await page.locator('#save-message').textContent();
  assert.equal(failureMessage.includes('已保存并生效'), false);
  assert.equal(state.hostname, 'browser-cr6606');
  assert.equal(await page.locator('#save-message img').count(), 0);
  assert.equal(await page.evaluate(() => globalThis.__xssExecuted), undefined);

  // Exit destroys the device session and removes previously rendered private state.
  const destroyedResponse = page.waitForResponse(response => response.url() === `${origin}/ubus` && response.request().postDataJSON()?.params?.[2] === 'destroy');
  await page.locator('#logout-button').click();
  await expectHidden('dashboard', true);
  await expectHidden('login-view', false);
  await page.waitForFunction(() => document.getElementById('login-message').textContent.includes('已退出登录'));
  // Wait for the native destroy response, rather than only the immediate DOM change.
  await destroyedResponse;
  assert.equal(state.destroyed, 1);
  assert.equal(await page.locator('#system-rows').textContent(), '');
  assert.equal(await page.locator('#hostname').inputValue(), '');

  // Backend session expiration must return a logged-in user to the login view.
  await login();
  state.expired = true;
  await page.locator('#nav-overview').click();
  await page.locator('#refresh-button').click();
  await expectHidden('dashboard', true);
  await expectHidden('login-view', false);
  await waitText('login-message', '会话已失效或权限不足');
  assert.equal(await page.locator('#system-rows').textContent(), '');
  assert.ok(calls.includes('tomato.manager.set_hostname'));
  assert.ok(calls.includes('session.destroy'));
  assert.deepEqual(serverErrors.map(error => error.message), []);
  assert.deepEqual(pageErrors, []);
  console.log('Browser integration passed: incorrect password, login, overview/WAN, literal XSS strings, hostname navigation/save/failure, logout, expired session; original CSP enabled.');
} catch (error) {
  if (page && !page.isClosed()) {
    const results = new URL('../test-results/', import.meta.url);
    await mkdir(results, { recursive: true });
    await page.screenshot({ path: fileURLToPath(new URL('browser-failure.png', results)), fullPage: true }).catch(() => {});
  }
  console.error('Browser integration failed; screenshot is saved in test-results/browser-failure.png when a page was available.');
  if (serverErrors.length) console.error('Mock server errors:', serverErrors.map(item => item.message));
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}
