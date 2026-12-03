'use strict';
// 全自动编排：签到 → 协议任务 → 广告/视频刷满 → 施肥+礼包。fixture only。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate, setInterval, clearInterval};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;

const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});
const gameTask = {id: 4802681, name: '找茬', event: 'baba_3rd_trigger_event', progress: 0, target: 1,
  state: 0, needReceive: false, rewardItems: [{amount: 1500}]};
const appTask = {id: 1794547, name: '美团刷视频赚钱', event: 'baba_3rd_trigger_event', progress: 0,
  target: 1, state: 0, needReceive: false, rewardItems: [{amount: 600}],
  token: 'T'.repeat(40), extra: JSON.stringify({call_app: 'imeituan://www.meituan.com/msv/home?token={token}'})};
const videoId = 1784983;
const videoTask = () => ({id: videoId, name: '看视频', event: 'quark_motivational_video', progress: 0,
  target: 1, state: 0, needReceive: false, dayTimes: {progress: videoProgress, target: 2},
  rewardItems: [{amount: 1200}]});
let videoProgress = 0, videoCompletes = 0, appSettled = false;

function build(withSign = false, opts = {}) {
  const page = setup(withSign, opts);
  page.window.ucapi = {invoke(name) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') return {output_text: 'SIG'};
    if (name === 'security.miniwua') return {output: {'x-umt': 'U', 'x-mini-wua': 'M'}};
    throw Error('unexpected ' + name);
  }};
  page.xhr(success([gameTask, appTask, videoTask()]), {url: baseUrl});
  const ui = page.mount();
  const calls = [], bodies = [];
  let gameSettled = false, watered = 0;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    calls.push({path, method: params.method});
    if (params.method === 'POST' && path === '/task/triggerTask') {
      const body = JSON.parse(params.body);
      bodies.push(body);
      if (body.taskId === videoId) {
        videoCompletes += 1;
        videoProgress = Math.min(2, videoProgress + 1);
        return {ok: true, status: 200, url, json: async () => ok({
          curTask: {id: videoId, state: videoProgress >= 2 ? 2 : 0, dayTimes: {progress: videoProgress, target: 2}},
          prizes: [{win: true, rewardType: 'farm', rewardItem: {amount: 1200}}]})};
      }
      if (body.taskId === appTask.id) appSettled = true; else gameSettled = true;
      return {ok: true, status: 200, url, json: async () => ok({curTask: {id: body.taskId, state: 2}, prizes: []})};
    }
    if (params.method === 'POST' && path === '/watering') {
      watered += 1;
      if (opts.waterReject) {
        return {ok: true, status: 200, url, json: async () => ({success: false, code: opts.waterReject,
          data: {}, message: opts.waterMessage === undefined ? 'daily limit' : opts.waterMessage})};
      }
      return {ok: true, status: 200, url, json: async () => ok({leftHappyPoint: 9000, currentCost: 600,
        currentStage: '50', statistics: {dailyAppWateringCount: watered}})};
    }
    if (path === '/home') {
      const start = opts.homeStart === undefined ? 15320 : opts.homeStart;
      const spent = opts.spendWater ? watered * 600 : 0;
      return {ok: true, status: 200, url, json: async () => ok({
        gameInfo: {accountInfo: {happyPoint: Math.max(0, start - spent), wateringCost: 600,
          ...(opts.homeExtra || {})}},
        activityData: {tomorrowGift: {todayReceived: true, pointAmount: 1000}}})};
    }
    if (path === '/task/querySignIn') return {ok: true, status: 200, url, json: async () => ok({todayCompleted: true})};
    if (path === '/manureHis') {
      const now = Date.now(), yesterday = now - 86400000;
      return {ok: true, status: 200, url, json: async () => ({success: true, code: 'OK', data: [
        {createTime: now, detail: '+1500', title: '任务奖励'},
        {createTime: now, detail: '+300', title: '签到'},
        {createTime: now, detail: '-600', title: '施肥5次'},
        {createTime: yesterday, detail: '+9999', title: '任务奖励'}]})};
    }
    if (path === '/task/queryTaskList') {
      const rows = [videoTask(),
        gameSettled ? {...gameTask, state: 2, progress: 1} : gameTask,
        appSettled ? {...appTask, state: 2, progress: 1} : appTask];
      return {ok: true, status: 200, url, json: async () => success(rows)};
    }
    throw Error('unexpected route ' + path);
  });
  return {
    page, ui, session: page.session, calls, bodies,
    pilotBtn: ui.panel.children[1].children[0],
    pilotStopBtn: ui.panel.children[1].children[1],
    pilotResult: ui.panel.children[2],
    keepBtn: ui.panel.children[1].children[2],
    posts: p => calls.filter(c => c.method === 'POST' && c.path === p),
  };
}
async function flush() { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)); }
async function drive(t, rounds = 400) {
  for (let i = 0; i < rounds; i++) { t.page.elapseTimers(); await new Promise(r => setImmediate(r)); }
}

(async () => {
  const full = build(true);
  let nativeWakeCount = 0;
  full.page.window.QfpDone = {autoDone() { nativeWakeCount++; }};
  trustedClick(full.pilotBtn);
  await drive(full, 600);
  assert.equal(videoCompletes, 2, '广告/视频应按每日次数刷满 2 次');
  assert.ok(full.posts('/task/triggerTask').length >= 4, '游戏 1 + 去App 1 + 视频 2');
  const idx = id => full.bodies.findIndex(b => b.taskId === id);
  assert.ok(idx(4802681) >= 0 && idx(1794547) > idx(4802681), '游戏任务应先于去App任务');
  assert.equal(full.posts('/watering').length, 0, '全自动全程不发起任何施肥请求');
  assert.match(full.pilotResult.textContent, /全自动结束/);
  assert.match(full.pilotResult.textContent, /广告：/);
  const farmNotice = full.ui.root.getAttribute('data-qfp-auto-done');
  assert.equal(nativeWakeCount, 1, 'normal module completion immediately wakes the native notifier');
  assert.match(farmNotice, /^[0-9a-f]{24}:(0|[1-9][0-9]{0,7}):(-1|0|[1-9][0-9]{0,15})$/);
  assert.match(farmNotice, /^.{12}1/);
  assert.equal(farmNotice.split(':')[2], '1800', 'today fertilizer total (only positive entries of today) travels with the receipt');
  const restoredFarm = build(false, {session: full.session});
  assert.equal(restoredFarm.ui.root.getAttribute('data-qfp-auto-done'), farmNotice, 'pending notice survives the normal page refresh');
  const expiredSession = new Map(full.session);
  const farmRows = JSON.parse(expiredSession.get('qfp_farm_auto_done_v1'));
  farmRows[0][0] -= 121000; expiredSession.set('qfp_farm_auto_done_v1', JSON.stringify(farmRows));
  const expiredFarm = build(false, {session: expiredSession});
  assert.equal(expiredFarm.ui.root.getAttribute('data-qfp-auto-done'), '', 'expired receipts are not replayed');

  const halt = build();
  trustedClick(halt.pilotBtn);
  halt.page.elapseTimers(); await new Promise(r => setImmediate(r));
  trustedClick(halt.pilotStopBtn);
  await drive(halt, 40);
  assert.equal(halt.posts('/watering').length, 0, '全自动全程不发起任何施肥请求');
  assert.match(halt.pilotResult.textContent, /停止/);
  assert.equal(halt.ui.root.getAttribute('data-qfp-auto-done'), '', 'stopped farm run emits no completion receipt');

  // 第 2 轮开始前检测到当日无活可干（任务已结算 + 肥料已不够再施一次）→ 不跑后续轮，自动关防熄屏。
  const idle = build(false, {homeStart: 300});
  trustedClick(idle.pilotBtn);
  await drive(idle, 800);
  assert.equal(idle.posts('/watering').length, 0, '全自动全程不发起任何施肥请求');
  assert.match(idle.pilotResult.textContent, /提前收工/);
  assert.match(idle.keepBtn.textContent, /关/, '全部完成后防熄屏应自动关闭');

  console.log('PASS: 全自动全程零施肥请求，停止按钮立即生效');
  console.log('PASS: 第 2 轮检测到当日无活可干时跳过后续轮，并在完成后关闭防熄屏');
  console.log('PASS: 全自动套件全部 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
