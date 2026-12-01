'use strict';
// Offline, zero dependencies: evaluate the exact release asset, never a development asset.
const assert = require('node:assert/strict'), {test} = require('node:test'), vm = require('node:vm');
const js = new vm.Script(require('node:fs').readFileSync(__dirname + '/release/manure.js','utf8'));
const PAGE = 'https://b.quark.cn/apps/quark_baba_farm/routes/manure', KEY = 'qfp_manure_release_rows_v1';
const T = '2028-02-29 10:30:15', legacy = '1|旧日志\n2|[manure] 保留';
function fixture({url = PAGE, frame = false, nav = true, store = new Map([['qfp_log_v1',legacy]])} = {}) {
  let hit, watch, pending, writes = 0, scans = 0; const forbidden = [];
  function trap(o,k) { const fail = () => { forbidden.push(k); throw Error(k); }; Object.defineProperty(o,k,{get:fail,set:fail}); }
  class El {
    constructor(t,text = '') { this.tagName = t.toUpperCase(); this.textContent = text; this.children = []; this.attr = {}; this.style = {}; }
    hasAttribute(k) { return Object.hasOwn(this.attr,k); }
    matches(sel) { return sel.split(',').some(s => { const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(s);
      if (a) return this.hasAttribute(a[1]) && (a[2] === undefined || this.attr[a[1]] === a[2]);
      if (s[0] === '.') return this.attr.class === s.slice(1); assert.match(s,/^[a-z][a-z0-9]*$/); return this.tagName === s.toUpperCase(); }); }
    closest(s) { for (let p = this; p; p = p.parentElement) if (p.matches(s)) return p; return null; }
    contains(e) { for (; e; e = e.parentElement) if (e === this) return true; return false; }
    querySelectorAll(s) { return this.children.flatMap(c => [...(c.matches(s) ? [c] : []),...c.querySelectorAll(s)]); }
    querySelector(s) { return this.querySelectorAll(s)[0]; }
    appendChild(e) { e.remove(); this.children.push(e); e.parentElement = this; return e; }
    remove() { if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this),1); this.parentElement = null; }
    get childElementCount() { return this.children.length; } get innerText() { return this.textContent; }
    get isConnected() { return html.contains(this); }
    getBoundingClientRect() { hit = this.covered ? body : this; const x = this.offscreen ? -20 : 0; return {left:x,right:x+10,top:0,bottom:10,width:10,height:10}; }
  }
  const html = new El('html'), body = html.appendChild(new El('body')), win = new EventTarget(), doc = new EventTarget();
  win.top = frame ? {} : win; if (nav) win.navigation = new EventTarget();
  Object.assign(doc,{documentElement:html,body,createElement:t => { assert.equal(t,'aside'); return new El(t); },
    querySelectorAll:s => { scans++; return html.querySelectorAll(s); },elementFromPoint:() => hit});
  const loc = new URL(url), env = {window:win,document:doc,location:loc,innerWidth:100,innerHeight:100,
    getComputedStyle:e => ({display:'block',visibility:'visible',opacity:'1',...e.style}),
    MutationObserver:class { constructor(fn) { this.fn = fn; } observe() { assert.ok(!watch); watch = this.fn; } disconnect() { watch = null; } },
    setTimeout:f => { assert.ok(!pending); pending = f; return 1; }, clearTimeout:() => { pending = null; },
    localStorage:{getItem(k) { if (k !== KEY) forbidden.push(k); return store.get(k) ?? null; },
      setItem(k,v) { if (k !== KEY) forbidden.push(k); writes++; store.set(k,v); }}};
  for (const k of ['fetch','XMLHttpRequest','WebSocket','navigator','Image','history','Qfp','__INITIAL_PROPS__','open']) { trap(env,k); trap(win,k); }
  trap(doc,'cookie'); const ctx = vm.createContext(env,{codeGeneration:{strings:false,wasm:false}});
  const add = (par,t,text) => par.appendChild(new El(t,text)), row = (p,...values) => { const r = add(p,'li');
    for (const v of values) add(r,'span',v); return r; };
  return {body,doc,win,loc,add,row,store,forbidden,boot:() => js.runInContext(ctx),repaint() { watch?.(); const f=pending; pending=null; f?.(); },
    counts:() => [scans,writes],panel:() => body.querySelector('aside')?.textContent,rows:() => JSON.parse(store.get(KEY) || '[]')};
}
function area(p) { const a = p.add(p.body,'section'); a.attr['aria-label'] = '我的肥料明细'; return a; }
test('reject other origins, paths, parameterized views and frames before any DOM/storage access', () => {
  for (const url of [PAGE+'/',PAGE+'Extra',PAGE+'?user=fixture',PAGE+'#/friend',PAGE.replace('https:','http:'),PAGE.replace('b.quark.cn','b.quark.cn.test'),
    PAGE.replace('b.quark.cn','user@b.quark.cn'),PAGE.replace('b.quark.cn','b.quark.cn:444'),PAGE.replace('manure','index')]) {
    const p=fixture({url}); assert.equal(p.boot(),'MANURE_SKIP'); assert.deepEqual(p.counts(),[0,0]); assert.deepEqual(p.forbidden,[]);
  }
  const p=fixture({frame:true}); assert.equal(p.boot(),'MANURE_SKIP'); assert.deepEqual(p.counts(),[0,0]);
  assert.equal(fixture({url:PAGE.replace('b.quark.cn','b.quark.cn:443')}).boot(),'MANURE_READY');
});
test('record only unambiguous visible fields; idempotent reads, no transports, legacy logs intact', () => {
  const p=fixture({url:PAGE+'#qfp-keep=1'}), a=area(p), list=p.add(a,'ol');
  p.row(list,'2028/2/29 10:30:15','每日签到','＋ 60 g'); p.row(list,T,'每日签到','+60g');
  p.row(list,'2028-02-28 09:01','施肥','施肥消耗','−20');
  for (const bad of [[T,'手机号 12345678901','+2'],['2029-02-29 12:00','签到','+3'],['今天','签到','+4'],
    [T,'签到','80'],[T,'签到','+90','-9'],[T,'签到','+10000000'],[T,'签到','+2','原始明细/fixture-secret']]) p.row(list,...bad);
  const hidden=p.row(list,T,'签到','+70'); hidden.style.opacity='0'; const off=p.row(list,T,'签到','+80'); off.offscreen=true;
  const clipped=p.row(list,T,'签到','+90'); clipped.children[2].covered=true;
  const nested=p.add(list,'section'); nested.attr['aria-label']='好友明细'; p.row(nested,T,'签到','+99'); p.row(p.body,T,'签到','+100');
  const sub=p.row(list,T,'签到'); const subregion=p.add(sub,'div'); subregion.attr['aria-label']='好友记录'; p.add(subregion,'span','+9');
  const link=p.row(list,T,'签到'); p.add(p.add(link,'a'),'span','+8');
  const obscured=p.row(list,T,'签到','+55'); obscured.children[2].attr['aria-hidden']='true'; Object.defineProperty(obscured.children[2],'innerText',{get(){assert.fail('read hidden field');}});
  assert.equal(p.boot(),'MANURE_READY'); assert.equal(p.boot(),'MANURE_READY');
  assert.deepEqual(p.rows(),[[T,'每日签到','+60g'],['2028-02-28 09:01','施肥 · 施肥消耗','-20']]);
  assert.match(p.panel(),/每日签到　\+60g/); p.win.dispatchEvent(new Event('scroll')); p.repaint();
  assert.equal(p.counts()[1],1); assert.equal(p.store.get('qfp_log_v1'),legacy); assert.deepEqual(p.forbidden,[]);
});
test('cap across sessions, do not display stale/malformed storage, observe late history, fail closed on leave', () => {
  const saved = Array.from({length:40},(_,i) => ['2027-01-01 10:'+String(i).padStart(2,'0'),'签到','+1']);
  const store=new Map([[KEY,JSON.stringify(saved)],['qfp_log_v1',legacy]]), p=fixture({store}), a=p.add(p.body,'section');
  p.add(a,'h2','肥料流水'); p.boot(); assert.match(p.panel(),/暂无/); assert.equal(p.counts()[1],0);
  p.row(a,T,'任务奖励','+100'); p.doc.hidden=true; p.repaint(); assert.equal(p.counts()[1],0);
  p.doc.hidden=false; p.doc.dispatchEvent(new Event('visibilitychange')); p.repaint();
  assert.equal(p.rows().length,40); assert.deepEqual(p.rows()[0],[T,'任务奖励','+100']); assert.ok(!store.get(KEY).includes('10:00'));
  const other=fixture({store,nav:false}); other.row(area(other),T,'任务奖励','+100'); other.boot(); assert.equal(other.counts()[1],0); assert.equal(other.panel(),undefined);
  p.win.dispatchEvent(new Event('scroll')); p.loc.pathname='/elsewhere'; p.win.navigation.dispatchEvent(new Event('currententrychange'));
  const n=p.counts(); p.repaint(); assert.deepEqual(p.counts(),n); assert.equal(p.panel(),undefined); assert.equal(p.boot(),'MANURE_SKIP');
  const malformed='[{"other":"fixture-secret"}]'; store.set(KEY,malformed);
  const q=fixture({store}); q.row(area(q),T,'签到','+1'); q.boot(); assert.equal(store.get(KEY),malformed); assert.doesNotMatch(q.panel(),/fixture-secret/);
  assert.deepEqual([...p.forbidden,...other.forbidden,...q.forbidden],[]); assert.equal(store.get('qfp_log_v1'),legacy);
});
