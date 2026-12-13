import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const url = new URL('../package/tomato-manager/files/www/app.js', import.meta.url);
const source = await readFile(url, 'utf8');
const { createClient, validHostname, confirmSaved, hostnameReadError, text, AuthError, IDLE_MS } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const ZERO = '0'.repeat(32);
const SID = 'a123456789abcdef0123456789abcdef';
function transport(handler) {
  const requests = [];
  return { requests, fetchImpl: async (path, init) => {
    const body = JSON.parse(init.body);
    requests.push({ path, init, body });
    const result = await handler(body, requests.length);
    return { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
  } };
}
test('login uses zero SID; protected calls and logout use current SID without cookies', async () => {
  const fake = transport(body => body.params[2] === 'login' ? [0, { ubus_rpc_session: SID }] : [0, {}]);
  const client = createClient(fake);
  await client.login('a secret');
  await client.call('tomato.manager', 'set_hostname', { hostname: 'router-1' });
  await client.logout();
  assert.deepEqual(fake.requests[0].body.params, [ZERO, 'session', 'login', { username: 'root', password: 'a secret', timeout: 300 }]);
  assert.deepEqual(fake.requests[1].body.params, [SID, 'tomato.manager', 'set_hostname', { hostname: 'router-1' }]);
  assert.deepEqual(fake.requests[2].body.params, [SID, 'session', 'destroy', {}]);
  for (const request of fake.requests) {
    assert.equal(request.path, '/ubus');
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.credentials, 'omit');
    assert.equal(request.init.headers['Content-Type'], 'application/json');
    assert.equal(request.body.method, 'call');
  }
  await assert.rejects(client.call('system', 'info'), AuthError);
  assert.equal(fake.requests.length, 3);
});
test('permission/session failure invalidates local token and requires login', async () => {
  const fake = transport((body, n) => n === 1 ? [0, { ubus_rpc_session: SID }] : [6]);
  const client = createClient(fake);
  await client.login('pass');
  await assert.rejects(client.call('system', 'info'), AuthError);
  await assert.rejects(client.call('system', 'board'), AuthError);
  assert.equal(fake.requests.length, 2);
});
test('failed logout still clears local token', async () => {
  const fake = transport((body, n) => n === 1 ? [0, { ubus_rpc_session: SID }] : [7]);
  const client = createClient(fake);
  await client.login('pass');
  await assert.rejects(client.logout(), /ubus 7/);
  await assert.rejects(client.call('system', 'info'), AuthError);
});
test('malformed JSON, mismatched ID and RPC errors are never accepted as success', async () => {
  for (const response of [
    { status: 200, ok: true, json: async () => { throw new Error('bad JSON'); } },
    { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id: 999, result: [0, {}] }) },
    { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method unavailable' } }) },
    { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: {} }) },
    { status: 503, ok: false }
  ]) {
    const client = createClient({ fetchImpl: async () => response });
    await assert.rejects(client.login('pass'));
    await assert.rejects(client.call('system', 'info'), AuthError);
  }
});
test('request timeout aborts transport and produces actionable error', async () => {
  let aborted = false;
  const client = createClient({ timeoutMs: 5, fetchImpl: (_path, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); });
  }) });
  await assert.rejects(client.login('pass'), /请求超时/);
  assert.equal(aborted, true);
});
test('hostname labels reject shell syntax, HTML, Unicode, leading/trailing hyphens and oversize labels', () => {
  for (const name of ['x', 'router-1', 'A'.repeat(63), '0']) assert.equal(validHostname(name), true, name);
  for (const name of ['', '-x', 'x-', 'a'.repeat(64), 'a.b', '路由器', 'a b', 'a\n', '$(id)', '<img src=x>', 'a;reboot', null, 123]) assert.equal(validHostname(name), false, String(name));
});
test('device strings and error messages are literal text, never HTML', () => {
  const payload = '<img src=x onerror=alert(1)>&"\'';
  const node = { textContent: '', set innerHTML(_) { throw new Error('unsafe HTML sink'); } };
  text(node, payload);
  assert.equal(node.textContent, payload);
  text(node, null);
  assert.equal(node.textContent, '不可用');
  assert.doesNotMatch(source, /\.innerHTML|\beval\s*\(|insertAdjacentHTML|localStorage|sessionStorage|document\.cookie/);
});
test('session is not restored by a new client or after explicit local clear', async () => {
  const fake = transport(() => [0, { ubus_rpc_session: SID }]);
  const client = createClient(fake);
  await client.login('pass');
  await assert.rejects(createClient(fake).call('system', 'info'), AuthError);
  client.clear();
  await assert.rejects(client.call('system', 'info'), AuthError);
  assert.equal(IDLE_MS, 5 * 60 * 1000);
  assert.doesNotMatch(source, /setInterval/);
});
test('late login cannot resurrect a cleared session', async () => {
  let release;
  const client = createClient({ fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.params[2] === 'login') await new Promise(resolve => { release = resolve; });
    return { status: 200, ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result: [0, { ubus_rpc_session: SID }] }) };
  } });
  const pending = client.login('pass');
  client.clear(); release();
  await assert.rejects(pending, AuthError);
  await assert.rejects(client.call('system', 'info'), AuthError);
});
test('save success requires matching persistent and runtime values; backend errors survive as literal text', () => {
  assert.equal(confirmSaved({ ok: true, hostname: 'new', runtime: 'new' }, 'new'), 'new');
  for (const value of [undefined, {}, { ok: false }, { ok: true, hostname: 'new', runtime: 'old' }, { ok: true, hostname: 'old', runtime: 'new' }]) assert.throws(() => confirmSaved(value, 'new'));
  const detail = '<script>bad</script> commit failed';
  assert.throws(() => confirmSaved({ ok: false, error: detail }, 'new'), { message: detail });
});
test('hostname reads distinguish backend errors and inconsistent values from transport success', () => {
  assert.equal(hostnameReadError({ ok: true, hostname: 'router', runtime: 'router' }), null);
  const error = '<img src=x> permission denied';
  assert.equal(hostnameReadError({ ok: false, error }), error);
  assert.equal(hostnameReadError({ ok: false, hostname: 'disk', runtime: 'live', error: 'runtime differs' }), 'runtime differs');
  for (const value of [undefined, {}, { hostname: 'router', runtime: 'router' }, { ok: true, hostname: null, runtime: null }, { ok: true, hostname: 'disk', runtime: 'live' }]) assert.equal(typeof hostnameReadError(value), 'string');
});
test('HTML enforces local assets and blocks browser form navigation', async () => {
  const html = await readFile(new URL('../package/tomato-manager/files/www/index.html', import.meta.url), 'utf8');
  assert.match(html, /type="module" src="app\.js"/);
  assert.match(html, /default-src 'none'/);
  for (const directive of ["script-src 'self'", "style-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(html.includes(directive));
  assert.doesNotMatch(html, /https?:\/\/|\son\w+\s*=|<iframe/i);
});
