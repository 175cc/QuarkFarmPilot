(function () {
  'use strict';
  // Standalone APK asset. The host evaluates this expression and reads its return value.
  const ID = 'eta-quark-farm-pilot';
  const farm = () => window === window.top && location.origin === 'https://b.quark.cn' &&
    location.pathname === '/apps/quark_baba_farm/routes/index';
  const plainRoute = () => !location.hash || /^#qfp-auto=0&qfp-keep=[01]$/.test(location.hash);
  if (!farm()) return 'QFP_SKIP';

  const SIGN = '.sign-in-task-item', WRAP = '.sign-in-task-wrap';
  const LIST = '.farm-task-list,.task-list-wrap,.task-list,[aria-label="农场任务"],[aria-label="做任务得肥料"]';
  const TASK = '[data-task-id],.task-item,.task-row,.task-card';
  const GIFT = '.multi-open-gift,.tomorrow-gift,.gift-card,[aria-label="施肥礼包"],[aria-label="拆包礼包"],[aria-label="明日礼包"]';
  const CARD = [SIGN, TASK, GIFT].join(',');
  const ISLAND = 'section,article,aside,nav,dialog,[role="region"],[role="dialog"],[role="alertdialog"],[popover]';
  const CONTROL = 'button,[role="button"],.task-btn,.gift-btn,.claim-btn';
  const STATUS = '.task-status,.gift-status,.claim-status,[role="status"]';
  const LINK = 'a,form,label,input,select,textarea,iframe,summary,[role="link"],[contenteditable],[href],[form],[formaction],[target],[download],[data-url],[data-href],[data-link],[onclick],[popovertarget],[commandfor],[aria-haspopup],[data-scheme],[data-deeplink],[data-redirect]';
  const INACTIVE = '[disabled],[inert],[aria-disabled="true"],[aria-busy="true"],.disabled,.pending,.loading,.locked';
  const COST = /购买|支付|开通|付款|付费|充值|下单|订购|订阅|签约|续订|续费|扣费|扣款|扣除|花费|消费|换购|加购|兑换|会员|绑卡|免密|试用|商城|优惠券|结算|投保|[￥¥]|\d\s*元|purchase|pay(?:ment)?|checkout|subscri(?:be|ption)|buy|cashier|order[-_]?form/i;
  const NOT_READY = /未完成|待完成|进行中|未达标|未解锁|待解锁|未开始|未达到|未就绪|待开始|倒计时|需观看|需浏览|完成后|暂不可|不可领|尚不可|去完成|去观看|继续观看|观看后|去浏览|去游戏|去挑战|打开.{0,5}(?:App|应用)|领取中|处理中|加载中|请先|pending/i;
  const READY = ['可领取', '待领取', '奖励可领取'];
  const DONE = ['已领取', '今日已领', '今日已领取'];
  const GIFT_NAMES = {multi: ['施肥礼包', '拆包礼包'], tomorrow: ['明日礼包']};
  const LIST_NAMES = ['农场任务', '做任务得肥料', '每日任务', '任务列表'];
  const all = (p, s) => Array.from(p.querySelectorAll(s));
  const one = a => a.length === 1 ? a[0] : null;
  const text = e => e ? e.textContent.trim().replace(/\s+/g, ' ') : '';
  const idOK = id => /^[1-9]\d{0,15}$/.test(id || '') && Number.isSafeInteger(Number(id));
  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-'); };
  const day = today();

  function shown(e) {
    if (!e || !e.isConnected || e.getRootNode() !== document || e.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight)) return false;
    for (let n = e; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.visibility !== 'visible' || s.display === 'none' || Number(s.opacity) <= 0.05 || s.contentVisibility === 'hidden') return false;
    }
    return true;
  }
  function exposed(e) {
    if (!shown(e) || typeof document.elementFromPoint !== 'function') return false;
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint((Math.max(0,r.left) + Math.min(innerWidth,r.right)) / 2,
      (Math.max(0,r.top) + Math.min(innerHeight,r.bottom)) / 2);
    return !!hit && e.contains(hit);
  }
  function owned(row, selector) { return all(row, selector).filter(e => e.closest(CARD) === row); }
  function simpleCard(row, sign = false) {
    return !!row && !row.matches(LINK) && (sign || !row.matches(CONTROL)) && !row.parentElement?.closest(CARD) &&
      !row.querySelector(CARD + ',' + ISLAND);
  }
  const readyCodes = ['ready','claimable','can_receive','available',...READY];
  const doneCodes = ['received','claimed','signed','completed',...DONE,'已签到'];
  const flags = ['data-state','data-status','data-task-state','data-task-status','data-gift-state','data-gift-status','data-claim-state','data-claim-status'];
  const busyFlags = ['data-pending','data-loading','data-disabled'];
  function stateAllows(n, codes) {
    if (busyFlags.some(k => n.hasAttribute(k) && !['false','0'].includes(n.getAttribute(k)))) return false;
    if (codes === readyCodes && ['data-ready','data-claimable'].some(k => n.hasAttribute(k) && !['true','1'].includes(n.getAttribute(k)))) return false;
    for (const k of flags) {
      const v = n.getAttribute(k);
      if (v !== null && !codes.includes(v.toLowerCase())) return false;
    }
    return true;
  }
  const flagged = [...flags,...busyFlags,'data-ready','data-claimable'].map(k => '[' + k + ']').join(',');
  function cardAllows(row,codes) { return stateAllows(row,codes) && all(row,flagged).every(n => stateAllows(n,codes)); }
  function plainLabel(e, allowed) {
    if (!e || !allowed.includes(text(e)) || !exposed(e) || e.hasAttribute('aria-labelledby') || e.hasAttribute('aria-describedby')) return false;
    return ['aria-label','title'].every(k => !e.hasAttribute(k) || e.getAttribute(k).trim() === text(e)) &&
      // A hidden child must not supply part (or all) of the apparent action label.
      all(e, '*').every(shown);
  }
  function settled(row, state, labels) {
    return plainLabel(state,labels) && !NOT_READY.test(text(row)) &&
      !row.closest('[aria-busy="true"],.pending,.loading') && !row.querySelector('[aria-busy="true"],.pending,.loading') &&
      cardAllows(row,doneCodes);
  }
  function actionOK(row, target, action) {
    const sign = action === 'sign', wrapper = target?.parentElement?.closest(CONTROL);
    if (!simpleCard(row,sign) || !target || target.closest(CARD) !== row || !['BUTTON','SPAN','DIV'].includes(target.tagName) ||
        target.closest(LINK + ',' + INACTIVE) || (wrapper && !(sign && wrapper === row)) || target.querySelector(LINK + ',' + CONTROL) ||
        row.querySelector(LINK + ',' + INACTIVE) || getComputedStyle(target).pointerEvents === 'none') return false;
    const body = text(row);
    if (!body || body.length > 640 || COST.test(body) || NOT_READY.test(body) || /已领|已签/.test(body) || !cardAllows(row,readyCodes)) return false;
    const dialog = row.closest('dialog,[role="dialog"],[role="alertdialog"]');
    if (dialog && COST.test(text(dialog))) return false;
    for (let n = target; n; n = n.parentElement) {
      const hint = n.getAttribute('data-action'), role = n.getAttribute('role');
      if (hint !== null && !(sign ? ['sign','sign-in','signin','check-in'] : ['claim','receive','claim-reward']).includes(hint.toLowerCase())) return false;
      if (n === wrapper && (n.hasAttribute('aria-labelledby') || n.hasAttribute('aria-describedby') ||
          ['aria-label','title'].some(k => n.hasAttribute(k) && !['签到','今日签到','立即签到','可领取'].includes(n.getAttribute(k))))) return false;
      if ((n === target || n === wrapper) && role !== null && role !== 'button') return false;
      if ((n === target || n === wrapper) && n.tagName === 'BUTTON' && (n.form || ['submit','reset'].includes(n.getAttribute('type')?.toLowerCase()))) return false;
      if (!stateAllows(n,readyCodes) || ['id','class','aria-label','title'].some(k => {
        const value = n.getAttribute(k) || ''; return COST.test(value) || NOT_READY.test(value);
      })) return false;
    }
    return true;
  }
  const record = (key, name, row, status = '只读', target = null) => ({key, name, row, status, target});
  function signRow() {
    // The bubble identifies today's item. Other days may also have a day label.
    const cards = all(document, SIGN).filter(r => shown(r) && owned(r, '.sign-in-item-bubble').some(shown));
    const row = one(cards), result = record('sign', '签到', row);
    if (!row) {
      if (serverSignToday === true) result.status = '已确认（原页查询）';
      else if (serverSignToday === false) result.status = '只读 · 服务端显示未签到，原页按钮未绑定';
      return result;
    }
    if (!simpleCard(row,true) || !row.closest(WRAP) || row.closest(LIST + ',' + GIFT)) return result;
    const bubble = one(owned(row,'.sign-in-item-bubble')), label = one(owned(row,'.sign-in-day'));
    if (!shown(bubble) || !shown(label)) return result;
    if (row.classList.contains('completed')) {
      if (!row.classList.contains('start') && settled(row,label,['已签到','今日已签到',...DONE])) result.status = '已确认';
    } else if (row.classList.contains('start') && plainLabel(label,['可领取']) && actionOK(row,label,'sign') &&
        owned(row, CONTROL).every(n => n === label)) return record('sign','签到',row,'可领取',label);
    return result;
  }
  // Home data is a display snapshot. It may veto a contradictory gift, never authorize a click.
  function homeData() {
    const p = window.__INITIAL_PROPS__;
    return [p?.initialProps?.initialData?.homeData,p?.initialData?.homeData,p?.initialData,
      p?.initialProps?.initialData,p?.homeData].find(h => h?.gameInfo) || {};
  }
  function claimRow(key, name, row, labels, veto) {
    const r = record(key,name,row);
    if (!row || !simpleCard(row) || !shown(row)) return r;
    const state = one(owned(row, STATUS));
    if (!shown(state)) return r;
    const status = text(state);
    const controls = owned(row, CONTROL), target = one(controls);
    if (DONE.includes(status)) {
      if (settled(row,state,DONE) && (controls.length === 0 || (target &&
          (target.closest('[disabled],[aria-disabled="true"]') || plainLabel(target,DONE))))) r.status = '已确认';
      return r;
    }
    if (!READY.includes(status)) { r.status = NOT_READY.test(status) ? '待完成 · 只读' : '只读'; return r; }
    if (!veto && target && !target.contains(state) && !state.contains(target) && plainLabel(state, READY) &&
        plainLabel(target, labels) && actionOK(row,target,'claim')) return record(key,name,row,'可领取',target);
    return r;
  }
  function giftRow(key, home) {
    const names = GIFT_NAMES[key];
    const choices = all(document,GIFT).map(row => {
      const titles = owned(row,'.gift-title,.gift-name,h2,h3,[role="heading"]');
      const aria = row.getAttribute('aria-label');
      const title = one(titles);
      const typed = row.matches(key === 'multi' ? '.multi-open-gift' : '.tomorrow-gift');
      const identified = names.includes(aria) || titles.some(n => names.includes(text(n))) || typed;
      const exact = (!aria || names.includes(aria)) && (!titles.length || (shown(title) && names.includes(text(title)))) &&
        (names.includes(aria) || !!title) && !row.closest(LIST + ',' + WRAP) &&
        !row.matches(key === 'multi' ? '.tomorrow-gift' : '.multi-open-gift');
      return {row,identified,exact};
    }).filter(x => x.identified);
    const g = one(choices), data = home.activityData;
    const model = key === 'multi' ? data?.multiOpenGift : data?.tomorrowGift;
    const veto = model?.todayReceived === true || (model?.status != null && model.status !== 'CAN_RECEIVE');
    return claimRow(key,names[0],g?.exact ? g.row : null,['领取','立即领取','领取礼包',...names.map(n => '领取' + n)],veto);
  }
  function taskRows() {
    const lists = all(document,LIST).filter(list => {
      if (!shown(list) || list.closest(CARD) || list.matches(LINK + ',' + CONTROL)) return false;
      const titles = all(list,'.task-list-title,h2,h3,[role="heading"]').filter(n => !n.closest(CARD) && n.closest(LIST) === list);
      const title = one(titles), aria = list.getAttribute('aria-label');
      return (!aria || LIST_NAMES.includes(aria)) && (!titles.length || (shown(title) && LIST_NAMES.includes(text(title)))) &&
        (list.matches('.farm-task-list') || LIST_NAMES.includes(aria) || !!title);
    });
    const list = one(lists);
    if (!list) return [];
    const rows = all(list,TASK).filter(r => r.closest(LIST) === list);
    if (rows.length > 80) return [];
    const ids = rows.map(r => r.getAttribute('data-task-id'));
    return rows.map((row,i) => {
      const id = ids[i], key = idOK(id) && ids.indexOf(id) === ids.lastIndexOf(id) ? 't:' + id : null;
      const title = one(owned(row,'.task-name,.task-title,[role="heading"],h3,h4'));
      const name = shown(title) && text(title).length <= 72 ? text(title) : '';
      const sameRegion = row.parentElement.closest(ISLAND) === list.closest(ISLAND);
      if (!key || !name || !sameRegion || !simpleCard(row) || row.closest(WRAP + ',' + GIFT) ||
          (row.hasAttribute('aria-label') && row.getAttribute('aria-label') !== name)) return record(null,name || '未识别任务',row);
      const meters = owned(row,'.task-progress');
      const match = shown(one(meters)) && /^(\d{1,6})\s*\/\s*(\d{1,6})$/.exec(text(meters[0]));
      const veto = meters.length > 0 && (!match || +match[2] <= 0 || +match[1] !== +match[2]);
      const r = claimRow(key,name,row,['领取','立即领取','领取奖励','领取肥料'],veto);
      if (match) r.progress = match[1] + '/' + match[2];
      return r;
    });
  }
  // Passive mirrors of the page's own read-only task/sign responses. Never issue requests
  // and never retain tokens, URLs, credentials, or raw response bodies.
  let taskListSnapshot = null, serverSignToday = null, repaintTaskPanel = null;
  function farmApiPath(value) {
    try {
      const u = new URL(typeof value === 'string' ? value : value?.url, location.href);
      if (u.protocol !== 'https:' || u.hostname !== 'farm-server.quark.cn') return '';
      if (u.pathname === '/task/queryTaskList') return 'tasks';
      if (u.pathname === '/task/querySignIn') return 'sign';
    } catch (_) {}
    return '';
  }
  function receiveFarmResponse(path,payload) {
    try {
      if (!farm() || payload?.success !== true || payload?.code !== 'OK') return;
      if (path === 'sign') {
        const value = payload?.data?.todayCompleted;
        if (typeof value !== 'boolean') return;
        serverSignToday = value;
        try { repaintTaskPanel?.(); } catch (_) {}
        return;
      }
      if (path !== 'tasks') return;
      const values = payload?.data?.values;
      if (!Array.isArray(values) || values.length > 80) return;
      const seen = new Set(), rows = [];
      for (const item of values) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || !Number.isSafeInteger(item.id) || item.id <= 0 || seen.has(item.id)) continue;
        const rawName = [item.name,item.title,item.taskName,item.event].find(v => typeof v === 'string' && v.trim());
        const name = rawName ? rawName.trim().replace(/\s+/g,' ').slice(0,72) : '';
        if (!name) continue;
        seen.add(item.id);
        const n = v => Number.isFinite(v) && v >= 0 ? v : null;
        rows.push({id:item.id,name,progress:n(item.dayTimes?.progress) ?? n(item.progress),
          target:n(item.dayTimes?.target) ?? n(item.target),state:Number.isSafeInteger(item.state) ? item.state : null,
          needReceive:typeof item.needReceive === 'boolean' ? item.needReceive : null});
      }
      taskListSnapshot = rows;
      try { repaintTaskPanel?.(); } catch (_) {}
    } catch (_) { /* Malformed page data is ignored; no action is enabled. */ }
  }
  function installTaskListObserver() {
    try {
      const XHR = window.XMLHttpRequest, proto = XHR?.prototype;
      if (proto && typeof proto.open === 'function' && !proto.__qfpFarmReadObserver) {
        const originalOpen = proto.open;
        proto.open = function () {
          const requested = arguments[1], path = farmApiPath(requested);
          const result = Reflect.apply(originalOpen,this,arguments);
          if (path) this.addEventListener('load',() => {
            try {
              if (farmApiPath(this.responseURL || requested) !== path || this.status < 200 || this.status >= 300) return;
              const payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
              receiveFarmResponse(path,payload);
            } catch (_) {}
          },{once:true});
          return result;
        };
        Object.defineProperty(proto,'__qfpFarmReadObserver',{value:true});
      }
    } catch (_) {}
    try {
      const originalFetch = window.fetch;
      if (typeof originalFetch === 'function' && !originalFetch.__qfpFarmReadObserver) {
        const observedFetch = function () {
          const requested = arguments[0]?.url ?? arguments[0], path = farmApiPath(requested);
          const promise = Reflect.apply(originalFetch,this,arguments);
          if (path) Promise.resolve(promise).then(response => {
            try {
              if (!response?.ok || farmApiPath(response.url || requested) !== path || typeof response.clone !== 'function') return;
              response.clone().json().then(payload => receiveFarmResponse(path,payload)).catch(() => {});
            } catch (_) {}
          }).catch(() => {});
          return promise;
        };
        Object.defineProperty(observedFetch,'__qfpFarmReadObserver',{value:true});
        window.fetch = observedFetch;
      }
    } catch (_) {}
  }
  function taskRowsFromApi() {
    return (taskListSnapshot || []).map(item => {
      const r = record('t:' + item.id,item.name,null,'服务端任务已读取 · 原页控件未绑定，只读');
      if (item.progress !== null && item.target !== null) r.progress = item.progress + '/' + item.target;
      return r;
    });
  }
  function snapshot() {
    const home = homeData(), domTasks = taskRows(), byId = new Set(domTasks.map(r => r.key).filter(Boolean));
    for (const r of domTasks) {
      const id = r.row?.getAttribute('data-task-id');
      if (idOK(id)) byId.add('t:' + id);
    }
    const rows = [...domTasks,...taskRowsFromApi().filter(r => !byId.has(r.key))];
    return {home, rows: [signRow(),giftRow('multi',home),giftRow('tomorrow',home),...rows]};
  }
  installTaskListObserver();

  const SELECTION = 'qfp_task_selection_v1', ENTRY = 'qfp_entry_auto_enabled_v1';
  const BOOK = 'qfp_farm_release_receipts_v1';
  function selection() {
    try {
      const raw = localStorage.getItem(SELECTION);
      const obj = raw === null ? {} : JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length > 200 ||
          !Object.entries(obj).every(([id,v]) => idOK(id) && v === false)) return null;
      return obj;
    } catch (_) { return null; }
  }
  const selected = (r, prefs) => !!r.key && (!r.key.startsWith('t:') || (!!prefs && prefs[r.key.slice(2)] !== false));
  function autoOn() { try { return localStorage.getItem(ENTRY) === '1'; } catch (_) { return false; } }
  // Per tab and local day, including reload. No account identifier or reward amount is persisted.
  function receipts() {
    try {
      const raw = sessionStorage.getItem(BOOK);
      if (raw === null) return {};
      const b = JSON.parse(raw);
      if (!/^\d{4}-\d{1,2}-\d{1,2}$/.test(b.day) || !b.items || typeof b.items !== 'object' || Array.isArray(b.items) ||
          Object.keys(b.items).length > 128 || !Object.entries(b.items).every(([k,v]) =>
            (['sign','multi','tomorrow'].includes(k) || (k.startsWith('t:') && idOK(k.slice(2)))) && ['pending','confirmed'].includes(v))) return null;
      return b.day === day ? b.items : {};
    } catch (_) { return null; }
  }
  function mark(key, value) {
    try {
      const items = receipts();
      if (!items || today() !== day || (value === 'pending' ? items[key] || Object.keys(items).length >= 128 : items[key] !== 'pending')) return false;
      items[key] = value;
      sessionStorage.setItem(BOOK, JSON.stringify({day,items}));
      return receipts()?.[key] === value;
    } catch (_) { return false; }
  }

  // Output only: these records are never input to a plan, reservation or original-page action.
  function completionSignals(host, key, flow) {
    const attr = 'data-qfp-auto-done', ttl = 120000, maxMs = 86400000, space = 0x100000000000;
    const fifo = []; // [wall time at completion, wire entry]; per-entry TTL is never renewed by replay.
    let sequence;
    const hex = (v,n) => v.toString(16).padStart(n,'0');
    const display = () => host.setAttribute(attr,fifo.map(r => r[1]).join(','));
    function monotonic() {
      try { const t = typeof performance !== 'undefined' && performance.now(); return Number.isFinite(t) ? t : null; }
      catch (_) { return null; }
    }
    function restore() {
      try {
        const raw = sessionStorage.getItem(key); if (!raw || raw.length > 1024) return;
        const rows = JSON.parse(raw), now = Date.now(), seen = new Set();
        if (!Array.isArray(rows) || rows.length > 8) return;
        for (const r of rows) {
          if (!Array.isArray(r) || r.length !== 2 || !Number.isSafeInteger(r[0]) || r[0] < 0 ||
              r[0] > now || now-r[0] > ttl || typeof r[1] !== 'string') continue;
          const m = /^([0-9a-f]{24}):(0|[1-9][0-9]{0,7})$/.exec(r[1]);
          if (!m || m[1][12] !== flow || Number(m[2]) > maxMs || seen.has(m[1])) continue;
          seen.add(m[1]); fifo.push(r);
        }
        if (fifo.length) display();
      } catch (_) {} // An unavailable cache does not disable the in-document channel.
    }
    function begin() {
      try {
        const wall = Date.now(), mono = monotonic();
        if (!Number.isSafeInteger(wall) || wall < 0 || wall > 0xffffffffffff) return null;
        if (sequence === undefined) sequence = Math.floor(Math.random()*space);
        // Separate flow namespaces; a document-random 44-bit counter distinguishes same-ms runs.
        let id;
        do { id = hex(wall,12)+flow+hex(sequence,11); sequence = (sequence+1)%space; }
        while (fifo.some(r => r[1].slice(0,24) === id));
        return {id,wall,mono};
      } catch (_) { return null; }
    }
    function complete(t) {
      if (!t || t.published) return;
      t.published = true;
      try {
        const wall = Date.now(), mono = monotonic();
        const elapsed = mono !== null && t.mono !== null ? mono-t.mono : wall-t.wall;
        if (!Number.isFinite(elapsed)) return;
        fifo.push([wall,t.id+':'+Math.max(0,Math.min(maxMs,Math.round(elapsed)))]);
        if (fifo.length > 8) fifo.shift();
        display();
        try { sessionStorage.setItem(key,JSON.stringify(fifo)); } catch (_) {}
      } catch (_) {} // Reporting must never change the outcome of the business run.
    }
    return {begin,complete,restore};
  }

  // Optional page-owned identity evidence, compared only in this run's memory. No account
  // marker is required to operate, and no marker, URL, balance or task data enters the FIFO.
  function completionScope(home) {
    try {
      const current = ['data-current-account-id','data-current-user-id','data-current-uid'];
      const roots = [document.documentElement,document.body,document.getElementById('root'),document.getElementById('app'),
        ...all(document.body,'main,[role="main"],[aria-label="当前账号"],[aria-label="当前账户"],[aria-label="当前用户"]')];
      const marked = all(document.body,current.map(k => '['+k+']').join(','));
      if (roots.length > 32 || marked.length > 16) return null;
      const marks = new Set();
      for (const n of new Set([...roots,...marked])) if (n && !n.closest(CARD)) {
        for (const k of roots.includes(n) ? [...current,'data-account-id','data-user-id','data-uid'] : current) {
          const v = n.getAttribute(k); if (v === null) continue;
          if (v.length > 128) return null; marks.add(k+':'+v);
        }
      }
      const a = home.gameInfo?.accountInfo, ids = [a?.accountId,a?.userId,a?.uid,a?.id];
      if (ids.some(v => v != null && !Number.isSafeInteger(v) && !(typeof v === 'string' && v.length <= 128))) return null;
      return JSON.stringify([location.href.split('#',1)[0],Array.from(marks).sort(),ids]);
    } catch (_) { return null; }
  }

  function mount() {
    if (!farm() || document.getElementById(ID) || !document.body) return;
    const el = (tag,s) => { const n = document.createElement(tag); if (s) n.textContent = s; return n; };
    const host = el('div'); host.id = ID;
    const done = completionSignals(host,'qfp_farm_auto_done_v1','1');
    host.style.cssText = 'position:fixed;right:8px;top:24%;z-index:2147483647';
    const shadow = host.attachShadow({mode:'closed'}), css = el('style');
    css.textContent = 'section{max-width:252px;max-height:65vh;overflow:auto;background:#0e2a21;color:#eaf6f0;border-radius:12px;padding:9px;font:13px/1.45 system-ui}button{font:600 12px system-ui;color:white;background:#127f57;border:0;border-radius:8px;padding:6px;margin:2px}button:disabled{opacity:.4}pre{font:inherit;white-space:pre-wrap;margin:4px 0}label{display:block;overflow-wrap:anywhere}section[hidden]{display:none}';
    const box = el('section'), stats = el('pre'), result = el('pre'), list = el('div');
    const live = () => farm() && plainRoute() && host.isConnected && !document.hidden && today() === day;
    let run = null, stepTimer = 0, entryTimer = 0, paintTimer = 0, listSignature = null;
    const spent = new Set(Object.keys(receipts() || {})), optOut = new Set();
    const picked = (r,prefs) => selected(r,prefs) && !optOut.has(r.key);
    const outstanding = new Map(); // Only this document can attribute a later same-card confirmation.
    let note = '仅处理原页当前可见的签到及已可领奖励。';
    function button(label, fn) {
      const b = el('button',label); b.type = 'button';
      b.addEventListener('click',event => { if (event.isTrusted && live() && !b.disabled) fn(); });
      return b;
    }
    function cancelEntry() { clearTimeout(entryTimer); entryTimer = 0; }
    function stop(message) { clearTimeout(stepTimer); cancelEntry(); run = null; note = message; }
    const eligible = (r,prefs,book) => r && r.status === '可领取' && r.target && picked(r,prefs) && book && !spent.has(r.key) && !book[r.key];
    function start(only) {
      cancelEntry();
      if (run || !live()) return;
      const prefs = selection(), book = receipts();
      const {home,rows} = snapshot(), queue = rows.filter(r => (!only || only === r.key) && eligible(r,prefs,book));
      if (queue.length) {
        const signal = only ? null : done.begin();
        run = {queue,waiting:null,signal,scope:signal && completionScope(home),body:document.body,issued:0,confirmed:0};
        step();
      } else { note = '当前没有可确定领取的所选项。'; render(); }
    }
    function checkSignalScope(j,home) {
      if (j?.signal && (j.body !== document.body || host.parentElement !== j.body ||
          j.scope === null || completionScope(home) !== j.scope)) j.signal = null;
    }
    function reconcile(rows, book) {
      if (!book) return;
      for (const [key,attempt] of outstanding) {
        const r = rows.find(x => x.key === key);
        if (book[key] === 'pending' && r && r.row === attempt.row && r.name === attempt.name &&
            r.status === '已确认' && mark(key,'confirmed')) { book[key] = 'confirmed'; outstanding.delete(key); }
      }
    }
    function step() {
      const job = run;
      if (!job) return;
      if (!live()) { stop('已停止；返回页面后只读。'); return; }
      const {home,rows} = snapshot(), wait = job.waiting;
      checkSignalScope(job,home);
      if (wait) {
        const r = rows.find(x => x.key === wait.key);
        const book = receipts(); reconcile(rows,book);
        if (Date.now() >= wait.until) { stop('原页结果未确认或确认超时；本批停止。'); render(); return; }
        if (r && r.row === wait.row && r.name === wait.name && r.status === '已确认' && book?.[wait.key] === 'confirmed') {
          job.waiting = null; job.confirmed++; note = '原页已确认：' + r.name;
        }
      } else if (job.queue.length) {
        const expected = job.queue.shift(), r = rows.find(x => x.key === expected.key), prefs = selection();
        if (eligible(r,prefs,receipts()) && r.row === expected.row && r.target === expected.target && r.name === expected.name) {
          if (!live() || run !== job || !exposed(r.target)) { stop('原页已变化；本批停止。'); render(); return; }
          if (!mark(r.key,'pending')) { stop('记录不可用；未点击。'); render(); return; }
          spent.add(r.key);
          outstanding.set(r.key,{row:r.row,name:r.name});
          // The only original-page action. No await, cached fallback or second candidate.
          job.issued++; job.waiting = {...r,until:Date.now() + 8000}; note = '已触发，等原页确认：' + r.name;
          try { r.target.click(); } catch (_) { stop('原页结果未确认；本批停止。'); }
        } else if (!prefs || picked(expected,prefs)) {
          // The original queue silently skips changed identities/controls. Still skip the click,
          // but do not call a partially executed, still-selected plan a successful full run.
          job.signal = null;
        }
      } else {
        const finished = job.signal && run === job && job.issued > 0 && job.confirmed === job.issued;
        stop('本批检查结束。'); render();
        if (finished && live()) done.complete(job.signal);
        return;
      }
      if (run === job) stepTimer = setTimeout(step, 350);
      render();
    }
    function arm() {
      cancelEntry();
      if (!run && autoOn() && live()) {
        note = '进农场自动：8 秒后检查一次，可点停止。';
        entryTimer = setTimeout(() => { entryTimer = 0; if (autoOn() && live()) start(null); },8000);
      }
    }
    const toggle = button('农场助手', () => { box.hidden = !box.hidden; render(); });
    const pilot = button('一键签到并领取已可领奖励', () => start(null));
    const halt = button('停止', () => { stop('本页自动已停止。'); render(); });
    const entry = button('', () => {
      try { localStorage.setItem(ENTRY,autoOn() ? '0' : '1'); } catch (_) {}
      cancelEntry(); if (autoOn()) arm(); else note = '进农场自动已关。'; render();
    });
    const keep = button('', () => {
      // Existing native keep-screen-on contract, fixed fragments only. No auto-return.
      try {
        if (location.hash === '#qfp-auto=0&qfp-keep=1') history.replaceState(history.state,'','#qfp-auto=0&qfp-keep=0');
        else if (!location.hash || location.hash === '#qfp-auto=0&qfp-keep=0') history.replaceState(history.state,'','#qfp-auto=0&qfp-keep=1');
      } catch (_) {} render();
    });
    const buttons = {sign:button('签到',() => start('sign')), multi:button('领取施肥礼包',() => start('multi')),
      tomorrow:button('领明日礼包',() => start('tomorrow'))};
    function drawList(tasks,prefs,book) {
      const data = tasks.map(r => [r.key,r.name,r.progress || '',r.status,picked(r,prefs),book?.[r.key],!r.row]);
      const sig = JSON.stringify([!!prefs,data]);
      if (sig === listSignature) return;
      listSignature = sig;
      const nodes = data.map(([key,name,progress,status,on,receipt,readOnly]) => {
        const row = el('label'), c = el('input'); c.type = 'checkbox'; c.checked = on; c.disabled = !key || !prefs || readOnly;
        c.addEventListener('change',event => {
          if (!event.isTrusted || !live() || !key || c.disabled) return;
          const p = selection(); let saved = false;
          if (!c.checked) optOut.add(key);
          if (p) {
            const id = key.slice(2);
            if (c.checked) delete p[id]; else if (Object.keys(p).length < 200) p[id] = false;
            try {
              localStorage.setItem(SELECTION,JSON.stringify(p));
              const latest = selection(); saved = !!latest && (latest[id] !== false) === c.checked;
            } catch (_) {}
          }
          if (saved) optOut.delete(key); else stop('选择未保存；本批停止，取消勾选在本页仍有效。');
          listSignature = null; render();
        });
        row.append(c,el('span',name + ' · ' + (receipt === 'pending' ? '已触发 · 只读' : receipt === 'confirmed' ? '本标签已确认' : status) + (progress ? ' · ' + progress : '')));
        return row;
      });
      list.replaceChildren(...nodes);
      if (!nodes.length) list.textContent = taskListSnapshot === null ? '等待原页任务列表接口返回；未收到前不判定为空。' :
        taskListSnapshot.length ? '原页已返回任务清单，但当前没有可展示的有效任务行。' : '原页已返回空任务清单。';
    }
    const num = v => Number.isFinite(v) && v >= 0 ? v : null;
    function render() {
      const j = run;
      try { paint(); } catch (err) { if (j) j.signal = null; throw err; } // Preserve the original read error.
    }
    function paint() {
      if (!host.isConnected) return;
      if (host.hidden !== !farm()) host.hidden = !farm();
      if (!live()) {
        if (run || entryTimer) stop('已停止；返回页面后只读。');
        for (const b of [pilot,halt,...Object.values(buttons)]) b.disabled = true;
        result.textContent = '当前页面或日期已变化，自动动作已停止。'; return;
      }
      const {home,rows} = snapshot(), prefs = selection(), book = receipts();
      checkSignalScope(run,home);
      reconcile(rows,book);
      const a = home.gameInfo?.accountInfo, s = home.statistics, g = home.activityData;
      const gain = [a?.todayGainPoint,a?.todayGain,a?.dailyGainPoint,home.gameInfo?.todayGainPoint,s?.todayGainPoint,s?.todayGain,home.todayGainPoint].map(num).find(n => n !== null);
      const count = book ? Object.values(book) : null;
      const label = r => book?.[r.key] === 'pending' ? '已触发 · 未确认' : book?.[r.key] === 'confirmed' ? '本标签已确认' : r.status;
      stats.textContent = '签到：' + label(rows[0]) + '\n肥料：' + (num(a?.happyPoint) ?? '—') + '\n今日获取肥料：' + (gain ?? '—') +
        '\n明日礼包金额：' + (num(g?.tomorrowGift?.pointAmount) ?? '—') + (g?.tomorrowGift?.todayReceived === true ? '（今日已领）' : '') +
        '\n拆包礼包：' + label(rows[1]) + '　' + (num(g?.multiOpenGift?.completeTimes) ?? '—') + '/' + (num(g?.multiOpenGift?.needTimes) ?? '—') + (num(g?.multiOpenGift?.round) !== null ? ' · 第' + g.multiOpenGift.round + '轮' : '') +
        '\n今日施肥次数：' + (num(s?.dailyAppWateringCount) ?? '—') + ' · 剩余 ' + (num(a?.wateringLeftTimes) ?? '—') +
        '\n本标签今日触发 ' + (count?.length ?? '—') + ' · 原页已确认 ' + (count?.filter(v => v === 'confirmed').length ?? '—');
      entry.textContent = '进农场自动：' + (autoOn() ? '开' : '关');
      keep.textContent = '防熄屏：' + (location.hash === '#qfp-auto=0&qfp-keep=1' ? '开' : '关');
      for (const r of rows.slice(0,3)) buttons[r.key].disabled = !!run || !eligible(r,prefs,book);
      pilot.disabled = !!run || !rows.some(r => eligible(r,prefs,book)); halt.disabled = !run && !entryTimer;
      const unboundTasks = rows.slice(3).filter(r => !r.row).length;
      result.textContent = (!book ? '本标签记录不可用；只读。' : note) +
        (unboundTasks ? ' 服务端已返回 ' + unboundTasks + ' 条任务；原页控件未绑定，只显示，不会自动点击。' : '');
      drawList(rows.slice(3),prefs,book);
    }
    function refresh(e) {
      // Latch an observed navigation even when the page changes back before the debounced paint.
      if (run?.signal && (e?.type === 'hashchange' || e?.type === 'popstate')) {
        const j = run;
        try { if (!live()) j.signal = null; else checkSignalScope(j,homeData()); } catch (_) { j.signal = null; }
      }
      if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = 0; render(); },100);
    }
    const side = button('换边',() => { const left = host.style.left === '8px'; host.style.left = left ? '' : '8px'; host.style.right = left ? '8px' : ''; render(); });
    box.append(stats,entry,pilot,halt,keep,side,result,buttons.sign,buttons.multi,buttons.tomorrow,el('strong','任务列表（勾选项参与一键）'),list);
    shadow.append(css,toggle,box); document.body.append(host);
    repaintTaskPanel = render;
    if (plainRoute()) done.restore();
    // Page changes may confirm a previous click; they never initiate a new one.
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
    document.addEventListener('visibilitychange',() => { if (!live()) stop('已停止；返回页面后只读。'); render(); });
    window.addEventListener('pagehide',() => stop('本页自动已停止。'));
    for (const event of ['scroll','resize','storage','pageshow','hashchange','popstate']) window.addEventListener(event,refresh,true);
    arm(); render();
  }
  if (!document.body) { document.addEventListener('DOMContentLoaded',mount,{once:true}); return 'QFP_WAIT'; }
  mount();
  return document.getElementById(ID) ? 'QFP_READY' : 'QFP_WAIT';
})();
