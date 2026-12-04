'use strict';
// 今日获取肥料：优先用服务端 /manureHis 流水的当天正数入账，而不是本机台账。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const farmSource = fs.readFileSync(__dirname + '/farm.js', 'utf8');
const manureHook = '  mount();\n  return root ? \'QFP_READY\' : \'QFP_WAIT\';';
const replaceOnce = (source, from, to) => {
  assert.equal(source.indexOf(from) >= 0, true, '测试注入锚点未找到');
  assert.equal(source.indexOf(from), source.lastIndexOf(from), '测试注入锚点不唯一');
  return source.replace(from, to);
};
let testedFarmSource = farmSource;
if (process.env.QFP_MUTATION === 'old-order') {
  // 仅在内存中模拟旧实现：不排序缓存，明细取尾部再 reverse；绝不写回 farm.js。
  testedFarmSource = replaceOnce(testedFarmSource,
    '    items.sort((a, b) => b.at - a.at);\n    if (items.length > 40) items.length = 40;',
    '    if (items.length > 40) items.length = 40;');
  testedFarmSource = replaceOnce(testedFarmSource,
    '      const rows = state.manureItems.slice().sort((a, b) => Number(b.at || 0) - Number(a.at || 0)).slice(0, n);',
    '      const rows = state.manureItems.slice(-n).reverse();');
}
// 只在本测试 VM 内暴露只读入口，生产 farm.js 不增加导出。
testedFarmSource = replaceOnce(testedFarmSource, manureHook,
  '  window.__manure_gain_test = Object.freeze({readManureToday});\n' + manureHook);
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8')
  .split('(async () => {')[0]
  .replace(/^const source = .+$/m, 'const source = globalThis.__testedFarmSource;');
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate,
  __testedFarmSource: testedFarmSource};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success};', sandbox);
const {setup, success} = sandbox.helpers;
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { await tick(); await tick(); await tick(); };
const DAY = 24 * 60 * 60 * 1000;
const panelText = ui => ui.stats.textContent;
const displayLines = text => text.split('\n').filter(line => line.startsWith('· '));
const localTime = (hour, minute, millisecond = 0) => {
  const d = new Date(); d.setHours(hour, minute, 0, millisecond); return d.getTime();
};
const stamp = ms => {
  const d = new Date(ms);
  return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
};
const expectedLines = rows => rows.slice().sort((a, b) => b.createTime - a.createTime)
  .slice(0, 5).map(row => '· ' + stamp(row.createTime) + ' ' + row.title + ' +' + Number(row.detail));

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
      {createTime: now - 120000, detail: '+500', from: '夸克农场', title: '明日肥料'},
      {createTime: now - 60000, detail: '+188', from: '夸克农场', title: '任务奖励'},
      {createTime: now, detail: '+1600', from: '夸克农场', title: '任务奖励'},
      {createTime: now - 180000, detail: '-3000', from: '支付宝农场', title: '施肥5次'},
      {createTime: now - 190000, detail: '-3000', from: '支付宝农场', title: '施肥5次'},
      {createTime: now - DAY, detail: '+9999', from: '夸克农场', title: '任务奖励'},
    ]};
    t.page.beginXhr('https://farm-server.quark.cn/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
      .respond(payload);
    await flush();
    const after = panelText(t.ui);
    assert.match(after, /今日获取肥料：2288（服务端流水 3 笔）/,
      '当天正数入账求和：1600+188+500=2288，排除负数支出与昨日记录；实际：' + after);
    assert.match(after, /服务端入账明细（最近 3 条）：/, '明细行改用服务端流水');
    assert.ok(after.indexOf('任务奖励 +1600') < after.indexOf('任务奖励 +188'),
      '服务端入账明细按时间倒序显示，最新记录排最上面：' + after);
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

  // 4) 同一组当天正入账无论输入方向如何，均按完整毫秒时间倒序显示。
  //    两条记录故意落在同一分钟，标题相同分钟仍能暴露按 HH:mm 排序的错误。
  {
    const baseRows = [
      {id: 'older', createTime: localTime(8, 10, 100), detail: '+11', from: '夸克农场', title: '先前记录'},
      {id: 'same-minute-early', createTime: localTime(9, 20, 10), detail: '+22', from: '夸克农场', title: '同分较早'},
      {id: 'middle', createTime: localTime(12, 0, 0), detail: '+33', from: '夸克农场', title: '中间记录'},
      {id: 'same-minute-late', createTime: localTime(9, 20, 990), detail: '+44', from: '夸克农场', title: '同分较新'},
      {id: 'newest', createTime: localTime(18, 45, 1), detail: '+55', from: '夸克农场', title: '最新记录'},
    ];
    const expectedIds = baseRows.slice().sort((a, b) => b.createTime - a.createTime).map(row => row.id);
    const expected = expectedLines(baseRows);
    const inputs = [
      ['new-to-old', baseRows.slice().sort((a, b) => b.createTime - a.createTime)],
      ['old-to-new', baseRows.slice().sort((a, b) => a.createTime - b.createTime)],
      ['shuffled', [baseRows[2], baseRows[4], baseRows[1], baseRows[3], baseRows[0]]],
    ];
    for (const [name, rows] of inputs) {
      const originalOrder = rows.map(row => row.id);
      const t = build();
      await flush();
      assert.equal(Object.isFrozen(t.page.window.__manure_gain_test), true,
        'readManureToday 测试入口必须是只读的');
      const summary = t.page.window.__manure_gain_test.readManureToday(rows);
      assert.equal(summary.total, 165, name + ' 合计');
      assert.equal(summary.count, 5, name + ' 笔数');
      assert.deepEqual(Array.from(summary.items, item => item.s),
        expectedIds.map(id => baseRows.find(row => row.id === id).title),
        name + ' readManureToday 完整排序');
      assert.deepEqual(rows.map(row => row.id), originalOrder,
        name + ' 原始输入不能被 sort 原地改写');
      t.page.beginXhr('https:\/\/farm-server.quark.cn\/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
        .respond({success: true, code: 'OK', data: rows});
      await flush();
      assert.deepEqual(displayLines(panelText(t.ui)), expected,
        name + ' 显示顺序必须完整且按 createTime 毫秒倒序');
    }
    console.log('PASS: 新旧乱序输入与同分钟毫秒级记录均严格按完整时间倒序显示');
  }

  // 5) 先排序再截断：最新记录即使出现在输入 40 条之后，也必须进入最近 40/显示最近 5；
  //    合计和笔数来自全部当天正入账，不受明细缓存截断影响。
  {
    const todayStart = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()).getTime();
    const oldRows = Array.from({length: 40}, (_, i) => ({
      id: 'old-' + (i + 1), createTime: localTime(0, i + 1, i), detail: '+' + (i + 1),
      from: '夸克农场', title: '旧记录' + (i + 1),
    }));
    const newestRows = Array.from({length: 5}, (_, i) => ({
      id: 'new-' + (i + 1), createTime: localTime(23, 50 + i, i), detail: '+' + (101 + i),
      from: '夸克农场', title: '新记录' + (i + 1),
    }));
    const rows = oldRows.concat([
      {id: 'yesterday', createTime: todayStart - 1, detail: '+700000', from: '夸克农场', title: '昨天不计'},
      {id: 'tomorrow', createTime: todayStart + DAY, detail: '+800000', from: '夸克农场', title: '明天不计'},
      {id: 'bad-time', createTime: 'not-a-time', detail: '+900000', from: '夸克农场', title: '非法时间'},
      {id: 'bad-detail', createTime: localTime(22, 0, 0), detail: 'oops', from: '夸克农场', title: '非法肥料'},
      {id: 'negative', createTime: localTime(22, 0, 1), detail: '-999999', from: '夸克农场', title: '负数支出'},
    ], newestRows);
    assert.ok(rows.findIndex(row => row.id === 'new-1') >= 40, '最新正入账必须位于输入第 40 条之后');
    const allPositive = oldRows.concat(newestRows);
    const expectedAll = allPositive.slice().sort((a, b) => b.createTime - a.createTime);
    const t = build();
    await flush();
    const summary = t.page.window.__manure_gain_test.readManureToday(rows);
    assert.equal(summary.total, 1335, '全部 45 条当天正入账合计，不得被缓存截断');
    assert.equal(summary.count, 45, '全部 45 条当天正入账笔数，不得被缓存截断');
    assert.equal(summary.scanned, rows.length, '扫描笔数保留原始输入总数');
    assert.equal(summary.items.length, 40, '明细缓存最多保留最新 40 条');
    assert.deepEqual(Array.from(summary.items, item => item.s), expectedAll.slice(0, 40).map(row => row.title),
      '缓存内容必须是排序后的最新 40 条');
    assert.deepEqual(rows.map(row => row.id), oldRows.map(row => row.id).concat([
      'yesterday', 'tomorrow', 'bad-time', 'bad-detail', 'negative',
    ], newestRows.map(row => row.id)), '大输入原始顺序不能被排序改写');
    t.page.beginXhr('https:\/\/farm-server.quark.cn\/manureHis?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task')
      .respond({success: true, code: 'OK', data: rows});
    await flush();
    const after = panelText(t.ui);
    assert.match(after, /今日获取肥料：1335（服务端流水 45 笔）/, '合计/笔数不应受明细截断影响');
    assert.match(after, /服务端入账明细（最近 5 条）：/);
    assert.deepEqual(displayLines(after), expectedLines(allPositive),
      '显示必须是缓存最新 40 中再取最新 5');
    assert.doesNotMatch(after, /旧记录1 \+1|昨天不计|明天不计|非法肥料|负数支出/,
      '显示不得混入被截断、跨天、非法或负数记录');
    console.log('PASS: 超过 40 条时先排序再缓存，合计/笔数与最新 5 条均正确');
  }

  console.log('PASS: 服务端流水排序、缓存截断与过滤回归全部通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
