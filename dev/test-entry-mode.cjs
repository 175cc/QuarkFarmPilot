'use strict';
// 0.1.73: opt-in entry-auto switch versus manual one-click. VM fixture, no live requests.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const prefix=fs.readFileSync(__dirname+'/test-entry-auto.cjs','utf8').split('(async()=>{')[0];
const sandbox={require,__dirname,EventTarget,Event,URL,setImmediate,setTimeout,clearTimeout};
vm.runInNewContext(prefix+'\nglobalThis.modeHelpers={fixture,flush,trustedClick,START,KEY,FINISH,deferred,reply,ok};',sandbox);
const {fixture,flush,trustedClick,START,KEY,FINISH,deferred,reply,ok}=sandbox.modeHelpers;
const SETTING='qfp_entry_auto_enabled_v1';
const button=t=>t.ui.panel.children[1].children[4];
const manual=opts=>fixture({storage:new Map(),...opts});
let passed=0;
async function check(name,fn){let timer;try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('hung '+name)),5000);})]);}
 finally{clearTimeout(timer);}passed++;console.log('PASS: '+name);}
(async()=>{
 await check('没有保存设置时默认手动模式：进农场30秒不自动启动',async()=>{
  const t=manual();await flush();assert.equal(t.api.enabled,false);assert.equal(t.api.pending,false);
  assert.match(button(t).textContent,/进农场自动：关/);assert.match(t.ui.panel.children[2].textContent,/手动模式/);
  assert.equal(t.ui.panel.children[1].children[1].disabled,true);
  await t.page.advance(30000);assert.equal(t.pilotCalls,0);assert.equal(t.posts.length,0);
 });
 await check('手动模式点击全自动可一键执行，仍不施肥',async()=>{
  const t=manual({signed:false});await flush();trustedClick(t.ui.panel.children[1].children[0]);await flush(16);
  assert.equal(t.pilotCalls,1);await t.page.advance(260000);assert.equal(t.reloads,1);
  assert.equal(t.posts.filter(x=>x.path==='/watering').length,0);assert.equal(t.api.enabled,false);
 });
 await check('点击开关启用：保存1，重新等满8秒启动',async()=>{
  const t=manual({signed:false});await flush();await t.page.advance(2000);trustedClick(button(t));
  assert.equal(t.storage.get(SETTING),'1');assert.match(button(t).textContent,/：开/);assert.equal(t.api.pending,true);
  await t.page.advance(7999);assert.equal(t.pilotCalls,0);await t.page.advance(1);assert.equal(t.pilotCalls,1);
  assert.equal(t.pilotAt,START+10000);
 });
 await check('倒计时期间关闭：取消等待，保存0，之后不会自动重开',async()=>{
  const t=fixture();await flush();await t.page.advance(3000);trustedClick(button(t));
  assert.equal(t.api.enabled,false);assert.equal(t.api.pending,false);assert.equal(t.storage.get(SETTING),'0');
  await t.page.advance(15000);assert.equal(t.pilotCalls,0);assert.match(t.ui.panel.children[2].textContent,/手动模式/);
 });
 await check('关闭再开启：从最后开启时重新等8秒，不沿用旧倒计时',async()=>{
  const t=fixture();await flush();await t.page.advance(2000);trustedClick(button(t));await t.page.advance(2000);
  trustedClick(button(t));await t.page.advance(7999);assert.equal(t.pilotCalls,0);await t.page.advance(1);
  assert.equal(t.pilotCalls,1);assert.equal(t.pilotAt,START+12000);
 });
 await check('已开启时重复设置true不延长或叠加倒计时',async()=>{
  const t=fixture();await flush();await t.page.advance(2000);t.api.setEntryAutoEnabled(true);
  await t.page.advance(6000);assert.equal(t.pilotCalls,1);assert.equal(t.pilotAt,START+8000);
  await t.api.entryPilotTick();assert.equal(t.pilotCalls,1);
 });
 await check('设置开跨新页面保存：下一次进入按8秒执行',async()=>{
  const storage=new Map(),old=manual({storage});await flush();trustedClick(button(old));assert.equal(storage.get(SETTING),'1');
  const fresh=fixture({storage});await flush();assert.equal(fresh.api.enabled,true);
  await fresh.page.advance(8000);assert.equal(fresh.pilotCalls,1);
 });
 await check('设置关跨新页面保存：下一次进入仍手动',async()=>{
  const storage=new Map([[SETTING,'1']]),old=fixture({storage});await flush();trustedClick(button(old));
  const fresh=fixture({storage});await flush();await fresh.page.advance(16000);
  assert.equal(fresh.api.enabled,false);assert.equal(fresh.pilotCalls,0);assert.match(button(fresh).textContent,/：关/);
 });
 await check('无效的设置值默认手动，不误启自动',async()=>{
  const t=fixture({storage:new Map([[SETTING,'garbage']])});await flush();await t.page.advance(10000);
  assert.equal(t.api.enabled,false);assert.equal(t.pilotCalls,0);
 });
 await check('非可信脚本click不能改变开关',async()=>{
  const t=manual();await flush();button(t).dispatchEvent(new Event('click'));await flush();
  assert.equal(t.api.enabled,false);assert.equal(t.storage.has(SETTING),false);
 });
 await check('页面已离开农场，不能由遗留开关重新启动',async()=>{
  const t=manual();await flush();t.page.location.pathname='/other';trustedClick(button(t));await t.page.advance(10000);
  assert.equal(t.api.enabled,false);assert.equal(t.pilotCalls,0);
 });
 await check('后台时开启：只保存，回来之后才等8秒',async()=>{
  const t=manual();await flush();t.page.document.hidden=true;t.page.document.dispatchEvent(new Event('visibilitychange'));
  trustedClick(button(t));await t.page.advance(15000);assert.equal(t.pilotCalls,0);assert.equal(t.api.pending,true);
  t.page.document.hidden=false;t.page.document.dispatchEvent(new Event('visibilitychange'));
  await t.page.advance(7999);assert.equal(t.pilotCalls,0);await t.page.advance(1);assert.equal(t.pilotCalls,1);
 });
 await check('原生桥等待期间关闭：不再因桥后来就绪而启动',async()=>{
  const t=fixture();await flush();t.page.window.ucapi=null;await t.page.advance(8000);assert.equal(t.pilotCalls,0);
  trustedClick(button(t));t.page.window.ucapi=t.bridge;await t.page.advance(5000);assert.equal(t.pilotCalls,0);
 });
 await check('停止取消本次倒计时不改已保存自动模式，后续进入仍按设置自动',async()=>{
  const storage=new Map([[SETTING,'1']]),t=fixture({storage});await flush();t.api.stopPilot();await t.page.advance(12000);
  assert.equal(t.api.enabled,true);assert.equal(storage.get(SETTING),'1');assert.equal(t.pilotCalls,0);
  const fresh=fixture({storage});await flush();await fresh.page.advance(8000);assert.equal(fresh.pilotCalls,1);
 });
 await check('已经开始全自动后关闭开关只影响后续启动，不强制中断当前任务',async()=>{
  const t=fixture({signed:false});await flush();await t.page.advance(8000);assert.equal(t.api.busy,true);assert.equal(t.pilotCalls,1);
  trustedClick(button(t));assert.equal(t.api.enabled,false);assert.equal(t.api.busy,true);
  await t.page.advance(260000);assert.equal(t.pilotCalls,1);assert.equal(t.reloads,1);
  assert.match(t.ui.panel.children[2].textContent,/全自动结束/);
 });
 await check('手动任务正在执行时开启：保存选择，但不叠加8秒并发执行',async()=>{
  const gate=deferred(),t=manual({route(c,u){if(c.path==='/task/querySignIn')return reply(u,gate.promise);}});
  await flush();const pending=t.api.runSignProto();await flush();trustedClick(button(t));
  assert.equal(t.api.enabled,true);assert.equal(t.api.pending,false);await t.page.advance(5000);assert.equal(t.pilotCalls,0);
  gate.resolve(ok({todayCompleted:true}));await pending;await t.page.advance(9000);assert.equal(t.pilotCalls,0);
 });
 await check('手动模式下完成摘要仍恢复，但不能自动跑新一轮',async()=>{
  const session=new Map([[FINISH,JSON.stringify({owner:'uid:fixture-user',at:START,result:'MANUAL_DONE_MARKER',open:true,keep:false})]]);
  const t=manual({session});await flush(16);await t.page.advance(10000);
  assert.match(t.ui.panel.children[2].textContent,/MANUAL_DONE_MARKER/);assert.equal(t.pilotCalls,0);assert.equal(t.api.enabled,false);
 });
 await check('自动模式完成刷新仍跳过重跑，模式开关保持开',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:fixture-user',at:START})],[FINISH,JSON.stringify({owner:'uid:fixture-user',at:START,result:'AUTO_DONE_MARKER',open:true})]]);
  const t=fixture({session});await flush(16);await t.page.advance(10000);
  assert.match(t.ui.panel.children[2].textContent,/AUTO_DONE_MARKER/);assert.equal(t.pilotCalls,0);assert.equal(t.api.enabled,true);assert.match(button(t).textContent,/：开/);
 });
 await check('控件索引与签到礼包同一行：施肥行已移除，全自动行不变',async()=>{
  const t=manual();await flush();const row=t.ui.panel.children[1];assert.equal(row.children.length,5);
  assert.match(row.children[0].textContent,/全自动/);assert.match(row.children[1].textContent,/停止/);
  assert.match(row.children[2].textContent,/防熄屏/);assert.match(row.children[3].textContent,/复制日志/);
  assert.equal(t.ui.panel.children[3].children.length,3);assert.match(t.ui.panel.children[3].children[0].textContent,/签到/);
  // 施肥行（原 children[5] 输入框 + children[6] 结果）已删除，任务标题直接接在礼包结果之后。
  assert.match(t.ui.panel.children[5].textContent,/任务列表|任务/);
  assert.doesNotMatch(t.ui.panel.textContent,/连续施肥|停止施肥/);
 });
 assert.equal(passed,19,'all entry-mode regressions must finish');
 console.log('ENTRY_MODE_OK checks='+passed+' default=manual persistent_switch=true live_network=0');
})().catch(e=>{console.error(e);process.exitCode=1;});
