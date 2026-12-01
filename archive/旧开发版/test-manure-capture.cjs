'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/manure.js', 'utf8');
const logs = [];
const storage = new Map([['qfp_log_v1', '1|keep unrelated' + String.fromCharCode(10) + '2|[manure] old capture']]);
class FakeXHR extends EventTarget {
  open(method, url) { this._method = method; this._url = url; }
  getResponseHeader() { return 'application/json'; }
  respond(payload) {
    this.status = 200; this.responseURL = this._url; this.responseType = 'text';
    this.responseText = JSON.stringify(payload); this.dispatchEvent(new Event('load'));
  }
}
const context = {
  URL, XMLHttpRequest: FakeXHR,
  location: new URL('https://b.quark.cn/apps/quark_baba_farm/routes/manure'),
  document: {hidden: false},
  localStorage: {getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, String(v))},
  fetch(input) {
    const url = typeof input === 'string' ? input : input.url;
    return Promise.resolve({url, status: 200, headers: {get: () => 'application/json'},
      clone: () => ({text: async () => JSON.stringify({data: {pointAmount: 1600, userId: 'fixture-user', reward: {type: 'farm', amount: 1600}}})})});
  },
};
context.window = context; context.top = context;
context.Qfp = {log: text => logs.push(String(text))};
assert.equal(vm.runInNewContext(source, context), 'QFP_MANURE_CAPTURE');
assert.equal(storage.get('qfp_log_v1'), '1|keep unrelated', 'legacy manure capture rows are purged without dropping other logs');
const wrappedFetch = context.fetch;
assert.equal(vm.runInNewContext(source, context), 'QFP_MANURE_CAPTURE');
assert.equal(context.fetch, wrappedFetch, 'reinjection must not wrap fetch twice');
(async () => {
  const reply = await context.fetch({url: 'https://farm-server.quark.cn/api/v1/reward/flow?token=FAKE_SECRET'});
  assert.equal(reply.status, 200);
  await new Promise(resolve => setImmediate(resolve));
  const xhr = new FakeXHR(); xhr.open('GET', 'https://b.quark.cn/api/v1/task/records?auth=FAKE_SECRET');
  xhr.respond({data: [{taskName: '看视频', rewardAmount: 1200, accountUid: 'fixture-user'}]});
  const historyPayload = {success: true, code: 'OK', data: Array.from({length: 10}, (_, i) => ({
    createTime: 1000 + i, detail: '+' + (100 + i), from: '测试来源', title: '任务奖励 ' + i,
    icon: 'omit', accountUid: 'fixture-user'}))};
  const history = new FakeXHR(); history.open('GET', 'https://farm-server.quark.cn/manureHis?token=FAKE_SECRET');
  history.respond(historyPayload);
  const ignored = new FakeXHR(); ignored.open('GET', 'https://px.wpk.quark.cn/api/v1/jconfig');
  ignored.respond({cip: 'SENSITIVE_IP', actions: ['config']});
  class FakeXHR2 extends EventTarget {
    open(method, url) { this._method = method; this._url = url; }
    getResponseHeader() { return 'application/json'; }
    respond(payload) { this.status = 200; this.responseURL = this._url; this.responseType = 'text';
      this.responseText = JSON.stringify(payload); this.dispatchEvent(new Event('load')); }
  }
  const second = {URL, XMLHttpRequest: FakeXHR2,
    location: new URL('https://b.quark.cn/apps/quark_baba_farm/routes/manure'),
    document: {hidden: false}, localStorage: context.localStorage};
  second.window = second; second.top = second; second.Qfp = {log: text => logs.push(String(text))};
  assert.equal(vm.runInNewContext(source, second), 'QFP_MANURE_CAPTURE');
  const replay = new FakeXHR2(); replay.open('GET', 'https://farm-server.quark.cn/manureHis?token=FAKE_SECRET');
  replay.respond(historyPayload);
  const captures = logs.filter(x => x.includes('[manure-v2]') && /(?:GET|POST) /.test(x));
  assert.equal(captures.length, 3, 'history response emits metadata and every row in bounded chunks');
  assert.match(captures[0], /farm-server\.quark\.cn\/manureHis/);
  assert.match(captures[0], /count":10/);
  assert.match(captures[1], /rows\[0\]/);
  assert.match(captures[1], /任务奖励 0/);
  assert.match(captures[2], /rows\[8\]/);
  assert.match(captures[2], /任务奖励 9/);
  assert.doesNotMatch(logs.join('\n'), /FAKE_SECRET|fixture-user|SENSITIVE_IP|px\.wpk|queryTaskList|omit/);
  console.log('PASS: manure capture allowlists manureHis/SSR only, emits all bounded history rows, deduplicates, and preserves original fetch/XHR results');
})().catch(error => { console.error(error); process.exitCode = 1; });
