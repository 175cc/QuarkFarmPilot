'use strict';
// 0.1.69 regressions: sign-in truthfulness, gift type/account binding, cancel-before-POST.
// VM-only instrumentation; neither Android nor live network is involved.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = __dirname;
const source = fs.readFileSync(path.join(root, 'farm.js'), 'utf8');
const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(source.split(tail).length, 2);
const instrumented = source.replace(tail, `  window.__fix_test = {
 runSignProto, refreshCredentials, claimTomorrowGift, runGift, runAuto, stopAuto,
 runAll, stopAll, runPilot, stopPilot, gainRead, ledgerRead, signatureRejected,
 get signStatus() { return signStatus; }, get cred() { return {...cred}; },
 get autoBusy() { return autoBusy; }, get allBusy() { return allBusy; }
 };
${tail}`);
let harness = fs.readFileSync(path.join(root, 'test-farm.cjs'), 'utf8').split('(async () => {')[0];
harness = harness.replace(/^const source = .+$/m, 'const source = globalThis.instrumented;');
harness = harness.replace("elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }",
 "elapseTimers() { for (const [id,{fn}] of [...timers]) { if (timers.has(id)) { timers.delete(id); fn(); } } }");
const sandbox = {require, __dirname: root, EventTarget, Event, URL, setImmediate, instrumented};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;
const ok = data => ({success: true, code: 'OK', data});
const bad = code => ({success: false, code, data: {}});
const reply = (url, payload) => ({ok: true, status: 200, url, json: async () => payload});
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const drive = async (t, n = 12) => { for (let i = 0; i < n; i++) { await flush(); t.page.elapseTimers(); await flush(); } };
function deferred() { let resolve; const promise = new Promise(r => resolve = r); return {promise, resolve}; }
function fixture(opts = {}) {
 const storage = opts.storage || new Map();
 const page = setup(false, {storage});
 const signTexts = [];
 page.window.ucapi = {invoke(name, args) {
  if (opts.bridge) { const r = opts.bridge(name, args); if (r !== undefined) return r; }
  if (name === 'biz.ucparams') return {ut: 'FAKE_UT%2F1'};
  if (name === 'spam.sign') { signTexts.push(args.text); return {output_text: 'FAKE_SIG'}; }
  if (name === 'security.miniwua') return {output: {'x-umt': 'FAKE_U', 'x-mini-wua': 'FAKE_M'}};
  throw Error('Unexpected offline bridge ' + name);
 }};
 page.xhr(success([]), {url: 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
 if (opts.native) page.setNativeAccount(opts.native);
 const ui = page.mount(), calls = [], posts = [];
 page.setProtocolRouter((url, params) => {
  const u = new URL(url), body = params.body ? JSON.parse(params.body) : null;
  const c = {path: u.pathname, method: params.method, body}; calls.push(c);
  if (params.method === 'POST') posts.push(c);
  if (opts.route) { const r = opts.route(c, url); if (r !== undefined) return r; }
  if (u.pathname === '/home') return reply(url, ok({
    userInfo: {inviteCode: 'FAKE_INVITE'}, gameInfo: {accountInfo: {happyPoint: 50000, wateringCost: 600, wateringLeftTimes: 0}},
    activityData: {tomorrowGift: {todayReceived: false, pointAmount: 1000}}}));
  if (u.pathname === '/task/querySignIn') return reply(url, ok({todayCompleted: false}));
  if (u.pathname === '/task/queryTaskList') return reply(url, success([]));
  throw Error('Unconfigured offline endpoint ' + u.pathname);
 });
 return {page, ui, storage, signTexts, calls, posts, api: page.window.__fix_test};
}
let passes = 0;
async function settle(t, promise, steps = 30) {
 let done = false, value, error;
 Promise.resolve(promise).then(v => { done = true; value = v; }, e => { done = true; error = e; });
 for (let i = 0; i < steps && !done; i++) { await flush(8); if (!done) t.page.elapseTimers(); await flush(8); }
 assert.equal(done, true, '模拟异步流程必须完成，不能因假定时器挂起而静默 exit=0');
 if (error) throw error;
 return value;
}
async function check(name, body) {
 let timer;
 try { await Promise.race([body(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('测试挂起：' + name)), 3000); })]); }
 finally { clearTimeout(timer); }
 passes++; console.log('PASS: ' + name);
}
function task(kind) {
 return kind === 'auto'
  ? {id: 1001, name: 'video', event: 'quark_motivational_video', state: 0, progress: 0, target: 1, dayTimes: {progress: 0, target: 1}, rewardItems: [{amount: 100}]}
  : {id: 2001, name: 'game', event: 'baba_3rd_trigger_event', state: 0, progress: 0, target: 1, rewardItems: [{amount: 100}]};
}
function flow(kind, extra = {}) {
 const row = task(kind); let settled = false;
 const t = fixture({...extra, route(c, url) {
  if (extra.route) { const r = extra.route(c, url); if (r !== undefined) return r; }
  if (c.path === '/task/queryTaskList') return reply(url, success([settled ? {...row, state: 2, progress: 1, dayTimes: {progress: 1, target: 1}} : row]));
  if (c.path === '/task/triggerTask') { settled = true; return reply(url, ok({curTask: {id: row.id, state: 2}, prizes: []})); }
 }});
 t.run = () => kind === 'auto' ? t.api.runAuto() : t.api.runAll();
 t.stop = () => kind === 'auto' ? t.api.stopAuto() : t.api.stopAll();
 return t;
}
(async () => {
 await check('缓存签到顺序及其余候选全部 SIGN_ERROR：返回 false、不标成功、不重复同一候选', async () => {
  const t = fixture({storage: new Map([['qfp_sign_order_v1', '0']]), route(c,u) {
   if (c.path === '/task/triggerSignIn') return reply(u, bad('SIGN_ERROR'));
  }});
  assert.equal(await t.api.runSignProto(), false);
  assert.equal(t.posts.length, 3); assert.equal(t.api.signStatus, 'failed');
  assert.equal(t.api.gainRead().total, 0); assert.equal(t.storage.has('qfp_sign_order_v1'), false);
  assert.match(t.ui.stats.textContent, /签名顺序都被拒/);
 });
 await check('无缓存签到全部失败：不生成成功状态', async () => {
  const t = fixture({route(c,u) { if (c.path === '/task/triggerSignIn') return reply(u, bad('SIGN_ERROR')); }});
  assert.equal(await t.api.runSignProto(), false); assert.equal(t.posts.length, 3);
  assert.notEqual(t.api.signStatus, 'confirmed');
 });
 await check('缓存顺序失效后换序成功：奖励记一次；同日已签只 GET，不重复 POST', async () => {
  let signed = false, attempts = 0;
  const t = fixture({storage: new Map([['qfp_sign_order_v1', '0']]), route(c,u) {
   if (c.path === '/task/querySignIn') return reply(u, ok({todayCompleted: signed}));
   if (c.path === '/task/triggerSignIn') {
    if (++attempts === 1) return reply(u, bad('SIGN_ERROR'));
    signed = true; return reply(u, ok({prizes: [{win: true, rewardType: 'farm', rewardItem: {amount: 200}}]}));
   }
  }});
  assert.equal(await t.api.runSignProto(), true); assert.equal(t.posts.length, 2);
  assert.equal(t.api.gainRead().total, 200); assert.equal(t.storage.get('qfp_sign_order_v1'), '1');
  assert.equal(await t.api.runSignProto(), true); assert.equal(t.posts.length, 2);
  assert.equal(t.api.gainRead().total, 200);
 });
 for (const code of ['SIGN_IN_REPEAT', 'SIGN_IN_FAIL', 'SIGN_IN_END', 'SIGN_IN_NOT_FILL_UP']) {
  await check(code + ' 是业务拒绝：只提交一次，不尝试其他签名顺序', async () => {
   const t = fixture({route(c,u) { if (c.path === '/task/triggerSignIn') return reply(u, bad(code)); }});
   assert.equal(await t.api.runSignProto(), false); assert.equal(t.posts.length, 1);
   assert.notEqual(t.api.signStatus, 'confirmed'); assert.equal(t.api.signatureRejected(code), false);
  });
 }
 await check('签到状态查询失败：不 POST，不把失败回包当成功', async () => {
  const t = fixture({route(c,u) { if (c.path === '/task/querySignIn') return reply(u, bad('READ_ERROR')); }});
  assert.equal(await t.api.runSignProto(), false); assert.equal(t.posts.length, 0);
  assert.notEqual(t.api.signStatus, 'confirmed');
 });
 await check('明日礼包首次领取：只发 TOMORROW_GIFT 一条，施肥礼包拒绝不相关，收益准确', async () => {
  const t = fixture({route(c,u) {
   if (c.path === '/task/drawCustomTaskAward') return reply(u, c.body.taskType === 'MULTI_OPEN_GIFT' ? bad('NO_AWARD') : ok({pointAmount: 1400}));
  }});
  assert.equal(await t.api.claimTomorrowGift(await t.api.refreshCredentials('test', true)), 1400);
  assert.deepEqual(t.posts.map(c => c.body.taskType), ['TOMORROW_GIFT']);
  assert.equal(t.api.gainRead().total, 1400);
 });
 await check('明日礼包缓存签名失效：同 taskType 换序，首个成功响应复用不二次领', async () => {
  let n = 0;
  const t = fixture({storage: new Map([['qfp_gift_order_v1', '0']]), route(c,u) {
   if (c.path === '/task/drawCustomTaskAward') return reply(u, ++n === 1 ? bad('SIGN_ERROR') : ok({pointAmount: 1700}));
  }});
  const c = await t.api.refreshCredentials('test', true);
  assert.equal(await settle(t, t.api.claimTomorrowGift(c)), 1700);
  assert.deepEqual(t.posts.map(c => c.body.taskType), ['TOMORROW_GIFT','TOMORROW_GIFT']);
  assert.equal(t.api.gainRead().total, 1700); assert.equal(t.storage.get('qfp_gift_order_v1'), '1');
 });
 await check('施肥礼包切号 A→B：入口强制刷新，提交只使用 B', async () => {
  const t = fixture({native: {kps_wg:'FAKE_A',uId:'A'}, storage: new Map([['qfp_gift_order_v1','0']]), route(c,u) {
   if (c.path === '/task/drawCustomTaskAward') return reply(u,ok({pointAmount:0}));
  }});
  await t.api.refreshCredentials('A',true);
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'}); await t.api.runGift();
  assert.equal(t.posts.length,1); assert.equal(t.posts[0].body.kps,'FAKE_B');
  assert.equal(t.api.cred.nativeUid,'B');
 });
 await check('施肥礼包原生刷新失败：不能退回 A 的旧凭证提交', async () => {
  const t = fixture({native:{kps_wg:'FAKE_A',uId:'A'}});
  await t.api.refreshCredentials('A',true); t.page.setNativeAccount(new Error('offline native failure'));
  await settle(t, t.api.runGift()); assert.equal(t.posts.length,0);
 });
 await check('礼包签名过程中切号：旧快照校验阻止旧号 POST', async () => {
  const gate = deferred(); let paused = false;
  const t = fixture({native:{kps_wg:'FAKE_A',uId:'A'}, bridge(name) {
   if(name === 'biz.ucparams') { paused=true; return gate.promise; }
  }});
  const pending = t.api.runGift(); await flush(8); assert.equal(paused,true);
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'}); await t.api.refreshCredentials('B',true);
  gate.resolve({ut:'FAKE_UT%2F1'}); await pending; assert.equal(t.posts.length,0);
 });
 await check('两个礼包按钮互斥：刷新期间再次点击不重入', async () => {
  const gate = deferred();
  const t = fixture({native:gate.promise, route(c,u) { if(c.path === '/task/drawCustomTaskAward') return reply(u,ok({pointAmount:0})); }});
  trustedClick(t.ui.panel.children[3].children[1]); await flush();
  trustedClick(t.ui.panel.children[3].children[2]);
  gate.resolve({kps_wg:'FAKE_B',uId:'B'}); await flush(8);
  assert.equal(t.posts.length,1); assert.equal(t.posts[0].body.taskType,'MULTI_OPEN_GIFT');
 });
 for (const kind of ['auto','all']) {
  await check(kind + ' 前置 GET 未回包时停止：停止后 POST=0；新一次运行仍可执行', async () => {
   const gate = deferred(); let first = true;
   const t = flow(kind, {route(c,u) {
    if (c.path === '/task/queryTaskList' && first) { first=false; return reply(u,gate.promise); }
   }});
   const pending=t.run(); await flush(8); t.stop(); gate.resolve(success([task(kind)])); await pending;
   assert.equal(t.posts.length,0); assert.equal(t.api.ledgerRead().total,0);
   const again=t.run(); await drive(t); await again; assert.equal(t.posts.length,1);
  });
  await check(kind + ' 原生凭证刷新未返回时停止：回包不能重新启动', async () => {
   const gate=deferred(); const t=flow(kind,{native:gate.promise});
   const pending=t.run(); await flush(); t.stop(); gate.resolve({kps_wg:'FAKE_A',uId:'A'}); await pending;
   assert.equal(t.posts.length,0);
   assert.equal(kind==='auto' ? t.api.autoBusy : t.api.allBusy,false);
  });
  for (const bridgeName of ['biz.ucparams','spam.sign']) {
   await check(kind + ' 等待 ' + bridgeName + ' 时停止：不提交、不记失败台账', async () => {
    const gate=deferred(); let paused=false;
    const t=flow(kind,{bridge(name) { if(name===bridgeName){paused=true;return gate.promise;} }});
    const pending=t.run(); await flush(8);
    for(let i=0;i<5 && !paused;i++){t.page.elapseTimers();await flush(8);}
    assert.equal(paused,true); t.stop();
    gate.resolve(bridgeName==='biz.ucparams' ? {ut:'FAKE_UT%2F1'} : {output_text:'FAKE_SIG'});
    await pending; assert.equal(t.posts.length,0); assert.equal(t.api.ledgerRead().total,0);
   });
  }
  await check(kind + ' POST 已在途时停止：计入这一次，不再提交后续请求', async () => {
   const gate=deferred(); let paused=false;
   const t=flow(kind,{route(c,u) { if(c.path==='/task/triggerTask'){paused=true;return reply(u,gate.promise);} }});
   const pending=t.run();await flush(8);
   for(let i=0;i<5 && !paused;i++){t.page.elapseTimers();await flush(8);}
   assert.equal(paused,true); t.stop();
   gate.resolve(ok({curTask:{id:task(kind).id,state:2},prizes:[]}));
   await pending; assert.equal(t.posts.length,1);
   if(kind==='all') assert.equal(t.api.ledgerRead().total,1);
  });
 }
 assert.equal(passes, 24, '全部新增回归必须执行完毕');
 console.log('MAIN_FIXES_OK checks=' + passes + ' live_network=0');
})().catch(error=>{console.error(error);process.exitCode=1;});
