'use strict';
// 主动补拉：打开面板 / 回到前台时自己拉一次任务与余额，不再依赖先点农场内任务列表。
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

function build({multiGift = null} = {}) {
  const page = setup();
  page.window.ucapi = {invoke(name) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') return {output_text: 'SIG'};
    throw Error('unexpected ' + name);
  }};
  page.xhr(success([]), {url: baseUrl});   // 页面自己没请求过任务列表：面板初始为空
  const ui = page.mount();
  const gets = [];
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    gets.push(path);
    if (path === '/home') {
      return {ok: true, status: 200, url, json: async () => ok({
        gameInfo: {accountInfo: {happyPoint: 4321, wateringCost: 600}},
        activityData: multiGift ? {multiOpenGift: multiGift} : {}})};
    }
    if (path === '/task/querySignIn') {
      return {ok: true, status: 200, url, json: async () => ok({todayCompleted: true})};
    }
    if (path === '/task/queryTaskList') {
      return {ok: true, status: 200, url, json: async () => success([
        {id: 4802681, name: '一找一个准找茬挑战', event: 'baba_3rd_trigger_event',
          progress: 0, target: 1, state: 0, needReceive: false, rewardItems: [{amount: 1500}]}])};
    }
    throw Error('unexpected route ' + path);
  });
  return {page, ui, gets};
}

(async () => {
  const t = build();
  assert.equal(t.ui.list.textContent, '打开原页面做任务后读取', '初始为空');
  assert.equal(t.gets.length, 0, '未打开面板前不应主动发请求');
  assert.match(t.ui.panel.children[13].children[0].textContent, /一键全部协议/, '一键按钮区在上');
  assert.match(t.ui.panel.children[14].textContent, /一键未开始/, '一键结果紧跟按钮');
  assert.match(t.ui.panel.children[16].children[0].textContent, /自动做广告/, '自动广告按钮区在下');
  assert.match(t.ui.panel.children[17].textContent, /自动未开始/, '自动广告结果紧跟按钮');

  t.ui.toggle.dispatchTrusted('click'); await flush();
  assert.ok(t.gets.includes('/task/queryTaskList') && t.gets.includes('/home'), '打开面板即主动补拉');
  assert.match(t.ui.list.textContent, /一找一个准找茬挑战/);
  assert.match(t.ui.stats.textContent, /肥料：4321/);
  assert.match(t.ui.stats.textContent, /^肥料：4321\n今日获取肥料：本机记录 \+0\n本机入账明细：暂无\n明日礼包金额：/m, '今日获取肥料必须紧挨肥料下一行');
  assert.match(t.ui.panel.children[0].textContent, /签到：已确认签到/);
  assert.doesNotMatch(t.ui.panel.children[0].textContent, /协议查询|签到控件/, '精简后不再展示签到控件与协议查询行');

  const before = t.gets.length;
  t.ui.toggle.dispatchTrusted('click'); await flush();   // 关闭
  t.ui.toggle.dispatchTrusted('click'); await flush();   // 2 秒内再打开
  assert.equal(t.gets.length, before, '节流：2 秒内重复打开不再发请求');

  const g = build({multiGift: {status: 'CAN_RECEIVE', completeTimes: 3, needTimes: 3, round: 1}});
  g.ui.toggle.dispatchTrusted('click'); await flush();
  assert.match(g.ui.panel.children[0].textContent, /拆包礼包：可领取 3\/3 · 第1轮/);
  const notYet = build({multiGift: {status: 'NOT_ENOUGH', completeTimes: 1, needTimes: 3, round: 1}});
  notYet.ui.toggle.dispatchTrusted('click'); await flush();
  assert.match(notYet.ui.panel.children[0].textContent, /拆包礼包：未达标 1\/3/);

  console.log('PASS: 打开面板立即拉取任务与余额，不必先点农场内任务列表');
  console.log('PASS: 拆包礼包状态直接取自 multiOpenGift.status');
  console.log('PASS: 协议查询签到状态（querySignIn.todayCompleted）并入面板');
  console.log('PASS: 未打开面板时不发请求；2 秒内重复打开被节流');
  console.log('PASS: 补拉套件全部 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
