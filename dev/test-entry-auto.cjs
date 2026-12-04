'use strict';
// Test production auto-entry with a precise simulated clock, not real timers or network requests.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'farm.js'),'utf8');
const tail="  mount();\n  return root ? 'QFP_READY' : 'QFP_WAIT';";
assert.equal(source.split(tail).length,2);
let exposed=source.replace(tail,`  window.__entry_test={
 initializeEntryPilot, entryPilotTick, setEntryAutoEnabled, runPilot, stopPilot, runSignProto, runProtocol, runAuto, runAll, runGift,
 get enabled(){return entryAutoEnabled;},
 get pending(){return entryPilotPending;},get started(){return entryPilotStarted;},
 get cancelled(){return entryPilotCancelled;},get preparing(){return pilotPreparing;},get busy(){return pilotBusy;}
 };
${tail}`);
const pilotBodyAnchor="  async function runPilotBody(token) {";
assert.equal(exposed.split(pilotBodyAnchor).length,2,"instrument actual root execution, not a stale function name");
exposed=exposed.replace(pilotBodyAnchor,pilotBodyAnchor+"\n    window.__pilotCalls=(window.__pilotCalls||0)+1;\n    window.__pilotAt=Date.now();");
let harness=fs.readFileSync(path.join(__dirname,'test-farm.cjs'),'utf8').split('(async () => {')[0];
harness=harness.replace(/^const source = .+$/m,'const source=globalThis.productionSource;');
const oldTimer="    setTimeout(fn, ms) { const id = ++timerId; if (!opts.autoEntry && fn.name === 'entryPilotTick') return id; timers.set(id, {fn, ms}); return id; },";
assert.equal(harness.split(oldTimer).length,2);
harness=harness.replace(oldTimer,"    setTimeout(fn,ms){const id=++timerId;timers.set(id,{fn,ms,at:opts.clock.now+ms});return id;},");
const evalLine="  assert.equal(vm.runInNewContext(source, context), 'QFP_WAIT');";
assert.equal(harness.split(evalLine).length,2);
harness=harness.replace(evalLine,`  const HostDate=Date;
 context.Date=class extends HostDate {
 constructor(...args){super(...(args.length?args:[opts.clock.now]));}static now(){return opts.clock.now;}
 };
 if(!opts.noSession)context.sessionStorage={getItem:k=>opts.session.get(k)??null,setItem:(k,v)=>opts.session.set(k,String(v)),removeItem:k=>opts.session.delete(k)};
 context.history={replaceState(_state,_title,url){context.location.href=new URL(url,context.location.href).href;}};
 if(opts.hash)context.location.hash=opts.hash;
 if(opts.notFarm)context.location.pathname='/not-the-farm';
 context.location.reload=()=>{opts.reloads.value++;};
 document.getElementById=id=>document.body?.children.find(n=>n.id===id)||null;
 const initialized=vm.runInNewContext(source,context);
 assert.equal(initialized,opts.notFarm?'QFP_SKIP':'QFP_WAIT');`);
const marker="    setNativeAccount(account) { nativeOverride = account; },";
assert.equal(harness.split(marker).length,2);
harness=harness.replace(marker,marker+`
    async advance(ms){
      const end=opts.clock.now+ms;
      await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
      let count=0;
      while(true){
        const due=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
        if(!due)break;
        assert.ok(++count<1000,'timer execution must be bounded');
        const [id,event]=due;timers.delete(id);opts.clock.now=Math.max(opts.clock.now,event.at);event.fn();
        for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));
      }
      opts.clock.now=end;
      for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));
    },
    reinject(){return vm.runInNewContext(source,context);},
    notify(){observerCallback([]);},
    get timerCount(){return timers.size;},
`);
const sandbox={require,__dirname,EventTarget,Event,URL,setImmediate,productionSource:exposed};
vm.runInNewContext(harness+'\nglobalThis.helpers={setup,success,trustedClick};',sandbox);
const{setup,success,trustedClick}=sandbox.helpers;
const START=Date.UTC(2026,0,10,12),KEY='qfp_entry_reload_once_v1',FINISH='qfp_pilot_finish_v1';
const ok=d=>({success:true,code:'OK',data:d});
const reply=(url,data)=>({ok:true,status:200,url,json:async()=>data});
async function flush(n=8){for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
function fixture(opts={}){
 const clock=opts.clock||{now:START},session=opts.session||new Map(),reloads={value:0};
 const storage=opts.storage||new Map([['qfp_entry_auto_enabled_v1','1']]);
 const page=setup(false,{autoEntry:true,clock,session,storage,reloads,noSession:opts.noSession,hash:opts.hash,notFarm:opts.notFarm});
 const bridge={invoke(name){
   if(name==='biz.ucparams')return{ut:'FAKE_UT%2F1'};
   if(name==='spam.sign')return{output_text:'FAKE_SIGNATURE'};
   if(name==='security.miniwua')return{output:{'x-umt':'FAKE_U','x-mini-wua':'FAKE_M'}};
   throw Error('Unconfigured offline bridge '+name);
 }};
 page.window.ucapi=bridge;
 if(opts.native)page.setNativeAccount(opts.native);
 const calls=[],posts=[];let signed=opts.signed===undefined?true:opts.signed;
 page.setProtocolRouter((url,params)=>{
   const u=new URL(url),body=params.body?JSON.parse(params.body):null;
   const c={path:u.pathname,method:params.method,body,at:clock.now};calls.push(c);if(c.method==='POST')posts.push(c);
   if(opts.route){const result=opts.route(c,url);if(result!==undefined)return result;}
   if(c.path==='/home')return reply(url,ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},activityData:{tomorrowGift:{todayReceived:true,pointAmount:1000}}}));
   if(c.path==='/task/queryTaskList')return reply(url,success([]));
   if(c.path==='/task/querySignIn')return reply(url,ok({todayCompleted:signed}));
   if(c.path==='/task/triggerSignIn'){signed=true;return reply(url,ok({prizes:[]}));}
   if(c.path==='/task/drawCustomTaskAward')return reply(url,ok({pointAmount:0}));
   throw Error('Unexpected offline endpoint '+c.path);
 });
 const t={page,clock,session,storage,calls,posts,bridge,
  get api(){return page.window.__entry_test;},get pilotCalls(){return page.window.__pilotCalls||0;},
  get pilotAt(){return page.window.__pilotAt;},get reloads(){return reloads.value;},ui:null};
 if(!opts.noMount&&!opts.notFarm)t.ui=page.mount();
 return t;
}
let passes=0;
async function check(name,fn){let timer;try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('hung '+name)),5000);})]);}
 finally{clearTimeout(timer);}passes++;console.log('PASS: '+name);}
(async()=>{
 await check('注入挂载后7999ms不执行，满8000ms无需点击直接开始全自动',async()=>{
  const t=fixture({signed:false});await flush();assert.equal(t.api.pending,true);
  assert.equal(t.ui.panel.children[1].children[1].disabled,false);
  await t.page.advance(7999);assert.equal(t.pilotCalls,0);assert.equal(t.posts.length,0);
  await t.page.advance(1);assert.equal(t.pilotCalls,1);assert.equal(t.pilotAt,START+8000);
  assert.equal(t.posts.length,1);assert.equal(t.posts[0].path,'/task/triggerSignIn');assert.equal(t.posts[0].at,START+8000);
 });
 await check('每个页面仅启动一次：重复inject/observe/initialize不新增8s流程',async()=>{
  const t=fixture();await flush();assert.equal(t.page.reinject(),'QFP_READY');t.page.notify();await t.api.initializeEntryPilot();
  await t.page.advance(8000);assert.equal(t.pilotCalls,1);await t.api.entryPilotTick();assert.equal(t.pilotCalls,1);
 });
 await check('body未就绪不启动：真正挂载之后才重新计8秒',async()=>{
  const t=fixture({noMount:true});await t.page.advance(9000);assert.equal(t.pilotCalls,0);
  t.ui=t.page.mount();await flush();await t.page.advance(7999);assert.equal(t.pilotCalls,0);
  await t.page.advance(1);assert.equal(t.pilotCalls,1);assert.equal(t.pilotAt,START+17000);
 });
 await check('非农场路径完全不注入或执行',async()=>{
  const t=fixture({notFarm:true});await t.page.advance(20000);assert.equal(t.api,undefined);assert.equal(t.pilotCalls,0);assert.equal(t.calls.length,0);
 });
 await check('倒计时点停止：取消自动执行，之后不自行重开',async()=>{
  const t=fixture();await flush();await t.page.advance(2000);trustedClick(t.ui.panel.children[1].children[1]);
  await t.page.advance(12000);assert.equal(t.pilotCalls,0);assert.equal(t.api.pending,false);
  assert.match(t.ui.panel.children[2].textContent,/已取消/);
  t.page.document.hidden=true;t.page.document.dispatchEvent(new Event('visibilitychange'));
  t.page.document.hidden=false;t.page.document.dispatchEvent(new Event('visibilitychange'));await t.page.advance(10000);
  assert.equal(t.pilotCalls,0);
 });
 await check('倒计时取消后仍可手动启动全自动',async()=>{
  const t=fixture();await flush();t.api.stopPilot();const pending=t.api.runPilot();await flush(16);
  assert.equal(t.pilotCalls,1);assert.equal(t.api.busy,true);t.api.stopPilot();await t.page.advance(3000);await pending;
 });
 await check('注入后立即手动启动：不会在8s又启动第二次',async()=>{
  const t=fixture();const pending=t.api.runPilot();await flush();await t.page.advance(8000);
  assert.equal(t.pilotCalls,1);t.api.stopPilot();await t.page.advance(1000);await pending;
 });
 for(const action of ['runSignProto','runProtocol','runAuto','runAll','runGift']){
  await check('倒计时期间手动'+action+'接管，不再额外自动启动',async()=>{
   const t=fixture();await flush();
   const pending=action==='runProtocol'?t.api[action](999,'complete'):t.api[action]();
   await flush();await t.page.advance(10000);await pending;
   assert.equal(t.pilotCalls,0);assert.equal(t.api.pending,false);
  });
 }
 await check('手动明日礼包按钮也接管，取消8s自动启动',async()=>{
  const t=fixture();await flush();await t.api.runSignProto();
  // New fresh page for the button case; provide initial task parameters as the real page does.
  const u=fixture({route(c,url){if(c.path==='/home')return reply(url,ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},activityData:{tomorrowGift:{todayReceived:false,pointAmount:1000}}}));}});await flush();
  u.page.xhr(success([]),{url:'https://farm-server.quark.cn/task/queryTaskList?kps=FAKE_KPS_ONLY&appId=quark_baba_farm_task'});
  trustedClick(u.ui.toggle);await flush(16);assert.equal(u.ui.panel.children[3].children[2].disabled,false);
  trustedClick(u.ui.panel.children[3].children[2]);await flush();await u.page.advance(10000);
  assert.equal(u.pilotCalls,0);assert.equal(u.posts.length,1);assert.equal(u.posts[0].body.taskType,'TOMORROW_GIFT');
  assert.equal(u.ui.panel.children[3].children[2].disabled,true);
 });
 await check('倒计时中切后台：不在后台执行，回来重新等满8秒',async()=>{
  const t=fixture();await flush();await t.page.advance(3000);
  t.page.document.hidden=true;t.page.document.dispatchEvent(new Event('visibilitychange'));await t.page.advance(20000);
  assert.equal(t.pilotCalls,0);t.page.document.hidden=false;t.page.document.dispatchEvent(new Event('visibilitychange'));
  await t.page.advance(7999);assert.equal(t.pilotCalls,0);await t.page.advance(1);assert.equal(t.pilotCalls,1);
 });
 await check('隐藏状态挂载：回到前台后才计8秒',async()=>{
  const t=fixture({noMount:true});t.page.document.hidden=true;t.ui=t.page.mount();await flush();await t.page.advance(9000);
  assert.equal(t.pilotCalls,0);t.page.document.hidden=false;t.page.document.dispatchEvent(new Event('visibilitychange'));
  await t.page.advance(8000);assert.equal(t.pilotCalls,1);
 });
 await check('等待8秒期间离开农场路径：不会调用全自动',async()=>{
  const t=fixture();await flush();t.page.location.pathname='/other-page';await t.page.advance(9000);
  assert.equal(t.pilotCalls,0);assert.equal(t.api.pending,false);
 });
 await check('桥晚就绪：满8秒后只等桥准备，准备好启动一次',async()=>{
  const t=fixture();await flush();t.page.window.ucapi=null;await t.page.advance(8000);assert.equal(t.pilotCalls,0);
  t.page.window.ucapi=t.bridge;await t.page.advance(1000);assert.equal(t.pilotCalls,1);assert.equal(t.pilotAt,START+9000);
 });
 await check('桥一直不可用：等待有上限，不无限重试或报假成功',async()=>{
  const t=fixture();await flush();t.page.window.ucapi=null;await t.page.advance(39000);
  assert.equal(t.pilotCalls,0);assert.equal(t.api.pending,false);assert.match(t.ui.panel.children[2].textContent,/原生桥未就绪/);
 });
 await check('启动后等待原生凭证时停止：不得在回包后继续提交',async()=>{
  const gate=deferred(),t=fixture({native:gate.promise});await flush();await t.page.advance(8000);
  assert.equal(t.api.preparing,true);assert.equal(t.ui.panel.children[1].children[1].disabled,false);
  const stop=t.ui.panel.children[1].children[1],keep=t.ui.panel.children[1].children[2];
  assert.equal(stop.style.background,'#c62828','准备阶段停止按钮红底');assert.equal(stop.style.color,'#fff');
  assert.equal(keep.style.background,'','准备阶段防熄屏未开启，不标红');
  trustedClick(keep);assert.equal(keep.style.background,'#c62828','准备中开启防熄屏即时红底');assert.equal(keep.style.color,'#fff');
  trustedClick(keep);assert.equal(keep.style.background,'','准备中关闭即时复位');assert.equal(keep.style.color,'');
  t.api.stopPilot();gate.resolve({kps_wg:'FAKE_A',uId:'A'});await flush(16);
  assert.equal(t.api.preparing,false);assert.equal(t.api.busy,false);assert.equal(t.posts.length,0);
  assert.equal(stop.style.background,'','准备取消后停止按钮复位');assert.equal(stop.style.color,'');
  assert.equal(keep.style.background,'');assert.equal(keep.style.color,'');
  assert.match(t.ui.panel.children[2].textContent,/启动已取消/);
 });
 await check('自动执行后仍不施肥，正常结束真正reload一次',async()=>{
  const t=fixture({signed:false});await flush();await t.page.advance(260000);
  assert.equal(t.pilotCalls,1);assert.equal(t.reloads,1);assert.equal(t.posts.filter(c=>c.path==='/watering').length,0);
  assert.ok(t.session.has(KEY));assert.ok(t.session.has(FINISH));
 });
 await check('全自动自身结束刷新：重注入后恢复结果但不再次8s启动',async()=>{
  const t=fixture();await flush();await t.page.advance(260000);assert.equal(t.reloads,1);
  const fresh=fixture({clock:t.clock,session:t.session,hash:t.page.location.hash});await flush(16);await fresh.page.advance(16000);
  assert.equal(fresh.pilotCalls,0);assert.equal(fresh.api.pending,false);assert.equal(fresh.reloads,0);
  assert.match(fresh.ui.panel.children[2].textContent,/全自动结束/);assert.equal(fresh.session.has(KEY),false);
  assert.equal(fresh.page.location.hash.includes('qfp-entry-reload'),false);
 });
 await check('恢复前一版本完成摘要：同样不重复自动启动',async()=>{
  for(const keep of [false,true]){
   const session=new Map([[FINISH,JSON.stringify({owner:'uid:fixture-user',at:START,result:'LEGACY_DONE_MARKER',open:false,keep})]]);
   const t=fixture({session});await flush(16);await t.page.advance(10000);
   assert.equal(t.pilotCalls,0);assert.match(t.ui.panel.children[2].textContent,/LEGACY_DONE_MARKER/);
   const stop=t.ui.panel.children[1].children[1],button=t.ui.panel.children[1].children[2];
   assert.match(button.textContent,keep?/开/:/关/,'完成刷新恢复原防熄屏状态');
   for(const b of [stop,button]){assert.equal(b.style.background,'','恢复已完成状态不残留红色');assert.equal(b.style.color,'');}
  }
 });
 await check('sessionStorage不可写时：URL hash兜底阻止自动刷新循环',async()=>{
  const t=fixture({noSession:true});await flush();await t.page.advance(260000);assert.equal(t.reloads,1);
  assert.ok(t.page.location.hash.includes('qfp-entry-reload'));
  const fresh=fixture({noSession:true,clock:t.clock,hash:t.page.location.hash});await flush();await fresh.page.advance(10000);
  assert.equal(fresh.pilotCalls,0);assert.equal(fresh.page.location.hash.includes('qfp-entry-reload'),false);
 });
 await check('过期的刷新标记不能永久禁止自动进入执行',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:fixture-user',at:START-121000})]]);
  const t=fixture({session});await flush();await t.page.advance(8000);assert.equal(t.pilotCalls,1);
 });
 await check('旧账号完成后已切新号：新农场页可以自动跑新账号',async()=>{
  const session=new Map([[KEY,JSON.stringify({owner:'uid:A',at:START})],[FINISH,JSON.stringify({owner:'uid:A',at:START,result:'ACCOUNT_A_DONE',open:false})]]);
  const t=fixture({session,native:{kps_wg:'FAKE_B',uId:'B'}});await flush(16);await t.page.advance(8000);
  assert.equal(t.pilotCalls,1);assert.doesNotMatch(t.ui.panel.children[2].textContent,/ACCOUNT_A_DONE/);
 });
 await check('取消标记只限制当前页面，新一次真正进入仍自动执行',async()=>{
  const session=new Map(),old=fixture({session});await flush();old.api.stopPilot();await old.page.advance(10000);assert.equal(old.pilotCalls,0);
  const fresh=fixture({session,clock:old.clock});await flush();await fresh.page.advance(8000);assert.equal(fresh.pilotCalls,1);
 });
 await check('未打开助手面板的冷启动：先拉当前首页，明日礼包未领也会执行',async()=>{
  let giftReceived=false;
  const t=fixture({route(c,u){
   if(c.path==='/home')return reply(u,ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600,wateringLeftTimes:0}},activityData:{tomorrowGift:{todayReceived:giftReceived,pointAmount:1000}}}));
   if(c.path==='/task/drawCustomTaskAward'){giftReceived=true;return reply(u,ok({pointAmount:1000}));}
  }});
  await flush();assert.equal(t.ui.panel.hidden,false);await t.page.advance(11000);
  assert.equal(t.pilotCalls,1);assert.equal(t.calls[0].path,'/home');
  assert.equal(t.posts.length,1);assert.equal(t.posts[0].body.taskType,'TOMORROW_GIFT');
 });
 await check('自动启动的首页回查失败：不盲目提交签到/任务，也不重复启动',async()=>{
  const t=fixture({signed:false,route(c,u){if(c.path==='/home')return reply(u,{success:false,code:'READ_ERROR'});}});
  await flush();await t.page.advance(16000);assert.equal(t.pilotCalls,1);assert.equal(t.posts.length,0);
  assert.match(t.ui.panel.children[2].textContent,/首页回查未成功/);assert.equal(t.api.preparing,false);
  for(const button of [t.ui.panel.children[1].children[1],t.ui.panel.children[1].children[2]]){
   assert.equal(button.style.background,'','准备失败后颜色复位');assert.equal(button.style.color,'');
  }
 });
 await check('8秒开始后等待首页回查时停止：旧回包不能继续启动',async()=>{
  const gate=deferred();const t=fixture({signed:false,route(c,u){if(c.path==='/home')return reply(u,gate.promise);}});
  await flush();await t.page.advance(8000);assert.equal(t.api.preparing,true);t.api.stopPilot();
  gate.resolve(ok({gameInfo:{accountInfo:{happyPoint:100000,wateringCost:600}}}));await flush(16);
  assert.equal(t.api.preparing,false);assert.equal(t.api.busy,false);assert.equal(t.posts.length,0);
  assert.match(t.ui.panel.children[2].textContent,/启动已取消/);
 });
 assert.equal(passes,29,'all auto-entry regressions must finish');
 console.log('ENTRY_AUTO_OK checks='+passes+' live_network=0 precise_delay_ms=8000');
})().catch(e=>{console.error(e);process.exitCode=1;});
