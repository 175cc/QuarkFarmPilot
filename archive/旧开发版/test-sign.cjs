'use strict';
// 协议签到：POST /task/triggerSignIn，body {kps,appId,requestId,sign}；签名顺序探测与记忆。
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
  const posts = [];
  let signed = false;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    if (params.method === 'POST' && path === '/task/triggerSignIn') {
      const body = JSON.parse(params.body);
      posts.push(body);
      const text = signTexts[signTexts.length - 1];
      const used = [
        body.kps + UT + body.appId + body.requestId,
        body.appId + body.kps + body.requestId + UT,
        body.kps + UT + body.appId + body.requestId + 'sy5th908xb9bmgiz2ssy0cykzezkq1jf',
      ].findIndex(t => t === text);
      if (used === 0) {
        return {ok: true, status: 200, url, json: async () => ({success: false, code: 'SIGN_ERROR', data: {}})};
      }
      signed = true;
      return {ok: true, status: 200, url, json: async () => ok({
        curTask: {id: 1781602, name: '第2天', event: 'baba_farm_signin', state: 2, progress: 1},
        prizes: [{win: true, rewardType: 'farm', rewardItem: {amount: 1080}}]})};
    }
    if (path === '/task/querySignIn') {
      return {ok: true, status: 200, url, json: async () => ok({todayCompleted: signed, totalCompletedDay: signed ? 2 : 1})};
    }
    if (path === '/home') {
      return {ok: true, status: 200, url, json: async () => ok({gameInfo: {accountInfo: {happyPoint: 18000, wateringCost: 600}}})};
    }
    if (path === '/task/queryTaskList') return {ok: true, status: 200, url, json: async () => success([])};
    throw Error('unexpected route ' + path);
  });
  return {page, ui, signTexts, posts, signBtn: ui.panel.children[3].children[0], text: ui.panel.children[0]};
}

(async () => {
  const t = build();
  trustedClick(t.signBtn); await flush(); await flush();
  assert.equal(t.posts.length, 2, '首个顺序被 SIGN 拒后应换下一个候选');
  assert.deepEqual([...Object.keys(t.posts[0])], ['kps', 'appId', 'requestId', 'sign']);
  assert.match(t.text.textContent, /协议签到成功：第2天，\+1080 肥料/);
  assert.doesNotMatch(t.text.textContent, /协议查询/, '精简后不再展示协议查询行');

  const before = t.signTexts.length;
  trustedClick(t.signBtn); await flush(); await flush();
  assert.equal(t.signTexts.length - before, 0, '已签到只回查，不重复发签名或 POST');
  const again = build(new Map([['qfp_sign_order_v1', '1']]));
  trustedClick(again.signBtn); await flush(); await flush();
  assert.equal(again.posts.length, 1, '未签到的新会话复用有效顺序，只发一次 POST');
  console.log('PASS: 协议签到 body 仅 kps/appId/requestId/sign，与抓包一致');
  console.log('PASS: 首个签名顺序被拒后自动换序，成功即记住并复用');
  console.log('PASS: 奖励与签到状态回填面板');
})().catch(error => {console.error(error); process.exitCode = 1;});
