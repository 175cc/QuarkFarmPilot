'use strict';

// Offline WebView stand-in. All transport is simulated; no network is available.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, 'farm.js'), 'utf8');
const taskUrl = 'https://farm-server.quark.cn/task/queryTaskList?test=discard';
const queryUrl = 'https://farm-server.quark.cn/task/querySignIn?secret=do-not-render';
const triggerUrl = 'https://farm-server.quark.cn/task/triggerSignIn?secret=do-not-render';
const fallback = '打开原页面做任务后读取';

class Element extends EventTarget {
  constructor() {
    super(); this.style = {}; this.children = []; this.scrollTop = 0; this.parentElement = null; this.attrs = Object.create(null);
    this._text = ''; this._classes = new Set(); this.classList = {
      contains: name => this._classes.has(name),
      add: (...names) => names.forEach(n => this._classes.add(n)),
      remove: (...names) => names.forEach(n => this._classes.delete(n)),
    };
  }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  attachShadow() { return this.shadow = new Element(); }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
  set textContent(text) { this._text = String(text); this.children = []; }
  get textContent() { return this._text + this.children.map(n => n.textContent).join(''); }
  set innerHTML(_) { assert.fail('Do not render response data as HTML'); }
  getBoundingClientRect() { return {width: 80, height: 20, top: 20, left: 20, right: 100, bottom: 40}; }
  matches(selector) { return selector.split(',').some(s => this.classList.contains(s.trim().replace(/^\./, ''))); }
  closest(selector) { for (let e = this; e; e = e.parentElement) if (e.matches(selector)) return e; return null; }
  querySelector(selector) {
    if (this.signNodes && selector === '.sign-in-item-bubble') return this.signNodes.bubble;
    if (this.signNodes && selector === '.sign-in-day') return this.signNodes.day;
    for (const child of this.children) { const found = child.matches?.(selector) ? child : child.querySelector?.(selector); if (found) return found; }
    return null;
  }
  dispatchTrusted(type) { for (const handler of this._trustedHandlers?.[type] || []) handler.call(this, {isTrusted: true}); }
  addEventListener(type, callback, options) {
    super.addEventListener(type, callback, options);
    if (type === 'click') { this._trustedHandlers ||= {}; (this._trustedHandlers[type] ||= []).push(callback); }
  }
  click() { this.clickCount = (this.clickCount || 0) + 1; if (this.onClick) this.onClick(); }
}

function setup(withSign = false, opts = {}) {
  const document = new EventTarget();
  document.createElement = () => new Element();
  const session = opts.session || new Map();
  document.querySelectorAll = selector => selector === '.sign-in-task-item' && document.signCard ? [document.signCard] : [];
  document.hidden = false;
  let observerCallback, fetchCalls = 0, xhrCalls = 0;
  const timers = new Map(); let timerId = 0;
  class XHR extends EventTarget {
    open() { xhrCalls++; }
  }
  let protocolRouter = null;
  const window = {fetch(input, options) {
    fetchCalls++;
    if (typeof input === 'string' && protocolRouter) return Promise.resolve(protocolRouter(input, options));
    assert.ok(input.reply, 'Unexpected real or unconfigured network call'); return Promise.resolve(input.reply);
  }};
  window.top = window;
  let fixtureKps = 'FAKE_KPS_ONLY', nativeOverride = null, rawApi = null, wrappedApi = null;
  Object.defineProperty(window, 'ucapi', {configurable: true, get() { return wrappedApi; }, set(api) {
    rawApi = api;
    wrappedApi = api && {...api, invoke(name, args) {
      if (name === 'account.getUserInfo') {
        if (nativeOverride instanceof Error) throw nativeOverride;
        return nativeOverride || {result: 'success', kps_wg: fixtureKps, uId: 'fixture-user', loginStatus: true};
      }
      return rawApi.invoke(name, args);
    }};
  }});
  const context = {
    document, window, XMLHttpRequest: XHR, URL, Element,
    location: new URL('https://b.quark.cn/apps/quark_baba_farm/routes/index'),
    MutationObserver: class { constructor(cb) { observerCallback = cb; } observe() {} },
    innerHeight: 900, innerWidth: 400, getComputedStyle: () => ({visibility: 'visible'}),
    setTimeout(fn, ms) { const id = ++timerId; if (!opts.autoEntry && fn.name === 'entryPilotTick') return id; timers.set(id, {fn, ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  context.sessionStorage = {getItem: k => session.get(k) ?? null, setItem: (k,v) => session.set(k,String(v)), removeItem: k => session.delete(k)};
  if (!opts.noStorage) {
    const storage = opts.storage || new Map();
    context.localStorage = {getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,String(v)), removeItem: k => storage.delete(k)};
  }
  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');
  assert.deepEqual([fetchCalls, xhrCalls], [0, 0]);
  function makeCard() {
    const card = new Element(); card.className = 'sign-in-task-item sign-in-task-wrap start';
    const bubble = new Element(); bubble.className = 'sign-in-item-bubble';
    const day = new Element(); day.className = 'sign-in-day'; day.textContent = '可领取';
    card.signNodes = {bubble, day}; document.signCard = card; return card;
  }
  if (withSign) makeCard();
  function beginXhr(url, {responseURL = url, status = 200, responseType = 'text'} = {}) {
    try { const u = new URL(url); if (u.pathname === '/task/queryTaskList' && u.searchParams.get('kps')) fixtureKps = u.searchParams.get('kps'); } catch (_) {}
    const xhr = new XHR(); xhr.open('GET', url);
    return {respond(payload) {
      Object.assign(xhr, {responseURL, status, responseType, response: payload,
        responseText: typeof payload === 'string' ? payload : JSON.stringify(payload)});
      xhr.dispatchEvent(new Event('load'));
    }, fail(kind = 'error') { xhr.dispatchEvent(new Event(kind)); }};
  }
  const page = {
    mount() {
      document.body = new Element(); observerCallback([]);
      const [css, toggle, panel] = document.body.children[0].shadow.children;
      assert.match(css.textContent, /\.tasks\{max-height:[^;]+;overflow-y:auto/);
      return {root: document.body.children[0], css, toggle, panel, stats: panel.children[0], sign: panel.children[3].children[0], list: panel.children[6],
        diagBtn: panel.children[8], diag: panel.children[9]};
    },
    xhr(payload, opts = {}) {
      const {url = taskUrl, responseURL = url, status = 200, responseType = 'text'} = opts;
      beginXhr(url, {responseURL, status, responseType}).respond(payload);
    },
    beginXhr,
    async fetch(payload, responseURL = taskUrl, ok = true) {
      const reply = {url: responseURL, ok, clone: () => ({json: async () => payload})};
      const before = fetchCalls;
      assert.equal(await window.fetch({url: taskUrl, reply}), reply);
      await new Promise(resolve => setImmediate(resolve)); assert.equal(fetchCalls, before + 1);
    },
    async rejectedFetch(url, error = new Error('offline')) {
      window.fetch = () => { fetchCalls++; return Promise.reject(error); };
      await assert.rejects(window.fetch({url}));
      await new Promise(resolve => setImmediate(resolve));
    },
    get counts() { return {fetchCalls, xhrCalls}; },
    window, session,
    setNativeAccount(account) { nativeOverride = account; },
    setProtocolRouter(fn) { protocolRouter = fn; },
    document,
    get location() { return context.location; },
    get card() { return document.signCard; },
    completeCard() { document.signCard.classList.remove('start'); document.signCard.classList.add('completed');
      observerCallback([{target: document.signCard, addedNodes: [], removedNodes: []}]); },
    elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); },
  };
  return page;
}
const success = values => ({success: true, code: 'OK', data: {values}});
const signResult = completed => ({success: true, code: 'OK', data: {todayCompleted: completed}});
const triggerResult = extra => ({success: true, code: 'OK', data: {prizes: [{rewardItem: {amount: 999}}, ...(extra || [])]}});
const status = stats => stats.textContent.split('\n')[0];
const trustedClick = sign => sign.dispatchTrusted('click');

(async () => {
  // Existing task-list behavior and strict passive filtering.
  const page = setup();
  page.xhr(success([{name: '<img src=x onerror=alert(1)>', title: 'not-used', progress: 0, target: 3,
    state: 2, needReceive: false, token: 'do-not-retain', url: 'https://example.org/?secret=1'}]));
  const {panel, stats, list} = page.mount();
  assert.equal(list.children[0].children[0].type, 'checkbox');
  assert.equal(list.children[0].children[0].checked, true);
  assert.equal(list.children[0].children[1].children[0].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(list.children[0].children[1].children[1].textContent, '进度 0/3 · state=2 · needReceive=false');
  assert.doesNotMatch(list.textContent, /可领|待领奖|do-not-retain|secret|not-used/);
  assert.match(panel.children[7].textContent, /state=2 不代表待领奖/);
  assert.match(status(stats), /签到：未读到/);
  console.log('PASS: task list and initial 未读到 display');

  const original = list.children[0];
  for (const bad of ['{invalid json', {...success([]), success: false}, {...success([]), code: 'ERROR'},
    {success: true, code: 'OK'}, success({}), success([null, 0, {}, []])]) page.xhr(bad);
  page.xhr(success([]), {status: 500});
  page.xhr(success([]), {url: 'https://example.org/task/queryTaskList'});
  page.xhr(success([]), {responseURL: 'https://farm-server.quark.cn/task/queryTaskList-no'});
  await page.fetch(success([]), 'https://example.org/task/queryTaskList');
  await page.fetch(success([]), taskUrl, false);
  assert.equal(list.children[0], original);
  console.log('PASS: malformed, non-success and mismatched task responses rejected');

  await page.fetch(success(Array.from({length: 100}, (_, i) => ({event: 'task-' + i, progress: i,
    target: 100, state: i, needReceive: i === 0}))));
  assert.equal(list.children.length, 80);
  assert.match(list.children[0].textContent, /task-0进度 0\/100 · state=0 · needReceive=true/);
  assert.match(list.children[79].textContent, /^task-79/);
  page.xhr({success: true, code: 'OK', data: {gameInfo: {accountInfo: {happyPoint: 23}}}},
    {url: 'https://farm-server.quark.cn/home'});
  assert.match(stats.textContent, /肥料：23/);
  page.xhr(success([{name: 'daily', progress: 0, target: 1, state: 0, needReceive: false,
    dayTimes: {progress: 2, target: 15}}]));
  assert.equal(list.children[0].children[1].children[1].textContent, '进度 0/1 · 每日 2/15 · state=0 · needReceive=false');
  page.xhr(success([])); assert.equal(list.textContent, fallback);
  assert.equal(setup().mount().list.textContent, fallback);
  console.log('PASS: passive fetch, 80-row cap, existing home balance and empty list');

  // A pre-click false query arriving after a manual click is stale and cannot erase pending.
  const reordered = setup(true); const ui = reordered.mount();
  assert.match(status(ui.stats), /可领取/);
  const stale = reordered.beginXhr(queryUrl);
  const beforeClick = reordered.counts;
  trustedClick(ui.sign); trustedClick(ui.sign); // repeated user taps in the same page are fenced.
  assert.equal(reordered.card.signNodes.day.clickCount, 1);
  assert.match(status(ui.stats), /已触发，等待回查/);
  assert.deepEqual(reordered.counts, beforeClick, 'manual click must not issue HTTP requests');
  stale.respond(signResult(false));
  assert.match(status(ui.stats), /已触发，等待回查/);
  assert.doesNotMatch(ui.stats.textContent, /999/);
  assert.equal(reordered.card.signNodes.day.clickCount, 1);
  console.log('PASS: exactly one original-page click, stale query false fenced, no extra HTTP or reward balance');

  // A fresh strict query true confirms; a false query after click never overwrites pending.
  const confirming = setup(true); const confirmUI = confirming.mount(); trustedClick(confirmUI.sign);
  confirming.xhr(signResult(false), {url: queryUrl});
  assert.match(status(confirmUI.stats), /已触发，等待回查/);
  confirming.xhr(triggerResult(), {url: triggerUrl});
  assert.match(status(confirmUI.stats), /已触发，等待回查/);
  assert.doesNotMatch(confirmUI.stats.textContent, /999|本页签到到账/);
  confirming.xhr(signResult(true), {url: queryUrl});
  assert.match(status(confirmUI.stats), /已确认签到/);
  console.log('PASS: strict trigger accepted only as pending; fresh querySignIn true confirms');

  // DOM completion is an independent passive confirmation path.
  const domConfirm = setup(true); const domUI = domConfirm.mount(); trustedClick(domUI.sign);
  domConfirm.completeCard(); assert.match(status(domUI.stats), /已确认签到/);
  console.log('PASS: completed DOM confirms after manual click');

  // Non-strict trigger response and HTTP/transport/parse exceptions never become success.
  for (const bad of [{success: 1, code: 'OK', data: {}}, {success: true, code: 'ok', data: {}},
    {success: false, code: 'OK', data: {}}]) {
    const failed = setup(true); const failedUI = failed.mount(); trustedClick(failedUI.sign);
    failed.xhr(bad, {url: triggerUrl}); assert.match(status(failedUI.stats), /失败/);
    assert.doesNotMatch(failedUI.stats.textContent, /已确认签到/);
  }
  const httpFail = setup(true); const httpUI = httpFail.mount(); trustedClick(httpUI.sign);
  httpFail.xhr(triggerResult(), {url: triggerUrl, status: 503});
  assert.match(status(httpUI.stats), /失败/);
  const parseFail = setup(true); const parseUI = parseFail.mount(); trustedClick(parseUI.sign);
  parseFail.xhr('{not-json', {url: triggerUrl}); assert.match(status(parseUI.stats), /失败/);
  const networkFail = setup(true); const networkUI = networkFail.mount(); trustedClick(networkUI.sign);
  networkFail.beginXhr(triggerUrl).fail('error'); assert.match(status(networkUI.stats), /失败/);
  console.log('PASS: strict success/code gate and trigger HTTP, parse, network failures display failure');

  // Accepted trigger without any confirmation times out to unknown, never confirmed.
  const unknown = setup(true); const unknownUI = unknown.mount(); trustedClick(unknownUI.sign);
  unknown.xhr(triggerResult(), {url: triggerUrl}); unknown.elapseTimers();
  assert.match(status(unknownUI.stats), /结果未知/);
  assert.doesNotMatch(unknownUI.stats.textContent, /已确认签到/);
  console.log('PASS: accepted trigger without query/DOM backcheck becomes 结果未知');

  // An invalid query after a click is unknown, and a later valid query can still confirm.
  const queryError = setup(true); const queryUI = queryError.mount(); trustedClick(queryUI.sign);
  queryError.xhr({success: true, code: 'OK', data: {todayCompleted: 'true'}}, {url: queryUrl});
  assert.match(status(queryUI.stats), /结果未知/);
  assert.doesNotMatch(queryUI.stats.textContent, /已确认签到/);
  queryError.xhr(signResult(true), {url: queryUrl}); assert.match(status(queryUI.stats), /已确认签到/);
  console.log('PASS: malformed backcheck never reports success; only a later valid true confirms');

  // Synthetic helper click must not activate original page.
  const synthetic = setup(true); const syntheticUI = synthetic.mount();
  syntheticUI.sign.dispatchEvent(new Event('click'));
  assert.equal(synthetic.card.signNodes.day.clickCount || 0, 0);
  assert.match(status(syntheticUI.stats), /可领取/);
  console.log('PASS: untrusted synthetic click ignored');

  // 0.1.6 协议层自检：只走页面桥，不发业务请求、不点击页面元素。
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  const diagText = ui => ui.diag.textContent;
  const selfCheck = async ui => { trustedClick(ui.diagBtn); await flush(); };
  assert.match(setup().mount().diag.textContent, /尚未自检/);

  {
    const page = setup(); const ui = page.mount();
    await selfCheck(ui);
    assert.match(diagText(ui), /桥 ucapi：不可用/);
    assert.match(diagText(ui), /kps：未获取　appId：未获取/);
    assert.match(diagText(ui), /ut：未取到 · 桥不可用/);
    assert.match(diagText(ui), /sign：未执行 · 桥不可用/);
    assert.doesNotMatch(diagText(ui), /已取到/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    assert.match(ui.stats.textContent, /ucapi 不可用/);
    console.log('PASS: 0.1.6 self-check reports 桥不可用 and issues no request');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke() { throw new Error('bridge exploded'); }};
    await selfCheck(ui);
    assert.match(diagText(ui), /桥 ucapi：可用/);
    assert.match(diagText(ui), /ut：未取到 · bridge exploded/);
    assert.match(diagText(ui), /sign：未执行 · 缺少 ut/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.6 bridge throw is contained and shown as failure');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke: () => new Promise(() => {})};
    trustedClick(ui.diagBtn); await flush();
    assert.match(diagText(ui), /协议自检中/);
    page.elapseTimers(); await flush();
    assert.match(diagText(ui), /ut：未取到 · 调用超时（8 秒）/);
    assert.doesNotMatch(diagText(ui), /已取到/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.6 bridge timeout surfaces 8s error without hanging');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke: name => Promise.resolve(name === 'biz.ucparams' ? {nope: 1} : {})};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：未取到 · 返回结构异常/);
    assert.match(diagText(ui), /sign：未执行 · 缺少 ut/);
    console.log('PASS: 0.1.6 malformed ut response reported as 返回结构异常');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke: name => Promise.resolve(
      name === 'biz.ucparams' ? {ut: 'qfp-ut-value'} : {unexpected: 'x'})};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：已取到，长度 12/);
    assert.match(diagText(ui), /sign：未取到 · 返回结构异常/);
    assert.doesNotMatch(diagText(ui), /qfp-ut-value/);
    console.log('PASS: 0.1.6 malformed sign response reported as 返回结构异常');
  }

  {
    const page = setup(true); const ui = page.mount();
    const calls = [];
    page.window.ucapi = {invoke(name, params) {
      calls.push([name, params]);
      return Promise.resolve(name === 'biz.ucparams'
        ? {ut: 'UT%2F1'} : {output_text: '0123456789abcdef'});
    }};
    await selfCheck(ui);
    assert.match(diagText(ui), /桥 ucapi：可用/);
    assert.match(diagText(ui), /ut：已取到，长度 4/);          // decodeURIComponent applied, length only
    assert.match(diagText(ui), /sign：已取到，长度 16，前 8 字符 01234567/);
    assert.match(diagText(ui), /本轮未发送任何业务请求/);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], 'biz.ucparams');
    assert.equal(calls[0][1].params, 'ut');
    assert.deepEqual(Object.keys(calls[0][1]).sort(), ['fail', 'params', 'success']);
    assert.equal(calls[1][0], 'spam.sign');
    assert.deepEqual(Object.keys(calls[1][1]).sort(), ['fail', 'salt', 'success', 'text']);
    assert.equal(calls[1][1].salt, 'sy5th908xb9bmgiz2ssy0cykzezkq1jf');
    assert.equal(calls[1][1].text, 'qfp-selftest-kps' + 'UT/1' + 'qfp-selftest-app' +
      'qfp-selftest-task' + 'qfp-selftest-type' + 'qfp-selftest-request');
    assert.doesNotMatch(diagText(ui), /triggerTask|receiveTask|drawCustomActAward/);
    assert.ok(diagText(ui).length <= 480);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    assert.equal(page.card.signNodes.day.clickCount || 0, 0, '自检不得点击页面元素');
    console.log('PASS: 0.1.6 bridge sign path (ut decode, fixed false values, salt) with zero business traffic');
  }

  {
    const page = setup(true); const ui = page.mount();
    page.beginXhr('https://farm-server.quark.cn/task/queryTaskList?kps=SECRETKPS123&appId=SECRETAPP456&extra=1')
      .respond(success([{name: 'task-a', progress: 1, target: 2}]));
    page.completeCard();
    assert.match(ui.stats.textContent, /kps 已获取/);
    assert.match(ui.stats.textContent, /appId 已获取/);
    assert.doesNotMatch(ui.panel.textContent, /SECRETKPS123|SECRETAPP456|extra=1/);
    console.log('PASS: 0.1.6 kps/appId taken from passive task-list URL and masked');
  }

  {
    const page = setup(); const ui = page.mount();
    page.xhr({success: true, code: 'OK', data: {gameInfo: {accountInfo: {happyPoint: 11}}}},
      {url: 'https://farm-server.quark.cn/home?kps=LEAKHOME&appId=LEAKHOMEAPP'});
    assert.match(ui.stats.textContent, /kps 未获取/);
    assert.match(ui.stats.textContent, /appId 未获取/);
    assert.doesNotMatch(ui.panel.textContent, /LEAKHOME/);
    console.log('PASS: 0.1.6 only queryTaskList params are retained, other URLs ignored');
  }
  // 0.1.7 回调式桥：单次调用注入 success/fail，Promise/同步返回/回调共享一个结算点。
  {
    const page = setup(true); const ui = page.mount(); const calls = [];
    page.window.ucapi = {invoke(name, params) {
      calls.push([name, params]);
      if (name === 'biz.ucparams') { params.success({ut: 'UT%2F9'}); return undefined; }
      params.success({output_text: 'abcdefgh12345678'}); return undefined;
    }};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：已取到，长度 4/);
    assert.match(diagText(ui), /sign：已取到，长度 16，前 8 字符 abcdefgh/);
    assert.match(diagText(ui), /通道：ut 回调 · sign 回调/);
    assert.deepEqual(Object.keys(calls[0][1]).sort(), ['fail', 'params', 'success']);
    assert.equal(calls[0][1].params, 'ut');
    assert.equal(typeof calls[0][1].success, 'function');
    assert.equal(typeof calls[0][1].fail, 'function');
    assert.deepEqual(Object.keys(calls[1][1]).sort(), ['fail', 'salt', 'success', 'text']);
    assert.equal(calls[1][1].salt, 'sy5th908xb9bmgiz2ssy0cykzezkq1jf');
    assert.equal(calls[1][1].text, 'qfp-selftest-kps' + 'UT/9' + 'qfp-selftest-app' +
      'qfp-selftest-task' + 'qfp-selftest-type' + 'qfp-selftest-request');
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    assert.equal(page.card.signNodes.day.clickCount || 0, 0, '自检不得点击页面元素');
    assert.ok(diagText(ui).length <= 480);
    console.log('PASS: 0.1.7 回调式 success 双步取到，原有键保留且零业务请求');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke(name, params) { params.fail({code: -7, message: 'uc denied'}); }};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：未取到 · uc denied/);
    assert.match(diagText(ui), /通道：ut 回调（失败） · sign 未执行/);
    assert.doesNotMatch(diagText(ui), /已取到/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.7 回调式 fail 显示可读原因，不抛异常到页面');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke(name, params) {
      params.success(name === 'biz.ucparams' ? {ut: 'DUAL-UT'} : {output_text: 'SIGN-DUAL'});
      params.fail(new Error('late failure'));
      return Promise.resolve(name === 'biz.ucparams' ? {nope: 1} : {unexpected: 'x'});
    }};
    await selfCheck(ui);
    const text = diagText(ui);
    assert.match(text, /ut：已取到，长度 7/);
    assert.match(text, /sign：已取到，长度 9，前 8 字符 SIGN-DUA/);
    assert.doesNotMatch(text, /late failure|返回结构异常|unexpected/);
    assert.match(text, /通道：ut 回调 · sign 回调/);
    assert.equal((text.match(/ut：/g) || []).length, 1, 'ut 结果只结算一次');
    assert.equal((text.match(/sign：/g) || []).length, 1, 'sign 结果只结算一次');
    console.log('PASS: 0.1.7 回调与 Promise 双到达只结算一次，后到的 fail 被抑制');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke: name =>
      name === 'biz.ucparams' ? {ut: 'SYNCUT'} : {output_text: 'SYNCSIGN0'}};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：已取到，长度 6/);
    assert.match(diagText(ui), /sign：已取到，长度 9，前 8 字符 SYNCSIGN/);
    assert.match(diagText(ui), /通道：ut 同步返回 · sign 同步返回/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.7 同步返回有效对象直接采用，不再判成非 Promise');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke() {}};
    trustedClick(ui.diagBtn); await flush();
    assert.match(diagText(ui), /协议自检中/);
    page.elapseTimers(); await flush();
    assert.match(diagText(ui), /ut：未取到 · 调用超时（8 秒）/);
    assert.match(diagText(ui), /等待通道：回调/);
    assert.match(diagText(ui), /通道：ut 回调（失败） · sign 未执行/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.7 返回 undefined 且从不回调，8 秒超时并说明等待通道');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke: () => 42};
    trustedClick(ui.diagBtn); await flush();
    page.elapseTimers(); await flush();
    assert.match(diagText(ui), /ut：未取到 · 调用超时（8 秒）/);
    assert.match(diagText(ui), /同步返回非有效结果/);
    assert.match(diagText(ui), /通道：ut 回调（失败）/);
    console.log('PASS: 0.1.7 非 thenable 非对象返回不当作结果，按回调通道超时');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke(name, params) {
      params.success(name === 'biz.ucparams' ? {nope: 1} : {});
    }};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：未取到 · 返回结构异常/);
    assert.match(diagText(ui), /通道：ut 回调（失败） · sign 未执行/);
    assert.deepEqual(page.counts, {fetchCalls: 0, xhrCalls: 0});
    console.log('PASS: 0.1.7 回调返回 ut 结构异常仍严格判失败');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke(name, params) {
      if (name === 'biz.ucparams') { params.success({ut: 'QFPUT'}); return; }
      params.success({unexpected: 'x'});
    }};
    await selfCheck(ui);
    assert.match(diagText(ui), /ut：已取到，长度 5/);
    assert.match(diagText(ui), /sign：未取到 · 返回结构异常/);
    assert.match(diagText(ui), /通道：ut 回调 · sign 回调（失败）/);
    assert.doesNotMatch(diagText(ui), /QFPUT|unexpected/);
    console.log('PASS: 0.1.7 回调返回 sign 结构异常仍严格判失败');
  }

  {
    const page = setup(); const ui = page.mount();
    page.window.ucapi = {invoke(name, params) {
      params.success(name === 'biz.ucparams' ? {ut: 'STRUT'} : 'PLAINSIGNVALUE1234');
    }};
    await selfCheck(ui);
    assert.match(diagText(ui), /sign：已取到，长度 18/);
    assert.match(diagText(ui), /通道：ut 回调 · sign 回调/);
    assert.doesNotMatch(diagText(ui), /PLAINSIGNVALUE1234/);
    console.log('PASS: 0.1.7 回调返回纯字符串签名同样被接受且不显示原值');
  }

  {
    const page = setup(true); const ui = page.mount();
    page.beginXhr('https://farm-server.quark.cn/task/queryTaskList?kps=HIDDEN_KPS&appId=HIDDEN_APP')
      .respond(success([{name: 't', progress: 1, target: 2}]));
    page.window.ucapi = {invoke(name, params) {
      params.success(name === 'biz.ucparams' ? {ut: 'MASKUT'} : {output_text: 'MASK-SIGN-123456'});
    }};
    const before = {...page.counts};
    await selfCheck(ui);
    assert.match(diagText(ui), /kps：已获取　appId：已获取/);
    assert.doesNotMatch(ui.panel.textContent, /HIDDEN_KPS|HIDDEN_APP|MASKUT|MASK-SIGN/);
    assert.match(diagText(ui), /通道：ut 回调 · sign 回调/);
    assert.deepEqual(page.counts, before, '自检不得发请求');
    console.log('PASS: 0.1.7 回调自检同样只显示已获取，kps/appId/ut/签名原值不外露');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
