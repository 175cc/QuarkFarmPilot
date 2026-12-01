'use strict';
// Regression fixture is the captured response's business fields only, never credentials or full URLs.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict');
const packet = JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/watering-time-limit.json'),'utf8'));
const source = fs.readFileSync(path.join(__dirname,'farm.js'),'utf8');
const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(source.split(tail).length,2);
const instrumented = source.replace(tail,`  window.__quota_test = {
 runWatering, applyHome, refreshCredentials, waterServerMessage, waterQuotaExhausted,
 get state() { return {...state}; }, get cred() { return {...cred}; }
 };
${tail}`);
let harness = fs.readFileSync(path.join(__dirname,'test-farm.cjs'),'utf8').split('(async () => {')[0];
harness = harness.replace(/^const source = .+$/m,'const source = globalThis.instrumented;');
harness = harness.replace("elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }",
 "elapseTimers() { for (const [id,{fn}] of [...timers]) { if (timers.has(id)) { timers.delete(id); fn(); } } }");
harness = harness.replace("  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');",`  if (opts.clock) {
 const NativeDate = Date;
 context.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [opts.clock.now])); }
  static now() { return opts.clock.now; }
 };
 }
  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');`);
const sandbox = {require,__dirname,EventTarget,Event,URL,setImmediate,instrumented};
vm.runInNewContext(harness+'\nglobalThis.helpers={setup,success};',sandbox);
const {setup,success} = sandbox.helpers;
const KEY = 'qfp_water_exhausted_v1';
const ok = data=>({success:true,code:'OK',data});
const reply=(url,data)=>({ok:true,status:200,url,json:async()=>data});
const home=left=>({userInfo:{inviteCode:'FAKE_INVITE'},gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:left}},
 activityData:{tomorrowGift:{todayReceived:true,pointAmount:1000}}});
async function flush(n=6){for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));}
async function settle(t,promise,steps=50){let done=false,val,err;
 Promise.resolve(promise).then(v=>{done=true;val=v;},e=>{done=true;err=e;});
 for(let i=0;i<steps&&!done;i++){await flush();if(!done)t.page.elapseTimers();await flush();}
 assert.equal(done,true,'offline flow must finish, not silently exit on a fake-timer hang');if(err)throw err;return val;
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
function fixture(opts={}){
 const storage=opts.storage||new Map();const clock=opts.clock||{now:Date.UTC(2026,0,10,12)};
 const page=setup(false,{storage,clock});
 page.window.ucapi={invoke(name,args){
  if(opts.bridge){const r=opts.bridge(name,args);if(r!==undefined)return r;}
  if(name==='biz.ucparams')return{ut:'FAKE_UT%2F1'};
  if(name==='spam.sign')return{output_text:'FAKE_SIG'};
  if(name==='security.miniwua')return{output:{'x-umt':'FAKE_U','x-mini-wua':'FAKE_M'}};
  throw Error('Unexpected mocked bridge '+name);
 }};
 page.xhr(success([]),{url:'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_A&appId=quark_baba_farm_task'});
 page.setNativeAccount(opts.native||{kps_wg:'FAKE_A',uId:'A'});
 const ui=page.mount(),api=page.window.__quota_test,calls=[],posts=[];let waters=0,homes=0;
 page.setProtocolRouter((url,params)=>{
  const u=new URL(url),body=params.body?JSON.parse(params.body):null;
  const c={path:u.pathname,method:params.method,body};calls.push(c);if(c.method==='POST')posts.push(c);
  if(opts.route){const r=opts.route(c,url);if(r!==undefined)return r;}
  if(c.path==='/home') { homes++;return reply(url,ok(home(opts.homeLeft===undefined?200:opts.homeLeft))); }
  if(c.path==='/watering') { waters++;return reply(url,opts.failure||packet); }
  if(c.path==='/task/queryTaskList')return reply(url,success([]));
  if(c.path==='/task/querySignIn')return reply(url,ok({todayCompleted:true}));
  throw Error('Unexpected offline endpoint '+c.path);
 });
 return{page,ui,api,storage,clock,calls,posts,get waters(){return waters;},get homes(){return homes;}};
}
async function water(t,want=3){t.ui.panel.children[5].children[0].value=String(want);await settle(t,t.api.runWatering());}
let passed=0;
async function check(name,fn){let timer;try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('hung '+name)),5000);})]);}
 finally{clearTimeout(timer);}passed++;console.log('PASS: '+name);}
(async()=>{
 await check('真包HTTP200但success=false且无data：立即停，只发一条，原msg显示，未计成功或消耗',async()=>{
  assert.equal(packet.success,false);assert.equal(packet.code,'WateringTimeLimitError');assert.equal('data' in packet,false);
  const t=fixture();await water(t);
  assert.equal(t.posts.length,1);assert.equal(t.api.state.waterLeft,0);assert.equal(t.api.state.waterLeftEstimated,false);
  assert.equal(t.api.state.todayWatered,null);assert.match(t.ui.panel.children[6].textContent,/已施肥 0 次，消耗 0/);
  assert.ok(t.ui.panel.children[6].textContent.includes(packet.msg));assert.ok(t.api.waterQuotaExhausted());
  assert.doesNotMatch(t.ui.stats.textContent,/今日施肥次数：200/);
 });
 await check('已经被服务端确认耗尽：同账号再次点击不发送第二条POST',async()=>{
  const t=fixture();await water(t);await water(t,200);assert.equal(t.posts.length,1);
  assert.match(t.ui.panel.children[6].textContent,/今日剩余 0 次，未提交/);
 });
 await check('耗尽后旧home仍返回200：不能把权威0恢复成有额度',async()=>{
  const t=fixture({homeLeft:200});await water(t);assert.equal(t.homes,3);assert.equal(t.api.state.waterLeft,0);
  t.api.applyHome(home(99));assert.equal(t.api.state.waterLeft,0);await water(t);assert.equal(t.posts.length,1);
 });
 await check('耗尽后最后home回查失败：保持0且不是估算',async()=>{
  let n=0;const t=fixture({route(c,u){if(c.path==='/home')return reply(u,++n<=2?ok(home(200)):{success:false,code:'READ_ERROR'});}});
  await water(t);assert.equal(t.posts.length,1);assert.equal(t.api.state.waterLeft,0);assert.equal(t.api.state.waterLeftEstimated,false);
 });
 await check('先成功1次后真实耗尽拒绝：成功统计1次、消耗600，拒绝不计成功',async()=>{
  let n=0;const t=fixture({route(c,u){if(c.path==='/watering')return reply(u,++n===1?ok({leftHappyPoint:99400,currentCost:600,statistics:{dailyAppWateringCount:1}}):packet);}});
  await water(t,3);assert.equal(t.posts.length,2);assert.match(t.ui.panel.children[6].textContent,/已施肥 1 次，消耗 600/);
  assert.equal(t.api.state.todayWatered,1);assert.equal(t.api.state.waterLeft,0);
 });
 await check('msg优先于message：展示真实msg而不是旧字段',async()=>{
  const t=fixture({failure:{...packet,message:'WRONG_MESSAGE_MARKER'}});await water(t);
  assert.ok(t.ui.panel.children[6].textContent.includes(packet.msg));assert.doesNotMatch(t.ui.panel.children[6].textContent,/WRONG_MESSAGE_MARKER/);
 });
 await check('旧响应仅有message：兼容回退并停止',async()=>{
  const t=fixture({failure:{success:false,code:'WateringTimeLimitError',message:'LEGACY_MESSAGE_MARKER'}});await water(t);
  assert.match(t.ui.panel.children[6].textContent,/LEGACY_MESSAGE_MARKER/);assert.equal(t.api.state.waterLeft,0);
 });
 await check('msg不是字符串：不显示object，回退到message',async()=>{
  const t=fixture({failure:{...packet,msg:{unsafe:'object'},message:'VALID_MESSAGE_MARKER'}});await water(t);
  assert.match(t.ui.panel.children[6].textContent,/VALID_MESSAGE_MARKER/);assert.doesNotMatch(t.ui.panel.children[6].textContent,/\[object Object\]/);
 });
 await check('msg为空：回退message',async()=>{
  const t=fixture({failure:{...packet,msg:'  ',message:'NONEMPTY_FALLBACK'}});await water(t);
  assert.match(t.ui.panel.children[6].textContent,/NONEMPTY_FALLBACK/);
 });
 for(const code of ['TIMEOUT','FLOW_CONTROL','FAIL_SYS_TRAFFIC_LIMIT']){
  await check(code+'不是耗尽：保留home余量，但未知或限流结果不能立即重发',async()=>{
   const t=fixture({homeLeft:12,failure:{success:false,code,msg:packet.msg}});await water(t);
   assert.equal(t.posts.length,1);assert.equal(t.api.state.waterLeft,12);assert.equal(t.api.waterQuotaExhausted(),false);
   await water(t);assert.equal(t.posts.length,1);
  });
 }
 await check('肥料不足msg正确显示，但不认成当天次数耗尽',async()=>{
  const t=fixture({homeLeft:12,failure:{success:false,code:'UserFuqiNotEnoughError',msg:'当前肥料不足'}});await water(t);
  assert.match(t.ui.panel.children[6].textContent,/当前肥料不足/);assert.equal(t.api.state.waterLeft,12);assert.equal(t.api.waterQuotaExhausted(),false);
 });
 await check('原页面当前账号收到相同拒绝：也同步为0并停止',async()=>{
  const t=fixture();await t.api.refreshCredentials('test',true);
  t.page.xhr(packet,{url:'https://farm-server.quark.cn/watering?kps=FAKE_A'});
  assert.equal(t.api.state.waterLeft,0);assert.equal(t.api.state.waterLeftEstimated,false);
  assert.ok(t.ui.panel.children[6].textContent.includes(packet.msg));await water(t);assert.equal(t.posts.length,0);
 });
 await check('旧账号晚到耗尽拒绝：不污染新账号额度',async()=>{
  const t=fixture();await t.api.refreshCredentials('A',true);
  const request=t.page.beginXhr('https://farm-server.quark.cn/watering?kps=FAKE_A');
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await t.api.refreshCredentials('B',true);t.api.applyHome(home(9));
  request.respond(packet);assert.equal(t.api.state.waterLeft,9);assert.equal(t.api.waterQuotaExhausted(),false);
 });
 await check('等待miniwua期间原页面确认耗尽：尚未发出的POST必须被阻止',async()=>{
  const gate=deferred();let waiting=false;
  const t=fixture({bridge(name){if(name==='security.miniwua'){waiting=true;return gate.promise;}}});
  const pending=t.api.runWatering();await flush(12);assert.equal(waiting,true);assert.equal(t.posts.length,0);
  t.page.xhr(packet,{url:'https://farm-server.quark.cn/watering?kps=FAKE_A'});
  gate.resolve({output:{'x-umt':'FAKE_U'}});await settle(t,pending);assert.equal(t.posts.length,0);assert.equal(t.api.state.waterLeft,0);
 });
 await check('A耗尽不阻止B：切号后B仍可正常施肥',async()=>{
  const t=fixture({route(c,u){if(c.path==='/watering'&&c.body.kps==='FAKE_B')return reply(u,ok({currentCost:600,leftHappyPoint:99400,statistics:{dailyAppWateringCount:1}}));}});
  await water(t);t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await water(t,1);
  assert.equal(t.posts.length,2);assert.equal(t.posts[1].body.kps,'FAKE_B');assert.equal(t.api.waterQuotaExhausted(),false);
 });
 await check('A→B→A：当天A的确认耗尽仍有效，不再次试探A',async()=>{
  const t=fixture({route(c,u){if(c.path==='/watering'&&c.body.kps==='FAKE_B')return reply(u,ok({currentCost:600,leftHappyPoint:99400}));}});
  await water(t);t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await water(t,1);
  t.page.setNativeAccount({kps_wg:'FAKE_A',uId:'A'});await water(t);assert.equal(t.posts.length,2);assert.equal(t.api.waterQuotaExhausted(),true);
 });
 await check('同号页面重载后保留当天耗尽标记，不持久化kps原值',async()=>{
  const storage=new Map(),first=fixture({storage});await water(first);assert.ok(storage.has(KEY));
  assert.equal(storage.get(KEY).includes('FAKE_A'),false);
  const second=fixture({storage});await water(second);assert.equal(second.posts.length,0);assert.equal(second.api.state.waterLeft,0);
 });
 await check('下一天不沿用昨天耗尽：用新的home额度正常施肥',async()=>{
  const clock={now:Date.UTC(2026,0,10,12)},t=fixture({clock,route(c,u){
   if(c.path==='/watering'&&clock.now>=Date.UTC(2026,0,11,12))return reply(u,ok({currentCost:600,leftHappyPoint:99400}));
  }});
  await water(t);clock.now+=86400000;await water(t,1);assert.equal(t.posts.length,2);assert.equal(t.api.waterQuotaExhausted(),false);
 });
 await check('损坏的本地标记不崩溃，按真实响应重新确认',async()=>{
  const t=fixture({storage:new Map([[KEY,'INVALID_JSON']])});await water(t);assert.equal(t.posts.length,1);assert.equal(t.api.waterQuotaExhausted(),true);
 });
 assert.equal(passed,21,'all captured-packet regressions must execute');
 console.log('WATER_LIMIT_PACKET_OK checks='+passed+' live_network=0');
})().catch(e=>{console.error(e);process.exitCode=1;});
