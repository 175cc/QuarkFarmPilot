'use strict';
// 明日礼包：/task/drawCustomTaskAward 传 taskType=TOMORROW_GIFT，与拆包同 endpoint 同签名。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;
const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { await tick(); await tick(); await tick(); };

function build({todayReceived = false} = {}) {
  const page = setup();
  const signTexts = [];
  page.window.ucapi = {invoke(name, args) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'SIG'}; }
    throw Error('unexpected ' + name);
  }};
  page.xhr(success([]), {url: baseUrl});
  const ui = page.mount();
  const posts = [];
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    if (params.method === 'POST' && path === '/task/drawCustomTaskAward') {
      const body = JSON.parse(params.body);
      posts.push(body);
      // 拆包用 MULTI_OPEN_GIFT 返回 0（无可领）；明日礼包返回 1400
      const amount = body.taskType === 'TOMORROW_GIFT' ? 1400 : 0;
      return {ok: true, status: 200, url, json: async () => ok({pointAmount: amount})};
    }
    if (path === '/home') {
      return {ok: true, status: 200, url, json: async () => ok({gameInfo: {accountInfo: {happyPoint: 47050, wateringCost: 600}},
        activityData: {tomorrowGift: {todayReceived, pointAmount: 1400}}})};
    }
    if (path === '/task/queryTaskList') return {ok: true, status: 200, url, json: async () => success([])};
    throw Error('unexpected route ' + path);
  });
  return {page, ui, posts, tmrBtn: ui.panel.children[3].children[2], text: ui.panel.children[0]};
}

(async () => {
  const t = build();
  // 首次探测直接使用 TOMORROW_GIFT，成功响应本次复用，不再发第二次领取。
  trustedClick(t.tmrBtn); await flush(); await flush();
  const tmr = t.posts.filter(p => p.taskType === 'TOMORROW_GIFT');
  assert.equal(tmr.length, 1);
  assert.equal(t.posts.length, 1, '不能串领施肥礼包或重复领取明日礼包');
  assert.deepEqual([...Object.keys(tmr[0])], ['kps', 'appId', 'requestId', 'taskType', 'salt', 'sign']);
  assert.equal(tmr[0].taskType, 'TOMORROW_GIFT');
  assert.match(t.text.textContent, /明日礼包金额：1400（今日已领）/);
  console.log('PASS: 明日礼包复用 drawCustomTaskAward，taskType=TOMORROW_GIFT');
  console.log('PASS: 领取后面板标注今日已领，金额回填');
})().catch(error => {console.error(error); process.exitCode = 1;});
