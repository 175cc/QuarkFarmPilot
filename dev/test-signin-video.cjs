'use strict';
// Offline protocol regression: production runners/guards/signers, fake fetch/bridges/clock/storage only.
// Expose at WFP_READY; never replace runSignin, callApi, trigger, signinSign, guard or full orchestration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const sourcePath = path.join(__dirname, 'welfare.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const hash = s => createHash('sha256').update(s).digest('hex');
const beforeHash = hash(source);
const marker = "  return 'WFP_READY';";
assert.equal(source.split(marker).length, 2, 'unique exposure boundary');
const tested = source.replace(marker, `  window.__signin_test = {
    run, runSignin, runSigninGroup, runOneVideoTask, newReport, identity, state,
    setTaskSelected, taskSelected, readLedger, heldThisRun, refreshTaskList,
    pilotNothingLeft, listVideoTasks, collectModuleStats, isSigninVideo, today,
    signinStatusLabel: typeof signinStatusLabel === 'function' ? signinStatusLabel : null,
    mountReceipt: element => welfareCompletion.mount(element)
  };
${marker}`);
const ok = data => ({success: true, code: 'OK', data});
const clone = data => JSON.parse(JSON.stringify(data));
const prefix = '/quark/welfare/v5';
const endpoints = {query: prefix + '/signin/query', sign: prefix + '/signin/sign', complete: prefix + '/trigger'};
const initialTime = Date.UTC(2026, 11, 4, 8);
const storageApi = map => ({getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k)});
const rawVideo = (id, state = 0) => ({id, name: '签到视频', event: 'quark_motivational_video',
  state, progress: state === 2 || state === 7 ? 1 : 0, target: 1, taskType: 'everyday',
  dayTimes: {progress: state === 2 || state === 7 ? 1 : 0, target: 1},
  publishId: 11252, rewardItems: [{mark: 'coin_108', name: '108金币', amount: 1596}]});
const won = amount => ({win: true, rewardItem: {mark: 'coin_108', name: '108金币', amount}});
async function flush() { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); }

function fixture(options = {}) {
  const clock = {now: initialTime};
  const storage = options.storage || new Map(), session = new Map(), timers = new Map();
  const calls = [], bridges = [], logs = [];
  let sequence = 0, timerId = 0, notified = 0;
  const account = {kps: 'FAKE_KPS_ONLY', uid: 'FAKE_UID_ONLY', ut: 'FAKE_UT_ONLY'};
  const model = {signed: options.signed ?? false, videoTaskId: options.id ?? 4805642,
    video: rawVideo(options.id ?? 4805642, options.videoState ?? 0), coin: options.coin ?? 0,
    amount: options.amount ?? 1499, account, resource: options.resource || []};
  const data = () => ({todaySigned: model.signed, completeDays: model.signed ? 2 : 1,
    currentStreak: model.signed ? 2 : 1, videoTaskId: model.videoTaskId, videoTask: clone(model.video),
    videoBoostCoin: 1596});
  if (options.queryPatch) Object.assign(model, options.queryPatch);
  const host = {id: 'wfp-panel', attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; }};
  const document = {hidden: false, body: null, head: null, addEventListener() {},
    getElementById: id => id === host.id ? host : null};
  const location = new URL('https://b.quark.cn/apps/qk_rewards_center/routes/home');
  const window = {addEventListener() {}, QfpDone: {autoDone() { notified++; }}};
  window.top = window;
  const localStorage = storageApi(storage), sessionStorage = storageApi(session);
  const context = {window, document, location, localStorage, sessionStorage, URL, URLSearchParams,
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [clock.now])); }
      static now() { return clock.now; } },
    performance: {now: () => clock.now - initialTime}, AbortController,
    crypto: {randomUUID: () => '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0')},
    console: {log: (...args) => logs.push(args.join(' ')), warn: (...args) => logs.push(args.join(' '))},
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, {fn, at: clock.now + Number(ms)}); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => ++timerId, clearInterval() {},
    requestAnimationFrame: () => ++timerId, cancelAnimationFrame() {},
    history: {replaceState(_state, _title, url) { location.href = new URL(url, location.href).href; }}
  };
  Object.assign(window, {localStorage, sessionStorage, location});
  const t = {clock, model, storage, session, timers, calls, bridges, logs, document, window, host,
    get api() { return window.__signin_test; }, get notified() { return notified; }, data,
    reply(url, body) { return {ok: true, status: 200, url, json: async () => clone(body)}; },
    posts: kind => calls.filter(c => c.method === 'POST' && (!kind || c.path === endpoints[kind])),
    ledger: () => JSON.parse(storage.get('wfp_ledger_v1') || '{}'),
    async settle(promise) {
      let done = false, value, error;
      Promise.resolve(promise).then(v => { done = true; value = v; }, e => { done = true; error = e; });
      for (let i = 0; i < 100; i++) {
        await flush();
        if (done) { if (error) throw error; return value; }
        const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        assert.ok(due, 'offline operation must settle or have a simulated timer');
        const [id, event] = due; timers.delete(id); clock.now = Math.max(clock.now, event.at); event.fn();
      }
      throw Error('bounded offline execution exceeded');
    },
    async run(mode = 'signin', params = {}) { return this.settle(this.api.run(mode, {gapMin: 0, gapMax: 0, ...params})); }
  };
  window.ucapi = {invoke(name, params) {
    bridges.push({name, text: params.text});
    if (options.bridge) {
      const result = options.bridge(name, params, t);
      if (result !== undefined) return result;
    }
    if (name === 'account.getUserInfo') return {kps_wg: account.kps, uid: account.uid};
    if (name === 'biz.ucparams') return {ut: account.ut};
    if (name === 'spam.sign') return {output_text: 'OFFLINE_SIGNATURE'};
    throw Error('Unconfigured offline bridge ' + name);
  }};
  window.fetch = async (url, init) => {
    const u = new URL(url);
    assert.ok(['https://coral2.quark.cn', 'https://coral3.quark.cn'].includes(u.origin), 'only known fixture hosts');
    const c = {url, host: u.origin, path: u.pathname, method: init.method,
      params: Object.fromEntries(u.searchParams), init};
    calls.push(c);
    if (options.route) {
      const custom = await options.route(c, t);
      if (custom !== undefined) return t.reply(url, custom);
    }
    if (c.path === prefix + '/home') return t.reply(url, ok({coinBalance: model.coin, cashBalance: 0}));
    if (c.path === prefix + '/resource') return t.reply(url, ok({content: model.resource}));
    if (c.path === endpoints.query) return t.reply(url, ok(data()));
    if (c.path === endpoints.complete) {
      assert.equal(Number(c.params.tid), model.videoTaskId, 'no unrelated generic write');
      assert.equal(c.params.type, 'complete');
      model.video = rawVideo(model.videoTaskId, 2);
      model.coin += Number(model.amount);
      return t.reply(url, ok({state: 2, curTask: {id: model.videoTaskId, progress: 1}, prizes: [won(model.amount)]}));
    }
    if (c.path === endpoints.sign) {
      assert.equal(c.params.mode, 'VIDEO', 'NORMAL fallback is forbidden');
      model.signed = true; model.video = rawVideo(model.videoTaskId, 7);
      return t.reply(url, ok({receiptId: 3572466, signDate: '2026-12-04', duplicateDate: false,
        rewards: [], state: data()}));
    }
    throw Error('Unconfigured offline endpoint ' + c.path);
  };
  context.fetch = window.fetch;
  assert.equal(vm.runInNewContext(tested, context), 'WFP_READY');
  // Do not run the injection's delayed startup/spy timers. All runner timers remain real production logic.
  timers.clear();
  document.body = {appendChild() {}}; // receipt host exists; no actual panel or GUI is constructed.
  t.api.mountReceipt(host);
  return t;
}

let passed = 0;
async function check(name, fn) {
  let timer;
  try { await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('test hung: ' + name)), 5000); })]); }
  finally { clearTimeout(timer); }
  passed++; console.log('PASS: ' + name);
}
function noSigninLedger(t) { assert.equal(t.ledger().signin ?? null, null); }
function noNormal(t) { assert.ok(t.posts('sign').every(c => c.params.mode === 'VIDEO')); }
function unknownTimeout(c) {
  return new Promise((_, reject) => c.init.signal.addEventListener('abort', () => {
    const error = Error('simulated abort'); error.name = 'AbortError'; reject(error);
  }, {once: true}));
}

(async () => {
  await check('真实抓包结构：query → complete(无publishId/空body) → VIDEO；1499而非1596/108', async () => {
    const t = fixture(), r = await t.run();
    assert.equal(r.ok, true); assert.deepEqual(t.posts().map(c => c.path), [endpoints.complete, endpoints.sign]);
    const complete = t.posts('complete')[0], sign = t.posts('sign')[0];
    assert.equal(complete.host, 'https://coral3.quark.cn'); assert.equal(sign.host, complete.host);
    assert.equal(complete.params.tid, '4805642'); assert.equal(complete.params.type, 'complete');
    assert.equal(complete.params.value, '1'); assert.equal('publishId' in complete.params, false);
    assert.equal(complete.init.body, undefined); assert.equal(sign.init.body, undefined);
    assert.equal(sign.params.mode, 'VIDEO'); assert.ok(t.bridges.some(c => c.name === 'spam.sign' && c.text.endsWith('VIDEO')));
    assert.equal(r.rewards.length, 1); assert.equal(r.rewards[0].amount, 1499);
    assert.equal(r.taskRewards['4805642'], 1499); assert.equal(r.snapshot.coinBalance, 1499);
    assert.equal(r.snapshot.todaySigned, true); assert.deepEqual(Array.from(r.snapshot.signDays), [2, 2]);
    assert.deepEqual(Array.from(t.api.state.signDays), [2, 2]); assert.equal(t.api.state.todaySigned, true);
    assert.equal(t.api.state.taskList.find(x => x.id === 4805642).state, 7);
    assert.equal(t.ledger().signin.code, 'VIDEO'); assert.equal(t.ledger().tasks['4805642'].count, 1);
    assert.equal(t.notified, 0, 'standalone is not a full-completion event');
  });
  await check('当次动态id/string amount与server=false旧ledger：不阻断新协议', async () => {
    const t = fixture({id: 9876543, amount: '317', coin: 20});
    assert.equal(t.api.today(), '2026-12-4', 'ledger uses the production unpadded local date key');
    t.storage.set('wfp_ledger_v1', JSON.stringify({date: t.api.today(), signin: {code: 'OK'}, tasks: {9876543: {count: 99}}}));
    assert.equal(t.api.readLedger().signin.code, 'OK', 'the old ledger really belongs to today, rather than being silently ignored');
    assert.equal(t.api.readLedger().tasks['9876543'].count, 99);
    const r = await t.run();
    assert.equal(t.posts('complete')[0].params.tid, '9876543'); assert.equal(r.taskRewards['9876543'], 317);
    assert.equal(r.snapshot.coinBalance, 337); assert.equal(t.ledger().signin.code, 'VIDEO'); noNormal(t);
  });
  await check('已签到即跳过视频/签到，不因未完成视频再领一次', async () => {
    const t = fixture({signed: true}); const r = await t.run();
    assert.equal(t.posts().length, 0); assert.equal(r.snapshot.todaySigned, true);
    assert.equal(t.ledger().signin.code, 'ALREADY'); assert.equal(r.rewards.length, 0);
  });
  for (const videoState of [2, 7]) await check('query false但视频state=' + videoState + '：只续登记VIDEO，不重复complete', async () => {
    const t = fixture({videoState}), r = await t.run();
    assert.equal(t.posts('complete').length, 0); assert.equal(t.posts('sign').length, 1);
    assert.equal(r.taskRewards, undefined); assert.equal(r.rewards.length, 0); assert.equal(r.snapshot.todaySigned, true);
  });
  await check('单行task与签到分类共用真实链；resource旧副本不能覆盖query/video最新状态', async () => {
    const id = 7123456, t = fixture({id, videoState: 2, resource: [{attributes: {module_name: '大奖任务'}, taskList: [rawVideo(id)]}]});
    const r = await t.run('task', {taskId: id});
    assert.equal(t.posts('complete').length, 0); assert.equal(t.posts('sign').length, 1);
    assert.equal(t.api.state.taskList.filter(x => x.id === id).length, 1);
    assert.equal(t.api.state.taskList.find(x => x.id === id).state, 7); assert.equal(r.snapshot.todaySigned, true);
  });
  await check('held任务遇到刷新任务列表state=done仍保持held；没有通用权威完成查询，不解除门禁或发布回执', async () => {
    const id = 4805642;
    const t = fixture({resource: [{attributes: {module_name: '大奖任务'}, taskList: [rawVideo(id)]}], route(c) {
      if (c.path === endpoints.complete) return {success: false, code: 'UNKNOWN_RESULT'};
      if (c.path === endpoints.query) return ok(t.data());
    }});
    const r = await t.run('full');
    assert.equal(t.api.heldThisRun(r, id), true);
    assert.equal(t.notified, 0);
    // 模拟随后服务端资源明确显示同一 task ID 完成；刷新还会取签到 query，但它不负责任意福利任务。
    t.model.resource = [{attributes: {module_name: '大奖任务'}, taskList: [rawVideo(id, 2)]}];
    t.model.video = rawVideo(id, 2);
    // Fixture签到查询模型保持未完成，只将 /resource 更新为服务端任务完成快照。
    await t.api.refreshTaskList();
    assert.equal(t.api.state.taskList.find(x => x.id === id).state, 2);
    assert.equal(t.api.heldThisRun(r, id), true, '仅此运行的 report hold 不被无权威关联机制清除');
    assert.equal(t.notified, 0, 'held项不能转成全自动完成回执');
    assert.equal(t.posts('complete').length, 1, '不因刷新而自动重放写请求');
    assert.match(source, /signin\/query/);
    assert.doesNotMatch(source, /\/task\/status|\/task\/query/, '不虚构不存在于代码的通用任务完成 endpoint');
  });

  await check('未知任务id没有来源画像时禁止generic写入', async () => {
    const t = fixture(), r = await t.run('task', {taskId: 7777777});
    assert.equal(t.posts().length, 0); assert.equal(r.ok, false); noSigninLedger(t);
  });
  for (const scenario of ['query-error', 'query-network', 'missing-signed', 'missing-id', 'mismatched-id', 'missing-task', 'unknown-state', 'unsupported-event']) {
    await check('来源保护：' + scenario + ' 不进行签到或generic写入', async () => {
      const t = fixture({route(c, t) {
        if (c.path !== endpoints.query) return;
        if (scenario === 'query-error') return {success: false, code: 'READ_ERROR'};
        if (scenario === 'query-network') throw Error('offline read failure');
        const d = t.data();
        if (scenario === 'missing-signed') delete d.todaySigned;
        if (scenario === 'missing-id') delete d.videoTaskId;
        if (scenario === 'mismatched-id') d.videoTaskId++;
        if (scenario === 'missing-task') delete d.videoTask;
        if (scenario === 'unknown-state') delete d.videoTask.state;
        if (scenario === 'unsupported-event') d.videoTask.event = 'quark_click_event';
        return ok(d);
      }});
      const r = await t.run(); assert.equal(t.posts().length, 0); assert.equal(r.ok, false); noSigninLedger(t);
      if (scenario === 'unsupported-event') {
        await t.run('task', {taskId: 4805642}); assert.equal(t.posts().length, 0, 'even a supported generic event cannot bypass signin source checks');
      }
    });
  }
  for (const scenario of ['rejected', 'network', 'timeout', 'outer-only', 'no-progress', 'zero-progress', 'no-prizes', 'zero-reward', 'wrong-cur-id']) {
    await check('complete ' + scenario + '：full后续轮次held，保留勾选、不VIDEO/不NORMAL/不发完成回执', async () => {
      const t = fixture({route(c, t) {
        if (c.path !== endpoints.complete) return;
        if (scenario === 'rejected') return {success: false, code: 'DECLINED'};
        if (scenario === 'network') throw Error('unknown write result');
        if (scenario === 'timeout') return unknownTimeout(c);
        const d = {state: 2, curTask: {id: 4805642, progress: 1}, prizes: [won(1499)]};
        if (scenario === 'outer-only') return ok({});
        if (scenario === 'no-progress') delete d.curTask.progress;
        if (scenario === 'zero-progress') d.curTask.progress = 0;
        if (scenario === 'no-prizes') d.prizes = [];
        if (scenario === 'zero-reward') d.prizes[0].rewardItem.amount = 0;
        if (scenario === 'wrong-cur-id') d.curTask.id++;
        return ok(d);
      }});
      const r = await t.run('full');
      assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 0); noNormal(t);
      assert.equal(t.api.taskSelected(4805642), true); assert.equal(t.api.heldThisRun(r, 4805642), true);
      assert.ok(r.signinHeld); assert.equal(t.notified, 0); noSigninLedger(t);
    });
  }
  for (const scenario of ['rejected', 'network', 'timeout', 'nested-false', 'outer-true-only']) {
    await check('VIDEO ' + scenario + '：不写假ledger、不重放未知sign、不重复complete', async () => {
      const t = fixture({route(c, t) {
        if (c.path !== endpoints.sign) return;
        if (scenario === 'rejected') return {success: false, code: 'DECLINED'};
        if (scenario === 'network') throw Error('unknown sign result');
        if (scenario === 'timeout') return unknownTimeout(c);
        return ok(scenario === 'nested-false' ? {state: t.data(), rewards: []} : {todaySigned: true, rewards: []});
      }});
      const r = await t.run('full');
      assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 1); noNormal(t); noSigninLedger(t);
      assert.equal(t.api.taskSelected(4805642), true); assert.equal(t.notified, 0); assert.equal(r.snapshot.todaySigned, false);
      assert.equal(r.taskRewards['4805642'], 1499); assert.equal(r.rewards.length, 1);
    });
  }
  await check('sign无嵌套状态但成功query回读true，才写ledger并同步天数/视频', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.sign) { t.model.signed = true; t.model.video = rawVideo(4805642, 7); return ok({rewards: []}); }
    }}), r = await t.run();
    assert.equal(t.ledger().signin.code, 'VIDEO'); assert.equal(r.snapshot.todaySigned, true);
    assert.equal(r.rewards.length, 1); assert.deepEqual(Array.from(r.snapshot.signDays), [2, 2]);
    assert.ok(r.steps.some(x => x.name === 'signin-confirm' && x.ok));
  });
  await check('query嵌套data.state也正常推进；sign嵌套true优先于外层false', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.query) return ok({state: t.data()});
      if (c.path === endpoints.sign) {
        t.model.signed = true; t.model.video = rawVideo(4805642, 7);
        return ok({todaySigned: false, rewards: [], state: t.data()});
      }
    }}), r = await t.run();
    assert.equal(r.ok, true); assert.equal(r.snapshot.todaySigned, true); assert.equal(r.taskRewards['4805642'], 1499);
    assert.equal(t.ledger().signin.code, 'VIDEO'); assert.equal(t.api.state.taskList[0].state, 7);
  });
  await check('complete多个win prizes按实际amount合计，未中奖与sign空rewards不重复计', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.complete) {
        t.model.video = rawVideo(4805642, 2); t.model.coin += 540;
        return ok({state: 2, curTask: {id: 4805642, progress: 1},
          prizes: [won('311'), won(229), {...won(99999), win: false}]});
      }
    }}), r = await t.run();
    assert.equal(r.rewards.length, 2); assert.equal(r.taskRewards['4805642'], 540);
    assert.equal(r.snapshot.coinBalance, 540); assert.equal(t.posts('sign').length, 1);
  });
  await check('sign外层OK但确认query异常：状态未知、不写ledger、不发full通知', async () => {
    let posted = false;
    const t = fixture({route(c) {
      if (c.path === endpoints.sign) { posted = true; return ok({rewards: []}); }
      if (posted && c.path === endpoints.query) return {success: false, code: 'CONFIRM_READ_ERROR'};
    }}), r = await t.run('full');
    assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 1);
    assert.equal(r.snapshot.todaySigned, null); noSigninLedger(t); assert.equal(t.notified, 0);
  });
  await check('未知complete后动态id变化也不绕过本轮hold，用户勾选均保留', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.complete) {
        t.model.videoTaskId = 9876543; t.model.video = rawVideo(9876543);
        throw Error('unknown result then rotated task id');
      }
    }}), r = await t.run('full');
    assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 0);
    assert.equal(t.api.taskSelected(4805642), true); assert.equal(t.api.taskSelected(9876543), true);
    assert.ok(r.signinHeld); noSigninLedger(t); assert.equal(t.notified, 0);
  });
  await check('同report并发/重复触发只写一次；server再次false也不重放本轮已写阶段', async () => {
    const t = fixture(), id = await t.settle(t.api.identity(true)), r = t.api.newReport('signin');
    await t.settle(Promise.all([t.api.runSignin(r, id), t.api.runSignin(r, id)]));
    assert.equal(t.posts().length, 2);
    await t.settle(t.api.runSigninGroup(r, id)); assert.equal(t.posts().length, 2);
    t.model.signed = false; t.model.video = rawVideo(4805642);
    await t.settle(t.api.runSigninGroup(r, id)); assert.equal(t.posts().length, 2); assert.ok(r.signinHeld);
  });
  await check('公开run重复启动仍受原running互斥保护', async () => {
    const t = fixture(); await t.settle(Promise.all([t.api.run('signin'), t.api.run('signin')]));
    assert.equal(t.posts().length, 2); assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 1);
  });
  for (const videoState of [0, 2]) await check('未签到且视频未勾选(state=' + videoState + ')：零写入且full不能发通知', async () => {
    const t = fixture({videoState}); t.api.setTaskSelected(4805642, false);
    const r = await t.run('full'); assert.equal(t.posts().length, 0); noSigninLedger(t);
    assert.equal(t.notified, 0); assert.equal(r.snapshot.todaySigned, false); assert.equal(t.api.taskSelected(4805642), false);
  });
  await check('complete返回时取消勾选：保留实际奖励统计，不继续VIDEO或写signin ledger', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.complete) { t.api.setTaskSelected(4805642, false); return ok({state: 2,
        curTask: {id: 4805642, progress: 1}, prizes: [won(1499)]}); }
    }}), r = await t.run();
    assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 0); noSigninLedger(t);
    assert.equal(r.taskRewards['4805642'], 1499); assert.equal(t.api.taskSelected(4805642), false);
  });
  for (const when of ['query', 'complete', 'sign']) for (const kind of ['stop', 'identity', 'day', 'background']) {
    await check(when + '返回时' + kind + '：不继续写/不写签到ledger/不发完成通知', async () => {
      let changed = false;
      const t = fixture({route(c, t) {
        if (c.path !== endpoints[when] || changed) return;
        changed = true;
        if (kind === 'stop') t.api.state.stop = true;
        if (kind === 'identity') { t.model.account.kps = 'FAKE_OTHER_KPS'; t.model.account.uid = 'FAKE_OTHER_UID'; }
        if (kind === 'day') t.clock.now += 86400000;
        if (kind === 'background') t.document.hidden = true;
        if (when === 'query') return ok(t.data());
        if (when === 'complete') return ok({state: 2, curTask: {id: 4805642, progress: 1}, prizes: [won(1499)]});
        return ok({state: {...t.data(), todaySigned: true}});
      }}), r = await t.run('full');
      assert.equal(t.posts('complete').length, when === 'query' ? 0 : 1);
      assert.equal(t.posts('sign').length, when === 'sign' ? 1 : 0);
      noSigninLedger(t); assert.equal(t.notified, 0); assert.ok(r.stopReason);
    });
  }
  for (const phase of ['complete', 'sign']) for (const kind of ['stop', 'identity', 'unchecked']) {
    await check(phase + '异步签名桥期间' + kind + '：beforeSend再次守护，拒绝实际HTTP写入', async () => {
      let changed = false;
      const t = fixture({bridge(name, params, t) {
        if (name !== 'spam.sign' || changed || (phase === 'sign') !== params.text.endsWith('VIDEO')) return;
        changed = true;
        if (kind === 'stop') t.api.state.stop = true;
        if (kind === 'identity') t.model.account.kps = 'FAKE_CHANGED_DURING_SIGNATURE';
        if (kind === 'unchecked') t.api.setTaskSelected(4805642, false);
      }}), r = await t.run('full');
      assert.equal(t.posts('complete').length, phase === 'complete' ? 0 : 1);
      assert.equal(t.posts('sign').length, 0); noSigninLedger(t); assert.equal(t.notified, 0);
      assert.equal(r.ok, false);
    });
  }
  await check('过期单行taskId不写另一个当次视频', async () => {
    const t = fixture({id: 9876543}), r = await t.run('signin', {taskId: 4805642});
    assert.equal(t.posts().length, 0); assert.equal(r.ok, false); noSigninLedger(t);
  });
  await check('full成功门禁：确认签到 + 原其余门禁；金币取最后home真值', async () => {
    const t = fixture({route(c, t) { if (c.path === prefix + '/home' && t.model.signed) return ok({coinBalance: 8901}); }});
    const r = await t.run('full');
    assert.equal(r.ok, true); assert.equal(r.signinConfirmed, true); assert.equal(r.snapshot.todaySigned, true);
    assert.equal(r.taskRewards['4805642'], 1499); assert.equal(r.snapshot.coinBalance, 8901);
    assert.equal(t.notified, 1); assert.match(t.host.getAttribute('data-qfp-auto-done'), /^[0-9a-f]{24}:\d+:8901$/);
  });
  await check('held诊断项：签到成功且其余完成条件满足时不阻断回执', async () => {
    const other = {...rawVideo(1786329, 0), state: 1, dayTimes: {progress: 0, target: 1}};
    const t = fixture({resource: [{attributes: {module_name: '大奖任务'}, taskList: [other]}], route(c) {
      if (c.path === endpoints.complete && c.params.tid === '1786329') return ok({state: 2, prizes: []});
    }}), r = await t.run('full');
    assert.equal(r.snapshot.todaySigned, true); assert.equal(t.api.heldThisRun(r, 1786329), true); assert.equal(t.notified, 1);
  });
  await check('审查回归1：resource大奖同ID旧副本 + 第3次query READ_ERROR，不得generic complete(publishId)→award', async () => {
    let queries = 0;
    const id = 4805642, t = fixture({resource: [{attributes: {module_name: '大奖任务'}, taskList: [rawVideo(id)]}], route(c) {
      if (c.path === endpoints.query && ++queries === 3) return {success: false, code: 'READ_ERROR'};
      if (c.path === endpoints.complete && c.params.publishId) return ok(c.params.type === 'complete'
        ? {state: 1, curTask: {id, state: 1, progress: 1}}
        : {state: 2, curTask: {id, state: 2, progress: 1}, prizes: [won(999)]});
    }}), r = await t.run('full');
    assert.equal(t.posts('complete').length, 1, 'only the verified signin complete, never a generic duplicate');
    assert.equal(t.posts('complete')[0].params.publishId, undefined);
    assert.equal(t.posts('sign').length, 1); assert.equal(r.taskRewards[id], 1499);
    assert.equal(r.signinConfirmed, true, 'subsequent valid query restores confirmation');
    assert.equal(t.notified, 1);
  });
  await check('审查回归1：document已识别来源ID跨run保留，但query失败不能复用旧签到参数', async () => {
    let failQueries = false;
    const id = 4805642, t = fixture({resource: [{attributes: {module_name: '大奖任务'}, taskList: [rawVideo(id)]}], route(c) {
      if (failQueries && c.path === endpoints.query) return {success: false, code: 'READ_ERROR'};
    }});
    await t.run('signin'); const count = t.posts().length; failQueries = true;
    const r = await t.run('task', {taskId: id});
    assert.equal(t.api.state.signinTaskId, null, 'the active query ID is invalidated');
    assert.equal(t.api.isSigninVideo(t.api.state.taskList.find(x => x.id === id)), true, 'source-only memory still blocks generic writes');
    assert.equal(t.posts().length, count, 'neither generic writes nor stale signin writes');
    assert.equal(r.snapshot.todaySigned, null); assert.ok(r.signinHeld); assert.equal(t.notified, 0);
  });
  await check('审查回归2：成功query false→true恢复confirmation；第二轮提前收工仍正常发通知', async () => {
    let queries = 0;
    const t = fixture({route(c, t) {
      if (c.path === endpoints.query && ++queries === 3) return ok({...t.data(), todaySigned: false});
    }}), r = await t.run('full');
    assert.equal(r.ok, true); assert.equal(r.signinConfirmed, true); assert.equal(t.notified, 1);
    assert.equal(t.posts('complete').length, 1); assert.equal(t.posts('sign').length, 1);
    assert.ok(t.logs.some(x => x.includes('第 2 轮：检测到当日任务已全部完成，提前收工')));
  });
  await check('query恢复true不解除signinHeld/writes：未知写入仍禁止重放与完成通知', async () => {
    const t = fixture({route(c, t) {
      if (c.path === endpoints.complete) {
        t.model.signed = true; t.model.video = rawVideo(4805642, 7);
        throw Error('write result unknown although server later reports signed');
      }
    }}), r = await t.run('full');
    assert.equal(r.signinConfirmed, true); assert.ok(r.signinHeld); assert.equal(r.signinWrites.complete, true);
    assert.equal(t.api.heldThisRun(r, 4805642), true); assert.equal(t.posts('complete').length, 1);
    assert.equal(t.posts('sign').length, 0); assert.equal(t.notified, 0); assert.equal(r.ok, false);
  });
  for (const when of ['chain-query-2', 'confirm-query-3']) for (const kind of ['stop', 'identity', 'day', 'background', 'unchecked']) {
    await check(when + '返回边界' + kind + '：拒绝后续写入/ledger/回执', async () => {
      let queries = 0, changed = false;
      const t = fixture({route(c, t) {
        if (when === 'confirm-query-3' && c.path === endpoints.sign) {
          t.model.signed = true; t.model.video = rawVideo(4805642, 7);
          return ok({rewards: []}); // force the production confirmation-read branch.
        }
        if (c.path !== endpoints.query) return;
        queries++;
        if (queries !== (when === 'chain-query-2' ? 2 : 3)) return;
        changed = true;
        if (kind === 'stop') t.api.state.stop = true;
        if (kind === 'identity') { t.model.account.kps = 'FAKE_QUERY_BOUNDARY_KPS'; t.model.account.uid = 'FAKE_QUERY_BOUNDARY_UID'; }
        if (kind === 'day') t.clock.now += 86400000;
        if (kind === 'background') t.document.hidden = true;
        if (kind === 'unchecked') t.api.setTaskSelected(4805642, false);
        return ok(t.data());
      }}), r = await t.run('full');
      assert.equal(changed, true, 'the requested query boundary was actually reached');
      assert.equal(t.posts('complete').length, when === 'chain-query-2' ? 0 : 1);
      assert.equal(t.posts('sign').length, when === 'chain-query-2' ? 0 : 1);
      noSigninLedger(t); assert.equal(t.notified, 0); assert.equal(t.api.state.running, false);
      if (kind === 'unchecked') assert.equal(t.api.taskSelected(4805642), false);
      else assert.ok(r.stopReason);
    });
  }
  for (const kind of ['stop', 'identity', 'ut', 'day', 'background', 'page', 'report-replaced']) {
    await check('审查回归3：最终home await期间' + kind + '，不发布过期full回执且释放running', async () => {
      let release, reached = false, owner;
      const blocked = new Promise(resolve => { release = resolve; });
      const t = fixture({signed: true, route(c, t) {
        if (c.path === prefix + '/home' && t.calls.filter(x => x.path === c.path).length === 3) {
          reached = true; owner = t.api.state.report; return blocked;
        }
      }});
      const pending = t.api.run('full', {gapMin: 0, gapMax: 0});
      for (let i = 0; i < 50 && !reached; i++) await flush();
      assert.equal(reached, true); assert.equal(t.api.state.running, true, 'final home remains inside the run mutex');
      if (kind === 'stop') t.api.state.stop = true;
      if (kind === 'identity') { t.model.account.kps = 'FAKE_FINAL_HOME_KPS'; t.model.account.uid = 'FAKE_FINAL_HOME_UID'; }
      if (kind === 'ut') t.model.account.ut = 'FAKE_FINAL_HOME_UT';
      if (kind === 'day') t.clock.now += 86400000;
      if (kind === 'background') t.document.hidden = true;
      if (kind === 'page') t.window.location.pathname = '/not-welfare';
      if (kind === 'report-replaced') t.api.state.report = t.api.newReport('foreign-owner');
      if (kind === 'stop') {
        const count = t.calls.length, ignored = await t.api.run('signin');
        assert.equal(ignored, owner); assert.equal(t.api.state.report, owner);
        assert.equal(t.api.state.stop, true, 'ignored new runs cannot clear the old run stop flag');
        assert.equal(t.calls.length, count);
      }
      release(ok({coinBalance: 5678})); const r = await t.settle(pending);
      assert.equal(r, owner); assert.equal(r.ok, false); assert.ok(r.stopReason);
      assert.equal(t.notified, 0); assert.equal(t.host.getAttribute('data-qfp-auto-done'), '');
      assert.equal(t.api.state.running, false);
    });
  }
  await check('最终home期间新run必须忽略，不能覆盖report/清stop/起第二条链；发布后再解锁', async () => {
    let release, reached = false, owner;
    const blocked = new Promise(resolve => { release = resolve; });
    const t = fixture({signed: true, route(c, t) {
      if (c.path === prefix + '/home' && t.calls.filter(x => x.path === c.path).length === 3) {
        reached = true; owner = t.api.state.report; return blocked;
      }
    }});
    const pending = t.api.run('full', {gapMin: 0, gapMax: 0});
    for (let i = 0; i < 50 && !reached; i++) await flush();
    assert.equal(reached, true); assert.equal(t.api.state.running, true);
    const callCount = t.calls.length, ignored = await t.api.run('signin');
    assert.equal(ignored, owner); assert.equal(t.api.state.report, owner); assert.equal(t.calls.length, callCount);
    assert.equal(t.notified, 0); assert.equal(t.api.state.running, true);
    let runningAtPublish = false;
    t.window.QfpDone.autoDone = () => { runningAtPublish = t.api.state.running; };
    release(ok({coinBalance: 5678})); const r = await t.settle(pending);
    assert.equal(r, owner); assert.equal(r.ok, true); assert.equal(r.snapshot.coinBalance, 5678);
    assert.equal(runningAtPublish, true); assert.match(t.host.getAttribute('data-qfp-auto-done'), /^[0-9a-f]{24}:\d+:5678$/);
    assert.equal(t.api.state.running, false);
  });
  for (const kind of ['network', 'timeout', 'business-error']) {
    await check('最终home ' + kind + '：不通知且finally总是释放锁', async () => {
      const t = fixture({signed: true, route(c, t) {
        if (c.path !== prefix + '/home' || t.calls.filter(x => x.path === c.path).length !== 3) return;
        assert.equal(t.api.state.running, true);
        if (kind === 'network') throw Error('offline final home failed');
        if (kind === 'timeout') return unknownTimeout(c);
        return {success: false, code: 'FINAL_HOME_ERROR'};
      }}), r = await t.run('full');
      assert.equal(r.ok, false); assert.equal(t.notified, 0); assert.equal(t.api.state.running, false); assert.ok(r.stopReason);
      const retry = await t.run('full');
      assert.notEqual(retry, r); assert.equal(retry.ok, true); assert.equal(t.notified, 1, 'a new user run can start after finalization released the mutex');
    });
  }
  for (const kind of ['stop', 'identity', 'ut', 'day', 'background', 'report-replaced', 'bridge-error']) {
    await check('最终home后强制身份桥await期间' + kind + '：再次门禁保护旧回执', async () => {
      let finalHome = false, reached = false, release;
      const blocked = new Promise(resolve => { release = resolve; });
      const t = fixture({signed: true, route(c, t) {
        if (c.path === prefix + '/home' && t.calls.filter(x => x.path === c.path).length === 3) finalHome = true;
      }, bridge(name) {
        if (finalHome && name === 'account.getUserInfo') { reached = true; return blocked; }
      }});
      const pending = t.api.run('full', {gapMin: 0, gapMax: 0});
      for (let i = 0; i < 50 && !reached; i++) await flush();
      assert.equal(reached, true, 'finalization force-reads identity instead of using the five-minute cache');
      assert.equal(t.api.state.running, true);
      if (kind === 'stop') t.api.state.stop = true;
      if (kind === 'identity') { t.model.account.kps = 'FAKE_FINAL_BRIDGE_KPS'; t.model.account.uid = 'FAKE_FINAL_BRIDGE_UID'; }
      if (kind === 'ut') t.model.account.ut = 'FAKE_FINAL_BRIDGE_UT';
      if (kind === 'day') t.clock.now += 86400000;
      if (kind === 'background') t.document.hidden = true;
      if (kind === 'report-replaced') t.api.state.report = t.api.newReport('bridge-foreign-owner');
      if (kind === 'stop') {
        const owner = t.api.state.report, count = t.calls.length, ignored = await t.api.run('signin');
        assert.equal(ignored, owner); assert.equal(t.api.state.report, owner);
        assert.equal(t.api.state.stop, true); assert.equal(t.calls.length, count);
      }
      release(kind === 'bridge-error' ? {} : {kps_wg: t.model.account.kps, uid: t.model.account.uid});
      const r = await t.settle(pending);
      assert.equal(r.ok, false); assert.ok(r.stopReason); assert.equal(t.notified, 0); assert.equal(t.api.state.running, false);
    });
  }
  await check('UI状态文案：null/undefined未读显示未确认；默认视频签到与complete→VIDEO提示', async () => {
    const t = fixture(); assert.equal(t.window.__welfare.version, '0.5.67');
    assert.equal(t.api.signinStatusLabel(null), '未确认');
    assert.equal(t.api.signinStatusLabel(undefined), '未确认'); assert.equal(t.api.signinStatusLabel(false), '未完成');
    assert.equal(t.api.signinStatusLabel(true), '已完成');
    assert.match(source, /watch\.textContent = '视频签到'/);
    assert.match(source, /const AUTO_HINT = '[^']*complete → VIDEO[^']*不降级 NORMAL[^']*'/);
    assert.doesNotMatch(source, /bits\.push\(isSigninVideo\(t\) \? '原页观看'/);
    assert.match(source, /lines\.push\('签到：' \+ signinStatusLabel/);
  });
  assert.equal(hash(fs.readFileSync(sourcePath, 'utf8')), beforeHash, 'fixtures never write production source or real log files');
  console.log('PASS: ' + passed + ' offline signin-video cases; no business network, GUI, native logs, install or restart.');
})().catch(error => { console.error(error); process.exitCode = 1; });
