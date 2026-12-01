'use strict';

// 0.1.77 write-reliability regressions. Run: node test-write-guard.cjs
// Only this test is written. farm.js and existing tests are read-only inputs.
// The production snapshot is instrumented ONLY at its final mount boundary.
// All account/bridge/HTTP/DOM/storage objects below are offline stand-ins.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');

const root = __dirname;
const source = fs.readFileSync(path.join(root, 'farm.js'), 'utf8');
const sourceHash = createHash('sha256').update(source).digest('hex');
const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
function replaceOnce(text, anchor, replacement, label) {
  assert.equal(text.split(anchor).length, 2, 'instrumentation anchor must be unique: ' + label);
  return text.replace(anchor, replacement);
}
const instrumented = replaceOnce(source, tail, `  window.__write_guard_test = {
    runSignProto, runProtocol, runAuto, stopAuto, runAll, stopAll,
    runPilot, stopPilot, runGift, claimTomorrowGift, runWatering, stopWatering,
    refreshCredentials, gainRead, ledgerRead,
    businessState: typeof businessState === 'function' ? businessState : null,
    taskGuardRead: typeof taskGuardRead === 'function' ? taskGuardRead : null,
    get cred() { return {...cred}; },
    get signStatus() { return signStatus; }
  };
${tail}`, 'production tail');

// Reuse test-main-fixes/test-entry-auto's VM-only harness, never run test-farm's suite.
let harness = fs.readFileSync(path.join(root, 'test-farm.cjs'), 'utf8').split('(async () => {')[0];
assert.match(harness, /function setup\(/);
harness = harness.replace(/^const source = .+$/m, 'const source = globalThis.instrumented;');
// Important: delete each OLD timer BEFORE calling it; a newly scheduled timer survives.
harness = replaceOnce(harness,
  'elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }',
  'elapseTimers() { for (const [id,{fn}] of [...timers]) { if (timers.has(id)) { timers.delete(id); fn(); } } }',
  'test-farm timer-clear bug');
harness = replaceOnce(harness,
  "    setTimeout(fn, ms) { const id = ++timerId; if (!opts.autoEntry && fn.name === 'entryPilotTick') return id; timers.set(id, {fn, ms}); return id; },",
  "    setTimeout(fn, ms) { const id = ++timerId; if (!opts.autoEntry && fn.name === 'entryPilotTick') return id; timers.set(id, {fn, ms, at: opts.clock.now + Math.max(0, Number(ms) || 0)}); return id; },",
  'simulated timer clock');
harness = replaceOnce(harness,
  "  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');",
  `  const HostDate = Date;
  context.Date = class extends HostDate {
    constructor(...args) { super(...(args.length ? args : [opts.clock.now])); }
    static now() { return opts.clock.now; }
  };
  let uuidSequence = 0;
  context.crypto = {randomUUID() {
    return '00000000-0000-4000-8000-' + String(++uuidSequence).padStart(12, '0');
  }};
  context.AbortController = AbortController;
  context.history = {replaceState(_state, _title, url) {
    context.location.href = new URL(url, context.location.href).href;
  }};
  context.sessionStorage = {
    getItem: k => opts.session.get(k) ?? null,
    setItem: (k, v) => opts.session.set(k, String(v)),
    removeItem: k => opts.session.delete(k)
  };
  context.location.reload = () => { opts.reloads.value++; };
  document.getElementById = id => document.body?.children.find(n => n.id === id) || null;
  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');`,
  'clock, reload, and fake request IDs');
harness = replaceOnce(harness,
  '    setNativeAccount(account) { nativeOverride = account; },',
  `    setNativeAccount(account) { nativeOverride = account; },
    queueTimer(fn, ms) { return context.setTimeout(fn, ms); },
    clearTimers() { timers.clear(); },
    nextTimer() {
      const due = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) return null;
      const [id, event] = due;
      timers.delete(id); opts.clock.now = Math.max(opts.clock.now, event.at);
      event.fn(); return {ms: event.ms, at: event.at};
    },
    async advance(ms) {
      const end = opts.clock.now + ms;
      for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
      let count = 0;
      while (true) {
        const due = [...timers].filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        assert.ok(++count < 2048, 'bounded simulated timer execution');
        const [id, event] = due;
        timers.delete(id); opts.clock.now = Math.max(opts.clock.now, event.at); event.fn();
        for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
      }
      opts.clock.now = Math.max(opts.clock.now, end);
      for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
    },`,
  'test-only timer driver');
harness = replaceOnce(harness,
  "      if (name === 'account.getUserInfo') {",
  "      if (name === 'account.getUserInfo') { opts.nativeCalls.push({at: opts.clock.now});",
  'offline account-call instrumentation');
// No network module, real fetch, process, Android bridge or filesystem API enters the farm VM.
const sandbox = {require, __dirname: root, EventTarget, Event, URL, AbortController, setImmediate, instrumented};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;

const START = new Date(2026, 0, 10, 12, 0, 0).getTime(); // fictional fixture date, not wall-clock time
const DAY_MS = 24 * 60 * 60 * 1000;
const TASK_POST = '/task/triggerTask';
const SIGN_POST = '/task/triggerSignIn';
const GIFT_POST = '/task/drawCustomTaskAward';
const WATER_POST = '/watering';
const ok = data => ({success: true, code: 'OK', data});
const bad = code => ({success: false, code, data: {}});
const prize = amount => ({win: true, rewardType: 'farm', rewardItem: {amount}});
const taskOK = id => ok({curTask: {id}, prizes: [prize(100)]});
const reply = (url, payload, status = 200) => ({
  ok: status >= 200 && status < 300, status, url, json: async () => payload,
  clone() { return {json: async () => payload}; }
});
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  // Deliberately unresolved gates are not a completion signal and cannot hide a hung test.
  promise.catch(() => {});
  return {promise, resolve, reject};
}
function task(kind = 'video', id = 101, dayProgress = 0, extra = {}) {
  return {
    id, name: 'OFFLINE_' + kind + '_' + id,
    event: kind === 'video' ? 'quark_motivational_video' : 'baba_3rd_trigger_event',
    state: 0, progress: 0, target: 3,
    dayTimes: {progress: dayProgress, target: 3},
    rewardItems: [{amount: 100}], needReceive: false,
    token: 'OFFLINE_TASK_TOKEN_abcdefghijklmnop_' + id,
    ...(kind === 'app' ? {extra: {call_app: 'offline-qfp://fixture/{token}'}} : {}),
    ...extra
  };
}

let scopeFixtures = [];
let unexpectedTransport = 0;
let orphanRejections = 0;
process.on('unhandledRejection', error => {
  orphanRejections++;
  console.error('UNHANDLED_OFFLINE_REJECTION:', error?.stack || error);
  process.exitCode = 1;
});

function fixture(opts = {}) {
  const clock = opts.clock || {now: opts.now ?? START};
  const storage = opts.storage || new Map();
  if (!storage.has('qfp_entry_auto_enabled_v1')) storage.set('qfp_entry_auto_enabled_v1', '0');
  const control = {storageMode: opts.storageMode || 'normal', route: opts.route, bridge: opts.bridge, active: true};
  const storageAttempts = [];
  const store = {
    get: key => storage.get(key),
    set(key, value) {
      storageAttempts.push(key);
      if (control.storageMode === 'quota') throw Error('OFFLINE_QUOTA_EXCEEDED');
      if (control.storageMode !== 'drop') storage.set(key, value);
      return store;
    },
    delete: key => storage.delete(key)
  };
  const reloads = {value: 0}, session = opts.session || new Map(), nativeCalls = [];
  const page = setup(!!opts.withSign, {clock, storage: opts.noStorage ? undefined : store,
    session, reloads, nativeCalls, autoEntry: false, noStorage: !!opts.noStorage});
  const baseRows = clone(opts.rows || [task()]);
  const byOwner = new Map(), tokens = new Map(), signed = new Map(), tomorrow = new Map(), waterLeft = new Map();
  const calls = [], posts = [], bridges = [], logs = [], tracked = [];
  let account = {uid: opts.uid || 'A', kps: opts.kps || 'OFFLINE_KPS_A'};
  let wateringDone = 0;
  function ensureOwner(uid) {
    if (!byOwner.has(uid)) byOwner.set(uid, clone(baseRows));
    if (!signed.has(uid)) signed.set(uid, opts.signed === undefined ? true : !!opts.signed);
    if (!tomorrow.has(uid)) tomorrow.set(uid, opts.tomorrowReceived === undefined ? true : !!opts.tomorrowReceived);
    if (!waterLeft.has(uid)) waterLeft.set(uid, opts.waterLeft === undefined ? 1 : opts.waterLeft);
  }
  function setAccount(uid, kps = 'OFFLINE_KPS_' + uid) {
    account = {uid, kps}; tokens.set(kps, uid); ensureOwner(uid);
    page.setNativeAccount({result: 'success', kps_wg: kps, uId: uid, loginStatus: true});
  }
  setAccount(account.uid, account.kps);
  page.window.Qfp = {log: message => logs.push(String(message))};
  page.window.ucapi = {invoke(name, args) {
    bridges.push({name, at: clock.now});
    if (control.bridge) {
      const value = control.bridge(name, args);
      if (value !== undefined) return value;
    }
    if (name === 'biz.ucparams') return {ut: 'OFFLINE_UT%2F1'};
    if (name === 'spam.sign') return {output_text: 'OFFLINE_SIGNATURE'};
    if (name === 'security.miniwua') return {output: {'x-umt': 'OFFLINE_U', 'x-mini-wua': 'OFFLINE_M'}};
    assert.fail('Unconfigured offline bridge: ' + name);
  }};
  // Passive input only; no XHR is sent and no real credentials are captured.
  page.xhr(success(baseRows), {url: 'https://farm-server.quark.cn/task/queryTaskList?kps=' + account.kps + '&appId=quark_baba_farm_task'});
  function home(uid) {
    ensureOwner(uid);
    return {
      userInfo: {inviteCode: 'OFFLINE_INVITE_' + uid},
      gameInfo: {accountInfo: {happyPoint: 100000, wateringCost: 600, wateringLeftTimes: waterLeft.get(uid)}},
      activityData: {
        tomorrowGift: {todayReceived: tomorrow.get(uid), pointAmount: 100},
        multiOpenGift: {status: 'NO_AWARD', completeTimes: 0, needTimes: 3, round: 0}
      }
    };
  }
  page.setProtocolRouter((raw, params = {}) => {
    assert.equal(control.active, true, 'No request may escape a disposed offline fixture');
    const url = new URL(raw), method = (params.method || 'GET').toUpperCase();
    const body = params.body ? JSON.parse(params.body) : null;
    const kps = body?.kps || url.searchParams.get('kps') || account.kps;
    const uid = tokens.get(kps);
    const allowedOrigin = url.origin === 'https://farm-server.quark.cn' ||
      (url.origin === 'https://b.quark.cn' && url.pathname === '/api/v1/ssr/async-fetch/quark_baba_farm/index');
    if (!allowedOrigin || !uid || !['GET', 'POST'].includes(method)) {
      unexpectedTransport++;
      assert.fail('Unexpected transport is blocked by the offline router: ' + method + ' ' + url.origin + url.pathname);
    }
    const c = {path: url.pathname, method, body, uid, kps, at: clock.now, signal: params.signal};
    calls.push(c);
    if (method === 'POST') posts.push(c); // Record dispatch BEFORE a mock throw or deferred response.
    if (control.route) {
      const value = control.route(c, raw);
      if (value !== undefined) return value;
    }
    ensureOwner(uid);
    if (method === 'GET' && c.path === '/home') return reply(raw, ok(home(uid)));
    if (method === 'GET' && c.path === '/task/queryTaskList') return reply(raw, success(clone(byOwner.get(uid))));
    if (method === 'GET' && c.path === '/task/querySignIn') return reply(raw, ok({todayCompleted: signed.get(uid)}));
    // 只读入账流水：今日正数入账 + 负数支出 + 昨日记录，供「今日获取肥料」汇总。
    if (method === 'GET' && c.path === '/manureHis') {
      const now = Date.now(), day = 24 * 60 * 60 * 1000;
      return reply(raw, {success: true, code: 'OK', data: [
        {createTime: now, detail: '+1600', from: '夸克农场', title: '任务奖励'},
        {createTime: now - 1000, detail: '-3000', from: '支付宝农场', title: '施肥5次'},
        {createTime: now - day, detail: '+9999', from: '夸克农场', title: '任务奖励'}]});
    }
    if (method === 'GET' && c.path === '/api/v1/ssr/async-fetch/quark_baba_farm/index') {
      return reply(raw, ok({initialProps: {initialData: {homeData: home(uid)}}}));
    }
    if (method === 'POST' && c.path === TASK_POST) {
      assert.ok(Number.isSafeInteger(body.taskId), 'Task ID must come from an offline task row');
      if (opts.advanceOnPost) {
        byOwner.set(uid, byOwner.get(uid).map(row => row.id === body.taskId
          ? {...row, state: 2, progress: 3, dayTimes: {...row.dayTimes, progress: 3}}
          : row));
      }
      return reply(raw, taskOK(body.taskId)); // curTask.id and a REAL prize; the list may stay stale.
    }
    if (method === 'POST' && c.path === SIGN_POST) {
      signed.set(uid, true);
      return reply(raw, ok({prizes: [prize(100)]}));
    }
    if (method === 'POST' && c.path === GIFT_POST) {
      assert.ok(['TOMORROW_GIFT', 'MULTI_OPEN_GIFT'].includes(body.taskType));
      if (body.taskType === 'TOMORROW_GIFT') {
        tomorrow.set(uid, true); return reply(raw, ok({pointAmount: 100}));
      }
      return reply(raw, ok({pointAmount: 0}));
    }
    if (method === 'POST' && c.path === WATER_POST) {
      assert.equal(body.waterTimes, 1);
      wateringDone++; waterLeft.set(uid, Math.max(0, waterLeft.get(uid) - 1));
      return reply(raw, ok({leftHappyPoint: 100000 - wateringDone * 600, currentCost: 600,
        statistics: {dailyAppWateringCount: wateringDone}}));
    }
    unexpectedTransport++;
    assert.fail('Unconfigured endpoint is blocked: ' + method + ' ' + c.path);
  });
  const ui = page.mount();
  // Set only the OFFLINE input; no real Android/UI interaction is used.
  ui.panel.children[5].children[0].value = '1';
  const t = {
    page, ui, clock, storage, storageAttempts, session, control, calls, posts, bridges, nativeCalls, logs, tracked,
    get api() { return page.window.__write_guard_test; },
    get reloads() { return reloads.value; },
    get account() { return {...account}; },
    get rows() { return byOwner.get(account.uid); },
    set rows(rows) { byOwner.set(account.uid, clone(rows)); },
    setAccount,
    setSigned(value) { signed.set(account.uid, !!value); },
    setTomorrow(value) { tomorrow.set(account.uid, !!value); },
    setWaterLeft(value) { waterLeft.set(account.uid, value); },
    begin(fn) {
      const state = {done: false, value: undefined, error: null};
      let promise;
      try { promise = Promise.resolve(fn()); } catch (error) { promise = Promise.reject(error); }
      promise.then(value => { state.done = true; state.value = value; }, error => { state.done = true; state.error = error; });
      tracked.push(state); return state;
    },
    dispose() { control.active = false; page.clearTimers(); }
  };
  scopeFixtures.push(t);
  return t;
}
function business(t) {
  assert.equal(typeof t.api.businessState, 'function', 'New farm.js must expose businessState()');
  const state = t.api.businessState();
  for (const field of ['busy', 'kind', 'cancelled', 'fault']) assert.ok(field in state, 'businessState field: ' + field);
  assert.equal(typeof state.busy, 'boolean');
  assert.equal(typeof state.cancelled, 'boolean');
  return state;
}
function guard(t) {
  assert.equal(typeof t.api.taskGuardRead, 'function', 'New farm.js must expose taskGuardRead(c)');
  const state = t.api.taskGuardRead(t.api.cred);
  for (const field of ['day', 'tried', 'total', 'cooldown']) assert.ok(field in state, 'taskGuardRead field: ' + field);
  assert.ok(Number.isSafeInteger(state.total) && state.total >= 0, 'Task budget is a nonnegative integer');
  return state;
}
function taskPosts(t) { return t.posts.filter(c => c.path === TASK_POST); }
function assertCounts(t, taskCount, reward) {
  assert.equal(taskPosts(t).length, taskCount, 'Count actual task POST dispatches, not prepared/attempted operations');
  assert.equal(guard(t).total, taskCount, 'Shared task budget must equal actual task POST dispatches');
  assert.equal(t.api.ledgerRead().total, taskCount, 'Task ledger must count sent POSTs exactly once');
  if (reward !== undefined) assert.equal(t.api.gainRead().total, reward, 'Only a strictly successful response adds rewards');
}
function assertIdle(t) { assert.equal(business(t).busy, false, 'Root ownership must be released after actual settlement'); }
async function settle(t, state, {steps = 900, allowRejection = false} = {}) {
  for (let i = 0; i < steps && !state.done; i++) {
    await flush();
    if (!state.done) t.page.nextTimer();
    await flush();
  }
  assert.equal(state.done, true, 'Flow must ACTUALLY settle; unresolved VM promises must never silently exit 0');
  if (state.error && !allowRejection) throw state.error;
  return state.value;
}
async function waitFor(t, predicate, label, steps = 160) {
  for (let i = 0; i < steps; i++) {
    await flush();
    if (predicate()) return;
    t.page.nextTimer();
  }
  assert.fail('Offline checkpoint was not reached: ' + label);
}
const starts = {
  sign: t => t.api.runSignProto(),
  single: t => t.api.runProtocol(t.rows[0]?.id || 101, 'complete'),
  auto: t => t.api.runAuto(), all: t => t.api.runAll(), pilot: t => t.api.runPilot(),
  gift: t => t.api.runGift(), tomorrow: t => t.api.claimTomorrowGift(t.api.cred),
  water: t => t.api.runWatering()
};
const stops = {auto: 'stopAuto', all: 'stopAll', pilot: 'stopPilot', water: 'stopWatering'};
const start = (t, kind) => t.begin(() => starts[kind](t));
async function run(t, kind, opts) { return settle(t, start(t, kind), opts); }
async function seed(t) { return settle(t, t.begin(() => t.api.refreshCredentials('offline-test-seed', true))); }
async function assertManualBlocked(t) {
  const held = business(t);
  assert.equal(held.busy, true, 'The root lock is held even before the first POST');
  assert.ok(held.kind, 'Busy root identifies its owner');
  const count = t.posts.length;
  const bridgeCount = t.bridges.length, nativeCount = t.nativeCalls.length;
  const contenders = Object.keys(starts).map(kind => ({kind, state: start(t, kind)}));
  await flush(16);
  for (const {kind, state} of contenders) assert.equal(state.done, true, kind + ': manual contender must reject/return, not join or wait as a nested child');
  assert.equal(t.posts.length, count, 'No contender is permitted to dispatch a write');
  assert.equal(t.bridges.length, bridgeCount, 'Rejected contenders must not begin signing/preparation');
  assert.equal(t.nativeCalls.length, nativeCount, 'Rejected contenders must not start an account refresh');
  assert.equal(business(t).busy, true);
  assert.equal(business(t).kind, held.kind, 'A manual action cannot steal/change root ownership');
}
async function noLaterWrites(t, count) {
  await t.page.advance(300000);
  assert.equal(t.posts.length, count, 'No later gift/advert/game/app/round may run after stop or fault');
  assert.equal(t.reloads, 0, 'A stopped/faulted root must not schedule a normal reload');
}
const tests = [];
const test = (name, fn) => tests.push({name, fn});

test('01 public exports, offline transport and newly scheduled timers survive elapseTimers', async () => {
  const t = fixture();
  const fired = [];
  t.page.queueTimer(() => { fired.push('old'); t.page.queueTimer(() => fired.push('new'), 1); }, 1);
  t.page.elapseTimers(); assert.deepEqual(fired, ['old']);
  t.page.elapseTimers(); assert.deepEqual(fired, ['old', 'new']);
  for (const name of ['runSignProto', 'runProtocol', 'runAuto', 'stopAuto', 'runAll', 'stopAll',
    'runPilot', 'stopPilot', 'runGift', 'claimTomorrowGift', 'runWatering', 'stopWatering',
    'refreshCredentials', 'gainRead', 'ledgerRead', 'businessState', 'taskGuardRead']) {
    assert.equal(typeof t.api[name], 'function', 'Public entry: ' + name);
  }
  assert.equal(t.calls.length, 0); assertIdle(t);
  await seed(t); assert.equal(guard(t).total, 0);
});

test('02 ordinary completion directly awards 100; stale list gets one complete and never another claim', async () => {
  const t = fixture({rows: [task('video', 102)]});
  await run(t, 'auto'); assertCounts(t, 1, 100); assertIdle(t);
  assert.deepEqual(t.posts.map(c => [c.path, c.body.type]), [[TASK_POST, 'complete']]);
  assert.ok(guard(t).tried && (guard(t).tried.size > 0 || Object.keys(guard(t).tried).length > 0), 'Submitted progress has a guard record');
  await run(t, 'all'); await run(t, 'single'); assertCounts(t, 1, 100);
  const fresh = fixture({rows: [task('video', 102)], storage: t.storage, now: t.clock.now});
  await run(fresh, 'auto'); await run(fresh, 'all'); await run(fresh, 'single');
  assert.equal(fresh.posts.length, 0, 'A genuine new VM/page must retain the submission fence');
  assert.equal(guard(fresh).total, 1); assert.equal(fresh.api.gainRead().total, 100);
});

test('03 state, per-instance progress, token, requestId and credential rotation cannot unlock the same dayProgress', async () => {
  const t = fixture({rows: [task('game', 103)]});
  await run(t, 'all'); assertCounts(t, 1, 100);
  for (const [index, state] of [3, 1, 0].entries()) {
    t.setAccount('A', 'OFFLINE_ROTATED_A_' + index);
    t.rows = [task('game', 103, 0, {state, progress: state === 1 ? 3 : index,
      token: 'OFFLINE_REPLACED_TOKEN_abcdefghijklmnop_' + index,
      requestId: 'OFFLINE_CHANGED_REQUEST_' + index, needReceive: state === 1})];
    await seed(t); await run(t, 'all');
    await settle(t, t.begin(() => t.api.runProtocol(103, state === 1 ? 'award' : 'complete')), {allowRejection: true});
    assert.equal(t.posts.length, 1, 'Mutable response fields are NOT a new task progress');
    assert.equal(guard(t).total, 1);
  }
  const fresh = fixture({rows: [task('game', 103, 0, {state: 0, requestId: 'OFFLINE_NEW_PAGE'})],
    storage: t.storage, now: t.clock.now, kps: 'OFFLINE_A_NEW_PAGE'});
  await run(fresh, 'all'); assert.equal(fresh.posts.length, 0); assert.equal(guard(fresh).total, 1);
});

test('04 authoritative progress advance permits the next write; rollback and repeated high-water progress do not', async () => {
  const t = fixture({rows: [task('video', 104)]});
  await run(t, 'auto'); assertCounts(t, 1, 100);
  t.rows = [task('video', 104, 1)]; await run(t, 'all'); assertCounts(t, 2, 200);
  t.rows = [task('video', 104, 0)]; await run(t, 'auto'); assertCounts(t, 2, 200);
  t.rows = [task('video', 104, 1)]; await run(t, 'auto'); assertCounts(t, 2, 200);
  t.rows = [task('video', 104, 2)]; await run(t, 'auto'); assertCounts(t, 3, 300);
  t.rows = [task('video', 104, 1)]; await run(t, 'all'); assertCounts(t, 3, 300);
  const rolledBackPage = fixture({rows: [task('video', 104, 0)], storage: t.storage, now: t.clock.now});
  await run(rolledBackPage, 'auto'); assert.equal(rolledBackPage.posts.length, 0);
  assert.equal(guard(rolledBackPage).total, 3, 'High-water progress survives a page refresh');
  t.rows = [task('video', 104, 3)]; await run(t, 'all'); assertCounts(t, 3, 300);
  assert.equal(new Set(taskPosts(t).map(c => c.body.requestId)).size, 3, 'Allowed requests use fresh IDs, but IDs never grant permission');
});

test('05 single-task original once-per-page limit survives progress changes; other entries may take advanced progress', async () => {
  const t = fixture({rows: [task('video', 105)]});
  await run(t, 'single'); assertCounts(t, 1, 100);
  t.rows = [task('video', 105, 1)]; await run(t, 'single'); assertCounts(t, 1, 100);
  await run(t, 'auto'); assertCounts(t, 2, 200);
  const fresh = fixture({rows: [task('video', 105, 2)], storage: t.storage, now: t.clock.now});
  await run(fresh, 'single'); assert.equal(fresh.posts.length, 1);
  await run(fresh, 'single'); assert.equal(fresh.posts.length, 1);
  assert.equal(guard(fresh).total, 3); assert.equal(fresh.api.ledgerRead().total, 3);
});

test('06 A to B to A and refresh/re-entry preserve owner-isolated history and counts', async () => {
  const t = fixture({rows: [task('video', 106)]});
  await run(t, 'auto');
  t.setAccount('B'); await run(t, 'all');
  assert.deepEqual(taskPosts(t).map(c => c.uid), ['A', 'B']);
  assert.equal(guard(t).total, 1);
  t.setAccount('A', 'OFFLINE_A_RETURN'); await run(t, 'auto');
  assert.equal(taskPosts(t).length, 2); assert.equal(guard(t).total, 1);
  const fresh = fixture({storage: t.storage, rows: [task('video', 106)], now: t.clock.now});
  await run(fresh, 'all'); assert.equal(fresh.posts.length, 0);
  fresh.setAccount('B', 'OFFLINE_B_RETURN'); await run(fresh, 'auto'); assert.equal(fresh.posts.length, 0);
  fresh.setAccount('A'); fresh.rows = [task('video', 106, 1)]; await run(fresh, 'all');
  assert.equal(fresh.posts.length, 1); assert.equal(fresh.posts[0].uid, 'A'); assert.equal(guard(fresh).total, 2);
  fresh.setAccount('B'); await run(fresh, 'all'); assert.equal(fresh.posts.length, 1); assert.equal(guard(fresh).total, 1);
});

test('07 a new fixture day permits the same task progress without erasing same-day duplication rules', async () => {
  const t = fixture({rows: [task('video', 107)]});
  await run(t, 'auto'); const oldDay = guard(t).day;
  const fresh = fixture({storage: t.storage, rows: [task('video', 107)], now: START + DAY_MS});
  await run(fresh, 'all'); assertCounts(fresh, 1, 100);
  assert.notEqual(guard(fresh).day, oldDay);
  await run(fresh, 'auto'); await run(fresh, 'single'); assertCounts(fresh, 1, 100);
});

test('08 POST/backcheck timeout stays fenced and counted once across a fresh page, including late responses', async () => {
  for (const stage of ['POST', 'after-list', 'after-home']) {
    const gate = deferred(); let posted = false;
    const t = fixture({rows: [task('video', 108)], route(c, url) {
      if (c.path === TASK_POST) { posted = true; if (stage === 'POST') return reply(url, gate.promise); }
      if (posted && c.method === 'GET' && c.path === (stage === 'after-list' ? '/task/queryTaskList' :
        stage === 'after-home' ? '/home' : '/OFFLINE_UNUSED')) return reply(url, gate.promise);
    }});
    const reward = stage === 'POST' ? 0 : 100;
    await run(t, 'all', {allowRejection: true}); assertCounts(t, 1, reward); assertIdle(t);
    const fresh = fixture({storage: t.storage, rows: [task('video', 108)], now: t.clock.now, kps: 'OFFLINE_CHANGED_A'});
    await run(fresh, 'auto'); await run(fresh, 'single'); assert.equal(fresh.posts.length, 0);
    assert.equal(guard(fresh).total, 1);
    gate.resolve(stage === 'POST' ? taskOK(108) : stage === 'after-list' ? success([task('video', 108)]) :
      ok({userInfo: {inviteCode: 'OFFLINE_INVITE_A'}, gameInfo: {accountInfo: {happyPoint: 100000, wateringCost: 600, wateringLeftTimes: 1}}}));
    await flush(16);
    assert.equal(t.posts.length, 1); assert.equal(t.api.gainRead().total, reward, 'A late read/response cannot account for the sent POST twice');
    fresh.clock.now = START + 6 * 60 * 60 * 1000;
    await run(fresh, 'auto'); assert.equal(fresh.posts.length, 0, 'Unknown progress remains fenced well after a transient cooldown');
    fresh.rows = [task('video', 108, 1)]; await run(fresh, 'auto');
    assert.equal(fresh.posts.length, 1, 'Authoritative progress advance may permit the next task after an unknown result');
    assert.equal(guard(fresh).total, 2); assert.equal(fresh.api.ledgerRead().total, 2);
    assert.equal(fresh.api.gainRead().total, reward + 100);
  }
});

test('09 transport throws AFTER dispatch: unknown progress persists, not replayed through another entry', async () => {
  const t = fixture({rows: [task('video', 109)], route(c) {
    if (c.path === TASK_POST) throw Error('OFFLINE_AFTER_DISPATCH');
  }});
  await run(t, 'auto', {allowRejection: true}); assertCounts(t, 1, 0);
  t.control.route = null; await run(t, 'all', {allowRejection: true}); assert.equal(t.posts.length, 1);
  const fresh = fixture({rows: [task('video', 109, 0, {requestId: 'OFFLINE_NEW_ID', state: 0})],
    storage: t.storage, now: START + 6 * 60 * 60 * 1000});
  await run(fresh, 'single', {allowRejection: true}); assert.equal(fresh.posts.length, 0); assert.equal(guard(fresh).total, 1);
});

test('10 native credential and prerequisite GET throw/timeout failures send zero and never create ledger entries', async () => {
  for (const kind of ['single', 'auto', 'all', 'pilot', 'gift', 'water']) {
    for (const failure of ['native-throw', 'native-timeout', 'get-throw', 'get-timeout']) {
      const gate = deferred();
      const t = fixture({route(c, url) {
        if (failure.startsWith('get') && c.method === 'GET') {
          if (failure === 'get-throw') throw Error('OFFLINE_PREREQUISITE_GET');
          return reply(url, gate.promise);
        }
      }});
      await flush();
      if (failure === 'native-throw') t.page.setNativeAccount(new Error('OFFLINE_NATIVE_FAILURE'));
      if (failure === 'native-timeout') t.page.setNativeAccount(gate.promise);
      await run(t, kind, {allowRejection: true});
      assertCounts(t, 0, 0); assertIdle(t);
      await noLaterWrites(t, 0);
    }
  }
});

test('11 ut/sign/miniwua throw or timeout BEFORE dispatch: no false failure ledger or task-budget debit', async () => {
  for (const [kind, bridgeName] of [['all', 'biz.ucparams'], ['all', 'spam.sign'],
    ['single', 'spam.sign'], ['auto', 'biz.ucparams'], ['water', 'security.miniwua']]) {
    for (const failure of ['throw', 'timeout']) {
      const gate = deferred();
      const t = fixture({bridge(name) {
        if (name !== bridgeName) return;
        if (failure === 'throw') throw Error('OFFLINE_BRIDGE_FAILURE');
        return gate.promise;
      }});
      await run(t, kind, {allowRejection: true}); assertCounts(t, 0, 0); assertIdle(t);
    }
  }
});

test('12 missing, throwing or non-persisting storage prevents the POST rather than using an unsafe memory-only fence', async () => {
  for (const mode of ['quota', 'drop', 'absent']) {
    for (const kind of ['single', 'auto', 'all']) {
      const t = fixture({noStorage: mode === 'absent'});
      if (mode !== 'absent') { await seed(t); t.control.storageMode = mode; }
      await run(t, kind, {allowRejection: true});
      assert.equal(t.posts.length, 0, kind + '/' + mode + ': failed durability must fail CLOSED before dispatch');
      if (mode === 'absent') {
        assert.throws(() => t.api.taskGuardRead(t.api.cred), /持久提交台账不可用/);
        assert.throws(() => t.api.ledgerRead(), /持久提交台账不可用/);
      } else { assert.equal(guard(t).total, 0); assert.equal(t.api.ledgerRead().total, 0); }
      assertIdle(t);
    }
  }
});

test('13 all eight write entries own the same root lock during credential/pre-GET preparation', async () => {
  for (const kind of Object.keys(starts)) {
    const t = fixture({signed: false, tomorrowReceived: false});
    await seed(t);
    const gate = deferred(), nativeBefore = t.nativeCalls.length; let paused = false;
    if (kind === 'tomorrow') {
      t.control.route = (c, url) => { if (c.method === 'GET' && c.path === '/home') { paused = true; return reply(url, gate.promise); } };
    } else t.page.setNativeAccount(gate.promise);
    const pending = start(t, kind);
    try {
      await waitFor(t, () => kind === 'tomorrow' ? paused : t.nativeCalls.length > nativeBefore,
        kind + ' actual account/pre-GET call');
      assert.equal(pending.done, false);
      assert.equal(t.posts.length, 0); await assertManualBlocked(t);
    } finally {
      t.control.route = null;
      gate.resolve(kind === 'tomorrow' ? ok({userInfo: {inviteCode: 'OFFLINE_INVITE_A'},
        gameInfo: {accountInfo: {happyPoint: 100000, wateringCost: 600, wateringLeftTimes: 1}},
        activityData: {tomorrowGift: {todayReceived: false, pointAmount: 100}}})
        : {result: 'success', kps_wg: 'OFFLINE_KPS_A', uId: 'A'});
    }
    await settle(t, pending); assertIdle(t);
    assert.ok(t.posts.length > 0, kind + ': owner can proceed after preparation settles');
  }
});

test('14 root lock survives ut/sign/miniwua and an in-flight POST; manual calls do not become nested children', async () => {
  for (const [kind, stage] of [['sign', 'biz.ucparams'], ['single', 'spam.sign'],
    ['water', 'security.miniwua'], ['gift', 'POST']]) {
    const gate = deferred(); let paused = false;
    const t = fixture({signed: false, bridge(name) {
      if (name === stage) { paused = true; return gate.promise; }
    }, route(c, url) {
      if (stage === 'POST' && c.method === 'POST') { paused = true; return reply(url, gate.promise); }
    }});
    await seed(t); const pending = start(t, kind);
    try { await waitFor(t, () => paused, stage); await assertManualBlocked(t); }
    finally {
      gate.resolve(stage === 'biz.ucparams' ? {ut: 'OFFLINE_UT%2F1'} :
        stage === 'spam.sign' ? {output_text: 'OFFLINE_SIGNATURE'} :
        stage === 'security.miniwua' ? {output: {'x-umt': 'OFFLINE_U', 'x-mini-wua': 'OFFLINE_M'}} : ok({pointAmount: 0}));
    }
    await settle(t, pending); assert.equal(t.posts.length, 1); assertIdle(t);
  }
});

test('15 pilot explicitly nests sign/gift/advert/game successfully, but concurrent manual nesting is rejected', async () => {
  const gate = deferred(); let paused = false, firstUt = true;
  const t = fixture({signed: false, tomorrowReceived: false, advanceOnPost: true,
    rows: [task('video', 150), task('game', 151)], bridge(name) {
      if (name === 'biz.ucparams' && firstUt) { firstUt = false; paused = true; return gate.promise; }
    }});
  const pending = start(t, 'pilot');
  try { await waitFor(t, () => paused, 'pilot nested sign ut'); assert.equal(t.posts.length, 0); await assertManualBlocked(t); }
  finally { gate.resolve({ut: 'OFFLINE_UT%2F1'}); }
  await settle(t, pending); assertIdle(t);
  assert.deepEqual(t.posts.map(c => [c.path, c.body.taskType || c.body.type || 'sign']),
    [[SIGN_POST, 'sign'], [GIFT_POST, 'TOMORROW_GIFT'], [TASK_POST, 'complete'], [TASK_POST, 'complete']]);
  assertCounts(t, 2, 400);
  await t.page.advance(3000); assert.equal(t.reloads, 1, 'Positive control: a genuinely normal pilot finish reloads once');
});

test('16 stopping while native credentials or prerequisite GET are pending sends zero and preserves cancellation', async () => {
  for (const kind of Object.keys(stops)) {
    for (const stage of ['native', 'GET']) {
      const gate = deferred(); let paused = false;
      const t = fixture({route(c, url) {
        const wanted = kind === 'auto' || kind === 'all' ? '/task/queryTaskList' : '/home';
        if (stage === 'GET' && c.path === wanted && c.method === 'GET') { paused = true; return reply(url, gate.promise); }
      }});
      if (stage === 'native') await flush();
      const nativeBefore = t.nativeCalls.length;
      if (stage === 'native') t.page.setNativeAccount(gate.promise);
      const pending = start(t, kind);
      try {
        await waitFor(t, () => (stage === 'native' ? t.nativeCalls.length > nativeBefore : paused) && !pending.done,
          kind + '/' + stage);
        assert.equal(business(t).busy, true); t.api[stops[kind]]();
        assert.equal(business(t).cancelled, true, 'Stop is remembered across the awaited prerequisite');
        await assertManualBlocked(t); assert.equal(t.posts.length, 0);
      } finally {
        t.control.route = null;
        gate.resolve(stage === 'native' ? {kps_wg: 'OFFLINE_KPS_A', uId: 'A'} :
          kind === 'auto' || kind === 'all' ? success([task()]) : ok({
            userInfo: {inviteCode: 'OFFLINE_INVITE_A'},
            gameInfo: {accountInfo: {happyPoint: 100000, wateringCost: 600, wateringLeftTimes: 1}},
            activityData: {tomorrowGift: {todayReceived: true, pointAmount: 100}}}));
      }
      await settle(t, pending, {allowRejection: true}); assertCounts(t, 0, 0); assertIdle(t); await noLaterWrites(t, 0);
      if (kind === 'auto') { await run(t, 'auto'); assertCounts(t, 1, 100); }
    }
  }
});

test('17 stop at ut/sign/miniwua checkpoints sends zero, does not unlock by late bridge completion', async () => {
  for (const [kind, bridgeName, phase] of [['auto', 'biz.ucparams'], ['auto', 'spam.sign'],
    ['all', 'biz.ucparams'], ['all', 'spam.sign'], ['pilot', 'biz.ucparams', 'sign'],
    ['pilot', 'spam.sign', 'sign'], ['pilot', 'biz.ucparams', 'gift'], ['pilot', 'spam.sign', 'gift'],
    ['water', 'biz.ucparams'], ['water', 'security.miniwua']]) {
    const gate = deferred(); let paused = false;
    const t = fixture({signed: kind === 'pilot' && phase === 'sign' ? false : true,
      tomorrowReceived: phase === 'gift' ? false : true, bridge(name) {
      if (name === bridgeName) { paused = true; return gate.promise; }
    }});
    const pending = start(t, kind);
    try {
      await waitFor(t, () => paused, kind + '/' + bridgeName); t.api[stops[kind]]();
      assert.equal(business(t).cancelled, true); assert.equal(t.posts.length, 0);
    } finally {
      t.control.bridge = null;
      gate.resolve(bridgeName === 'biz.ucparams' ? {ut: 'OFFLINE_UT%2F1'} : bridgeName === 'spam.sign'
        ? {output_text: 'OFFLINE_SIGNATURE'} : {output: {'x-umt': 'OFFLINE_U', 'x-mini-wua': 'OFFLINE_M'}});
    }
    await settle(t, pending, {allowRejection: true}); assertCounts(t, 0, 0); assertIdle(t); await noLaterWrites(t, 0);
  }
});

test('18 stop AFTER dispatch still counts one successful in-flight operation, no successor or normal reload', async () => {
  for (const kind of Object.keys(stops)) {
    const gate = deferred(); let paused = false, sent = null;
    const t = fixture({rows: [task('video', 180), task('game', 181)], waterLeft: 2, route(c, url) {
      if (c.method === 'POST') { sent = c; paused = true; return reply(url, gate.promise); }
    }});
    const pending = start(t, kind);
    try {
      await waitFor(t, () => paused, kind + ' dispatched POST'); assert.equal(t.posts.length, 1);
      t.api[stops[kind]](); assert.equal(business(t).cancelled, true);
    } finally {
      t.control.route = null;
      gate.resolve(kind === 'water' ? ok({leftHappyPoint: 99400, currentCost: 600,
        statistics: {dailyAppWateringCount: 1}}) : taskOK(sent?.body.taskId || 180));
    }
    await settle(t, pending, {allowRejection: true}); assertIdle(t);
    if (kind === 'water') {
      assert.equal(t.posts[0].path, WATER_POST); assertCounts(t, 0, 0);
      assert.match(t.ui.panel.textContent, /施肥\s*1\s*次/, 'An already-sent successful watering is not reported as zero');
    } else assertCounts(t, 1, 100);
    await noLaterWrites(t, 1);
  }
});

test('19 failed sign-in trips pilot and manual sign button without DOM fallback, later phases, rounds or reload', async () => {
  for (const mode of ['pilot', 'button']) {
    for (const failure of ['query', 'business']) {
      const t = fixture({withSign: true, signed: false, tomorrowReceived: false,
        rows: [task('video', 190), task('game', 191), task('app', 192)], route(c, url) {
          if (failure === 'query' && c.path === '/task/querySignIn') return reply(url, bad('READ_ERROR'));
          if (c.path === SIGN_POST) return reply(url, bad('SIGN_IN_FAIL'));
        }});
      if (mode === 'pilot') await run(t, 'pilot', {allowRejection: true});
      else {
        await seed(t); trustedClick(t.ui.sign);
        await waitFor(t, () => !business(t).busy, 'manual sign button settled');
      }
      assert.equal(t.posts.length, failure === 'query' ? 0 : 1);
      assert.equal(t.posts.filter(c => c.path === SIGN_POST).length, failure === 'query' ? 0 : 1);
      assert.equal(t.page.card.signNodes.day.clickCount || 0, 0, 'Protocol failure must NOT call original DOM sign-in');
      assert.notEqual(t.api.signStatus, 'confirmed'); assert.equal(t.api.gainRead().total, 0);
      assert.ok(business(t).fault, 'A real failed child is communicated to the root');
      assertIdle(t); await noLaterWrites(t, t.posts.length);
    }
  }
});

test('20 ordinary SIGN_ERROR preserves three explicit signature probes; a later valid candidate can finish normally', async () => {
  const rejected = fixture({signed: false, storage: new Map([['qfp_sign_order_v1', '0']]), route(c, url) {
    if (c.path === SIGN_POST) return reply(url, bad('SIGN_ERROR'));
  }});
  assert.equal(await run(rejected, 'sign', {allowRejection: true}), false);
  assert.equal(rejected.posts.length, 3, 'Do not fuse all SIGN_ERROR candidates at the first explicit probe');
  assert.equal(rejected.api.gainRead().total, 0); assertCounts(rejected, 0); assertIdle(rejected);
  let attempts = 0;
  const accepted = fixture({signed: false, tomorrowReceived: false, rows: [],
    storage: new Map([['qfp_sign_order_v1', '0']]), route(c, url) {
      if (c.path === SIGN_POST && ++attempts === 1) return reply(url, bad('SIGN_ERROR'));
    }});
  await run(accepted, 'pilot'); assertIdle(accepted);
  assert.equal(accepted.posts.filter(c => c.path === SIGN_POST).length, 2);
  assert.equal(accepted.posts.filter(c => c.path === GIFT_POST).length, 1);
  assert.equal(taskPosts(accepted).length, 0); assert.equal(accepted.api.gainRead().total, 200);
  await accepted.page.advance(3000); assert.equal(accepted.reloads, 1);
});

test('21 gift child throw, unknown timeout and service limit fuse the pilot before advertising/game/app or next round', async () => {
  for (const failure of ['throw', 'timeout', 'limit']) {
    const gate = deferred();
    const t = fixture({signed: true, tomorrowReceived: false, rows: [task('video', 210), task('game', 211), task('app', 212)],
      route(c, url) {
        if (c.path !== GIFT_POST) return;
        if (failure === 'throw') throw Error('OFFLINE_GIFT_DISPATCH_THROW');
        return reply(url, failure === 'timeout' ? gate.promise : bad('FAIL_SYS_TRAFFIC_LIMIT'));
      }});
    await run(t, 'pilot', {allowRejection: true});
    assert.equal(t.posts.length, 1); assert.equal(t.posts[0].body.taskType, 'TOMORROW_GIFT');
    assert.equal(t.api.gainRead().total, 0); assert.ok(business(t).fault); assertIdle(t);
    await noLaterWrites(t, 1);
  }
});

test('22 advert and game child bridge/POST faults fuse the complete pilot, including its later App phase', async () => {
  for (const [phase, failure] of [['video', 'timeout'], ['video', 'throw'], ['video', 'limit'],
    ['game', 'sign-throw'], ['game', 'limit']]) {
    const gate = deferred(); let videoFinished = false;
    const t = fixture({signed: true, tomorrowReceived: true, advanceOnPost: true,
      rows: [task('video', 220), task('game', 221), task('app', 222)], bridge(name) {
        if (phase === 'game' && failure === 'sign-throw' && videoFinished && name === 'spam.sign') throw Error('OFFLINE_GAME_SIGN_FAILURE');
      }, route(c, url) {
        if (c.path !== TASK_POST) return;
        if (c.body.taskId === 220 && phase === 'game') { videoFinished = true; return; }
        if (c.body.taskId !== (phase === 'video' ? 220 : 221)) return;
        if (failure === 'throw') throw Error('OFFLINE_TASK_DISPATCH_THROW');
        return reply(url, failure === 'timeout' ? gate.promise : bad('FAIL_SYS_TRAFFIC_LIMIT'));
      }});
    await run(t, 'pilot', {allowRejection: true});
    const expected = phase === 'video' ? 1 : failure === 'sign-throw' ? 1 : 2;
    assertCounts(t, expected, phase === 'video' ? 0 : 100);
    assert.equal(t.posts.some(c => c.body?.taskId === 222), false, 'No later App task');
    assert.ok(business(t).fault); assertIdle(t); await noLaterWrites(t, expected);
  }
});

test('23 HTTP/authentication/limit refusal shares persistent owner-bound cooldown across every new write entry', async () => {
  for (const failure of ['HTTP_429', 'AUTH_ERROR', 'LOGIN_EXPIRED', 'FAIL_SYS_TRAFFIC_LIMIT']) {
    const t = fixture({signed: false, tomorrowReceived: false, rows: [task('video', 230)], route(c, url) {
      if (c.path === TASK_POST) return failure === 'HTTP_429' ? reply(url, bad('TOO_MANY_REQUESTS'), 429) : reply(url, bad(failure));
    }});
    await run(t, 'all', {allowRejection: true}); assertCounts(t, 1, 0);
    assert.ok(guard(t).cooldown, 'Server authentication/rate rejection establishes shared cooldown');
    t.control.route = null;
    for (const kind of Object.keys(starts)) { await run(t, kind, {allowRejection: true}); assert.equal(t.posts.length, 1, kind + ': cannot bypass cooldown'); }
    const fresh = fixture({signed: false, tomorrowReceived: false, rows: [task('video', 230)],
      storage: t.storage, now: t.clock.now, kps: 'OFFLINE_A_COOLDOWN_REENTRY'});
    await seed(fresh);
    for (const kind of Object.keys(starts)) { await run(fresh, kind, {allowRejection: true}); assert.equal(fresh.posts.length, 0, kind + ': cooldown persists across a page refresh'); }
    fresh.setAccount('B'); await run(fresh, 'all');
    assert.equal(fresh.posts.length, 1); assert.equal(fresh.posts[0].uid, 'B'); assert.equal(guard(fresh).total, 1);
    fresh.setAccount('A'); await run(fresh, 'auto', {allowRejection: true}); assert.equal(fresh.posts.length, 1); assert.equal(guard(fresh).total, 1);
  }
});

test('24 auto/all/single share exactly 30 actual task POSTs; sign and watering neither spend nor reset that budget', async () => {
  const t = fixture({signed: false, advanceOnPost: true, waterLeft: 2,
    rows: Array.from({length: 10}, (_, i) => task('video', 2400 + i))});
  await run(t, 'auto'); assertCounts(t, 10, 1000);
  t.rows = Array.from({length: 18}, (_, i) => task('game', 2420 + i));
  await settle(t, t.begin(() => t.api.runAll('game')));
  assert.ok(taskPosts(t).length > 10 && taskPosts(t).length <= 28, 'One-key actually contributes to the same budget');
  for (let i = 0; i < 3 && taskPosts(t).length < 28; i++) await settle(t, t.begin(() => t.api.runAll('game')));
  assertCounts(t, 28, 2800);
  t.rows = [task('game', 2450)]; await run(t, 'single'); assertCounts(t, 29, 2900);
  assert.equal(await run(t, 'sign'), true); assertCounts(t, 29, 3000);
  await run(t, 'water'); assertCounts(t, 29, 3000);
  t.rows = [task('video', 2451)]; await run(t, 'auto'); assertCounts(t, 30, 3100);
  t.rows = [task('game', 2452)]; await run(t, 'all'); await run(t, 'single'); assertCounts(t, 30, 3100);
  t.rows = [task('video', 2453)]; await run(t, 'auto'); assertCounts(t, 30, 3100);
  await run(t, 'water'); assertCounts(t, 30, 3100);
  assert.equal(t.posts.filter(c => c.path === SIGN_POST).length, 1);
  assert.equal(t.posts.filter(c => c.path === WATER_POST).length, 2, 'Watering is still available at task-budget exhaustion');
  assert.equal(t.posts.length, 33);
  const fresh = fixture({rows: [task('video', 2454), task('game', 2455)], storage: t.storage, now: t.clock.now});
  await run(fresh, 'all'); await run(fresh, 'auto'); await run(fresh, 'single');
  assert.equal(fresh.posts.length, 0); assert.equal(guard(fresh).total, 30); assert.equal(fresh.api.ledgerRead().total, 30);
});

function legacyStorage(record = {}) {
  const d = new Date(START), day = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  return new Map([
    ['qfp_native_uid_v1', 'A'], ['qfp_uid_v1', 'inviteCode:OFFLINE_INVITE_A'],
    ['qfp_entry_auto_enabled_v1', '0'],
    ['qfp_ledger_v1', JSON.stringify({day, uid: 'inviteCode:OFFLINE_INVITE_A', tried: {}, total: 1, cooldownUntil: 0, ...record})]
  ]);
}
test('25 conservative qfp_ledger_v1 migration retains unknown legacy progress, task budget and active cooldown', async () => {
  for (const result of ['ok', 'pending', 'fail']) {
    const t = fixture({rows: [task('video', 250)], storage: legacyStorage({tried: {'250': {at: START - 1000, result, state: 0}}})});
    await run(t, 'auto'); await run(t, 'all'); await run(t, 'single');
    assert.equal(t.posts.length, 0, 'Legacy taskId with no reliable progress cannot be discarded: ' + result);
    assert.equal(guard(t).total, 1);
    t.rows = [task('video', 250, 1)]; await run(t, 'auto'); assert.equal(t.posts.length, 0, 'Unknown legacy progress is conservatively fenced for the day');
    t.rows = [task('video', 251)]; await run(t, 'all'); assert.equal(t.posts.length, 1); assert.equal(guard(t).total, 2);
    const fresh = fixture({rows: [task('video', 250)], storage: t.storage, now: t.clock.now});
    await run(fresh, 'auto'); assert.equal(fresh.posts.length, 0); assert.equal(guard(fresh).total, 2);
  }
  const capped = fixture({rows: [task('video', 252)], storage: legacyStorage({total: 30})});
  await run(capped, 'auto'); await run(capped, 'all'); await run(capped, 'single');
  assert.equal(capped.posts.length, 0); assert.equal(guard(capped).total, 30);
  const cooling = fixture({signed: false, tomorrowReceived: false, rows: [task('video', 253)],
    storage: legacyStorage({cooldownUntil: START + 30 * 60 * 1000})});
  await seed(cooling);
  for (const kind of Object.keys(starts)) await run(cooling, kind, {allowRejection: true});
  assert.equal(cooling.posts.length, 0, 'Migrating a legacy cooldown cannot open a new write route');
  const expired = fixture({rows: [task('video', 250)], now: START + DAY_MS,
    storage: legacyStorage({total: 30, tried: {'250': {at: START - 1000, result: 'pending'}}})});
  await run(expired, 'auto'); assertCounts(expired, 1, 100);
});

test('26 guarded GET authentication or rate-limit response stops before POST and persists the shared cooldown', async () => {
  for (const kind of ['sign', 'auto', 'all', 'pilot']) {
    for (const refusal of ['http429', 'FLOW_CONTROL']) {
      const wanted = kind === 'sign' ? '/task/querySignIn' : kind === 'pilot' ? '/home' : '/task/queryTaskList';
      const t = fixture({signed: false, route(c, url) {
        if (c.method === 'GET' && c.path === wanted)
          return refusal === 'http429' ? reply(url, bad('HTTP_LIMIT'), 429) : reply(url, bad('FLOW_CONTROL'));
      }});
      await run(t, kind, {allowRejection: true});
      assert.equal(t.posts.length, 0); assert.equal(guard(t).total, 0);
      assert.ok(guard(t).cooldownUntil > t.clock.now);
      assert.ok(business(t).fault); assertIdle(t);
      t.control.route = null;
      for (const next of ['sign', 'single', 'gift', 'water']) await run(t, next, {allowRejection: true});
      assert.equal(t.posts.length, 0, 'A limited query cannot be followed by a different write entry');
    }
  }
});

test('27 each queued task is revalidated after the preceding task; newly completed items are skipped', async () => {
  let t;
  t = fixture({rows: [task('game', 270), task('game', 271)], route(c) {
    if (c.method === 'POST' && c.path === TASK_POST && c.body.taskId === 270)
      t.rows = t.rows.map(row => ({...row, state: 2, progress: row.target}));
  }});
  await run(t, 'all');
  assertCounts(t, 1, 100); assert.equal(taskPosts(t)[0].body.taskId, 270); assertIdle(t);
});

test('28 server TIMEOUT is an unknown watering outcome, not proof of no commit or daily quota exhaustion', async () => {
  const t = fixture({waterLeft: 12, route(c, url) {
    if (c.method === 'POST' && c.path === WATER_POST) return reply(url, bad('TIMEOUT'));
  }});
  await run(t, 'water'); assert.equal(t.posts.length, 1); assert.equal(guard(t).total, 0);
  assert.equal(business(t).fault?.unknown, true); assertIdle(t);
  await run(t, 'water'); assert.equal(t.posts.length, 1, 'No immediate repeat after a business TIMEOUT');
  const fresh = fixture({storage: t.storage, now: t.clock.now, waterLeft: 12});
  await run(fresh, 'water'); assert.equal(fresh.posts.length, 0, 'A fresh page cannot forget the unresolved write');
});

test('29 ordinary NOT_BEGIN ends tomorrow-gift business once, not account-wide cooldown or remaining task stages', async () => {
  const t = fixture({tomorrowReceived: false, advanceOnPost: true,
    rows: [task('video', 290), task('game', 291)], route(c, url) {
      if (c.path === GIFT_POST && c.body?.taskType === 'TOMORROW_GIFT') return reply(url, bad('NOT_BEGIN'));
    }});
  await run(t, 'pilot');
  assert.equal(t.posts.filter(c => c.path === GIFT_POST).length, 1);
  assertCounts(t, 2, 200); assert.equal(guard(t).cooldownUntil, 0);
  assert.equal(business(t).fault, null); assertIdle(t);
  await t.page.advance(3000); assert.equal(t.reloads, 1);
});

test('30 a successful in-flight sign or gift response is accounted once if the page becomes hidden', async () => {
  for (const kind of ['sign', 'gift']) {
    const gate = deferred(); let paused = false;
    const wanted = kind === 'sign' ? SIGN_POST : GIFT_POST;
    const t = fixture({signed: false, route(c, url) {
      if (c.method === 'POST' && c.path === wanted) { paused = true; return reply(url, gate.promise); }
    }});
    const pending = start(t, kind);
    await waitFor(t, () => paused, 'hidden in-flight ' + kind);
    t.page.document.hidden = true;
    gate.resolve(kind === 'sign' ? ok({prizes: [prize(100)]}) : ok({pointAmount: 100}));
    await settle(t, pending, {allowRejection: true});
    assert.equal(t.posts.length, 1); assert.equal(t.api.gainRead().total, 100);
    assert.equal(guard(t).total, 0); assertIdle(t);
  }
});

test('31 corrupt durable registry and missing verified native UID fail closed before a business write', async () => {
  for (const value of ['{broken', JSON.stringify({v: 2, day: 'invalid', accounts: {}}),
    JSON.stringify({v: 1, day: 'invalid', accounts: {'uid:A': {total: -1}}})]) {
    const t = fixture({storage: new Map([['qfp_task_guard_v1', value]])});
    await run(t, 'auto', {allowRejection: true});
    assert.equal(t.posts.length, 0); assert.ok(business(t).fault); assertIdle(t);
  }
  const t = fixture(); await flush();
  t.page.setNativeAccount({kps_wg: 'OFFLINE_UID_MISSING', uId: null});
  await run(t, 'all', {allowRejection: true});
  assert.equal(t.posts.length, 0); assert.ok(business(t).fault); assertIdle(t);
});

const EXPECTED_CHECKS = 31;
assert.equal(tests.length, EXPECTED_CHECKS, 'The intended regression list must not shrink');
let completed = 0, passes = 0, failures = 0, suiteSettled = false;
process.on('beforeExit', () => {
  if (!suiteSettled || completed !== EXPECTED_CHECKS) {
    console.error('WRITE_GUARD_INCOMPLETE checks=' + completed + '/' + EXPECTED_CHECKS);
    process.exitCode = 1;
  }
});
// REAL host timers protect the whole suite and each case, independently of the VM clock.
const suiteWatchdog = setTimeout(() => {
  console.error('WRITE_GUARD_REAL_TIMEOUT checks=' + completed + '/' + EXPECTED_CHECKS);
  process.exit(1);
}, 120000);
(async () => {
  console.log('WRITE_GUARD_SOURCE sha256=' + sourceHash + ' businessState=' + /\b(?:function\s+businessState\b|businessState\s*=)/.test(source) +
    ' taskGuardRead=' + /\b(?:function\s+taskGuardRead\b|taskGuardRead\s*=)/.test(source));
  for (const {name, fn} of tests) {
    let realTimer;
    const orphanBefore = orphanRejections, transportBefore = unexpectedTransport;
    scopeFixtures = [];
    try {
      await Promise.race([fn(), new Promise((_, reject) => {
        realTimer = setTimeout(() => reject(Error('REAL_TIMEOUT: ' + name)), 10000);
      })]);
      for (const t of scopeFixtures) {
        assert.equal(t.tracked.every(state => state.done), true, 'Every explicitly invoked write/read flow must actually settle before PASS');
      }
      assert.equal(orphanRejections, orphanBefore, 'No unhandled promise failure may hide a regression');
      assert.equal(unexpectedTransport, transportBefore, 'No unconfigured transport may be silently swallowed');
      passes++; console.log('PASS: ' + name);
    } catch (error) {
      failures++; console.error('FAIL: ' + name + '\n' + (error?.stack || String(error)));
    } finally {
      clearTimeout(realTimer);
      for (const t of scopeFixtures) t.dispose();
      completed++;
    }
  }
  assert.equal(completed, EXPECTED_CHECKS, 'Every named regression must reach its result');
  assert.equal(passes + failures, EXPECTED_CHECKS, 'Result accounting must be complete');
  assert.equal(orphanRejections, 0, 'No uncaught async work after cases');
  assert.equal(unexpectedTransport, 0, 'All transport was served by the explicit offline mocks');
  suiteSettled = true;
  console.log((failures ? 'WRITE_GUARD_RED' : 'WRITE_GUARD_OK') + ' checks=' + completed +
    ' passed=' + passes + ' failed=' + failures + ' live_network=0 source_sha256=' + sourceHash);
  if (failures) process.exitCode = 1;
})().catch(error => {
  console.error('WRITE_GUARD_SUITE_FAILURE:', error?.stack || error);
  process.exitCode = 1;
}).finally(() => { clearTimeout(suiteWatchdog); });
