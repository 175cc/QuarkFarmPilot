'use strict';
// 0.1.70: early exit, accurate remaining count, one-shot real page reload and result transfer.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, 'farm.js'), 'utf8');
const tail = "  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(source.split(tail).length, 2);
const exposed = source.replace(tail, `  window.__finish_test = {
 pilotNothingLeft, runPilot, stopPilot, refreshCredentials, applyHome,
 scheduleFarmRefresh, refreshFarmPage, restorePilotFinish, resumeFarmRefresh, cancelFarmRefresh,
 get state() { return {...state}; }, get cred() { return {...cred}; },
 get pending() { return !!farmRefreshPending; }, get pilotBusy() { return pilotBusy; }
 };
${tail}`);
let harness = fs.readFileSync(path.join(__dirname, 'test-farm.cjs'), 'utf8').split('(async () => {')[0];
harness = harness.replace(/^const source = .+$/m, 'const source = globalThis.sourceUnderTest;');
harness = harness.replace("elapseTimers() { for (const {fn} of [...timers.values()]) fn(); timers.clear(); }",
 "elapseTimers() { for (const [id,{fn}] of [...timers]) { if (timers.has(id)) { timers.delete(id); fn(); } } }");
harness = harness.replace("  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');", `  if (opts.session) context.sessionStorage = {
 getItem: k => opts.session.get(k) ?? null, setItem: (k,v) => opts.session.set(k,String(v)), removeItem: k => opts.session.delete(k)
 };
 if (opts.reload) context.location.reload = opts.reload;
  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');`);
const sandbox = {require, __dirname, EventTarget, Event, URL, setImmediate, sourceUnderTest: exposed};
vm.runInNewContext(harness + '\nglobalThis.helpers={setup,success,trustedClick};', sandbox);
const {setup,success}=sandbox.helpers;
const ok=d=>({success:true,code:'OK',data:d}), bad=c=>({success:false,code:c,data:{}});
const reply=(url,payload)=>({ok:true,status:200,url,json:async()=>payload});
const KEY='qfp_pilot_finish_v1';
async function flush(n=6){for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
function home(left=100, gift=true){return {
 gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,...(left===null?{}:{wateringLeftTimes:left})}},
 activityData: gift===null?{}:{tomorrowGift:{todayReceived:gift,pointAmount:1000}}
};}
const video=(state=7,progress=10)=>({id:1001,name:'video',event:'quark_motivational_video',state,progress:1,target:1,
 dayTimes:{progress,target:10},rewardItems:[{amount:100}]});
const game=(state=2)=>({id:2001,name:'game',event:'baba_3rd_trigger_event',state,progress:state===2?1:0,target:1,rewardItems:[{amount:100}]});
function fixture(opts={}){
 const session=opts.session||new Map();let reloads=0;
 const page=setup(false,{session,storage:new Map(),reload:opts.noReload?undefined:()=>{reloads++;}});
 page.window.ucapi={invoke(name){
  if(name==='biz.ucparams')return{ut:'FAKE_UT%2F1'};
  if(name==='spam.sign')return{output_text:'FAKE_SIG'};
  if(name==='security.miniwua')return{output:{'x-umt':'FAKE_U','x-mini-wua':'FAKE_M'}};
  throw Error('Unexpected mocked bridge '+name);
 }};
 page.xhr(success([]),{url:'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
 if(opts.native)page.setNativeAccount(opts.native);
 const ui=page.mount(),calls=[],posts=[];
 const api=page.window.__finish_test;
 page.setProtocolRouter((url,params)=>{
  const u=new URL(url),body=params.body?JSON.parse(params.body):null;
  const c={path:u.pathname,method:params.method,body};calls.push(c);if(c.method==='POST')posts.push(c);
  if(opts.route){const r=opts.route(c,url);if(r!==undefined)return r;}
  if(c.path==='/home')return reply(url,ok(opts.home||home()));
  if(c.path==='/task/queryTaskList')return reply(url,success(opts.rows||[video(),game()]));
  if(c.path==='/task/querySignIn')return reply(url,ok({todayCompleted:opts.signed===undefined?true:opts.signed}));
  throw Error('Unconfigured offline endpoint '+c.path);
 });
 return {page,ui,api,calls,posts,session,get reloads(){return reloads;}};
}
async function settle(t,promise,max=100){
 let done=false,val,err;Promise.resolve(promise).then(v=>{done=true;val=v;},e=>{done=true;err=e;});
 for(let i=0;i<max&&!done;i++){await flush();if(!done)t.page.elapseTimers();await flush();}
 assert.equal(done,true,'offline flow must finish; no silent fake-timer hang');if(err)throw err;return val;
}
async function timers(t,n=5){for(let i=0;i<n;i++){await flush();t.page.elapseTimers();await flush();}}
let passed=0;
async function check(name,fn){let timer;try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('hung '+name)),5000);})]);}
 finally{clearTimeout(timer);}passed++;console.log('PASS: '+name);}
async function idleCheck(opts){const t=fixture(opts);const c=await t.api.refreshCredentials('test',true);return{t,result:await t.api.pilotNothingLeft(c)};}
(async()=>{
 await check('全自动阶段均完成：余额充足且剩余100次施肥也能提前收工',async()=>{
  const {t,result}=await idleCheck({home:home(100,true)});assert.equal(result,true);assert.equal(t.posts.length,0);
 });
 await check('已完成状态下零肥料同样提前收工',async()=>{
  const h=home(0,true);h.gameInfo.accountInfo.happyPoint=0;
  assert.equal((await idleCheck({home:h})).result,true);
 });
 await check('视频尚有每日次数：不能提前收工',async()=>{assert.equal((await idleCheck({rows:[video(0,3),game()]})).result,false);});
 await check('游戏尚未完成：不能提前收工',async()=>{assert.equal((await idleCheck({rows:[video(),game(0)]})).result,false);});
 await check('未签到：不能提前收工',async()=>{assert.equal((await idleCheck({signed:false})).result,false);});
 await check('明日礼包未领：不能提前收工',async()=>{assert.equal((await idleCheck({home:home(100,false)})).result,false);});
 await check('明日礼包状态缺失：未知，不当成已完成',async()=>{assert.equal((await idleCheck({home:home(100,null)})).result,null);});
 await check('签到返回没有明确布尔值：未知，不当成已完成',async()=>{assert.equal((await idleCheck({signed:null})).result,null);});
 await check('任务前置GET被拒：未知，不提前收工',async()=>{
  const {result}=await idleCheck({route(c,u){if(c.path==='/task/queryTaskList')return reply(u,bad('READ_ERROR'));}});assert.equal(result,null);
 });
 await check('自动支持任务返回未知state：不能误报完成',async()=>{assert.equal((await idleCheck({rows:[game(9)]})).result,null);});
 await check('页面在后台：不发判断请求',async()=>{
  const t=fixture();const c=await t.api.refreshCredentials('test',true);await flush();
  const base=t.calls.length;t.page.document.hidden=true;
  assert.equal(await t.api.pilotNothingLeft(c),null);assert.equal(t.calls.length,base);
 });
 await check('已完成第1轮后提前收工：显示完成1轮，不跑满3轮，也不施肥',async()=>{
  const t=fixture();await settle(t,t.api.runPilot());
  assert.match(t.ui.panel.children[2].textContent,/提前收工/);assert.match(t.ui.panel.children[2].textContent,/完成 1 轮/);
  assert.equal(t.posts.length,0);assert.match(t.ui.panel.children[1].children[2].textContent,/关/);
 });
 await check('提前收工后真实reload一次，不仅更新助手面板',async()=>{
  const t=fixture();await settle(t,t.api.runPilot());await timers(t);
  assert.equal(t.reloads,1);assert.equal(t.api.pending,false);assert.ok(t.session.has(KEY));
  await timers(t,4);assert.equal(t.reloads,1);
 });
 await check('明日礼包状态未知：立即中止，不继续3轮或正常reload',async()=>{
  const t=fixture({rows:[],home:home(100,null)});await settle(t,t.api.runPilot());await timers(t);
  assert.match(t.ui.panel.children[2].textContent,/明日礼包状态未知/);
  assert.doesNotMatch(t.ui.panel.children[2].textContent,/完成 3 轮/);
  assert.equal(t.reloads,0);assert.equal(t.posts.length,0);
 });
 await check('用户停止全自动：不刷新掉停止结果',async()=>{
  const t=fixture();const pending=t.api.runPilot();await flush(10);t.api.stopPilot();await settle(t,pending);await timers(t);
  assert.equal(t.reloads,0);assert.equal(t.session.has(KEY),false);assert.match(t.ui.panel.children[2].textContent,/停止/);
 });
 await check('凭证获取失败：不自动reload',async()=>{
  const t=fixture({native:new Error('native offline')});await settle(t,t.api.runPilot());await timers(t);assert.equal(t.reloads,0);
 });
 await check('结束后的刷新若页面切到后台：等返回前台再执行一次',async()=>{
  const t=fixture();const c=await t.api.refreshCredentials('test',true);t.api.scheduleFarmRefresh(c);
  t.page.document.hidden=true;await timers(t);assert.equal(t.reloads,0);assert.equal(t.api.pending,true);
  t.page.document.hidden=false;t.page.document.dispatchEvent(new Event('visibilitychange'));await timers(t);
  assert.equal(t.reloads,1);await timers(t);assert.equal(t.reloads,1);
 });
 await check('待刷新期间切号：不对新账号执行旧完成刷新',async()=>{
  const t=fixture({native:{kps_wg:'FAKE_A',uId:'A'}});t.api.scheduleFarmRefresh(await t.api.refreshCredentials('A',true));
  t.page.setNativeAccount({kps_wg:'FAKE_B',uId:'B'});await timers(t);assert.equal(t.reloads,0);assert.equal(t.api.pending,false);
 });
 await check('刷新前原生凭证失败：跳过reload并保留错误原因',async()=>{
  const t=fixture();t.api.scheduleFarmRefresh(await t.api.refreshCredentials('test',true));t.page.setNativeAccount(new Error('native fail'));
  await timers(t);assert.equal(t.reloads,0);assert.match(t.ui.panel.children[2].textContent,/刷新未执行/);
 });
 await check('没有reload接口时：不崩溃、不循环刷新',async()=>{
  const t=fixture({noReload:true});t.api.scheduleFarmRefresh(await t.api.refreshCredentials('test',true));await timers(t);
  assert.equal(t.api.pending,false);assert.equal(t.reloads,0);
 });
 await check('刷新后完成结果一-shot恢复，同账号恢复面板与防熄屏，不重跑业务',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:fixture-user',at:Date.now(),result:'DONE_RESULT_MARKER',open:true,keep:true})]]);
  const t=fixture({session});await flush(16);
  assert.equal(session.has(KEY),false);assert.equal(t.ui.panel.hidden,false);
  assert.match(t.ui.panel.children[2].textContent,/DONE_RESULT_MARKER/);assert.match(t.ui.panel.children[1].children[2].textContent,/开/);
  assert.equal(t.posts.length,0);assert.ok(t.calls.some(c=>c.path==='/home'));
  await t.api.restorePilotFinish();assert.equal(t.posts.length,0);
 });
 await check('跨账号完成结果不恢复到新号',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:A',at:Date.now(),result:'WRONG_OWNER_MARKER',open:true,keep:true})]]);
  const t=fixture({session,native:{kps_wg:'FAKE_B',uId:'B'}});await flush(14);
  assert.doesNotMatch(t.ui.panel.children[2].textContent,/WRONG_OWNER_MARKER/);assert.equal(t.ui.panel.hidden,false);
 });
 await check('过期的完成结果不恢复',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:fixture-user',at:Date.now()-121000,result:'EXPIRED_MARKER',open:true})]]);
  const t=fixture({session});await flush();assert.doesNotMatch(t.ui.panel.children[2].textContent,/EXPIRED_MARKER/);assert.equal(t.posts.length,0);
 });
 assert.equal(passed,23,'all new cases must finish');
 console.log('FINALIZE_OK checks='+passed+' live_network=0');
})().catch(e=>{console.error(e);process.exitCode=1;});
