'use strict';
// 服务端提交成功但回查滞后：不判失败、不中断整轮，标记“待确认”继续。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;
const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});
const game = (id) => ({id, name: '任务' + id, event: 'baba_3rd_trigger_event', progress: 0, target: 1,
  state: 0, needReceive: false, rewardItems: [{amount: 600}]});
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { await tick(); await tick(); await tick(); };

function build() {
  const page = setup();
  page.window.ucapi = {invoke(name) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') return {output_text: 'SIG'};
    throw Error('unexpected ' + name);
  }};
  const rows = [game(11), game(12)];
  page.xhr(success(rows), {url: baseUrl});
  const ui = page.mount();
  const calls = [];
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    calls.push({path, method: params.method});
    if (params.method === 'POST' && path === '/task/triggerTask') {
      const body = JSON.parse(params.body);
      return {ok: true, status: 200, url, json: async () => ok({curTask: {id: body.taskId, state: 0}, prizes: []})};
    }
    if (path === '/home') return {ok: true, status: 200, url, json: async () => ok({
      gameInfo: {accountInfo: {happyPoint: 10000, wateringCost: 600}}})};
    if (path === '/task/queryTaskList') {
      // 始终返回旧状态：模拟服务端提交后列表滞后
      return {ok: true, status: 200, url, json: async () => success(rows)};
    }
    throw Error('unexpected route ' + path);
  });
  return {page, ui, calls,
    allBtn: ui.panel.children[13].children[0],
    allResult: ui.panel.children[14],
    posts: () => calls.filter(c => c.method === 'POST' && c.path === '/task/triggerTask')};
}
async function drive(t, rounds = 120) {
  for (let i = 0; i < rounds; i++) { t.page.elapseTimers(); await flush(); }
}

(async () => {
  const t = build();
  trustedClick(t.allBtn); await flush(); await drive(t);
  assert.equal(t.posts().length, 2, '两个任务都应各提交一次');
  assert.match(t.allResult.textContent, /成功 2 项（其中 2 项待确认）/);
  assert.match(t.allResult.textContent, /一键结束/);
  assert.doesNotMatch(t.allResult.textContent, /一键中止/);
  console.log('PASS: 回查滞后不再判失败，标记待确认并继续后续任务');
})().catch(error => {console.error(error); process.exitCode = 1;});
