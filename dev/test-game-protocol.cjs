'use strict';
// 游戏类任务（baba_3rd_trigger_event）协议触发测试：全部走本地 fixture，零真实网络。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;

const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ok = data => ({success: true, code: 'OK', data});

// 其余游戏任务：找茬、泡泡、连连看等，都是 baba_3rd_trigger_event，初始未通关。
const gameIds = [4802681, 4802284, 4802451, 1790765, 1794547, 4804391];
const gameTask = (id, over = {}) => ({
  id, name: '游戏任务' + id, event: 'baba_3rd_trigger_event', progress: 0, target: 1,
  state: 0, needReceive: false, rewardItems: [{amount: 1500}], ...over,
});
const videoTask = {id: 1784983, name: '视频任务', event: 'quark_motivational_video', progress: 0,
  target: 1, state: 0, needReceive: false, dayTimes: {progress: 3, target: 15},
  rewardItems: [{amount: 1200}]};

const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

function build(rows, options = {}) {
  const page = setup();
  const signTexts = [];
  page.window.ucapi = {invoke(name, args) {
    if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
    if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'FAKE_SIGNATURE_ONLY'}; }
    throw Error('unexpected bridge call: ' + name);
  }};
  page.xhr(success(Array.isArray(rows) ? rows : [rows]), {url: baseUrl});
  const ui = page.mount();
  const settled = new Set();
  const calls = [];
  let balance = 15320;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname;
    calls.push({url, params});
    if (params.method === 'POST') {
      if (path !== '/task/triggerTask') throw Error('unexpected POST route ' + path);
      const body = JSON.parse(params.body);
      if (options.reject) {
        return {ok: true, status: 200, url, json: async () => ({success: false, code: options.reject, data: {}})};
      }
      settled.add(body.taskId);
      balance += options.pendingOnly ? 0 : 1500;
      return {ok: true, status: 200, url, json: async () => ok({
        curTask: {id: options.wrongId ? 999 : body.taskId, state: options.pendingOnly ? 3 : 2},
        prizes: options.pendingOnly ? [] : [{win: true, rewardType: 'farm', rewardItem: {amount: 1500}}],
      })};
    }
    let payload;
    if (path === '/home') {
      payload = ok({gameInfo: {accountInfo: {happyPoint: balance, wateringCost: 600}}});
    } else if (path === '/task/queryTaskList') {
      const source = Array.isArray(rows) ? rows : [rows];
      payload = success(source.map(r => settled.has(r.id) ? {...r, state: options.settleState ?? 2, progress: r.target} : r));
    } else throw Error('unexpected route ' + path);
    return {ok: true, status: 200, url, json: async () => payload};
  });
  const protocolList = ui.panel.children[11];
  const protocolResult = ui.panel.children[12];
  return {
    page, ui, calls, protocolList, protocolResult, signTexts, settled,
    buttons: () => protocolList.children.map(row => row.children[2]),
    posts: () => calls.filter(c => c.params.method === 'POST'),
    bodies: () => calls.filter(c => c.params.method === 'POST').map(c => JSON.parse(c.params.body)),
  };
}

(async () => {
  // 1. 六个未通关游戏任务各出一枚协议按钮，标签为 complete 语义。
  const multi = build(gameIds.map(id => gameTask(id)));
  const labels = multi.buttons().map(b => b.textContent);
  assert.deepEqual([...labels], gameIds.map(() => '协议提交一次'));
  assert.equal(multi.calls.length, 0);

  // 2. 逐个点击：每个任务一条 POST，字段顺序固定、type=complete、requestId 互不相同。
  trustedClick(multi.buttons()[0]); await flush();
  assert.equal(multi.posts().length, 1);
  const first = multi.bodies()[0];
  assert.deepEqual([...Object.keys(first)], ['kps', 'appId', 'taskId', 'type', 'requestId', 'salt', 'sign']);
  assert.equal(first.taskId, gameIds[0]);
  assert.equal(first.type, 'complete');
  assert.equal(first.sign, 'FAKE_SIGNATURE_ONLY');
  assert.equal(multi.signTexts[0], first.kps + 'FAKE_UT/1' + first.appId + first.taskId +
    first.type + first.requestId);
  assert.match(multi.protocolResult.textContent, /任务回查：已确认/);
  assert.match(multi.protocolResult.textContent, /服务端奖励：\+1500/);
  assert.match(multi.protocolResult.textContent, /15320 → 16820/);

  // 3. 已提交过的任务：按钮消失（回查后 state=2 不再符合条件）+ 连点不重复提交。
  assert.equal(multi.settled.has(gameIds[0]), true);
  const remaining = multi.buttons().map(b => b.textContent);
  assert.equal(remaining.length, gameIds.length - 1);
  if (multi.buttons()[0]) { trustedClick(multi.buttons()[0]); await flush(); }
  assert.equal(multi.posts().length, 2);
  assert.equal(multi.bodies()[1].taskId, gameIds[1]);
  assert.notEqual(multi.bodies()[0].requestId, multi.bodies()[1].requestId);
  assert.notEqual(multi.signTexts[0], multi.signTexts[1]);

  // 4. 引擎拒绝：明确报 code、不确认完成、不自动重试。
  const rejected = build([gameTask(gameIds[0])], {reject: 'RISK_REJECT'});
  trustedClick(rejected.buttons()[0]); await flush();
  assert.equal(rejected.posts().length, 1);
  assert.match(rejected.protocolResult.textContent, /服务端拒绝：RISK_REJECT/);
  assert.doesNotMatch(rejected.protocolResult.textContent, /已确认/);
  assert.match(rejected.protocolResult.textContent, /没有自动重试/);
  assert.equal(rejected.protocolResult.textContent.includes('FAIL'), false);

  // 5. 返回的 taskId 不匹配时不得当成完成。
  const mismatch = build([gameTask(gameIds[2])], {wrongId: true});
  trustedClick(mismatch.buttons()[0]); await flush();
  assert.match(mismatch.protocolResult.textContent, /ID 不匹配/);
  assert.doesNotMatch(mismatch.protocolResult.textContent, /已确认完成/);

  // 6. 已通关（state=1, progress>=target）仍走 award，不被新规则抢走。
  const award = build([gameTask(gameIds[3], {state: 1, progress: 1})]);
  assert.equal(award.buttons()[0].textContent, '协议结算一次');
  trustedClick(award.buttons()[0]); await flush();
  assert.equal(award.bodies()[0].type, 'award');

  // 7. 已结算 state=2 的任务不给按钮，避免重复提交。
  const done = build([gameTask(gameIds[4], {state: 2, progress: 1})]);
  assert.equal(done.buttons().length, 0);
  assert.equal(done.calls.length, 0);

  // 8. 视频任务与游戏任务混排：各自独立，互不影响。
  const mixed = build([videoTask, ...gameIds.slice(0, 2).map(id => gameTask(id))]);
  assert.equal(mixed.buttons().length, 3);
  trustedClick(mixed.buttons()[0]); await flush();
  assert.equal(mixed.bodies()[0].taskId, videoTask.id);
  assert.equal(mixed.bodies()[0].type, 'complete');
  trustedClick(mixed.buttons()[0]); await flush();
  assert.equal(mixed.bodies()[1].taskId, gameIds[0]);
  assert.equal(mixed.bodies()[1].type, 'complete');

  // 9. 服务端接受但只建实例（state=3）：文案要说清"未结算"，不能报已确认。
  const pending = build([gameTask(gameIds[3])], {settleState: 3, pendingOnly: true});
  trustedClick(pending.buttons()[0]); await flush();
  assert.equal(pending.posts().length, 1);
  assert.match(pending.protocolResult.textContent, /已建实例未结算（需外部回推）/);
  assert.doesNotMatch(pending.protocolResult.textContent, /任务回查：已确认/);

  // 奖励已经直接发放而任务列表state=3滞后：本次仍已确认，不追加领奖或重发。
  const rewarded = build([gameTask(gameIds[3])], {settleState: 3});
  trustedClick(rewarded.buttons()[0]); await flush();
  assert.match(rewarded.protocolResult.textContent, /任务回查：已确认/);
  assert.match(rewarded.protocolResult.textContent, /服务端奖励：\+1500/);
  trustedClick(rewarded.buttons()[0]); await flush();
  assert.equal(rewarded.posts().length, 1);

  // 9. 桥未就绪时按钮禁用，点不动.
  const noBridge = build([gameTask(gameIds[5])]);
  delete noBridge.page.window.ucapi;
  trustedClick(noBridge.buttons()[0]); await flush();
  assert.equal(noBridge.posts().length, 0);

  console.log('PASS: 6 个未通关游戏任务各出协议按钮；POST 体字段顺序 kps/appId/taskId/type/requestId/salt/sign');
  console.log('PASS: type=complete 触发、签名串含 ut、每次新 requestId、回查 state=2 才算完成');
  console.log('PASS: 已提交任务不再重复，连点只一条 POST，拒绝与 ID 不匹配都不确认完成');
  console.log('PASS: state=1 仍走 award，state=2 不出按钮，视频与游戏混排互不串号，桥缺失时禁用');
  // 10. 直达入口不再只认 com.greenpoint：任何非 http(s) scheme 都通用，http(s) 与畸形值拒绝。
  const linkTask = (id, callApp) => ({id, name: '外链任务' + id, event: 'baba_3rd_trigger_event',
    progress: 1, target: 1, state: 2, needReceive: false, rewardItems: [{amount: 600}],
    token: 'T'.repeat(40), extra: JSON.stringify({call_app: callApp})});
  const meituan = build([linkTask(1794547, 'imeituan://www.meituan.com/msv/home?token={token}')]);
  assert.deepEqual([...meituan.buttons().map(b => b.textContent)], ['直达']);
  const greenpoint = build([linkTask(1788665, 'com.greenpoint://android.mc10086.activity?url=x&codeNumber=999')]);
  assert.deepEqual([...greenpoint.buttons().map(b => b.textContent)], ['直达']);
  assert.equal(build([linkTask(2, 'https://evil.invalid/x')]).buttons().length, 0);
  assert.equal(build([linkTask(3, 'javascript:alert(1)')]).buttons().length, 0);
  assert.equal(build([linkTask(4, 'a://' + 'x'.repeat(5000))]).buttons().length, 0);
  assert.equal(build([linkTask(5, '')]).buttons().length, 0);

  console.log('PASS: state=3 只建实例时如实报未结算，不冒充已确认');
  console.log('PASS: 直达入口通用化：imeituan/greenpoint 均识别，http(s)、javascript、超长、空值拒绝');
  console.log('PASS: 游戏任务协议套件全部使用 fixture，零真实网络请求');
})().catch(error => {console.error(error); process.exitCode = 1;});
