'use strict';
// 今日奖励明细：入账流水（时间/来源/数量）、旧存储迁移、重复点击不重复记。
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
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { await tick(); await tick(); await tick(); };
const day = () => { const d = new Date(); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); };

function build(storage = new Map()) {
  const page = setup(false, {storage});
  const signTexts = [];
  page.window.ucapi = {invoke(name, args) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'SIG'}; }
    throw Error('unexpected ' + name);
  }};
  page.xhr(success([]), {url: baseUrl});
  const ui = page.mount();
  let signed = false;
  const posts = [];
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    if (params.method === 'POST' && path === '/task/triggerSignIn') {
      const body = JSON.parse(params.body); posts.push(body);
      signed = true;
      return {ok: true, status: 200, url, json: async () => ok({
        curTask: {id: 1781602, name: '第2天', event: 'baba_farm_signin', state: 2, progress: 1},
        prizes: [{win: true, rewardType: 'farm', rewardItem: {amount: 1080}}]})};
    }
    if (path === '/task/querySignIn') return {ok: true, status: 200, url, json: async () => ok({todayCompleted: signed, totalCompletedDay: 2})};
    if (path === '/home') return {ok: true, status: 200, url, json: async () => ok({gameInfo: {accountInfo: {happyPoint: 18000}}})};
    if (path === '/task/queryTaskList') return {ok: true, status: 200, url, json: async () => success([])};
    throw Error('unexpected route ' + path);
  });
  return {page, ui, posts, text: ui.panel.children[0], signBtn: ui.panel.children[3].children[0]};
}

(async () => {
  const t = build(new Map([['qfp_sign_order_v1', '1']]));
  trustedClick(t.signBtn); await flush(); await flush();
  assert.equal(t.posts.length, 1);
  assert.match(t.text.textContent, /本机入账明细（最近 1 条）：\n· \d\d:\d\d 签到 \+1080/, '明细要带时间、来源、数量');
  assert.match(t.text.textContent, /今日获取肥料：本机记录 \+1080/);

  // 已确认签到后再点只回查，不重复入账。
  trustedClick(t.signBtn); await flush(); await flush();
  assert.match(t.text.textContent, /本机入账明细（最近 1 条）：/, '重复点击不得重复记流水');

  // 旧结构 {day,uid,total} 无 items：金额沿用，明细显示暂无。
  const legacy = build(new Map([
    ['qfp_gain_v1', JSON.stringify({day: day(), uid: null, total: 350})],
    ['qfp_sign_order_v1', '1'],
  ]));
  legacy.ui.toggle.dispatchTrusted('click'); await flush();
  assert.match(legacy.text.textContent, /今日获取肥料：本机记录 \+350/);
  assert.match(legacy.text.textContent, /本机入账明细：暂无/);

  console.log('PASS: 明细带时间/来源/数量，重复点击不重复记');
  console.log('PASS: 旧 qfp_gain_v1 结构迁移不丢 total');
})().catch(error => {console.error(error); process.exitCode = 1;});
