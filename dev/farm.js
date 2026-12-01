(function () {
  'use strict';
  const isFarm = () => location.origin === 'https://b.quark.cn' &&
    location.pathname === '/apps/quark_baba_farm/routes/index' && window === window.top;
  if (!isFarm()) return 'QFP_SKIP';
  const ID = 'eta-quark-farm-pilot';
  const TASK_PATH = '/task/queryTaskList';
  const MANURE_PATH = '/manureHis';
  const MANURE_PAGE_SIZE = 50;
  const TASK_LIMIT = 80;
  // 协议自检常量：只用于验证页面桥能否签名与取参，不构成任何业务请求。
  const SELF_CHECK_SALT = 'sy5th908xb9bmgiz2ssy0cykzezkq1jf';
  const SELF_CHECK_ORDER = ['kps', 'ut', 'appId', 'taskId', 'type', 'requestId'];
  const SELF_CHECK_FAKE = {kps: 'qfp-selftest-kps', appId: 'qfp-selftest-app',
    taskId: 'qfp-selftest-task', type: 'qfp-selftest-type', requestId: 'qfp-selftest-request'};
  const BRIDGE_TIMEOUT_MS = 8000;
  const CHANNEL_LABELS = {promise: 'Promise', sync: '同步返回', callback: '回调'};
  const DIAG_LIMIT = 480;
  const BRIDGE_ERR_LIMIT = 120;
  // 被动从页面自身 queryTaskList 请求串里取的两个参数，仅存内存，从不显示原值。
  const cred = {kps: null, appId: null, version: 0, nativeUid: null};
  const NATIVE_UID_KEY = 'qfp_native_uid_v1';
  let nativeVerified = false, credentialAt = 0, credentialPromise = null;
  let nativeUidStored = (() => { try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(NATIVE_UID_KEY); } catch (_) { return null; } })();
  let initialReadDone = false;
  // 诊断只输出不可逆短指纹，绝不输出 kps、cookie 或邀请码原值。
  function fingerprint(value) {
    let h = 2166136261;
    for (const c of String(value || '')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function sameCredential(c) {
    return !!c && c.kps === cred.kps && c.appId === cred.appId &&
      (c.version === undefined || c.version === cred.version) &&
      (c.nativeUid === undefined || c.nativeUid === cred.nativeUid);
  }
  function readNativeAccount(value) {
    try {
      let v = typeof value === 'string' ? JSON.parse(value) : value;
      for (let n = 0; n < 3 && v && typeof v === 'object'; n++) {
        const kps = v.kps_wg || v.kps;
        if (typeof kps === 'string' && kps.length > 0 && kps.length < 8192) {
          const uid = v.uId ?? v.uid ?? v.userId ?? null;
          return {kps, uid: uid === null ? null : String(uid)};
        }
        v = v.data ?? v.output ?? null;
        if (typeof v === 'string') v = JSON.parse(v);
      }
    } catch (_) {}
    return null;
  }
  async function refreshCredentials(reason, force = false) {
    if (!isFarm() || document.hidden || !bridgeApi() || typeof fetchOriginal !== 'function')
      throw protocolFailure('页面或原生账号桥未就绪；未提交');
    if (!force && nativeVerified && Date.now() - credentialAt < 2000) return {...cred};
    if (credentialPromise) return credentialPromise;
    credentialPromise = (async () => {
      // 原站 pages/index/index.88bc3c.js：account.getUserInfo({vCode}) -> kps_wg。
      const step = await invokeBridge('account.getUserInfo', {vCode: Date.now()}, v => readNativeAccount(v) !== null);
      const account = step.ok ? readNativeAccount(step.value) : null;
      if (!account) throw protocolFailure('原生桥未取得当前登录凭证；保留待刷新，不使用旧号凭证');
      const changedUser = !!account.uid && !!nativeUidStored && account.uid !== nativeUidStored;
      if (changedUser) {
        preserveLegacyLedger({nativeUid: cred.nativeUid || nativeUidStored});
        resetAccountState(account.uid); currentUid = null;
        try { if (typeof localStorage !== 'undefined') localStorage.removeItem(UID_KEY); } catch (_) {}
      }
      if (cred.kps !== account.kps || cred.nativeUid !== account.uid || !nativeVerified) {
        cred.version += 1; tasks = []; drawnTasks = null; taskShapeSignature = '';
      }
      cred.kps = account.kps; cred.appId = 'quark_baba_farm_task'; cred.nativeUid = account.uid;
      nativeVerified = true; credentialAt = Date.now(); initialReadDone = true;
      if (account.uid) {
        nativeUidStored = account.uid;
        try { if (typeof localStorage !== 'undefined') localStorage.setItem(NATIVE_UID_KEY, account.uid); } catch (_) {}
      }
      jsLog('[cred] ' + reason + ' 原生凭证已刷新 v=' + cred.version +
        ' uid#=' + fingerprint(account.uid) + ' kps#=' + fingerprint(account.kps) +
        (changedUser ? '；检测到切号，旧任务缓存已清空、分账号台账保留' : ''));
      return {...cred};
    })();
    try { return await credentialPromise; } finally { credentialPromise = null; }
  }
  function transportContext(path, raw) {
    const ctx = {...(signRequestContext(path) || {}), version: cred.version, nativeUid: cred.nativeUid};
    try { ctx.kps = new URL(raw, location.href).searchParams.get('kps') || cred.kps; } catch (_) { ctx.kps = cred.kps; }
    return ctx;
  }
  function responseCurrent(ctx) {
    return !ctx || !nativeVerified || (ctx.version === cred.version &&
      ctx.nativeUid === cred.nativeUid && (!ctx.kps || ctx.kps === cred.kps));
  }
  if (window.__QFP_ACTIVE__) return document.getElementById(ID) ? 'QFP_READY' : 'QFP_WAIT';
  window.__QFP_ACTIVE__ = true;
  const num = v => Number.isFinite(v) && v >= 0 ? v : null;
  const initial = window.__INITIAL_PROPS__?.initialData?.homeData;
  const account = initial?.gameInfo?.accountInfo;
  const stage = initial?.gameInfo?.plantInfo?.seedStage;
  const gift = initial?.activityData?.tomorrowGift;
  // Display the backend's declared amount; do not infer it from the counters.
  const amountTomorrow = g => num(g?.pointAmount);
  const state = { balance: num(account?.happyPoint), cost: num(account?.wateringCost),
    progress: percent(stage), tomorrow: amountTomorrow(gift), giftCount: num(gift?.completeTimes),
    todayWatered: null, taskReward: null, lastCost: null,
    giftReady: null, giftTimes: null, giftNeed: null, giftRound: null, waterLeft: null, waterLeftEstimated: false,
    signPulled: null, tmrReceived: null, tmrAmount: null, tmrReceivedDay: null,
    todayGain: null, todayGainKey: null,
    manureToday: null, manureAt: null, manureCount: null, manureItems: null, manureWatered: null };
  const localDay = () => { const d = new Date(); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); };
  // 今日获取肥料：优先服务端字段；没有就按本机记录（签到/任务/礼包/明日礼包）累计。
  const GAIN_KEY = 'qfp_gain_v1';
  let gainMemory = null;
  // 0.1.60 账号切换检测：从 /home 的 userInfo 取账号指纹；变化时清空台账与今日记录，
  // 防止旧号的「今日已做」台账、今日获取记录和施肥余量缓存污染新号（0.1.59 切号 bug）。
  const UID_KEY = 'qfp_uid_v1';
  let currentUid = (() => { try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(UID_KEY); } catch (_) { return null; } })();
  let acctShapeLogged = false;
  function accountKey(h) {
    const u = h && h.userInfo;
    if (!u || typeof u !== 'object') return null;
    if (!acctShapeLogged) {
      acctShapeLogged = true;
      // 实测 0.1.60：userInfo 只有 avatar/fresher/inviteCode/hasAuthorized/... 等开关字段，
      // 没有 id/uid/nick；inviteCode 每账号唯一且稳定，作为首选指纹。
      jsLog('[acct] userInfo keys=' + Object.keys(u).slice(0, 24).join(',') +
        ' | inviteCode=' + (u.inviteCode ? '有(' + String(u.inviteCode).length + '字符)' : '无'));
    }
    for (const k of ['inviteCode', 'uid', 'userId', 'user_id', 'memberId', 'accountId', 'id']) {
      const v = u[k];
      if (v !== null && v !== undefined && v !== '') return String(k) + ':' + String(v);
    }
    const nick = u.nickName ?? u.nickname ?? u.name;
    return nick ? 'nick:' + String(nick) : null;
  }
  function resetAccountState(nextNativeUid) {
    tasks = []; drawnTasks = null; taskShapeSignature = '';
    memoryLedger = null; gainMemory = null; pullAt = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(GAIN_KEY);
      }
    } catch (_) {}
    for (const key of Object.keys(state)) state[key] = null;
    tomorrowClaimProof = null;
    balanceNeedsRefresh = true; giftNeedsRefresh = true;
    signAttempt?.finish?.('unknown');
    clearSignTimeout(); signAttempt = null; signStatus = 'unread'; signNote = ''; signProtoReward = null;
    const nativeOwner = nextNativeUid || (nativeVerified ? cred.nativeUid : null);
    if (businessRoot?.credential && (!nativeOwner || businessRoot.owner !== 'uid:' + nativeOwner)) {
      businessFault(businessRoot, protocolFailure('账号已切换；旧编排终止'));
      cancelBusiness(businessRoot);
    }
  }
  function switchAccount(next) {
    const prev = currentUid;
    if (prev !== null && prev !== next) {
      if (nativeVerified && cred.nativeUid) preserveLegacyLedger({nativeUid: cred.nativeUid});
      resetAccountState();
    }
    currentUid = next;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(UID_KEY, String(next)); } catch (_) {}
    if (prev !== null && prev !== next)
      jsLog('[acct] 账号变化 #' + fingerprint(prev) + ' -> #' + fingerprint(next) + '；已清空旧任务和账号状态，分账号提交台账保留');
  }
  const GAIN_MAX_ITEMS = 40;
  function gainRead() {
    const empty = {day: localDay(), uid: currentUid, total: 0, items: []};
    try {
      const raw = typeof localStorage === 'undefined' ? gainMemory : JSON.parse(localStorage.getItem(GAIN_KEY) || 'null');
      if (!raw || raw.day !== localDay() || (currentUid && raw.uid !== currentUid)) return empty;
      const items = Array.isArray(raw.items) ? raw.items
        .filter(it => it && Number.isFinite(it.a) && it.a > 0)
        .map(it => ({t: String(it.t || ''), s: String(it.s || '其他').slice(0, 24), a: it.a}))
        .slice(-GAIN_MAX_ITEMS) : [];
      return {day: raw.day, uid: currentUid, total: Number.isFinite(raw.total) && raw.total > 0 ? raw.total : 0, items: items};
    } catch (_) { return empty; }
  }
  function gainStamp() {
    const d = new Date();
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  function gainAdd(amount, source) {
    const n = num(amount);
    if (!(n > 0)) return;
    const src = String(source || '其他').slice(0, 24);
    try {
      const g = gainRead(); g.total += n; g.uid = currentUid;
      g.items.push({t: gainStamp(), s: src, a: n});
      while (g.items.length > GAIN_MAX_ITEMS) g.items.shift();
      if (typeof localStorage === 'undefined') gainMemory = g; else localStorage.setItem(GAIN_KEY, JSON.stringify(g));
      jsLog('[gain] +' + n + ' ' + src + ' · 今日合计 ' + g.total);
    } catch (_) {}
  }
  function gainLines(limit) {
    const n = limit > 0 ? limit : 5;
    // 服务端流水优先：它包含本机台账看不到的入账（广告、游戏、跨端奖励）。
    if (Array.isArray(state.manureItems) && state.manureItems.length) {
      const rows = state.manureItems.slice(-n).reverse();
      return '服务端入账明细（最近 ' + rows.length + ' 条）：\n' +
        rows.map(it => '· ' + it.t + ' ' + it.s + ' +' + it.a).join('\n');
    }
    const g = gainRead();
    const items = g.items.slice(-n).reverse();
    if (!items.length) return '本机入账明细：暂无';
    return '本机入账明细（最近 ' + items.length + ' 条）：\n' +
      items.map(it => '· ' + it.t + ' ' + it.s + ' +' + it.a).join('\n');
  }
  // 服务端可能的“今日获取”字段名；命中时同时记一条键名日志，便于之后精确化。
  function pickServerGain(d) {
    const layers = [d && d.gameInfo && d.gameInfo.accountInfo, d && d.gameInfo, d && d.statistics, d];
    const re = /^(today|daily)(Gain|Earn|Income|Point|Reward|Happy|Water|Get)|^(todayGainPoint|todayPoint|gainPoint|earnPoint|dailyGainPoint|todayGain)$/i;
    for (const layer of layers) {
      if (!layer || typeof layer !== 'object') continue;
      for (const key of Object.keys(layer)) {
        if (!re.test(key)) continue;
        const value = num(layer[key]);
        if (value !== null) return {key: key, value: value};
      }
    }
    return null;
  }
  let gainShapeLogged = false;
  // 服务端入账流水：GET /manureHis 返回 {success,code,data:[{createTime,detail,from,title}]}。
  // detail 是带符号字符串（"+1600" / "-3000"）。只累计当天且为正的入账，
  // 让「今日获取肥料」用服务端事实，不再依赖本机台账估算。
  function manureAmount(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== 'string') return null;
    const m = raw.replace(/\s+/g, '').match(/^([+-]?)(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const n = Number(m[2]);
    if (!Number.isFinite(n)) return null;
    return m[1] === '-' ? -n : n;
  }
  function dayStartMs() {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function gainStampOf(ms) {
    const d = new Date(ms);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  // 只取当天入账；跨天边界用本地零点，与服务端 createTime 毫秒时间戳对齐。
  function readManureToday(rows) {
    if (!Array.isArray(rows)) return null;
    const start = dayStartMs(), end = start + 24 * 60 * 60 * 1000;
    let total = 0, counted = 0;
    const items = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const at = num(row.createTime);
      if (at === null || at < start || at >= end) continue;
      const amount = manureAmount(row.detail);
      if (amount === null || amount <= 0) continue;
      total += amount; counted += 1;
      if (items.length < 40) items.push({t: gainStampOf(at), s: taskLabel(row.title) || '其他', a: amount});
    }
    // 施肥流水跨平台合并（夸克/支付宝/UC…），"施肥5次" 一行代表 5 次，用于今日施肥次数。
    let watered = 0, waterRows = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const at = num(row.createTime);
      if (at === null || at < start || at >= end) continue;
      const amount = manureAmount(row.detail);
      if (amount === null || amount >= 0) continue;
      const title = taskLabel(row.title);
      const m = title.match(/^施肥\s*(\d+)\s*次$/);
      if (m) { watered += Number(m[1]); waterRows += 1; }
    }
    return {total: total, count: counted, items: items, scanned: rows.length,
      watered: watered, waterRows: waterRows};
  }
  function applyManure(rows, source) {
    const summary = readManureToday(rows);
    if (!summary) return false;
    state.manureToday = summary.total;
    state.manureAt = Date.now();
    state.manureCount = summary.count;
    state.manureItems = summary.items;
    state.manureWatered = summary.watered;
    jsLog('[manure] ' + source + ' 服务端今日入账 +' + summary.total +
      '（' + summary.count + '/' + summary.scanned + ' 条命中当天）' +
      '；今日施肥流水 ' + summary.watered + ' 次/' + summary.waterRows + ' 行');
    return true;
  }
  const SIGN_TIMEOUT_MS = 15000;
  let signDay = localDay();
  let signAttempt = null, signAttemptSequence = 0, signTimeout = null;
  let signStatus = 'unread', signNote = '';
  function clearSignTimeout() {
    if (signTimeout !== null) clearTimeout(signTimeout);
    signTimeout = null;
  }
  function expireSign() {
    if (signDay !== localDay()) {
      signAttempt?.finish?.('unknown');
      clearSignTimeout();
      signDay = localDay(); signAttempt = null; signStatus = 'unread'; signNote = '';
    }
  }
  function activeSignRequest(ctx) {
    return !!ctx && ctx.day === signDay && signAttempt && ctx.attemptId === signAttempt.id;
  }
  function confirmSign() {
    clearSignTimeout(); signStatus = 'confirmed'; signNote = '签到状态已由原页面回查确认。';
    signAttempt?.finish?.('confirmed');
  }
  function failSign(note) {
    if (signStatus === 'confirmed') return;
    clearSignTimeout(); signStatus = 'failed'; signNote = note;
    signAttempt?.finish?.('failed');
  }
  function unknownSign(note) {
    if (signStatus === 'confirmed' || signStatus === 'failed') return;
    clearSignTimeout(); signStatus = 'unknown'; signNote = note;
    signAttempt?.finish?.('unknown');
  }
  function waitForSignCheck(id) {
    clearSignTimeout();
    signTimeout = setTimeout(() => {
      if (signAttempt?.id === id && signStatus === 'pending')
        unknownSign('等待回查超时，尚未确认签到结果。');
      if (text) draw();
    }, SIGN_TIMEOUT_MS);
  }
  function signRequestContext(path) {
    if (path !== '/task/querySignIn' && path !== '/task/triggerSignIn') return null;
    return {day: signDay, attemptId: signAttempt?.id ?? 0};
  }
  function requestError(path, ctx, reason) {
    if (!isFarm()) return;
    expireSign();
    if (!activeSignRequest(ctx)) return;
    if (path === '/task/triggerSignIn') failSign('签到触发失败/异常：' + reason + '。');
    else if (path === '/task/querySignIn') unknownSign('签到回查失败/异常：' + reason + '，结果未知。');
    if (text) draw();
  }
  let balanceNeedsRefresh = false, giftNeedsRefresh = false;
  let tomorrowClaimProof = null;
  function tomorrowProofCurrent() {
    return !!tomorrowClaimProof && tomorrowClaimProof.day === localDay() &&
      tomorrowClaimProof.owner === refreshOwner(cred);
  }
  function readTomorrowGiftClaim(tg, authoritative = false) {
    if (!tg || typeof tg.todayReceived !== 'boolean') return;
    // Strict proof is /home todayReceived=true or a successful claim, never NOT_BEGIN alone.
    if (authoritative && tg.todayReceived) tomorrowClaimProof = {day:localDay(),owner:refreshOwner(cred)};
    state.tmrReceived = tg.todayReceived || tomorrowProofCurrent();
    state.tmrReceivedDay = localDay();
  }
  function tomorrowAlreadyClaimed() {
    if (state.tmrReceivedDay && state.tmrReceivedDay !== localDay()) {
      state.tmrReceived = null; state.tmrReceivedDay = null;
    }
    return state.tmrReceived === true;
  }
  // activityData.multiOpenGift 是服务端直接给的可领标志：status=CAN_RECEIVE 才是真能领。
  function readMultiGift(source) {
    const m = source?.activityData?.multiOpenGift;
    if (!m || typeof m !== 'object') return;
    state.giftReady = m.status === 'CAN_RECEIVE';
    state.giftTimes = num(m.completeTimes);
    state.giftNeed = num(m.needTimes);
    state.giftRound = num(m.round);
  }
  function initialHome() {
    const root = window.__INITIAL_PROPS__;
    if (!root || typeof root !== 'object') return null;
    const candidates = [root.initialProps?.initialData?.homeData, root.initialData?.homeData,
      root.initialData, root.initialProps?.initialData, root.homeData];
    for (const c of candidates) if (c && typeof c === 'object' && c.gameInfo) return c;
    return null;
  }
  function readHome() {
    if (initialReadDone) return;
    const h = initialHome();
    if (!h) return;
    initialReadDone = true;
    const uid0 = accountKey(h); if (uid0) switchAccount(uid0);
    if (!balanceNeedsRefresh) state.balance ??= num(h?.gameInfo?.accountInfo?.happyPoint);
    state.cost ??= num(h?.gameInfo?.accountInfo?.wateringCost);
    state.progress ??= percent(h?.gameInfo?.plantInfo?.seedStage);
    if (h) { readMultiGift(h); readTomorrowGiftClaim(h.activityData?.tomorrowGift, false); }
    if (!giftNeedsRefresh) {
      state.giftCount ??= num(h?.activityData?.tomorrowGift?.completeTimes);
      state.tomorrow ??= amountTomorrow(h?.activityData?.tomorrowGift);
    }
  }
  function applyHome(d) {
    initialReadDone = true;
    const h = d?.homeData ?? d;
    const uid = accountKey(h); if (uid) switchAccount(uid);
    const a = h?.gameInfo?.accountInfo;
    const s = h?.gameInfo?.plantInfo?.seedStage;
    const g = h?.activityData?.tomorrowGift;
    readMultiGift(h);
    if (num(a?.happyPoint) !== null) balanceNeedsRefresh = false;
    if (g) giftNeedsRefresh = false;
    state.balance = num(a?.happyPoint) ?? state.balance;
    state.cost = num(a?.wateringCost) ?? state.cost;
    const left = num(a?.wateringLeftTimes);
    if (left !== null) { state.waterLeft = left; state.waterLeftEstimated = false; }
    if (waterQuotaExhausted()) { state.waterLeft = 0; state.waterLeftEstimated = false; }
    const tg = h?.activityData?.tomorrowGift;
    readTomorrowGiftClaim(tg, true);
    state.tmrAmount = num(tg?.pointAmount) ?? state.tmrAmount;
    state.progress = percent(s) ?? state.progress;
    state.giftCount = num(g?.completeTimes) ?? state.giftCount;
    state.tomorrow = amountTomorrow(g) ?? state.tomorrow;
    const gain = pickServerGain(h);
    if (gain) { state.todayGain = gain.value; state.todayGainKey = gain.key; }
    if (!gainShapeLogged && h && typeof h === 'object') {
      gainShapeLogged = true;
      const keys = o => o && typeof o === 'object' ? Object.keys(o).slice(0, 24).join(',') : '';
      jsLog('[gain] home=' + keys(h) + ' | gameInfo=' + keys(h.gameInfo) +
        ' | account=' + keys(h.gameInfo && h.gameInfo.accountInfo) +
        ' | hit=' + (gain ? gain.key + '=' + gain.value : 'none'));
    }
  }
  function signDomHint() {
    try {
      const byClass = document.querySelectorAll('.sign-in-task-item').length;
      let byText = 0;
      const nodes = document.querySelectorAll('div,span,button,a');
      for (let i = 0; i < nodes.length && i < 400; i++) {
        const t = nodes[i].textContent;
        if (t && t.length <= 8 && t.indexOf('签到') >= 0) byText += 1;
      }
      if (byClass > 0) return '已找到 ' + byClass + ' 个（老选择器可用）';
      return '老选择器 0 个 / 含「签到」文本 ' + byText + ' 个';
    } catch (_) { return '无法读取'; }
  }
  function percent(s) {
    return num(s?.currentProgress) !== null && s?.totalProgress > 0
      ? (100 * s.currentProgress / s.totalProgress).toFixed(2) + '%' : null;
  }
  let root, toggle, box, text, sign, taskList, diagBtn, diag, autoBtn, autoStopBtn, autoResult, backBtn, copyLogBtn;
  let allBtn, allStopBtn, allResult;
  let giftBtn, giftResult, tmrBtn;
  let pilotBtn, pilotStopBtn, pilotResult, keepOnBtn, entryModeBtn;
  let waterInput, waterBtn, waterStopBtn, waterResult;
  let tasks = [], drawnTasks;
  const TASK_SELECTION_KEY = 'qfp_task_selection_v1';
  let taskSelection = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(TASK_SELECTION_KEY) || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return Object.create(null);
      const saved = Object.create(null);
      for (const [id, selected] of Object.entries(raw))
        if (/^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id)) && selected === false) saved[id] = false;
      return saved;
    } catch (_) { return Object.create(null); }
  })();
  function taskSelectionId(value) {
    const id = value && typeof value === 'object' ? Number(value.id) : Number(value);
    return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
  }
  function taskSelected(task) {
    const id = taskSelectionId(task);
    return !id || taskSelection[id] !== false;
  }
  function setTaskSelected(task, selected) {
    const id = taskSelectionId(task);
    if (!id) return false;
    if (selected) delete taskSelection[id]; else taskSelection[id] = false;
    const keys = Object.keys(taskSelection);
    while (keys.length > 200) delete taskSelection[keys.shift()];
    try { localStorage.setItem(TASK_SELECTION_KEY, JSON.stringify(taskSelection)); } catch (_) {}
    return true;
  }
  function selectedTaskRows(rows) { return (Array.isArray(rows) ? rows : []).filter(taskSelected); }
  let keepOn = 0, autoBackMs = 0;
  // 防熄屏：JS 只维护状态并把开关写进 URL hash，由 Java 侧 startHashPoller 轮询后调 View.setKeepScreenOn。
  function applyKeep(on) {
    keepOn = on ? 1 : 0;
    if (keepOnBtn) keepOnBtn.textContent = '防熄屏：' + (keepOn ? '开' : '关');
    try { history.replaceState(null, '', '#qfp-auto=' + autoBackMs + '&qfp-keep=' + keepOn); } catch (_) {}
  }
  const taskLabel = v => typeof v === 'string' ? v.trim().slice(0, 72).replace(/\s+/g, ' ') : '';
  let taskShapeSignature = '';
  function readTasks(values) {
    if (!Array.isArray(values)) return null;
    const rows = [];
    // Bound both the work and the amount of data retained. Ignore all other fields.
    for (const item of values.slice(0, TASK_LIMIT)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = taskLabel(item.name) || taskLabel(item.title) || taskLabel(item.taskName) || taskLabel(item.event);
      if (!name) continue;
      rows.push({name, id: Number.isSafeInteger(item.id) ? item.id : null, event: taskLabel(item.event),
        rewardAmount: (Array.isArray(item.rewardItems) ? item.rewardItems : []).slice(0, 16)
          .reduce((sum, reward) => sum + (num(reward?.amount) ?? 0), 0),
        dayProgress: num(item.dayTimes?.progress), dayTarget: num(item.dayTimes?.target),
        token: typeof item.token === 'string' && item.token.length > 20 && item.token.length < 2000 ? item.token : null,
        callApp: (() => {
          try {
            const extra = typeof item.extra === 'string' ? JSON.parse(item.extra) : item.extra;
            const value = extra && extra.call_app;
            if (typeof value !== 'string' || value.length < 8 || value.length > 4096) return null;
            const lower = value.toLowerCase();
            // 0.1.30: 直达不再只认 com.greenpoint，任何非 http(s) 的绝对 scheme 一律通用；
            // http(s) 与畸形值仍然拒绝。
            if (lower.startsWith('http://') || lower.startsWith('https://')) return null;
            return /^[a-z][a-z0-9+.-]*:\/\/./.test(lower) ? value : null;
          } catch (_) { return null; }
        })(),
        progress: num(item.progress), target: num(item.target),
        state: Number.isSafeInteger(item.state) ? item.state : null,
        needReceive: typeof item.needReceive === 'boolean' ? item.needReceive : null});
    }
    return values.length && !rows.length ? null : rows;
  }
  // 主动补拉：面板原本只被动镜像页面自己的请求，而 queryTaskList 只有打开农场内
  // 任务列表时才会发出，所以先点面板常常是空的。这里在打开面板/回到前台时自己拉一次。
  let pullBusy = false, pullAt = 0;
  // 主页数据来自 b.quark.cn 的 SSR 接口（initialProps.initialData.homeData），不经过 farm-server /home。
  // 协议签到：POST /task/triggerSignIn，body 只有 kps/appId/requestId/sign（抓包实证）。
  const SIGN_TRIGGER_PATH = '/task/triggerSignIn';
  const SIGN_ORDER_KEY = 'qfp_sign_order_v1';
  const SIGN_ORDER_CANDIDATES = [
    ['kps', 'ut', 'appId', 'requestId'],
    ['appId', 'kps', 'requestId', 'ut'],
    ['kps', 'ut', 'appId', 'requestId', 'salt'],
  ];
  let signProtoBusy = false, signOrderMemory = null, signProtoReward = null;
  function signOrderRead() {
    if (Number.isSafeInteger(signOrderMemory)) return signOrderMemory;
    try {
      if (typeof localStorage === 'undefined') return null;
      const v = parseInt(localStorage.getItem(SIGN_ORDER_KEY), 10);
      return Number.isSafeInteger(v) && v >= 0 && v < SIGN_ORDER_CANDIDATES.length ? v : null;
    } catch (_) { return null; }
  }
  function signOrderWrite(i) {
    signOrderMemory = i;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(SIGN_ORDER_KEY, String(i)); } catch (_) {}
  }
  // 0.1.69: SIGN_IN_* are business outcomes, not signature verification failures.
  function signatureRejected(code) {
    return /(?:^|_)(?:SIGN|SIGNATURE)(?:_|$)/i.test(code) && !/^SIGN_IN(?:_|$)/i.test(code) ||
      /^(?:InvalidSign|SignError|SignVerifyError|SignatureError|SignatureInvalid)$/i.test(code);
  }
  function clearSignOrder() {
    signOrderMemory = null;
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(SIGN_ORDER_KEY); } catch (_) {}
  }
  async function signOnce(c, orderIndex, token) {
    const utStep = await businessAwait(invokeBridge('biz.ucparams', {params: 'ut'}, v => readUt(v) !== null), token);
    const rawUt = utStep.ok ? readUt(utStep.value) : null;
    if (!rawUt) throw protocolFailure('原生桥未取得 ut');
    const ut = decodeUt(rawUt);
    const unsigned = {kps: c.kps, appId: c.appId, requestId: protocolUuid(), salt: SELF_CHECK_SALT,
      ut: ut};
    const signText = SIGN_ORDER_CANDIDATES[orderIndex].map(f => unsigned[f]).join('');
    const signStep = await businessAwait(invokeBridge('spam.sign', {text: signText, salt: SELF_CHECK_SALT}, v => readSign(v) !== null), token);
    const signature = signStep.ok ? readSign(signStep.value) : null;
    if (!signature) throw protocolFailure('原生桥签名失败');
    if (!protocolContext(c)) throw protocolFailure('页面或账号已变化');
    return protocolRequest(SIGN_TRIGGER_PATH, c, {kps: c.kps, appId: c.appId,
      requestId: unsigned.requestId, sign: signature}, null, token);
  }
  // 协议签到：先按已记住的顺序签；没记住就依次探测，SIGN 被拒才换下一个。
  async function runSignProtoBody(token) {
    cancelEntryPilot();
    if (signProtoBusy) return false;
    signProtoBusy = true; signProtoReward = null;
    let c = null;
    try {
      expireSign();
      c = await businessCredentials('sign', token);
      if (!protocolContext(c)) throw protocolFailure('页面、账号参数或原生桥未就绪；未提交');
      // Read current-account status before any POST. Failed/unknown reads do not justify a duplicate sign-in.
      const before = await businessAwait(protocolRequest('/task/querySignIn', c, null, null, token), token);
      businessCheck(token, c);
      if (!protocolOK(before) || typeof before.data.todayCompleted !== 'boolean')
        throw protocolFailure('签到状态回查未成功；未提交');
      state.signPulled = before.data.todayCompleted;
      if (before.data.todayCompleted || writeReceipt(c, 'sign') === 'confirmed' ||
          (signAttempt && signStatus === 'confirmed')) {
        signStatus = 'confirmed'; signNote = '';
        signProtoReward = '今日已签到，未重复提交。';
        if (text) draw();
        return true;
      }
      if (signAttempt) {
        const error = protocolFailure('原页面签到已触发，结果未确认；不提交第二次');
        error.qfpUnknown = true; throw error;
      }
      signStatus = 'available'; signNote = '';
      let order = signOrderRead(), res = null, lastCode = '';
      const tried = new Set();
      if (order !== null) {
        tried.add(order);
        res = await signOnce(c, order, token);
        if (!protocolOK(res)) {
          lastCode = protocolCode(res);
          res = null; // Critical: never retain a rejected cached response as a success candidate.
          if (!signatureRejected(lastCode)) throw mutationFailure({success: false, code: lastCode});
          businessCheck(token, c);
          clearSignOrder(); order = null;
        }
      }
      if (order === null) {
        for (let i = 0; i < SIGN_ORDER_CANDIDATES.length; i++) {
          if (tried.has(i)) continue;
          const probe = await signOnce(c, i, token);
          if (protocolOK(probe)) { signOrderWrite(i); res = probe; break; }
          lastCode = protocolCode(probe);
          if (!signatureRejected(lastCode)) throw mutationFailure(probe);
          businessCheck(token, c);
        }
      }
      if (!protocolOK(res)) throw protocolFailure('签名顺序都被拒（' + lastCode + '）');
      if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；结果不应用到新号');
      const d = res.data;
      let amount = 0;
      for (const prize of (Array.isArray(d.prizes) ? d.prizes : []).slice(0, 8)) {
        if (prize && prize.win === true && prize.rewardType === 'farm') amount += num(prize.rewardItem && prize.rewardItem.amount) || 0;
      }
      signStatus = 'confirmed';
      signNote = '协议签到成功' + (d.curTask && d.curTask.name ? '：' + d.curTask.name : '') +
        (amount > 0 ? '，+' + amount + ' 肥料' : '');
      signProtoReward = signNote;
      gainAdd(amount, '签到');
      if (text) draw();
      if (!businessCancelled(token)) await pullSign(c, token);
      return true;
    } catch (error) {
      businessFault(token, error);
      if (!c || sameCredential(c)) {
        signProtoReward = '协议签到失败：' + (error.qfpMessage || error.message || '异常');
        if (signStatus !== 'confirmed') { signStatus = error.qfpUnknown ? 'unknown' : 'failed'; signNote = signProtoReward; }
        if (text) draw();
      } else jsLog('[sign] 旧号签到流程已退出，不改写新号状态');
      return false;
    } finally { signProtoBusy = false; }
  }

  // 协议查签到：GET /task/querySignIn，参数与 queryTaskList 同构，只读，不改变任何服务端状态。
  async function pullSign(c = {...cred}, token) {
    try {
      if (!protocolContext(c)) return false;
      const res = await protocolRequest('/task/querySignIn', c, null, null, token);
      if (!protocolOK(res) || !res.data || typeof res.data.todayCompleted !== 'boolean') {
        if (token) throw protocolFailure('签到已成功，但回查未取得有效结果');
        return false;
      }
      state.signPulled = res.data.todayCompleted;
      if (res.data.todayCompleted) {
        if (signStatus !== 'confirmed') { signStatus = 'confirmed'; signNote = '协议查询：今日已签到。'; }
      } else if (signStatus !== 'pending' && signStatus !== 'unknown') {
        signStatus = 'available'; signNote = '协议查询：今日未签到。';
      }
      if (text) draw();
      return true;
    } catch (error) { if (token) { businessFault(token, error); throw error; } return false; }
  }
  async function pullSSR() {
    try {
      if (typeof location === 'undefined' || !location.origin) return false;
      const u = new URL('/api/v1/ssr/async-fetch/quark_baba_farm/index', location.origin);
      const cur = new URL(location.href);
      for (const [k, v] of cur.searchParams) u.searchParams.set(k, v);
      u.searchParams.set('x_stream', '0');
      const res = await Reflect.apply(fetchOriginal, window,
        [u.href, {method: 'GET', credentials: 'include', cache: 'no-store'}]);
      if (!res || !res.ok) return false;
      const json = await res.json();
      const home = json && json.data && json.data.initialProps &&
        json.data.initialProps.initialData && json.data.initialProps.initialData.homeData;
      if (!home || !home.gameInfo) return false;
      applyHome(home);
      if (text) draw();
      return true;
    } catch (_) { return false; }
  }
  async function pullNow(reason) {
    if (pullBusy || !isFarm() || document.hidden || !bridgeApi()) return;
    if (Date.now() - pullAt < 2000) return;
    pullBusy = true;
    try {
      const c = await refreshCredentials('pull:' + reason, true);
      // 不混用 cookie/SSR 的首页和旧 kps 的任务；同一份新凭证顺序刷新。
      const homeRes = await protocolRequest('/home', c);
      if (!protocolOK(homeRes)) throw protocolFailure('首页回查未成功');
      accept('/home', homeRes, c);
      const listRes = await protocolRequest(TASK_PATH, c);
      if (!protocolOK(listRes)) throw protocolFailure('任务列表回查未成功');
      accept(TASK_PATH, listRes, c);
      await pullSign();
      // 只读补拉服务端入账流水，用于「今日获取肥料」；失败不阻断其余刷新。
      try {
        const his = await protocolRequest(MANURE_PATH, c);
        if (his && his.success === true && Array.isArray(his.data))
          applyManure(his.data, 'pull:' + reason);
        else jsLog('[manure] 流水回查未成功：' + protocolCode(his));
      } catch (e) { jsLog('[manure] 流水回查失败：' + (e && e.qfpMessage || '异常')); }
      pullAt = Date.now();
      if (text) draw();
      jsLog('[refresh] 当前号首页/任务/签到已重拉 v=' + c.version + ' tasks=' + tasks.length);
    } catch (error) {
      jsLog('[refresh] 待刷新：' + (error.qfpMessage || '读取失败') + '；不判定任务已完成');
    } finally { pullBusy = false; }
  }

  let logSeq = 0;
  const logBuf = [];
  function jsLog(message) {
    const text = String(message).replace(/\s*\n\s*/g, ' \/ ').slice(0, 300);
    try { if (window.Qfp && window.Qfp.log) { window.Qfp.log(text); return; } } catch (_) {}
    try {
      logSeq += 1;
      logBuf.push(logSeq + '|' + text);
      while (logBuf.length > 120) logBuf.shift();
      localStorage.setItem('qfp_log_v1', logBuf.join('\n'));
    } catch (_) {}
  }
  function drawTasks() {
    if (tasks === drawnTasks) return;
    const scrollTop = taskList.scrollTop;
    const rows = tasks.map(task => {
      const row = document.createElement('div');
      const check = document.createElement('input');
      const content = document.createElement('div');
      const label = document.createElement('div');
      const meta = document.createElement('div');
      row.className = 'task-row';
      check.className = 'task-check'; check.type = 'checkbox'; check.checked = taskSelected(task);
      check.disabled = !taskSelectionId(task);
      check.setAttribute?.('aria-label', '自动任务：' + task.name);
      check.addEventListener('change', () => {
        setTaskSelected(task, check.checked);
        drawnTasks = null; drawTasks(); drawProtocol();
      });
      content.className = 'task-content';
      label.className = 'task-title';
      label.textContent = task.name;
      meta.className = 'task-meta';
      const daily = task.dayProgress === null || task.dayTarget === null ? ''
        : ' · 每日 ' + task.dayProgress + '/' + task.dayTarget;
      meta.textContent = '进度 ' + (task.progress ?? '—') + '/' + (task.target ?? '—') + daily +
        ' · state=' + (task.state ?? '—') + ' · needReceive=' + (task.needReceive ?? '—');
      content.append(label, meta);
      row.append(check, content);
      return row;
    });
    if (rows.length) taskList.replaceChildren(...rows);
    else taskList.textContent = '打开原页面做任务后读取';
    taskList.scrollTop = scrollTop;
    drawnTasks = tasks;
  }
  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility === 'visible';
  }
  function today() {
    const list = [...document.querySelectorAll('.sign-in-task-item')];
    const items = list.filter(e => e.querySelector('.sign-in-item-bubble') && visible(e));
    if (items.length !== 1) return null;
    return items[0];
  }
  function draw(note) {
    expireSign();
    readHome();
    const item = today(), day = item?.querySelector('.sign-in-day');
    if (item?.classList.contains('completed')) confirmSign();
    else if (!signAttempt && signStatus !== 'confirmed' && item?.classList.contains('start') &&
        day?.textContent.trim() === '可领取' && visible(day)) {
      signStatus = 'available'; signNote = '';
    }
    if (!text) return;
    drawTasks();
    drawProtocol();
    drawAuto();
    drawAll();
    drawGift();
    drawPilot();
    waterDraw();
    const labels = {unread: '未读到', available: '可领取', pending: '已触发，等待回查',
      confirmed: '已确认签到', unknown: '结果未知', failed: '失败'};
    // 0.1.68 精简状态区：去掉签到说明副行（仅异常时显示）、单次成本、生长进度、
    // 明日礼包进度、签到控件整段、底部「全部动作已协议化」提示。
    const noteVisible = signStatus === 'failed' || signStatus === 'unknown' || signStatus === 'pending';
    text.textContent = '签到：' + (labels[signStatus] || labels.unread) +
      (noteVisible && signNote ? '\n' + signNote : '') +
      '\n肥料：' + (state.balance ?? (balanceNeedsRefresh ? '待页面刷新' : '—')) +
      '\n今日获取肥料：' + (state.manureToday !== null
        ? state.manureToday + '（服务端流水 ' + state.manureCount + ' 笔）'
        : state.todayGain !== null
          ? state.todayGain + (state.todayGainKey ? '（' + state.todayGainKey + '）' : '')
          : '本机记录 +' + gainRead().total) +
      '\n' + gainLines(5) +
      '\n明日礼包金额：' + (state.tmrAmount ?? state.tomorrow ?? '—') +
      (state.tmrReceived === null ? '' : state.tmrReceived ? '（今日已领）' : '（今日未领）') +
      '\n拆包礼包：' + (state.giftReady === null ? '—' :
        (state.giftReady ? '可领取' : '未达标') +
        (state.giftTimes !== null && state.giftNeed !== null ? ' ' + state.giftTimes + '/' + state.giftNeed : '') +
        (state.giftRound === null ? '' : ' · 第' + state.giftRound + '轮')) +
      '\n今日施肥次数：' + (state.manureWatered !== null
        ? state.manureWatered + ' 次（服务端流水，跨平台合计）'
        : state.todayWatered !== null ? state.todayWatered + ' 次（服务端）' : '未取得服务端计数') +
      (state.waterLeft === null ? '' : '\n本平台剩余：' + state.waterLeft + ' 次' +
        (state.waterLeftEstimated ? '（估算待回查）' : '')) +
      '　多平台合计上限 ' + WATER_DAILY_CAP + ' 次' +
      (signProtoReward ? '\n' + signProtoReward : '') +
      (state.taskReward === null ? '' : '\n任务领奖：+' + state.taskReward) +
      (state.lastCost === null ? '' : '\n最近施肥扣除：−' + state.lastCost) +
      (note ? '\n' + note : '');
    text.textContent += '\n协议参数：kps ' + (cred.kps ? '已获取' : '未获取') +
      ' · appId ' + (cred.appId ? '已获取' : '未获取') +
      ' · ucapi ' + (bridgeApi() ? '可用' : '不可用') + '（仅内存，不显示原值）';
    sign.disabled = sharedWriteBusy() || signDay !== localDay() || signStatus !== 'available' || !!signAttempt ||
      !day || !item.classList.contains('start') || day.textContent.trim() !== '可领取' || !visible(day);
  }
  function endpoint(raw, captureCredentials) {
    try {
      const u = new URL(raw, location.href);
      if (u.origin === 'https://farm-server.quark.cn' &&
        ['/task/querySignIn','/task/triggerSignIn','/watering','/home','/task/drawCustomTaskAward', MANURE_PATH, TASK_PATH].includes(u.pathname)) {
        // 只从页面自己发出的任务列表请求里取这两个参数，除此之外的参数一律丢弃。
        if (captureCredentials && u.pathname === TASK_PATH) retainTaskParams(u);
        return u.pathname;
      }
    } catch (_) {}
    return null;
  }
  function retainTaskParams(u) {
    try {
      const kps = u.searchParams.get('kps'); const appId = u.searchParams.get('appId');
      // 原生凭证一旦验证过，页面残留请求不能把它覆盖回旧号。
      if (nativeVerified) return;
      if (typeof kps === 'string' && kps && cred.kps !== kps) { cred.kps = kps; cred.version += 1; }
      if (typeof appId === 'string' && appId) cred.appId = appId;
    } catch (_) {}
  }
  function accept(path, x, ctx) {
    if (!isFarm()) return;
    if (!responseCurrent(ctx)) { jsLog('[stale] 丢弃旧凭证回包 ' + path + ' v=' + ctx.version); return; }
    expireSign();
    const ok = x?.success === true && x?.code === 'OK';
    if (path === '/task/triggerSignIn') {
      if (!activeSignRequest(ctx)) return;
      if (!ok) failSign('签到触发失败：原页面未返回严格成功确认。');
      else if (signStatus === 'pending' || signStatus === 'unknown') {
        signAttempt.triggerAccepted = true;
        signStatus = 'pending';
        signNote = '原页面已确认触发，等待 querySignIn 或签到格完成状态回查。';
        waitForSignCheck(signAttempt.id);
      }
      if (text) draw();
      return;
    }
    if (path === '/task/querySignIn') {
      if (!ok || !x.data || typeof x.data.todayCompleted !== 'boolean') {
        if (activeSignRequest(ctx)) unknownSign('签到回查未获得有效确认，结果未知。');
      } else if (ctx?.day === signDay &&
          (!signAttempt || ctx.attemptId === signAttempt.id) && x.data.todayCompleted === true) {
        confirmSign();
      }
      // A false query, especially one started before the manual click, never erases
      // the in-page attempt state. Only a fresh true result or completed DOM confirms it.
      if (text) draw();
      return;
    }
    if (path === '/watering' && x?.success === false && WATER_TIME_LIMIT_RE.test(protocolCode(x))) {
      const message = waterServerMessage(x);
      confirmWaterExhausted({...cred},message);
      waterStop = true;
      waterNote('停止：今日施肥次数已用完；WateringTimeLimitError' + (message ? '：' + message : ''));
      if (text) draw();
      return;
    }
    if (!ok || !x.data) return;
    const d = x.data;
    if (path === TASK_PATH) {
      const rows = readTasks(d.values);
      if (!rows) return;
      const shape = fingerprint(JSON.stringify(rows.map(r => [r.id,r.state,r.progress,r.dayProgress,r.dayTarget]))) + ':' + cred.version;
      if (shape !== taskShapeSignature) {
        taskShapeSignature = shape;
        jsLog('[task] 新任务快照 v=' + cred.version + ' uid#=' + fingerprint(cred.nativeUid) +
          ' kps#=' + fingerprint(cred.kps) + ' count=' + rows.length);
        for (const r of rows.slice(0, 60)) jsLog('[task-row] ' + r.id + '|' + r.name + '|s=' + r.state +
          '|p=' + r.progress + '/' + r.target + '|day=' + r.dayProgress + '/' + r.dayTarget + '|' + r.event);
      }
      tasks = rows;
      if (taskList) drawTasks();
      drawProtocol();
      return;
    }
    if (path === MANURE_PATH) {
      // manureHis 的 data 本身就是数组，不是对象；这里不走 d.data。
      if (Array.isArray(d)) applyManure(d, 'page');
      if (text) draw();
      return;
    }
    if (path === '/home') applyHome(d);
    if (path === '/watering') {
      state.balance = num(d.leftHappyPoint) ?? state.balance;
      state.lastCost = num(d.currentCost);
      state.progress = percent(d.currentStage) ?? state.progress;
      state.todayWatered = num(d.statistics?.dailyAppWateringCount) ?? state.todayWatered;
      state.giftCount = null; state.tomorrow = null; giftNeedsRefresh = true;
      if (d.homeDataAfterWater) applyHome(d.homeDataAfterWater);
      // Gift progress is not daily watering count. Await the page's next home refresh.
    }
    if (path === '/task/drawCustomTaskAward') {
      state.taskReward = num(d.pointAmount);
      // Reward receipt does not carry an authoritative balance. Never add speculatively.
      state.balance = null;
      balanceNeedsRefresh = true;
    }
    if (text) draw();
  }
  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    const result = Reflect.apply(xhrOpen, this, arguments);
    const path = endpoint(url, true);
    if (path) {
      const ctx = transportContext(path, url);
      this.addEventListener('load', () => {
        try {
          if (endpoint(this.responseURL) !== path) { requestError(path, ctx, '响应端点不匹配'); return; }
          if (this.status < 200 || this.status >= 300) { requestError(path, ctx, 'HTTP 请求失败'); return; }
          let payload;
          if (this.responseType === 'json') payload = this.response;
          else if (this.responseType === '' || this.responseType === 'text') payload = JSON.parse(this.responseText);
          else { requestError(path, ctx, '响应类型不可验证'); return; }
          accept(path, payload, ctx);
        } catch (_) { requestError(path, ctx, '响应解析异常'); }
      }, {once:true});
      for (const eventName of ['error', 'timeout', 'abort'])
        this.addEventListener(eventName, () => requestError(path, ctx, '网络' +
          (eventName === 'timeout' ? '超时' : eventName === 'abort' ? '中断' : '异常')), {once:true});
    }
    return result;
  };
  const fetchOriginal = window.fetch;
  if (typeof fetchOriginal === 'function') window.fetch = function (input) {
    const path = endpoint(input?.url ?? input, true);
    const ctx = path ? transportContext(path, input?.url ?? input) : null;
    let promise;
    try { promise = Reflect.apply(fetchOriginal, this, arguments); }
    catch (error) { if (path) requestError(path, ctx, '网络异常'); throw error; }
    if (path) promise.then(r => {
      if (!r.ok) { requestError(path, ctx, 'HTTP 请求失败'); return; }
      if (endpoint(r.url) !== path) { requestError(path, ctx, '响应端点不匹配'); return; }
      return r.clone().json().then(x => accept(path, x, ctx))
        .catch(() => requestError(path, ctx, '响应解析或处理异常'));
    }).catch(() => requestError(path, ctx, '网络异常'));
    return promise;
  };
  // 协议自检：只在页面桥上空跑取参 + 签名，不发业务请求、不点击任何页面元素。
  function bridgeApi() {
    try {
      const api = window.ucapi;
      return api && typeof api.invoke === 'function' ? api : null;
    } catch (_) { return null; }
  }
  function errorBrief(error) {
    try {
      if (error instanceof Error) return brief(error.message || error.name);
      if (error && typeof error === 'object') {
        const text = error.message ?? error.name;
        return brief(typeof text === 'string' && text ? text : Object.prototype.toString.call(error));
      }
      return brief(error);
    } catch (_) { return '未知错误'; }
  }
  function brief(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, BRIDGE_ERR_LIMIT);
  }
  function channelLabel(step, ok) {
    if (!step || !step.channel) return '无通道';
    const good = ok === undefined ? step.ok : ok;
    return (CHANNEL_LABELS[step.channel] || step.channel) + (good ? '' : '（失败）');
  }
  // 单次调用：success / fail 回调与原有参数一起下发，原键值一律保留；
  // 三条到达路径（Promise / 同步返回 / 回调）共享同一个结算点、同一个 8 秒超时。
  function invokeBridge(name, params, accepts) {
    const api = bridgeApi();
    if (!api) return Promise.resolve({ok: false, bridge: false, channel: null, error: '桥不可用'});
    const usable = typeof accepts === 'function' ? accepts : value => value != null;
    return new Promise(resolve => {
      let settled = false, timeout = null, channel = 'callback', syncRejected = false;
      const finish = result => {
        if (settled) return;
        settled = true;
        if (timeout !== null) { clearTimeout(timeout); timeout = null; }
        resolve(result);
      };
      const done = value => finish({ok: true, bridge: true, channel, value});
      const failed = error => finish({ok: false, bridge: true, channel, error: errorBrief(error)});
      const waitNote = () => channel === 'callback'
        ? '等待通道：回调（未回调' + (syncRejected ? '，同步返回非有效结果' : '') + '）'
        : '等待通道：Promise（未结算）';
      timeout = setTimeout(() => finish({ok: false, bridge: true, channel,
        error: '调用超时（' + (BRIDGE_TIMEOUT_MS / 1000) + ' 秒）· ' + waitNote()}), BRIDGE_TIMEOUT_MS);
      try {
        const ret = api.invoke(name, {...params, success: done, fail: failed});
        if (ret && typeof ret.then === 'function') {
          channel = 'promise';
          try { ret.then(done, failed); }
          catch (error) { failed(error); }
          return;
        }
        if (usable(ret)) { channel = 'sync'; done(ret); return; }
        // 非 thenable 且同步返回值不带预期字段：只能等回调。
        syncRejected = true;
      } catch (error) { failed(error); }
    });
  }
  function readUt(value) {
    return value && typeof value === 'object' && typeof value.ut === 'string' && value.ut ? value.ut : null;
  }
  function readSign(value) {
    if (typeof value === 'string' && value) return value;
    if (value && typeof value === 'object' && typeof value.output_text === 'string' && value.output_text)
      return value.output_text;
    return null;
  }
  function decodeUt(value) {
    // 原页面会对 ut 做 decodeURIComponent，签名用的必须是解码后的值。
    try { return decodeURIComponent(value); } catch (_) { return value; }
  }
  function selfCheckText(ut) {
    const values = {...SELF_CHECK_FAKE, ut};
    return SELF_CHECK_ORDER.map(field => values[field] ?? '').join('');
  }
  let selfCheckBusy = false;
  async function runSelfCheck() {
    if (selfCheckBusy) return;
    selfCheckBusy = true;
    const lines = [], channels = [];
    if (diag) diag.textContent = '协议自检中…';
    try {
      const hasBridge = !!bridgeApi();
      lines.push('桥 ucapi：' + (hasBridge ? '可用' : '不可用'));
      lines.push('kps：' + (cred.kps ? '已获取' : '未获取') + '　appId：' + (cred.appId ? '已获取' : '未获取'));
      if (!hasBridge) {
        lines.push('ut：未取到 · 桥不可用');
        lines.push('sign：未执行 · 桥不可用');
      } else {
        const utStep = await invokeBridge('biz.ucparams', {params: 'ut'}, value => readUt(value) !== null);
        let ut = '';
        if (!utStep.ok) lines.push('ut：未取到 · ' + utStep.error);
        else {
          const raw = readUt(utStep.value);
          if (!raw) lines.push('ut：未取到 · 返回结构异常');
          else { ut = decodeUt(raw); lines.push('ut：已取到，长度 ' + ut.length); }
        }
        channels.push('ut ' + channelLabel(utStep, !!ut));
        if (!ut) { lines.push('sign：未执行 · 缺少 ut'); channels.push('sign 未执行'); }
        else {
          const text = selfCheckText(ut);
          const signStep = await invokeBridge('spam.sign', {text, salt: SELF_CHECK_SALT},
            value => readSign(value) !== null);
          const out = signStep.ok ? readSign(signStep.value) : null;
          channels.push('sign ' + channelLabel(signStep, !!out));
          if (!signStep.ok) lines.push('sign：未取到 · ' + signStep.error);
          else lines.push(out
            ? 'sign：已取到，长度 ' + out.length + '，前 8 字符 ' + out.slice(0, 8).replace(/\s+/g, ' ')
            : 'sign：未取到 · 返回结构异常');
        }
      }
      lines.push('通道：' + (channels.length ? channels.join(' · ') : '未调用（桥不可用）'));
      lines.push('本轮未发送任何业务请求。');
    } catch (error) {
      lines.push('自检异常：' + errorBrief(error));
    } finally {
      if (diag) diag.textContent = lines.join('\n').slice(0, DIAG_LIMIT);
      selfCheckBusy = false;
    }
  }
  // 0.1.8: one explicitly selected task, one POST, followed by two read-only checks.
  const PROTOCOL_PATH = '/task/triggerTask';
  const PROTOCOL_HTTP_MS = 8000;
  const UC_PARAM_STR = 'dnfrpfbivessbtbmnilauputogpintnwmtsvcppcprsnnnchmicckpos';
  let protocolBusy = false, protocolList, protocolResult;
  const protocolAttempts = new Set();
  function protocolAttemptKey(taskId, c = cred) {
    return c?.nativeUid ? 'uid:' + c.nativeUid + ':' + taskId : null;
  }
  function protocolAttempted(taskId, c = cred) {
    const key = protocolAttemptKey(taskId, c);
    return !!key && protocolAttempts.has(key);
  }
  // v0.1.77: one page-level business owner, including preparation and bridge waits.
  let businessRoot = null, businessSequence = 0, businessLast = null;
  const businessStages = Object.create(null);
  function businessState() {
    const token = businessRoot || businessLast;
    return {busy: !!businessRoot, kind: token?.kind || null, cancelled: !!token?.cancelled,
      fault: token?.fault ? {...token.fault, reason: String(token.fault.reason || '').slice(0, 120)} : null};
  }
  function businessCancelled(token) {
    return !token || token !== businessRoot || token.cancelled;
  }
  function stoppedFailure() {
    const error = protocolFailure('已停止，本条未发送的请求不会继续提交');
    error.qfpCancelled = true; return error;
  }
  function businessAlive(token) {
    if (!token || token !== businessRoot) throw stoppedFailure();
    if (token.fault) {
      const error = protocolFailure(token.fault.reason);
      error.qfpUnknown = !!token.fault.unknown; error.qfpFault = true; throw error;
    }
    if (token.cancelled) throw stoppedFailure();
  }
  function faultReason(error, token) {
    let reason = String(error?.qfpMessage || '网络或桥异常，编排已终止').replace(/\s+/g, ' ');
    if (reason.startsWith('miniwua 失败：')) reason = 'miniwua 桥调用失败；未继续发送';
    reason = reason.replace(/(WateringTime(?:Limit|Over)Error)[：:].*/g, '$1');
    for (const value of [token?.credential?.kps, cred.kps, ...token?.secrets || []])
      if (typeof value === 'string' && value) reason = reason.split(value).join('[凭证]');
    reason = reason.replace(/\b(?:Cookie|Authorization)\s*[:=].*/ig, '[凭证字段已隐藏]')
      .replace(/\b(kps(?:_wg)?|ut|token|sign(?:ature)?|x-umt|x-mini-wua)\s*[:=]\s*[^，；\s,;]+/ig, '$1=[隐藏]');
    return reason.slice(0, 120);
  }
  function businessRemember(token, step) {
    // Redaction-only volatile values: never written to storage or returned by debug.
    try {
      const value = step?.value;
      const values = typeof value === 'string' ? [value] :
        [step?.kps, value?.ut, value?.output_text, value?.output?.['x-umt'], value?.output?.['x-mini-wua']];
      for (const secret of values) if (typeof secret === 'string' && secret) {
        token.secrets.add(secret); token.secrets.add(decodeUt(secret));
      }
    } catch (_) {}
  }
  function businessFault(token, error) {
    if (!token || error?.qfpCancelled || error?.qfpBlocked || error?.qfpQuota) return;
    if (!token.fault) token.fault = {reason: faultReason(error, token), unknown: !!error?.qfpUnknown};
    else if (error?.qfpUnknown) token.fault.unknown = true;
    for (const wake of [...token.waiters]) wake();
  }
  function cancelBusiness(token) {
    if (!token) return;
    token.cancelled = true;
    for (const wake of [...token.waiters]) wake();
  }
  function businessAwait(value, token, cancelImmediately = false) {
    businessAlive(token);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, result) => {
        if (settled) return;
        settled = true; token.waiters.delete(wake); fn(result);
      };
      const wake = () => {
        // Bridge/GET preparation owns the lock until its bounded step settles.
        // A sleep has no outstanding side effect and can be cancelled immediately.
        try { businessAlive(token); } catch (error) {
          if (cancelImmediately) finish(reject, error);
        }
      };
      token.waiters.add(wake);
      Promise.resolve(value).then(result => {
        try { businessAlive(token); businessRemember(token, result); finish(resolve, result); }
        catch (error) { finish(reject, error); }
      }, error => {
        try { businessAlive(token); finish(reject, error); }
        catch (stopped) { finish(reject, stopped); }
      });
      wake();
    });
  }
  async function businessSleep(ms, token) {
    let timer = null;
    try { await businessAwait(new Promise(resolve => { timer = setTimeout(resolve, ms); }), token, true); }
    finally { if (timer !== null) clearTimeout(timer); }
  }
  function businessCheck(token, c, visible = true) {
    businessAlive(token);
    if (!isFarm() || (visible && document.hidden)) throw protocolFailure('页面已变化或不在前台；未继续提交');
    if (token.day !== allDay()) throw protocolFailure('本地日期已变化；旧编排停止');
    if (c) {
      if (!protocolContext(c) && (visible || !document.hidden))
        throw protocolFailure('页面、账号参数或原生桥已变化；未继续提交');
      if (!sameCredential(c) || !token.credential || c.kps !== token.credential.kps ||
          c.appId !== token.credential.appId || c.version !== token.credential.version ||
          c.nativeUid !== token.credential.nativeUid)
        throw protocolFailure('账号凭证已变化；旧编排不能借用新锁');
      if (guardAccount(c) !== token.owner) throw protocolFailure('原生账号已变化；旧编排停止');
      const cooling = taskGuardRead(c).cooldownUntil - Date.now();
      if (cooling > 0) {
        const error = protocolFailure('当前账号客户端冷却中，还有 ' + Math.ceil(cooling / 60000) + ' 分钟；未提交');
        error.qfpRisk = true; throw error;
      }
    }
  }
  function bindBusiness(c, token) {
    businessAlive(token);
    const snapshot = {...c}, owner = guardAccount(snapshot);
    if (!token.credential) { token.credential = snapshot; token.owner = owner; }
    businessCheck(token, snapshot);
    return snapshot;
  }
  async function businessCredentials(reason, token) {
    return bindBusiness(await businessAwait(refreshCredentials(reason, true), token), token);
  }
  async function withBusiness(kind, supplied, work, idleResult) {
    let token = supplied, rootOwner = false;
    if (token != null) {
      businessAlive(token);
      if (businessStages[kind]) return idleResult;
    } else {
      if (businessRoot) return idleResult;
      token = {id: ++businessSequence, kind, day: allDay(), cancelled: false, fault: null,
        credential: null, owner: null, waiters: new Set(), secrets: new Set(), stoppedKinds: new Set(), postCount: 0, taskSent: 0};
      businessRoot = token; rootOwner = true;
    }
    businessStages[kind] = token;
    try {
      if (rootOwner) cancelFarmRefresh();
      cancelEntryPilot();
      if (text) draw();
      return await work(token);
    }
    catch (error) { businessFault(token, error); throw error; }
    finally {
      if (businessStages[kind] === token) delete businessStages[kind];
      if (rootOwner && businessRoot === token) { token.secrets.clear(); businessLast = token; businessRoot = null; }
      try { if (text) draw(); }
      catch (error) {
        businessFault(token, error);
        if (farmRefreshPending?.operation === token) cancelFarmRefresh();
      }
    }
  }
  function sharedWriteBusy() {
    if (businessRoot) return true;
    if (!cred.nativeUid) return false; // A manual entry may still refresh native credentials.
    try { return taskGuardRead(cred).cooldownUntil > Date.now(); }
    catch (_) { return true; }
  }
  function runPilot(token) { return withBusiness('pilot', token, runPilotBody); }
  function runSignProto(token) { return withBusiness('sign', token, runSignProtoBody, false); }
  function runProtocol(taskId, type, token) {
    return withBusiness('single', token, ctx => runProtocolBody(taskId, type, ctx));
  }
  function runAuto(token) { return withBusiness('auto', token, runAutoBody); }
  function runAll(kind, token) { return withBusiness('all', token, ctx => runAllBody(kind, ctx)); }
  function runGift(token) { return withBusiness('gift', token, runGiftBody); }
  function runWatering(token) { return withBusiness('water', token, runWateringBody); }
  function claimTomorrowGift(c, token) {
    return withBusiness('tomorrow', token, ctx => claimTomorrowGiftBody(c, ctx), 0);
  }
  function protocolType(task) {
    if (!task || !Number.isSafeInteger(task.id) || task.id <= 0 || task.rewardAmount <= 0) return null;
    // 0.1.9: the whole quark_motivational_video event shares the verified complete flow (1784983, 1784421).
    if (task.event === 'quark_motivational_video' && task.state === 0 &&
        task.dayProgress !== null && task.dayTarget > 0 && task.dayProgress < task.dayTarget) return 'complete';
    // A real award sample was observed at state=1, progress=target, even with needReceive=false.
    if (['baba_3rd_trigger_event', 'baba_click_event'].includes(task.event) && task.state === 1 &&
        task.target > 0 && task.progress >= task.target) return 'award';
    // 0.1.27: 游戏类任务未通关时也提供一次 complete 协议提交，由服务端裁决；
    // 被拒不进入 award 分支、不改状态、本页不重试。
    if (['baba_3rd_trigger_event', 'baba_click_event'].includes(task.event) && (task.state === 0 || task.state === 3) &&
        task.target > 0) return 'complete';
    return null;
  }
  function protocolContext(c) {
    return isFarm() && !document.hidden && !!bridgeApi() && typeof fetchOriginal === 'function' &&
      c.appId === 'quark_baba_farm_task' && !!c.kps && sameCredential(c);
  }
  function protocolFailure(message) {
    const error = new Error(message); error.qfpMessage = message; return error;
  }
  function protocolCode(x) {
    return typeof x?.code === 'string' ? x.code.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'UNKNOWN' : 'UNKNOWN';
  }
  const protocolOK = x => x?.success === true && x?.code === 'OK' && x.data && typeof x.data === 'object' && !Array.isArray(x.data);
  function protocolUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }
  function protocolURL(path, c, post) {
    const u = new URL(path, 'https://farm-server.quark.cn');
    u.searchParams.set('__t', String(Date.now()));
    u.searchParams.set('uc_param_str', UC_PARAM_STR);
    u.searchParams.set('fve', '2.11.0');
    if (!post) {
      u.searchParams.set('kps', c.kps); u.searchParams.set('appId', c.appId);
      u.searchParams.set('requestId', protocolUuid());
      if (path === '/home') u.searchParams.set('entry', 'personalcenter');
      // manureHis 必须显式分页，否则只回 1 条（实测 pageNum=0&pageSize=50 与页面自身一致）。
      if (path === MANURE_PATH) {
        u.searchParams.set('pageNum', '0');
        u.searchParams.set('pageSize', String(MANURE_PAGE_SIZE));
      }
    }
    return u;
  }
  async function protocolRequest(path, c, body, extraHeaders, token, task) {
    if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；旧请求不再提交');
    const u = protocolURL(path, c, !!body);
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null, ticket = null;
    try {
      const opts = {method: body ? 'POST' : 'GET', credentials: 'include', cache: 'no-store', redirect: 'error'};
      if (body) {
        opts.headers = {'Content-Type': 'application/json'};
        if (extraHeaders) Object.assign(opts.headers, extraHeaders);
        opts.body = JSON.stringify(body);
      }
      if (abort) opts.signal = abort.signal;
      if (body) {
        businessCheck(token, c);
        ticket = guardReserve(path, c, body, task);
        // No await, bridge call, or mutable active-operation lookup between this check and fetch.
        businessCheck(token, c);
        ticket.sent = true; token.postCount += 1;
        if (path === PROTOCOL_PATH) {
          token.taskSent += 1;
          if (token.kind === 'single') protocolAttempts.add(protocolAttemptKey(task.id, c));
        }
      }
      const read = Promise.resolve(Reflect.apply(fetchOriginal, window, [u.href, opts])).then(async r => {
        if (!r?.ok) {
          const error = protocolFailure('HTTP ' + (Number.isSafeInteger(r?.status) ? r.status : '异常') +
            (body ? '，结果未知' : ''));
          error.qfpHttpRisk = [401, 403, 429].includes(r?.status); throw error;
        }
        let url;
        try { url = new URL(r.url); } catch (_) { throw protocolFailure('响应地址无法验证'); }
        if (url.origin !== u.origin || url.pathname !== path) throw protocolFailure('响应端点不匹配');
        try { return await r.json(); } catch (_) { throw protocolFailure('响应解析失败'); }
      });
      const result = await Promise.race([read, new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = protocolFailure(body ? '请求超时，结果未知' : '只读请求超时');
          error.qfpUnknown = !!body; reject(error);
          try { abort?.abort(); } catch (_) {}
        }, PROTOCOL_HTTP_MS);
      })]);
      if (body) {
        guardSettle(ticket, result);
        if (result?.success === false && !signatureRejected(protocolCode(result)) && ACCOUNT_RISK_RE.test(protocolCode(result)))
          businessFault(token, mutationFailure(result));
      }
      if (!body && token && sameCredential(c) && result?.success === false &&
          !signatureRejected(protocolCode(result)) && ACCOUNT_RISK_RE.test(protocolCode(result))) {
        guardCooldown(c);
        const error = mutationFailure(result); businessFault(token, error); throw error;
      }
      if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；丢弃旧号响应');
      return result;
    } catch (error) {
      if (!body && token && error.qfpHttpRisk && sameCredential(c)) {
        try { guardCooldown(c); } catch (storageError) { businessFault(token, storageError); }
        businessFault(token, error);
      }
      if (ticket && !ticket.sent) {
        try { guardUnreserve(ticket); } catch (failure) { businessFault(token, failure); }
      } else if (ticket?.sent && !ticket.settled) {
        if (!ticket.responseKnown) error.qfpUnknown = true;
        try { guardSettle(ticket, ticket.responseKnown ? ticket.knownPayload : null, !!error.qfpHttpRisk); }
        catch (failure) { if (failure.qfpStorage) businessFault(token, failure); }
      }
      if (body) businessFault(token, error);
      throw error;
    } finally { if (timer !== null) clearTimeout(timer); }
  }
  function drawProtocol() {
    if (!protocolList) return;
    const rows = [];
    for (const task of tasks) {
      const type = protocolType(task);
      if (!type) continue;
      const row = document.createElement('div'); row.className = 'task-row protocol-task-row';
      const check = document.createElement('input'); check.className = 'task-check'; check.type = 'checkbox';
      check.checked = taskSelected(task); check.disabled = !taskSelectionId(task);
      check.setAttribute?.('aria-label', '自动任务：' + task.name);
      check.addEventListener('change', () => {
        setTaskSelected(task, check.checked); drawnTasks = null; drawTasks(); drawProtocol();
      });
      const title = document.createElement('div'); title.className = 'task-title';
      title.textContent = task.name + ' · 列表奖励 ' + task.rewardAmount;
      const button = document.createElement('button'); button.textContent = type === 'complete' ? '协议提交一次' : '协议结算一次';
      button.disabled = sharedWriteBusy() || protocolAttempted(task.id) || taskGuardBlockedUI(task) || !protocolContext({...cred});
      button.addEventListener('click', e => {
        if (!e.isTrusted || button.disabled || !protocolContext({...cred})) return;
        runProtocol(task.id, type);
      });
      row.append(check, title, button); rows.push(row);
    }
    for (const task of tasks) {
      if (!task.callApp || !task.token) continue;
      const row = document.createElement('div'); row.className = 'task-row protocol-task-row qfp-hide';
      const check = document.createElement('input'); check.className = 'task-check'; check.type = 'checkbox';
      check.checked = taskSelected(task); check.disabled = !taskSelectionId(task);
      check.setAttribute?.('aria-label', '自动任务：' + task.name);
      check.addEventListener('change', () => {
        setTaskSelected(task, check.checked); drawnTasks = null; drawTasks(); drawProtocol();
      });
      const title = document.createElement('div'); title.className = 'task-title'; title.textContent = task.name + ' · 直达';
      const button = document.createElement('button'); button.textContent = '直达';
      button.disabled = !protocolContext({...cred});
      button.addEventListener('click', e => {
        if (!e.isTrusted || button.disabled) return;
        const uri = task.callApp.split('{token}').join(encodeURIComponent(task.token));
        try {
          // 先走内部信号（拦截后可静默拉起）；若 1.2 秒内页面没被接管，直接交给 WebView 处理深链。
          location.href = 'https://qfp.local/go?d=' + encodeURIComponent(uri);
          setTimeout(() => {
            try { location.href = uri; } catch (_) {}
          }, 1200);
          protocolNote(task.name + '：已请求直达。');
        } catch (err) {
          protocolNote('直达失败：' + (err && err.message ? err.message : '异常'));
        }
      });
      row.append(check, title, button); rows.push(row);
    }
    if (rows.length) protocolList.replaceChildren(...rows);
    else protocolList.textContent = '暂无符合已核对协议的任务；打开做任务刷新列表。';
  }
  function protocolNote(message) {
    jsLog('[proto] ' + message);
    if (protocolResult) protocolResult.textContent = String(message).slice(0, 700);
    drawProtocol();
  }
  async function runProtocolBody(taskId, requestedType, token) {
    const sentAtStart = token.taskSent;
    cancelEntryPilot();
    let c;
    try { c = await businessCredentials('single', token); }
    catch (e) { businessFault(token, e); protocolNote(e.qfpMessage); return; }
    if (protocolAttempted(taskId, c)) {
      protocolNote('本页该账号已提交过此任务；单任务不再提交，可由自动流程核对新进度。'); return;
    }
    if (!protocolContext(c)) { protocolNote('页面、账号参数或原生桥未就绪；未提交。'); return; }
    protocolBusy = true;
    let submitted = false, accepted = false;
    try {
      protocolNote('读取最新任务与余额…');
      const [beforeList, beforeHome] = await businessAwait(Promise.all([
        protocolRequest(TASK_PATH, c, null, null, token), protocolRequest('/home', c, null, null, token),
      ]), token);
      if (!protocolOK(beforeList) || !protocolOK(beforeHome)) throw protocolFailure('前置查询未成功；未提交');
      if (!protocolContext(c)) throw protocolFailure('页面或账号已变化；未提交');
      const beforeRows = readTasks(beforeList.data.values);
      if (!beforeRows) throw protocolFailure('任务列表结构异常；未提交');
      const matches = beforeRows.filter(t => t.id === taskId);
      if (matches.length !== 1 || protocolType(matches[0]) !== requestedType)
        throw protocolFailure('任务已变化、已结算或不符合提交条件；未提交');
      const task = matches[0];
      businessCheck(token, c);
      if (taskGuardBlocked(task, c)) throw guardBlockedFailure('该任务旧进度已提交/待确认；不重复发送');
      accept(TASK_PATH, beforeList, c); accept('/home', beforeHome, c);
      const beforeBalance = num(beforeHome.data.gameInfo?.accountInfo?.happyPoint);
      protocolNote(task.name + '：取参并生成新签名…');
      const utStep = await businessAwait(invokeBridge('biz.ucparams', {params: 'ut'}, v => readUt(v) !== null), token);
      const rawUt = utStep.ok ? readUt(utStep.value) : null;
      if (!rawUt) throw protocolFailure('原生桥未取得 ut；未提交');
      const ut = decodeUt(rawUt);
      const unsigned = {kps: c.kps, appId: c.appId, taskId: task.id, type: requestedType, requestId: protocolUuid()};
      const signText = SELF_CHECK_ORDER.map(field => field === 'ut' ? ut : unsigned[field]).join('');
      const signStep = await businessAwait(invokeBridge('spam.sign', {text: signText, salt: SELF_CHECK_SALT}, v => readSign(v) !== null), token);
      const signature = signStep.ok ? readSign(signStep.value) : null;
      if (!signature) throw protocolFailure('原生桥签名失败；未提交');
      if (!protocolContext(c)) throw protocolFailure('页面或账号已变化；未提交');
      // Captured JSON has no ut field. ut participates in signing and native URL parameters only.
      const body = {...unsigned, salt: SELF_CHECK_SALT, sign: signature};
      state.balance = null; balanceNeedsRefresh = true; if (text) draw();
      protocolNote(task.name + '：已提交一次，等待服务端响应…');
      const result = await protocolRequest(PROTOCOL_PATH, c, body, null, token, task);
      submitted = true;
      if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
      if (!protocolOK(result)) throw mutationFailure(result);
      accepted = true;
      const returnedId = result.data.curTask?.id;
      if (returnedId != null && returnedId !== task.id) throw protocolFailure('返回的任务 ID 不匹配；结果待核实');
      let prizeAmount = 0;
      for (const prize of (Array.isArray(result.data.prizes) ? result.data.prizes : []).slice(0, 16)) {
        if (prize?.win === true && prize.rewardType === 'farm') prizeAmount += num(prize.rewardItem?.amount) ?? 0;
      }
      gainAdd(prizeAmount, '任务:' + (task && task.name ? task.name : '未知'));
      if (businessCancelled(token)) { protocolNote(task.name + '：本条已成功，已停止；不再发送。'); return; }
      businessCheck(token, c);
      protocolNote(task.name + '：接口成功；读取任务与余额回查…');
      if (!protocolContext(c)) throw protocolFailure('已提交，页面或账号变化；回查暂停');
      const [afterList, afterHome] = await Promise.all([
        protocolRequest(TASK_PATH, c, null, null, token), protocolRequest('/home', c, null, null, token),
      ]);
      if (!protocolContext(c)) throw protocolFailure('回查时页面或账号变化；结果待核实');
      if (!protocolOK(afterList) || !protocolOK(afterHome)) throw protocolFailure('提交已成功，但回查未取得有效结果');
      const afterRows = readTasks(afterList.data.values);
      const afterMatches = (afterRows || []).filter(t => t.id === task.id);
      const afterTask = afterMatches.length === 1 ? afterMatches[0] : null;
      const completed = taskResponseConfirmed(result.data) || (!!afterTask && (requestedType === 'award' ? afterTask.state === 2 :
        afterTask.state === 2 || (afterTask.dayProgress !== null && task.dayProgress !== null && afterTask.dayProgress > task.dayProgress)));
      if (completed) taskGuardConfirm(task, c);
      accept(TASK_PATH, afterList, c); accept('/home', afterHome, c);
      const afterBalance = num(afterHome.data.gameInfo?.accountInfo?.happyPoint);
      const delta = beforeBalance !== null && afterBalance !== null ? afterBalance - beforeBalance : null;
      const pending = !!afterTask && afterTask.state === 3;
      const lines = [task.name, '接口：严格成功',
        '任务回查：' + (completed ? '已确认' : pending ? '已建实例未结算（需外部回推）' : '未确认完成')];
      lines.push('服务端奖励：' + (prizeAmount > 0 ? '+' + prizeAmount : '本次没有中奖奖励'));
      lines.push('余额：' + (beforeBalance ?? '—') + ' → ' + (afterBalance ?? '—') +
        (delta === null ? '' : '（差额 ' + (delta >= 0 ? '+' : '') + delta + '）'));
      lines.push('本次仅一条 POST；没有自动重试。');
      protocolNote(lines.join('\n'));
    } catch (error) {
      submitted = token.taskSent > sentAtStart; businessFault(token, error);
      const detail = error?.qfpMessage || '网络或桥异常，结果待核实';
      protocolNote((submitted ? accepted ? '提交已成功，' : '已尝试提交一次，' : '未提交，') + detail +
        '\n没有自动重试；已提交的同进度或回滚实例不会再次提交。');
    } finally { protocolBusy = false; drawProtocol(); }
  }

  // 0.1.12 全自动：广告/视频 complete + 已通关任务 award 兜底，串行提交，随机 8–20 秒间隔，任何失败立即停止。
  // 连续施肥：waterTimes 由页面协议决定，这里一次请求只发 1 次，便于逐次确认。
  // 0.1.67：手动连续施肥的输入上限对齐跨平台每日 200 次；单次请求仍只施 1 次。
  const WATER_MAX = 200, WATER_GAP_MIN = 1200, WATER_GAP_MAX = 2400;
  // 服务端施肥上限是跨平台合计（夸克/淘宝/UC…），每日 200 次；被拒多半是撞到它。
  const WATER_DAILY_CAP = 200;
  // 服务端施肥错误码来自站点 bundle（15.bf1977.js）的枚举原文：
  // WateringTimeLimitError=今日次数用完、WateringTimeOverError=请求量超过剩余、
  // UserFuqiNotEnoughError=肥料不足、UserHasNoSeedError/NoSuchSeedError=无种子、
  // TIMEOUT/FLOW_CONTROL/FAIL_SYS_TRAFFIC_LIMIT=网络或限流（不是触顶）。
  // 0.1.71: captured HTTP200 + success:false + WateringTimeLimitError + msg (no data).
  const WATER_TIME_LIMIT_RE = /^WateringTimeLimitError$/;
  const WATER_TIME_OVER_RE = /WateringTimeOverError/;
  const WATER_RETRY_RE = /TIMEOUT|FLOW_CONTROL|FAIL_SYS_TRAFFIC_LIMIT/i;
  const WATER_CAP_RE = /LIMIT|EXCEED|QUOTA|DAILY_MAX|WATER_MAX|UPPER|上限|次数已达|已达上限|超过限制/i;
  // A confirmed exhaustion is account/day-bound, so a late cached /home cannot resurrect quota.
  const WATER_EXHAUSTED_KEY = 'qfp_water_exhausted_v1';
  let waterExhaustedMemory = null;
  function waterServerMessage(result) {
    for (const key of ['msg', 'message']) {
      const value = result?.[key];
      if (typeof value === 'string' && value.trim()) return value.trim().replace(/\s+/g,' ').slice(0,200);
    }
    return '';
  }
  function waterQuotaOwner(c = cred) {
    if (c?.nativeUid) return 'uid:' + c.nativeUid;
    return nativeVerified && c?.kps ? 'kps#:' + fingerprint(c.kps) : null;
  }
  function waterQuotaRead() {
    const empty = {day: localDay(), owners: {}};
    try {
      const raw = typeof localStorage === 'undefined' ? waterExhaustedMemory :
        JSON.parse(localStorage.getItem(WATER_EXHAUSTED_KEY) || 'null') || waterExhaustedMemory;
      if (!raw || raw.day !== localDay() || !raw.owners || typeof raw.owners !== 'object' || Array.isArray(raw.owners)) return empty;
      return raw;
    } catch (_) {
      return waterExhaustedMemory?.day === localDay() ? waterExhaustedMemory : empty;
    }
  }
  function waterQuotaExhausted(c = cred) {
    const owner = waterQuotaOwner(c);
    return !!owner && waterQuotaRead().owners[owner]?.code === 'WateringTimeLimitError';
  }
  function waterExhaustedMessage(c = cred) {
    const record = waterQuotaRead().owners[waterQuotaOwner(c)];
    return record?.msg || '服务端已确认今日施肥次数用完，明天再来';
  }
  function confirmWaterExhausted(c, message) {
    if (!sameCredential(c)) return;
    state.waterLeft = 0; state.waterLeftEstimated = false;
    const owner = waterQuotaOwner(c);
    if (!owner) return;
    const quota = waterQuotaRead();
    quota.owners[owner] = {code:'WateringTimeLimitError', msg:message || '服务端已确认今日施肥次数用完，明天再来'};
    // Bounded local business state only; no kps/cookie/headers are persisted.
    const owners = Object.keys(quota.owners);
    while (owners.length > 32) { const old = owners.shift(); if (old !== owner) delete quota.owners[old]; }
    waterExhaustedMemory = quota;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(WATER_EXHAUSTED_KEY,JSON.stringify(quota)); } catch (_) {}
  }
  let waterBusy = false, waterStop = false, waterTimer = null, waterResolve = null;
  // 0.1.54：一次性打印 /watering 响应的字段形状，用来确认服务端是否下发剩余次数/统计。
  let waterShapeLogged = false;
  // 0.1.55：JS 桥日志不可靠时，把响应形状直接拼进面板文本，可从无障碍节点读。
  let waterShapeText = '';
  function waterNote(message) {
    jsLog('[water] ' + message);
    if (waterResult) waterResult.textContent = String(message).slice(0, 600);
  }
  function waterGapMs() {
    return WATER_GAP_MIN + Math.floor(Math.random() * (WATER_GAP_MAX - WATER_GAP_MIN + 1));
  }
  function waterSleep(ms, token) { return businessSleep(ms, token); }
  function waterDraw() {
    if (!waterBtn) return;
    waterBtn.disabled = sharedWriteBusy();
    waterStopBtn.disabled = !waterBusy;
    waterBtn.textContent = waterBusy ? '施肥中…' : '连续施肥';
  }
  async function miniwuaHeaders(ut, token) {
    const step = await businessAwait(invokeBridge('security.miniwua', {text: ut, api: 'watering'},
      v => !!(v && v.output && (v.output['x-umt'] || v.output['x-mini-wua']))), token);
    if (!step.ok) throw protocolFailure('miniwua 失败：' + (step.error || '未知'));
    const out = (step.value && step.value.output) || {};
    const headers = {};
    if (out['x-umt']) headers['x-umt'] = out['x-umt'];
    if (out['x-mini-wua']) headers['x-mini-wua'] = out['x-mini-wua'];
    if (!Object.keys(headers).length) throw protocolFailure('miniwua 未返回请求头');
    return headers;
  }

  // ===== 施肥礼包：POST /task/drawCustomTaskAward（taskType=MULTI_OPEN_GIFT）=====
  // 抓到的一次真实样本：body {kps,appId,requestId,taskType,salt,sign}，
  // 成功响应 data.pointAmount 为本次肥料，data.curTask.times 递增，无可领时不再成功。
  const GIFT_PATH = '/task/drawCustomTaskAward';
  const GIFT_TYPE = 'MULTI_OPEN_GIFT';
  const GIFT_ORDER_KEY = 'qfp_gift_order_v1';
  const GIFT_MAX_SWEEP = 8;
  const GIFT_ORDER_CANDIDATES = [
    ['kps', 'ut', 'appId', 'requestId', 'taskType'],
    ['kps', 'ut', 'appId', 'taskType', 'requestId'],
    ['kps', 'ut', 'appId', 'taskType'],
  ];
  let giftBusy = false, giftMemoryOrder = null, giftClaimed = 0;
  function giftOrderRead() {
    if (Number.isSafeInteger(giftMemoryOrder)) return giftMemoryOrder;
    try {
      if (typeof localStorage === 'undefined') return null;
      const v = parseInt(localStorage.getItem(GIFT_ORDER_KEY), 10);
      return Number.isSafeInteger(v) && v >= 0 && v < GIFT_ORDER_CANDIDATES.length ? v : null;
    } catch (_) { return null; }
  }
  function giftOrderWrite(index) {
    giftMemoryOrder = index;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(GIFT_ORDER_KEY, String(index)); } catch (_) {}
  }
  function giftNote(message) {
    jsLog('[gift] ' + message);
    if (giftResult) giftResult.textContent = String(message).slice(0, 600);
    drawGift();
  }
  function drawGift() {
    if (!giftBtn) return;
    giftBtn.disabled = sharedWriteBusy() || !protocolContext({...cred});
    if (tmrBtn) tmrBtn.disabled = giftBtn.disabled || tomorrowAlreadyClaimed();
    giftBtn.textContent = giftBusy ? '领取中…' : '领取施肥礼包';
  }
  function giftSleep(ms, token) { return businessSleep(ms, token); }
  async function giftOnce(c, orderIndex, taskType, token) {
    const utStep = await businessAwait(invokeBridge('biz.ucparams', {params: 'ut'}, v => readUt(v) !== null), token);
    const rawUt = utStep.ok ? readUt(utStep.value) : null;
    if (!rawUt) throw protocolFailure('原生桥未取得 ut');
    const ut = decodeUt(rawUt);
    const unsigned = {kps: c.kps, appId: c.appId, requestId: protocolUuid(),
      taskType: taskType || GIFT_TYPE};
    const signText = GIFT_ORDER_CANDIDATES[orderIndex].map(f => f === 'ut' ? ut : unsigned[f]).join('');
    const signStep = await businessAwait(invokeBridge('spam.sign', {text: signText, salt: SELF_CHECK_SALT}, v => readSign(v) !== null), token);
    const signature = signStep.ok ? readSign(signStep.value) : null;
    if (!signature) throw protocolFailure('原生桥签名失败');
    if (!protocolContext(c)) throw protocolFailure('页面或账号已变化');
    return protocolRequest(GIFT_PATH, c, {...unsigned, salt: SELF_CHECK_SALT, sign: signature}, null, token);
  }
  // 第一次使用时探测签名串字段顺序：SIGN 类拒绝就换下一个候选，成功即写死复用。
  async function giftEnsure(c, taskType = GIFT_TYPE, token) {
    const cached = giftOrderRead();
    const candidates = cached === null ? [0, 1, 2] :
      [cached, ...[0, 1, 2].filter(i => i !== cached)];
    let lastCode = '';
    for (const i of candidates) {
      const res = await giftOnce(c, i, taskType, token);
      // The probe is a real claim: caller MUST consume its response instead of sending another claim.
      if (protocolOK(res)) { giftOrderWrite(i); return {order: i, res}; }
      lastCode = protocolCode(res);
      if (!signatureRejected(lastCode)) throw mutationFailure(res);
      businessCheck(token, c);
      if (i === cached) {
        giftMemoryOrder = null;
        try { if (typeof localStorage !== 'undefined') localStorage.removeItem(GIFT_ORDER_KEY); } catch (_) {}
      }
      if (i !== candidates[candidates.length - 1]) await giftSleep(500 + Math.floor(Math.random() * 700), token);
    }
    throw protocolFailure('三种签名顺序都被拒（' + lastCode + '）');
  }
  // 循环领取：一直领到服务端不再给（pointAmount 缺失或 0），单次最多 cap 个。
  async function giftSweep(c, cap, token) {
    const limit = Number.isSafeInteger(cap) ? Math.max(1, cap) : GIFT_MAX_SWEEP;
    const ensured = await giftEnsure(c, GIFT_TYPE, token);
    const order = ensured.order;
    let pending = ensured.res;
    let count = 0, points = 0;
    for (let i = 0; i < limit; i++) {
      // The first response is already in flight: account it even if the page just hid.
      // Only a new dispatch needs a live visible owner.
      if (!pending) businessCheck(token, c);
      if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
      const res = pending || await giftOnce(c, order, GIFT_TYPE, token);
      if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
      pending = null;
      if (!protocolOK(res)) throw mutationFailure(res);
      const amount = num(res.data && res.data.pointAmount);
      if (!(amount > 0)) break;
      count += 1; points += amount;
      giftClaimed += amount;
      gainAdd(amount, '施肥礼包');
      if (businessCancelled(token)) break;
      businessCheck(token, c);
      if (i < limit - 1) await giftSleep(1200 + Math.floor(Math.random() * 1500), token);
    }
    return {count, points};
  }
  // 明日礼包：与拆包同一个 /task/drawCustomTaskAward，只是 taskType=TOMORROW_GIFT（抓包实证）。
  async function claimTomorrowGiftBody(c, token) {
    c = c ? bindBusiness(c, token) : await businessCredentials('tomorrow', token);
    if (!protocolContext(c)) throw protocolFailure('页面或账号已变化；明日礼包未提交');
    const before = await businessAwait(protocolRequest('/home', c, null, null, token), token);
    businessCheck(token, c);
    const home = before?.data?.homeData ?? before?.data;
    if (!protocolOK(before) || !home?.gameInfo || typeof home.activityData?.tomorrowGift?.todayReceived !== 'boolean')
      throw protocolFailure('明日礼包领取状态未确认；未提交');
    accept('/home', before, c);
    if (tomorrowAlreadyClaimed() || writeReceipt(c, 'tomorrow') === 'confirmed') {
      tomorrowClaimProof = {day:localDay(),owner:refreshOwner(c)};
      state.tmrReceived = true; state.tmrReceivedDay = localDay(); drawGift(); return 0;
    }
    let ensured;
    try {
      ensured = await giftEnsure(c, 'TOMORROW_GIFT', token);
    } catch (error) {
      // A refusal is not proof of a receipt. One GET can update the UI, never retry the claim.
      if (sameCredential(c) && !document.hidden) {
        try {
          const after = await protocolRequest('/home', c, null, null, token);
          if (protocolOK(after)) accept('/home', after, c);
        } catch (_) {}
      }
      throw error;
    }
    const res = ensured.res;
    if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
    if (!protocolOK(res)) throw mutationFailure(res);
    const amount = num(res.data && res.data.pointAmount);
    gainAdd(amount, '明日礼包');
    tomorrowClaimProof = {day:localDay(),owner:refreshOwner(c)};
    state.tmrReceived = true; state.tmrReceivedDay = localDay();
    state.tmrAmount = amount > 0 ? amount : state.tmrAmount;
    if (text) draw();
    return amount || 0;
  }
  async function runGiftBody(token) {
    cancelEntryPilot();
    giftBusy = true; drawGift();
    try {
      const c = await businessCredentials('gift', token);
      if (!protocolContext(c)) throw protocolFailure('页面、账号参数或原生桥未就绪；未开始');
      const home = await businessAwait(protocolRequest('/home', c, null, null, token), token);
      businessCheck(token, c);
      if (!protocolOK(home)) throw protocolFailure('当前账号首页回查失败；未领取');
      accept('/home', home, c);
      const out = await giftSweep(c, GIFT_MAX_SWEEP, token);
      giftNote(out.count > 0
        ? '领取 ' + out.count + ' 个礼包，共 +' + out.points + ' 肥料'
        : '当前没有可领的施肥礼包（服务端未返回奖励）');
    } catch (error) {
      businessFault(token, error);
      giftNote('领取失败：' + (error.qfpMessage || '网络或桥异常'));
    } finally { giftBusy = false; drawGift(); if (text) draw(); }
  }

  // ===== 全自动：签到 → 协议任务 → 施肥（含礼包），多轮循环，只需保持页面在前台 =====
  const PILOT_ROUNDS = 3;
  const PILOT_GAP_MIN = 60000, PILOT_GAP_MAX = 80000;
  const PILOT_HEARTBEAT_MS = 15000;
  const PILOT_HIDDEN_WAIT_MS = 2000;
  // 0.1.73: user chooses automatic-on-entry or manual one-click. New installs/defaults are manual.
  const ENTRY_AUTO_ENABLED_KEY = 'qfp_entry_auto_enabled_v1';
  let entryAutoEnabled = (() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem(ENTRY_AUTO_ENABLED_KEY) === '1'; }
    catch (_) { return false; }
  })();
  let entryPilotReady = false, entryAutoEnabledAt = 0;
  const ENTRY_PILOT_DELAY_MS = 8000;
  const ENTRY_BRIDGE_WAIT_MS = 30000;
  const ENTRY_RELOAD_KEY = 'qfp_entry_reload_once_v1';
  const ENTRY_RELOAD_HASH = 'qfp-entry-reload';
  let entryPilotInitialized = false, entryPilotPending = false, entryPilotStarted = false;
  let entryPilotCancelled = false, entryPilotTimer = null, entryPilotDue = 0;
  let pilotPreparing = false, pilotStartCancelEpoch = 0;
  function entryActionBusy() {
    return !!businessRoot;
  }
  function drawEntryMode() {
    if (!entryModeBtn) return;
    entryModeBtn.textContent = '进农场自动：' + (entryAutoEnabled ? '开' : '关') + ' · v0.1.167';
    if (typeof entryModeBtn.setAttribute === 'function') entryModeBtn.setAttribute('aria-pressed', String(entryAutoEnabled));
  }
  function beginEntryCountdown(delay = ENTRY_PILOT_DELAY_MS) {
    if (!entryAutoEnabled || !entryPilotReady || entryActionBusy() || !isFarm()) return;
    entryPilotPending = true; entryPilotCancelled = false; entryPilotStarted = false;
    if (pilotResult) pilotResult.textContent = document.hidden
      ? '自动模式：等农场回到前台，8秒后执行全自动（不自动施肥）。'
      : '自动模式：8秒后执行全自动；可点停止或关闭开关取消（不自动施肥）。';
    drawPilot(); armEntryPilot(delay);
  }
  function setEntryAutoEnabled(on) {
    const changed = entryAutoEnabled !== !!on;
    entryAutoEnabled = !!on;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(ENTRY_AUTO_ENABLED_KEY, entryAutoEnabled ? '1' : '0'); } catch (_) {}
    drawEntryMode();
    if (!entryAutoEnabled) {
      cancelEntryPilot();
      // This controls future auto starts only; active work remains under the existing Stop button.
      if (!entryActionBusy() && !farmRefreshPending && pilotResult)
        pilotResult.textContent = '手动模式：点击“全自动”一键执行（不自动施肥）。';
      return;
    }
    if (!changed) return;
    entryAutoEnabledAt = Date.now();
    if (entryActionBusy() || farmRefreshPending) return;
    entryPilotCancelled = false; entryPilotStarted = false;
    if (entryPilotReady) beginEntryCountdown();
  }
  function validEntryReloadAt(at) {
    return Number.isFinite(at) && Date.now() >= at && Date.now() - at <= PILOT_REFRESH_TTL;
  }
  function consumeEntryReload() {
    let marker = null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        const stored = JSON.parse(sessionStorage.getItem(ENTRY_RELOAD_KEY) || 'null');
        sessionStorage.removeItem(ENTRY_RELOAD_KEY);
        if (stored && validEntryReloadAt(stored.at)) marker = stored;
      }
    } catch (_) {}
    // Fragment fallback is local to this WebView and is not sent to the farm server.
    try {
      const u = new URL(location.href), fields = u.hash.slice(1).split('&');
      const keep = [];
      let removed = false;
      for (const field of fields) {
        if (field.startsWith(ENTRY_RELOAD_HASH + '=')) {
          removed = true;
          const at = Number(field.slice(ENTRY_RELOAD_HASH.length + 1));
          if (!marker && validEntryReloadAt(at)) marker = {at, owner: null};
        } else if (field) keep.push(field);
      }
      if (removed) { u.hash = keep.length ? '#' + keep.join('&') : ''; history.replaceState(null, '', u.href); }
    } catch (_) {}
    return marker;
  }
  function markEntryReload(c) {
    const marker = {at: Date.now(), owner: refreshOwner(c)};
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(ENTRY_RELOAD_KEY, JSON.stringify(marker)); } catch (_) {}
    try {
      const u = new URL(location.href);
      const fields = u.hash.slice(1).split('&').filter(f => f && !f.startsWith(ENTRY_RELOAD_HASH + '='));
      fields.push(ENTRY_RELOAD_HASH + '=' + marker.at);
      u.hash = '#' + fields.join('&'); history.replaceState(null, '', u.href);
    } catch (_) {}
  }
  function cancelEntryPilot() {
    if (entryPilotTimer !== null) { clearTimeout(entryPilotTimer); entryPilotTimer = null; }
    entryPilotPending = false; entryPilotCancelled = true;
    if (pilotStopBtn) drawPilot();
  }
  function armEntryPilot(delay = ENTRY_PILOT_DELAY_MS) {
    if (!entryAutoEnabled || !entryPilotPending || entryPilotStarted || entryPilotCancelled) return;
    if (entryPilotTimer !== null) { clearTimeout(entryPilotTimer); entryPilotTimer = null; }
    if (!isFarm()) { cancelEntryPilot(); return; }
    if (document.hidden) return;
    entryPilotDue = Date.now() + Math.max(0, delay);
    entryPilotTimer = setTimeout(entryPilotTick, Math.max(0, delay));
  }
  async function entryPilotTick() {
    entryPilotTimer = null;
    if (!entryAutoEnabled || !entryPilotPending || entryPilotStarted || entryPilotCancelled) return;
    if (!isFarm()) { cancelEntryPilot(); return; }
    if (document.hidden) return;
    if (!bridgeApi() || typeof fetchOriginal !== 'function') {
      if (Date.now() - entryPilotDue < ENTRY_BRIDGE_WAIT_MS) {
        entryPilotTimer = setTimeout(entryPilotTick, 1000);
        return;
      }
      cancelEntryPilot();
      if (pilotResult) pilotResult.textContent = '自动执行未开始：原生桥未就绪；可稍后手动点击全自动。';
      return;
    }
    if (entryActionBusy()) {
      cancelEntryPilot(); return;
    }
    entryPilotStarted = true; entryPilotPending = false;
    jsLog('[entry-auto] 注入后8秒已到，自动开始全自动（不施肥）');
    await runPilot();
  }
  async function initializeEntryPilot() {
    if (entryPilotInitialized) return;
    entryPilotInitialized = true;
    const mountedAt = Date.now(), marker = consumeEntryReload();
    const restored = await restorePilotFinish();
    entryPilotReady = true; drawEntryMode();
    if (entryPilotCancelled || entryPilotStarted) return;
    // The completion reload restores its summary only; it must not start another 8-second loop.
    if (restored || (marker && (!marker.owner || !nativeVerified || marker.owner === refreshOwner(cred)))) {
      cancelEntryPilot();
      jsLog('[entry-auto] 本次为全自动结束后的刷新，跳过重复自动执行');
      return;
    }
    if (!isFarm()) { cancelEntryPilot(); return; }
    if (!entryAutoEnabled) {
      if (pilotResult) pilotResult.textContent = '手动模式：点击“全自动”一键执行（不自动施肥）。';
      drawPilot(); return;
    }
    beginEntryCountdown(Math.max(0, (entryAutoEnabledAt || mountedAt) + ENTRY_PILOT_DELAY_MS - Date.now()));
  }
  function entryPilotVisibilityChanged() {
    if (!entryAutoEnabled || !entryPilotPending || entryPilotCancelled || entryPilotStarted) return;
    if (document.hidden) {
      if (entryPilotTimer !== null) { clearTimeout(entryPilotTimer); entryPilotTimer = null; }
    } else {
      if (pilotResult) pilotResult.textContent = '农场回到前台，8秒后自动执行全自动；可点停止取消（不自动施肥）。';
      armEntryPilot();
    }
  }

  let pilotBusy = false, pilotStopRequested = false, pilotTimer = null, pilotTimerResolve = null;
  let pilotHeartbeat = null, pilotRound = 0, pilotStartedAt = 0;
  let pilotLogText = '';
  function pilotNote(message) {
    jsLog('[pilot] ' + message);
    const line = String(message);
    pilotLogText = (pilotLogText ? pilotLogText + '\n' : '') + line;
    if (pilotLogText.length > 12000) pilotLogText = pilotLogText.slice(-12000);
    if (pilotResult) pilotResult.textContent = line.slice(0, 700);
    drawPilot();
  }
  function drawPilot() {
    drawEntryMode();
    if (!pilotBtn) return;
    pilotBtn.disabled = sharedWriteBusy() || !protocolContext({...cred});
    pilotStopBtn.disabled = !pilotBusy && !pilotPreparing && !entryPilotPending;
    pilotBtn.textContent = pilotBusy ? '全自动进行中…' : '全自动（签到→礼包→广告→游戏→App）';
  }
  function stopPilot() {
    const pendingEntry = entryPilotPending;
    const token = businessStages.pilot || farmRefreshPending?.operation;
    cancelBusiness(token); cancelFarmRefresh();
    cancelEntryPilot(); pilotStartCancelEpoch += 1;
    pilotStopRequested = true;
    if (pendingEntry && !pilotBusy && !pilotPreparing) {
      pilotNote('已取消进入农场后的自动执行；需要时可手动点击全自动。');
      return;
    }
    try { if (token && businessStages.auto === token) stopAuto(); } catch (_) {}
    try { if (token && businessStages.all === token) stopAll(); } catch (_) {}
    try { if (token && businessStages.water === token) stopWatering(); } catch (_) {}
    pilotNote('正在停止全自动…当前步骤结束后不再继续。');
    if (pilotTimer !== null) { clearTimeout(pilotTimer); pilotTimer = null; }
    if (pilotTimerResolve) { const resume = pilotTimerResolve; pilotTimerResolve = null; resume(); }
  }
  function pilotWait(ms, token) { return businessSleep(ms, token); }
  // 页面被切走时不做提交（提交要求 visible），但不退出，等回来继续。
  async function pilotAwaitVisible(token) {
    while (document.hidden && !businessCancelled(token)) await pilotWait(PILOT_HIDDEN_WAIT_MS, token);
    businessAlive(token);
    return !document.hidden;
  }
  // 防冻结心跳：定时刷新文案，制造一次 DOM 变更，让页面不被判为空闲。
  function pilotBeat() {
    if (!pilotBusy || !pilotResult) return;
    const mins = Math.floor((Date.now() - pilotStartedAt) / 60000);
    const base = String(pilotResult.textContent || '').split('｜运行')[0];
    pilotResult.textContent = (base + '｜运行 ' + mins + ' 分钟 · 保持前台').slice(0, 700);
  }
  // 与按钮同构的签到触发，供全自动流程复用；返回是否真的点了。
  function triggerSign(token) {
    return withBusiness('sign-dom', token, async ctx => {
      businessAlive(ctx);
      if (!isFarm() || document.hidden || sharedAccountCooling()) return false;
      if (cred.nativeUid && signAlreadyPosted(cred)) return false; // Never click after any native-account protocol POST.
      expireSign(); draw();
      const item = today(), day = item?.querySelector('.sign-in-day');
      if (signStatus !== 'available' || signAttempt || !day || !item.classList.contains('start') ||
          day.textContent.trim() !== '可领取' || !visible(day)) return false;
      const id = ++signAttemptSequence;
      signAttempt = {id, triggerAccepted: false}; signStatus = 'pending';
      signNote = '已触发原页面签到，等待可验证回查。';
      const settled = new Promise(resolve => { signAttempt.finish = resolve; });
      waitForSignCheck(id); draw();
      businessAlive(ctx);
      try { day.click(); }
      catch (_) { failSign('原页面签到控件触发异常，未确认结果。'); }
      draw();
      const outcome = await businessAwait(settled, ctx);
      if (outcome !== 'confirmed') {
        const error = protocolFailure(outcome === 'unknown' ? '原页面签到结果未知；不再点击' : '原页面签到失败；编排终止');
        error.qfpUnknown = outcome === 'unknown'; throw error;
      }
      return true;
    }, false).catch(error => { if (!error.qfpCancelled) jsLog('[sign] ' + faultReason(error)); return false; });
  }
  function sharedAccountCooling() {
    if (!cred.nativeUid) return false;
    try { return taskGuardRead(cred).cooldownUntil > Date.now(); } catch (_) { return true; }
  }
  // 0.1.70: only automatic phases count; available manual watering never keeps pilot alive.
  async function pilotNothingLeft(c, token) {
    try {
      if (!protocolContext(c)) return null;
      const [listRes, homeRes, signRes] = await Promise.all([
        protocolRequest(TASK_PATH, c, null, null, token), protocolRequest('/home', c, null, null, token), protocolRequest('/task/querySignIn', c, null, null, token),
      ]);
      if (!protocolContext(c) || !protocolOK(listRes) || !protocolOK(homeRes) || !protocolOK(signRes)) return null;
      const rows = readTasks(listRes.data.values);
      const home = homeRes.data.homeData ?? homeRes.data;
      if (!rows || !home || !home.gameInfo || typeof signRes.data.todayCompleted !== 'boolean') return null;
      accept('/home', homeRes, c); accept(TASK_PATH, listRes, c);
      state.signPulled = signRes.data.todayCompleted;
      if (!state.signPulled) return false;
      if (signStatus !== 'confirmed') { signStatus = 'confirmed'; signNote = ''; }
      const tomorrow = home.activityData?.tomorrowGift;
      if (typeof tomorrow?.todayReceived !== 'boolean') return null;
      if (!tomorrow.todayReceived) return false;
      for (const task of rows) {
        if (!taskSelected(task)) continue;
        if (protocolType(task) !== null) return false;
        if (task.event === 'quark_motivational_video') {
          const exhausted = task.dayTarget > 0 && task.dayProgress !== null && task.dayProgress >= task.dayTarget;
          if (!exhausted && task.state !== 2 && task.state !== 7) return null;
        } else if (['baba_3rd_trigger_event', 'baba_click_event'].includes(task.event) && task.state !== 2) {
          return null; // Unsupported/unknown/pending state is not proof of completion.
        }
      }
      return true;
    } catch (_) { return null; }
  }

  // A real reload is required to update the site's React page, not just the assistant's own state.
  const PILOT_FINISH_KEY = 'qfp_pilot_finish_v1';
  const PILOT_REFRESH_TTL = 120000;
  let farmRefreshPending = null, farmRefreshTimer = null, pilotRunEpoch = 0;
  function refreshOwner(c) {
    return c.nativeUid ? 'uid:' + c.nativeUid : 'kps#:' + fingerprint(c.kps);
  }
  function cancelFarmRefresh() {
    if (farmRefreshTimer !== null) { clearTimeout(farmRefreshTimer); farmRefreshTimer = null; }
    farmRefreshPending = null;
  }
  function resumeFarmRefresh() {
    if (!farmRefreshPending || farmRefreshTimer !== null || document.hidden) return;
    farmRefreshTimer = setTimeout(() => {
      farmRefreshTimer = null;
      void refreshFarmPage();
    }, 1000);
  }
  function scheduleFarmRefresh(c, token) {
    cancelFarmRefresh();
    if (token?.fault || token?.cancelled) return;
    farmRefreshPending = {owner: refreshOwner(c), epoch: pilotRunEpoch, at: Date.now(), operation: token};
    resumeFarmRefresh();
  }
  async function refreshFarmPage() {
    const pending = farmRefreshPending;
    if (!pending || document.hidden) return; // Resume once when this page becomes visible again.
    if (pending.operation?.fault || pending.operation?.cancelled) { cancelFarmRefresh(); return; }
    if (!isFarm() || Date.now() - pending.at > PILOT_REFRESH_TTL || pending.epoch !== pilotRunEpoch ||
        entryActionBusy() || pending.operation?.fault || pending.operation?.cancelled) { cancelFarmRefresh(); return; }
    try {
      const c = await refreshCredentials('pilot-page-refresh', true);
      if (farmRefreshPending !== pending) return;
      if (document.hidden) return;
      if (!isFarm() || refreshOwner(c) !== pending.owner || pending.epoch !== pilotRunEpoch ||
          entryActionBusy() || pending.operation?.fault || pending.operation?.cancelled) { cancelFarmRefresh(); return; }
      if (typeof location.reload !== 'function') { cancelFarmRefresh(); return; }
      // One-shot result transfer: never stores kps and never restarts automatic work after reload.
      const saved = {owner: pending.owner, at: Date.now(), result: String(pilotResult?.textContent || '').slice(0, 2000),
        open: !!box && !box.hidden, keep: !!keepOn};
      try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PILOT_FINISH_KEY, JSON.stringify(saved)); } catch (_) {}
      markEntryReload(c);
      cancelFarmRefresh();
      location.reload();
    } catch (error) {
      cancelFarmRefresh();
      if (pilotResult) pilotResult.textContent += '\n主页自动刷新未执行：' + (error.qfpMessage || '读取失败');
    }
  }
  async function restorePilotFinish() {
    let saved;
    try {
      if (typeof sessionStorage === 'undefined') return false;
      saved = JSON.parse(sessionStorage.getItem(PILOT_FINISH_KEY) || 'null');
      sessionStorage.removeItem(PILOT_FINISH_KEY);
    } catch (_) { return false; }
    if (!saved || typeof saved.result !== 'string' || !Number.isFinite(saved.at) ||
        Date.now() - saved.at > PILOT_REFRESH_TTL || Date.now() < saved.at) return false;
    try {
      const c = await refreshCredentials('restore-pilot-result', true);
      if (refreshOwner(c) !== saved.owner || !isFarm() || pilotBusy || pilotPreparing) return false;
      applyKeep(saved.keep);
      if (box) box.hidden = !saved.open;
      if (pilotResult) pilotResult.textContent = saved.result;
      if (saved.open) await pullNow('reloaded-home'); // Fresh overlay status; no business POST.
      return true;
    } catch (_) { return false; }
  }
  async function runPilotBody(token) {
    cancelEntryPilot();
    const startEpoch = pilotStartCancelEpoch;
    let c;
    pilotPreparing = true; drawPilot();
    cancelFarmRefresh();
    try {
      c = await businessCredentials('pilot', token);
      if (startEpoch !== pilotStartCancelEpoch) { pilotNote('全自动启动已取消；未提交任务。'); return; }
      // Auto-entry does not rely on a prior click opening the panel to load tomorrow-gift state.
      const home = await businessAwait(protocolRequest('/home', c, null, null, token), token);
      if (startEpoch !== pilotStartCancelEpoch) { pilotNote('全自动启动已取消；未提交任务。'); return; }
      if (!protocolOK(home) || !(home.data.homeData ?? home.data).gameInfo)
        throw protocolFailure('全自动启动首页回查未成功；未提交任务');
      accept('/home', home, c);
    }
    catch (e) {
      businessFault(token, e);
      pilotNote(e.qfpCancelled ? '全自动启动已取消；未提交任务。' : e.qfpMessage); return;
    }
    finally { pilotPreparing = false; drawPilot(); }
    if (startEpoch !== pilotStartCancelEpoch) { pilotNote('全自动启动已取消；未提交任务。'); return; }
    if (pilotBusy) return;
    if (!protocolContext({...cred})) { pilotNote('页面、账号参数或原生桥未就绪；未开始。'); return; }
    pilotRunEpoch += 1;
    pilotBusy = true; pilotStopRequested = false; pilotRound = 0; pilotStartedAt = Date.now();
    const keepAtStart = keepOn;
    let allDone = false, finishedNormally = false;
    if (!keepOn) applyKeep(1);   // 全自动期间不能熄屏，自动开；结束后按结果恢复
    if (typeof setInterval === 'function') pilotHeartbeat = setInterval(pilotBeat, PILOT_HEARTBEAT_MS);
    drawPilot();
    const log = [];
    try {
      for (let round = 1; round <= PILOT_ROUNDS; round++) {
        if (pilotStopRequested) break;
        if (!await pilotAwaitVisible(token)) break;

        if (round > 1) {
          const left = await pilotNothingLeft(c, token);
          businessCheck(token, c, false);
          if (left === null) throw protocolFailure('当日完成状态回查未知；全自动停止');
          if (pilotStopRequested) break;
          if (left === true) {
            allDone = true;
            log.push('第 ' + round + ' 轮：检测到当日任务已全部完成，跳过剩余轮');
            pilotNote('第 ' + round + ' 轮｜检测到当日任务已全部完成，提前收工');
            break;
          }
        }

        pilotRound = round;
        pilotNote('第 ' + round + ' 轮｜1/6 签到');
        let signed = false;
        businessCheck(token, c);
        signed = await runSignProto(token);
        businessCheck(token, c, false);
        if (!signed) throw protocolFailure('签到未成功；全自动终止，不点击原页面兜底');
        log.push('签到：' + (signed ? '已触发' : '跳过'));
        await pilotWait(3000, token);
        if (pilotStopRequested) break;

        if (!await pilotAwaitVisible(token)) break;
        pilotNote('第 ' + round + ' 轮｜2/6 明日礼包');
        if (state.tmrReceived === false && !token.stoppedKinds.has('tomorrow')) {
          try {
            const a = await claimTomorrowGift(c, token);
            log.push('明日礼包：' + (a > 0 ? '+' + a : '无可领'));
          } catch (e) {
            if (e.qfpQuota && !e.qfpUnknown && !e.qfpRisk) {
              token.stoppedKinds.add('tomorrow');
              log.push('明日礼包：本业务无可领，未标为已领；本次编排不重复请求。');
            } else { businessFault(token, e); throw e; }
          }
        } else if (token.stoppedKinds.has('tomorrow')) {
          log.push('明日礼包：本次编排已结束此业务，不重复请求。');
        } else if (state.tmrReceived === true) {
          log.push('明日礼包：今日已领');
        } else throw protocolFailure('明日礼包状态未知；全自动终止');
        businessCheck(token, c, false);
        if (pilotStopRequested) break;

        if (!await pilotAwaitVisible(token)) break;
        pilotNote('第 ' + round + ' 轮｜3/6 广告/视频');
        await runAuto(token);
        businessCheck(token, c, false);
        log.push('广告：' + String(autoResult ? autoResult.textContent : '').replace(/\n/g, ' ').slice(0, 60));
        if (pilotStopRequested) break;

        if (!await pilotAwaitVisible(token)) break;
        pilotNote('第 ' + round + ' 轮｜4/6 游戏任务');
        await runAll('game', token);
        businessCheck(token, c, false);
        log.push('游戏：' + String(allResult ? allResult.textContent : '').replace(/\n/g, ' ').slice(0, 60));
        if (pilotStopRequested) break;

        if (!await pilotAwaitVisible(token)) break;
        pilotNote('第 ' + round + ' 轮｜5/6 去App任务');
        await runAll('app', token);
        businessCheck(token, c, false);
        log.push('去App：' + String(allResult ? allResult.textContent : '').replace(/\n/g, ' ').slice(0, 60));
        if (pilotStopRequested) break;

        if (!await pilotAwaitVisible(token)) break;
        // 0.1.65：全自动不再自动施肥（施肥次数是跨平台合计，交给用户手动决定）。
        pilotNote('第 ' + round + ' 轮｜6/6 施肥（全自动跳过）');
        log.push('施肥：全自动已跳过');
        if (pilotStopRequested) break;

        if (round < PILOT_ROUNDS) {
          const gap = PILOT_GAP_MIN + Math.floor(Math.random() * (PILOT_GAP_MAX - PILOT_GAP_MIN + 1));
          pilotNote('第 ' + round + ' 轮完成｜' + Math.round(gap / 1000) + ' 秒后进入下一轮（可停）');
          await pilotWait(gap, token);
        }
      }
      pilotNote((pilotStopRequested ? '全自动已停止' : allDone ? '全自动结束（当日任务已全部完成，提前收工）' : '全自动结束') +
        '：完成 ' + pilotRound + ' 轮\n' + log.join('\n'));
      finishedNormally = !pilotStopRequested && !businessCancelled(token) && !token.fault;
    } catch (error) {
      businessFault(token, error);
      pilotNote('全自动中止：' + (error && (error.qfpMessage || error.message) ? (error.qfpMessage || error.message) : '网络或桥异常') +
        '\n已完成 ' + pilotRound + ' 轮\n' + log.join('\n'));
    } finally {
      pilotBusy = false;
      if (pilotHeartbeat !== null && typeof clearInterval === 'function') { clearInterval(pilotHeartbeat); pilotHeartbeat = null; }
      applyKeep(allDone ? 0 : keepAtStart);   // 全部完成一定关；中途停止/异常恢复进入时状态
      drawPilot(); if (text) draw();
      if (finishedNormally && !token.fault && !businessCancelled(token)) scheduleFarmRefresh(c, token);
    }
  }

  async function runWateringBody(token) {
    cancelEntryPilot();
    let c;
    try { c = await businessCredentials('water', token); }
    catch (e) { businessFault(token, e); waterNote(e.qfpMessage); return; }
    if (!protocolContext(c)) { waterNote('页面、账号参数或原生桥未就绪；未开始。'); return; }
    if (waterQuotaExhausted(c)) {
      state.waterLeft = 0; state.waterLeftEstimated = false;
      waterNote('停止：' + waterExhaustedMessage(c) + '；WateringTimeLimitError（当前账号今日剩余 0 次，未提交）');
      if (text) draw();
      return;
    }
    let want = parseInt(waterInput.value, 10);
    if (!Number.isFinite(want)) want = 1;
    want = Math.max(1, Math.min(WATER_MAX, want));
    waterInput.value = String(want);
    waterBusy = true; waterStop = false;
    let done = 0, spent = 0;
    waterDraw();
    try {
      const home = await businessAwait(protocolRequest('/home', c, null, null, token), token);
      businessCheck(token, c);
      if (!protocolOK(home)) throw protocolFailure('前置查询失败；未开始');
      accept('/home', home, c);
      const acc = home.data.gameInfo && home.data.gameInfo.accountInfo;
      const balance = num(acc && acc.happyPoint);
      const cost = num(acc && acc.wateringCost) || 600;
      if (balance === null) throw protocolFailure('读不到余额；未开始');
      const affordable = Math.floor(balance / cost);
      const left = num(acc && acc.wateringLeftTimes);
      if (left === 0) {
        state.waterLeft = 0;
        throw protocolFailure('账号今日剩余施肥次数为 0；不再提交（可能触多平台合计上限 ' + WATER_DAILY_CAP + '，也可能是该账号未种树或刚切号）');
      }
      const byLeft = left === null ? Infinity : left;
      const target = Math.min(want, affordable, byLeft);
      if (target <= 0) throw protocolFailure('肥料不足（余额 ' + balance + '，单次 ' + cost + '）');
      waterNote('计划 ' + target + ' 次（余额 ' + balance + '，单次 ' + cost + '，可用 ' + affordable + ' 次' +
        (left === null ? '' : '，今日剩余 ' + left + ' 次／已用 ' + Math.max(0, WATER_DAILY_CAP - left) + '（多平台合计上限 ' + WATER_DAILY_CAP + '）') + '）');
      for (let i = 0; i < target; i++) {
        if (waterStop) break;
        if (!protocolContext(c)) throw protocolFailure('页面或账号已变化；停止');
        const utStep = await businessAwait(invokeBridge('biz.ucparams', {params: 'ut'}, v => readUt(v) !== null), token);
        const rawUt = utStep.ok ? readUt(utStep.value) : null;
        if (!rawUt) throw protocolFailure('原生桥未取得 ut；停止');
        const extra = await miniwuaHeaders(decodeUt(rawUt), token);
        if (waterStop || waterQuotaExhausted(c)) { waterStop = true; break; }
        const body = {appId: c.appId, kps: c.kps, requestId: protocolUuid(), waterTimes: 1};
        const result = await protocolRequest('/watering', c, body, extra, token);
        if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
        if (!protocolOK(result)) {
          const code = protocolCode(result);
          const message = waterServerMessage(result);
          const dk = o => o && typeof o === 'object' ? Object.keys(o).slice(0, 30).join(',') : '';
          waterShapeText = 'code=' + code + ' | message=' + message.slice(0, 200) +
            ' | dataKeys=' + dk(result && result.data);
          jsLog('[water] fail ' + waterShapeText);
          if (WATER_RETRY_RE.test(code)) {
            throw protocolFailure('服务端限流或超时（' + code + '），本次不计入触顶；稍后重试');
          }
          if (WATER_TIME_LIMIT_RE.test(code)) {
            confirmWaterExhausted(c,message);
            throw protocolFailure('今日施肥次数已用完，停止；' + code + (message ? '：' + message : ''));
          }
          if (WATER_TIME_OVER_RE.test(code) || WATER_CAP_RE.test(code) || WATER_CAP_RE.test(message)) {
            state.waterLeft = 0; state.waterLeftEstimated = false;
            const head = WATER_TIME_OVER_RE.test(code)
              ? '今日剩余可施肥次数不足（本次请求超过剩余），视同触顶'
              : '今日施肥已达多平台合计上限 ' + WATER_DAILY_CAP + ' 次';
            throw protocolFailure(head + '，停止；' + code);
          }
          throw mutationFailure(result);
        }
        const d = result.data || {};
        if (!waterShapeLogged) {
          waterShapeLogged = true;
          const kk = o => o && typeof o === 'object' ? Object.keys(o).slice(0, 30).join(',') : '';
          waterShapeText = 'data=' + kk(d) + ' | statistics=' + kk(d.statistics) +
            ' | dailyAppWateringCount=' + JSON.stringify(d.statistics && d.statistics.dailyAppWateringCount) +
            ' | leftHappyPoint=' + JSON.stringify(d.leftHappyPoint) +
            ' | currentCost=' + JSON.stringify(d.currentCost);
          jsLog('[water] shape ' + waterShapeText);
        }
        state.balance = num(d.leftHappyPoint) !== null ? num(d.leftHappyPoint) : state.balance;
        state.lastCost = num(d.currentCost);
        state.progress = percent(d.currentStage) || state.progress;
        state.todayWatered = num(d.statistics && d.statistics.dailyAppWateringCount) !== null
          ? num(d.statistics.dailyAppWateringCount) : state.todayWatered;
        done += 1;
        if (state.waterLeft !== null) {
          state.waterLeft = Math.max(0, state.waterLeft - 1);
          state.waterLeftEstimated = true;
        }
        spent += num(d.currentCost) || cost;
        waterNote('已施肥 ' + done + '/' + target + ' · 余额 ' + (state.balance === null ? '—' : state.balance) +
          ' · 进度 ' + (state.progress || '—'));
        if (text) draw();
        if (businessCancelled(token)) { waterStop = true; break; }
        businessCheck(token, c);
        if (i < target - 1 && !waterStop) await waterSleep(waterGapMs(), token);
      }
      waterNote((waterStop ? '已停止' : '完成') + '：施肥 ' + done + ' 次，共消耗 ' + spent +
        (state.balance === null ? '' : '，余额 ' + state.balance) +
        (waterShapeText ? '\n[shape] ' + waterShapeText : ''));
    } catch (error) {
      businessFault(token, error);
      waterNote('停止：' + (error && error.qfpMessage ? error.qfpMessage : '网络或桥异常') +
        '（已施肥 ' + done + ' 次，消耗 ' + spent + '）' +
        (waterShapeText ? '\n[shape] ' + waterShapeText : ''));
    } finally {
      // Only GET; cannot cause another watering or silently retry a rejected POST.
      if (sameCredential(c) && isFarm() && !document.hidden) {
        try {
          const after = await protocolRequest('/home', c, null, null, token);
          if (protocolOK(after) && sameCredential(c)) accept('/home', after, c);
        } catch (_) { /* Keep the visibly-labelled estimate until the next successful home refresh. */ }
      }
      waterBusy = false; waterStop = false;
      if (waterTimer !== null) { clearTimeout(waterTimer); waterTimer = null; }
      waterResolve = null;
      waterDraw();
      if (text) draw();
    }
  }
  function stopWatering() {
    cancelBusiness(businessStages.water);
    waterStop = true;
    if (waterTimer !== null) { clearTimeout(waterTimer); waterTimer = null; }
    if (waterResolve) { const resume = waterResolve; waterResolve = null; resume(); }
    waterNote('正在停止…当前请求结束后不再继续。');
  }

  const AUTO_MIN_MS = 6000, AUTO_MAX_MS = 12000, AUTO_HARD_CAP = 30;
  let autoBusy = false, autoStopRequested = false, autoTimer = null, autoTimerResolve = null, autoSubmitted = 0;
  let autoCancelEpoch = 0;
  function autoDelayMs() {
    return AUTO_MIN_MS + Math.floor(Math.random() * (AUTO_MAX_MS - AUTO_MIN_MS + 1));
  }
  // 视频任务是每日次数（dayTimes），第三方通关任务是单局进度（progress/target）。
  function autoProgressLabel(task) {
    if (task.dayProgress !== null && task.dayTarget !== null) return '当日 ' + task.dayProgress + '/' + task.dayTarget;
    if (task.progress !== null && task.target !== null) return '进度 ' + task.progress + '/' + task.target;
    return 'state ' + (task.state ?? '—');
  }
  function autoNote(message) {
    jsLog('[auto] ' + message);
    if (autoResult) autoResult.textContent = String(message).slice(0, 700);
    drawAuto();
  }
  function drawAuto() {
    if (!autoBtn) return;
    autoBtn.disabled = sharedWriteBusy() || !protocolContext({...cred});
    autoStopBtn.disabled = !autoBusy;
    autoBtn.textContent = autoBusy ? '自动进行中…' : '自动做广告/视频/领奖';
  }
  function stopAuto() {
    cancelBusiness(businessStages.auto);
    autoCancelEpoch += 1; autoStopRequested = true;
    autoNote('正在停止…当前请求结束后不再继续。');
    if (autoTimer !== null) { clearTimeout(autoTimer); autoTimer = null; }
    if (autoTimerResolve) { const resume = autoTimerResolve; autoTimerResolve = null; resume(); }
  }
  function waitAuto(ms, token) { return businessSleep(ms, token); }
  // 与手动流程同构：取 ut、按固定字段顺序签名、一次 POST、只读回查。
  async function autoSubmit(task, c, type, token) {
    businessCheck(token, c);
    if (taskGuardBlocked(task, c)) throw guardBlockedFailure('该任务旧进度已提交/待确认；不重复发送');
    const utStep = await businessAwait(invokeBridge('biz.ucparams', {params: 'ut'}, v => readUt(v) !== null), token);
    businessCheck(token, c);
    const rawUt = utStep.ok ? readUt(utStep.value) : null;
    if (!rawUt) throw protocolFailure('原生桥未取得 ut；已停止');
    const ut = decodeUt(rawUt);
    const unsigned = {kps: c.kps, appId: c.appId, taskId: task.id, type, requestId: protocolUuid()};
    const signText = SELF_CHECK_ORDER.map(field => field === 'ut' ? ut : unsigned[field]).join('');
    const signStep = await businessAwait(invokeBridge('spam.sign', {text: signText, salt: SELF_CHECK_SALT}, v => readSign(v) !== null), token);
    businessCheck(token, c);
    const signature = signStep.ok ? readSign(signStep.value) : null;
    if (!signature) throw protocolFailure('原生桥签名失败；已停止');
    const body = {...unsigned, salt: SELF_CHECK_SALT, sign: signature};
    state.balance = null; balanceNeedsRefresh = true; if (text) draw();
    const result = await protocolRequest(PROTOCOL_PATH, c, body, null, token, task);
    if (!sameCredential(c)) throw protocolFailure('账号凭证已变化；不应用旧账号结果');
    if (!protocolOK(result)) throw mutationFailure(result);
    const prizeAmount = taskPrizeAmount(result.data);
    gainAdd(prizeAmount, '任务:' + (task && task.name ? task.name : '未知'));
    let afterTask = null, confirmed = taskResponseConfirmed(result.data), gotAny = false;
    if (businessCancelled(token)) return {task, prizeAmount, afterTask, pending: !confirmed};
    businessCheck(token, c);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await businessSleep(1200 + attempt * 900, token);
      businessCheck(token, c);
      const list = await businessAwait(protocolRequest(TASK_PATH, c, null, null, token), token);
      const home = await businessAwait(protocolRequest('/home', c, null, null, token), token);
      businessCheck(token, c);
      if (!protocolOK(list) || !protocolOK(home)) throw protocolFailure('提交已成功，但回查未取得有效结果');
      const rows = readTasks(list.data.values);
      if (!rows) throw protocolFailure('提交已成功，但回查任务结构异常');
      gotAny = true;
      accept(TASK_PATH, list, c); accept('/home', home, c);
      const matches = rows.filter(t => t.id === task.id);
      afterTask = matches.length === 1 ? matches[0] : null;
      confirmed = confirmed || (!!afterTask && (afterTask.state === 2 ||
        (afterTask.dayProgress !== null && task.dayProgress !== null && afterTask.dayProgress > task.dayProgress)));
      if (confirmed) { taskGuardConfirm(task, c); break; }
    }
    if (!gotAny) throw protocolFailure('提交已成功，但回查未取得有效结果');
    return {task, prizeAmount, afterTask, pending: !confirmed};
  }
  async function runAutoBody(token) {
    cancelEntryPilot();
    const cancelled = () => businessCancelled(token);
    const sentAtStart = token.taskSent;
    autoBusy = true; autoStopRequested = false; autoSubmitted = 0;
    drawAuto();
    try {
      const c = await businessCredentials('auto', token);
      autoNote('自动开始：广告/视频刷满每日次数，随机间隔 6–12 秒，失败即停。');
      while (!cancelled()) {
        businessCheck(token, c);
        const [beforeList, beforeHome] = await businessAwait(Promise.all([
          protocolRequest(TASK_PATH, c, null, null, token), protocolRequest('/home', c, null, null, token),
        ]), token);
        businessCheck(token, c);
        if (!protocolOK(beforeList) || !protocolOK(beforeHome)) throw protocolFailure('前置查询未成功；已停止');
        const rows = readTasks(beforeList.data.values);
        if (!rows) throw protocolFailure('任务列表结构异常；已停止');
        accept('/home', beforeHome, c); accept(TASK_PATH, beforeList, c);
        businessCheck(token, c);
        const eligible = selectedTaskRows(rows).filter(t => t.event === 'quark_motivational_video' && protocolType(t) === 'complete' && !taskGuardBlocked(t, c));
        if (!eligible.length) {
          autoNote('当日广告/视频次数已跑满、旧进度已锁定或无可提交任务；自动结束，共提交 ' + autoSubmitted + ' 次。');
          return;
        }
        if (taskGuardRead(c).total >= ALL_DAILY_CAP) {
          autoNote('今日任务请求已达上限 ' + ALL_DAILY_CAP + ' 次；本业务结束，共提交 ' + autoSubmitted + ' 次。'); return;
        }
        if (autoSubmitted >= AUTO_HARD_CAP) { autoNote('已达单轮上限 ' + AUTO_HARD_CAP + ' 次；自动结束。'); return; }
        const task = eligible[Math.floor(Math.random() * eligible.length)];
        autoNote('第 ' + (autoSubmitted + 1) + ' 次：' + task.name + '（' + autoProgressLabel(task) + '）提交中…');
        const out = await autoSubmit(task, c, protocolType(task), token);
        autoSubmitted = token.taskSent - sentAtStart;
        autoNote('第 ' + autoSubmitted + ' 次完成：' + task.name + ' · 奖励 ' +
          (out.prizeAmount > 0 ? '+' + out.prizeAmount : '无') +
          (out.pending ? ' · 已提交待确认' : '') + ' · ' + autoProgressLabel(out.afterTask || task));
        if (cancelled()) break;
        businessCheck(token, c);
        // Do not spin on repeated stale snapshots; at most one following GET finds no eligible occurrence.
        const delay = autoDelayMs();
        autoNote('已提交 ' + autoSubmitted + ' 次；' + Math.round(delay / 1000) + ' 秒后继续（可点停止）。');
        await waitAuto(delay, token);
      }
      autoNote('已停止，共提交 ' + (token.taskSent - sentAtStart) + ' 次。');
    } catch (error) {
      autoSubmitted = token.taskSent - sentAtStart; businessFault(token, error);
      if (error.qfpCancelled || cancelled()) autoNote('已停止，共提交 ' + autoSubmitted + ' 次。');
      else if (error.qfpQuota || error.qfpBlocked) autoNote(error.qfpMessage + '；共提交 ' + autoSubmitted + ' 次。');
      else autoNote('自动停止：' + (error.qfpMessage || '网络或桥异常') + '（已提交 ' + autoSubmitted + ' 次，没有重试）');
    } finally {
      autoSubmitted = token.taskSent - sentAtStart;
      autoBusy = false; autoStopRequested = false; autoTimerResolve = null;
      if (autoTimer !== null) { clearTimeout(autoTimer); autoTimer = null; }
      drawAuto();
    }
  }

  // ===== 一键全部协议：串行、当日台账去重、限速抖动、失败即停、风控冷却 =====
  const ALL_MAX_TASKS = 12;            // 单轮最多处理任务数
  const ALL_GAP_MIN = 6000, ALL_GAP_MAX = 12000;   // 每次提交之间的随机间隔
  const ALL_START_MIN = 800, ALL_START_MAX = 2400; // 点下之后先抖一下，避免点击即发
  const ALL_DAILY_CAP = 30;            // 单日总提交上限
  const ALL_COOLDOWN_MS = 30 * 60 * 1000;
  const ALL_LEDGER_KEY = 'qfp_ledger_v1';
  const ALL_RISK_WORDS = /RISK|FREQ|LIMIT|VELOCITY|CAPTCHA|BLOCK|BAN|风控|频繁|限流|违规/i;
  let allBusy = false, allStopRequested = false, allTimer = null, allTimerResolve = null;
  let allCancelEpoch = 0;
  let memoryLedger = null;

  function allDay() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  const TASK_GUARD_KEY = 'qfp_task_guard_v1';
  const TASK_GUARD_MAX_ACCOUNTS = 32, TASK_GUARD_MAX_RECORDS = 256, TASK_GUARD_MAX_CHARS = 196608;
  function guardStorageMode() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage &&
          typeof localStorage.getItem === 'function' && typeof localStorage.setItem === 'function') return 'persistent';
    } catch (_) { throw guardStorageFailure(); }
    throw guardStorageFailure();
  }
  function guardStorageFailure() {
    const error = protocolFailure('持久提交台账不可用；停止全部写请求，未降级为内存');
    error.qfpStorage = true; return error;
  }
  function guardAccount(c) {
    if (!c || typeof c.nativeUid !== 'string' || !c.nativeUid || c.nativeUid.length > 256)
      throw protocolFailure('未取得可信原生账号标识；未提交');
    return 'uid:' + c.nativeUid;
  }
  function guardObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  function guardCopy(value) { return JSON.parse(JSON.stringify(value)); }
  function guardEmptyAccount(cooldownUntil = 0) {
    return {total: 0, cooldownUntil, tried: {}, instances: {}, high: {}, legacy: {}, writes: {}, signPosted: false, migrated: false};
  }
  function guardLoad() {
    const mode = guardStorageMode();
    let raw;
    try {
      const text = localStorage.getItem(TASK_GUARD_KEY);
      if (text && text.length > TASK_GUARD_MAX_CHARS) throw guardStorageFailure();
      raw = JSON.parse(text || 'null');
    } catch (_) { throw guardStorageFailure(); }
    const empty = {v: 1, day: allDay(), accounts: {}, legacyOwner: null};
    if (!raw) return empty;
    if (!guardObject(raw) || raw.v !== 1 || typeof raw.day !== 'string' || !guardObject(raw.accounts))
      throw guardStorageFailure();
    if (Object.keys(raw.accounts).length > TASK_GUARD_MAX_ACCOUNTS) throw guardStorageFailure();
    const validId = id => /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
    const validRecord = record => guardObject(record) && Number.isFinite(record.at) && record.at >= 0 &&
      ['sending', 'unknown', 'pending', 'confirmed', 'rejected'].includes(record.status) &&
      (Number.isSafeInteger(record.occurrence) && record.occurrence >= 0 || ['once', 'legacy'].includes(record.occurrence)) &&
      (record.state === null || Number.isSafeInteger(record.state)) &&
      (record.code === null || typeof record.code === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(record.code));
    if (raw.legacyOwner != null && (typeof raw.legacyOwner !== 'string' || !raw.legacyOwner.startsWith('uid:')))
      throw guardStorageFailure();
    for (const [owner, account] of Object.entries(raw.accounts)) {
      if (!owner.startsWith('uid:') || owner.length <= 4 || owner.length > 260) throw guardStorageFailure();
      if (!guardObject(account) || !Number.isSafeInteger(account.total) || account.total < 0 ||
          !Number.isFinite(account.cooldownUntil) || (account.signPosted !== undefined && typeof account.signPosted !== 'boolean') || !guardObject(account.instances) ||
          !guardObject(account.tried) || !guardObject(account.high) || !guardObject(account.legacy) ||
          !guardObject(account.writes) || Object.keys(account.instances).length > TASK_GUARD_MAX_RECORDS ||
          Object.keys(account.legacy).length > TASK_GUARD_MAX_RECORDS || Object.keys(account.writes).length > 8 ||
          Object.keys(account.tried).length > TASK_GUARD_MAX_RECORDS * 2 || Object.keys(account.high).length > TASK_GUARD_MAX_RECORDS)
        throw guardStorageFailure();
      for (const [key, record] of Object.entries(account.instances)) {
        const [id, occurrence, extra] = key.split(':');
        if (!validId(id) || extra !== undefined || !validRecord(record) || String(record.occurrence) !== occurrence)
          throw guardStorageFailure();
      }
      for (const [id, record] of [...Object.entries(account.tried), ...Object.entries(account.legacy)])
        if (!validId(id) || !validRecord(record)) throw guardStorageFailure();
      for (const [id, high] of Object.entries(account.high))
        if (!validId(id) || !Number.isSafeInteger(high) || high < 0) throw guardStorageFailure();
      for (const [kind, record] of Object.entries(account.writes))
        if (!['sign', 'tomorrow', 'gift', 'watering'].includes(kind) || !validRecord(record)) throw guardStorageFailure();
    }
    if (raw.day !== empty.day) {
      // Daily occurrences/budgets expire, not an unexpired 30-minute account wait.
      for (const [owner, account] of Object.entries(raw.accounts))
        if (account.cooldownUntil > Date.now()) empty.accounts[owner] = guardEmptyAccount(account.cooldownUntil);
      return empty;
    }
    return raw;
  }
  function guardPersist(registry) {
    const mode = guardStorageMode();
    try {
      const text = JSON.stringify(registry);
      if (text.length > TASK_GUARD_MAX_CHARS) throw guardStorageFailure();
      localStorage.setItem(TASK_GUARD_KEY, text);
      if (localStorage.getItem(TASK_GUARD_KEY) !== text) throw guardStorageFailure();
    } catch (_) { throw guardStorageFailure(); }
  }
  function guardRecord(raw, occurrence) {
    const status = ['sending', 'unknown', 'pending', 'confirmed', 'rejected'].includes(raw?.status)
      ? raw.status : ['sending', 'unknown', 'pending', 'confirmed', 'rejected'].includes(raw?.result)
        ? raw.result : raw?.result === 'ok' ? 'confirmed' : 'unknown';
    return {at: Number.isFinite(raw?.at) ? raw.at : 0, status, result: status,
      occurrence: occurrence === undefined ? raw?.occurrence ?? 'once' : occurrence,
      state: Number.isSafeInteger(raw?.state) ? raw.state : null,
      code: typeof raw?.code === 'string' ? protocolCode(raw) : null};
  }
  function guardEnsure(registry, c) {
    const owner = guardAccount(c);
    let account = registry.accounts[owner];
    if (!account) {
      if (Object.keys(registry.accounts).length >= TASK_GUARD_MAX_ACCOUNTS)
        throw protocolFailure('当日账号台账已达有界容量；保留旧号记录，不再提交新号');
      account = registry.accounts[owner] = guardEmptyAccount();
    }
    if (!account.migrated) {
      let raw;
      try { guardStorageMode(); raw = JSON.parse(localStorage.getItem(ALL_LEDGER_KEY) || 'null'); }
      catch (_) { throw guardStorageFailure(); }
      const belongs = raw && (!registry.legacyOwner || registry.legacyOwner === owner || raw.guardOwner === owner) &&
        (raw.guardOwner === owner || raw.uid === c.nativeUid ||
          (currentUid && raw.uid === currentUid) || (raw.uid == null && nativeUidStored === c.nativeUid));
      const today = raw?.day === allDay();
      if (belongs && (today || Number.isFinite(raw.cooldownUntil) && raw.cooldownUntil > Date.now())) {
        registry.legacyOwner = owner;
        account.cooldownUntil = Math.max(account.cooldownUntil, Number.isFinite(raw.cooldownUntil) ? raw.cooldownUntil : 0);
        if (today) account.total = Math.max(account.total, Number.isSafeInteger(raw.total) && raw.total >= 0 ? raw.total : 0);
        if (today && guardObject(raw.tried)) {
          const entries = Object.entries(raw.tried);
          if (entries.length > TASK_GUARD_MAX_RECORDS) throw guardStorageFailure();
          for (const [id, record] of entries) {
            if (!/^[1-9]\d{0,15}$/.test(id) || !record) continue;
            const occurrence = record.occurrence;
            if ((Number.isSafeInteger(occurrence) && occurrence >= 0) || occurrence === 'once') {
              const saved = guardRecord(record, occurrence), key = id + ':' + occurrence;
              account.instances[key] = saved; account.tried[id] = saved;
              if (Number.isSafeInteger(occurrence)) account.high[id] = Math.max(account.high[id] ?? -1, occurrence);
            } else {
              // Older IDs without an occurrence are ambiguous: block that ID all day.
              const saved = guardRecord(record, 'legacy');
              account.legacy[id] = saved; account.tried[id] = saved;
            }
          }
        }
      }
      account.migrated = true;
    }
    return account;
  }
  function preserveLegacyLedger(c) {
    if (!c?.nativeUid) return;
    const registry = guardLoad(); guardEnsure(registry, c); guardPersist(registry);
  }
  function taskOccurrence(task) {
    const progress = task?.dayProgress, target = task?.dayTarget;
    return Number.isSafeInteger(progress) && progress >= 0 &&
      (target == null || (Number.isSafeInteger(target) && target > 0 && progress <= target)) ? progress : 'once';
  }
  function taskGuardRead(c = cred) {
    const registry = guardLoad();
    if (!c?.nativeUid) return {day: registry.day, tried: {}, total: 0, cooldown: 0,
      cooldownUntil: 0, storage: guardStorageMode(), available: false};
    const account = guardEnsure(registry, c);
    const tried = {};
    for (const [id, raw] of Object.entries(account.tried)) tried[id] = guardRecord(raw);
    for (const [key, raw] of Object.entries(account.instances)) {
      const id = key.split(':')[0];
      tried[id] ||= guardRecord(raw);
      tried[id].occurrences ||= {};
      tried[id].occurrences[String(raw.occurrence)] = guardRecord(raw);
    }
    return {day: registry.day, tried, total: account.total, cooldown: account.cooldownUntil,
      cooldownUntil: account.cooldownUntil, storage: guardStorageMode()};
  }
  function ledgerRead() {
    if (!cred.nativeUid) return {day: allDay(), uid: currentUid, tried: {}, total: 0, cooldownUntil: 0};
    const view = taskGuardRead(cred);
    return {day: view.day, uid: currentUid, tried: view.tried, total: view.total, cooldownUntil: view.cooldownUntil};
  }
  function ledgerWrite(data) {
    // Compatibility adapter. Actual sends are counted ONLY by guardReserve.
    const registry = guardLoad(), account = guardEnsure(registry, cred);
    if (Number.isFinite(data?.cooldownUntil)) account.cooldownUntil = Math.max(account.cooldownUntil, data.cooldownUntil);
    guardPersist(registry);
  }
  function taskBlockedBy(account, task) {
    const id = String(task.id), occurrence = taskOccurrence(task);
    if (account.legacy[id] || account.instances[id + ':once'] || account.instances[id + ':' + occurrence]) return true;
    if (occurrence === 'once') return Object.keys(account.instances).some(key => key.startsWith(id + ':'));
    return Number.isSafeInteger(account.high[id]) && occurrence <= account.high[id];
  }
  function taskGuardBlocked(task, c = cred) {
    if (!c?.nativeUid) return false;
    const registry = guardLoad(); return taskBlockedBy(guardEnsure(registry, c), task);
  }
  function taskGuardBlockedUI(task) {
    try { return taskGuardBlocked(task); } catch (_) { return true; }
  }
  function writeKind(path, body) {
    if (path === SIGN_TRIGGER_PATH) return 'sign';
    if (path === GIFT_PATH) return body.taskType === 'TOMORROW_GIFT' ? 'tomorrow' : 'gift';
    if (path === '/watering') return 'watering';
    if (path !== PROTOCOL_PATH) throw protocolFailure('未知写入口；未取得业务台账，不提交');
    return null;
  }
  function writeReceipt(c, kind) {
    const registry = guardLoad(); return guardEnsure(registry, c).writes[kind]?.status || null;
  }
  function signAlreadyPosted(c) {
    const registry = guardLoad(), account = guardEnsure(registry, c);
    return !!account.signPosted || !!account.writes.sign;
  }
  function guardBlockedFailure(message, unknown = false) {
    const error = protocolFailure(message); error.qfpBlocked = !unknown; error.qfpUnknown = unknown; return error;
  }
  function taskQuotaFailure() {
    const error = protocolFailure('今日任务请求已达上限 ' + ALL_DAILY_CAP + ' 次；本业务结束');
    error.qfpQuota = true; return error;
  }
  const ACCOUNT_UNKNOWN_RE = /^(?:TIMEOUT|REQUEST_TIMEOUT|GATEWAY_TIMEOUT|RESULT_UNKNOWN)$/i;
  const ACCOUNT_RISK_RE = /RISK|FREQ|VELOCITY|CAPTCHA|BLOCK|BAN|AUTH|LOGIN|TOKEN_(?:EXPIRED|INVALID)|FLOW_CONTROL|TRAFFIC_LIMIT|RATE_LIMIT|TOO_MANY_REQUESTS|风控|频繁|限流|验证码/i;
  function guardCooldown(c) {
    const registry = guardLoad(), account = guardEnsure(registry, c);
    account.cooldownUntil = Math.max(account.cooldownUntil, Date.now() + ALL_COOLDOWN_MS);
    guardPersist(registry);
  }
  function mutationFailure(result) {
    const code = protocolCode(result), error = protocolFailure('服务端拒绝：' + code + '；没有重试');
    error.qfpCode = code;
    error.qfpRisk = !signatureRejected(code) && ACCOUNT_RISK_RE.test(code);
    error.qfpUnknown = ACCOUNT_UNKNOWN_RE.test(code);
    // Quota exhaustion is a business stop, never an account risk blacklist.
    error.qfpQuota = !error.qfpRisk && /QUOTA|DAILY|NO_AWARD|NOT_BEGIN|WateringTime(?:Limit|Over)Error|UserFuqiNotEnoughError|NO_SUCH_SEED|UserHasNoSeedError|NoSuchSeedError|(?:TASK|SIGN_IN)_END|NOT_ENOUGH|LIMIT|EXCEED/i.test(code);
    return error;
  }
  function guardReserve(path, c, body, task) {
    const registry = guardLoad(), account = guardEnsure(registry, c), owner = guardAccount(c);
    const kind = writeKind(path, body), occurrence = kind ? null : taskOccurrence(task);
    if (!kind && (!task || task.id !== body.taskId || !Number.isSafeInteger(task.id)))
      throw protocolFailure('任务写请求缺少同一快照实例；未提交');
    if (!kind && taskBlockedBy(account, task))
      throw guardBlockedFailure('该任务同进度、回滚或旧实例已提交/待确认；不重复发送');
    if (!kind && account.total >= ALL_DAILY_CAP) throw taskQuotaFailure();
    if (!kind && Object.keys(account.instances).length >= TASK_GUARD_MAX_RECORDS)
      throw protocolFailure('当日任务台账已达有界容量；保留旧记录，不再提交');
    if (kind && account.writes[kind]) {
      const status = account.writes[kind].status;
      throw guardBlockedFailure('该业务已有' + (status === 'confirmed' ? '成功确认' : '在途或未知结果') + '；不重复发送', status !== 'confirmed');
    }
    const id = kind ? null : String(task.id), key = kind || id + ':' + occurrence;
    const ticket = {owner, day: registry.day, kind, id, key, occurrence, at: Date.now(), sent: false, settled: false,
      previousHigh: id ? account.high[id] : undefined, previousTried: id ? account.tried[id] : undefined, previousSignPosted: account.signPosted};
    const record = {at: ticket.at, occurrence: occurrence ?? 'once', status: 'sending', result: 'sending', state: null, code: null};
    if (kind) { account.writes[kind] = record; if (kind === 'sign') account.signPosted = true; }
    else {
      account.instances[key] = record; account.tried[id] = record; account.total += 1;
      if (Number.isSafeInteger(occurrence)) account.high[id] = Math.max(account.high[id] ?? -1, occurrence);
    }
    try { guardPersist(registry); } // Durable reservation BEFORE fetch; failure means zero POST.
    catch (error) {
      try { guardUnreserve(ticket); } catch (_) { /* Unreadable storage stays conservatively locked. */ }
      throw error;
    }
    return ticket;
  }
  function guardUnreserve(ticket) {
    if (!ticket || ticket.sent) return;
    const registry = guardLoad(), account = registry.accounts[ticket.owner];
    if (!account || registry.day !== ticket.day) return;
    const record = ticket.kind ? account.writes[ticket.key] : account.instances[ticket.key];
    if (!record || record.at !== ticket.at || record.status !== 'sending') return;
    if (ticket.kind) {
      delete account.writes[ticket.key];
      if (ticket.kind === 'sign') account.signPosted = !!ticket.previousSignPosted;
    } else {
      delete account.instances[ticket.key]; account.total = Math.max(0, account.total - 1);
      if (ticket.previousTried) account.tried[ticket.id] = ticket.previousTried; else delete account.tried[ticket.id];
      if (ticket.previousHigh !== undefined) account.high[ticket.id] = ticket.previousHigh; else delete account.high[ticket.id];
    }
    guardPersist(registry);
  }
  function taskPrizeAmount(data) {
    let amount = 0;
    for (const prize of (Array.isArray(data?.prizes) ? data.prizes : []).slice(0, 16))
      if (prize?.win === true && prize.rewardType === 'farm') amount += num(prize.rewardItem?.amount) ?? 0;
    return amount;
  }
  function taskResponseConfirmed(data) {
    return taskPrizeAmount(data) > 0 || data?.curTask?.state === 2;
  }
  function guardSettle(ticket, payload, httpRisk = false) {
    if (!ticket || ticket.settled) return;
    const registry = guardLoad();
    let account = registry.accounts[ticket.owner];
    const sameDay = registry.day === ticket.day;
    const record = sameDay && account ? ticket.kind ? account.writes[ticket.key] : account.instances[ticket.key] : null;
    if (sameDay && (!record || record.at !== ticket.at)) throw guardStorageFailure();
    const explicitRefusal = payload?.success === false && protocolCode(payload) !== 'UNKNOWN' &&
      !ACCOUNT_UNKNOWN_RE.test(protocolCode(payload));
    const idMismatch = !ticket.kind && payload?.data?.curTask?.id != null && payload.data.curTask.id !== Number(ticket.id);
    const ok = protocolOK(payload) && !idMismatch;
    const code = payload ? protocolCode(payload) : null;
    const status = ok ? ticket.kind ? 'confirmed' : taskResponseConfirmed(payload.data) ? 'confirmed' : 'pending'
      : explicitRefusal ? 'rejected' : 'unknown';
    const risk = httpRisk || (explicitRefusal && !signatureRejected(code) && ACCOUNT_RISK_RE.test(code));
    if (record) {
      Object.assign(record, {status, result: status, code, state: Number.isSafeInteger(payload?.data?.curTask?.state) ? payload.data.curTask.state : null});
      if (ticket.kind && ((ok && !['sign', 'tomorrow'].includes(ticket.kind)) || explicitRefusal)) delete account.writes[ticket.key];
      if (!ticket.kind) account.tried[ticket.id] = record;
    }
    if (risk) {
      if (!account) {
        if (Object.keys(registry.accounts).length >= TASK_GUARD_MAX_ACCOUNTS) throw guardStorageFailure();
        account = registry.accounts[ticket.owner] = guardEmptyAccount();
      }
      account.cooldownUntil = Math.max(account.cooldownUntil, Date.now() + ALL_COOLDOWN_MS);
    }
    // Local persistence retries never erase a validated OK/prize response and
    // never send a second business request. Late old-day responses may still
    // start today's account cooldown, but do not consume today's task budget.
    ticket.status = status; ticket.responseKnown = status !== 'unknown'; ticket.knownPayload = payload;
    if (record || risk) guardPersist(registry);
    ticket.settled = true;
    if (idMismatch || status === 'unknown') {
      const error = protocolFailure(idMismatch ? '返回的任务 ID 不匹配；结果未知，不重发' :
        '服务端拒绝或回包不可验证：' + (code || 'UNKNOWN') + '；结果未知，不重发');
      error.qfpUnknown = true; throw error;
    }
  }
  function taskGuardConfirm(task, c) {
    const registry = guardLoad(), account = guardEnsure(registry, c), id = String(task.id);
    const record = account.instances[id + ':' + taskOccurrence(task)];
    if (!record || record.status === 'confirmed') return;
    record.status = 'confirmed'; record.result = 'confirmed'; account.tried[id] = record;
    guardPersist(registry);
  }
  function allNote(message) {
    jsLog('[all] ' + message);
    if (allResult) allResult.textContent = String(message).slice(0, 900);
    drawAll();
  }
  function allCoolLeft() {
    let left;
    try { left = ledgerRead().cooldownUntil - Date.now(); } catch (_) { return 0; }
    return left > 0 ? Math.ceil(left / 60000) : 0;
  }
  function drawAll() {
    if (!allBtn) return;
    const cooling = allCoolLeft();
    allBtn.disabled = sharedWriteBusy() || cooling > 0 || !protocolContext({...cred});
    allStopBtn.disabled = !allBusy;
    allBtn.textContent = allBusy ? '一键进行中…' : cooling > 0 ? '冷却 ' + cooling + ' 分钟' : '一键全部协议';
  }
  function stopAll() {
    cancelBusiness(businessStages.all);
    allCancelEpoch += 1; allStopRequested = true;
    allNote('正在停止…当前请求结束后不再继续。');
    if (allTimer !== null) { clearTimeout(allTimer); allTimer = null; }
    if (allTimerResolve) { const resume = allTimerResolve; allTimerResolve = null; resume(); }
  }
  function allWait(ms, token) { return businessSleep(ms, token); }
  // 队列构造：同类去重、跳过今日已做、按单轮上限截断。
  // kind: undefined=全部；'game'=小游戏类(无 call_app)；'app'=去某App类(带 call_app)。
  function allEligible(task, kind) {
    if (!taskSelected(task)) return null;
    const type = protocolType(task);
    if (!type) return null;
    if (kind === 'game') return (['baba_3rd_trigger_event', 'baba_click_event'].includes(task.event) && !task.callApp) ? type : null;
    if (kind === 'app') return task.callApp ? type : null;
    return type;
  }
  function allQueue(rows, led, kind, c = cred) {
    const seen = new Set(); const queue = []; let skipped = 0;
    for (const task of rows) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      if (!taskSelected(task)) { skipped += 1; continue; }
      const type = allEligible(task, kind);
      // 已经结算过的任务也算“跳过”，这样汇总里能看出当天还剩多少可做。
      if (!type) { if (task.state === 2) skipped += 1; continue; }
      if (taskGuardBlocked(task, c)) { skipped += 1; continue; }
      queue.push({task, type});
      if (queue.length >= ALL_MAX_TASKS) break;
    }
    return {queue, skipped};
  }
  async function runAllBody(kind, token) {
    cancelEntryPilot();
    const cancelled = () => businessCancelled(token), sentAtStart = token.taskSent;
    let led, c;
    allBusy = true; allStopRequested = false; drawAll();
    let done = 0, okCount = 0, failed = 0, skipped = 0, pendingCount = 0;
    try {
      c = await businessCredentials('all:' + (kind || 'all'), token);
      allNote('一键' + (kind === 'game' ? '（游戏）' : kind === 'app' ? '（去App）' : '') + '开始：读取最新任务与余额…');
      const [listRes, homeRes] = await businessAwait(Promise.all([
        protocolRequest(TASK_PATH, c, null, null, token), protocolRequest('/home', c, null, null, token),
      ]), token);
      businessCheck(token, c);
      if (!protocolOK(listRes) || !protocolOK(homeRes)) throw protocolFailure('前置查询未成功；未提交');
      const rows = readTasks(listRes.data.values);
      if (!rows) throw protocolFailure('任务列表结构异常；未提交');
      accept('/home', homeRes, c); accept(TASK_PATH, listRes, c);
      businessCheck(token, c);
      led = ledgerRead();
      if (led.total >= ALL_DAILY_CAP) { allNote('今日提交已达上限 ' + ALL_DAILY_CAP + ' 次；本业务不再提交。'); return; }
      const built = allQueue(rows, led, kind, c); skipped = built.skipped;
      const queue = built.queue;
      if (!queue.length) { allNote('没有可提交的任务；今日已做 ' + skipped + ' 项不重复提交。'); return; }
      allNote('待提交 ' + queue.length + ' 项（今日已做跳过 ' + skipped + ' 项）；先抖动再逐项提交。');
      await allWait(ALL_START_MIN + Math.floor(Math.random() * (ALL_START_MAX - ALL_START_MIN + 1)), token);
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i]; businessCheck(token, c);
        const latest = await businessAwait(protocolRequest(TASK_PATH, c, null, null, token), token);
        businessCheck(token, c);
        if (!protocolOK(latest)) throw protocolFailure('逐项任务回查未成功；未继续提交');
        const latestRows = readTasks(latest.data.values);
        if (!latestRows) throw protocolFailure('逐项任务回查结构异常；未继续提交');
        const matches = latestRows.filter(row => row.id === item.task.id);
        const latestType = matches.length === 1 ? allEligible(matches[0], kind) : null;
        accept(TASK_PATH, latest, c);
        if (!latestType) { skipped += 1; continue; }
        item.task = matches[0]; item.type = latestType;
        if (taskGuardBlocked(item.task, c)) { skipped += 1; continue; }
        if (taskGuardRead(c).total >= ALL_DAILY_CAP) {
          allNote('今日提交已到上限 ' + ALL_DAILY_CAP + ' 次；本业务停止，成功 ' + okCount + ' 项。'); return;
        }
        allNote('第 ' + (i + 1) + '/' + queue.length + ' 项：' + item.task.name + '（' + item.type + '）提交中…');
        try {
          const out = await autoSubmit(item.task, c, item.type, token);
          done = token.taskSent - sentAtStart; okCount += 1;
          if (out.pending) pendingCount += 1;
          if (cancelled()) { allNote('已停止：成功 ' + okCount + ' 项，跳过 ' + skipped + ' 项。'); return; }
          businessCheck(token, c);
          if (out.pending) allNote('第 ' + done + ' 项已提交待确认：' + item.task.name + '；服务端滞后，继续不同未发送任务。');
          if (i < queue.length - 1) {
            const gap = ALL_GAP_MIN + Math.floor(Math.random() * (ALL_GAP_MAX - ALL_GAP_MIN + 1));
            if (!out.pending) allNote('已完成 ' + okCount + '/' + queue.length + '：' + item.task.name +
              (out.prizeAmount > 0 ? ' · +' + out.prizeAmount : '') + '；' + Math.round(gap / 1000) + ' 秒后继续（可点停止）。');
            await allWait(gap, token);
          }
        } catch (error) {
          done = token.taskSent - sentAtStart; businessFault(token, error);
          if (error.qfpCancelled || cancelled()) { allNote('已停止：成功 ' + okCount + ' 项；未发送任务不记台账。'); return; }
          if (error.qfpQuota || error.qfpBlocked) { allNote(error.qfpMessage + '；成功 ' + okCount + ' 项。'); return; }
          failed += 1;
          if (error.qfpRisk || allCoolLeft() > 0) {
            allNote('触发风控（' + (error.qfpCode || error.qfpMessage) + '）：本轮立即停止，客户端冷却 ' +
              Math.round(ALL_COOLDOWN_MS / 60000) + ' 分钟；成功 ' + okCount + ' 项。'); return;
          }
          allNote('第 ' + (i + 1) + ' 项失败：' + item.task.name + ' · ' + (error.qfpMessage || '网络或桥异常，结果待核实') +
            '；本轮立即停止，不重试。成功 ' + okCount + ' 项。'); return;
        }
      }
      allNote('一键结束：提交 ' + done + ' 项，成功 ' + okCount + ' 项' +
        (pendingCount > 0 ? '（其中 ' + pendingCount + ' 项待确认）' : '') + '，失败 ' + failed + ' 项，跳过今日已做 ' + skipped + ' 项。');
    } catch (error) {
      businessFault(token, error);
      if (error.qfpCancelled || cancelled()) { allNote('已停止：成功 ' + okCount + ' 项。'); return; }
      allNote('一键中止：' + (error.qfpMessage || '网络或桥异常，结果待核实') + '；成功 ' + okCount + ' 项。');
    } finally {
      allBusy = false; allStopRequested = false; allTimerResolve = null;
      if (allTimer !== null) { clearTimeout(allTimer); allTimer = null; }
      drawAll(); if (text) draw();
    }
  }

  // Install passive network listeners before the body/UI is ready.
  function mount() {
    if (root || !document.body) return;
  root = document.createElement('div');
  root.id = ID;
  root.style.cssText = 'position:fixed;right:8px;top:24%;z-index:2147483647;';
  const shadow = root.attachShadow({mode:'closed'});
  const css = document.createElement('style');
  css.textContent = 'button{background:linear-gradient(135deg,#19a06d,#0e7d52);color:#fff;border:0;border-radius:10px;padding:7px 9px;font:600 13px/1 system-ui,-apple-system,Roboto,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,.28);cursor:pointer;transition:transform .05s}button:active{transform:scale(.96)}button:disabled{opacity:.38;box-shadow:none;transform:none}section{margin-top:6px;background:#0e2a21;color:#eaf6f0;padding:12px;border-radius:14px;max-width:252px;max-height:calc(78vh - 48px);overflow-y:auto;box-shadow:0 6px 26px rgba(0,0,0,.45);font:13px/1.55 system-ui,-apple-system,Roboto,sans-serif;border:1px solid #1d4a39}pre{font:inherit;white-space:pre-wrap;margin:0 0 8px;background:#0a2019;border:1px solid #1c4435;border-radius:9px;padding:8px;color:#cfe9dd}.qfp-hide{display:none!important}.tasks-label{margin:12px 0 4px;font-weight:700;font-size:11px;color:#7fd6ae;letter-spacing:.6px;text-transform:uppercase}.tasks{max-height:min(22vh,140px);overflow-y:auto;overscroll-behavior:contain;overflow-wrap:anywhere;background:#0a2019;border:1px solid #1c4435;border-radius:9px;padding:4px 6px}.task-row{display:flex;align-items:flex-start;gap:6px;padding:4px 0;border-top:1px solid #ffffff1f}.task-row:first-child{border-top:0}.task-check{flex:0 0 15px;width:15px;height:15px;margin:2px 1px 0 0;accent-color:#19a06d}.task-content{flex:1;min-width:0}.protocol-task-row .task-title{flex:1;min-width:0}.task-title{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:12px}.task-meta{font-size:11px;color:#8fc7b0}.task-note{margin-top:2px;font-size:11px;color:#8fc7b0}.btn-row{display:flex;gap:6px;flex-wrap:wrap;margin:7px 0}.btn-row input{width:58px;margin-right:4px;border-radius:8px;border:1px solid #1c4435;background:#0a2019;color:#eaf6f0;padding:6px;font:inherit}.pilot-head{font-size:11px;color:#7fd6ae;letter-spacing:.6px;text-transform:uppercase;margin:10px 0 2px}';
  toggle = document.createElement('button'); toggle.textContent = '农场助手';
  // 默认展开：进农场即显示完整面板，点按钮才收起（收起状态仅本次页面内有效）
  box = document.createElement('section'); box.hidden = false;
  text = document.createElement('pre');
  const signRow = document.createElement('div'); signRow.className = 'btn-row';
  signRow.style.cssText = 'flex-wrap:nowrap;align-items:stretch';
  sign = document.createElement('button'); sign.textContent = '签到';
  sign.style.cssText = 'flex:0 0 auto;padding:7px 9px;font-size:12px;white-space:nowrap';
  const taskHeading = document.createElement('div');
  taskHeading.className = 'tasks-label'; taskHeading.textContent = '任务列表（勾选项参与自动）';
  taskList = document.createElement('div'); taskList.className = 'tasks';
  const taskNote = document.createElement('div');
  taskNote.className = 'task-note'; taskNote.textContent = '默认全选；取消勾选后自动化跳过该任务。state=2 不代表待领奖，以原页面为准。';
  diagBtn = document.createElement('button');
  diagBtn.className = 'diag-btn qfp-hide'; diagBtn.textContent = '协议自检（不发业务请求）';
  diag = document.createElement('pre');
  diag.className = 'diag-note qfp-hide'; diag.textContent = '尚未自检。';
  const protocolHeading = document.createElement('div');
  protocolHeading.className = 'tasks-label'; protocolHeading.textContent = '单任务协议提交';
  protocolList = document.createElement('div'); protocolList.className = 'tasks';
  protocolResult = document.createElement('pre'); protocolResult.textContent = '未提交；一次只测试一项。';
  const autoRow = document.createElement('div'); autoRow.className = 'btn-row';
  autoBtn = document.createElement('button'); autoBtn.textContent = '自动做广告/视频';
  autoStopBtn = document.createElement('button'); autoStopBtn.textContent = '停止自动';
  autoRow.append(autoBtn, autoStopBtn);
  autoResult = document.createElement('pre');
  autoResult.textContent = '自动未开始；仅广告/视频，随机 6–12 秒，失败即停。';
  const backRow = document.createElement('div'); backRow.className = 'btn-row qfp-hide';
  backBtn = document.createElement('button');
  const backLabel = () => '自动返回：' + (autoBackMs ? (autoBackMs / 1000) + ' 秒' : '关闭');
  backBtn.textContent = backLabel();
  backBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    autoBackMs = autoBackMs === 0 ? 8000 : autoBackMs === 8000 ? 15000 : autoBackMs === 15000 ? 20000 : autoBackMs === 20000 ? 30000 : 0;
    backBtn.textContent = backLabel();
    try { history.replaceState(null, '', '#qfp-auto=' + autoBackMs); } catch (_) {}
  });
  keepOnBtn = document.createElement('button');
  keepOnBtn.textContent = '防熄屏：' + (keepOn ? '开' : '关');
  keepOnBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    applyKeep(!keepOn);
  });
  backRow.append(backBtn);
  const waterRow = document.createElement('div'); waterRow.className = 'btn-row';
  waterInput = document.createElement('input');
  waterInput.type = 'number'; waterInput.min = '1'; waterInput.max = '200'; waterInput.value = '200';
  waterInput.style.cssText = 'width:56px;margin-right:6px';
  waterBtn = document.createElement('button'); waterBtn.textContent = '连续施肥';
  waterStopBtn = document.createElement('button'); waterStopBtn.textContent = '停止施肥';
  waterStopBtn.disabled = true;
  waterRow.append(waterInput, waterBtn, waterStopBtn);
  waterResult = document.createElement('pre');
  waterResult.textContent = '填次数后点连续施肥；每次请求只施 1 次，逐次校验。';
  const allRow = document.createElement('div'); allRow.className = 'btn-row';
  allBtn = document.createElement('button'); allBtn.textContent = '一键全部协议';
  allStopBtn = document.createElement('button'); allStopBtn.textContent = '停止一键';
  allStopBtn.disabled = true;
  allRow.append(allBtn, allStopBtn);
  allResult = document.createElement('pre');
  allResult.textContent = '一键未开始；串行、间隔 6–12 秒、今日已做不重复、失败即停。';
  giftBtn = document.createElement('button'); giftBtn.textContent = '领取施肥礼包';
  giftBtn.style.cssText = 'flex:1 1 0;min-width:0;padding:7px 4px;font-size:12px;white-space:nowrap';
  tmrBtn = document.createElement('button'); tmrBtn.textContent = '领明日礼包';
  tmrBtn.style.cssText = 'flex:1 1 0;min-width:0;padding:7px 4px;font-size:12px;white-space:nowrap';
  signRow.append(sign, giftBtn, tmrBtn);
  giftResult = document.createElement('pre');
  giftResult.textContent = '拆包礼包：施肥达标后循环领取，直到服务端不再给。';
  const pilotRow = document.createElement('div'); pilotRow.className = 'btn-row';
  pilotBtn = document.createElement('button'); pilotBtn.textContent = '全自动（签到→礼包→广告→游戏→App）';
  pilotStopBtn = document.createElement('button'); pilotStopBtn.textContent = '停止全自动';
  pilotStopBtn.disabled = true;
  copyLogBtn = document.createElement('button');
  copyLogBtn.textContent = '复制日志';
  copyLogBtn.addEventListener('click', async e => {
    if (!e.isTrusted) return;
    const txt = pilotLogText || String(pilotResult ? pilotResult.textContent : '');
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(txt); ok = true; }
    } catch (_) {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt; ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        ok = document.execCommand('copy'); ta.remove();
      } catch (_) {}
    }
    copyLogBtn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => { if (copyLogBtn) copyLogBtn.textContent = '复制日志'; }, 1500);
  });
  entryModeBtn = document.createElement('button');
  entryModeBtn.className = 'entry-mode';
  entryModeBtn.style.cssText = 'order:-1;flex:0 0 100%;width:100%;box-sizing:border-box;white-space:nowrap';
  entryModeBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    setEntryAutoEnabled(!entryAutoEnabled);
  });
  drawEntryMode();
  // Append only: existing control indices and the sign/gift row remain unchanged.
  pilotRow.append(pilotBtn, pilotStopBtn, keepOnBtn, copyLogBtn, entryModeBtn);
  pilotResult = document.createElement('pre');
  pilotResult.textContent = '全自动未开始；顺序：签到→明日礼包→广告/视频→游戏→去App（不自动施肥），循环 3 轮。';
  // 顺序：状态 → 全自动 → 签到+礼包同一行 → 连续施肥 → 任务列表 → （隐藏的）自检 → 协议 → 一键 → 自动
  box.append(text, pilotRow, pilotResult, signRow, giftResult, waterRow, waterResult,
    taskHeading, taskList, taskNote, diagBtn, diag, protocolHeading, protocolList, protocolResult,
    allRow, allResult, backRow, autoRow, autoResult);
  shadow.append(css, toggle, box); document.body.append(root);
  toggle.addEventListener('click', e => {
    if (!e.isTrusted) return;
    box.hidden = !box.hidden;
    if (!box.hidden) { draw(); pullNow('panel'); }
  });
  sign.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm() || document.hidden) return;
    if (protocolContext({...cred})) {
      void runSignProto();
      return;
    }
    triggerSign();
  });
  diagBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runSelfCheck();
  });
  autoBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runAuto();
  });
  autoStopBtn.addEventListener('click', e => {
    if (!e.isTrusted) return;
    stopAuto();
  });
  waterBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runWatering();
  });
  allBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runAll();
  });
  allStopBtn.addEventListener('click', e => {
    if (!e.isTrusted) return;
    stopAll();
  });
  giftBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runGift();
  });
  tmrBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm() || tmrBtn.disabled || sharedWriteBusy()) return;
    (async () => {
      try {
        const a = await claimTomorrowGift();
        giftNote(a > 0 ? '明日礼包 +' + a + ' 肥料' : tomorrowAlreadyClaimed()
          ? '明日礼包：今日已领，未重复提交。' : '明日礼包：本次无可领。');
      } catch (err) {
        giftNote('明日礼包失败：' + (err?.qfpMessage || '异常'));
      }
    })();
  });
  pilotBtn.addEventListener('click', e => {
    if (!e.isTrusted || !isFarm()) return;
    runPilot();
  });
  pilotStopBtn.addEventListener('click', e => {
    if (!e.isTrusted) return;
    stopPilot();
  });
  waterStopBtn.addEventListener('click', e => {
    if (!e.isTrusted) return;
    stopWatering();
  });
    draw();
    void initializeEntryPilot();
    // 面板默认展开：挂载后立刻拉一次状态，避免展开却是空白
    if (!box.hidden) void pullNow('boot');
  }
  const relevant = node => {
    const el = node instanceof Element ? node : node?.parentElement;
    return !!el && (el.matches('.sign-in-task-wrap') || el.closest('.sign-in-task-wrap') ||
      el.querySelector('.sign-in-task-wrap'));
  };
  const observer = new MutationObserver(records => {
    mount();
    // Capture status even while our panel is collapsed; retain it after the task modal closes.
    if (records.some(r => relevant(r.target) ||
      [...r.addedNodes, ...r.removedNodes].some(relevant))) draw();
  });
  observer.observe(document, {subtree:true, childList:true, attributes:true, attributeFilter:['class']});
  document.addEventListener('visibilitychange', () => {
    entryPilotVisibilityChanged();
    if (!document.hidden) { draw(); pullNow('visible'); resumeFarmRefresh(); }
  });
  window.__QFP_DEBUG__ = Object.freeze({businessState, taskGuardRead});
  mount();
  return root ? 'QFP_READY' : 'QFP_WAIT';
})();
