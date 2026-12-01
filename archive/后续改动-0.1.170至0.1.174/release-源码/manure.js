(function () {
  'use strict';
  const PAGE = 'https://b.quark.cn/apps/quark_baba_farm/routes/manure';
  // Only the canonical personal page (optionally the host's keep-screen fragment).
  // A query can select a different view: do not inspect it or attempt to interpret it.
  const urls = new Set(['','#qfp-keep=0','#qfp-keep=1','#qfp-auto=0&qfp-keep=0','#qfp-auto=0&qfp-keep=1'].map(f => PAGE + f));
  const here = () => window === window.top && urls.has(location.href);
  if (!here()) return 'MANURE_SKIP';
  const FLAG = Symbol.for('qfp.manure.release.v1'), KEY = 'qfp_manure_release_rows_v1', LIMIT = 40;
  if (document[FLAG]) return 'MANURE_READY';
  const headings = '我的肥料明细 我的肥料记录 我的肥料流水 我的施肥记录 肥料明细 肥料记录 肥料流水 施肥记录 肥料收支明细'.split(' ');
  const named = headings.map(h => '[aria-label="' + h + '"]').join(',');
  const group = 'section,article,dialog,[role="region"],[role="dialog"],.manure-history';
  const row = 'li,tr,[role="row"],[role="listitem"],.manure-history-item,.history-item,.history-row,.record-item';
  const foreign = 'nav,aside,form,a,button,input,select,textarea,iframe,object,embed,[role="link"],[role="button"],[contenteditable]';
  const titles = new Set('签到 每日签到 签到奖励 每日签到奖励 任务奖励 每日任务 日常任务 做任务得肥料 领取肥料 肥料奖励 施肥 施肥消耗 使用肥料 浇水 浇水消耗 施肥礼包 拆包礼包 明日礼包 活动奖励'.split(' '));
  const amount = /^[+-](?:0|[1-9]\d{0,6})(?:克|g)?$/;
  function stamp(s) {
    const m = /^(20\d\d)([-/.])(0?[1-9]|1[0-2])\2(0?[1-9]|[12]\d|3[01])[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/.exec(s);
    if (!m || +m[4] > new Date(Date.UTC(+m[1],+m[3],0)).getUTCDate()) return null;
    return m[1] + '-' + m[3].padStart(2,'0') + '-' + m[4].padStart(2,'0') + ' ' + m[5];
  }
  function visible(e, hit) {
    if (!e.isConnected || e.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    for (let p = e; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) <= 0.05 || s.contentVisibility === 'hidden') return false;
    }
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (!hit) return true;
    const l = Math.max(0,r.left), t = Math.max(0,r.top), b = Math.min(innerHeight,r.bottom), z = Math.min(innerWidth,r.right);
    return z > l && b > t && e.contains(document.elementFromPoint((l + z) / 2, (t + b) / 2));
  }
  function historyArea() {
    const areas = new Set();
    for (const a of document.querySelectorAll(named)) if (visible(a,false)) areas.add(a);
    if (!areas.size) for (const h of document.querySelectorAll('h1,h2,h3,h4,caption,[role="heading"],.history-heading,.manure-history-title,.history-title')) {
      if (h.childElementCount || !visible(h,false) || !headings.includes(h.innerText.trim())) continue;
      const p = h.parentElement, a = p?.tagName === 'HEADER' ? p.parentElement : p;
      if (a && (a.matches(group + ',ul,ol,table,[role="list"]') || a.tagName === 'DIV') && !a.hasAttribute('aria-label')) areas.add(a);
    }
    if (areas.size !== 1) return null; // No page-wide text fallback, including on ambiguous layouts.
    const a = areas.values().next().value;
    for (let p = a.parentElement; p; p = p.parentElement) if (p.hasAttribute('aria-label') && !p.matches(named)) return null;
    return a === document.body || a === document.documentElement || a.closest(foreign) ? null : a;
  }
  function record(r, area) {
    const box = r.getBoundingClientRect();
    if (box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) return null;
    for (let p = r.parentElement; p && p !== area; p = p.parentElement)
      if (p.matches(group + ',' + row + ',[aria-label],' + foreign)) return null;
    if (r.matches('[aria-label],' + foreign) || r.querySelector(row + ',' + group + ',[aria-label],' + foreign)) return null;
    const cells = r.querySelectorAll('time,td,span,div,p,small,b,strong,em');
    if (cells.length > 32) return null;
    let time, delta; const names = [];
    for (const e of cells) {
      if (e.childElementCount || !visible(e,true)) continue;
      const s = e.innerText.trim();
      if (!s) continue;
      if (s.length > 24) return null;
      const date = stamp(s), n = s.replace(/^＋/,'+').replace(/^[−－]/,'-').replace(/^([+-]) /,'$1').replace(/ (克|g)$/,'$1');
      if (!time && date) time = date;
      else if (!delta && amount.test(n)) delta = n;
      else if (names.length < 2 && titles.has(s)) names.push(s);
      else return null; // Unknown detail, partial or ambiguous row: never export raw text.
    }
    return time && delta && names.length ? [time,names.join(' · '),delta] : null;
  }
  function valid(r) {
    if (!Array.isArray(r) || r.length !== 3 || !r.every(x => typeof x === 'string' && x.length <= 24 && x === x.trim())) return false;
    const parts = r[1].split(' · ');
    return stamp(r[0]) === r[0] && parts.length <= 2 && parts.every(x => titles.has(x)) && amount.test(r[2]);
  }
  function remember(rows) {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw !== null && raw.length > 8192) return;
      const old = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(old) || old.length > LIMIT || !old.every(valid)) return; // Leave unrecognized storage alone.
      const set = new Map(old.concat(rows).map(r => [JSON.stringify(r), r]));
      const kept = [...set.values()].sort((a,b) => a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0).slice(0,LIMIT);
      const next = JSON.stringify(kept);
      if (next !== raw) localStorage.setItem(KEY,next);
    } catch (_) { /* Storage is optional. The official view remains usable. */ }
  }
  let panel, timer = 0, closed = false;
  function refresh() {
    timer = 0;
    if (closed || !here()) return stop();
    if (document.hidden || !document.body) return;
    const area = historyArea(), seen = new Map();
    if (!area) { panel?.remove(); return; }
    const candidates = area.querySelectorAll(row);
    for (let i = 0; i < Math.min(240,candidates.length) && seen.size < LIMIT; i++) {
      const r = record(candidates[i],area);
      if (r) seen.set(JSON.stringify(r),r);
    }
    const rows = [...seen.values()];
    if (!here()) return stop();
    if (rows.length) remember(rows);
    // Only mirror current official rows, never present a previous login's cache as this user's data.
    // Older engines cannot notify a silent same-document route change. There the official list is the only display.
    if (!window.navigation) return;
    if (!panel) { panel = document.createElement('aside'); panel.style.cssText = 'position:static;pointer-events:none;white-space:pre-line'; }
    const text = '本页可见肥料流水（只读）\n' + (rows.slice(0,5).map(r => r.join('　')).join('\n') || '暂无可识别的可见流水');
    if (panel.textContent !== text) panel.textContent = text;
    if (!panel.isConnected) document.body.appendChild(panel); // In flow, outside the official list; no controls or handlers.
  }
  function schedule() {
    if (closed || !here()) return stop();
    if (!timer && !document.hidden) timer = setTimeout(refresh,120);
  }
  const observer = new MutationObserver(schedule), events = ['scroll','resize','hashchange','popstate','pageshow'];
  function leave(e) {
    if (!e.persisted) return stop();
    clearTimeout(timer); timer = 0; panel?.remove(); // A restored document rechecks its route on pageshow.
  }
  function stop() {
    if (closed) return;
    closed = true; clearTimeout(timer); observer.disconnect(); panel?.remove();
    for (const k of events) window.removeEventListener(k,schedule,true);
    window.navigation?.removeEventListener('currententrychange',schedule);
    window.removeEventListener('pagehide',leave); document.removeEventListener('visibilitychange',schedule);
    delete document[FLAG];
  }
  document[FLAG] = true;
  observer.observe(document,{childList:true,characterData:true,subtree:true,attributes:true,
    attributeFilter:['class','style','hidden','inert','aria-hidden','aria-label','open','role']});
  for (const k of events) window.addEventListener(k,schedule,{capture:true,passive:true});
  window.navigation?.addEventListener('currententrychange',schedule);
  window.addEventListener('pagehide',leave); document.addEventListener('visibilitychange',schedule);
  refresh(); return 'MANURE_READY';
})();
