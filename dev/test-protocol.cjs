'use strict';
// All requests below are routed to local fixtures. No network or real credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const harness = fs.readFileSync(__dirname + '/test-farm.cjs', 'utf8').split('(async () => {')[0];
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate};
vm.runInNewContext(harness + '\nglobalThis.helpers = {setup, success, trustedClick};', sandbox);
const {setup, success, trustedClick} = sandbox.helpers;
const baseUrl = 'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task';
const ad = {id:1784983, name:'测试广告任务', event:'quark_motivational_video', progress:0, target:1,
  state:0, needReceive:false, dayTimes:{progress:3,target:15}, rewardItems:[{amount:1200}]};
const game = {id:4802681, name:'测试已完成任务', event:'baba_3rd_trigger_event', progress:1, target:1,
  state:1, needReceive:false, rewardItems:[{amount:1500}]};
const ok = data => ({success:true,code:'OK',data});
const home = amount => ok({gameInfo:{accountInfo:{happyPoint:amount,wateringCost:600}}});
const tick = () => new Promise(resolve => setImmediate(resolve));
async function flush() { await tick(); await tick(); }
function build(initial = ad, options = {}) {
  const page = setup();
  page.window.ucapi = {invoke(name, args) {
    if (options.noUt && name === 'biz.ucparams') return {ut:''};
    if (name === 'biz.ucparams') return {ut:'FAKE_UT%2F1'};
    if (name === 'spam.sign') {
      options.signText = args.text; return {output_text:'FAKE_SIGNATURE_ONLY'};
    }
    throw Error('unexpected bridge call');
  }};
  page.xhr(success(Array.isArray(initial) ? initial : [initial]), {url:baseUrl});
  const ui = page.mount();
  const calls = []; let posted = false; let preCalls = 0;
  page.setProtocolRouter((url, params) => {
    const path = new URL(url).pathname; calls.push({url,params});
    if (params.method === 'POST') {
      posted = true;
      if (options.postHang) return new Promise(() => {});
      if (options.postError) throw Error('simulated transport error');
      const body = JSON.parse(params.body);
      const payload = options.result || ok({curTask:{id:body.taskId,state:2},state:2,
        prizes:[{win:true,rewardType:'farm',rewardItem:{amount:body.type==='complete'?1200:1500}}]});
      return {ok:options.httpFail?false:true,status:options.httpFail?503:200,url,
        json:async()=>payload};
    }
    if (options.hideDuringRead) page.document.hidden = true;
    let payload;
    if (path === '/manureHis') {
      // 只读入账流水：今日两条正数 + 一条负数 + 一条昨天，用于验证当天正数汇总。
      const now = Date.now(), day = 24 * 60 * 60 * 1000;
      return {ok:true,status:200,url,json:async()=>({success:true,code:'OK',data:[
        {createTime:now,detail:'+1600',from:'夸克农场',title:'任务奖励'},
        {createTime:now-1000,detail:'+500',from:'夸克农场',title:'明日肥料'},
        {createTime:now-2000,detail:'-3000',from:'支付宝农场',title:'施肥5次'},
        {createTime:now-day,detail:'+9999',from:'夸克农场',title:'任务奖励'}]})};
    }
    if (path === '/home') payload = home(posted ? 7783 : 6583);
    else if (path === '/task/queryTaskList') {
      const seq = options.beforeSeq;
      const rows = seq ? seq[Math.min(preCalls++, seq.length - 1)] :
        (posted ? options.after || [{...ad,dayTimes:{progress:4,target:15}}] :
          options.before || (Array.isArray(initial)?initial:[initial]));
      payload = options.afterFail && posted ? {success:false,code:'ERROR',data:{values:rows}} : success(rows);
    } else throw Error('unexpected route');
    return {ok:true,status:200,url:options.redirect?'https://example.invalid/task/queryTaskList':url,
      json:async()=>payload};
  });
  const list = ui.panel.children[11], result = ui.panel.children[12];
  const autoBtn = ui.panel.children[16]?.children[0], autoStopBtn = ui.panel.children[16]?.children[1];
  const autoResult = ui.panel.children[17];
  return {page,ui,calls,options,list,result,autoBtn,autoStopBtn,autoResult,
    button:()=>list.children[0]?.children[2],
    posts:()=>calls.filter(c=>c.params.method==='POST')};
}
(async () => {
  const one = build(); const button = one.button();
  await flush(); const oneBase = one.calls.length;
  trustedClick(button); trustedClick(button); await flush();
  assert.equal(one.posts().length,1); assert.equal(one.calls.length - oneBase,5);
  const body=JSON.parse(one.posts()[0].params.body);
  assert.deepEqual(Object.keys(body).sort(),['appId','kps','requestId','salt','sign','taskId','type'].sort());
  assert.equal(body.type,'complete'); assert.equal(body.taskId,1784983);
  assert.match(body.requestId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(one.options.signText,body.kps+'FAKE_UT/1'+body.appId+body.taskId+body.type+body.requestId);
  assert.match(one.result.textContent,/任务回查：已确认/);
  assert.match(one.result.textContent,/服务端奖励：\+1200/);
  assert.match(one.result.textContent,/6583 → 7783/);
  assert.doesNotMatch(one.ui.panel.textContent,/FAKE_KPS_ONLY|FAKE_UT|FAKE_SIGNATURE_ONLY/);
  assert.equal(one.button().disabled,true);
  trustedClick(one.button()); await flush(); assert.equal(one.posts().length,1);
  console.log('PASS: one POST on double click, real field order, no ut in body, new requestId, repeat-counter confirmation, masks');

  const untrusted=build(); await flush(); const untrustedBase = untrusted.calls.length;
  untrusted.button().dispatchEvent(new Event('click')); await flush();
  assert.equal(untrusted.calls.length,untrustedBase);
  const hidden=build(); await flush(); const hiddenBase = hidden.calls.length;
  hidden.page.document.hidden=true;trustedClick(hidden.button());await flush();assert.equal(hidden.calls.length,hiddenBase);
  const wrong=build(); await flush(); const wrongBase = wrong.calls.length;
  wrong.page.location.pathname='/not-farm';trustedClick(wrong.button());await flush();assert.equal(wrong.calls.length,wrongBase);
  console.log('PASS: no calls for untrusted click, hidden page, or wrong URL');

  const unsupported=build([{...ad,id:1,event:'baba_call_welfare_event'}]); await flush();
  // 刷新链路：/home + queryTaskList + querySignIn + manureHis（只读流水）。
  assert.equal(unsupported.list.children.length,0); assert.equal(unsupported.calls.length,4);
  const otherVideo=build({...ad,id:1784421},{after:[{...ad,id:1784421,dayTimes:{progress:4,target:15}}]});
  assert.equal(otherVideo.list.children.length,1);
  trustedClick(otherVideo.button()); await flush();
  assert.equal(otherVideo.posts().length,1);
  assert.equal(JSON.parse(otherVideo.posts()[0].params.body).taskId,1784421);
  assert.match(otherVideo.result.textContent,/任务回查：已确认/);
  const quota=build(ad,{before:[{...ad,dayTimes:{progress:15,target:15}}]});
  trustedClick(quota.button());await flush();assert.equal(quota.posts().length,0);
  const duplicated=build(ad,{before:[ad,ad]});trustedClick(duplicated.button());await flush();assert.equal(duplicated.posts().length,0);
  console.log('PASS: unsupported tasks excluded, fresh quota and unique ID checked before POST');

  const award=build(game,{after:[{...game,state:2}]});trustedClick(award.button());await flush();
  assert.equal(JSON.parse(award.posts()[0].params.body).type,'award');
  assert.match(award.result.textContent,/任务回查：已确认/);
  const notReady=build(game,{before:[{...game,state:0,progress:0}]});trustedClick(notReady.button());await flush();
  assert.equal(notReady.posts().length,0);
  assert.match(notReady.result.textContent,/未提交/);
  console.log('PASS: state=1/target reached permits verified award even needReceive=false; stale award button refused after fresh read shows state=0');

  for (const payload of [ {success:false,code:'SIGN_ERROR',data:{}}, {success:1,code:'OK',data:{}},
    {success:true,code:'ok',data:{}} ]) {
    const reject=build(ad,{result:payload});trustedClick(reject.button());await flush();
    assert.equal(reject.posts().length,1); assert.match(reject.result.textContent,/服务端拒绝/);
    assert.doesNotMatch(reject.result.textContent,/任务回查：已确认/);
  }
  console.log('PASS: strict business success gate; rejected mutations never auto-retried');

  const zero=build(ad,{result:ok({curTask:{id:1784983},prizes:[{win:false,rewardType:'farm',rewardItem:{amount:999}}]}),after:[ad]});
  trustedClick(zero.button());await flush();assert.match(zero.result.textContent,/未确认完成/);
  assert.match(zero.result.textContent,/本次没有中奖奖励/);assert.doesNotMatch(zero.result.textContent,/\+999/);
  const mismatch=build(ad,{result:ok({curTask:{id:99},prizes:[]})});trustedClick(mismatch.button());await flush();
  assert.match(mismatch.result.textContent,/ID 不匹配/);assert.equal(mismatch.posts().length,1);
  console.log('PASS: API OK is not task completion; losing rewards ignored; returned task ID verified');

  const lost=build(ad,{afterFail:true});trustedClick(lost.button());await flush();
  assert.match(lost.result.textContent,/提交已成功/);assert.match(lost.result.textContent,/回查未取得有效结果/);
  assert.equal(lost.posts().length,1);
  const transport=build(ad,{httpFail:true});trustedClick(transport.button());await flush();
  assert.match(transport.result.textContent,/HTTP 503/);assert.equal(transport.posts().length,1);
  const changed=build(ad,{hideDuringRead:true});trustedClick(changed.button());await flush();
  assert.equal(changed.posts().length,0);
  console.log('PASS: backcheck/HTTP failures reported honestly; context rechecked after asynchronous reads');

  const hang=build(ad,{postHang:true});trustedClick(hang.button());await flush();
  hang.page.elapseTimers();await flush();assert.match(hang.result.textContent,/超时，结果未知/);
  assert.equal(hang.posts().length,1);trustedClick(hang.button());await flush();assert.equal(hang.posts().length,1);
  console.log('PASS: ambiguous POST timeout stays single-shot; no repeat');

  const autoQuota=build(ad,{beforeSeq:[[{...ad,dayTimes:{progress:3,target:15}}],
    [{...ad,dayTimes:{progress:4,target:15}}],[{...ad,dayTimes:{progress:15,target:15}}]]});
  trustedClick(autoQuota.autoBtn); await flush();
  assert.equal(autoQuota.posts().length,1);
  assert.match(autoQuota.autoResult.textContent,/秒后继续/);
  autoQuota.page.elapseTimers(); await flush();
  assert.equal(autoQuota.posts().length,1);
  assert.match(autoQuota.autoResult.textContent,/已跑满/);
  assert.match(autoQuota.autoResult.textContent,/共提交 1 次/);
  console.log('PASS: 0.1.11 auto submits once, waits, then stops when daily quota is full');

  const autoStop=build(ad,{beforeSeq:[[{...ad,dayTimes:{progress:3,target:15}}],
    [{...ad,dayTimes:{progress:4,target:15}}]]});
  trustedClick(autoStop.autoBtn); await flush();
  assert.equal(autoStop.posts().length,1);
  trustedClick(autoStop.autoStopBtn); await flush();
  assert.match(autoStop.autoResult.textContent,/已停止/);
  assert.equal(autoStop.posts().length,1);
  console.log('PASS: 0.1.11 auto can be stopped during the randomized pause');

  const autoFail=build(ad,{result:{success:false,code:'RISK_REJECT',data:{}}});
  trustedClick(autoFail.autoBtn); await flush();
  assert.equal(autoFail.posts().length,1);
  assert.match(autoFail.autoResult.textContent,/自动停止/);
  assert.match(autoFail.autoResult.textContent,/RISK_REJECT/);
  assert.doesNotMatch(autoFail.autoResult.textContent,/秒后继续/);
  console.log('PASS: 0.1.11 auto stops immediately on a rejected submission');
  console.log('PASS: protocol suite completed using fixtures only; zero real network requests');
})().catch(error => {console.error(error); process.exitCode=1;});
