'use strict';
// Read-only audit: execute the unmodified project JS in its offline WebView fixture.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = process.env.QFP_PROJECT || path.resolve(__dirname, '..');
const original = fs.readFileSync(path.join(ROOT, 'farm.js'), 'utf8');
const mainFixed = /function signatureRejected\(/.test(original);
const finishFixed = /function scheduleFarmRefresh\(/.test(original);
const expose = `  window.__audit = {
 runSignProto, pullSign, refreshCredentials, claimTomorrowGift, runGift,
 runAuto, stopAuto, runAll, stopAll, runPilot, stopPilot, pilotNothingLeft,
 runWatering, stopWatering, applyHome, pilotNote, autoNote, allNote, gainRead,
 get cred() { return {...cred}; }, get state() { return {...state}; },
 get signStatus() { return signStatus; }, get autoBusy() { return autoBusy; },
 get allBusy() { return allBusy; }, get autoStopped() { return autoStopRequested; },
 get allStopped() { return allStopRequested; }, get pilotLog() { return pilotLogText; }
 };
  mount();
  return root ? 'QFP_READY' : 'QFP_WAIT';`;
const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(original.split(tail).length, 2);
const instrumented = original.replace(tail, expose);
let harness = fs.readFileSync(path.join(ROOT, 'test-farm.cjs'), 'utf8').split('(async () => {')[0];
harness = harness.replace(/^const source = .+$/m, 'const source = globalThis.auditSource;');
// Advance existing fake timers without deleting newly scheduled timers (in-memory fixture only).
harness = harness.replace("elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }",
 "elapseTimers() { for (const [id,{fn}] of [...timers.entries()]) { if (timers.has(id)) { timers.delete(id); fn(); } } }");
const sandbox = {require, __dirname: ROOT, EventTarget, Event, URL, setImmediate, auditSource: instrumented};
vm.runInNewContext(harness + '\nglobalThis.helpers={setup,success,trustedClick};', sandbox);
const {setup, success} = sandbox.helpers;
const ok = data => ({success: true, code: 'OK', data});
const bad = code => ({success: false, code, data: {}});
const reply = (url, payload) => ({ok: true, status: 200, url, json: async () => payload});
const tick = () => new Promise(r => setImmediate(r));
async function flush(n = 4) { for (let i = 0; i < n; i++) await tick(); }
async function drive(t, n = 25) { for (let i = 0; i < n; i++) { await flush(); t.page.elapseTimers(); await flush(); } }
function deferred() { let resolve; const promise = new Promise(r => resolve = r); return {promise, resolve}; }
function make(opts = {}) {
 const page = setup(opts.withSign || false, {storage: opts.storage});
 page.window.ucapi = {invoke(name) {
   if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
   if (name === 'spam.sign') return {output_text: 'FAKE_SIGNATURE'};
   if (name === 'security.miniwua') return {output: {'x-umt': 'FAKE_UMT', 'x-mini-wua': 'FAKE_MINI'}};
   throw new Error('Unexpected bridge ' + name);
 }};
 page.xhr(success([]), {url: 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
 if (opts.native) page.setNativeAccount(opts.native);
 const ui = page.mount();
 const audit = page.window.__audit;
 const calls = [];
 const home = opts.home || {gameInfo: {accountInfo: {happyPoint: 100000, wateringCost: 600, wateringLeftTimes: 0}},
   activityData: {tomorrowGift: {todayReceived: true, pointAmount: 1000}}};
 page.setProtocolRouter((url, params) => {
   const u = new URL(url), body = params.body ? JSON.parse(params.body) : null;
   const call = {path: u.pathname, method: params.method, body}; calls.push(call);
   if (opts.route) { const result = opts.route(call, url, params); if (result !== undefined) return result; }
   if (u.pathname === '/home') return reply(url, ok(home));
   if (u.pathname === '/task/queryTaskList') return reply(url, success([]));
   if (u.pathname === '/task/querySignIn') return reply(url, ok({todayCompleted: true}));
   if (u.pathname === '/task/triggerSignIn') return reply(url, ok({prizes: []}));
   throw Error('Unexpected mocked endpoint ' + u.pathname);
 });
 return {page, ui, audit, calls, home, posts: p => calls.filter(c => c.method === 'POST' && (!p || c.path === p))};
}
const results = [];
function record(id, facts) { results.push({id, ...facts}); console.log(JSON.stringify({id, ...facts})); }
(async () => {
 // 1. A cached signature order leaves a rejected response in res, which is later mistaken for success.
 {
  const t = make({storage: new Map([['qfp_sign_order_v1', '0']]), route(c,u) {
   if (c.path === '/task/triggerSignIn') return reply(u, bad('SIGN_ERROR'));
   if (c.path === '/task/querySignIn') return reply(u, mainFixed ? ok({todayCompleted:false}) : bad('READ_ERROR'));
  }});
  const result = await t.audit.runSignProto();
  assert.equal(t.posts().length, mainFixed ? 3 : 4); assert.equal(result, !mainFixed); assert.equal(t.audit.signStatus, mainFixed ? 'failed' : 'confirmed');
  record('SIGN_FALSE_SUCCESS', {fixed:mainFixed,all_requests_rejected:t.posts().length,function_return:result,status:t.audit.signStatus});
 }
 // 2. TOMORROW_GIFT cannot be claimed until the unrelated MULTI_OPEN_GIFT probe succeeds.
 {
  const t = make({route(c,u) {
   if (c.path === '/home') return reply(u,ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},activityData:{tomorrowGift:{todayReceived:false,pointAmount:1400}}}));
   if (c.path === '/task/drawCustomTaskAward') return reply(u, c.body.taskType === 'MULTI_OPEN_GIFT' ? bad('NO_AWARD') : ok({pointAmount: 1400}));
  }});
  const cred = await t.audit.refreshCredentials('audit', true);
  let error; try { await t.audit.claimTomorrowGift(cred); } catch (e) { error = e.qfpMessage; }
  assert.equal(t.posts().length,1); assert.equal(t.posts()[0].body.taskType,mainFixed ? 'TOMORROW_GIFT' : 'MULTI_OPEN_GIFT');
  assert.equal(!!error,!mainFixed);
  record('TOMORROW_BLOCKED_BY_OTHER_GIFT',{fixed:mainFixed,sent_types:t.posts().map(c=>c.body.taskType),error: error || null,tomorrow_available_but_never_requested:!mainFixed});
 }
 // 3. When the probe actually claims an unrelated gift, its reward is not included in local totals.
 {
  const t = make({route(c,u) {
   if (c.path === '/home') return reply(u,ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},activityData:{tomorrowGift:{todayReceived:false,pointAmount:1400}}}));
   if (c.path === '/task/drawCustomTaskAward') return reply(u, ok({pointAmount: c.body.taskType === 'MULTI_OPEN_GIFT' ? 300 : 1400}));
  }});
  await t.audit.claimTomorrowGift(await t.audit.refreshCredentials('audit', true));
  assert.equal(t.audit.gainRead().total, 1400);
  record('TOMORROW_PROBE_REWARD_LOST',{fixed:mainFixed,sent_types:t.posts().map(c=>c.body.taskType),server_rewards:mainFixed ? 1400 : 1700,locally_recorded:t.audit.gainRead().total});
 }
 // 4. The manual fertilizer-gift entry skips refreshCredentials entirely.
 {
  const t = make({storage: new Map([['qfp_gift_order_v1','0']]), native: {kps_wg: 'FAKE_ACCOUNT_A',uId:'A'}, route(c,u) {
   if (c.path === '/task/drawCustomTaskAward') return reply(u,ok({pointAmount:0}));
  }});
  await t.audit.refreshCredentials('audit-A',true);
  t.page.setNativeAccount({kps_wg:'FAKE_ACCOUNT_B',uId:'B'});
  await t.audit.runGift();
  assert.equal(t.posts().length,1); assert.equal(t.posts()[0].body.kps,mainFixed ? 'FAKE_ACCOUNT_B' : 'FAKE_ACCOUNT_A');
  record('GIFT_USES_STALE_ACCOUNT',{fixed:mainFixed,native_account:'B',submitted_account:mainFixed ? 'B' : 'A'});
 }
 // 5. Stop during pending preflight reads is overwritten before the first POST.
 {
  const gate = deferred(); let first = true;
  const video = {id:1001,name:'video',event:'quark_motivational_video',progress:0,target:1,state:0,
    dayTimes:{progress:0,target:1},rewardItems:[{amount:100}]};
  const t=make({route(c,u) {
   if(c.path === '/task/queryTaskList') {
    if(first){first=false;return reply(u,gate.promise);}
    return reply(u,success([{...video,state:2,dayTimes:{progress:1,target:1}}]));
   }
   if(c.path === '/task/triggerTask') return reply(u,ok({curTask:{id:1001,state:2},prizes:[]}));
  }});
  const pending=t.audit.runAuto(); await flush(); assert.equal(t.audit.autoBusy,true);
  t.audit.stopAuto(); assert.equal(t.audit.autoStopped,true);
  gate.resolve(success([video])); await flush(8);
  assert.equal(t.posts('/task/triggerTask').length,mainFixed ? 0 : 1);
  t.audit.stopAuto(); await pending;
  record('AUTO_STOP_OVERWRITTEN',{fixed:mainFixed,posts_after_stop:t.posts('/task/triggerTask').length});
 }
 {
  const gate=deferred();let first=true;
  const game={id:2001,name:'game',event:'baba_3rd_trigger_event',progress:0,target:1,state:0,rewardItems:[{amount:100}]};
  const t=make({route(c,u) {
   if(c.path === '/task/queryTaskList') {
    if(first){first=false;return reply(u,gate.promise);}
    return reply(u,success([{...game,state:2,progress:1}]));
   }
   if(c.path === '/task/triggerTask')return reply(u,ok({curTask:{id:2001,state:2},prizes:[]}));
  }});
  const pending=t.audit.runAll();await flush();assert.equal(t.audit.allBusy,true);
  t.audit.stopAll();assert.equal(t.audit.allStopped,true);
  gate.resolve(success([game]));await flush(8);await drive(t,5);await pending;
  assert.equal(t.posts('/task/triggerTask').length,mainFixed ? 0 : 1);
  record('ALL_STOP_OVERWRITTEN',{fixed:mainFixed,posts_after_stop:t.posts('/task/triggerTask').length});
 }
 // 6. Early-exit still considers fertilizer balance, even though auto mode never waters.
 {
  const home={gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:100}},
    activityData:{tomorrowGift:{todayReceived:true,pointAmount:1000}}};
  const t=make({home}); const cred=await t.audit.refreshCredentials('audit',true);
  t.audit.applyHome(home);await t.audit.pullSign();
  const nothingLeft=await t.audit.pilotNothingLeft(cred);
  assert.equal(nothingLeft,finishFixed);
  record('AUTO_IDLE_CHECK_COUNTS_MANUAL_WATER', {fixed:finishFixed,all_tasks_complete:true,sign_complete:true,tomorrow_claimed:true,early_exit:nothingLeft});
 }
 // 7. New runs do not reset the buffer advertised as this run's full log.
 {
  const t=make(); t.audit.pilotNote('PREVIOUS_RUN_MARKER');
  const pending=t.audit.runPilot();await drive(t,12);await pending;
  assert.ok(t.audit.pilotLog.includes('PREVIOUS_RUN_MARKER'));
  t.audit.autoNote('SUBTASK_DETAIL_MARKER');
  assert.equal(t.audit.pilotLog.includes('SUBTASK_DETAIL_MARKER'),false);
  record('PILOT_LOG_REUSE_AND_MISSING_DETAIL', {previous_run_in_current_log:true,subtask_detail_in_copy:false});
 }
 // 8. Fertilizer successes update daily-used count and balance, but not remaining count.
 {
  let count=0;
  const home={gameInfo:{accountInfo:{happyPoint:10000,wateringCost:600,wateringLeftTimes:5}},
    activityData:{tomorrowGift:{todayReceived:true,pointAmount:1000}}};
  const t=make({home,route(c,u) {
   if(c.path === '/home') return reply(u,ok({...home,gameInfo:{accountInfo:{...home.gameInfo.accountInfo,wateringLeftTimes:5-count}}}));
   if(c.path === '/watering'){count++;return reply(u,ok({currentCost:600,leftHappyPoint:10000-count*600,
    currentStage:{currentProgress:count,totalProgress:100},statistics:{dailyAppWateringCount:count}}));}
  }});
  t.audit.applyHome(home);t.ui.panel.children[5].children[0].value='2';
  const pending=t.audit.runWatering();await drive(t,6);await pending;
  assert.equal(count,2);assert.equal(t.audit.state.waterLeft,finishFixed ? 3 : 5);
  record('WATER_REMAINING_NOT_UPDATED', {fixed:finishFixed,remaining_before:5,successful_waterings:count,shown_after:t.audit.state.waterLeft,expected_after:3});
 }
 fs.writeFileSync(path.join(__dirname,'results.json'),JSON.stringify(results,null,2));
 console.log('AUDIT_COMPLETED reproduced_checks=' + results.length + ' live_network=0 source_changed=0');
})().catch(e=>{console.error(e);process.exitCode=1;});
