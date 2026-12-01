'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

async function farmTests() {
  const root = __dirname;
  const source = fs.readFileSync(path.join(root, 'farm.js'), 'utf8');
  const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
  assert.equal(source.split(tail).length, 2);
  const instrumented = source.replace(tail,
    "  window.__selectionTest = {taskSelected, setTaskSelected, selectedTaskRows, allQueue};\n" + tail);
  let harness = fs.readFileSync(path.join(root, 'test-farm.cjs'), 'utf8').split('(async () => {')[0];
  harness = harness.replace(/^const source = .+$/m, 'const source=globalThis.instrumentedFarm;');
  const sandbox = {require, __dirname: root, EventTarget, Event, URL, setImmediate, instrumentedFarm: instrumented};
  vm.runInNewContext(harness + '\nglobalThis.selectionHelpers={setup,success};', sandbox);
  const {setup, success} = sandbox.selectionHelpers;
  const storage = new Map();
  const page = setup(false, {storage});
  const api = page.window.__selectionTest;
  const a = {id: 101, name: '奖励低任务', event: 'baba_3rd_trigger_event', state: 0,
    progress: 0, target: 1, rewardAmount: 10, callApp: null};
  const b = {id: 102, name: '高奖励任务', event: 'baba_3rd_trigger_event', state: 0,
    progress: 0, target: 1, rewardAmount: 900, callApp: null};
  assert.equal(api.taskSelected(a), true, 'new rows default checked');
  assert.equal(api.taskSelected(b), true);
  api.setTaskSelected(a, false);
  assert.equal(api.taskSelected(a), false);
  assert.deepEqual(JSON.parse(storage.get('qfp_task_selection_v1')), {101: false});
  assert.deepEqual(Array.from(api.selectedTaskRows([a, b]), x => x.id), [102]);
  const built = api.allQueue([a, b], {}, undefined, {});
  assert.deepEqual(Array.from(built.queue, x => x.task.id), [102], 'bulk protocol queue only includes checked rows');
  assert.equal(built.skipped, 1);
  api.setTaskSelected(a, true);
  assert.equal(api.taskSelected(a), true);
  assert.equal(storage.get('qfp_task_selection_v1'), '{}', 'checking a row removes its default-on override');
  const restart = setup(false, {storage});
  assert.equal(restart.window.__selectionTest.taskSelected(a), true);

  const uiPage = setup(false, {storage});
  const ui = uiPage.mount();
  uiPage.xhr(success([a, b]), {url: 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
  assert.equal(ui.list.children.length, 2);
  for (const row of ui.list.children) {
    assert.equal(row.children[0].type, 'checkbox');
    assert.equal(row.children[0].checked, true);
  }
  console.log('PASS: farm list checkboxes default on, persist per task, synchronize bulk queue, and render in detailed rows');
}

class FakeElement {
  constructor(tag) { this.tagName = tag; this.children = []; this.style = {}; this.dataset = {}; this.listeners = {}; this._text = ''; }
  appendChild(node) { this.children.push(node); node.parentElement = this; return node; }
  append(...nodes) { nodes.forEach(n => this.appendChild(n)); }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  setAttribute(name, value) { this[name] = value; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => x.textContent).join(''); }
  dispatch(name, event = {}) { for (const fn of this.listeners[name] || []) fn({...event, stopPropagation() {}, preventDefault() {}}); }
}

function welfareRuntime() {
  const root = __dirname;
  const source = fs.readFileSync(path.join(root, 'welfare.js'), 'utf8').replace(/^\uFEFF/, '');
  const tail = "  return 'WFP_READY';";
  assert.equal(source.split(tail).length, 2);
  const instrumented = source.replace(tail, `  window.__selectionTest = {
    taskSelected, setTaskSelected, selectedTaskRows, taskProfile, shouldSkipIdleExternalTask,
    displayTaskModule, tasksInDisplayModule, listVideoTasks, collectVideoTasks, collectModuleStats,
    async runTask(task) {
      const oldTrigger = trigger, oldGuard = guard, oldSleep = sleep;
      const calls = [];
      trigger = async (tid, type, value, publishId, ext, extraParams) => {
        calls.push({tid, type, value, publishId, ext, extraParams});
        if (type === 'complete') return {success: true, code: 'OK', data: {state: 1, curTask: {id: tid, state: 1, progress: 1, dayTimes: {progress: 1, target: 1}}}};
        return {success: true, code: 'OK', data: {state: 2, curTask: {id: tid, state: 2, progress: 1, dayTimes: {progress: 1, target: 1}}, prizes: [{win: true, rewardType: 'hipo_asset', rewardItem: {amount: 666, name: '测试奖励'}}]}};
      };
      guard = async (_name, _report, fn) => fn(); sleep = async () => {};
      try { await runOneVideoTask(task, {steps: [], rewards: []}, {maxRoundsPerTask: 1, gapMin: 0, gapMax: 0}); return calls; }
      finally { trigger = oldTrigger; guard = oldGuard; sleep = oldSleep; }
    },
    async runDailySigninOnly() {
      const oldQuery = signinQuery, oldMark = ledgerMark, oldRunner = runOneVideoTask;
      let videoRuns = 0;
      signinQuery = async () => ({success: true, code: 'OK', data: {todaySigned: true,
        videoTask: {id: 9001, event: 'quark_motivational_video', state: 0, target: 1, progress: 0}}});
      ledgerMark = () => {}; runOneVideoTask = async () => { videoRuns++; };
      try { await runSignin({steps: [], rewards: []}, {}); return videoRuns; }
      finally { signinQuery = oldQuery; ledgerMark = oldMark; runOneVideoTask = oldRunner; }
    },
    // 「单独签到」与「签到」分类共用 runSigninCategoryTasks：
    // 这里注入任务列表并截获 runOneVideoTask，用来验证它按任务行走。
    async runSigninCategory(list, report, options) {
      const oldRefresh = refreshTaskList, oldRunner = runOneVideoTask, calls = [];
      state.taskList = list; state.taskListReady = true;
      refreshTaskList = async () => list;
      runOneVideoTask = async (t, _r, opts) => { calls.push({id: t.id, opts: opts || {}}); };
      try {
        await runSigninCategoryTasks(report || {steps: [], rewards: []}, options || {});
        return calls;
      } finally { refreshTaskList = oldRefresh; runOneVideoTask = oldRunner; }
    },
    async runTaskOf(task) { return this.runTask(task); },
    async runSignCategory(list) {
      const oldRefresh = refreshTaskList, oldOffer = offerSigninVideo, calls = [];
      state.taskList = list; refreshTaskList = async () => list;
      offerSigninVideo = (_report, task) => { calls.push(task.id); };
      try { await runSigninCategoryTasks({steps: [], rewards: []}); return calls; }
      finally { refreshTaskList = oldRefresh; offerSigninVideo = oldOffer; }
    },
    async runCategory(mode, list) {
      const oldRefresh = refreshTaskList, oldRunner = runOneVideoTask, calls = [];
      state.taskList = list; refreshTaskList = async () => list;
      runOneVideoTask = async task => { calls.push(task.id); };
      try {
        const report = {steps: [], rewards: []}, options = {gapMin: 0, gapMax: 0};
        if (mode === 'daily') await runDaily(report, options);
        else await runBigAward(report, options);
        return calls;
      } finally { refreshTaskList = oldRefresh; runOneVideoTask = oldRunner; }
    },
    routeTasks(resource) { return listVideoTasks({data: {content: resource}}, null); },
    render(list) { state.taskList = list; state.taskListReady = true; panelTaskListEl = document.createElement('div'); updateSelectedTaskCounts(); return panelTaskListEl; }
  };\n${tail}`);
  const storage = new Map();
  const location = new URL('https://b.quark.cn/apps/qk_rewards_center/routes/home');
  const document = {hidden: false, body: null, createElement: tag => new FakeElement(tag),
    getElementById: () => null, documentElement: {appendChild() {}}, head: null};
  let timer = 0;
  const window = {fetch: () => Promise.resolve({}), addEventListener() {}};
  window.top = window;
  const context = {window, document, location, URL, URLSearchParams, console,
    localStorage: {getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key)},
    setTimeout: () => ++timer, clearTimeout() {}, setInterval: () => ++timer, clearInterval() {},
    requestAnimationFrame: fn => ++timer, cancelAnimationFrame() {},
    getComputedStyle: () => ({visibility: 'visible'}), innerWidth: 400, innerHeight: 800};
  window.localStorage = context.localStorage;
  assert.equal(vm.runInNewContext(instrumented, context), 'WFP_READY');
  return {api: window.__selectionTest, storage, source};
}

async function welfareTests() {
  const {api, storage, source} = welfareRuntime();
  const low = {id: 1786329, name: '低奖励任务', module: '大奖任务', sourceModule: '大奖任务',
    state: 0, progress: 0, target: 1, dayProgress: 0, dayTarget: 25,
    dayTimes: {progress: 0, target: 25}, cap: 25, done: 0, raw: {id: 1786329,
      event: 'quark_motivational_video', taskType: 'everydayTimes', target: 1, progress: 0,
      dayTimes: {progress: 0, target: 25}, rewardItems: []}};
  const high = {...low, id: 1786461, name: '高奖励任务', raw: {...low.raw, id: 1786461}};
  assert.equal(api.taskSelected(low), true, 'welfare rows default checked');
  api.setTaskSelected(low, false);
  assert.equal(api.taskSelected(low), false);
  assert.deepEqual(api.selectedTaskRows([low, high]).map(x => x.id), [1786461]);
  assert.deepEqual(JSON.parse(storage.get('wfp_task_selection_v1')), {'1786329': false});
  const panel = api.render([low, high]);
  const checkboxes = [];
  const walk = node => { if (node.tagName === 'input') checkboxes.push(node); node.children.forEach(walk); };
  walk(panel);
  assert.equal(checkboxes.length, 2, 'each displayed welfare task has a checkbox');
  assert.deepEqual(checkboxes.map(x => x.checked), [false, true]);
  checkboxes[1].checked = false;
  checkboxes[1].dispatch('change');
  assert.equal(api.taskSelected(high), false, "checkbox change persists the user's choice");
  assert.equal(await api.runDailySigninOnly(), 0, 'the daily check-in primitive never marks a video as watched');

  const rawBigFromDaily = {id: 1797302, name: '一起攒金币兑现金', event: 'quark_motivational_video',
    taskType: 'everydayTimes', state: 0, target: 1, progress: 0, dayTimes: {target: 10, progress: 0},
    rewardItems: [{mark: 'coin_11', amount: 390}]};
  const rawDailyExternal = {id: 1788063, name: '去淘宝免费领话费', event: 'call_app_token',
    taskType: 'everyday', state: 0, target: 1, progress: 0, dayTimes: {target: 1, progress: 0},
    publishId: 10747, extra: '{}', rewardItems: [{mark: 'video_120', amount: 666}]};
  const categorized = api.routeTasks([{attributes: {module_name: '日常任务'}, taskList: [rawBigFromDaily, rawDailyExternal]}]);
  assert.equal(api.displayTaskModule(categorized.find(t => t.id === 1797302)), '大奖任务',
    'MODULE_OVERRIDES controls the visible batch category');
  assert.deepEqual(Array.from(api.tasksInDisplayModule(categorized, '大奖任务'), t => t.id), [1797302]);
  assert.deepEqual(Array.from(api.tasksInDisplayModule(categorized, '日常任务'), t => t.id), [1788063]);
  assert.deepEqual(Array.from(await api.runCategory('bigAward', categorized)), [1797302],
    'visible 大奖归属 selects the 大奖 batch even when sourceModule says 日常');
  assert.deepEqual(Array.from(await api.runCategory('daily', categorized)), [1788063],
    'visible 日常 batch excludes tasks moved to another UI category');
  assert.deepEqual(Array.from(api.collectModuleStats(categorized), x => [x.module, x.total]),
    [['大奖任务', 1], ['日常任务', 1]], 'category totals are grouped by visible UI module');
  api.setTaskSelected(categorized.find(t => t.id === 1797302), false);
  assert.deepEqual(Array.from(api.collectModuleStats(categorized), x => [x.module, x.total]),
    [['日常任务', 1]], 'unchecking a task removes it from category denominator');

  const signA = {id: 9901, name: '签到视频A', event: 'quark_motivational_video', module: '签到', sourceModule: '签到',
    state: 0, progress: 0, target: 1, dayTimes: {progress: 0, target: 1}, raw: {id: 9901,
      event: 'quark_motivational_video', taskType: 'everyday', state: 0, progress: 0, target: 1,
      dayTimes: {progress: 0, target: 1}, rewardItems: [{amount: 100}]}};
  const signB = {...signA, id: 9902, name: '签到视频B', raw: {...signA.raw, id: 9902}};
  api.setTaskSelected(signA, false); api.setTaskSelected(signB, true);
  assert.deepEqual(Array.from(await api.runSignCategory([signA, signB])), [9902],
    'the sign category offers only a checked, pending video from the original page');

  // 「单独签到」按钮与「签到」分类一键共用同一套任务行流程：
  // 指定 taskId 时也走 runOneVideoTask，不再只挑一个待看视频。
  const signTask = {id: 9101, name: '签到领金币', event: 'quark_click_event', module: '签到',
    sourceModule: '签到', state: 0, progress: 0, target: 1, dayTimes: {progress: 0, target: 1},
    raw: {id: 9101, event: 'quark_click_event', taskType: 'everyday', state: 0, progress: 0,
      target: 1, publishId: 10747, dayTimes: {progress: 0, target: 1},
      rewardItems: [{mark: 'coin_9', amount: 90}]}};
  const signVideo = {id: 9102, name: '签到看视频', event: 'quark_motivational_video', module: '签到',
    sourceModule: '签到', state: 0, progress: 0, target: 1, dayTimes: {progress: 0, target: 1},
    raw: {id: 9102, event: 'quark_motivational_video', taskType: 'everyday', state: 0,
      progress: 0, target: 1, dayTimes: {progress: 0, target: 1}}};
  const one = await api.runSigninCategory([signTask, signVideo], {steps: [], rewards: []}, {taskId: 9101});
  assert.deepEqual(Array.from(one, x => x.id), [9101],
    'single check-in entry targets exactly the requested task row');
  const all = await api.runSigninCategory([signTask, signVideo], {steps: [], rewards: []}, {});
  assert.deepEqual(Array.from(all, x => x.id), [9101, 9102],
    'check-in category walks every pending task row, video included');
  assert.equal(all[1].opts.openSigninVideo, false,
    'batch does not auto-open the original sign-in video page');
  const single = await api.runSigninCategory([signTask, signVideo], {steps: [], rewards: []},
    {taskId: 9101, openSigninVideo: true});
  assert.equal(single[0].opts.openSigninVideo, true,
    'the sign-in button forwards openSigninVideo to the task row');

  // 签到视频仍只走原页观看，不能被当成通用任务提交观看结果。
  const videoCalls = await api.runTask(signVideo);
  assert.deepEqual(Array.from(videoCalls, x => x.type), [],
    'sign-in video must not submit generic complete/award');

  if (process.argv.includes('--welfare-ui-only')) {
    console.log('PASS: welfare checkbox persistence, displayed groups and sign selection');
    return;
  }

  const tao = {id: 1788063, event: 'call_app_token', state: 0, target: 1, progress: 0, dayTimes: {target: 1, progress: 0}};
  const dianping = {id: 1786641, event: 'call_app_token', state: 0, target: 1, progress: 0, dayTimes: {target: 1, progress: 0}};
  const qianwen = {id: 1794628, event: 'call_app_token', state: 0, target: 1, progress: 0, dayTimes: {target: 1, progress: 0}};
  const unrelated = {id: 9990001, event: 'call_app_token', state: 0, target: 1, progress: 0, dayTimes: {target: 1, progress: 0}};
  for (const task of [tao, dianping]) {
    const profile = api.taskProfile(task);
    assert.equal(profile.awardOnly, undefined, 'trial items should use complete→award rather than award-only');
    assert.equal(profile.autoCompleteFromIdle, true);
    assert.equal(profile.publishIdValue, 10747);
    assert.equal(api.shouldSkipIdleExternalTask(task, {skipJumpZero: true}), false);
    const calls = await api.runTask(task);
    assert.deepEqual(Array.from(calls, x => x.type), ['complete', 'award']);
    assert.equal(calls[0].publishId, 10747);
    if (task.id === 1786641) assert.equal(calls[0].extraParams.biz_award_type, 'video');
  }
  // 1794628 体验千问：真机实测无需「去完成」，与去百度/去携程同型，idle state 直接 complete→award
  const qwProfile = api.taskProfile(qianwen);
  assert.equal(qwProfile.awardOnly, undefined, 'qianwen must not be award-only');
  assert.equal(qwProfile.autoCompleteFromIdle, true);
  assert.equal(qwProfile.publishIdValue, 9860);
  assert.equal(api.shouldSkipIdleExternalTask(qianwen, {skipJumpZero: true}), false,
    'qianwen no longer waits for a manual App jump');
  const qwCalls = await api.runTask(qianwen);
  assert.deepEqual(Array.from(qwCalls, x => x.type), ['complete', 'award'],
    'qianwen runs the generic two-phase trigger from idle state');
  assert.equal(qwCalls[0].publishId, 9860);
  assert.equal(qwCalls[0].value, 1);
  assert.equal(api.shouldSkipIdleExternalTask(unrelated, {skipJumpZero: true}), true,
    'unprofiled idle App-jump tasks retain the skip rule');
  for (const fn of ['runVideos', 'runGames', 'runDaily', 'runBigAward', 'runSearch', 'pilotNothingLeft']) {
    const at = source.indexOf('async function ' + fn + '(');
    assert.notEqual(at, -1, 'function exists: ' + fn);
    const body = source.slice(at, source.indexOf('\n  }', at) + 4);
    assert.match(body, /selectedTaskRows|taskSelected/, fn + ' consults task selection');
  }
  console.log('PASS: welfare task rows persist selection; Taobao/Dianping try complete→award at idle, while other App tasks retain skip rule');
}

(async () => {
  if (!process.argv.includes('--welfare-ui-only')) await farmTests();
  await welfareTests();
  console.log('TASK_SELECTION_OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
