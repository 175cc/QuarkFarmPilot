'use strict';
// Offline UI regression: real panel/signin guards, synthetic server state and in-memory DOM/bridges.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'welfare.js'), 'utf8');
const marker = "  return 'WFP_READY';";
assert.equal(source.split(marker).length, 2);
const instrumented = source.replace(marker, `
  const fixture = window.fixture, reply = data => ({success:true, code:'OK', data});
  const copy = data => JSON.parse(JSON.stringify(data));
  // Keep identity()/sameIdentity(), task profiles and completion gates real. Forced identity reads
  // use the fake ucapi bridge below, including credentials changed during a write response.
  state.identity = {...fixture.account}; state.identityAt = Date.now(); state.uid = fixture.account.uid;
  const mark = ledgerMark;
  ledgerMark = (...args) => { fixture.ledgerMarks.push(copy(args)); return mark(...args); };
  dumpTasksDigest = () => {};
  const signinData = () => ({todaySigned:fixture.signed, videoTaskId:fixture.video.id,
    videoTask:copy(fixture.video), completeDays:fixture.signed?2:1, currentStreak:fixture.signed?2:1});
  const interrupt = phase => {
    if (fixture['stopOn'+phase]) state.stop = true;
    if (fixture['changeOn'+phase]) {
      fixture.account.kps = 'FAKE_CHANGED_KPS'; fixture.account.uid = 'FAKE_CHANGED_UID';
    }
  };
  home = async () => reply({coinBalance: fixture.coinBalance});
  resource = async () => { fixture.reads++; return reply({content:copy(fixture.groups)}); };
  signinQuery = async () => {
    fixture.queries++;
    fixture.calls.push({kind:'query', todaySigned:fixture.badQuery?null:fixture.signed});
    return fixture.badQuery ? {success:false,code:'READ_ERROR'} : reply(signinData());
  };
  trigger = async (tid, type, value, publishId, ext, extraParams, beforeSend) => {
    if (beforeSend) await beforeSend();
    const call = {kind:'complete', tid, type, value, publishId, ext, extraParams};
    fixture.calls.push(call); fixture.completes++;
    assert.equal(tid, fixture.video.id); assert.equal(type, 'complete'); assert.equal(value, 1);
    assert.equal(publishId, undefined); assert.equal(ext, undefined); assert.equal(extraParams, undefined);
    fixture.video = {...fixture.video, state:2, progress:1, dayTimes:{progress:1,target:1}};
    fixture.coinBalance += 1499;
    interrupt('Complete');
    return reply({state:2, curTask:copy(fixture.video),
      prizes:[{win:true,rewardItem:{mark:'coin_fixture',name:'实际金币',amount:1499}}]});
  };
  signinSign = async options => {
    if (options.beforeSend) await options.beforeSend();
    fixture.signs++; fixture.signModes.push(options.mode); fixture.calls.push({kind:'sign', mode:options.mode});
    assert.equal(options.mode, 'VIDEO');
    if (fixture.denySign) return {success:false, code:'DECLINED'};
    if (!fixture.outerOnlySign) {
      fixture.signed = true;
      fixture.video = {...fixture.video, state:7, progress:1, dayTimes:{progress:1,target:1}};
    }
    interrupt('Sign');
    if (fixture.failAfterSign) { fixture.badQuery = true; return reply({}); }
    if (fixture.outerOnlySign) return reply({todaySigned:true, rewards:[]});
    if (fixture.confirmByQuery) return reply({rewards:[]});
    return reply({state:signinData(), rewards:[]});
  };
  // Exercise actual full/signin orchestration; unrelated task runners are not the subject here.
  runBigAward = runGames = runSearch = runDaily = async () => {};
  sleep = async () => {};
  const group = runSigninGroup;
  runSigninGroup = (...args) => { fixture.groupCalls++; return group(...args); };
  const clickRun = panelRun; let lastClick;
  panelRun = (mode, options) => { fixture.entries.push(mode); return lastClick = clickRun(mode, options); };
  // Generic receipt fixtures use only local guard replies, never a fetch or trigger call.
  async function receiptFixture(kind) {
    const savedGuard=guard, savedLedger=ledgerMark, savedReport=state.report, savedStop=state.stop;
    const report=state.report=newReport('full'), task={id:81501, name:'测试记录', module:'测试', event:'quark_motivational_video', state:1,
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
    setHome:fn=>{home=fn;}, setBigAward:fn=>{runBigAward=fn;}, run:mode=>run(mode),
    claim:tomorrowCoinClaim, setTomorrowClaim:fn=>{tomorrowCoinClaim=fn;},
    armEntryAuto, stopAll:()=>stopAll(), setEntryAutoEnabled,
    get entryTimerPending(){ return entryAutoTimer !== null; }};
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
    toggle(k,force) { const add = force === undefined ? !this.contains(k) : !!force; if (add) this.add(k); else this.remove(k); return add; }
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
  const fixture = {reads:0, queries:0, signs:0, completes:0, signModes:[], calls:[], ledgerMarks:[],
    groupCalls:0, unexpected:0, signed:false, entries:[], identityReads:0,
    account:{ut:'FAKE_UT_ONLY',kps:'FAKE_KPS_ONLY',uid:'FAKE_UID_ONLY'},
    bridgePings:0, groups:[{attributes:{module_name:'测试分类'},taskList:[row(81101,'已达标',{progress:1}), row(81102,'未支持',{event:'ui_fixture'})]}],
    video:row(81103,'签到视频任务',{publishId:11252}), coinBalance:43210};
  const window = new Element('window'); window.fixture = fixture; window.top = window;
  window.ucapi = {invoke(name) {
    if (name === 'account.getUserInfo') { fixture.identityReads++; return {kps_wg:fixture.account.kps,uid:fixture.account.uid}; }
    if (name === 'biz.ucparams') return {ut:fixture.account.ut};
    if (name === 'spam.sign') { fixture.signCalls=(fixture.signCalls||0)+1; return {output_text:'FAKE_SIGN'}; }
    fixture.unexpected++; throw Error('Unconfigured offline bridge ' + name);
  }};
  if (options.bridge !== 'missing') window.QfpDone = {autoDone() { fixture.bridgePings++; if (options.bridge === 'throw') throw Error('bridge fixture'); }};
  const noNetwork = () => { fixture.unexpected++; throw Error('Network disabled in UI regression'); };
  const storageApi = {getItem:k => storage.get(k) ?? null, setItem:(k,v) => storage.set(k,String(v)), removeItem:k => storage.delete(k)};
  Object.assign(window, {fetch:noNetwork, localStorage:storageApi, sessionStorage:storageApi});
  const location = new URL('https://b.quark.cn/apps/qk_rewards_center/routes/home');
  const noop = () => {}, noTimer = () => 1, timers = []; let nextTimer = 0;
  const later = (fn, ms) => { const timer = {id:++nextTimer, fn, ms, active:true}; timers.push(timer); return timer.id; };
  const cancel = id => { const timer = timers.find(t => t.id === id); if (timer) timer.active = false; };
  const ctx = {window, document, location, assert, localStorage:storageApi, sessionStorage:storageApi, URL, URLSearchParams, fetch:noNetwork,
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

  for (const entry of ['单独签到','一键','视频签到']) {
    const x=setup(); await x.click('刷新数据');
    const orig=x.original('去看视频',81103), wrong=x.original('观看签到视频',81199);
    await x.click(entry,entry === '一键' ? x.group('签到') : x.panel);
    assert.equal(x.fixture.groupCalls,1,entry);
    assert.equal(x.fixture.entries.at(-1),'signin');
    assert.equal(x.fixture.completes,1); assert.equal(x.fixture.signs,1);
    assert.deepEqual(x.fixture.signModes,['VIDEO']);
    assert.deepEqual(x.fixture.calls.filter(c=>c.kind!=='query').map(c=>c.kind),['complete','sign']);
    const completeAt=x.fixture.calls.findIndex(c=>c.kind==='complete');
    assert.equal(x.fixture.calls[completeAt-1].kind,'query','dynamic videoTaskId comes from this run');
    assert.equal(orig.clicks,0,entry); assert.equal(wrong.clicks,0); assert.equal(x.fixture.unexpected,0);
    assert.ok(x.fixture.identityReads>1,'forced identity checks use the fake account bridge');
    assert.equal(x.api.state.identity.uid,'FAKE_UID_ONLY');
    assert.equal(x.api.state.report.snapshot.todaySigned,true); assert.equal(x.api.state.todaySigned,true);
    assert.equal(x.api.state.report.signinConfirmed,true);
    assert.equal(x.api.state.report.taskRewards['81103'],1499);
    assert.deepEqual(x.fixture.ledgerMarks.filter(m=>m[0]==='signin').map(m=>m[2].code),['VIDEO']);
    assert.equal(x.panel.classList.contains('wfp-min'),false);
    assert.equal(x.api.state.report.steps.some(s=>s.code==='AWAITING_VIEW'),false);
    assert.equal(x.panel.textContent.includes('等待签到视频观看结果'),false);
    x.progress(2,2);
    await x.api.refreshSigninOnReturn(); x.progress(2,2);
    assert.equal(x.fixture.completes,1); assert.equal(x.fixture.signs,1,'return refresh never replays writes');
    assert.equal(x.api.state.signinVideoId,null); assert.equal(x.button('视频签到').disabled,true);
    assert.equal(x.fixture.bridgePings,0,'standalone/category/row is not a full completion event');
  }
  console.log('PASS signin: standalone, category and row use query → complete(value=1/no publishId) → VIDEO, server-confirmed progress and ledger; no player or replay');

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

  for (const scenario of ['unchecked','already-done','declined','stopped','unconfirmed','bad-query','ambiguous','absent','wrong-owner']) {
    const x=setup(); const original=x.original('观看签到视频',scenario==='wrong-owner'?81199:81103);
    const second = scenario==='ambiguous' ? x.original() : null;
    if (scenario==='absent') original.hidden=true;
    if (scenario==='already-done') x.fixture.video.state=7;
    await x.click('刷新数据');
    if(scenario==='unchecked') x.check('签到视频任务',false);
    if(scenario==='declined') x.fixture.denySign=true;
    if(scenario==='stopped') x.fixture.stopOnComplete=true;
    if(scenario==='unconfirmed') x.fixture.failAfterSign=true;
    if(scenario==='bad-query') x.fixture.badQuery=true;
    await x.click('单独签到');
    const noWrites=['unchecked','bad-query'].includes(scenario);
    const success=['already-done','ambiguous','absent','wrong-owner'].includes(scenario);
    assert.equal(x.fixture.completes,noWrites||scenario==='already-done'?0:1,scenario);
    assert.equal(x.fixture.signs,noWrites||scenario==='stopped'?0:1,scenario);
    assert.ok(x.fixture.signModes.every(mode=>mode==='VIDEO'),scenario);
    assert.equal(original.clicks,0,scenario); assert.equal(second?.clicks??0,0,scenario);
    assert.equal(x.fixture.unexpected,0,scenario);
    assert.equal(x.panel.classList.contains('wfp-min'),false,scenario);
    assert.equal(x.api.state.signinVideoId,null,scenario);
    assert.equal(x.fixture.ledgerMarks.filter(m=>m[0]==='signin').length,success?1:0,scenario+' server-confirmed ledger only');
    assert.equal(x.api.state.report.signinConfirmed===true,success,scenario);
    if (['declined','unconfirmed','bad-query'].includes(scenario)) assert.equal(x.api.state.report.ok,false,scenario);
    if (scenario==='stopped') assert.equal(x.api.state.report.stopReason,'USER_STOP');
    assert.equal(x.fixture.bridgePings,0,scenario);
  }
  console.log('PASS guards: unchecked/query failure writes nothing; complete state skips trigger; decline/stop/unconfirmed never invent signin; player DOM does not control protocol');
  {
    const x=setup(); x.fixture.confirmByQuery=true;
    await x.click('单独签到');
    assert.equal(x.api.state.report.signinConfirmed,true);
    assert.ok(x.api.state.report.steps.some(s=>s.name==='signin-confirm'&&s.ok));
    assert.deepEqual(x.fixture.ledgerMarks.filter(m=>m[0]==='signin').map(m=>m[2].code),['VIDEO']);
    assert.equal(x.fixture.signs,1); assert.equal(x.fixture.completes,1); assert.equal(x.fixture.bridgePings,0);
  }
  console.log('PASS confirmation: missing nested sign state requires a successful todaySigned=true query readback before signin ledger');
  for (const scenario of ['pending','already-signed','unchecked','completed','declined','account-change','stopped','bad-query','outer-ok','confirm-read-error']) {
    const x=setup();
    x.fixture.signed = scenario === 'already-signed';
    x.fixture.denySign = scenario === 'declined';
    x.fixture.changeOnComplete = scenario === 'account-change';
    x.fixture.stopOnComplete = scenario === 'stopped';
    x.fixture.outerOnlySign = scenario === 'outer-ok';
    x.fixture.failAfterSign = scenario === 'confirm-read-error';
    if (scenario === 'completed') x.fixture.video.state = 2;
    await x.click('刷新数据');
    if (scenario === 'unchecked') x.check('签到视频任务',false);
    if (scenario === 'bad-query') x.fixture.badQuery=true;
    const original=x.original();
    await x.click('全自动（最多 3 轮）');
    const shouldNotify = ['pending','already-signed','completed'].includes(scenario);
    const noWrites = ['already-signed','unchecked','bad-query'].includes(scenario);
    const interrupted = ['account-change','stopped'].includes(scenario);
    assert.equal(x.fixture.entries.at(-1),'full',scenario);
    assert.equal(x.fixture.groupCalls,['pending','completed'].includes(scenario)||interrupted?1:3,scenario+' real full rounds / early finish');
    assert.equal(x.fixture.completes,noWrites||scenario==='completed'?0:1,scenario);
    assert.equal(x.fixture.signs,noWrites||interrupted?0:1,scenario);
    assert.ok(x.fixture.signModes.every(mode=>mode==='VIDEO'),scenario+' never NORMAL');
    assert.equal(x.api.state.signinVideoId,null,scenario);
    assert.equal(x.api.state.report.signinConfirmed===true,shouldNotify,scenario);
    assert.equal(x.fixture.ledgerMarks.filter(m=>m[0]==='signin').length>0,shouldNotify,scenario+' signin ledger');
    const welfareNotice = x.panel.getAttribute('data-qfp-auto-done');
    assert.equal(x.fixture.bridgePings, shouldNotify ? 1 : 0, scenario + ' completion bridge wake count');
    if (shouldNotify) {
      assert.equal(x.api.state.todaySigned,true); assert.equal(x.api.state.report.snapshot.todaySigned,true);
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动完成回执已生成（DOM 已发布；native ACK 待确认；QfpDone=called）')),scenario+' explicit full receipt log');
      assert.match(welfareNotice, /^[0-9a-f]{24}:(0|[1-9][0-9]{0,7}):(-1|0|[1-9][0-9]{0,15})$/);
      assert.match(welfareNotice, /^.{12}2/);
      assert.equal(welfareNotice.split(':')[2], String(x.fixture.coinBalance), 'last home readback balance travels with the receipt');
      const restored = setup(x.storage);
      assert.equal(restored.panel.getAttribute('data-qfp-auto-done'), welfareNotice, 'welfare receipt survives reinjection');
      const expired = new Map(x.storage), rows = JSON.parse(expired.get('wfp_auto_done_v1'));
      rows[0][0] -= 121000; expired.set('wfp_auto_done_v1', JSON.stringify(rows));
      assert.equal(setup(expired).panel.getAttribute('data-qfp-auto-done'), '', 'expired welfare receipt is dropped');
    } else {
      assert.equal(welfareNotice, '', scenario + ' must not emit completion');
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动未生成完成回执：') &&
        line.includes(interrupted?'最终核验失败':'signin_pending')),scenario);
    }
    assert.equal(original.clicks,0,'automatic run never opens a player in the background');
    if (scenario==='account-change') assert.equal(x.api.state.report.stopReason,'ACCOUNT_CHANGED');
    if (scenario==='stopped') {
      assert.equal(x.api.state.report.stopReason,'USER_STOP');
      assert.ok(x.api.state.logs.some(line=>line.includes('全自动未生成完成回执：最终核验失败') && line.includes('已请求停止')));
    }
    if (scenario==='unchecked') { assert.equal(x.api.state.todaySigned,false); assert.equal(x.api.state.report.ok,true); }
    if (scenario==='bad-query') assert.ok(x.api.state.report.steps.some(s=>s.name==='readonly-signin'&&!s.ok));
    if (['declined','bad-query','outer-ok','confirm-read-error'].includes(scenario)) assert.equal(x.api.state.report.ok,false,scenario);
    if (scenario==='outer-ok') assert.equal(x.api.state.todaySigned,false,'outer OK/todaySigned cannot override false confirm query');
    if (scenario==='confirm-read-error') assert.equal(x.api.state.todaySigned,null,'failed confirmation is unknown, not signed');
    assert.equal(x.fixture.unexpected,0,scenario);
  }
  console.log('PASS full: query/complete/VIDEO once, already-signed zero writes; unchecked/initial read failure/outer OK/unconfirmed/stop/change cannot notify');

  // A successful VIDEO response is still not allowed to commit a ledger or notify after context loss.
  for (const phase of ['Complete','Sign']) for (const kind of ['stop','change']) {
    const x=setup(); x.fixture[kind+'On'+phase]=true;
    await x.click('全自动（最多 3 轮）');
    assert.equal(x.fixture.completes,1); assert.equal(x.fixture.signs,phase==='Sign'?1:0);
    assert.equal(x.api.state.report.stopReason,kind==='stop'?'USER_STOP':'ACCOUNT_CHANGED');
    assert.equal(x.fixture.ledgerMarks.some(m=>m[0]==='signin'),false);
    assert.equal(x.fixture.bridgePings,0); assert.equal(x.panel.getAttribute('data-qfp-auto-done'),'');
    assert.equal(x.fixture.unexpected,0);
  }
  console.log('PASS write-boundary guards: stop/account change after complete or VIDEO blocks subsequent writes, signin ledger and full completion');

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
    assert.match(x.panel.getAttribute('data-qfp-auto-done'),/^[0-9a-f]{24}:/,'held alone does not block a valid completion receipt');
    assert.equal(x.fixture.bridgePings,1);
    assert.ok(x.api.state.logs.some(line=>line.includes('held[81501(奖励未确认)]')),'held remains diagnostic');
  }
  console.log('PASS held diagnostics: held task does not block otherwise-valid completion receipt');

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
  {
    const date = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
    const x = setup();
    const body = JSON.stringify({bizDate: date});
    let captured = null;
    x.window.fetch = async (url, init) => {
      captured = {url, init};
      return {ok:true, status:200, url, json:async () => ({success:true, code:'OK', data:{
        bizDate:date, claimState:'CLAIMED', todayCoins:5000}})};
    };
    const result = await x.api.claim(date);
    assert.equal(result.data.claimState, 'CLAIMED');
    const u = new URL(captured.url);
    assert.equal(u.pathname, '/quark/welfare/v5/tomorrowCoin/claim');
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.body, body);
    assert.equal(u.searchParams.get('sign'), 'FAKE_SIGN');
    assert.equal(u.searchParams.get('appId'), 'play_f75a0b9b054a40219e882cc16681c3a6');
    assert.equal(u.searchParams.get('ut'), 'FAKE_UT_ONLY');
    assert.equal(u.searchParams.get('kps'), 'FAKE_KPS_ONLY');
    assert.match(u.searchParams.get('timestamp'), /^\d{13}$/);
    assert.match(u.searchParams.get('requestId'), /^[0-9a-f-]{36}$/);
    assert.equal(captured.init.headers['x-bx-sign-template'], 'biz1');
    assert.equal(captured.init.headers['x-bx-body-md5'], x.window.__welfare.md5(body));
    assert.equal(x.fixture.signCalls, 1);
    await assert.rejects(() => x.api.claim('2000-01-01'), /领取日期已失效/);
    assert.equal(x.fixture.signCalls, 1, 'stale bizDate never signs or posts');
    assert.equal(x.fixture.unexpected, 0);
  }
  console.log('PASS tomorrowCoin: real request uses bundle template ut,kps,appId,timestamp,requestId,bizDate; body\/md5\/sign match');

  {
    const date = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
    const x = setup();
    let claimState = 'CLAIMABLE', claimCalls = 0;
    x.api.setHome(async () => ({success:true, code:'OK', data:{coinBalance:43210,
      tomorrowCoin:{bizDate:date, claimState:claimState, todayCoins:5000, tomorrowCoins:6000, taskBonusCoins:88}}}));
    x.api.setTomorrowClaim(async bizDate => {
      claimCalls++; assert.equal(bizDate, date); claimState = 'CLAIMED';
      return {success:true, code:'OK', data:{bizDate:bizDate, claimState:'CLAIMED', todayCoins:5000}};
    });
    await x.click('刷新数据');
    assert.ok(x.byClass('wfp-status')[0].textContent.includes('回流宝箱：可领 +5000'));
    const btn = x.button('领宝箱'); assert.ok(btn); assert.equal(btn.disabled, false);
    await x.click('领宝箱');
    assert.equal(claimCalls, 1);
    assert.equal(x.api.state.tomorrowCoin.claimState, 'CLAIMED');
    assert.ok(x.byClass('wfp-status')[0].textContent.includes('回流宝箱：今日已领 +5000'));
    const done = x.button('宝箱已领'); assert.ok(done); assert.equal(done.disabled, true);
    assert.equal(JSON.stringify(x.api.state.report.rewards), JSON.stringify([{mark:'tomorrow_coin', name:'回流宝箱', amount:5000}]));
    const before = claimCalls;
    await x.api.run('tomorrow');
    assert.equal(claimCalls, before, 'CLAIMED home state skips the write');
    assert.equal(x.fixture.unexpected, 0);
  }
  console.log('PASS tomorrowCoin UI: claimable → claimed once; panel\/button\/reward updated; claimed state never repeats');

  {
    const date = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
    const x = setup(); x.fixture.signed = true; x.fixture.video.state = 2;
    let claimState = 'CLAIMABLE', claimCalls = 0;
    x.api.setHome(async () => ({success:true, code:'OK', data:{coinBalance:43210,
      tomorrowCoin:{bizDate:date, claimState:claimState, todayCoins:5000, tomorrowCoins:6000, taskBonusCoins:88}}}));
    x.api.setTomorrowClaim(async bizDate => {
      claimCalls++; claimState = 'CLAIMED';
      return {success:true, code:'OK', data:{bizDate:bizDate, claimState:'CLAIMED', todayCoins:5000}};
    });
    await x.click('全自动（最多 3 轮）');
    assert.equal(claimCalls, 1, 'full claims the treasure once');
    assert.match(x.panel.getAttribute('data-qfp-auto-done'), /^[0-9a-f]{24}:/, 'claim success still allows completion receipt');
    assert.equal(x.fixture.bridgePings, 1);
    assert.ok(x.api.state.logs.some(line => line.includes('3/7 回流宝箱')));
    assert.equal(x.fixture.unexpected, 0);
  }
  console.log('PASS tomorrowCoin full: 3/7 auto-claim once and completion receipt remains gated by the existing rules');
  // 8 秒进页等待期内点“停止全部”必须真正取消；且取消后那一次 stop 不能被下一次 run() 重置掉。
  {
    const y = setup();
    y.storage.set('wfp_entry_auto_enabled_v1', '1');
    y.api.setEntryAutoEnabled(true);
    y.api.armEntryAuto();
    assert.equal(y.api.entryTimerPending, true, 'entry auto must be armed before the stop test');
    assert.equal(y.api.stopAll(), true, 'stop during the waiting window reports a cancelled timer');
    assert.equal(y.api.entryTimerPending, false, 'stop must clear the pending entry-auto timer');
    assert.equal(y.fixture.unexpected, 0);
    // 等待期内停止后，即便 run() 被调用（例如定时器竞态），也不能发出任何请求。
    const posts = y.fixture.writes ? y.fixture.writes.length : 0;
    y.api.state.stop = true;
    await y.api.run('full').catch(() => {});
    assert.ok(y.api.state.logs.some(l => l.includes('已请求停止')), 'cancelled run must log the stop, not execute');
    assert.equal(y.fixture.writes ? y.fixture.writes.length : 0, posts, 'stopped run must not send any write request');
    console.log('PASS entry-auto: stop during the 8s window cancels the run and leaves nothing pending');
  }
  console.log('WELFARE_PANEL_OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
