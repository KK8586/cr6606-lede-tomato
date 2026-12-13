const ZERO_SID = '00000000000000000000000000000000';
export const IDLE_MS = 300000;
export class RpcError extends Error {
  constructor(message, code) { super(message); this.name = 'RpcError'; this.code = code; }
}
export class AuthError extends RpcError {
  constructor(message = '会话已失效或权限不足，请重新登录。') { super(message, 6); this.name = 'AuthError'; }
}
export function validHostname(value) {
  return typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(value);
}
export function confirmSaved(result, hostname) {
  if (result?.ok !== true || result.hostname !== hostname || result.runtime !== hostname) {
    throw new RpcError(typeof result?.error === 'string' && result.error ? result.error : '设备未确认持久配置与运行值均已更新，请重新读取状态。');
  }
  return result.hostname;
}
export function hostnameReadError(result) {
  if (result?.ok !== true) return typeof result?.error === 'string' && result.error ? result.error : '主机名状态读取失败，或持久配置与运行值不一致。';
  if (typeof result.hostname !== 'string' || typeof result.runtime !== 'string' || result.hostname !== result.runtime) return '主机名响应不完整，或持久配置与运行值不一致。';
  return null;
}
export function text(node, value) {
  node.textContent = value == null ? '不可用' : String(value);
}
export function createClient({ fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  let sid = null;
  let sequence = 0;
  let generation = 0;
  async function request(token, object, method, args) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const id = ++sequence;
    try {
      const response = await fetchImpl('/ubus', {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'call', params: [token, object, method, args] })
      });
      if (response.status === 401 || response.status === 403) throw new AuthError();
      if (!response.ok) throw new RpcError(`管理接口 HTTP 错误：${response.status}`);
      let payload;
      try { payload = await response.json(); } catch { throw new RpcError('管理接口返回了无效 JSON。'); }
      if (payload?.id !== id || payload?.jsonrpc !== '2.0') throw new RpcError('管理接口响应不匹配。');
      if (payload.error) {
        if (payload.error.code === -32002 || payload.error.code === 6) throw new AuthError();
        throw new RpcError(`RPC 错误：${payload.error.message || payload.error.code}`, payload.error.code);
      }
      if (!Array.isArray(payload.result) || typeof payload.result[0] !== 'number') throw new RpcError('管理接口响应格式错误。');
      const [code, data] = payload.result;
      if (code === 6) throw new AuthError();
      if (code !== 0) throw new RpcError(`设备操作失败（ubus ${code}）。`, code);
      return data ?? {};
    } catch (error) {
      if (error.name === 'AbortError') throw new RpcError('请求超时，请检查连接后手动重试。');
      if (error instanceof RpcError) throw error;
      throw new RpcError('无法连接管理接口，请检查 HTTPS 和网络连接。');
    } finally { clearTimeout(timer); }
  }
  return {
    async login(password) {
      const current = ++generation;
      sid = null;
      const data = await request(ZERO_SID, 'session', 'login', { username: 'root', password, timeout: 300 });
      if (!/^[a-fA-F0-9]{32}$/.test(data.ubus_rpc_session || '') || data.ubus_rpc_session === ZERO_SID) throw new RpcError('登录响应缺少有效会话。');
      if (generation !== current) {
        void request(data.ubus_rpc_session, 'session', 'destroy', {}).catch(() => {});
        throw new AuthError('登录已取消。');
      }
      sid = data.ubus_rpc_session;
    },
    async call(object, method, args = {}) {
      if (!sid) throw new AuthError('请先登录。');
      const current = generation;
      try { return await request(sid, object, method, args); }
      catch (error) {
        if (error instanceof AuthError && current === generation) { sid = null; generation++; }
        throw error;
      }
    },
    async logout() {
      const old = sid;
      sid = null; generation++;
      if (old) await request(old, 'session', 'destroy', {});
    },
    clear() { sid = null; generation++; }
  };
}
function installUI(doc) {
  const client = createClient();
  const $ = id => doc.getElementById(id);
  let authenticated = false;
  let epoch = 0;
  let idleTimer;
  let idleDeadline = 0;
  let refreshing = false;
  let saving = false;
  let loggingIn = false;
  function rows(id, entries) {
    const body = $(id);
    body.replaceChildren();
    for (const [label, value] of entries) {
      const tr = doc.createElement('tr');
      const th = doc.createElement('th'); th.scope = 'row'; text(th, label);
      const td = doc.createElement('td'); text(td, value);
      tr.append(th, td); body.append(tr);
    }
  }
  function setSession(active, message = '') {
    authenticated = active; epoch++;
    clearTimeout(idleTimer);
    $('login-view').hidden = active; $('dashboard').hidden = !active;
    text($('login-message'), message);
    if (!active) {
      $('password').value = ''; $('hostname').value = '';
      for (const id of ['system-rows', 'wan-rows', 'hostname-rows']) $(id).replaceChildren();
      for (const id of ['global-message', 'save-message', 'wan-message']) text($(id), '');
    } else { idleDeadline = 0; touch(); }
  }
  function touch() {
    if (!authenticated) return;
    if (idleDeadline && Date.now() >= idleDeadline) {
      void logout('已因 5 分钟无操作退出。');
      return;
    }
    clearTimeout(idleTimer);
    idleDeadline = Date.now() + IDLE_MS;
    idleTimer = setTimeout(() => { void logout('已因 5 分钟无操作退出。'); }, IDLE_MS);
  }
  async function logout(message = '已退出登录。') {
    setSession(false, message);
    try { await client.logout(); }
    catch { text($('login-message'), `${message} 未能确认设备端会话销毁；它将按设备闲置超时过期。`); }
  }
  function report(error, target = 'global-message') {
    if (error instanceof AuthError) { client.clear(); setSession(false, error.message); }
    else text($(target), error.message || '操作失败。');
  }
  function hostnameRows(value, fill = true) {
    rows('hostname-rows', [['持久配置', value.hostname], ['当前运行值', value.runtime]]);
    if (fill) $('hostname').value = typeof value.hostname === 'string' ? value.hostname : '';
  }
  async function refresh() {
    if (refreshing || saving || !authenticated) return;
    refreshing = true;
    for (const id of ['refresh-button', 'hostname-refresh', 'save-button']) $(id).disabled = true;
    const current = epoch;
    text($('global-message'), '正在读取设备状态…');
    const results = await Promise.allSettled([
      client.call('system', 'board'), client.call('system', 'info'),
      client.call('network.interface.wan', 'status'), client.call('tomato.manager', 'get_hostname')
    ]);
    try {
      if (current !== epoch) return;
      const failed = results.find(r => r.status === 'rejected' && r.reason instanceof AuthError);
      if (failed) { report(failed.reason); return; }
      const [board, info, wan, hostname] = results;
      const b = board.status === 'fulfilled' ? board.value : {};
      const i = info.status === 'fulfilled' ? info.value : {};
      rows('system-rows', [['设备型号', b.model], ['系统', b.release?.description], ['内核', b.kernel], ['运行主机名', i.hostname ?? b.hostname], ['运行时间', typeof i.uptime === 'number' ? `${Math.floor(i.uptime / 3600)} 小时 ${Math.floor(i.uptime % 3600 / 60)} 分钟` : null], ['可用内存', typeof i.memory?.available === 'number' ? `${(i.memory.available / 1048576).toFixed(1)} MiB` : null], ['系统负载', Array.isArray(i.load) ? i.load.map(v => (v / 65536).toFixed(2)).join(' / ') : null]]);
      let hostnameError = null;
      if (hostname.status === 'fulfilled') {
        hostnameError = hostnameReadError(hostname.value);
        hostnameRows(hostname.value);
        text($('save-message'), hostnameError ? `主机名状态异常：${hostnameError}` : '');
      } else {
        rows('hostname-rows', [['主机名状态', `读取失败：${hostname.reason.message}`]]);
        $('hostname').value = '';
      }
      $('wan-rows').replaceChildren();
      if (wan.status === 'fulfilled') {
        const w = wan.value;
        text($('wan-message'), '');
        rows('wan-rows', [['连接状态', w.up ? '已连接' : '未连接'], ['协议', w.proto], ['设备', w.l3_device ?? w.device], ['IPv4 地址', Array.isArray(w['ipv4-address']) ? w['ipv4-address'].map(a => `${a.address}/${a.mask}`).join('，') || '未分配' : null]]);
      } else text($('wan-message'), `WAN 状态不可用：${wan.reason.message}`);
      const errors = [board, info, hostname].filter(r => r.status === 'rejected').map(r => r.reason.message);
      if (hostnameError) errors.push(hostnameError);
      text($('global-message'), errors.length ? `部分数据读取失败：${errors.join('；')}` : `状态已更新 · ${new Date().toLocaleTimeString('zh-CN')}`);
    } finally {
      refreshing = false;
      for (const id of ['refresh-button', 'hostname-refresh', 'save-button']) $(id).disabled = false;
    }
  }
  $('login-form').addEventListener('submit', async event => {
    event.preventDefault(); if (loggingIn) return;
    loggingIn = true; $('login-button').disabled = true;
    text($('login-message'), '正在登录…');
    const password = $('password').value; $('password').value = '';
    try { await client.login(password); setSession(true); await refresh(); }
    catch (error) { report(error, 'login-message'); }
    finally { loggingIn = false; $('login-button').disabled = false; }
  });
  $('hostname-form').addEventListener('submit', async event => {
    event.preventDefault(); if (saving || refreshing || !authenticated) return;
    const hostname = $('hostname').value;
    if (!validHostname(hostname)) { text($('save-message'), '请输入 1–63 个 ASCII 字母、数字或中间连字符，首尾不能是连字符。'); return; }
    saving = true;
    for (const id of ['save-button', 'refresh-button', 'hostname-refresh']) $(id).disabled = true;
    text($('save-message'), '正在保存并应用…');
    const current = epoch;
    try {
      const result = await client.call('tomato.manager', 'set_hostname', { hostname });
      if (current !== epoch) return;
      hostnameRows(result, false);
      confirmSaved(result, hostname);
      text($('save-message'), `已保存并生效：${result.hostname}`);
    } catch (error) { if (current === epoch) report(error, 'save-message'); }
    finally {
      saving = false;
      for (const id of ['save-button', 'refresh-button', 'hostname-refresh']) $(id).disabled = false;
    }
  });
  for (const id of ['refresh-button', 'hostname-refresh']) $(id).addEventListener('click', refresh);
  $('logout-button').addEventListener('click', () => { void logout(); });
  for (const page of ['overview', 'hostname']) $('nav-' + page).addEventListener('click', () => {
    for (const target of ['overview', 'hostname']) {
      $(target + '-page').hidden = target !== page;
      $('nav-' + target).classList.toggle('selected', target === page);
      if (target === page) $('nav-' + target).setAttribute('aria-current', 'page');
      else $('nav-' + target).removeAttribute('aria-current');
    }
  });
  for (const event of ['pointerdown', 'keydown', 'input']) doc.addEventListener(event, e => { if (e.isTrusted) touch(); }, { passive: true });
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden && authenticated && Date.now() >= idleDeadline) void logout('已因 5 分钟无操作退出。');
  });
  globalThis.addEventListener('pagehide', () => { client.clear(); setSession(false); });
  setSession(false);
}
if (typeof document !== 'undefined') installUI(document);
