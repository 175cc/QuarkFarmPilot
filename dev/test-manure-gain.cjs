'use strict';
// 今日获取肥料：优先用服务端 /manureHis 流水的当天正数入账，而不是本机台账。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success};', sandbox);
const {setup, success} = sandbox.helpers;
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { await tick(); await tick(); await tick(); };
const DAY = 24 * 60 * 60 * 1000;
const panelText = ui => ui.stats.textContent;

function build() {
  const page = setup(false, {storage: new Map()});
  page.window.ucapi = {invoke() { throw Error('unexpected bridge call'); }};
  page.xhr(success([]), {url: 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
  const ui = page.mount();
  return {page, ui};
}

(async () => {
  // 1) 被动镜像：页面自己发出的 manureHis 响应到达后，面板改用服务端流水。
  {
    const t = build();
    await flush();
    const before = panelText(t.ui);
    assert.match(before, /今日获取肥料：本机记录 \+0|今日获取肥料：—|今日获取肥料：本机记录/, '初始为本机记录');
    assert.doesNotMatch(before, /服务端流水/);

    const now = Date.now();
    const payload = {success: true, code: 'OK', data: [
      {createTime: now, detail: '+1600', from: '夸克农场', title: '任务奖励'},
      {createTime: now - 60000, detail: '+188', from: '夸克农场', title: '任务奖励'},
      {createTime: now - 120000, detail: '+500', from: '夸克农场', title: '明日肥料'},
      {createTime: now - 180000, detail: '-3000', from: '支付宝农场', title: '施肥5次'},
      {createTime: now - 190000, detail: '-3000', from: '支付宝农场', title: '施肥5次'},
      {createTime: now - DAY, detail: '+9999', from: '夸克农场', title: '任务奖励'},
    ]};
    t.page.beginXhr('https://farm-server.quark.cn/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
      .respond(payload);
    await flush();
    const after = panelText(t.ui);
    assert.match(after, /今日施肥次数：10 次（服务端流水，跨平台合计）/, '施肥流水两行各 5 次=10；实际：' + after);
    assert.match(after, /今日获取肥料：2288（服务端流水 3 笔）/,
      '当天正数入账求和：1600+188+500=2288，排除负数支出与昨日记录；实际：' + after);
    assert.match(after, /服务端入账明细（最近 3 条）：/, '明细行改用服务端流水');
    console.log('PASS: 今日获取肥料改用服务端流水当天正数合计（排除支出与跨天）');
  }

  // 2) 跨天边界：昨天与明天都不计入。
  {
    const t = build();
    await flush();
    const now = Date.now();
    const todayStart = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()).getTime();
    const payload = {success: true, code: 'OK', data: [
      {createTime: todayStart - 1, detail: '+7777', from: '夸克农场', title: '任务奖励'},
      {createTime: todayStart, detail: '+100', from: '夸克农场', title: '签到'},
      {createTime: now, detail: '+200', from: '夸克农场', title: '任务奖励'},
    ]};
    t.page.beginXhr('https://farm-server.quark.cn/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
      .respond(payload);
    await flush();
    assert.match(panelText(t.ui), /今日获取肥料：300（服务端流水 2 笔）/, '本地零点边界：实际 ' + panelText(t.ui));
    console.log('PASS: 流水按本地零点切天，昨天最后一毫秒不计入');
  }

  // 3) 异常数据不得污染：非成功、data 非数组、detail 非法一律保持原显示。
  {
    const t = build();
    await flush();
    const baseline = panelText(t.ui);
    for (const bad of [
      {success: false, code: 'ERROR', data: []},
      {success: true, code: 'OK', data: {values: []}},
      {success: true, code: 'OK', data: null},
    ]) {
      t.page.beginXhr('https://farm-server.quark.cn/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
        .respond(bad);
      await flush();
      assert.doesNotMatch(panelText(t.ui), /服务端流水/, '非法回包不得改写今日获取肥料');
    }
    const now = Date.now();
    t.page.beginXhr('https://farm-server.quark.cn/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
      .respond({success: true, code: 'OK', data: [
        {createTime: now, detail: 'abc', from: '夸克农场', title: '任务奖励'},
        {createTime: 'not-a-time', detail: '+100', from: '夸克农场', title: '任务奖励'},
        {createTime: now, detail: '+50', from: '夸克农场', title: '任务奖励'},
      ]});
    await flush();
    assert.match(panelText(t.ui), /今日获取肥料：50（服务端流水 1 笔）/, '非法行跳过：' + panelText(t.ui));
    console.log('PASS: 非成功回包不改写，非法 detail\/createTime 行被跳过');
  }

  console.log('PASS: 服务端流水口径全部通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
