'use strict';
// Pure Node fixtures; the deployed IIFE runs unmodified, without a browser, device or transport.
const assert = require('node:assert/strict');
const {test:nodeTest,after} = require('node:test');
// Same single-case protocol as the welfare fixtures; no-argument CLI still runs all cases.
const arg=process.argv[2] || '', listing=arg==='--qfp-list-cases', caseNo=/^--qfp-case=(\d+)$/.exec(arg);
const cases=[]; let passed=0;
function test(name,body) {
  const index=cases.push(name)-1;
  if(listing) return;
  if(!caseNo) return nodeTest(name,body);
  if(index===Number(caseNo[1])) nodeTest(name,async t=>{await body(t);passed++;});
}
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname,'release','farm.js'),'utf8');
const script = new vm.Script(source,{filename:'release/farm.js'});
const URL0 = 'https://b.quark.cn/apps/quark_baba_farm/routes/index';
const ID = 'eta-quark-farm-pilot', ALL = '一键签到并领取已可领奖励';
const SEL = 'qfp_task_selection_v1', ENTRY = 'qfp_entry_auto_enabled_v1', BOOK = 'qfp_farm_release_receipts_v1';
const DONE_ATTR = 'data-qfp-auto-done', OUT = 'qfp_farm_auto_done_v1', OTHER = 'wfp_auto_done_v1';
const EPOCH = new Date(2030,4,12,12).getTime();
const wire = p => p.d.getElementById(ID)?.getAttribute(DONE_ATTR) ?? null;
function doneEntries(p) {
  const raw = wire(p); if (raw === null) return [];
  const rows = raw.split(',').map(item => {
    const m = /^([0-9a-f]{24}):(0|[1-9][0-9]{0,7})$/.exec(item); assert.ok(m,'exact ASCII id:ms: '+item);
    const ms = Number(m[2]); assert.ok(ms <= 86400000);
    return {id:m[1],start:parseInt(m[1].slice(0,12),16),ms};
  });
  assert.ok(rows.length <= 8); assert.equal(new Set(rows.map(r => r.id)).size,rows.length);
  return rows;
}
const forbidden = [];
function allowKey(keys,k) { if (!keys.includes(k)) { forbidden.push('storage:'+k); assert.fail('unexpected key: '+k); } }
function trap(obj,key) {
  const fail = () => { forbidden.push(key); throw Error('unexpected surface: ' + key); };
  Object.defineProperty(obj,key,{get:fail,set:fail});
}
class Events {
  constructor() { this.handlers = new Map(); }
  addEventListener(k,fn) { if (!this.handlers.has(k)) this.handlers.set(k,[]); this.handlers.get(k).push(fn); }
  fire(k,isTrusted = true) { for (const fn of this.handlers.get(k) || []) fn({type:k,isTrusted,target:this}); }
}
// Only the selector grammar used by the asset. A new unsupported selector is a test failure.
function match(n,s) {
  if (s === '*') return true;
  if (/^\.[\w-]+$/.test(s)) return n.classList.contains(s.slice(1));
  const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(s);
  if (a) return a[2] === undefined ? n.hasAttribute(a[1]) : n.getAttribute(a[1]) === a[2];
  assert.match(s,/^[a-z][\w-]*$/); return n.tagName === s.toUpperCase();
}
class Node extends Events {
  constructor(tag,doc) {
    super(); this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.style = {}; this.css = {};
    this.attrs = new Map(); this.data = ''; this.parentElement = null;
    this.classList = {contains:k => (this.getAttribute('class') || '').split(/\s+/).includes(k)};
    if (doc) this.slot = doc.nodes.push(this);
  }
  setAttribute(k,v) { if (k === DONE_ATTR) this.doneWrites = (this.doneWrites || 0)+1; this.attrs.set(k,String(v)); } getAttribute(k) { return this.attrs.get(k) ?? null; }
  hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); }
  set id(v) { this.setAttribute('id',v); } get id() { return this.getAttribute('id'); }
  set hidden(v) { if (v) this.setAttribute('hidden',''); else this.removeAttribute('hidden'); } get hidden() { return this.hasAttribute('hidden'); }
  set disabled(v) { if (v) this.setAttribute('disabled',''); else this.removeAttribute('disabled'); } get disabled() { return this.hasAttribute('disabled'); }
  remove() { const a = this.parentElement?.children; if (a) a.splice(a.indexOf(this),1); this.parentElement = null; }
  append(...ns) { for (const n of ns) { n.remove(); n.parentElement = this; this.children.push(n); } }
  replaceChildren(...ns) { for (const c of this.children) c.parentElement = null; this.children = []; this.data = ''; this.append(...ns); }
  set textContent(v) { this.replaceChildren(); this.data = String(v); } get textContent() { return this.data + this.children.map(n => n.textContent).join(''); }
  attachShadow(opts) { assert.equal(opts.mode,'closed'); this.testShadow = new Node('shadow',this.doc); return this.testShadow; }
  matches(s) { return s.split(',').some(x => match(this,x.trim())); }
  querySelectorAll(s) { return this.children.flatMap(n => [...(n.matches(s) ? [n] : []),...n.querySelectorAll(s)]); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  closest(s) { for (let n = this; n; n = n.parentElement) if (n.matches(s)) return n; return null; }
  contains(e) { for (let n = e; n; n = n.parentElement) if (n === this) return true; return false; }
  getRootNode() { return this.parentElement ? this.parentElement.getRootNode() : this; }
  get isConnected() { return this.getRootNode() === this.doc; }
  getBoundingClientRect() { const left = this.offscreen ? -50 : 8 * (this.slot % 100), top = 8 * Math.floor(this.slot / 100); return {left,top,width:6,height:6,right:left+6,bottom:top+6}; }
  click() { this.doc.clicks.push(this); this.onPageClick?.(); }
}
function page(opts = {}) {
  class FakeXHR extends Events {
    open(method,url) { this.openArgs=[method,url]; this.responseURL=String(url); this.responseType=''; this.status=0; this.responseText=''; return 'opened'; }
  }
  const d = new Node('document'); d.nodes = []; d.clicks = []; d.hidden = false;
  d.createElement = t => new Node(t,d); d.documentElement = d.createElement('html'); d.append(d.documentElement);
  d.getElementById = id => d.querySelectorAll('[id]').find(n => n.id === id) || null;
  d.elementFromPoint = (x,y) => { const n = d.nodes[Math.floor(y / 8) * 100 + Math.floor(x / 8) - 1]; return n?.coveredBy || n || null; };
  trap(d,'cookie');
  function add(parent,tag,cls = '',label = '') {
    const n = d.createElement(tag); if (cls) n.setAttribute('class',cls); if (label) n.textContent = label; parent.append(n); return n;
  }
  if (!opts.noBody) d.body = add(d.documentElement,'body');
  const location = new URL(opts.url || URL0), window = new Events(); window.top = opts.frame ? {} : window;
  window.__INITIAL_PROPS__ = {initialProps:{initialData:{homeData:opts.home}}};
  window.XMLHttpRequest = FakeXHR;
  window.fetch = opts.fetchImpl || function(){ return Promise.reject(Error('unexpected page request')); };
  const timers = new Map(), observers = []; let timerId = 0, now = opts.epoch ?? EPOCH;
  const wall = () => opts.wallNow ? opts.wallNow(now) : now;
  function tick(delta) {
    const until = now + delta;
    for (;;) { const next = [...timers].sort((a,b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > until) break; now = next[1].at; timers.delete(next[0]); next[1].fn(); }
    now = until;
  }
  const local = opts.local || new Map(), session = opts.session || new Map();
  function store(map,allow) { return {getItem(k) { allowKey(allow,k); return map.get(k) ?? null; },
    setItem(k,v) { allowKey(allow,k); if (opts.noWrite || opts.failWrite === k) throw Error('storage full'); map.set(k,String(v)); }}; }
  const env = {window,document:d,location,URL,innerWidth:1000,innerHeight:900,
    getComputedStyle:n => ({display:'block',visibility:'visible',opacity:'1',pointerEvents:'auto',...n.css}),
    MutationObserver:class { constructor(fn) { this.fn = fn; } observe() { observers.push(this.fn); } },
    setTimeout(fn,ms) { assert.equal(typeof fn,'function'); timers.set(++timerId,{fn,at:now+ms}); return timerId; }, clearTimeout(id) { timers.delete(id); },
    ...(opts.monoNow ? {performance:{now:() => opts.monoNow(now)}} : {}),
    Date:class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return wall(); } },
    history:{replaceState(_s,_t,h) { assert.match(h,/^#qfp-auto=0&qfp-keep=[01]$/); location.hash = h; }},
    localStorage:store(local,[ENTRY,SEL]),sessionStorage:store(session,[BOOK,OUT])};
  for (const k of ['WebSocket','EventSource','navigator','Image','Worker','ucapi','Qfp','open','crypto']) { trap(window,k); trap(env,k); }
  vm.createContext(env,{codeGeneration:{strings:false,wasm:false}});
  const boot = () => script.runInContext(env,{timeout:2000});
  const shadow = () => d.getElementById(ID)?.testShadow;
  const button = label => { const b = shadow().querySelectorAll('button').find(n => n.textContent === label); assert.ok(b,label); return b; };
  const tap = (label,trusted = true) => button(label).fire('click',trusted);
  const repaint = () => { observers.forEach(f => f([])); tick(100); };
  const items = () => JSON.parse(session.get(BOOK) || '{"items":{}}').items;
  return {d,window,location,add,boot,tick,shadow,button,tap,repaint,items,local,session,observers,timers,now:wall,XMLHttpRequest:FakeXHR};
}
function sign(p,opts = {}) {
  const wrap = p.add(p.d.body,'div','sign-in-task-wrap');
  const row = p.add(wrap,opts.tag || 'div','sign-in-task-item start');
  const bubble = p.add(row,'span','sign-in-item-bubble','今日'); const b = p.add(row,'span','sign-in-day','可领取');
  const finish = () => { row.setAttribute('class','sign-in-task-item completed'); b.textContent = '已签到'; };
  return {row,bubble,b,wrap,finish};
}
function gift(p,tomorrow = false) {
  const row = p.add(p.d.body,'section',tomorrow ? 'tomorrow-gift' : 'multi-open-gift');
  const title = p.add(row,'h3','gift-title',tomorrow ? '明日礼包' : '施肥礼包');
  const status = p.add(row,'span','gift-status','可领取'), b = p.add(row,'button','','领取礼包');
  return {row,title,status,b,finish() { status.textContent = '已领取'; b.disabled = true; }};
}
function task(p,id,name = '每日任务',state = '可领取') {
  const list = p.taskList ||= p.add(p.d.body,'section','farm-task-list');
  const row = p.add(list,'div','task-item'); row.setAttribute('data-task-id',id);
  const title = p.add(row,'h3','task-name',name), status = p.add(row,'span','task-status',state), b = p.add(row,'button','','领取');
  return {list,row,title,status,b,finish() { status.textContent = '已领取'; b.disabled = true; }};
}
function blocked(p,label = ALL) {
  assert.equal(p.boot(),'QFP_READY'); assert.equal(p.button(label).disabled,true);
  p.tap(label); p.tap(ALL); p.tick(16000); assert.deepEqual(p.d.clicks,[]); assert.deepEqual(p.items(),{}); assert.equal(wire(p),null);
}

test('asset: one click sink and narrowly passive page-origin task response observation; no request or exported command',() => {
  assert.doesNotMatch(source,/\b(WebSocket|EventSource|sendBeacon|postMessage|Worker|Image|navigator|ucapi|Qfp|cookie|clipboard|eval|Function|import|require|crypto|atob|dispatchEvent|innerHTML|outerHTML|insertAdjacentHTML)\b/);
  assert.doesNotMatch(source,/window\s*\[|location\.\w+\s*=(?!=)|__QFP_|\b(?:href|src)\s*=|\.submit\s*\(/);
  assert.deepEqual([...source.matchAll(/\bwindow\.(\w+)/g)].map(x=>x[1]).filter((v,i,a)=>a.indexOf(v)===i).sort(),['XMLHttpRequest','__INITIAL_PROPS__','addEventListener','fetch','top']);
  assert.equal((source.match(/window\.fetch = observedFetch/g)||[]).length,1);
  assert.match(source,/proto\.open = function/);
  assert.deepEqual(source.match(/[\w.]+\.click\s*\(/g),['r.target.click(']);
  assert.deepEqual(source.match(/https?:\/\/[^'"\s]+/g),['https://b.quark.cn']);
});

test('ProxyPin-observed task-list schema: passively render sanitized rows, retain no token, bind no action',async()=>{
  const payload={success:true,code:'OK',data:{values:[
    {id:4802287,name:'去福利中心兑肥料',desc:'每天10点库存更新',event:'baba_click_event',progress:0,target:1,state:0,needReceive:false,token:'secret-token',url:'https://example.invalid/secret'},
    {id:1784983,name:'浏览广告得肥料',progress:0,target:10,state:0,needReceive:false,dayTimes:{progress:0,target:10},token:'another-secret'},
    {id:0,name:'invalid id',state:0,token:'ignored'}
  ]}};
  const p=page(); p.boot();
  const url='https://farm-server.quark.cn/task/queryTaskList?requestId=fixture';
  const xhr=new p.XMLHttpRequest(); assert.equal(xhr.open('GET',url),'opened');
  xhr.status=200; xhr.responseURL=url; xhr.responseText=JSON.stringify(payload); xhr.fire('load'); p.repaint();
  const text=p.shadow().textContent;
  assert.match(text,/去福利中心兑肥料/); assert.match(text,/浏览广告得肥料/);
  assert.match(text,/服务端任务已读取 · 原页控件未绑定，只读/); assert.doesNotMatch(text,/secret-token|another-secret|example\.invalid/);
  assert.equal(p.shadow().querySelectorAll('input').length,2); assert.ok(p.shadow().querySelectorAll('input').every(x=>x.disabled));
  assert.equal(p.button(ALL).disabled,true); p.tap(ALL); assert.deepEqual(p.d.clicks,[]);
  assert.equal([...p.local.values(),...p.session.values()].some(v=>String(v).includes('secret')),false);
  const signUrl='https://farm-server.quark.cn/task/querySignIn?requestId=fixture-sign';
  const signXhr=new p.XMLHttpRequest(); signXhr.open('GET',signUrl); signXhr.status=200; signXhr.responseURL=signUrl;
  signXhr.responseText=JSON.stringify({success:true,code:'OK',data:{todayCompleted:false,itemList:[],privateToken:'not-retained'}});
  signXhr.fire('load'); p.repaint(); assert.match(p.shadow().textContent,/服务端显示未签到，原页按钮未绑定/);
  assert.doesNotMatch(p.shadow().textContent,/not-retained/); assert.equal(p.button('签到').disabled,true); assert.deepEqual(p.d.clicks,[]);

  let fetchCalls=0; const response={ok:true,url,clone(){return {json:()=>Promise.resolve(payload)}}};
  const originalPromise=Promise.resolve(response), q=page({fetchImpl:function(){fetchCalls++;return originalPromise;}}); q.boot();
  assert.strictEqual(q.window.fetch(url),originalPromise,'return the original page promise unchanged');
  await originalPromise; await new Promise(resolve=>setImmediate(resolve)); q.repaint();
  assert.equal(fetchCalls,1); assert.match(q.shadow().textContent,/去福利中心兑肥料/); assert.deepEqual(q.d.clicks,[]);
});

test('exact host, route, port and top frame; duplicate or early host injection mounts once',() => {
  for (const url of [URL0+'x',URL0.replace('https:','http:'),URL0.replace('b.quark.cn','b.quark.cn.example'),URL0.replace('.cn','.cn:444'),URL0.replace('/index','/manure')]) {
    const p = page({url}); assert.equal(p.boot(),'QFP_SKIP'); assert.equal(p.shadow(),undefined);
  }
  assert.equal(page({frame:true}).boot(),'QFP_SKIP');
  const p = page({noBody:true}); assert.equal(p.boot(),'QFP_WAIT'); assert.equal(p.boot(),'QFP_WAIT');
  p.d.body = p.add(p.d.documentElement,'body'); p.d.fire('DOMContentLoaded'); assert.equal(p.boot(),'QFP_READY');
  assert.equal(p.observers.length,1); assert.equal(p.d.getElementById(ID).testShadow.querySelector('section').hidden,false);
});
test('original sign markup: plain day label, visible today bubble, durable reservation before click, no synthetic manual action',() => {
  const p = page(), s = sign(p,{tag:'button'}); s.b.onPageClick = () => { assert.deepEqual(p.items(),{sign:'pending'}); s.finish(); };
  p.boot(); assert.equal(p.button('签到').disabled,false); p.tap('签到',false); assert.equal(p.d.clicks.length,0);
  p.tap('签到'); p.tap('签到'); p.tick(2000); assert.deepEqual(p.d.clicks,[s.b]); assert.deepEqual(p.items(),{sign:'confirmed'}); assert.equal(wire(p),null);
});
test('sign ambiguity, absent scope/bubble, hidden, disabled, covered or mismatched days are read-only',() => {
  for (const change of [(p,s)=>sign(p),(p,s)=>s.bubble.remove(),(p,s)=>s.wrap.removeAttribute('class'),(p,s)=>s.b.hidden=true,
    (p,s)=>s.wrap.css.opacity='0',(p,s)=>s.b.coveredBy=p.d.body,(p,s)=>s.row.disabled=true,(p,s)=>s.b.offscreen=true,
    (p,s)=>s.row.setAttribute('class','sign-in-task-item completed start'),(p,s)=>s.b.textContent='立即开通',
    (p,s)=>p.add(s.row,'span','sign-in-day','可领取'),(p,s)=>p.add(s.row,'button','','另一个操作')]) {
    const p = page(), s = sign(p); change(p,s); blocked(p,'签到');
  }
});
test('serial batch keeps sign, both gifts and already-earned selected task; amounts are display-only',() => {
  const p = page({home:{gameInfo:{accountInfo:{happyPoint:0,todayGainPoint:38,wateringLeftTimes:7}},statistics:{dailyAppWateringCount:5},
    activityData:{multiOpenGift:{status:'CAN_RECEIVE',completeTimes:3,needTimes:3,round:1},tomorrowGift:{pointAmount:80,todayReceived:false}}}});
  const ok = [sign(p),gift(p),gift(p,true),task(p,'11','看视频得肥料')]; const waiting = task(p,'12','再看一段','待完成');
  ok.forEach(r => r.b.onPageClick = r.finish); p.boot(); p.tap(ALL); p.tick(7000);
  assert.deepEqual(p.d.clicks,ok.map(r => r.b)); assert.ok(!p.d.clicks.includes(waiting.b));
  assert.deepEqual(p.items(),{sign:'confirmed',multi:'confirmed',tomorrow:'confirmed','t:11':'confirmed'});
  assert.match(p.shadow().textContent,/肥料：0\n今日获取肥料：38/); assert.match(p.shadow().textContent,/本标签今日触发 4 · 原页已确认 4/);
  p.tap(ALL); assert.equal(p.d.clicks.length,4);
});
test('gift needs its own explicit ready state, known identity and one control; snapshot alone never starts a claim',() => {
  for (const change of [(p,g)=>g.status.remove(),(p,g)=>g.status.textContent='已完成',
    (p,g)=>g.b.append(g.status),(p,g)=>g.title.textContent='其它礼包',(p,g)=>gift(p),
    (p,g)=>p.add(g.row,'button','','领取'),(p,g)=>g.b.textContent='领取后开通',
    (p,g)=>{g.status.textContent='';p.add(g.status,'span','','可领取').hidden=true;}]) {
    const p = page({home:{gameInfo:{},activityData:{multiOpenGift:{status:'CAN_RECEIVE'}}}}), g = gift(p); change(p,g); blocked(p,'领取施肥礼包');
  }
  const h = JSON.parse(readFileSync(join(__dirname,'fixtures','tomorrow-gift-received.json'),'utf8')).data;
  const p = page({home:h}); gift(p,true); blocked(p,'领明日礼包'); assert.match(p.shadow().textContent,/15600（今日已领）/);
  const noDom = page({home:{gameInfo:{},activityData:{multiOpenGift:{status:'CAN_RECEIVE'}}}}); blocked(noDom);
});
test('unscoped, duplicate IDs/controls/lists, nested rows, partial progress and unknown status never activate',() => {
  for (const change of [(p,t)=>p.d.body.append(t.row),(p,t)=>t.list.setAttribute('class','task-list'),(p,t)=>task(p,'7'),
    (p,t)=>p.add(p.d.body,'div','farm-task-list'),(p,t)=>p.add(t.row,'div','task-item'),(p,t)=>t.row.removeAttribute('data-task-id'),
    (p,t)=>t.row.setAttribute('data-task-id','1e6'),(p,t)=>t.status.textContent='已完成',(p,t)=>t.status.textContent='pending',(p,t)=>t.row.setAttribute('data-task-state','pending'),
    (p,t)=>p.add(t.row,'span').setAttribute('data-claimable','false'),(p,t)=>p.add(t.list,'dialog').append(t.row),
    (p,t)=>p.add(t.row,'section').append(t.b),
    (p,t)=>t.row.setAttribute('data-state','unknown'),(p,t)=>t.b.setAttribute('aria-label','下一步'),(p,t)=>p.add(t.row,'span','task-progress','1/3'),
    (p,t)=>p.add(t.row,'span','task-status','可领取'),(p,t)=>p.add(t.row,'button','','领取'),(p,t)=>t.status.remove(),(p,t)=>t.b.coveredBy=p.d.body]) {
    const p = page(), t = task(p,'7'); change(p,t); blocked(p);
  }
});
test('no commercial action, navigation, external requirement, confirmation form, or contradictory action hint',() => {
  const changes = [ ...['订购','购买','支付','开通','去观看','继续观看','去挑战','打开App后领取'].map(s => (p,t)=>t.title.textContent=s),
    (p,t)=>t.b.textContent='支付并领取',(p,t)=>t.b.setAttribute('data-action','subscribe'),(p,t)=>t.b.setAttribute('data-action','open-other'),
    (p,t)=>t.b.setAttribute('data-url','other'),(p,t)=>t.b.setAttribute('form','other'),(p,t)=>t.b.setAttribute('type','submit'),
    (p,t)=>t.b.setAttribute('aria-haspopup','dialog'),(p,t)=>t.b.setAttribute('title','开通'),(p,t)=>t.row.setAttribute('aria-label','会员专享'),
    (p,t)=>p.add(t.row,'a').append(t.b),(p,t)=>p.add(p.d.body,'form').append(t.list),
    (p,t)=>{const d=p.add(p.d.body,'dialog','','支付');d.append(t.list);},(p,t)=>p.add(p.d.body,'div','checkout').append(t.list) ];
  for (const change of changes) { const p=page(),t=task(p,'5'); change(p,t); blocked(p); }
});
test('stored opt-outs reused; user deselection persists and is checked again before the next click',() => {
  const local = new Map([[SEL,'{"12":false}']]), p = page({local}); const a = task(p,'11'), b = task(p,'12'), c = task(p,'13');
  a.b.onPageClick = a.finish; p.boot(); let checks = p.shadow().querySelectorAll('input');
  assert.deepEqual(checks.map(n=>n.checked),[true,false,true]); p.tap(ALL); checks = p.shadow().querySelectorAll('input');
  checks[2].checked = false; checks[2].fire('change'); p.tick(4000);
  assert.deepEqual(p.d.clicks,[a.b]); assert.ok(!p.d.clicks.includes(b.b) && !p.d.clicks.includes(c.b));
  assert.deepEqual(JSON.parse(local.get(SEL)),{'12':false,'13':false});
  const q = page({local}); task(q,'13'); q.boot(); assert.equal(q.shadow().querySelector('input').checked,false);
});
test('no timeout retry, no continuation after unknown; an eventual same-card confirmation is read-only',() => {
  const p = page(), a = gift(p), b = task(p,'15'); p.boot(); p.tap(ALL); p.tick(20000); p.tap('领取施肥礼包');
  assert.deepEqual(p.d.clicks,[a.b]); assert.deepEqual(p.items(),{multi:'pending'}); assert.match(p.shadow().textContent,/触发 1 · 原页已确认 0/);
  a.finish(); p.repaint(); p.tick(5000); assert.deepEqual(p.items(),{multi:'confirmed'}); assert.ok(!p.d.clicks.includes(b.b));
  assert.equal(wire(p),null); assert.equal(p.session.has(OUT),false);
});
test('stop or a thrown page handler keeps the reservation, including reload of the same tab',() => {
  for (const throws of [false,true]) {
    const session = new Map(), p=page({session}), a=gift(p); task(p,'2'); if (throws) a.b.onPageClick=()=>{throw Error('fixture');};
    p.boot(); p.tap(ALL); if (!throws) p.tap('停止'); p.tick(20000); assert.deepEqual(p.d.clicks,[a.b]);
    const q=page({session}); gift(q); q.boot(); q.tap('领取施肥礼包'); q.tick(10000); assert.deepEqual(q.d.clicks,[]); assert.deepEqual(q.items(),{multi:'pending'}); assert.equal(wire(p),null); assert.equal(wire(q),null);
  }
});
test('per-step identity and state recheck; never click a replacement, a new item, or a now-ineligible control',() => {
  for (const change of [(p,b)=>{b.row.remove();task(p,'2');},(p,b)=>{b.b.remove();p.add(b.row,'button','','领取');},
    (p,b)=>b.title.textContent='新任务',(p,b)=>b.status.textContent='待完成',(p,b)=>b.b.textContent='支付']) {
    const p=page(),a=gift(p),b=task(p,'2'); a.b.onPageClick=a.finish; p.boot(); p.tap(ALL); change(p,b); task(p,'3'); p.tick(3000);
    assert.deepEqual(p.d.clicks,[a.b]); assert.equal(wire(p),null,'silently skipped a still-selected planned row');
  }
});
test('opt-in entry checks once at 8 s; default, cancelled countdown and background do not start',() => {
  const p=page(),s=sign(p); p.boot(); p.tick(9000); assert.deepEqual(p.d.clicks,[]); p.tap('进农场自动：关');
  p.tick(7999); assert.deepEqual(p.d.clicks,[]); p.tick(1); assert.deepEqual(p.d.clicks,[s.b]); p.tick(30000); assert.equal(p.d.clicks.length,1);
  for (const cancel of [q=>q.tap('停止'),q=>q.tap('进农场自动：开'),q=>{q.d.hidden=true;q.d.fire('visibilitychange');q.d.hidden=false;q.d.fire('visibilitychange');},q=>q.window.fire('pagehide')]) {
    const q=page({local:new Map([[ENTRY,'1']])}); sign(q); q.boot(); cancel(q); q.tick(20000); assert.deepEqual(q.d.clicks,[]);
  }
});
test('route/frame/foreground and local-day changes fence the running batch',() => {
  for (const change of [p=>p.location.pathname='/other',p=>p.location.hash='#/checkout',p=>p.window.top={},p=>p.d.hidden=true,p=>p.window.fire('pagehide')]) {
    const p=page(), a=gift(p); task(p,'2'); a.b.onPageClick=a.finish; p.boot(); p.tap(ALL); change(p); p.tick(12000); assert.deepEqual(p.d.clicks,[a.b]); assert.equal(wire(p),null);
  }
  const p=page(); sign(p); p.boot(); p.tick(86400000); p.tap('签到'); assert.deepEqual(p.d.clicks,[]);
});
test('ledger parse/write errors cause no page click; unreadable selection does not select a task',() => {
  for (const opts of [{session:new Map([[BOOK,'{broken']])},{noWrite:true}]) {
    const p=page(opts); sign(p); p.boot(); p.tap('签到'); p.tick(2000); assert.deepEqual(p.d.clicks,[]);
  }
  const p=page({local:new Map([[SEL,'false']])}); task(p,'4'); blocked(p);
});
test('ambiguous receipt or new row after click does not count and the batch stops',() => {
  for (const change of [(p,g)=>{g.status.textContent='已领取';},(p,g)=>{g.row.remove();gift(p).finish();},
    (p,g)=>{g.finish();g.row.setAttribute('data-state','pending');}]) {
    const p=page(),g=gift(p);task(p,'2');g.b.onPageClick=()=>change(p,g);p.boot();p.tap(ALL);p.tick(12000);
    assert.deepEqual(p.d.clicks,[g.b]);assert.deepEqual(p.items(),{multi:'pending'});
  }
});
test('failed preference persistence cancels the batch and preserves an in-page opt-out',() => {
  const local=new Map(),p=page({local}),a=gift(p),b=task(p,'9');a.b.onPageClick=a.finish;
  p.boot();p.tap(ALL);local.set=()=>{throw Error('storage full');};const c=p.shadow().querySelector('input');c.checked=false;c.fire('change');
  p.tick(4000);p.tap(ALL);p.tick(2000);assert.deepEqual(p.d.clicks,[a.b]);assert.ok(!p.d.clicks.includes(b.b));
  assert.equal(p.shadow().querySelector('input').checked,false);
});
test('cleared tab storage cannot restart an unresolved action in the same document',() => {
  const p=page(),s=sign(p);p.boot();p.tap('签到');p.tap('停止');p.session.clear();p.repaint();p.tap('签到');p.tap(ALL);
  assert.deepEqual(p.d.clicks,[s.b]);
});
test('panel collapser and keep-screen work without an original-page action or navigating away',() => {
  const p=page(); p.boot(); const box=p.shadow().querySelector('section'); p.tap('农场助手'); assert.equal(box.hidden,true);
  p.tap('农场助手'); p.tap('防熄屏：关'); assert.equal(p.location.href,URL0+'#qfp-auto=0&qfp-keep=1'); p.tap('防熄屏：开');
  assert.equal(p.location.href,URL0+'#qfp-auto=0&qfp-keep=0'); assert.deepEqual(p.d.clicks,[]);
});
test('full completion: button, independent same-wall-ms runs, monotonic/clamped time, refresh and empty-plan dedup',() => {
  let offset=0, scale=1.5;
  const p=page({wallNow:n=>n-offset,monoNow:n=>(n-EPOCH)*scale+.125}), a=gift(p);
  task(p,'86','待完成任务','待完成'); // Not in this plan; unrelated unknowns must not veto the run.
  a.b.onPageClick=a.finish; p.boot(); p.tick(4300); const start=p.now();
  p.tap(ALL,false); assert.equal(wire(p),null); p.tap(ALL); p.tick(699); assert.equal(wire(p),null);
  p.tick(1); const [first]=doneEntries(p); assert.equal(first.start,start); assert.equal(first.ms,1050);
  const b=task(p,'87'); b.b.onPageClick=b.finish; p.repaint();
  offset=p.now()-start; scale=1000000; // Simulate the same Unix start again, not the same elapsed clock.
  p.tap(ALL); p.tick(700); const [again,second]=doneEntries(p);
  assert.deepEqual(again,first); assert.equal(second.start,start); assert.notEqual(second.id,first.id); assert.equal(second.ms,86400000);
  const before=wire(p), cached=p.session.get(OUT); p.tap(ALL); p.boot(); p.repaint(); p.window.fire('pageshow'); p.tick(9000);
  assert.deepEqual(p.d.clicks,[a.b,b.b]); assert.equal(wire(p),before); assert.equal(p.session.get(OUT),cached);
  assert.equal(p.d.getElementById(ID).doneWrites,2);
});
test('entry completion: timer starts at dispatch; same-tab restoration never reruns or renews, no cross-flow/route replay',() => {
  const foreign=JSON.stringify([[EPOCH,'000000000001200000000000:99']]), session=new Map([[OTHER,foreign]]);
  const p=page({local:new Map([[ENTRY,'1']]),session}), s=sign(p); s.b.onPageClick=s.finish; p.boot(); p.tick(7999);
  assert.equal(wire(p),null); assert.deepEqual(p.d.clicks,[]); p.tick(1); assert.deepEqual(p.d.clicks,[s.b]);
  const start=p.now(); p.tick(700); const [only]=doneEntries(p); assert.equal(only.start,start); assert.equal(only.ms,700);
  const value=wire(p), cache=session.get(OUT), end=p.now(); assert.equal(session.get(OTHER),foreign);
  const q=page({epoch:end+119900,session}); sign(q); q.boot(); q.boot(); q.repaint(); q.tick(9000);
  assert.equal(wire(q),value); assert.equal(q.d.getElementById(ID).doneWrites,1); assert.deepEqual(q.d.clicks,[]); assert.equal(session.get(OUT),cache);
  const expired=page({epoch:end+120001,session}); expired.boot(); assert.equal(wire(expired),null);
  const away=page({epoch:end,session,url:URL0+'#/other'}); away.boot(); assert.equal(wire(away),null);
});
test('completion FIFO: evict oldest only, cache-write failure leaves original click and host channel intact',() => {
  const seed=Array.from({length:8},(_,i)=>[EPOCH-1,'0000000000011'+i.toString(16).padStart(11,'0')+':0']);
  const raw=JSON.stringify(seed), p=page({session:new Map([[OUT,raw]]),failWrite:OUT}), g=gift(p); g.b.onPageClick=g.finish;
  p.boot(); assert.equal(doneEntries(p).length,8); p.tap(ALL); p.tick(700);
  const kept=wire(p).split(','); assert.deepEqual(kept.slice(0,7),seed.slice(1).map(r=>r[1]));
  assert.equal(doneEntries(p).length,8); assert.equal(doneEntries(p).at(-1).ms,700); assert.deepEqual(p.d.clicks,[g.b]); assert.equal(p.session.get(OUT),raw);
});
test('farm completion attribution: observed account/query change latches silent even when business receipt is valid',() => {
  for (const mode of ['dom','home','query','popstate','read-error']) {
    const info={userId:'A'}, p=page({home:{gameInfo:{accountInfo:info}}}), g=gift(p); g.b.onPageClick=g.finish;
    const change=v=>{ if (mode==='dom') p.d.documentElement.setAttribute('data-account-id',v);
      else if (mode==='home') info.userId=v; else p.location.search='?account='+v; };
    change('A'); p.boot(); p.tap(ALL);
    if (mode==='read-error') {
      const props=p.window.__INITIAL_PROPS__;
      Object.defineProperty(p.window,'__INITIAL_PROPS__',{configurable:true,get(){throw Error('fixture read error');}});
      assert.throws(()=>p.repaint(),/fixture read error/);
      Object.defineProperty(p.window,'__INITIAL_PROPS__',{value:props});
    } else {
      change('B'); if (mode==='popstate') p.window.fire('popstate'); else p.repaint(); change('A');
    }
    p.tick(2000);
    assert.deepEqual(p.d.clicks,[g.b]); assert.deepEqual(p.items(),{multi:'confirmed'}); assert.equal(wire(p),null);
  }
});
test('single gift actions and an empty full batch never publish a completion',() => {
  const p=page(), a=gift(p), b=gift(p,true); a.b.onPageClick=a.finish; b.b.onPageClick=b.finish; p.boot();
  p.tap('领取施肥礼包'); p.tick(1000); p.tap('领明日礼包'); p.tick(1000); p.tap(ALL); p.repaint();
  assert.deepEqual(p.d.clicks,[a.b,b.b]); assert.deepEqual(p.items(),{multi:'confirmed',tomorrow:'confirmed'});
  assert.equal(wire(p),null); assert.equal(p.session.has(OUT),false);
});
if(listing) console.log('QFP_CASE_PLAN '+JSON.stringify(cases));
else after(()=>{
  assert.deepEqual(forbidden,[],'no forbidden capability or storage key touched');
  if(caseNo){assert.equal(passed,1,'the requested case must actually pass');console.log('QFP_CASE_PASSED '+caseNo[1]);}
});
