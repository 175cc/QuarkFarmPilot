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
  const page = setup(withSign);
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
    if (path === '/task/queryTaskList') {
      const rows = [videoTask(),
        gameSettled ? {...gameTask, state: 2, progress: 1} : gameTask,
        appSettled ? {...appTask, state: 2, progress: 1} : appTask];
      return {ok: true, status: 200, url, json: async () => success(rows)};
    }
    throw Error('unexpected route ' + path);
  });
  return {
    page, ui, calls, bodies,
    waterInput: ui.panel.children[5].children[0],
    waterBtn: ui.panel.children[5].children[1],
    waterResult: ui.panel.children[6],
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
  // 施肥被服务端以“上限”拒绝：只发一次，不再重试，提示多平台合计上限。
  const cap = build(false, {waterReject: 'WATER_LIMIT'});
  cap.waterInput.value = '2';
  trustedClick(cap.waterBtn);
  await flush();
  await drive(cap, 30);
  assert.equal(cap.posts('/watering').length, 1, '撞上限后只发一次请求，不重试');
  assert.match(cap.waterResult.textContent, /已达多平台合计上限/);

  // 站点枚举里的真实触顶码：WateringTimeLimitError 直接判触顶，只发一次。
  const capReal = build(false, {waterReject: 'WateringTimeLimitError', waterMessage: '今天施肥次数用完啦'});
  capReal.waterInput.value = '3';
  trustedClick(capReal.waterBtn);
  await flush();
  await drive(capReal, 30);
  assert.equal(capReal.posts('/watering').length, 1, '触顶码只发一次');
  assert.match(capReal.waterResult.textContent, /今日施肥次数已用完/);
  assert.match(capReal.waterResult.textContent, /WateringTimeLimitError/);

  // WateringTimeOverError=请求超过剩余，视同触顶并停止。
  const over = build(false, {waterReject: 'WateringTimeOverError', waterMessage: '今日剩余不足'});
  over.waterInput.value = '3';
  trustedClick(over.waterBtn);
  await flush();
  await drive(over, 30);
  assert.equal(over.posts('/watering').length, 1, '剩余不足也只发一次');
  assert.match(over.waterResult.textContent, /剩余可施肥次数不足/);
  assert.doesNotMatch(over.waterResult.textContent, /已达多平台合计上限/);

  // 限流/超时不是触顶：不能置 waterLeft=0，也不报上限。
  const busy = build(false, {waterReject: 'FAIL_SYS_TRAFFIC_LIMIT', waterMessage: ''});
  busy.waterInput.value = '3';
  trustedClick(busy.waterBtn);
  await flush();
  await drive(busy, 30);
  assert.equal(busy.posts('/watering').length, 1, '限流后本轮停止');
  assert.match(busy.waterResult.textContent, /限流或超时/);
  assert.doesNotMatch(busy.waterResult.textContent, /上限/);

  // 肥料不足类错误走普通拒绝分支，不得误判成触顶。
  const poor = build(false, {waterReject: 'UserFuqiNotEnoughError', waterMessage: '当前肥料不足'});
  poor.waterInput.value = '3';
  trustedClick(poor.waterBtn);
  await flush();
  await drive(poor, 30);
  assert.match(poor.waterResult.textContent, /服务端拒绝/);
  assert.doesNotMatch(poor.waterResult.textContent, /上限/);

  const full = build(true);
  full.waterInput.value = '2';
  trustedClick(full.pilotBtn);
  await drive(full, 600);
  assert.equal(videoCompletes, 2, '广告/视频应按每日次数刷满 2 次');
  assert.ok(full.posts('/task/triggerTask').length >= 4, '游戏 1 + 去App 1 + 视频 2');
  const idx = id => full.bodies.findIndex(b => b.taskId === id);
  assert.ok(idx(4802681) >= 0 && idx(1794547) > idx(4802681), '游戏任务应先于去App任务');
  assert.equal(full.posts('/watering').length, 0, '全自动不自动施肥');
  assert.match(full.pilotResult.textContent, /施肥：全自动已跳过/);
  assert.match(full.pilotResult.textContent, /全自动结束/);
  assert.match(full.pilotResult.textContent, /广告：/);

  const halt = build();
  halt.waterInput.value = '2';
  trustedClick(halt.pilotBtn);
  halt.page.elapseTimers(); await new Promise(r => setImmediate(r));
  trustedClick(halt.pilotStopBtn);
  await drive(halt, 40);
  assert.equal(halt.posts('/watering').length, 0, '全自动不施肥');
  assert.match(halt.pilotResult.textContent, /停止/);

  // 第 2 轮开始前检测到当日无活可干（任务已结算 + 肥料已不够再施一次）→ 不跑后续轮，自动关防熄屏。
  const idle = build(false, {homeStart: 300});
  idle.waterInput.value = '2';
  trustedClick(idle.pilotBtn);
  await drive(idle, 800);
  assert.equal(idle.posts('/watering').length, 0, '全自动不施肥');
  assert.match(idle.pilotResult.textContent, /提前收工/);
  assert.match(idle.keepBtn.textContent, /关/, '全部完成后防熄屏应自动关闭');

  // 手动连续施肥：输入超过 200 次时钳到 200（跨平台每日上限），再按余额/剩余次数收窄。
  const clamp = build(false);
  clamp.waterInput.value = '999';
  trustedClick(clamp.waterBtn);
  await flush();
  assert.equal(clamp.waterInput.value, '200', '输入大于 200 应被钳到 200');
  assert.equal(clamp.waterInput.max, '200', '输入框 max 应为 200');

  console.log('PASS: 连续施肥输入超过 200 时钳到 200');
  console.log('PASS: 全自动不自动施肥，停止按钮立即生效');
  console.log('PASS: 施肥撞到多平台合计上限时只发一次请求并明确提示');
  console.log('PASS: 第 2 轮检测到当日无活可干时跳过后续轮，并在完成后关闭防熄屏');
  console.log('PASS: 全自动套件全部 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
