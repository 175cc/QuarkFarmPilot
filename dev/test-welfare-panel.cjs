'use strict';
// Offline UI regression: real panel callbacks, synthetic task rows and an in-memory host video button.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'welfare.js'), 'utf8');
const marker = "  return 'WFP_READY';";
assert.equal(source.split(marker).length, 2);
const instrumented = source.replace(marker, `
  const fixture = window.fixture, reply = data => ({success:true, code:'OK', data});
  identity = async () => (state.identity = {}); sameIdentity = async () => true;
  ledgerHas = () => false; ledgerMark = () => {}; dumpTasksDigest = () => {};
  home = async () => reply({coinBalance: fixture.coinBalance});
  resource = async () => { fixture.reads++; return reply({content: fixture.groups}); };
  signinQuery = async () => fixture.badQuery ? {success:false,code:'READ_ERROR'} :
    reply({todaySigned:fixture.signed, videoTask:fixture.video});
  signinSign = async () => {
    fixture.signs++;
    if (fixture.denySign) return {success:false, code:'DECLINED'};
    fixture.signed = true;
    if (fixture.stopOnSign) state.stop = true;
    if (fixture.changeOnSign) state.accountChanged = true;
    if (fixture.failAfterSign) fixture.badQuery = true;
    return reply({});
  };
  taskProfile = t => (t.raw || t).event === 'quark_motivational_video' ? {cap:1, label:'视频'} : null;
  trigger = () => { fixture.unexpected++; throw Error('No write allowed for a video'); };
  // Exercise the actual full-button → sign routing, but no other task handlers or network.
  runBigAward = runGames = runSearch = runDaily = async () => {};
  pilotNothingLeft = async () => true; sleep = async () => {};
  const group = runSigninGroup;
  runSigninGroup = (...args) => { fixture.groupCalls++; return group(...args); };
  const clickRun = panelRun; let lastClick;
  panelRun = (mode, options) => { fixture.entries.push(mode); return lastClick = clickRun(mode, options); };
  // Local receipt fixtures only. Never call a business callback; fetch and trigger remain disabled.
  async function receiptFixture(kind) {
    const savedGuard=guard, savedLedger=ledgerMark, savedReport=state.report, savedStop=state.stop;
    const report=state.report=newReport('full'), task={id:81501, name:'测试记录', module:'测试', state:1,
      progress:0, target:1, dayTimes:{progress:0,target:1}};
    let lookups=0, ledgerWrites=0;
    const qty=kind === 'zero' ? 0 : kind === 'valid' ? '1' : null;
    const selected=()=>taskSelected(task), wasSelected=selected();
    try {
      guard=async()=>{
        lookups++;
        if (kind==='global-stop') {state.stop=true; report.stopReason='ACCOUNT_CHANGED';return null;}
        if (kind==='no-reply') return null;
        return reply({prizes:qty==null?[]:[{win:true,rewardItem:{amount:qty}}]});
      };
      ledgerMark=()=>{ ledgerWrites++; };
      if (kind==='unchecked') setTaskSelected(task,false);
      const attempt=()=>runOneVideoTask({...task},report,{requireSelected:true});
      await attempt();
      if (kind!=='valid') {await attempt(); await attempt();}
      panelRenderStatus();
      return {lookups,ledgerWrites,held:heldThisRun(report,task),otherHeld:heldThisRun(report,task.id+1),
        newRunHeld:heldThisRun(newReport('full'),task),selected:selected(), stopped:state.stop,reason:report.stopReason,
        summary:panelStatusEl.textContent, heldCount:Object.keys(report.heldTasks||{}).length};
    } finally {
      if (kind==='unchecked') setTaskSelected(task,wasSelected);
      guard=savedGuard;ledgerMark=savedLedger;state.report=savedReport;state.stop=savedStop;
    }
  }
  window.testPanel = {mountPanel, state, refreshTaskList, refreshSigninOnReturn, receiptFixture, wait:() => lastClick,
    setHome:fn=>{home=fn;}, setBigAward:fn=>{runBigAward=fn;}, run:mode=>run(mode)};
${marker}`);

class Element {
  constructor(tag) { Object.assign(this, {tag, className:'', attrs:{}, listeners:{}, dataset:{}, style:{}, children:[], _text:'', clicks:0}); }
  get childNodes() { return this.children; } get firstChild() { return this.children[0]; }
  set textContent(s) { this._text = String(s); this.children = []; }
  get textContent() { return this._text + this.children.map(n => n.textContent).join(''); }
  get classList() { const el = this; return {
    contains: k => el.className.split(/\s+/).includes(k),
    add(k) { if (!this.contains(k)) el.className += ' ' + k; },
    remove(k) { el.className = el.className.split(/\s+/).filter(x => x !== k).join(' '); },
    toggle(k) { if (this.contains(k)) this.remove(k); else this.add(k); }
  }; }
  appendChild(n) { this.children.push(n); n.parentElement = this; return n; }
  removeChild(n) { this.children.splice(this.children.indexOf(n), 1); }
  where(test) { return [...(test(this) ? [this] : []), ...this.children.flatMap(c => c.where(test))]; }
  contains(el) { for (let n = el; n; n = n.parentElement) if (n === this) return true; return false; }
  querySelector(s) { return this.where(n => n.classList.contains(s.slice(1)))[0] || null; }
  closest(selector) {
    for (let n = this; n; n = n.parentElement) {
      if (selector === '[data-task-id]' ? 'data-task-id' in n.attrs :
          ['签到','每日签到','签到奖励'].includes(n.attrs['aria-label'])) return n;
    }
    return null;
  }
  getAttribute(k) { return this.attrs[k] ?? null; } setAttribute(k,v) { this.attrs[k] = String(v); }
  getClientRects() { return this.hidden ? [] : [{}]; } scrollIntoView() { this.scrolled = true; }
  addEventListener(k,fn) { (this.listeners[k] ||= []).push(fn); }
  emit(k) { for (const fn of this.listeners[k] || []) fn({preventDefault(){},stopPropagation(){}}); }
  click() { if (!this.disabled) { this.clicks++; this.emit('click'); } }
}
const row = (id, name, extra = {}) => ({id, name, event:'quark_motivational_video', state:0,
  taskType:'everyday', progress:0, target:1, dayTimes:{progress:0,target:1}, ...extra});
function setup(storage = new Map(), options = {}) {
  const body = new Element('body'), document = new Element('document');
  Object.assign(document, {body, head:new Element('head'), hidden:false, createElement:t => new Element(t),
    getElementById:id => body.where(n => n.id === id)[0],
    querySelectorAll:() => body.where(n => n.tag === 'button' || n.tag === 'a' || n.attrs.role === 'button')});
  const fixture = {reads:0, signs:0, groupCalls:0, unexpected:0, signed:false, entries:[],
    bridgePings:0, groups:[{attributes:{module_name:'测试分类'},taskList:[row(81101,'已达标',{progress:1}), row(81102,'未支持',{event:'ui_fixture'})]}],
    video:row(81103,'签到视频任务'), coinBalance:43210};
  const window = new Element('window'); window.fixture = fixture; window.top = window;
  if (options.bridge !== 'missing') window.QfpDone = {autoDone() { fixture.bridgePings++; if (options.bridge === 'throw') throw Error('bridge fixture'); }};
  const noNetwork = () => { fixture.unexpected++; throw Error('Network disabled in UI regression'); };
  const storageApi = {getItem:k => storage.get(k) ?? null, setItem:(k,v) => storage.set(k,String(v)), removeItem:k => storage.delete(k)};
  Object.assign(window, {fetch:noNetwork, localStorage:storageApi, sessionStorage:storageApi});
  const location = new URL('https://b.quark.cn/apps/qk_rewards_center/routes/home');
  const noop = () => {}, noTimer = () => 1, timers = []; let nextTimer = 0;
  const later = (fn, ms) => { const timer = {id:++nextTimer, fn, ms, active:true}; timers.push(timer); return timer.id; };
  const cancel = id => { const timer = timers.find(t => t.id === id); if (timer) timer.active = false; };
  const ctx = {window, document, location, localStorage:storageApi, sessionStorage:storageApi, URL, URLSearchParams, fetch:noNetwork,
    console:{log:noop,warn:noop,error:noop}, setTimeout:later, clearTimeout:cancel, setInterval:noTimer,
    requestAnimationFrame:noTimer, cancelAnimationFrame:noop, clearInterval:noop, getComputedStyle:() => ({visibility:'visible'})};
  assert.equal(vm.runInNewContext(instrumented,ctx),'WFP_READY');
  const api = window.testPanel; api.mountPanel();
  const panel = document.getElementById('wfp-panel'); assert.ok(panel, 'real panel mounted');
  const byClass = k => panel.where(n => n.classList.contains(k));
  const group = name => byClass('wfp-group').find(n => n.children[1]?.textContent === name);
  const button = (text, node=panel) => node.where(n => n.tag === 'button' && n.textContent === text)[0];
  const click = async (text, node) => { const b=button(text,node); assert.ok(b && !b.disabled,text); b.click(); await api.wait(); };
  function check(name,selected) {
    const box = panel.where(n => n.attrs['aria-label'] === '自动任务：' + name)[0]; assert.ok(box,name);
    box.checked = selected; box.emit('change');
  }
  function original(label='观看签到视频', owner) {
    const at = owner ? body.appendChild(new Element('div')) : body;
    if (owner) at.setAttribute('data-task-id',owner);
    const b = at.appendChild(new Element('button')); b.textContent = label; return b;
  }
  function progress(done,total) {
    assert.ok(byClass('wfp-status')[0].textContent.includes('任务进度：'+done+'/'+total+'\n'));
    assert.ok(byClass('wfp-status')[0].textContent.includes('待做任务：'+(total-done)+' 条'));
    assert.equal(group('模块完成度').children.at(-1).textContent, done+'/'+total);
    if (api.state.report?.snapshot) assert.equal(api.state.report.snapshot.videoTasks,total-done);
  }
  return {api, fixture, panel, storage, original, check, click, button, byClass, group, progress,
    window, document, timers, reinject:() => vm.runInNewContext(source,ctx)};
}

(async () => {
  const u = setup();
  assert.ok(u.byClass('wfp-status')[0].textContent.includes('任务进度：—'));
  assert.equal(u.group('模块完成度').children.at(-1).textContent,'—');
  assert.ok(u.button('全自动（最多 3 轮）')); assert.ok(u.panel.textContent.includes('按勾选执行'));
  await u.click('刷新数据'); u.progress(1,2);
  const reads = u.fixture.reads;
  u.check('签到视频任务',false); u.progress(1,1);
  assert.equal(u.group('签到').children.at(-1).textContent,'0/0');
  u.check('已达标',false); u.progress(0,0); assert.ok(u.panel.textContent.includes('未勾选可执行任务'));
  u.check('签到视频任务',true); u.progress(0,1);
  assert.equal(u.fixture.reads,reads,'checkbox changes do not need any fetch');
  const restarted = setup(u.storage); await restarted.click('刷新数据'); restarted.progress(0,1);
  u.check('已达标',true); u.progress(1,2);
  u.fixture.video.dayTimes.progress=1; await u.api.refreshTaskList(); u.progress(2,2);
  assert.equal(u.fixture.unexpected,0);
  console.log('PASS progress: 1/2 → 1/1 → 0/0 → 0/1; categories, pending, persistence, refreshed readback');

  for (const entry of ['单独签到','一键','去看视频']) {
    const x=setup(); await x.click('刷新数据');
    x.fixture.signed = entry === '一键';
    const orig=x.original('去看视频',81103), wrong=x.original('观看签到视频',81199);
    await x.click(entry,entry === '一键' ? x.group('签到') : x.panel);
    assert.equal(x.fixture.groupCalls,1,entry);
    assert.equal(x.fixture.entries.at(-1),'signin'); assert.equal(x.fixture.signs,entry==='一键'?0:1);
    assert.equal(orig.clicks,1,entry); assert.equal(wrong.clicks,0); assert.equal(x.fixture.unexpected,0);
    assert.equal(x.api.state.report.snapshot.todaySigned,true);
    assert.ok(x.panel.classList.contains('wfp-min')); assert.ok(x.panel.textContent.includes('等待签到视频观看结果'));
    x.progress(1,2); // Simply opening the player is not a completed view.
    x.fixture.video.state=2; await x.api.refreshSigninOnReturn(); x.progress(2,2);
    assert.equal(x.api.state.signinVideoId,null); assert.equal(x.button('去看视频').disabled,true);
  }
  console.log('PASS signin: standalone, category and row use the same real-page entry; return refresh, not click, counts completion');

  // 今日已签到：按钮显示「今日已签到」且不可点；未签到时恢复「单独签到」并可点。
  {
    const y = setup();
    y.fixture.signed = true;
    await y.click('刷新数据');
    const doneBtn = y.panel.where(n => n.tag === 'button' && n.textContent === '今日已签到')[0];
    assert.ok(doneBtn, 'signed state renames the button');
    assert.equal(doneBtn.disabled, true, 'signed state disables the button');
    assert.equal(y.button('单独签到'), undefined, 'the enabled label is gone');
    const calls = y.fixture.groupCalls;
    doneBtn.click();
    assert.equal(y.fixture.groupCalls, calls, 'a disabled button cannot start a run');
    assert.equal(y.fixture.unexpected, 0);

    // 服务端翻回未签到：走真实刷新链路（refreshTaskList 会同步 state.todaySigned），按钮恢复可点。
    y.fixture.signed = false;
    await y.api.refreshTaskList();
    y.api.state.report.snapshot.todaySigned = false;
    await y.click('刷新数据');
    const again = y.panel.where(n => n.tag === 'button' && n.textContent === '单独签到')[0];
    assert.ok(again, 'unsigned state restores the original label');
    assert.equal(again.disabled, false, 'unsigned state enables the button');
    assert.equal(y.api.state.todaySigned, false, 'refresh keeps state.todaySigned in sync');
  }
  console.log('PASS signin button: 今日已签到时置灰且不可点，未签到恢复可点');

  for (const scenario of ['unchecked','already-done','declined','stopped','unconfirmed','ambiguous','absent','wrong-owner']) {
    const x=setup(); const original=x.original('观看签到视频',scenario==='wrong-owner'?81199:81103);
    const second = scenario==='ambiguous' ? x.original() : null;
    if (scenario==='absent') original.hidden=true;
    if (scenario==='already-done') x.fixture.video.state=7;
    await x.click('刷新数据');
    if(scenario==='unchecked') x.check('签到视频任务',false);
    if(scenario==='declined') x.fixture.denySign=true;
    if(scenario==='stopped') x.fixture.stopOnSign=true;
    if(scenario==='unconfirmed') x.fixture.failAfterSign=true;
    await x.click('单独签到');
    assert.equal(x.fixture.signs,1,scenario); assert.equal(original.clicks,0,scenario); assert.equal(second?.clicks??0,0,scenario);
    assert.equal(x.fixture.unexpected,0,scenario);
    const fallback = ['ambiguous','absent','wrong-owner'].includes(scenario);
    assert.equal(x.panel.classList.contains('wfp-min'),fallback,scenario);
    assert.equal(x.api.state.signinVideoId, fallback ? 81103 : null,scenario);
    if (scenario==='unconfirmed') assert.equal(x.api.state.report.ok,false);
  }
  console.log('PASS guards: unchecked, complete, rejected, stopped, read failure, ambiguous/missing/wrong original control');
  for (const scenario of ['pending','already-signed','unchecked','completed','declined','account-change','stopped']) {
    const x=setup();
    x.fixture.signed = scenario === 'already-signed';
    x.fixture.denySign = scenario === 'declined';
    x.fixture.changeOnSign = scenario === 'account-change';
    x.fixture.stopOnSign = scenario === 'stopped';
    if (scenario === 'completed') x.fixture.video.state = 2;
    await x.click('刷新数据');
    if (scenario === 'unchecked') x.check('签到视频任务',false);
    const original=x.original();
    await x.click('全自动（最多 3 轮）');
    assert.equal(x.fixture.entries.at(-1),'full',scenario);
    assert.equal(x.fixture.groupCalls,1,'full does not execute a second sign route');
    assert.equal(x.fixture.signs,scenario==='already-signed'?0:1,scenario);
    const waiting = scenario==='pending' || scenario==='already-signed';
    assert.equal(x.api.state.signinVideoId,waiting?81103:null,scenario);
    const welfareNotice = x.panel.getAttribute('data-qfp-auto-done');
    const shouldNotify = scenario === 'unchecked' || scenario === 'completed';
    assert.equal(x.fixture.bridgePings, shouldNotify ? 1 : 0, scenario + ' completion bridge wake count');
    if (shouldNotify) {
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动完成回执已生成（DOM 已发布；native ACK 待确认；QfpDone=called）')),scenario+' explicit full receipt log');
      assert.match(welfareNotice, /^[0-9a-f]{24}:(0|[1-9][0-9]{0,7}):(-1|0|[1-9][0-9]{0,15})$/);
      assert.match(welfareNotice, /^.{12}2/);
      assert.equal(welfareNotice.split(':')[2], '43210', 'refreshed panel coin balance travels with the receipt');
      const restored = setup(x.storage);
      assert.equal(restored.panel.getAttribute('data-qfp-auto-done'), welfareNotice, 'welfare receipt survives reinjection');
      const expired = new Map(x.storage), rows = JSON.parse(expired.get('wfp_auto_done_v1'));
      rows[0][0] -= 121000; expired.set('wfp_auto_done_v1', JSON.stringify(rows));
      assert.equal(setup(expired).panel.getAttribute('data-qfp-auto-done'), '', 'expired welfare receipt is dropped');
    } else assert.equal(welfareNotice, '', scenario + ' must not emit completion');
    assert.equal(original.clicks,0,'automatic run never opens a player in the background');
    if (scenario==='account-change') assert.equal(x.api.state.report.stopReason,'ACCOUNT_CHANGED');
    if (scenario==='stopped') {
      assert.equal(x.api.state.report.stopReason,'USER_STOP');
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动未生成完成回执：') && line.includes('stopped')));
    }
    if (scenario==='pending' || scenario==='already-signed')
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动未生成完成回执：') && line.includes('signin_pending')));
    if (scenario==='declined') assert.equal(x.api.state.report.ok,false);
    assert.equal(x.fixture.unexpected,0,scenario);
  }
  console.log('PASS full: same sign-group entry, one daily check-in, selected pending video only, account change stops before video');

  // Bridge wake-up is best-effort; the DOM receipt remains the transport source of truth.
  for (const bridge of ['missing','throw']) {
    const x=setup(new Map(),{bridge}); x.fixture.signed=true; x.fixture.video.state=2;
    await x.click('全自动（最多 3 轮）');
    assert.match(x.panel.getAttribute('data-qfp-auto-done'),/^[0-9a-f]{24}:/,bridge+' DOM receipt');
    assert.equal(x.fixture.bridgePings,bridge==='throw'?1:0,bridge);
    assert.ok(x.api.state.logs.some(line=>line.includes('DOM 已发布；native ACK 待确认') && line.includes('QfpDone='+(bridge==='throw'?'threw':'unavailable'))),bridge+' diagnostic');
    assert.equal(x.fixture.unexpected,0);
  }
  console.log('PASS completion wake: missing/throwing QfpDone preserves DOM receipt and reports DOM-only status');

  {
    const x=setup(); x.fixture.signed=true; x.fixture.video.state=2;
    x.api.setBigAward(async report=>{ report.heldTasks=Object.assign(Object.create(null),{81501:'奖励未确认'}); });
    await x.click('全自动（最多 3 轮）');
    assert.equal(x.api.state.report.ok,true);
    assert.equal(x.panel.getAttribute('data-qfp-auto-done'),'');
    assert.equal(x.fixture.bridgePings,0);
    assert.ok(x.api.state.logs.some(line=>line.includes('全自动未生成完成回执：held_tasks')));
  }
  console.log('PASS held gate: held full run emits a blocking-reason log and no DOM receipt or bridge ping');

  {
    const storage=new Map([['wfp_entry_auto_enabled_v1','1']]);
    const x=setup(storage);
    const active=ms=>x.timers.filter(t=>t.active&&t.ms===ms).length;
    assert.equal(active(2500),1,'one boot callback scheduled');
    assert.equal(x.reinject(),'WFP_REUSED'); assert.equal(x.reinject(),'WFP_REUSED');
    assert.equal(active(2500),1,'same-document injection does not schedule a second boot');
    const boot=x.timers.find(t=>t.active&&t.ms===2500); boot.active=false; boot.fn();
    for(let i=0;i<80;i++) await Promise.resolve();
    assert.equal(active(8000),1,'one entry-auto timer is armed by the one boot');
    x.reinject(); assert.equal(active(8000),1,'same-document reinjection does not arm entry-auto again');
    assert.equal(x.fixture.unexpected,0);
  }
  console.log('PASS boot idempotence: repeated same-document injection leaves one boot and one entry-auto timer');

  {
    const x=setup(new Map([['wfp_entry_auto_enabled_v1','1']]));
    x.fixture.signed=true; x.fixture.video.state=2;
    const api=x.window.__welfare, runtime=x.window.__wfpRuntimeV1, panel=x.panel;
    let homeCalls=0, releaseHome;
    x.api.setHome(()=>{ homeCalls++; return homeCalls===1 ? new Promise(resolve=>{releaseHome=resolve;}) : Promise.resolve({success:true,code:'OK',data:{coinBalance:43210}}); });
    const first=api.run('full');
    for(let i=0;i<30&&!releaseHome;i++) await Promise.resolve();
    assert.equal(typeof releaseHome,'function'); assert.equal(x.api.state.running,true);
    assert.equal(x.reinject(),'WFP_REUSED');
    assert.equal(x.window.__welfare,api); assert.equal(x.window.__wfpRuntimeV1,runtime);
    assert.equal(x.document.getElementById('wfp-panel'),panel);
    x.document.body.removeChild(panel);
    assert.equal(x.reinject(),'WFP_REUSED');
    assert.equal(x.document.getElementById('wfp-panel'),panel,'same panel node is reattached');
    const sameRun=await api.run('full');
    assert.equal(sameRun,api.report,'re-entry observes the existing run instead of replacing it');
    assert.equal(homeCalls,1,'duplicate injection/run did not start another task flow');
    releaseHome({success:true,code:'OK',data:{coinBalance:43210}}); await first;
    const receipt=panel.getAttribute('data-qfp-auto-done');
    assert.match(receipt,/^[0-9a-f]{24}:/); assert.equal(x.fixture.bridgePings,1);
    assert.equal(x.api.state.running,false); assert.equal(x.window.__welfare,api);
    assert.equal(x.reinject(),'WFP_REUSED');
    assert.equal(panel.getAttribute('data-qfp-auto-done'),receipt,'same runtime preserves the DOM receipt');
    assert.equal(homeCalls>1,true); assert.equal(x.fixture.unexpected,0);
  }
  console.log('PASS same-document runtime: API/report/lock preserved, detached panel reattached, one run/ping and receipt retained');

  for (const kind of ['empty','zero','no-reply','unchecked','global-stop','valid']) {
    const x=setup(); const out=await x.api.receiptFixture(kind);
    const shouldHold=['empty','zero','no-reply'].includes(kind);
    assert.equal(out.lookups,kind==='unchecked'?0:1,kind+' never repeats a submission');
    assert.equal(out.ledgerWrites,kind==='valid'?1:0,kind+' no invented local progress');
    assert.equal(out.held,shouldHold,kind);assert.equal(out.heldCount,shouldHold?1:0,kind);
    assert.equal(out.otherHeld,false);assert.equal(out.newRunHeld,false);
    assert.equal(out.selected,kind!=='unchecked');assert.equal(out.stopped,kind==='global-stop');
    if (kind==='global-stop') assert.equal(out.reason,'ACCOUNT_CHANGED');
    if (shouldHold) assert.match(out.summary,/本次跳过：1 项/);
    assert.equal(x.fixture.unexpected,0);
  }
  console.log('PASS receipts: no selection = zero requests; empty/zero/missing reply = one attempt across three visits; no invented progress, global stop preserved');
  console.log('WELFARE_PANEL_OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
