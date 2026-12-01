'use strict';
// Runs the unmodified release expression in a local DOM model. No browser, APK or dependencies.
const {test:nodeTest,after} = require('node:test');
// On a phone, isolate native allocations from each VM-heavy UI case. Default CLI behavior is unchanged.
const arg=process.argv[2] || '', listing=arg==='--qfp-list-cases', caseNo=/^--qfp-case=(\d+)$/.exec(arg);
const cases=[]; let passed=0, pages=0;
function test(name,body) {
  const index=cases.push(name)-1;
  if(listing) return;
  if(!caseNo) return nodeTest(name,body);
  if(index===Number(caseNo[1])) nodeTest(name,async t=>{await body(t);passed++;});
}
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname,'release/welfare.js'),'utf8');
const script = new vm.Script(source,{filename:'release/welfare.js'});
const HOME = 'https://b.quark.cn/apps/qk_rewards_center/routes/home';
const ALL = '全自动（最多 3 轮）', SEL = 'wfp_task_selection_v1', TEXT = 'wfp_release_text_selection_v1', BOOK = 'wfp_release_attempts_v1';
const ENTRY = 'wfp_entry_auto_enabled_v1', ENTRY_ON = '进福利中心自动：开', ENTRY_OFF = '进福利中心自动：关';
const DONE_ATTR = 'data-qfp-auto-done', OUT = 'wfp_auto_done_v1', OTHER = 'qfp_farm_auto_done_v1';
const EPOCH = new Date(2030,4,12,12).getTime();
const wire = p => p.d.getElementById('wfp-panel')?.getAttribute(DONE_ATTR) ?? null;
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
function trap(obj,k) {
  const fail = () => { forbidden.push(k); throw Error('unexpected access: '+k); };
  Object.defineProperty(obj,k,{get:fail,set:fail});
}
class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(k,fn,options) {
    if (!this.listeners.has(k)) this.listeners.set(k,[]);
    this.listeners.get(k).push({fn,once:!!options?.once});
  }
  fire(k,trusted=true) {
    for (const x of [...(this.listeners.get(k) || [])]) {
      if (x.once) this.listeners.set(k,this.listeners.get(k).filter(v => v !== x));
      x.fn({type:k,target:this,isTrusted:trusted});
    }
  }
}
// A strict subset of selector syntax. An unsupported selector fails, rather than matching all nodes.
const selectors = new Map();
function matcher(s) {
  if (selectors.has(s)) return selectors.get(s);
  const parts = s.split(',').map(t => {
    if (t === '*') return () => true;
    if (/^\.[\w-]+$/.test(t)) return e => (e.getAttribute('class') || '').split(/\s+/).includes(t.slice(1));
    const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(t);
    if (a) return e => a[2] === undefined ? e.hasAttribute(a[1]) : e.getAttribute(a[1]) === a[2];
    assert.match(t,/^[a-z][\w-]*$/); return e => e.tagName === t.toUpperCase();
  });
  const fn = e => parts.some(p => p(e)); selectors.set(s,fn); return fn;
}
class Element extends Events {
  constructor(tag,doc) {
    super(); this.doc=doc; this.nodeType=1; this.tagName=tag.toUpperCase(); this.attrs=new Map(); this.childNodes=[];
    this.parentElement=null; this.style={display:''}; this.css={}; this.slot=doc ? doc.slots.push(this)-1 : -1;
  }
  get children() { return this.childNodes.filter(n => n.nodeType===1); }
  getAttributeNames() { return [...this.attrs.keys()]; }
  hasAttribute(k) { return this.attrs.has(k); } getAttribute(k) { return this.attrs.get(k) ?? null; }
  setAttribute(k,v) { if (k===DONE_ATTR) this.doneWrites=(this.doneWrites||0)+1; this.attrs.set(k,String(v)); } removeAttribute(k) { this.attrs.delete(k); }
  set id(v) { this.setAttribute('id',v); } get id() { return this.getAttribute('id'); }
  set hidden(v) { if(v) this.setAttribute('hidden',''); else this.removeAttribute('hidden'); } get hidden() { return this.hasAttribute('hidden'); }
  set disabled(v) { if(v) this.setAttribute('disabled',''); else this.removeAttribute('disabled'); } get disabled() { return this.hasAttribute('disabled'); }
  get textContent() { return this.childNodes.map(n => n.nodeType===3 ? n.nodeValue : n.textContent).join(''); }
  set textContent(v) { this.replaceChildren(); if (String(v)) this.append(String(v)); }
  append(...ns) {
    for (let n of ns) {
      if (typeof n === 'string') n={nodeType:3,nodeValue:n}; else n.remove();
      n.parentElement=this; this.childNodes.push(n);
    }
  }
  remove() { if(this.parentElement) this.parentElement.childNodes=this.parentElement.childNodes.filter(c => c!==this); this.parentElement=null; }
  replaceChildren(...ns) { this.childNodes.forEach(n => {n.parentElement=null;}); this.childNodes=[]; this.append(...ns); }
  attachShadow(opts) { assert.equal(opts.mode,'closed'); const root=new Element('shadow',this.doc); root.host=this; this.fixtureShadow=root; return root; }
  getRootNode() { return this.parentElement ? this.parentElement.getRootNode() : this; }
  get isConnected() { const r=this.getRootNode(); return r===this.doc || !!r.host?.isConnected; }
  contains(n) { for(;n;n=n.parentElement) if(n===this) return true; return false; }
  matches(s) { return matcher(s)(this); }
  closest(s) { const m=matcher(s); for(let n=this;n&&n.nodeType===1;n=n.parentElement) if(m(n)) return n; return null; }
  querySelectorAll(s) { const m=matcher(s), out=[]; (function walk(p) {for(const n of p.children){if(m(n))out.push(n);walk(n);}})(this); return out; }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  getBoundingClientRect() {
    const left=this.offscreen?-40:(this.slot%100)*8, top=Math.floor(this.slot/100)*8;
    return {left,top,width:6,height:6,right:left+6,bottom:top+6};
  }
  click() { this.doc.clicks.push(this); this.onOriginalClick?.(); }
}
function page(o={}) {
  if (++pages%3===0 && typeof globalThis.gc==='function') globalThis.gc();
  const d=new Element('document'); d.nodeType=9; d.slots=[]; d.clicks=[]; d.hidden=false; d.visibilityState='visible';
  let focus=true; d.hasFocus=()=>focus;
  d.createElement=t=>new Element(t,d);
  const add=(parent,tag,s,attrs={})=>{const n=d.createElement(tag);if(s)n.textContent=s;for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent.append(n);return n;};
  d.documentElement=add(d,'html'); if(!o.noBody)d.body=add(d.documentElement,'body');
  if(o.account!==null)d.documentElement.setAttribute('data-account-id',o.account ?? 'fixture-A');
  d.getElementById=id=>d.querySelectorAll('[id]').find(n=>n.id===id) || null;
  d.elementFromPoint=(x,y)=>{const n=d.slots[100*Math.floor(y/8)+Math.floor(x/8)];return n?.coveredBy || n || null;};
  d.createRange=()=>{let text;return {selectNodeContents(t){assert.equal(t.nodeType,3);text=t;},getClientRects(){return text.inkRects ?? [text.parentElement.getBoundingClientRect()];}};};
  const window=new Events(), location=new URL(o.url || HOME);window.top=o.frame?{}:window;window.navigation=new Events();
  const timers=new Map(),observations=[];let tid=0,now=o.epoch ?? EPOCH;
  const wall=()=>o.wallNow ? o.wallNow(now) : now;
  const tick=ms=>{const until=now+ms;let steps=0;for(;;){const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next||next[1].at>until)break;assert.ok(++steps<300,'bounded virtual time');now=next[1].at;timers.delete(next[0]);next[1].fn();}now=until;};
  const local=o.local || new Map(), session=o.session || new Map();
  const store=(map,allowed)=>({getItem(k){allowKey(allowed,k);return map.get(k)??null;},setItem(k,v){allowKey(allowed,k);if(o.failWrite===k)throw Error('storage full');map.set(k,String(v));}});
  const env={document:d,window,location,innerWidth:900,innerHeight:800,
    localStorage:store(local,[SEL,TEXT,ENTRY]), sessionStorage:store(session,[BOOK,OUT]),
    getComputedStyle:n=>({display:n.style.display||'block',visibility:'visible',opacity:'1',pointerEvents:'auto',...n.css}),
    MutationObserver:class {constructor(fn){this.fn=fn;} observe(){observations.push(this.fn);}},
    ...(o.monoNow ? {performance:{now:()=>o.monoNow(now)}} : {}),
    Date:class extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return wall();}},
    setTimeout(fn,ms){assert.equal(typeof fn,'function');timers.set(++tid,{at:now+ms,fn});return tid;},clearTimeout(id){timers.delete(id);}};
  trap(d,'cookie');
  for(const k of ['fetch','XMLHttpRequest','WebSocket','EventSource','navigator','Image','Worker','open','ucapi','Qfp','history','postMessage','__INITIAL_PROPS__']){trap(window,k);trap(env,k);}
  vm.createContext(env,{codeGeneration:{strings:false,wasm:false}});
  const boot=()=>script.runInContext(env,{timeout:3000});
  const shadow=()=>d.getElementById('wfp-panel')?.fixtureShadow;
  const button=s=>{const b=shadow().querySelectorAll('button').find(n=>n.textContent===s);assert.ok(b,'panel button: '+s);return b;};
  const tap=(s,trusted=true)=>button(s).fire('click',trusted);
  const box=name=>{const c=shadow().querySelectorAll('input').find(n=>n.getAttribute('aria-label')==='自动任务：'+name);assert.ok(c,'checkbox: '+name);return c;};
  const check=(name,on)=>{const c=box(name);assert.equal(c.disabled,false);c.checked=on;c.fire('change');};
  const progress=(done,total)=>{const stats=shadow().querySelector('pre').textContent;assert.match(stats,new RegExp('任务进度：'+done+'/'+total+'\\n'));assert.ok(stats.includes('待做任务：'+(total-done)+' 条'),stats);};
  const paint=()=>{for(const fn of observations)fn([{target:d.body}]);tick(121);};
  const active=v=>{focus=v;window.fire(v?'focus':'blur');};
  return {o,d,add,boot,tick,window,location,timers,observations,active,shadow,button,tap,check,box,progress,paint,local,session,now:wall,
    notes:()=>shadow().querySelector('[role="status"]').textContent,book:()=>JSON.parse(session.get(BOOK)||'{"items":[]}').items};
}
function card(p,{id='41',name='每日签到',state='',action='立即签到',plain=false,parent=p.d.body,tag='div'}={}) {
  const row=p.add(parent,tag,'',id===null?{}:{'data-task-id':id});
  const title=p.add(row,plain?'span':'h3',name);
  let stateNode=state?p.add(row,'span',state,plain?{}:{'class':'task-status'}):null;
  const b=action?p.add(row,plain?'div':'button',action):null;
  function finish(label) { if(!stateNode) stateNode=p.add(row,'span',label);else stateNode.textContent=label;b?.remove(); }
  return {row,title,b,finish,get s(){return stateNode;}};
}
const video=p=>card(p,{id:'42',name:'签到视频任务',action:'去看视频'});
const claim=(p,over={})=>card(p,{id:'43',name:'本地任务奖励',state:'可领取',action:'领取奖励',...over});
const one=(p,over={})=>card(p,{id:'44',name:'每日福利任务',action:'一键完成',...over});
function inert(p) { assert.equal(p.boot(),'WFP_READY');assert.equal(p.button(ALL).disabled,true);for(const s of ['单独签到','签到',ALL,'刷新数据'])p.tap(s);p.tick(10000);assert.equal(p.d.clicks.length,0);assert.deepEqual(p.book(),[]);assert.equal(wire(p),null); }
function clicks(p,...nodes) {assert.equal(p.d.clicks.length,nodes.length,'original click count');nodes.forEach((n,i)=>assert.ok(p.d.clicks[i]===n,'wrong original control at click #'+i));}

test('asset surface: one original click sink, one exact URL, no request, observation hooks on transports, navigation or code loader',()=>{
  assert.doesNotMatch(source,/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|Worker|Image|navigator|ucapi|Qfp|cookie|clipboard|eval|Function|import|require|dispatchEvent|postMessage|innerHTML|outerHTML|insertAdjacentHTML|history)\b/);
  assert.doesNotMatch(source,/\b(?:href|src)\s*=(?!=)|\.submit\s*\(|(?:window|location)\.[\w$]+\s*=(?!=)|window\s*\[/);
  assert.deepEqual(source.match(/[\w.]+\.click\s*\(/g),['r.target.click(']);
  assert.deepEqual(source.match(/https?:\/\/[^'"\s]+/g),[HOME]);
});
test('top-level HTTPS route only; deferred/duplicate injection mounts once and entering only reads',()=>{
  for(const o of [{frame:true},...['http://b.quark.cn', 'https://b.quark.cn.example','https://b.quark.cn:444','https://user@b.quark.cn'].map(base=>({url:HOME.replace('https://b.quark.cn',base)})),{url:HOME+'x'},{url:HOME+'#/external'}]) {
    const p=page(o);assert.equal(p.boot(),'WFP_SKIP');assert.equal(p.shadow(),undefined);
  }
  const p=page({noBody:true,url:HOME+'?from=local#qfp-keep=1'});assert.equal(p.boot(),'WFP_WAIT');assert.equal(p.boot(),'WFP_WAIT');
  p.d.body=p.add(p.d.documentElement,'body');card(p);p.d.fire('DOMContentLoaded');p.boot();p.tick(60000);
  assert.equal(p.observations.length,1);assert.equal(p.button(ALL).disabled,false);p.progress(0,1);clicks(p);
  p.tap(ALL,false);clicks(p);
});
for(const entry of ['单独签到','签到'])test('manual daily → original viewing route: '+entry,()=>{
  const p=page(), s=card(p), v=video(p);s.b.onOriginalClick=()=>{assert.equal(p.book()[0].op,'sign');s.finish('今日已签到');};
  const other=p.add(p.d.body,'button','观看签到视频');p.boot();p.tap(entry);clicks(p,s.b);
  p.tick(560);clicks(p,s.b,v.b);p.progress(1,2);assert.equal(p.shadow().querySelector('section').hidden,true);
  p.tick(10000);p.tap('刷新数据');p.tap(ALL);clicks(p,s.b,v.b);assert.ok(!p.d.clicks.includes(other));p.progress(1,2);
  v.finish('已领取');p.paint();p.progress(1,2); // A reward label isn't a watch receipt.
  v.finish('观看完成');p.paint();p.progress(2,2);assert.deepEqual(p.book().map(x=>x.op),['sign','video']);assert.equal(wire(p),null);
});
test('full auto prompts for original viewing; ready or newly signed never dispatches or reserves a player',()=>{
  for(const already of [true,false]) {
    const p=page(),s=card(p),v=video(p),other=p.add(p.d.body,'button','观看签到视频');
    if(already)s.finish('今日已签到');else s.b.onOriginalClick=()=>s.finish('今日已签到');
    p.boot();p.tap(ALL);p.tick(8000);p.tap(ALL);p.tick(8000);
    clicks(p,...(already?[]:[s.b]));assert.deepEqual(p.book().map(x=>x.op),already?[]:['sign']);assert.equal(doneEntries(p).length,already?0:1);
    assert.match(p.notes(),/原页.*观看/);assert.equal(p.shadow().querySelector('section').hidden,false);p.progress(1,2);
    p.tap('签到');clicks(p,...(already?[]:[s.b]),v.b);assert.ok(!p.d.clicks.includes(other));p.progress(1,2);
    v.finish('观看完成');p.paint();p.progress(2,2);
  }
});
test('checkbox: selected numerator, denominator, pending, zero, durable numeric-ID compatibility; no page click',()=>{
  const local=new Map([[SEL,'{"777":false}']]);const p=page({local});card(p,{state:'已签到',action:''});video(p);p.boot();p.progress(1,2);
  p.check('签到视频任务',false);p.progress(1,1);p.check('每日签到',false);p.progress(0,0);clicks(p);
  assert.deepEqual(JSON.parse(local.get(SEL)),{'41':false,'42':false,'777':false});
  const q=page({local});card(q);video(q);q.boot();q.progress(0,0);q.tap('单独签到');q.tap(ALL);q.tick(3000);clicks(q);
  p.check('签到视频任务',true);p.progress(0,1);assert.deepEqual(JSON.parse(local.get(SEL)),{'41':false,'777':false});
});
test('visible unfocused WebView stays readable but every page action remains disabled until focus returns',()=>{
  const p=page(), s=card(p); p.boot(); p.active(false); p.paint();
  p.progress(0,1); assert.equal(p.button(ALL).disabled,true); p.tap(ALL); clicks(p);
  p.active(true); p.paint(); assert.equal(p.button(ALL).disabled,false); p.tap(ALL); clicks(p,s.b);
});
test('zero recognized rows report unknown instead of a false 0/0 completion count',()=>{
  const p=page(); p.boot();
  const stats=p.shadow().querySelector('pre').textContent;
  assert.match(stats,/任务进度：未知（未定位到可确认身份的任务行）/);
  assert.equal(stats.includes('任务进度：0/0'),false);
  p.tap(ALL); p.tick(5000); clicks(p);
});
test('unknown task titles are surfaced as bounded diagnostic examples but never made actionable',()=>{
  const p=page(); card(p,{id:'89',name:'夜间小礼',state:'等待',action:'稍后',plain:true}); p.boot();
  assert.match(p.shadow().querySelector('small').textContent,/未识别标题示例：夜间小礼/);
  p.tap(ALL); p.tick(5000); clicks(p);
});
test('observed daily sign row: exact title plus original 去完成 action is recognized and same-row confirmation settles it',()=>{
  const p=page(), row=p.add(p.d.body,'div','');
  p.add(row,'h3','完成今日签到'); p.add(row,'span','连续签到，得提现额度'); p.add(row,'span','+1484');
  const b=p.add(row,'button','去完成');
  b.onOriginalClick=()=>{b.remove();p.add(row,'span','已签到',{'class':'task-status'});};
  p.boot(); p.progress(0,1); p.tap(ALL); p.tick(700); clicks(p,b);
  p.progress(1,1); assert.deepEqual(p.book().map(x=>[x.key,x.name,x.op]),[['sign','完成今日签到','sign']]);
  assert.equal(doneEntries(p).length,1);
});
test('all: distinct local one-click completion and already-claimable reward; same-row confirmations only',()=>{
  const p=page(), a=one(p), b=claim(p);a.b.onOriginalClick=()=>a.finish('已完成');
  b.b.onOriginalClick=()=>{assert.equal(p.book().at(-1).op,'claim');b.finish('已领取');};
  p.boot();p.progress(0,2);p.tap(ALL);p.tick(4000);p.progress(2,2);clicks(p,a.b,b.b);
  p.tap(ALL);p.tap('刷新数据');p.tick(10000);clicks(p,a.b,b.b);
});
test('unknown first → independent second exactly once; unchecked third never clicked, no retry on refresh, fresh batch or reload',()=>{
  for(const first of ['silent','busy','throw','removed','unknown-status']) {
    const p=page(),a=one(p,{name:'晨间补给'}),b=claim(p,{name:'活跃宝箱'}),c=claim(p,{id:'71',name:'周末小礼'});
    const reservedAtClick=[];
    a.b.onOriginalClick=()=>{
      reservedAtClick.push(p.book().map(x=>x.key));if(first==='busy')a.row.setAttribute('aria-busy','true');
      if(first==='throw')throw Error('unknown');if(first==='removed')a.row.remove();
      if(first==='unknown-status'){a.b.textContent='处理中';p.add(p.d.body,'span','结果未知',{'role':'status'});}
    };
    b.b.onOriginalClick=()=>{reservedAtClick.push(p.book().map(x=>x.key));b.finish('已领取');};
    p.boot();p.check('周末小礼',false);p.progress(0,2);p.tap(ALL);clicks(p,a.b);p.tick(560);clicks(p,a.b,b.b);
    assert.deepEqual(reservedAtClick,[['44'],['44','43']]);
    p.progress(1,2);p.tick(8000);p.tap(ALL);p.tap('刷新数据');p.tick(8000);clicks(p,a.b,b.b);assert.ok(!p.d.clicks.includes(c.b));
    assert.deepEqual(p.book().map(x=>[x.name,x.op]),[['晨间补给','finish'],['活跃宝箱','claim']]);assert.equal(p.timers.size,0);assert.equal(wire(p),null);
    const q=page({session:p.session,local:p.local});one(q,{name:'晨间补给'});claim(q,{name:'活跃宝箱'});claim(q,{id:'71',name:'周末小礼'});
    q.boot();q.tap(ALL);q.tick(8000);clicks(q);q.progress(0,2);
  }
});
test('no task ID, no role/class: compact title, distinct visible state and plain action; selection uses a separate stable key',()=>{
  const p=page(), a=claim(p,{id:null,plain:true});p.boot();p.progress(0,1);p.check('本地任务奖励',false);p.progress(0,0);
  assert.equal(p.local.has(SEL),false);assert.deepEqual(JSON.parse(p.local.get(TEXT)),{'本页:本地任务奖励':false});
  const q=page({local:p.local});claim(q,{id:null,plain:true});q.boot();q.tap(ALL);clicks(q);
  p.check('本地任务奖励',true);p.progress(0,1);p.tap(ALL);clicks(p,a.b);p.tick(4000);p.progress(0,1);
  a.finish('已领取');p.tap('刷新数据');p.progress(1,1);assert.equal(wire(p),null);
});
test('classless title/control: direct text, compact wrapper, short 签到 heading, no global text search click',()=>{
  for(const form of ['direct','wrapped','short']) {
    const p=page(),row=p.add(p.d.body,'div');
    if(form==='direct') row.append('每日签到');else if(form==='short')p.add(row,'span','签到');else p.add(p.add(row,'div'),'span','每日签到');
    const b=p.add(row,'span','立即签到');p.add(p.d.body,'span','立即签到');p.boot();p.tap('单独签到');clicks(p,b);
  }
});
test('project sign-area convention: self-describing original action; generic video caption or ID alone is insufficient',()=>{
  const p=page();const s=p.add(p.d.body,'div','',{'aria-label':'每日签到'});const b=p.add(s,'button','立即签到');
  const vr=p.add(p.d.body,'div','',{'data-task-id':'42'}),v=p.add(vr,'button','观看签到视频');
  const unrelated=p.add(p.d.body,'div','',{'data-task-id':'999'});p.add(unrelated,'button','去看视频');
  b.onOriginalClick=()=>{b.textContent='今日已签到';};p.boot();p.tap('签到');p.tick(1000);clicks(p,b,v);
});
test('multiple outstanding tasks reconcile independently, out of order; observations never enroll newly ready work',()=>{
  const p=page(),a=claim(p,{name:'早间宝箱'}),b=one(p),c=claim(p,{id:'76',name:'积分小礼'}),later=claim(p,{id:'79',name:'周末惊喜',state:'待解锁'});
  p.boot();p.tap(ALL);p.tick(560);clicks(p,a.b,b.b);b.finish('已完成');later.s.textContent='可领奖';p.tick(550);clicks(p,a.b,b.b,c.b);
  c.finish('已领奖');p.tick(550);p.progress(2,4);a.finish('领取成功');p.tick(1100);p.progress(3,4);
  p.tap('刷新数据');p.tick(8000);clicks(p,a.b,b.b,c.b);assert.equal(p.timers.size,0);
  assert.deepEqual(p.book().map(x=>x.key),['43','44','76']);assert.ok(!p.d.clicks.includes(later.b));
});
test('no receipt: maximum three rounds; late receipt only observes, never opens video or newly ready tasks in rounds 2/3',()=>{
  for(const late of [false,true]) {
    const p=page(),s=card(p);video(p);const c=claim(p,{state:'待解锁'});p.boot();p.tap(ALL);p.tick(560);
    assert.match(p.notes(),/第 2 轮仅回读/);c.s.textContent='可领取';if(late)s.finish('已签到');p.tick(1000);
    assert.match(p.notes(),late?/只读轮结束/:/第 3 轮仅回读/);p.tick(5000);p.progress(late?1:0,3);
    assert.equal(doneEntries(p).length,late?1:0);
    assert.equal(p.timers.size,0);clicks(p,s.b);p.tap('刷新数据');clicks(p,s.b);
  }
});
test('click exception, silent disabled button, disappearance or other-row success never confirms a claim',()=>{
  for(const what of ['throw','disabled','removed','other','just-complete','meter']) {
    const p=page(),a=claim(p);a.b.onOriginalClick=()=>{
      if(what==='throw')throw Error('handler error');if(what==='disabled')a.b.disabled=true;if(what==='removed')a.row.remove();
      if(what==='other')p.add(p.d.body,'span','领取成功');if(what==='just-complete')a.finish('已完成');if(what==='meter'){a.finish('1/1');}
    };p.boot();p.tap(ALL);p.tick(5000);p.tap(ALL);p.tap('刷新数据');clicks(p,a.b);p.progress(0,1);assert.equal(p.book().length,1);
    assert.equal(p.button(ALL).disabled,true);
  }
});
test('reward row with only 已完成/amount/progress is not a claimed reward, even on first mount',()=>{
  for(const state of ['已完成','+20金币','1/1','未知','领取失败']) {const p=page();claim(p,{state,action:''});p.boot();p.progress(0,1);clicks(p);}
});
test('no second action when a completed task turns into a claim button on the same task',()=>{
  const p=page(),a=one(p);a.b.onOriginalClick=()=>{a.b.textContent='领取';p.add(a.row,'span','可领取');};
  p.boot();p.tap(ALL);p.tick(5000);p.tap(ALL);clicks(p,a.b);p.progress(0,1);
});
test('stop and unchecking apply to the next queued item; buttons are revalidated, not reselected',()=>{
  for(const how of ['stop','uncheck','replace','ambiguous','external-pref']) {
    const p=page(),s=card(p),a=claim(p);s.b.onOriginalClick=()=>s.finish('已签到');p.boot();p.tap(ALL);clicks(p,s.b);
    if(how==='stop')p.tap('停止');if(how==='uncheck')p.check('本地任务奖励',false);if(how==='replace'){a.b.remove();p.add(a.row,'button','领取奖励');}
    if(how==='ambiguous')p.add(a.row,'button','领取');if(how==='external-pref')p.local.set(SEL,'{"43":false}');
    p.tick(6000);clicks(p,s.b);assert.equal(p.book().length,1);
  }
});
test('sign gate: unselected daily/video, unconfirmed daily or already watched never dispatches that operation',()=>{
  for(const how of ['no-daily','no-video','daily-unknown','watched','signed']){
    const p=page(),s=card(p),v=video(p);if(how==='daily-unknown')s.b.textContent='签到中';if(how==='watched')v.finish('观看完成');if(how==='signed')s.finish('已签到');
    s.b.onOriginalClick=()=>s.finish('已签到');p.boot();if(how==='no-daily')p.check('每日签到',false);if(how==='no-video')p.check('签到视频任务',false);
    p.tap('单独签到');p.tick(6000);clicks(p,...(how==='signed'?[v.b]:['watched','no-video'].includes(how)?[s.b]:[]));
  }
});
test('failed or late sign suppresses only dependent video; an independent selected claim still runs in full auto',()=>{
  for(const manual of [true,false]) {
    const p=page(),s=card(p),v=video(p),c=claim(p);s.b.onOriginalClick=()=>{s.b.textContent='签到失败';};
    p.boot();p.tap(manual?'签到':ALL);p.tick(560);clicks(p,...(manual?[s.b]:[s.b,c.b]));
    s.finish('今日已签到');p.paint();p.tick(8000);clicks(p,...(manual?[s.b]:[s.b,c.b]));
    assert.equal(p.d.clicks.includes(v.b),false);assert.equal(p.book().some(x=>x.op==='video'),false);
  }
});
test('page, body, focus and foreground transitions cancel the queue; returning only reads',()=>{
  for(const what of ['hidden','blur','pagehide','popstate','entrychange','query','hash','route','body','day']) {
    const p=page(),s=card(p);video(p);claim(p);s.b.onOriginalClick=()=>s.finish('已签到');p.boot();p.tap(ALL);clicks(p,s.b);
    if(what==='hidden'){p.d.hidden=true;p.d.visibilityState='hidden';p.d.fire('visibilitychange');p.d.hidden=false;p.d.visibilityState='visible';p.d.fire('visibilitychange');}
    if(what==='blur'){p.active(false);p.active(true);}if(['pagehide','popstate'].includes(what))p.window.fire(what);
    if(what==='query')p.location.search='?another=1';if(what==='route')p.location.pathname='/other';if(what==='hash'){p.location.hash='#qfp-keep=1';p.window.fire('hashchange');}
    if(what==='body'){p.d.body.remove();p.d.body=p.add(p.d.documentElement,'body');}
    if(what==='day')p.window.fire('pagehide');if(what==='entrychange')p.window.navigation.fire('currententrychange');
    if(what==='day')p.tick(86400000);
    p.tick(7000);p.location.href=HOME;p.window.fire('pageshow');p.tick(7000);clicks(p,s.b);assert.equal(wire(p),null);
  }
});
test('named/semantic AND classless paths fail closed on duplicates, hidden/covered text, conflicting state or unbound controls',()=>{
  for(const change of [
    (p,c)=>claim(p,{id:'73'}),(p,c)=>one(p,{id:'43'}),(p,c)=>p.add(c.row,'button','领取奖励'),(p,c)=>{const x=p.add(c.row,'span','领取');x.hidden=true;},
    (p,c)=>c.row.setAttribute('data-task-id','0'),(p,c)=>c.b.remove(),(p,c)=>c.s.remove(),(p,c)=>c.s.textContent='未完成',
    (p,c)=>c.b.textContent='去完成',(p,c)=>p.add(c.row,'span','0/1'),(p,c)=>p.add(c.row,'span','已领取'),(p,c)=>c.b.hidden=true,
    (p,c)=>c.title.css.opacity='0',(p,c)=>c.s.coveredBy=p.d.body,(p,c)=>c.b.coveredBy=p.d.body,(p,c)=>c.title.offscreen=true,
    (p,c)=>c.row.setAttribute('aria-hidden','true'),(p,c)=>c.row.setAttribute('inert',''),(p,c)=>c.b.disabled=true,(p,c)=>c.b.css.pointerEvents='none',
    (p,c)=>c.row.setAttribute('data-status','locked'),(p,c)=>c.b.setAttribute('aria-label','别的操作'),(p,c)=>c.row.setAttribute('aria-busy','true'),
    (p,c)=>{c.b.textContent='';p.add(c.b,'span','领取').hidden=true;},(p,c)=>p.add(c.row,'div','',{'data-task-id':'91'}),
    (p,c)=>p.add(c.row,'button','更多'),(p,c)=>c.row.setAttribute('aria-label','另一个任务'),(p,c)=>c.b.setAttribute('data-action','not-a-claim'),
    (p,c)=>{c.b.remove();p.add(p.d.body,'button','领取奖励');},(p,c)=>c.s.setAttribute('data-ready','false')]) {
    const p=page(),c=claim(p);change(p,c);inert(p);
  }
  for(const how of ['duplicate','invisible','two-controls','two-rows','nested-boundary']) {
    const p=page(),c=claim(p,{id:null,plain:true});
    if(how==='duplicate')claim(p,{id:null,plain:true});if(how==='invisible')c.b.css.visibility='hidden';if(how==='two-controls')p.add(c.row,'span','立即领取');
    if(how==='two-rows'){c.b.remove();p.add(p.add(p.d.body,'div'),'span','立即领取');}if(how==='nested-boundary'){c.b.remove();p.add(p.add(c.row,'article'),'span','立即领取');}inert(p);
  }
});
test('no commerce/checkpoint, entertainment, ad viewing, links/forms or external actions in a task or its context',()=>{
  for(const name of ['开通会员','购买商品','订阅校验点','跳转外部','观看广告','玩游戏','追短剧','未知任务']){const p=page();one(p,{name});inert(p);}
  for(const change of [(p,c)=>p.add(c.row,'small','领取即开通'),(p,c)=>c.row.setAttribute('data-event','rewarded-video'),
    (p,c)=>c.b.setAttribute('data-url','/other'),(p,c)=>c.b.setAttribute('onclick','other()'),(p,c)=>c.b.setAttribute('type','submit'),
    (p,c)=>c.b.setAttribute('form','other'),(p,c)=>c.row.setAttribute('role','dialog'),(p,c)=>p.add(c.row,'a','',{'href':'#other'}),
    (p,c)=>{const area=p.add(p.d.body,'section');p.add(area,'h2','订阅校验点');area.append(c.row);},
    (p,c)=>{const parent=p.add(p.d.body,'a','',{'href':'#other'});parent.append(c.row);},(p,c)=>{c.b.remove();p.add(c.row,'a','领取奖励');}]) {
    const p=page(),c=claim(p);change(p,c);inert(p);
  }
  const p=page();card(p,{action:'',state:'已签到'});card(p,{id:'42',name:'娱乐广告',action:'去看视频'});p.boot();p.tap('签到');p.tap(ALL);clicks(p);
});
test('modal/checkpoint or account change anywhere stops the batch even if the next target is still exposed',()=>{
  for(const what of ['switch','missing','conflict','modal','decorative-mask','alert','pending-link','pending-checkpoint','pending-watch','later-risk']) {
    const p=page(),a=one(p),b=claim(p),c=claim(p,{id:'91',name:'午间补给'});p.boot();p.tap(ALL);clicks(p,a.b);
    let obstacle;
    if(what==='switch')p.d.documentElement.setAttribute('data-account-id','fixture-B');
    if(what==='missing')p.d.documentElement.removeAttribute('data-account-id');
    if(what==='conflict')p.d.body.setAttribute('data-current-user-id','fixture-B');
    if(what==='modal')obstacle=p.add(p.d.body,'aside','',{'aria-modal':'true'});
    if(what==='decorative-mask')obstacle=p.add(p.d.body,'div','',{'class':'modal-mask','aria-hidden':'true'});
    if(what==='alert')obstacle=p.add(p.d.body,'div','请完成安全验证',{'role':'alert'});
    if(what==='pending-link')a.b.setAttribute('data-route','other');if(what==='pending-checkpoint')p.add(a.row,'span','请重新登录');
    if(what==='pending-watch')p.add(a.row,'span','请先看视频');
    if(what==='later-risk')c.b.setAttribute('data-action','redirect');
    p.paint();obstacle?.remove();p.paint();p.tick(8000);clicks(p,a.b);assert.ok(!p.d.clicks.includes(b.b));
    assert.deepEqual(p.book().map(x=>x.key),['44']);assert.equal(p.timers.size,0);assert.equal(wire(p),null);
  }
});
test('no stable page identity → no unattended continuation; a task-owner ID is not a current-account marker',()=>{
  for(const mark of ['none','other-person','root','current-header']) {
    const p=page({account:null}),a=one(p),b=claim(p);if(mark==='other-person')b.row.setAttribute('data-current-user-id','someone');
    if(mark==='root')p.d.body.setAttribute('data-uid','42');if(mark==='current-header')p.add(p.d.body,'header','',{'aria-label':'当前账号','data-user-id':'42'});
    p.boot();p.tap(ALL);p.tick(8000);clicks(p,...(['root','current-header'].includes(mark)?[a.b,b.b]:[a.b]));
  }
});
// Titles and historical IDs from 项目总结.md. IDs alone never authorize a click.
for(const [name,short,id] of [['去淘宝免费领话费','去淘宝','1788063'],['去大众点评开红包','去大众点评','1786641']]) {
  test(name+'：正式领取一次，危险或未确认的同名行零点击',()=>{
    for(const label of [name,short]) {
      const p=page(),keyed=label===name;
      const c=claim(p,{id:keyed?id:null,name:label,action:'领取',plain:!keyed});
      if(!keyed)c.b.setAttribute('role','button');
      c.title.setAttribute('title',label);c.row.setAttribute('aria-label',label);
      const next=claim(p,{name:'积分小礼',id:'72'});next.b.onOriginalClick=()=>next.finish('已领取');
      p.boot();p.check(label,false);p.progress(0,1);p.check(label,true);p.progress(0,2);
      p.tap(ALL);clicks(p,c.b);p.tick(6000);clicks(p,c.b,next.b);p.progress(1,2);
      c.finish('已领取');p.tap('刷新数据');p.progress(2,2);p.tap(ALL);p.tick(6000);clicks(p,c.b,next.b);
      assert.deepEqual(p.book().map(x=>[x.name,x.op]),[[label,'claim'],['积分小礼','claim']]);
    }
    for(const change of [
      (p,c)=>{c.b.textContent='去完成';},(p,c)=>{c.b.textContent=short;},(p,c)=>{c.b.textContent='一键完成';c.s.textContent='可一键完成';},
      (p,c)=>c.s.remove(),(p,c)=>{c.s.textContent='已完成';},(p,c)=>{c.s.hidden=true;},(p,c)=>{c.b.disabled=true;},
      (p,c)=>p.add(c.row,'span','0/1'),(p,c)=>p.add(c.row,'button','领取'),(p,c)=>{c.b.remove();p.add(c.row,'div','领取');},
      (p,c)=>{c.b.remove();p.add(c.row,'a','领取',{href:'#other'});},(p,c)=>{c.row.setAttribute('data-url','#other');},
      (p,c)=>c.b.setAttribute('data-pay-method','balance'),(p,c)=>c.b.setAttribute('data-type','call_app_token'),
      (p,c)=>p.add(c.row,'i','',{'data-open-app':'1'}),(p,c)=>c.row.setAttribute('data-event','call_app_token'),
      (p,c)=>{c.b.setAttribute('aria-label',name);},(p,c)=>{c.row.setAttribute('title',name+'领券');},
      (p,c)=>{c.title.textContent=name+'领券';},(p,c)=>p.add(c.row,'span','需支付'),(p,c)=>p.add(c.row,'span',short),
      (p,c)=>{c.s.remove();p.add(p.d.body,'span','可领取');},(p,c)=>{const r=p.add(p.d.body,'a','',{href:'#other'});r.append(c.row);},
      (p,c)=>claim(p,{name:short,id:'99',action:'领取'})
    ]) { const p=page(),c=claim(p,{id,name,action:'领取'});change(p,c);inert(p); }
  });
}
test('ordinary captions without an ID: compact positive state and exact original control; stable selection and readback',()=>{
  const p=page(),a=claim(p,{name:'午间补给',id:null,plain:true}),b=one(p,{name:'成长小站',state:'可一键完成',id:null,plain:true});
  a.b.onOriginalClick=()=>a.finish('已领取');b.b.onOriginalClick=()=>b.finish('已完成');
  p.boot();p.progress(0,2);p.check('成长小站',false);p.progress(0,1);p.tap(ALL);p.tick(8000);clicks(p,a.b);p.progress(1,1);
  const q=page({local:p.local,session:p.session});claim(q,{name:'午间补给',id:null,plain:true});one(q,{name:'成长小站',id:null,plain:true,state:'可完成'});q.boot();q.tap(ALL);q.tick(4000);clicks(q);
  p.check('成长小站',true);p.tap(ALL);p.tick(4000);clicks(p,a.b,b.b);p.progress(2,2);
  assert.deepEqual(p.book().map(x=>x.key),['本页:午间补给','本页:成长小站']);assert.equal(p.local.has(SEL),false);
});
test('ordinary captions do not authorize watch, other destinations, extra conditions or ambiguous controls',()=>{
  for(const change of [
    (p,c)=>{c.title.textContent='观看片刻';}, (p,c)=>{c.title.textContent='浏览好礼';}, (p,c)=>{c.title.textContent='订阅礼';},
    (p,c)=>{c.b.textContent='去看看';},(p,c)=>p.add(c.row,'span','停留十秒'),(p,c)=>p.add(c.row,'button','领取'),
    (p,c)=>{c.b.setAttribute('data-route','details');},(p,c)=>{c.b.setAttribute('data-event','unknown-handler');},
    (p,c)=>{c.b.setAttribute('data-type','watch-video');},(p,c)=>{c.s.remove();},(p,c)=>{c.s.textContent='未达标';},
    (p,c)=>{c.title.textContent='刷小说';},(p,c)=>{c.title.textContent='逛一逛';},(p,c)=>p.add(c.row,'x-menu'),
    (p,c)=>{c.row.setAttribute('tabindex','0');},(p,c)=>p.add(c.row,'i','',{'data-action':'claim'}),
    (p,c)=>{c.b.remove();p.add(p.d.body,'button','领取奖励');},(p,c)=>{c.title.coveredBy=p.d.body;},
    (p,c)=>{p.add(c.row,'span','+10积分');p.add(c.row,'a','说明',{'href':'/other'});}]) {
    for(const plain of [true,false]) {const p=page(),c=claim(p,{name:'午间补给',id:plain?null:'77',plain});change(p,c);inert(p);}
  }
});
test('late keyed DOM replacement requires same id/title/kind; no-ID replacement cannot settle a pending observation',()=>{
  for(const mode of ['match','other-id','other-title','no-id']) {
    const p=page(),c=claim(p,{id:mode==='no-id'?null:'43',plain:mode==='no-id'});p.boot();p.tap(ALL);c.row.remove();
    claim(p,{id:mode==='no-id'?null:mode==='other-id'?'99':'43',name:mode==='other-title'?'每日奖励':'本地任务奖励',action:'',state:'已领取',plain:mode==='no-id'});
    p.tick(4000);clicks(p,c.b);if(mode==='match')p.progress(1,1);else assert.match(p.notes(),/未确认/);
  }
});
test('reservation before click persists across re-entry/reload; corrupt records or failed opt-out do not enable writes',()=>{
  const p=page(),c=claim(p);p.boot();p.tap(ALL);p.tap('停止');p.tap(ALL);p.tick(5000);clicks(p,c.b);
  const q=page({session:p.session});claim(q);q.boot();q.tap(ALL);q.progress(0,1);clicks(q);
  for(const [k,v] of [[SEL,'oops'],[SEL,'[]'],[TEXT,'null'],[BOOK,'not-json'],[BOOK,'{"day":"2030-5-12","items":[{}]}']]) {
    const x=page({[k===BOOK?'session':'local']:new Map([[k,v]])});claim(x);x.boot();x.tap(ALL);x.tick(6000);clicks(x);
  }
  const y=page({failWrite:SEL});claim(y);y.boot();y.check('本地任务奖励',false);y.progress(0,0);y.tap(ALL);clicks(y);
  const z=page({failWrite:BOOK});claim(z);z.boot();z.tap(ALL);z.tick(6000);clicks(z);
});
test('selection follows the same unique caption across keyed/unkeyed layouts without adding strings to the legacy map',()=>{
  for(const before of [true,false]) {
    const p=page();claim(p,{id:before?'43':null,plain:!before});p.boot();p.check('本地任务奖励',false);
    const q=page({local:p.local});claim(q,{id:before?null:'43',plain:before});q.boot();q.progress(0,0);q.tap(ALL);clicks(q);
    assert.ok(Object.keys(JSON.parse(q.local.get(SEL)||'{}')).every(id=>/^\d+$/.test(id)));
  }
});
test('Stop cancels all queued work; a fresh batch can dispatch only another selected, unspent task',()=>{
  const p=page(),a=one(p),c=claim(p);p.boot();p.tap(ALL);p.tap('停止');p.tick(8000);clicks(p,a.b);assert.equal(wire(p),null);
  assert.match(p.notes(),/只读等待/);p.tap(ALL);p.tick(8000);clicks(p,a.b,c.b);p.progress(0,2);
  a.finish('任务已完成');p.paint();p.progress(1,2);p.tap(ALL);p.tap('刷新数据');p.tick(8000);clicks(p,a.b,c.b);
  assert.deepEqual(p.book().map(x=>x.key),['44','43']);
});
test('mixed/custom controls, clipped direct text, nested checkpoint captions and unknown named regions are read-only',()=>{
  for(const variant of ['focusable','extra-label','switch','nested-title','unknown-region','clipped-text','covered-text']) {
    const p=page();
    if(variant.endsWith('-text')) {
      const row=p.add(p.d.body,'div');row.append('每日签到');const b=p.add(row,'span','立即签到');
      row.childNodes[0].inkRects=variant==='clipped-text'?[]:[b.getBoundingClientRect()];
    } else {
      const a=claim(p);
      if(variant==='focusable')p.add(a.row,'div','',{'tabindex':'0'});
      if(variant==='extra-label')p.add(a.row,'div','',{'aria-label':'另一个选择'});
      if(variant==='switch')a.row.setAttribute('role','switch');
      if(variant==='nested-title'){const section=p.add(p.d.body,'section');p.add(p.add(section,'div'),'h3','订阅校验点');section.append(a.row);}
      if(variant==='unknown-region'){const section=p.add(p.d.body,'section','',{'aria-label':'别的活动'});section.append(a.row);}
    }
    inert(p);
  }
});
test('entry auto is off by default even with selected tasks; trusted enable alone arms the bounded full plan',()=>{
  const p=page(),s=card(p),v=video(p),c=claim(p);s.b.onOriginalClick=()=>s.finish('已签到');c.b.onOriginalClick=()=>c.finish('已领取');
  p.boot();assert.equal(p.button(ENTRY_OFF).getAttribute('aria-pressed'),'false');p.check('每日签到',true);p.tap(ENTRY_OFF,false);p.tick(20000);clicks(p);
  p.tap(ENTRY_OFF);assert.equal(p.local.get(ENTRY),'1');p.tick(7900);clicks(p);p.tap(ENTRY_ON);p.tick(20000);clicks(p);assert.equal(p.local.get(ENTRY),'0');
  p.tap(ENTRY_OFF);p.tick(7999);clicks(p);p.tick(1);clicks(p,s.b);p.tick(10000);clicks(p,s.b,c.b);
  assert.ok(!p.d.clicks.includes(v.b));p.progress(2,3);assert.deepEqual(p.book().map(x=>x.op),['sign','claim']);
  const [completion]=doneEntries(p);assert.equal(completion.start,EPOCH+20000+7900+20000+8000);assert.equal(completion.ms,1100);
  const q=page({local:p.local,session:p.session});card(q);video(q);claim(q);const fresh=claim(q,{id:'88',name:'周末小礼'});
  q.boot();q.boot();q.tick(7999);clicks(q);q.tick(8000);clicks(q,fresh.b);q.tap('刷新数据');q.tick(16000);clicks(q,fresh.b);
});
test('entry timer does not rearm after off, stop, blur, modal, account loss, manual start, or host opt-out',()=>{
  for(const how of ['none-selected','off','stop','blur','modal','account','other-tab-off','manual','host-off','no-account','hidden']) {
    const p=page({local:new Map([[ENTRY,'1']]),account:how==='no-account'?null:'fixture-A',url:how==='host-off'?HOME+'#qfp-auto=0&qfp-keep=0':HOME});
    const s=card(p),c=claim(p);if(how==='hidden'){p.d.hidden=true;p.d.visibilityState='hidden';}p.boot();p.tick(3000);
    if(how==='none-selected'){p.check('每日签到',false);p.check('本地任务奖励',false);}
    if(how==='off')p.tap(ENTRY_ON);if(how==='stop')p.tap('停止');if(how==='blur'){p.active(false);p.active(true);}
    if(how==='modal'){const n=p.add(p.d.body,'div','',{'role':'dialog'});p.paint();n.remove();p.paint();}
    if(how==='account'){p.d.documentElement.setAttribute('data-account-id','fixture-B');p.paint();}
    if(how==='other-tab-off'){p.local.set(ENTRY,'0');p.window.fire('storage');}
    if(how==='manual')p.tap('单独签到');if(how==='hidden'){p.d.hidden=false;p.d.visibilityState='visible';p.d.fire('visibilitychange');}
    p.tap('刷新数据');p.tick(30000);clicks(p,...(how==='manual'?[s.b]:[]));assert.ok(!p.d.clicks.includes(c.b));
  }
});
test('entry off (including storage event) after first click cancels all remaining writes; broken preference stays off',()=>{
  for(const external of [true,false]) {
    const p=page({local:new Map([[ENTRY,'1']])}),a=one(p);claim(p);p.boot();p.tick(8000);clicks(p,a.b);
    if(external){p.local.set(ENTRY,'0');p.window.fire('storage');}else p.tap(ENTRY_ON);
    p.tick(12000);clicks(p,a.b);assert.equal(p.book().length,1);
  }
  for(const o of [{local:new Map([[ENTRY,'true']])},{failWrite:ENTRY}]) {
    const p=page(o);claim(p);p.boot();if(o.failWrite)p.tap(ENTRY_OFF);p.tick(30000);clicks(p);assert.equal(p.button(ENTRY_OFF).getAttribute('aria-pressed'),'false');
  }
});
test('full completion: third-round receipt, same-wall-ms fresh run, own monotonic durations, no reports from refresh',()=>{
  let offset=0,scale=1.25;
  const p=page({wallNow:n=>n-offset,monoNow:n=>(n-EPOCH)*scale+.125}), a=claim(p); video(p);
  const unplanned=claim(p,{id:'90',name:'周末小礼'}); unplanned.b.offscreen=true;
  p.boot(); p.tick(3100); const start=p.now(); p.tap(ALL); p.tick(1550); clicks(p,a.b);
  assert.match(p.notes(),/第 3 轮仅回读/); assert.equal(wire(p),null); a.finish('已领取'); p.tick(999); assert.equal(wire(p),null);
  p.tick(1); const [first]=doneEntries(p); assert.equal(first.start,start); assert.equal(first.ms,3188);
  const b=one(p); b.b.onOriginalClick=()=>b.finish('已完成'); p.paint(); offset=p.now()-start; scale=-2;
  p.tap(ALL); p.tick(550); const [again,second]=doneEntries(p); assert.deepEqual(again,first);
  assert.equal(second.start,start); assert.notEqual(second.id,first.id); assert.equal(second.ms,0,'negative clock delta is bounded');
  const value=wire(p), cache=p.session.get(OUT); p.tap(ALL); p.tap('刷新数据'); p.paint(); p.boot(); p.tick(9000);
  clicks(p,a.b,b.b); assert.equal(wire(p),value); assert.equal(p.session.get(OUT),cache); assert.equal(p.d.getElementById('wfp-panel').doneWrites,2);
});
test('entry completion cache: one event restored within 120s; stale or foreign signals never replay, cache carries no action',()=>{
  const foreign=JSON.stringify([[EPOCH,'000000000001100000000000:99']]), session=new Map([[OTHER,foreign]]);
  const p=page({session,local:new Map([[ENTRY,'1']])}), a=claim(p); a.b.onOriginalClick=()=>a.finish('已领取');
  p.boot(); p.tick(7999); clicks(p); assert.equal(wire(p),null); p.tick(1); clicks(p,a.b); const start=p.now();
  p.tick(549); assert.equal(wire(p),null); p.tick(1); const [first]=doneEntries(p); assert.equal(first.start,start); assert.equal(first.ms,550);
  const value=wire(p), cache=session.get(OUT), end=p.now(); assert.equal(session.get(OTHER),foreign);
  const q=page({epoch:end+119900,session}); one(q); q.boot(); q.boot(); q.tap('刷新数据'); q.paint(); q.tick(9000);
  assert.equal(wire(q),value); assert.equal(q.d.getElementById('wfp-panel').doneWrites,1); assert.equal(session.get(OUT),cache); clicks(q);
  const stale=page({epoch:end+120001,session}); stale.boot(); assert.equal(wire(stale),null);
  const away=page({epoch:end,session,url:HOME+'#/other'}); assert.equal(away.boot(),'WFP_SKIP'); assert.equal(wire(away),null);
});
test('thrown full action cannot report success even after all same-row receipts; other planned work stays unchanged',()=>{
  const p=page(), a=one(p), b=claim(p); a.b.onOriginalClick=()=>{a.finish('已完成');throw Error('after original write');};
  b.b.onOriginalClick=()=>b.finish('已领取'); p.boot(); p.tap(ALL); p.tick(7000); p.progress(2,2); clicks(p,a.b,b.b);
  p.tap('刷新数据'); p.tap(ALL); p.tick(9000); assert.equal(wire(p),null); assert.equal(p.session.has(OUT),false);
});
test('completion cache is bounded, flow-specific and validates durations, duplicate IDs and record expiry',()=>{
  const id='000000000001200000000001', other='000000000001100000000002';
  const seed=[[EPOCH,id+':1'],[EPOCH,id+':2'],[EPOCH,other+':0'],[EPOCH,id.slice(0,-1)+'3:86400001'],
    [EPOCH-120001,id.slice(0,-1)+'4:33'],[EPOCH, 'invalid'],[EPOCH+1,id.slice(0,-1)+'5:0'],[EPOCH,id.slice(0,-1)+'6:00']];
  const session=new Map([[OUT,JSON.stringify(seed)]]), p=page({session}); p.boot(); assert.equal(wire(p),id+':1');
  assert.equal(session.get(OUT),JSON.stringify(seed)); assert.equal(p.timers.size,0); clicks(p);
  const raw='bad json', q=page({session:new Map([[OUT,raw]]),failWrite:OUT}), b=claim(q); b.b.onOriginalClick=()=>b.finish('已领取');
  q.boot(); assert.equal(wire(q),null); q.tap(ALL); q.tick(550); assert.equal(doneEntries(q).length,1); assert.equal(q.session.get(OUT),raw); clicks(q,b.b);
});
if(listing) console.log('QFP_CASE_PLAN '+JSON.stringify(cases));
else after(()=>{
  assert.deepEqual(forbidden,[],'no forbidden capability touched');
  if(caseNo){assert.equal(passed,1,'the requested case must actually pass');console.log('QFP_CASE_PASSED '+caseNo[1]);}
});
