'use strict';
// 施肥拆包礼包（/task/drawCustomTaskAward · MULTI_OPEN_GIFT）：签名顺序探测、循环领取、与施肥联动。
// 全部 fixture，零真实网络。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;

const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});
const UT = 'FAKE_UT/1';
const ORDERS = [
  b => 'kps' , // 占位，实际用下面的函数
];
// 三个候选签名顺序，与 farm.js 的 GIFT_ORDER_CANDIDATES 对应。
const candidateTexts = (body) => [
  body.kps + UT + body.appId + body.requestId + body.taskType,
  body.kps + UT + body.appId + body.taskType + body.requestId,
  body.kps + UT + body.appId + body.taskType,
];
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

function build(options = {}) {
  const page = setup();
  const signTexts = [];
  page.window.ucapi = {invoke(name, args) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'SIG'}; }
    if (name === 'security.miniwua') return {output: {'x-umt': 'UMT', 'x-mini-wua': 'MINI'}};
    throw Error('unexpected bridge call: ' + name);
  }};
  page.xhr(success([]), {url: baseUrl});
  const ui = page.mount();
  const calls = [];
  const giftLog = [];
  let giftIndex = 0;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    calls.push({url, params, path});
    if (params.method === 'POST' && path === '/task/drawCustomTaskAward') {
      const body = JSON.parse(params.body);
      const expected = candidateTexts(body);
      const used = expected.findIndex(text => text === signTexts[signTexts.length - 1]);
      giftLog.push({used, body});
      if (used === 0 && options.rejectFirstOrder !== false) {
        return {ok: true, status: 200, url, json: async () => ({success: false, code: 'SIGN_ERROR', data: {}})};
      }
      const plan = options.giftPlan || [];
      const amount = plan[giftIndex++];
      if (options.rejectCode) {
        return {ok: true, status: 200, url, json: async () => ({success: false, code: options.rejectCode, data: {}})};
      }
      return {ok: true, status: 200, url,
        json: async () => ok(amount === undefined
          ? {pointAmount: 0, curTask: {id: 1781563, state: 2}}
          : {pointAmount: amount, curTask: {id: 1781563, state: 2, times: giftIndex}})};
    }
    if (params.method === 'POST' && path === '/watering') {
      return {ok: true, status: 200, url, json: async () => ok({
        leftHappyPoint: 9000, currentCost: 600, currentStage: '50',
        statistics: {dailyAppWateringCount: 1}})};
    }
    if (path === '/home') {
      return {ok: true, status: 200, url, json: async () => ok({
        gameInfo: {accountInfo: {happyPoint: 15320, wateringCost: 600}}})};
    }
    if (path === '/task/queryTaskList') {
      return {ok: true, status: 200, url, json: async () => success([])};
    }
    throw Error('unexpected route ' + path);
  });
  return {
    page, ui, calls, signTexts, giftLog,
    giftBtn: ui.panel.children[3].children[1],
    giftResult: ui.panel.children[4],
    waterBtn: ui.panel.children[5].children[1],
    waterInput: ui.panel.children[5].children[0],
    waterResult: ui.panel.children[6],
    giftCalls: () => calls.filter(c => c.path === '/task/drawCustomTaskAward'),
    waterCalls: () => calls.filter(c => c.path === '/watering'),
  };
}
async function drive(t, rounds = 20) {
  for (let i = 0; i < rounds; i++) { t.page.elapseTimers(); await flush(); }
}

(async () => {
  // 1. 首选顺序被 SIGN_ERROR，自动换到正确顺序并记住；探测拿到的奖励要计入统计。
  const probe = build({giftPlan: [200, 150]});
  trustedClick(probe.giftBtn); await flush(); await drive(probe);
  assert.deepEqual([...probe.giftLog.map(g => g.used)], [0, 1, 1, 1], '探测一次 + 两次领取 + 一次确认无奖');
  assert.match(probe.giftResult.textContent, /领取 2 个礼包，共 \+350 肥料/);
  assert.deepEqual([...Object.keys(probe.giftLog[0].body)],
    ['kps', 'appId', 'requestId', 'taskType', 'salt', 'sign']);
  assert.equal(probe.giftLog[0].body.taskType, 'MULTI_OPEN_GIFT');
  assert.match(probe.ui.panel.textContent, /今日获取肥料：本机记录 \+350/);

  // 2. 顺序已记住：再次领取不再探测第 0 个候选，直接一次调用就收工。
  const reuse = probe;
  const before = reuse.signTexts.length;
  trustedClick(reuse.giftBtn); await flush(); await drive(reuse);
  assert.equal(reuse.signTexts.length - before, 1);
  assert.match(reuse.giftResult.textContent, /当前没有可领的施肥礼包/);

  // 3. 非 SIGN 的拒绝立即抛出，不继续试其它顺序。
  const risky = build({rejectCode: 'RISK_REJECT', rejectFirstOrder: false});
  trustedClick(risky.giftBtn); await flush(); await drive(risky);
  assert.equal(risky.giftCalls().length, 1);
  assert.match(risky.giftResult.textContent, /领取失败：服务端拒绝：RISK_REJECT/);

  // 4. 施肥不再自动领礼包（自动领取已移除，只保留手动按钮）。
  const water = build({giftPlan: [200]});
  water.waterInput.value = '2';
  trustedClick(water.waterBtn); await flush(); await drive(water, 30);
  assert.equal(water.waterCalls().length, 2);
  assert.equal(water.giftCalls().length, 0, '施肥结束后不应自动调用领礼包');
  assert.match(water.waterResult.textContent, /完成：施肥 2 次/);

  console.log('PASS: 字段顺序 kps/appId/requestId/taskType/salt/sign，taskType=MULTI_OPEN_GIFT');
  console.log('PASS: 首选签名顺序被拒后自动换序并记住，探测所得奖励计入统计');
  console.log('PASS: 记住顺序后只发一次请求；无奖励时明确提示且不空转');
  console.log('PASS: 非 SIGN 拒绝立即停止；施肥不再自动领取礼包');
  console.log('PASS: 礼包套件全部 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
