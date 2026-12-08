'use strict';
// Source-level regression checks for the temporary, private durable DoneTransport trace.
const fs = require('fs');
const path = require('path');
const entry = fs.readFileSync(path.join(__dirname, 'Entry.java'), 'utf8');
const transport = fs.readFileSync(path.join(__dirname, 'DoneTransport.java'), 'utf8');
function has(text, re, label) { if (!re.test(text)) throw new Error('missing diagnostic requirement: ' + label); }
has(entry, /LOG_FILE\s*=\s*"qfp_log\.txt"/, 'stable private log filename');
has(entry, /context\.getFilesDir\(\)/, 'private files fallback');
has(entry, /LOG_MAX_BYTES\s*=\s*8L\s*\*\s*1024\s*\*\s*1024/, 'bounded log size');
has(entry, /trimLocked\(f\)/, 'rolling trim');
has(transport, /collector armed page=/, 'collector armed trace');
has(transport, /receipt valid flow=.*admitted=/, 'validated receipt/admitted trace');
// Repeated polling of an unchanged snapshot must not append a line per cycle, or the file grows unbounded.
has(transport, /!value\.equals\(lastSnapshot\)/, 'snapshot change guard before logging');
has(transport, /lastSnapshot = value;/, 'snapshot memo update');
if (!/!value\.equals\(lastSnapshot\)\s*\|\|\s*\(admitted > 0 && admitted != lastAdmitted\)/.test(transport))
    throw new Error('admitted trace must be gated on a changed snapshot or a newly admitted receipt');
has(transport, /attempt flow=.*n=/, 'delivery attempt trace');
has(transport, /delivery flow=.*ack=/, 'ack/failure outcome trace');
has(transport, /receipt read failed=.*getClass\(\)\.getSimpleName\(\)/, 'read failure class only');
if (/receipt valid[^\n]*(?:cookie|token|payload|items=)/i.test(transport)) throw new Error('sensitive receipt contents must not be logged');

// A real full run lasts longer than the old 120-tick (10 minute) cap; the page log and the native receipt
// heartbeat must both outlive it, otherwise a slow first run loses its completion notice silently.
if (/ticks\[0\]\+\+\s*>\s*\d+/.test(entry)) throw new Error('welfare poller must not cap its lifetime by tick count');
has(entry, /private void startWelfarePoller\(View view, Method eval, Method url\)/, 'welfare poller entry point');
if (!/idle\[0\]/.test(entry)) throw new Error('welfare log poller must follow the page run state, not a tick budget');
// The receipt heartbeat has its own scheduled chain so a stopped log poller cannot disarm it.
if (!/beat\[0\] = new Runnable\(\)/.test(entry) || !/view\.postDelayed\(beat\[0\], 5000\)/.test(entry))
    throw new Error('native receipt heartbeat must run on its own chain, independent of the log poller');
const beatBody = entry.slice(entry.indexOf('beat[0] = new Runnable()'));
if (!/doneTransport\.observe\(view, eval, url\)/.test(beatBody.slice(0, 600)))
    throw new Error('heartbeat chain must re-arm the receipt collector each tick');
if (!/postDelayed\(beat\[0\], 11000\)/.test(entry) && !/postDelayed\(beat\[0\], 5000\)/.test(entry))
    throw new Error('heartbeat chain must schedule its first tick');

// Farm completion notices went missing while welfare worked; the farm page reused its runtime or not is
// invisible in the trace unless both the injection result and the __QFP_ACTIVE__ flag are recorded.
if (!/isFarm\(current\)/.test(entry)) throw new Error('farm injection result must be logged like welfare/water');
if (!/private static boolean isFarm\(String value\)/.test(entry)) throw new Error('isFarm page predicate must exist');
if (!/',active=' \+ \(!!window\.__QFP_ACTIVE__\)/.test(entry))
    throw new Error('diag probe must report __QFP_ACTIVE__ so farm runtime reuse is observable');

// 注入是幂等的，但重复注入曾把 00:19:04–00:20:52 的 108 秒写成 698KB（占整份日志 98%）。
// log path / inject / inject result / diag 这四类行必须按“内容变化才写”去重，不能每注入一次写一遍。
{
  if (!/private static String lastLogPath;/.test(entry)) throw new Error('log path must be memoized');
  if (!/if \(path != null && path\.equals\(lastLogPath\)\)/.test(entry))
    throw new Error('log path line must be skipped while unchanged');
  if (!/if \(!injectKey\.equals\(lastInjectKey\)\)/.test(entry))
    throw new Error('inject line must be skipped while the page/asset is unchanged');
  if (!/if \(!resultKey\.equals\(lastInjectResult\)\)/.test(entry))
    throw new Error('inject result line must be skipped while unchanged');
  // inject result 的去重键必须带页面，否则农场写过的 QFP_READY 会把福利的首次结果吞掉。
  if (!/String resultKey = injectKey \+ " => " \+ result;/.test(entry))
    throw new Error('inject result memo key must include the page/asset, not the bare value');
  if (!/DIAG_SEEN\.add\(diagKey\)/.test(entry))
    throw new Error('diag probe must skip repeating the same report');
  if (!/String diagKey = injectKey \+ " => " \+ diag;/.test(entry))
    throw new Error('diag memo key must include the page/asset');
  if (!/DIAG_SEEN\.size\(\) > DIAG_SEEN_MAX\) DIAG_SEEN\.clear\(\)/.test(entry))
    throw new Error('diag memo must stay bounded');
  // 去重不能把新一轮的第一行吞掉：跨天滚动时必须清空记忆。
  if (!/lastInjectKey = null;\s*lastInjectResult = null;/.test(entry))
    throw new Error('injection memo must reset when the log day rolls over');
}

// The heartbeat re-arms the collector every few seconds; on a detached view getUrl() throws
// InvocationTargetException and logged a harmless "collector arm failed" every cycle. Guard before reflecting.
{
  const observeAt = transport.indexOf('void observe(View view, Method eval, Method url)');
  if (observeAt < 0) throw new Error('observe() must exist');
  const head = transport.slice(observeAt, observeAt + 900);
  const guard = head.indexOf('if (view.getWindowToken() == null) return;');
  const invoke = head.indexOf('url.invoke(view)');
  if (guard < 0) throw new Error('observe() must skip detached views before probing the URL');
  if (invoke > 0 && guard > invoke) throw new Error('detached-view guard must precede url.invoke()');
}

console.log('PASS filelog diagnostics: private destination, bounded rolling, lifecycle events, no receipt payload, '
    + 'run-state poller without tick cap, independent receipt heartbeat');
