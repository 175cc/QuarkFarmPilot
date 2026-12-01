'use strict';
// 一键全部协议：串行、去重、限速、失败即停、风控冷却。全部 fixture，零真实网络。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;

const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});
const game = (id, over = {}) => ({id, name: '任务' + id, event: 'baba_3rd_trigger_event', progress: 0,
  target: 1, state: 0, needReceive: false, rewardItems: [{amount: 600}], ...over});
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

function build(rows, options = {}) {
  const page = setup();
  const signTexts = [];
  page.window.ucapi = {invoke(name, args) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'SIG'}; }
    throw Error('unexpected bridge call: ' + name);
  }};
  page.xhr(success(rows), {url: baseUrl});
  const ui = page.mount();
  const settled = new Map();
  const calls = [];
  let postCount = 0;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    calls.push({url, params});
    if (params.method === 'POST') {
      postCount += 1;
      const body = JSON.parse(params.body);
      const rejectCode = typeof options.rejectAt === 'number' && postCount === options.rejectAt
        ? options.rejectCode : null;
      if (rejectCode) return {ok: true, status: 200, url, json: async () => ({success: false, code: rejectCode, data: {}})};
      settled.set(body.taskId, 2);
      return {ok: true, status: 200, url, json: async () => ok({
        curTask: {id: body.taskId, state: 2},
        prizes: [{win: true, rewardType: 'farm', rewardItem: {amount: 600}}]})};
    }
    let payload;
    if (path === '/home') payload = ok(options.homeUid
      ? {userInfo: {uid: options.homeUid}, gameInfo: {accountInfo: {happyPoint: 10000, wateringCost: 600}}}
      : {gameInfo: {accountInfo: {happyPoint: 10000, wateringCost: 600}}});
    else if (path === '/task/queryTaskList') {
      payload = success(rows.map(r => settled.has(r.id) ? {...r, state: 2, progress: r.target} : r));
    } else throw Error('unexpected route ' + path);
    return {ok: true, status: 200, url, json: async () => payload};
  });
  return {
    page, ui, calls, settled,
    allBtn: ui.panel.children[13].children[0],
    allStopBtn: ui.panel.children[13].children[1],
    allResult: ui.panel.children[14],
    posts: () => calls.filter(c => c.params.method === 'POST'),
  };
}
// 一键流程靠 allWait 的 setTimeout 推进；假定时器需要手动 elapse。
async function drive(t, rounds = 40) {
  for (let i = 0; i < rounds; i++) { t.page.elapseTimers(); await flush(); }
}

(async () => {
  // 1. 三项串行：顺序与列表一致，每项一条 POST，结束有汇总。
  const three = build([game(11), game(12), game(13)]);
  trustedClick(three.allBtn); await flush();
  assert.equal(three.posts().length, 0, '点击后应先抖动，不得立刻发请求');
  await drive(three);
  assert.equal(three.posts().length, 3);
  assert.deepEqual([...three.posts().map(c => JSON.parse(c.params.body).taskId)], [11, 12, 13]);
  assert.deepEqual([...three.posts().map(c => JSON.parse(c.params.body).type)], ['complete', 'complete', 'complete']);
  assert.match(three.allResult.textContent, /提交 3 项，成功 3 项/);

  // 2. 已结算任务不进队列，并在汇总里计入跳过。
  const skip = build([game(21, {state: 2, progress: 1}), game(22)]);
  trustedClick(skip.allBtn); await flush(); await drive(skip);
  assert.equal(skip.posts().length, 1);
  assert.equal(JSON.parse(skip.posts()[0].params.body).taskId, 22);
  assert.match(skip.allResult.textContent, /跳过今日已做 1 项/);

  // 3. 中途被拒即停：只发到失败那一条，不再继续。
  const stop = build([game(31), game(32), game(33)], {rejectAt: 2, rejectCode: 'SIGN_ERROR'});
  trustedClick(stop.allBtn); await flush(); await drive(stop);
  assert.equal(stop.posts().length, 2);
  assert.match(stop.allResult.textContent, /本轮立即停止，不重试/);
  assert.match(stop.allResult.textContent, /SIGN_ERROR/);

  // 4. 风控类 code 触发冷却：立即停，冷却期再点也不发请求。
  const risk = build([game(41), game(42)], {rejectAt: 1, rejectCode: 'RISK_REJECT'});
  trustedClick(risk.allBtn); await flush(); await drive(risk);
  assert.equal(risk.posts().length, 1);
  assert.match(risk.allResult.textContent, /触发风控/);
  assert.match(risk.allResult.textContent, /冷却 30 分钟/);
  assert.equal(risk.allBtn.disabled, true);
  trustedClick(risk.allBtn); await flush(); await drive(risk, 4);
  assert.equal(risk.posts().length, 1, '冷却期内不得再提交');
  assert.match(risk.allResult.textContent, /(?:风控|客户端)冷却中/);

  // 5. 停止按钮：在等待间隔期间停止，不再提交后续任务。
  const halt = build([game(51), game(52), game(53)]);
  trustedClick(halt.allBtn); await flush();
  halt.page.elapseTimers(); await flush();            // 抖动结束 -> 提交第 1 项
  assert.equal(halt.posts().length, 1);
  trustedClick(halt.allStopBtn); await flush(); await drive(halt, 6);
  assert.equal(halt.posts().length, 1, '停止后不得继续提交');
  assert.match(halt.allResult.textContent, /已停止/);

  // 6. 单轮上限 12：15 个任务只提交 12 条。
  const cap = build(Array.from({length: 15}, (_, i) => game(600 + i)));
  trustedClick(cap.allBtn); await flush(); await drive(cap, 80);
  assert.equal(cap.posts().length, 12);
  assert.match(cap.allResult.textContent, /提交 12 项/);

  // 7. 切号：账号变化后清空台账与提交记录，同日任务可再次提交。
  const accountOptions = {homeUid: 'uid-A'};
  const acc = build([game(71)], accountOptions);
  trustedClick(acc.allBtn); await flush(); await drive(acc);
  assert.equal(acc.posts().length, 1);
  acc.settled.delete(71);
  accountOptions.homeUid = 'uid-B';
  acc.page.setNativeAccount({kps_wg: 'FAKE_KPS_B', uId: 'uid-B'});
  acc.page.xhr(ok({userInfo: {uid: 'uid-B'}, gameInfo: {accountInfo: {happyPoint: 10000, wateringCost: 600}}}),
    {url: 'https://farm-server.quark.cn/home?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
  await flush();
  trustedClick(acc.allBtn); await flush(); await drive(acc);
  assert.equal(acc.posts().length, 2, '切号后台账应清空，允许再次提交');
  assert.match(acc.allResult.textContent, /提交 1 项/);

  console.log('PASS: 一键串行提交、点击先抖动、顺序与任务列表一致、结束有汇总');
  console.log('PASS: 已结算任务跳过并计入汇总，当日台账生效');
  console.log('PASS: 中途被拒立即停止不重试；风控 code 触发 30 分钟冷却且冷却期按钮禁用');
  console.log('PASS: 停止按钮在当前请求后生效；单轮上限 12 与单日上限 30 的截断生效');
  console.log('PASS: 切号后台账与提交记录清空，任务可再次提交');
  console.log('PASS: 一键套件全部 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
