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
  const instrumented = source.replace(tail, `
  const fixture = window.fixture, reply = data => ({success:true, code:'OK', data});
  const copy = data => JSON.parse(JSON.stringify(data));
  // Production identity()/pilotGuard() remain active, including identity(true) between stages.
  state.identity = {...fixture.account}; state.identityAt = Date.now(); state.uid = fixture.account.uid;
  async function taskFixture(task) {
    const oldTrigger = trigger, oldSleep = sleep, oldQuery = signinQuery, oldSign = signinSign;
    const calls = [], signModes = [], events = [], report = newReport('task');
    const signinVideo = isSigninVideo(task);
    let signed = false, video = copy(task.raw || task);
    const data = () => ({todaySigned:signed, videoTaskId:video.id, videoTask:copy(video),
      completeDays:signed?2:1, currentStreak:signed?2:1});
    state.stop = false; state.accountChanged = false;
    signinQuery = async () => { events.push('query'); return reply(data()); };
    signinSign = async options => {
      if (options.beforeSend) await options.beforeSend();
      signModes.push(options.mode); events.push('sign'); assert.equal(options.mode,'VIDEO');
      signed = true; video = {...video, state:7, progress:1, dayTimes:{progress:1,target:1}};
      return reply({state:data(), rewards:[]});
    };
    trigger = async (tid, type, value, publishId, ext, extraParams, beforeSend) => {
      if (beforeSend) await beforeSend();
      calls.push({tid, type, value, publishId, ext, extraParams}); events.push(type);
      if (signinVideo) {
        assert.equal(tid,video.id); assert.equal(type,'complete'); assert.equal(value,1);
        assert.equal(publishId,undefined); assert.equal(ext,undefined); assert.equal(extraParams,undefined);
        video = {...video, state:2, progress:1, dayTimes:{progress:1,target:1}};
        return reply({state:2, curTask:copy(video),
          prizes:[{win:true,rewardItem:{mark:'coin_fixture',name:'实际金币',amount:1499}}]});
      }
      if (type === 'complete') return reply({state:1, curTask:{id:tid,state:1,progress:1,dayTimes:{progress:1,target:1}}});
      return reply({state:2, curTask:{id:tid,state:2,progress:1,dayTimes:{progress:1,target:1}},
        prizes:[{win:true,rewardType:'hipo_asset',rewardItem:{amount:666,name:'测试奖励'}}]});
    };
    sleep = async () => {};
    try {
      await identity(true);
      await runOneVideoTask(task, report, {maxRoundsPerTask:1, gapMin:0, gapMax:0});
      return {calls, signModes, events, report, ledger:copy(readLedger())};
    } finally { trigger=oldTrigger; sleep=oldSleep; signinQuery=oldQuery; signinSign=oldSign; }
  }
  window.__selectionTest = {
    taskSelected, setTaskSelected, selectedTaskRows, taskProfile, shouldSkipIdleExternalTask,
    displayTaskModule, tasksInDisplayModule, listVideoTasks, collectVideoTasks, collectModuleStats,
    get unexpected() { return fixture.unexpected; }, get identityReads() { return fixture.identityReads; },
    async runTask(task) { return (await taskFixture(task)).calls; },
    runSigninRow: taskFixture,
    async runDailySigninOnly() {
      const oldQuery=signinQuery, oldTrigger=trigger, oldSign=signinSign;
      const report=newReport('signin'); let writes=0;
      signinQuery = async () => reply({todaySigned:true, videoTaskId:9001,
        videoTask:{id:9001,event:'quark_motivational_video',taskType:'everyday',
          state:0,target:1,progress:0,dayTimes:{progress:0,target:1}}});
      trigger = signinSign = async () => { writes++; throw Error('Already-signed chain must be read-only'); };
      try {
        await runSignin(report, await identity(true), {});
        return {writes, report, ledger:copy(readLedger())};
      } finally { signinQuery=oldQuery; trigger=oldTrigger; signinSign=oldSign; }
    },
    // Group main chain owns signin videos; this helper tests only remaining category routing.
    async runSigninCategory(list, report, options) {
      const oldRefresh=refreshTaskList, oldRunner=runOneVideoTask, calls=[];
      state.taskList=list; state.taskListReady=true;
      refreshTaskList=async opts=>{ assert.equal(opts.requireSignin,true); return list; };
      runOneVideoTask=async (t,_r,opts)=>{ calls.push({id:t.id,opts:opts||{}}); };
      try {
        await runSigninCategoryTasks(report || newReport('signin'),options||{});
        return calls;
      } finally { refreshTaskList=oldRefresh; runOneVideoTask=oldRunner; }
    },
    async runCategory(mode, list) {
      const oldRefresh = refreshTaskList, oldRunner = runOneVideoTask, calls = [];
      state.taskList = list; refreshTaskList = async () => list;
      runOneVideoTask = async task => { calls.push(task.id); };
      try {
        const report = newReport(mode), options = {gapMin: 0, gapMax: 0};
        if (mode === 'daily') await runDaily(report, options);
        else await runBigAward(report, options);
        return calls;
      } finally { refreshTaskList = oldRefresh; runOneVideoTask = oldRunner; }
    },
    routeTasks(resource) { return listVideoTasks({data: {content: resource}}, null); },
    render(list) { state.taskList = list; state.taskListReady = true; panelTaskListEl = document.createElement('div'); updateSelectedTaskCounts(); return panelTaskListEl; }
  };
${tail}`);
  const storage = new Map();
  const location = new URL('https://b.quark.cn/apps/qk_rewards_center/routes/home');
  const document = {hidden: false, body: null, createElement: tag => new FakeElement(tag),
    getElementById: () => null, documentElement: {appendChild() {}}, head: null};
  let timer = 0;
  const fixture={unexpected:0,identityReads:0,account:{ut:'FAKE_UT_ONLY',kps:'FAKE_KPS_ONLY',uid:'FAKE_UID_ONLY'}};
  const noNetwork=()=>{ fixture.unexpected++; throw Error('Network disabled in selection regression'); };
  const window = {fixture, fetch:noNetwork, addEventListener() {}, ucapi:{invoke(name) {
    if (name==='account.getUserInfo') { fixture.identityReads++; return {kps_wg:fixture.account.kps,uid:fixture.account.uid}; }
    if (name==='biz.ucparams') return {ut:fixture.account.ut};
    fixture.unexpected++; throw Error('Unconfigured offline bridge '+name);
  }}};
  window.top = window;
  const context = {window, document, location, URL, URLSearchParams, assert, fetch:noNetwork,
    console:{log(){},warn(){},error(){}},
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
  const already=await api.runDailySigninOnly();
  assert.equal(already.writes,0,'server already-signed skips the entire video/VIDEO write chain');
  assert.equal(already.report.signinConfirmed,true);
  assert.equal(already.report.snapshot.todaySigned,true);
  assert.equal(already.ledger.signin.code,'ALREADY');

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
  assert.deepEqual(Array.from(await api.runSigninCategory([signA, signB])), [],
    'category remainder never replays signin videos, regardless of checkbox selection');

  // runSigninGroup owns the video chain; runSigninCategoryTasks handles checked non-video rows.
  // A specific taskId must not cause a video to be submitted through the category remainder.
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
  assert.deepEqual(Array.from(all, x => x.id), [9101],
    'category only runs other pending signin tasks; the video belongs to the main chain');
  assert.equal(all[0].opts.requireSelected,true,'other category rows retain checkbox guards');
  assert.equal(all[0].opts.openSigninVideo,false);
  const single = await api.runSigninCategory([signTask, signVideo], {steps: [], rewards: []},
    {taskId: 9101, openSigninVideo: true});
  assert.equal(single[0].opts.openSigninVideo, true,
    'legacy UI option is forwarded only to the non-video task row');
  assert.deepEqual(Array.from(await api.runSigninCategory([signTask,signVideo],undefined,{taskId:9102})),[],
    'single video id is excluded from category remainder too');
  const otherSign={...signTask,id:9103,name:'签到其余任务B',raw:{...signTask.raw,id:9103}};
  api.setTaskSelected(otherSign,false);
  assert.deepEqual(Array.from(await api.runSigninCategory([signTask,signVideo,otherSign]),x=>x.id),[9101],
    'unchecked non-video signin tasks stay excluded');
  api.setTaskSelected(otherSign,true);
  assert.deepEqual(Array.from(await api.runSigninCategory([signTask,signVideo,otherSign]),x=>x.id),[9101,9103],
    'category still walks all checked remaining task rows');

  // The actual single-row runner routes isSigninVideo through the same guarded dynamic-id chain.
  const video=await api.runSigninRow(signVideo);
  assert.deepEqual(Array.from(video.events),['query','complete','sign']);
  assert.deepEqual(Array.from(video.calls,x=>x.type),['complete'],'no generic award for signin videos');
  assert.equal(video.calls[0].tid,9102); assert.equal(video.calls[0].value,1);
  assert.equal(video.calls[0].publishId,undefined); assert.deepEqual(Array.from(video.signModes),['VIDEO']);
  assert.equal(video.report.ok,true); assert.equal(video.report.signinConfirmed,true);
  assert.equal(video.report.snapshot.todaySigned,true); assert.equal(video.report.taskRewards['9102'],1499);
  assert.equal(video.ledger.signin.code,'VIDEO'); assert.equal(video.ledger.tasks['9102'].count,1);
  assert.equal(video.report.steps.some(s=>s.code==='AWAITING_VIEW'),false);
  assert.ok(api.identityReads>1,'forced identity checks are backed by the fake account bridge');
  assert.equal(api.unexpected,0);

  if (process.argv.includes('--welfare-ui-only')) {
    console.log('PASS: welfare checkbox persistence, displayed groups, non-video sign selection and real single-row VIDEO chain');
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
  assert.equal(api.unexpected,0,'all welfare fixtures stay offline');
  console.log('PASS: welfare task rows persist selection; signin rows use VIDEO, category excludes duplicate video; Taobao/Dianping/Qianwen keep complete→award while other App tasks retain skip rule');
}

(async () => {
  if (!process.argv.includes('--welfare-ui-only')) await farmTests();
  await welfareTests();
  console.log('TASK_SELECTION_OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
