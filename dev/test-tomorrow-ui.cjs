'use strict';
// 0.1.74: captured claimed state, safe duplicate suppression, and an always-visible mode row.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const claimedPacket=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/tomorrow-gift-received.json'),'utf8'));
const rejectedPacket=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/tomorrow-gift-not-begin.json'),'utf8'));
const source=fs.readFileSync(path.join(__dirname,'farm.js'),'utf8');
const tail="  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(source.split(tail).length,2);
const tested=source.replace(tail,`  window.__gift_ui_test={claimTomorrowGift,refreshCredentials,applyHome,draw,
 tomorrowAlreadyClaimed,get state(){return {...state};},get cred(){return {...cred};}};
${tail}`);
let harness=fs.readFileSync(path.join(__dirname,'test-farm.cjs'),'utf8').split('(async () => {')[0];
harness=harness.replace(/^const source = .+$/m,'const source=globalThis.testedSource;');
harness=harness.replace("elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }",
 "elapseTimers() { for(const [id,{fn}] of [...timers])if(timers.has(id)){timers.delete(id);fn();} }");
harness=harness.replace("  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');",`  const NativeDate=Date;
 context.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:[opts.clock.now]));}static now(){return opts.clock.now;}};
 if(opts.initial)window.__INITIAL_PROPS__={initialProps:{initialData:{homeData:opts.initial}}};
  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');`);
const sandbox={require,__dirname,EventTarget,Event,URL,setImmediate,testedSource:tested};
vm.runInNewContext(harness+'\nglobalThis.helpers={setup,success,trustedClick};',sandbox);
const{setup,success,trustedClick}=sandbox.helpers;
const ok=data=>({success:true,code:'OK',data}),reply=(url,data)=>({ok:true,status:200,url,json:async()=>data});
const available=()=>({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},
 activityData:{tomorrowGift:{status:'CAN_RECEIVE',todayReceived:false,pointAmount:1400}}});
function clone(v){return JSON.parse(JSON.stringify(v));}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
async function flush(n=8){for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));}
async function settle(t,p,max=30){let done=false,value,error;Promise.resolve(p).then(v=>{done=true;value=v;},e=>{done=true;error=e;});
 for(let i=0;i<max&&!done;i++){await flush();if(!done)t.page.elapseTimers();await flush();}
 assert.equal(done,true,'offline flow must finish');if(error)throw error;return value;
}
function fixture(opts={}){
 const clock=opts.clock||{now:Date.UTC(2026,0,10,12)},storage=opts.storage||new Map();
 const page=setup(false,{clock,storage,initial:opts.initial});
 page.window.ucapi={invoke(name){if(name==='biz.ucparams')return{ut:'FAKE_UT%2F1'};if(name==='spam.sign')return{output_text:'FAKE_SIG'};throw Error('unexpected mocked bridge '+name);}};
 page.xhr(success([]),{url:'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_A&appId=quark_baba_farm_task'});
 page.setNativeAccount(opts.native||{kps_wg:'FAKE_A',uId:'A'});
 const ui=page.mount(),api=page.window.__gift_ui_test,calls=[],posts=[];let signed=true;
 page.setProtocolRouter((url,params)=>{
  const u=new URL(url),body=params.body?JSON.parse(params.body):null;
  const c={path:u.pathname,method:params.method,body};calls.push(c);if(c.method==='POST')posts.push(c);
  if(opts.route){const r=opts.route(c,url);if(r!==undefined)return r;}
  if(c.path==='/home')return reply(url,ok(opts.home||available()));
  if(c.path==='/task/queryTaskList')return reply(url,success([]));
  if(c.path==='/task/querySignIn')return reply(url,ok({todayCompleted:signed}));
  if(c.path==='/task/drawCustomTaskAward')return reply(url,ok({pointAmount:1400}));
  throw Error('unexpected offline endpoint '+c.path);
 });
 return{page,ui,api,clock,storage,calls,posts,tmr:ui.panel.children[3].children[2],gift:ui.panel.children[3].children[1],mode:ui.panel.children[1].children[4]};
}
async function ready(t,home=available()){await t.api.refreshCredentials('test',true);t.api.applyHome(home);t.api.draw();}
let passed=0;
async function check(name,fn){let timer;try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('hung '+name)),5000);})]);}
 finally{clearTimeout(timer);}passed++;console.log('PASS: '+name);}
(async()=>{
 await check('ProxyPin已领取字段true：明日按钮立即灰掉，施肥礼包仍可单独点',async()=>{
  assert.equal(claimedPacket.data.activityData.tomorrowGift.todayReceived,true);
  assert.equal(claimedPacket.data.activityData.tomorrowGift.status,'ADVANCE_NOTICE');
  const t=fixture();await ready(t,claimedPacket.data);assert.equal(t.tmr.disabled,true);assert.equal(t.gift.disabled,false);
  assert.match(t.ui.stats.textContent,/明日礼包金额：15600（今日已领）/);
 });
 await check('明日按钮已禁用：真实可信click也不提交或请求签名',async()=>{
  const t=fixture();await ready(t,claimedPacket.data);await flush();const count=t.calls.length;trustedClick(t.tmr);await flush();
  assert.equal(t.posts.length,0);assert.equal(t.calls.length,count);
 });
 await check('绕过UI直接调用领取：最新home已领也只GET、不POST',async()=>{
  const t=fixture({home:claimedPacket.data});const c=await t.api.refreshCredentials('test',true);
  assert.equal(await t.api.claimTomorrowGift(c),0);assert.equal(t.posts.length,0);assert.equal(t.tmr.disabled,true);
  assert.equal(t.calls.filter(x=>x.path==='/home').length,2);
 });
 await check('SSR初始快照已领：不必先打开原农场任务列表，按钮已灰',async()=>{
  const t=fixture({initial:claimedPacket.data,home:claimedPacket.data});await flush();assert.equal(t.tmr.disabled,true);assert.equal(t.posts.length,0);
 });
 await check('初始快照是旧已领、权威home今日未领：可重新启用，不把SSR当永久锁',async()=>{
  const t=fixture({initial:claimedPacket.data});await ready(t,available());assert.equal(t.tmr.disabled,false);
  assert.match(t.ui.stats.textContent,/今日未领/);
 });
 await check('当前未领取：按钮可点击，只领取TOMORROW_GIFT一次，成功后禁用',async()=>{
  const t=fixture();await ready(t);trustedClick(t.tmr);await flush(18);
  assert.equal(t.posts.length,1);assert.equal(t.posts[0].body.taskType,'TOMORROW_GIFT');assert.equal(t.tmr.disabled,true);
  assert.match(t.ui.stats.textContent,/今日已领/);
 });
 await check('本页已成功领取后重复点击：无第二条POST',async()=>{
  const t=fixture();await ready(t);trustedClick(t.tmr);await flush(18);trustedClick(t.tmr);await flush();assert.equal(t.posts.length,1);
 });
 await check('成功领取后旧home=false晚到：不能撤销当天已领证明',async()=>{
  const t=fixture();const c=await t.api.refreshCredentials('test',true);await t.api.claimTomorrowGift(c);
  t.api.applyHome(available());t.api.draw();assert.equal(t.tmr.disabled,true);assert.equal(t.api.state.tmrReceived,true);
  assert.equal(await t.api.claimTomorrowGift(c),0);assert.equal(t.posts.length,1);
 });
 await check('真实NOT_BEGIN本身不是已领取证明：首页仍false，不标今日已领',async()=>{
  const t=fixture({route(c,u){if(c.path==='/task/drawCustomTaskAward')return reply(u,rejectedPacket);}});await ready(t);
  trustedClick(t.tmr);await flush(18);assert.equal(t.posts.length,1);assert.equal(t.tmr.disabled,false);
  assert.equal(t.api.state.tmrReceived,false);assert.match(t.ui.panel.children[4].textContent,/NOT_BEGIN/);
 });
 await check('前置false之后POST拒绝，回查已领true：按钮同步禁用，不自动重试',async()=>{
  let reads=0;const t=fixture({route(c,u){
   if(c.path==='/home')return reply(u,ok(++reads<=2?available():claimedPacket.data));
   if(c.path==='/task/drawCustomTaskAward')return reply(u,rejectedPacket);
  }});
  const c=await t.api.refreshCredentials('test',true);await assert.rejects(t.api.claimTomorrowGift(c));t.api.draw();
  assert.equal(t.posts.length,1);assert.equal(t.tmr.disabled,true);assert.equal(t.api.state.tmrReceived,true);
 });
 await check('首页缺todayReceived字段：不能盲目POST或标已领',async()=>{
  const h=available();delete h.activityData.tomorrowGift.todayReceived;
  const t=fixture({home:h});const c=await t.api.refreshCredentials('test',true);
  await assert.rejects(t.api.claimTomorrowGift(c),/领取状态未确认/);assert.equal(t.posts.length,0);
 });
 await check('todayReceived字符串不当成布尔true：拒绝未知领取状态',async()=>{
  const h=available();h.activityData.tomorrowGift.todayReceived='true';const t=fixture({home:h});const c=await t.api.refreshCredentials('test',true);
  await assert.rejects(t.api.claimTomorrowGift(c),/领取状态未确认/);assert.equal(t.posts.length,0);assert.notEqual(t.api.state.tmrReceived,true);
 });
 await check('权威首页查询失败：不能回退陈旧按钮状态发POST',async()=>{
  const t=fixture({route(c,u){if(c.path==='/home')return reply(u,{success:false,code:'READ_ERROR'});}});
  const c=await t.api.refreshCredentials('test',true);await assert.rejects(t.api.claimTomorrowGift(c));assert.equal(t.posts.length,0);
 });
 await check('最新homeData嵌套形式同样识别已领',async()=>{
  const t=fixture({route(c,u){if(c.path==='/home')return reply(u,ok({homeData:claimedPacket.data}));}});
  const c=await t.api.refreshCredentials('test',true);assert.equal(await t.api.claimTomorrowGift(c),0);assert.equal(t.tmr.disabled,true);
 });
 await check('领取查询期间按钮busy灰掉，第二次点不重入',async()=>{
  const gate=deferred();const t=fixture({route(c,u){if(c.path==='/home')return reply(u,gate.promise);}});await ready(t);
  trustedClick(t.tmr);await flush();assert.equal(t.tmr.disabled,true);trustedClick(t.tmr);gate.resolve(ok(available()));await flush(18);
  assert.equal(t.posts.length,1);assert.equal(t.tmr.disabled,true);
 });
 await check('跨本地日期：昨日已领按钮不会永远灰，新的未领状态恢复',async()=>{
  const t=fixture();await ready(t,claimedPacket.data);assert.equal(t.tmr.disabled,true);
  t.clock.now+=86400000;t.api.applyHome(available());t.api.draw();assert.equal(t.tmr.disabled,false);assert.equal(t.api.state.tmrReceived,false);
 });
 await check('A已领取切B未领取：B按钮可以领取，不继承A已领状态',async()=>{
  const t=fixture();await ready(t,claimedPacket.data);assert.equal(t.tmr.disabled,true);
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await t.api.refreshCredentials('B',true);t.api.applyHome(available());t.api.draw();
  assert.equal(t.tmr.disabled,false);trustedClick(t.tmr);await flush(18);assert.equal(t.posts.length,1);assert.equal(t.posts[0].body.kps,'FAKE_B');
 });
 await check('旧A的home已领回包晚到：不把B未领按钮灰掉',async()=>{
  const t=fixture();await ready(t);const req=t.page.beginXhr('https://farm-server.quark.cn/home?kps=FAKE_A');
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await t.api.refreshCredentials('B',true);t.api.applyHome(available());t.api.draw();
  req.respond(claimedPacket);assert.equal(t.tmr.disabled,false);assert.equal(t.api.state.tmrReceived,false);
 });
 await check('home查询进行中切号：旧领取流程退出，绝不发旧号POST',async()=>{
  const gate=deferred(),t=fixture({route(c,u){if(c.path==='/home')return reply(u,gate.promise);}});
  const c=await t.api.refreshCredentials('A',true);const pending=t.api.claimTomorrowGift(c);await flush();
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await t.api.refreshCredentials('B',true);t.api.applyHome(available());
  gate.resolve(ok(available()));await assert.rejects(pending);assert.equal(t.posts.length,0);
 });
 await check('自动模式开关保留原index4但独占一行排在全自动之前，显示当前版本',async()=>{
  const t=fixture();await flush();assert.equal(t.ui.panel.children[1].children.length,5);
  assert.match(t.mode.textContent,/进农场自动：关.*v0\.1\.167/);assert.equal(t.mode.className,'entry-mode');
  assert.match(t.mode.style.cssText,/order:-1/);assert.match(t.mode.style.cssText,/flex:0 0 100%/);assert.match(t.mode.style.cssText,/width:100%/);
  assert.equal(t.ui.panel.children[3].children.length,3);assert.equal(t.ui.panel.children[5].children[0].value,'200');
 });
 await check('已领禁用与进农场自动开关互不影响：仍可改持久模式',async()=>{
  const t=fixture();await ready(t,claimedPacket.data);trustedClick(t.mode);assert.equal(t.storage.get('qfp_entry_auto_enabled_v1'),'1');
  assert.equal(t.tmr.disabled,true);assert.match(t.mode.textContent,/进农场自动：开/);
  trustedClick(t.mode);assert.equal(t.storage.get('qfp_entry_auto_enabled_v1'),'0');
 });
 assert.equal(passed,21,'all tomorrow/UI cases must finish');
 console.log('TOMORROW_UI_OK checks='+passed+' claimed_disabled=true versioned_mode_row=true live_network=0');
})().catch(e=>{console.error(e);process.exitCode=1;});
