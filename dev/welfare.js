/*
 * 夸克福利中心 · 协议实现（A 层）
 *
 * 作用域：https://b.quark.cn/apps/qk_rewards_center/#/...
 * 签到使用抓包确认的视频 complete → VIDEO 登记；不读写无障碍节点。
 *
 * 信息来源（均来自线上 bundle 与实机抓包，非猜测）：
 *   - 服务配置：863.c6194e.js
 *   - 签名实现：767.877b2a.js 模块 7547 -> 623.137883.js 模块 7417 -> chunk 219 的 ucapi 桥
 *   - 接口与状态：实机抓包（2026-11-26 08:46-08:47）
 *
 * 默认行为：加载后只跑只读链路（home / signin/query / resource），
 * 写操作必须在控制台显式调用：
 *   __welfare.run('signin')   已勾选的签到视频 complete → VIDEO 登记
 *   __welfare.run('videos')   只做激励视频任务
 *   __welfare.run('full')     签到 + 视频任务
 *   __welfare.stop()          立即停止后续步骤（已发出的请求不回滚）
 *   __welfare.report          最近一次运行的报告
 *
 * 砸蛋/宝箱（vault）相关逻辑按要求移除，不再参与任何流程。
 */
(function () {
  'use strict';

  const ORIGIN = 'https://b.quark.cn';
  const PATH_PREFIX = '/apps/qk_rewards_center/';
  const isWelfare = () => location.origin === ORIGIN &&
    location.pathname.indexOf(PATH_PREFIX) === 0 && window === window.top;
  // 跳过时返回具体原因，便于模块日志定位（WFP_SKIP_ORIGIN / WFP_SKIP_PATH / WFP_SKIP_FRAME）
  if (location.origin !== ORIGIN) return 'WFP_SKIP_ORIGIN:' + location.origin;
  if (location.pathname.indexOf(PATH_PREFIX) !== 0) return 'WFP_SKIP_PATH:' + location.pathname;
  if (window !== window.top) return 'WFP_SKIP_FRAME';
  if (!isWelfare()) return 'WFP_SKIP';

  // onPageFinished may repeat in one document; reuse the existing task and receipt runtime.
  const existingRuntime = window.__wfpRuntimeV1;
  if (existingRuntime && existingRuntime.document === document && typeof existingRuntime.reuse === 'function') {
    try { existingRuntime.reuse(); } catch (_) {}
    return 'WFP_REUSED';
  }

  const VERSION = '0.5.67';
  const CORAL_HOST = 'https://coral2.quark.cn';
  const BAXIA_HOST = 'https://coral3.quark.cn';
  const API = '/quark/welfare/v5';
  const UC_PARAM_STR = 'dnfrpfbivessbtbmnilauputogpintnwmtsvcppcprsnnnchmicckpodca';
  const FVE = '5.0.12';
  const SIGN_SALT = 'sy5th908xb9bmgiz2ssy0cykzezkq1jf';
  const SIGN_TEMPLATE_HEADER = 'biz1';
  const CFG = {
    appId: 'play_f75a0b9b054a40219e882cc16681c3a6',
    signInCode: 'signin_578af4db9bed41d3987b433de78abda8',
    taskModuleCode: '7028e34ea2b64403a29fc4538711a7d2'
  };
  const BRIDGE_TIMEOUT_MS = 8000;
  const HTTP_TIMEOUT_MS = 25000;
  const IDENTITY_TTL_MS = 5 * 60 * 1000;
  const TASK_GAP_MIN_MS = 5000;
  const TASK_GAP_MAX_MS = 10000;
  const LOG_LIMIT = 400;
  const LEDGER_KEY = 'wfp_ledger_v1';
  // 今日签到状态：只读查询到就记下，用于把「单独签到」按钮置灰（不做任何写操作）。
  // null = 未知（尚未查询到），true = 今日已签到，false = 今日未签到。
  const UID_KEY = 'wfp_native_uid_v1';
  const RISK_RE = /(RISK|ILLEGAL|FORBID|ACCOUNT|AUTH|LOGIN|DENIED|BLOCK)/i;
  // 任务画像：1786329 / 1786461 已实测通过；其余激励视频任务同属 quark_motivational_video，
  // 走同一 /v5/trigger 两段式，可直接在面板逐条触发验证，不需要人工看广告。
  // 1786329 看视频金币轻松赚：dayTimes.target=25，协议直发（不带 publishId）实测通过，coin_11 浮动 511/604
  // 1786461 浏览广告得金币：dayTimes.target=10，publishId=11252（广告位常量，多轮不变），
  //   coin_11 浮动 2106/978/777，nextTask.times 递增可重复
  // 4801092 免费领高额金币：dayTimes.target=10，手操抓包 complete/award 均带 publishId=11252；
  //   协议直发不带 publishId 会返回 TASK_NOT_FOUND（2026-11-26 21:16 实测），故必须带
  // 1797302 一起攒金币兑现金：dayTimes.target=10，complete/award 均带 publishId=11217，
  //   coin_11 浮动 375/382/386/394（第 7-10 次，2026-11-26 22:53 协议连发实测通过）
  // 1786365 搜索浏览任务2s：dayTimes.target=5，reward coin_28，publishId=11052，
  //   value=2（task.target），ext=word:<搜索词>；complete→state=1，再 award 发 28 金币
  //   （2026-11-26 22:59 ProxyPin 抓包：coral3 /v5/trigger complete + award 均同参）
  // 1786364 看今日热搜新闻：event=quark_click_event，dayTimes.target=1，reward coin_88，
  //   publishId=10747，value=10（task.target），ext 为空；单段式 complete 直接 state=2 发奖
  //   （2026-11-26 23:12 ProxyPin 抓包）
  // 4806000 看你怎么连挑战：event=call_app_token，taskType=everyday（单次），reward coin_688，
  //   publishId=11244，value=15（task.target），ext 为空；complete→state=1→award（2026-11-26 23:21 抓包）
  //   同模块其它游戏任务条件一致：publishId 取服务端下发值、value 取 target，见 taskProfile()
  const TESTED_TASKS = {
    1786329: {cap: 25, twoPhase: true, label: '已实测', publishIdValue: 11026},
    1786461: {cap: 10, twoPhase: true, label: '已实测', publishIdValue: 11252},
    4801092: {cap: 10, twoPhase: true, label: '已实测', publishIdValue: 11252},
    1797302: {cap: 10, twoPhase: true, label: '已实测', publishIdValue: 11217},
    1786365: {cap: 5, twoPhase: true, label: '已实测', publishIdValue: 11052, value: 2, extPrefix: 'word:'},
    1786364: {cap: 1, twoPhase: false, label: '已实测', publishIdValue: 10747, value: 10},
    4806000: {cap: 1, twoPhase: true, label: '已实测', publishIdValue: 11244, value: 15},
    // 去淘宝/大众点评：按普通两段式任务尝试 complete→award；保留实测 publishId/value。
    // 用户反馈实际完成步骤为「跳转 App → 停留 → 返回福利中心」，本次开放 idle state 的协议 complete 供真机验证。
    1788063: {cap: 1, twoPhase: true, label: '试运行：complete→award', publishIdValue: 10747, value: 1,
      autoCompleteFromIdle: true},
    1786641: {cap: 1, twoPhase: true, label: '试运行：complete→award', publishIdValue: 10747, value: 1,
      autoCompleteFromIdle: true, extraParams: {biz_award_type: 'video'}},
    // 1794628 体验千问：真机实测不需要点「去完成」，与去百度/去携程同型，
    // 直接走通用两段式 complete→award；state=0 不再被「需先跳转」拦下。
    1794628: {cap: 1, twoPhase: true, label: '已实测', publishIdValue: 9860, value: 1,
      autoCompleteFromIdle: true},
  };
  // 列表过滤：砸金蛋任务不再隐藏；仅保留「明确无奖励」的 id 排除
  const ONLY_TASK_IDS = [];                   // 空数组 = 不限制 id；要只留指定任务时填 id
  // 明确不参与的 id：4801959 去玩小游戏赚更多金币（点了没有实际奖励，不需要触发）
  // 4803643 再看个视频砸蛋：属于千位槽位的第二个广告任务，不单独列出来
  const HIDDEN_TASK_IDS = [4801959, 4803643];
  // 整个模块都只做「待调试」展示、不提供触发按钮
  const NO_TRIGGER_MODULES = ['玩转夸克'];
  // 兜底：明确只展示、不触发 的任务 id（玩转夸克两条 + 无实际奖励 / 需真实跳转的）
  // 4803370 玩小游戏砸蛋：未遇到，机制未知，先标待调试
  // 4803371 免费领水果：砸金蛋里没有实际奖励，按要求移到玩转夸克并标待调试
  // 4803369/4803481/4803480（千/十/百位）是否可触发由 VAULT_SIGN_SALT 决定：
  //   抓到原生签名材料后填上常量，它们自动变成「砸蛋」可触发；没填就一直是待调试。
  const NO_TRIGGER_IDS = [1786462, 1788105, 4806362, 4803370, 4803371];
  // 面板分组覆盖：任务在服务端属于 A 模块，面板归到 B 模块显示。
  // 看视频领金币(1797267)、一起攒金币兑现金(1797302) 原本挂在「日常任务」，
  // 看视频金币轻松赚(1786329) 在「砸金蛋」和「大奖任务」各有一份，统一归到大奖任务，
  // 免费领水果(4803371) 从「砸金蛋」归到「玩转夸克」并只展示待调试。
  // 画像/日上限仍按服务端原模块（sourceModule）计算。
  const MODULE_OVERRIDES = {
    1797267: '大奖任务',
    1797302: '大奖任务',
    1786329: '大奖任务',
    4803371: '玩转夸克'
  };
  // 显示名覆盖：千位槽位合并成一条（含「再看个视频砸蛋」）
  const NAME_OVERRIDES = {
    4803369: '看视频砸金蛋（千位）',
    4803481: '看视频砸金蛋（十位）',
    4803480: '看视频砸金蛋（百位）'
  };
  // 砸金蛋（vault）说明：抓包 2026-11-27 21:31 ProxyPin（十位 4803481）确认走的是
  //   GET  coral2 /v5/vault/query   → data.roundId / digitStates{UNIT,TEN,HUNDRED,THOUSAND}
  //   POST coral3 /v5/vault/trigger → form-urlencoded
  //        tid&type=complete&value=1&moduleCode&groupCode=active&publishId=&entry=vault
  //        &from=vault&ext=&requestId，query 只带 appId=play_841918..&sceneCode=quark_reward_center_v5
  //        &timestamp&requestId&sign
  //   POST coral2 /v5/vault/accept  → json {"roundId":"..","digitType":"TEN"}
  // 签名：vault/trigger 与 vault/accept 的 sign 不由页内 spam.sign(任务 salt) 生成，
  // 试签比对全部对不上（见历史日志 SIGNPROBE）。抓到原生签名材料后，
  // 把 salt 与模板填进下面两个常量，砸蛋任务就会从「待调试」自动变成可触发。
  const VAULT_APP_ID = 'play_841918f995b44fad9518974d08e40256';
  const VAULT_SCENE = 'quark_reward_center_v5';
  // 签名材料来自页内自签（2026-11-27 22:38 SIGN-SPY 与 FETCH-SPY 同一条请求比对确认）：
  //   trigger: ut + kps + appId + timestamp + requestId + sceneCode + tid + type + value
  //   accept:  ut + kps + appId + timestamp + requestId + sceneCode + roundId + digitType
  //   salt 与任务签名同一个 sy5th908…
  const VAULT_SIGN_SALT = 'sy5th908xb9bmgiz2ssy0cykzezkq1jf';
  const VAULT_SIGN_TEMPLATE_ACCEPT = 'ut,kps,appId,timestamp,requestId,sceneCode,roundId,digitType';
  const VAULT_SIGN_TEMPLATE_TRIGGER = 'ut,kps,appId,timestamp,requestId,sceneCode,tid,type,value';
  // 砸金蛋全部搁置：不做，三条任务保持「待调试」
  const VAULT_READY = () => false;
  function taskVisible(t) {
    if (!t) return false;
    if (HIDDEN_TASK_IDS.indexOf(Number(t.id)) >= 0) return false;
    if (ONLY_TASK_IDS.length && ONLY_TASK_IDS.indexOf(Number(t.id)) < 0) return false;
    return true;
  }
  const TASK_SELECTION_KEY = 'wfp_task_selection_v1';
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
  function taskSelectionId(task) {
    const id = Number(task && task.id !== undefined ? task.id : task);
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
  function updateSelectedTaskCounts(snapshot = state.report && state.report.snapshot) {
    const stats = state.moduleStats = collectModuleStats(state.taskList);
    const progress = state.taskProgress = state.taskListReady ? stats.reduce((sum, m) => {
      sum.done += m.done; sum.total += m.total; return sum;
    }, {done: 0, total: 0}) : null;
    if (snapshot) snapshot.videoTasks = progress ? progress.total - progress.done : null;
    const waiting = state.signinVideoId;
    if (waiting != null && (!taskSelected(waiting) || state.taskList.some(t => t.id === waiting && taskIsDone(t))))
      state.signinVideoId = null;
    panelRenderTasks(); panelRenderModules(); panelRenderStatus();
  }
  function displayTaskModule(task) { return String((task && task.module) || '其他'); }
  function tasksInDisplayModule(taskList, name) {
    const expected = String(name || '其他');
    return (Array.isArray(taskList) ? taskList : []).filter(task => displayTaskModule(task) === expected);
  }
  // 完成任务判定：state=2/7、或服务端进度达标都算完成（分类标题与模块完成度共用同一规则）
  function taskIsDone(t) {
    if (!t) return false;
    const st = Number(t.state);
    if (st === 2 || st === 7) return true;
    const dt = t.dayTimes && Number(t.dayTimes.target);
    const dp = t.dayTimes && Number(t.dayTimes.progress);
    const dayT = Number.isFinite(dt) ? dt : Number(t.dayTarget);
    const dayP = Number.isFinite(dp) ? dp : Number(t.dayProgress);
    if (Number.isFinite(dayT) && dayT > 0 && Number.isFinite(dayP) && dayP >= dayT) return true;
    const tg = Number(t.target);
    const pg = Number(t.progress);
    if (Number.isFinite(tg) && tg > 0 && Number.isFinite(pg) && pg >= tg) return true;
    return false;
  }
  // 按模块聚合完成度：直接以面板任务列表（state.taskList）为唯一数据源，
  // 与分类块头使用同一份列表、同一过滤（taskProfile 非空）与同一完成判定（taskIsDone），
  // 保证「模块完成度」和分类标题的分子分母永远一致
  function countedTask(t) {
    return NO_TRIGGER_MODULES.indexOf(displayTaskModule(t)) < 0 && (isSigninVideo(t) || !!taskProfile(t));
  }
  function collectModuleStats(taskList) {
    const stats = [];
    const index = {};
    (taskList || []).forEach(t => {
      const name = displayTaskModule(t);
      if (!taskSelected(t) || !countedTask(t)) return;
      if (!index[name]) { index[name] = {module: name, done: 0, total: 0}; stats.push(index[name]); }
      index[name].total += 1;
      if (taskIsDone(t)) index[name].done += 1;
    });
    return stats;
  }

  // document 内只记签到来源 ID，用于拒绝 generic 写入；绝不用它代替当次 query 的执行参数。
  const signinSourceIds = new Set();
  const state = {
    todaySigned: null, signDays: null, signinTaskId: null,
    tomorrowCoin: null, tomorrowCoinChecked: false,
    running: false,
    stop: false,
    logs: [],
    report: null,
    taskList: [],
    moduleStats: [],
    taskListReady: false, taskProgress: null, signinVideoId: null,
    identity: null,
    identityAt: 0,
    uid: null,
    accountChanged: false,
    tasksDumped: false
  };

  // ---------------- 日志 ----------------
  function stamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function pushLog(level, message) {
    const line = stamp() + ' [' + level + '] ' + message;
    state.logs.push(line);
    if (state.logs.length > LOG_LIMIT) state.logs.shift();
    try { if (level === 'ERR') console.warn('[welfare]', line); else console.log('[welfare]', line); } catch (_) {}
    try { if (window.Qfp && typeof window.Qfp.log === 'function') window.Qfp.log(line); } catch (_) {}
  }
  const log = m => pushLog('INF', m);
  const warn = m => pushLog('WRN', m);
  const failLog = m => pushLog('ERR', m);

  function brief(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  function fingerprint(value) {
    let h = 2166136261;
    for (const c of String(value || '')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function completionSignals(key, flow) {
    const attr = 'data-qfp-auto-done', ttl = 120000, maxMs = 86400000, space = 0x100000000000;
    const fifo = [], seen = new Set();
    let sequence, host = null, restored = false, expiryTimer = null;
    const hex = (v, n) => v.toString(16).padStart(n, '0');
    function monotonic() {
      try { const t = typeof performance !== 'undefined' && performance.now(); return Number.isFinite(t) ? t : null; }
      catch (_) { return null; }
    }
    function prune(now) {
      for (let i = fifo.length - 1; i >= 0; i--) {
        if (fifo[i][0] > now || now - fifo[i][0] > ttl) {
          seen.delete(fifo[i][1].slice(0, 24)); fifo.splice(i, 1);
        }
      }
    }
    function scheduleExpiry() {
      if (expiryTimer !== null && typeof clearTimeout === 'function') clearTimeout(expiryTimer);
      expiryTimer = null;
      if (!fifo.length || typeof setTimeout !== 'function') return;
      const oldest = Math.min.apply(null, fifo.map(row => row[0]));
      expiryTimer = setTimeout(() => {
        expiryTimer = null;
        const before = fifo.length;
        prune(Date.now());
        if (fifo.length !== before) {
          if (host) host.setAttribute(attr, fifo.map(row => row[1]).join(','));
          try { sessionStorage.setItem(key, JSON.stringify(fifo)); } catch (_) {}
        }
        scheduleExpiry();
      }, Math.max(1, oldest + ttl + 1 - Date.now()));
    }
    function display() {
      prune(Date.now());
      if (host) host.setAttribute(attr, fifo.map(row => row[1]).join(','));
      scheduleExpiry();
    }
    function restore() {
      if (restored) return;
      restored = true;
      try {
        const raw = sessionStorage.getItem(key); if (!raw || raw.length > 1024) return;
        const rows = JSON.parse(raw), now = Date.now();
        if (!Array.isArray(rows) || rows.length > 8) return;
        for (const row of rows) {
          if (!Array.isArray(row) || row.length !== 2 || !Number.isSafeInteger(row[0]) ||
              row[0] < 0 || row[0] > now || now - row[0] > ttl || typeof row[1] !== 'string') continue;
          const m = /^([0-9a-f]{24}):(0|[1-9][0-9]{0,7}):(-1|0|[1-9][0-9]{0,15})$/.exec(row[1]);
          if (!m || m[1][12] !== flow || Number(m[2]) > maxMs || Number(m[3]) < -1 ||
              Number(m[3]) > 1e15 || seen.has(m[1])) continue;
          seen.add(m[1]); fifo.push(row);
        }
      } catch (_) {}
    }
    function begin() {
      try {
        const wall = Date.now(), mono = monotonic();
        if (!Number.isSafeInteger(wall) || wall < 0 || wall > 0xffffffffffff) return null;
        display();
        if (sequence === undefined) sequence = Math.floor(Math.random() * space);
        let id;
        do { id = hex(wall, 12) + flow + hex(sequence, 11); sequence = (sequence + 1) % space; }
        while (seen.has(id));
        return {id, wall, mono, published: false};
      } catch (_) { return null; }
    }
    function complete(run, amount, finishedAtMono) {
      if (!run || run.published || !ensurePanelMounted()) return false;
      run.published = true;
      try {
        const wall = Date.now(), mono = monotonic();
        const endMono = Number.isFinite(finishedAtMono) ? finishedAtMono : mono;
        const elapsed = endMono !== null && run.mono !== null ? endMono - run.mono : wall - run.wall;
        if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > maxMs) return;
        const daily = Number.isSafeInteger(amount) && amount >= 0 ? amount : -1;
        const entry = run.id + ':' + Math.round(elapsed) + ':' + daily;
        if (!/^([0-9a-f]{24}):(0|[1-9][0-9]{0,7}):(-1|0|[1-9][0-9]{0,15})$/.test(entry)) return;
        prune(wall);
        fifo.push([wall, entry]); seen.add(run.id);
        while (fifo.length > 8) seen.delete(fifo.shift()[1].slice(0, 24));
        display();
        try { sessionStorage.setItem(key, JSON.stringify(fifo)); } catch (_) {}
        let wake = 'unavailable';
        try {
          if (window.QfpDone && typeof window.QfpDone.autoDone === 'function') {
            window.QfpDone.autoDone();
            wake = 'called';
          }
        } catch (_) { wake = 'threw'; }
        try { log('全自动完成回执已生成（DOM 已发布；native ACK 待确认；QfpDone=' + wake + '）'); } catch (_) {}
        return true;
      } catch (_) { return false; }
    }
    return {mount(element) { host = element; restore(); display(); }, hostElement() { return host; }, begin, complete};
  }
  const welfareCompletion = completionSignals('wfp_auto_done_v1', '2');

  class ProtocolError extends Error {
    constructor(code, message) { super(message || code); this.code = code; }
  }
  const fail = (code, message) => { throw new ProtocolError(code, message); };

  // ---------------- 基础工具 ----------------
  function uuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.floor(Math.random() * 16);
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }
  function sleep(ms) {
    return new Promise(resolve => {
      const end = Date.now() + ms;
      const tick = () => {
        if (state.stop || Date.now() >= end) return resolve();
        setTimeout(tick, Math.min(250, end - Date.now()));
      };
      tick();
    });
  }
  function rand(min, max) {
    return Math.round(min + Math.random() * (max - min));
  }
  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  // 福利中心 bundle 的 w()：领取日期按 UTC+8 计算，格式 YYYY-MM-DD。
  function tomorrowCoinBizDate(ts) {
    const n = Number.isFinite(Number(ts)) ? Number(ts) : Date.now();
    return new Date(n + 28800000).toISOString().slice(0, 10);
  }
  function tomorrowCoinClaimStates() { return ['LOGIN_REQUIRED', 'CLAIMABLE', 'PROCESSING', 'CLAIMED']; }
  function positiveCoins(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  }
  // home.data.tomorrowCoin 与 chunk 385 的 normalizeTomorrowCoin 同口径。
  function parseTomorrowCoin(result) {
    const data = ok(result) && result.data && typeof result.data === 'object'
      ? result.data.tomorrowCoin : null;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (typeof data.bizDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.bizDate) ||
        tomorrowCoinClaimStates().indexOf(data.claimState) < 0 || !positiveCoins(data.todayCoins)) return null;
    const tomorrow = data.tomorrowCoins === null || data.tomorrowCoins === undefined
      ? null : data.tomorrowCoins;
    if (tomorrow !== null && !positiveCoins(tomorrow)) return null;
    return {
      bizDate: data.bizDate,
      claimState: data.claimState,
      todayCoins: data.todayCoins,
      tomorrowCoins: tomorrow,
      taskBonusCoins: positiveCoins(data.taskBonusCoins) ? data.taskBonusCoins : null
    };
  }
  // chunk 385 的 normalizeTomorrowCoinClaim：只接受本次 bizDate 且 PROCESSING / CLAIMED。
  function parseTomorrowCoinClaim(result, bizDate) {
    if (!ok(result) || !result.data || typeof result.data !== 'object') return null;
    const data = result.data;
    if (data.bizDate !== bizDate || ['PROCESSING', 'CLAIMED'].indexOf(data.claimState) < 0 ||
        !positiveCoins(data.todayCoins)) return null;
    return {bizDate: data.bizDate, claimState: data.claimState, todayCoins: data.todayCoins};
  }
  function tomorrowCoinLabel(value) {
    const t = value || state.tomorrowCoin;
    if (!t) return '—';
    if (t.claimState === 'CLAIMED') return '今日已领' + (t.todayCoins ? ' +' + t.todayCoins : '');
    if (t.claimState === 'CLAIMABLE') return '可领 +' + t.todayCoins;
    if (t.claimState === 'PROCESSING') return '发放中 +' + t.todayCoins;
    if (t.claimState === 'LOGIN_REQUIRED') return '需登录';
    return t.claimState || '—';
  }
  function utf8Bytes(text) {
    if (typeof TextEncoder === 'function') return Array.from(new TextEncoder().encode(text));
    const escaper = unescape(encodeURIComponent(text));
    const out = [];
    for (let i = 0; i < escaper.length; i++) out.push(escaper.charCodeAt(i) & 0xff);
    return out;
  }
  // x-bx-body-md5 需要原始 body 的 UTF-8 MD5
  function md5(text) {
    const K = new Int32Array(64);
    for (let i = 0; i < 64; i++) K[i] = (Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296)) | 0;
    const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    const bytes = utf8Bytes(text);
    const bitLen = bytes.length * 8;
    const data = bytes.slice();
    data.push(0x80);
    while (data.length % 64 !== 56) data.push(0);
    for (let i = 0; i < 8; i++) data.push(Math.floor(bitLen / Math.pow(2, 8 * i)) & 0xff);
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    const rotl = (x, c) => (x << c) | (x >>> (32 - c));
    for (let off = 0; off < data.length; off += 64) {
      const M = new Int32Array(16);
      for (let i = 0; i < 16; i++) {
        M[i] = data[off + i * 4] | (data[off + i * 4 + 1] << 8) |
          (data[off + i * 4 + 2] << 16) | (data[off + i * 4 + 3] << 24);
      }
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) | 0;
        A = D; D = C; C = B;
        B = (B + rotl(F, S[i])) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    const hex = x => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ((x >>> (8 * i)) & 0xff).toString(16).padStart(2, '0');
      return s;
    };
    return hex(a0) + hex(b0) + hex(c0) + hex(d0);
  }
  function buildQuery(params) {
    return Object.keys(params)
      .filter(k => params[k] !== undefined && params[k] !== null)
      .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])))
      .join('&');
  }

  // ---------------- 原生桥 ----------------
  function bridgeApi() {
    try {
      const api = window.ucapi;
      return api && typeof api.invoke === 'function' ? api : null;
    } catch (_) { return null; }
  }
  function invokeBridge(name, params) {
    const api = bridgeApi();
    if (!api) return Promise.resolve({ok: false, error: 'ucapi 不可用（不在夸克 WebView）'});
    return new Promise(resolve => {
      let settled = false;
      let timer = null;
      const finish = result => {
        if (settled) return;
        settled = true;
        if (timer !== null) { clearTimeout(timer); timer = null; }
        resolve(result);
      };
      const done = value => finish({ok: true, value});
      const failed = error => finish({ok: false, error: brief(error && (error.errMsg || error.message) || error)});
      timer = setTimeout(() => finish({ok: false, error: '桥调用超时（' + (BRIDGE_TIMEOUT_MS / 1000) + ' 秒）'}), BRIDGE_TIMEOUT_MS);
      try {
        const ret = api.invoke(name, Object.assign({}, params, {success: done, fail: failed}));
        if (ret && typeof ret.then === 'function') ret.then(done, failed);
        else if (ret !== undefined && ret !== null) done(ret);
      } catch (error) {
        failed(error);
      }
    });
  }
  function readKps(value) {
    try {
      const v = typeof value === 'string' ? JSON.parse(value) : value;
      if (v && typeof v === 'object' && typeof v.kps_wg === 'string' && v.kps_wg) {
        return {kps: v.kps_wg, uid: v.uid != null ? String(v.uid) : (v.uId != null ? String(v.uId) : null)};
      }
    } catch (_) {}
    return null;
  }
  function readUt(value) {
    return value && typeof value === 'object' && typeof value.ut === 'string' && value.ut ? value.ut : null;
  }
  function decodeUt(value) {
    try { return decodeURIComponent(value); } catch (_) { return value; }
  }
  function readSign(value) {
    if (typeof value === 'string' && value) return value;
    if (value && typeof value === 'object' && typeof value.output_text === 'string' && value.output_text) return value.output_text;
    return null;
  }

  // ---------------- 身份 ----------------
  function readStoredUid() {
    try { return localStorage.getItem(UID_KEY); } catch (_) { return null; }
  }
  function writeStoredUid(uid) {
    try { if (uid) localStorage.setItem(UID_KEY, uid); else localStorage.removeItem(UID_KEY); } catch (_) {}
  }
  async function identity(force) {
    if (!force && state.identity && Date.now() - state.identityAt < IDENTITY_TTL_MS) return state.identity;
    const accountStep = await invokeBridge('account.getUserInfo', {vCode: Date.now()});
    if (!accountStep.ok) fail('IDENTITY', '账号桥失败：' + accountStep.error);
    const account = readKps(accountStep.value);
    if (!account) fail('IDENTITY', '未取得 kps_wg，请确认已登录夸克账号');
    const utStep = await invokeBridge('biz.ucparams', {params: 'ut'});
    if (!utStep.ok) fail('IDENTITY', 'ut 桥失败：' + utStep.error);
    const rawUt = readUt(utStep.value);
    if (!rawUt) fail('IDENTITY', '未取得 ut');
    const ut = decodeUt(rawUt);
    if (!ut) fail('IDENTITY', 'ut 为空');
    const storedUid = readStoredUid();
    if (account.uid && storedUid && account.uid !== storedUid) {
      state.accountChanged = true;
      warn('检测到账号切换：已清空本机任务台账');
      clearLedger();
    }
    if (account.uid) writeStoredUid(account.uid);
    state.identity = {ut, kps: account.kps, uid: account.uid, kpsHash: fingerprint(account.kps), utHash: fingerprint(ut)};
    state.identityAt = Date.now();
    state.uid = account.uid;
    log('身份就绪：ut#' + state.identity.utHash + ' kps#' + state.identity.kpsHash + (account.uid ? ' uid#' + fingerprint(account.uid) : ''));
    return state.identity;
  }
  async function sameIdentity(id) {
    const now = await identity();
    if (!now || !id) return false;
    return now.kps === id.kps && now.ut === id.ut;
  }

  // ---------------- 签名 ----------------
  async function signValues(template, values, salt) {
    const text = template.split(',')
      .filter(k => k && values[k] !== undefined && values[k] !== null)
      .map(k => String(values[k]))
      .join('');
    if (!text) fail('SIGN', '签名文本为空');
    const step = await invokeBridge('spam.sign', {text, salt: salt || SIGN_SALT});
    if (!step.ok) fail('SIGN', '签名桥失败：' + step.error);
    const signature = readSign(step.value);
    if (!signature) fail('SIGN', '签名返回结构异常');
    return signature;
  }

  // ---------------- HTTP ----------------
  async function http(method, url, options) {
    options = options || {};
    const expected = new URL(url).pathname;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { try { if (controller) controller.abort(); } catch (_) {} }, HTTP_TIMEOUT_MS);
    try {
      const init = {method, credentials: 'include', cache: 'no-store', redirect: 'error'};
      if (options.headers) init.headers = options.headers;
      if (options.body !== undefined && options.body !== null) init.body = options.body;
      if (controller) init.signal = controller.signal;
      let res;
      try { res = await window.fetch(url, init); }
      catch (error) {
        if (error && error.name === 'AbortError') fail('HTTP_TIMEOUT', '请求超时');
        fail('HTTP_NETWORK', '网络异常：' + brief(error && error.message));
      }
      if (!res || !res.ok) fail('HTTP_' + (res ? res.status : 'ERR'), 'HTTP ' + (res ? res.status : '异常'));
      let actual;
      try { actual = new URL(res.url); } catch (_) { fail('HTTP_REDIRECT', '响应地址无法验证'); }
      if (actual.origin + actual.pathname !== new URL(url).origin + expected) fail('HTTP_REDIRECT', '响应端点不匹配');
      let json;
      try { json = await res.json(); } catch (_) { fail('HTTP_PARSE', '响应不是合法 JSON'); }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }
  const ok = x => x && x.success === true && x.code === 'OK';
  function codeOf(x) {
    return x && typeof x.code === 'string' ? x.code.replace(/[^A-Za-z0-9_:-]/g, '').slice(0, 48) || 'UNKNOWN' : 'UNKNOWN';
  }

  // 统一请求：身份注入 -> 签名 -> 发请求
  async function callApi(opt) {
    const id = await identity();
    if (!sameIdentityFast(id)) fail('ACCOUNT_CHANGED', '账号已变化，停止提交');
    const params = opt.params(id);
    if (opt.signed !== false) {
      const signature = await signValues(opt.template(id, params), opt.signValues(id, params));
      params.sign = signature;
    }
    const headers = {};
    if (opt.body !== undefined && opt.body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['x-bx-sign-template'] = SIGN_TEMPLATE_HEADER;
      headers['x-bx-body-md5'] = md5(opt.body);
    } else if (opt.method === 'POST') {
      headers['x-bx-sign-template'] = SIGN_TEMPLATE_HEADER;
    }
    if (typeof opt.beforeSend === 'function') await opt.beforeSend();
    const url = opt.host + opt.path + '?' + buildQuery(params);
    const result = await http(opt.method, url, {headers, body: opt.body});
    const hdr = {method: opt.method, path: opt.path, code: codeOf(result), success: ok(result)};
    if (ok(result)) {
      // GET 只读请求成功静默（减少重复干扰）；写请求(POST)成功与所有失败保留
      if (opt.method !== 'GET') log(hdr.method + ' ' + hdr.path + ' → OK');
    }
    else warn(hdr.method + ' ' + hdr.path + ' → ' + hdr.code + ' · ' + brief(result && result.msg));
    return result;
  }
  function sameIdentityFast(id) {
    return !!state.identity && state.identity.kps === id.kps && state.identity.ut === id.ut && !state.accountChanged;
  }

  // ---------------- 接口 ----------------
  function baseParams(id) {
    return {appId: CFG.appId, ut: id.ut, kps: id.kps, uc_param_str: UC_PARAM_STR, fve: FVE};
  }

  // GET /v5/home
  function home() {
    return callApi({
      host: CORAL_HOST, path: API + '/home', method: 'GET', signed: false,
      params: id => Object.assign(baseParams(id), {__t: String(Date.now())})
    });
  }
  // GET /v5/resource
  function resource() {
    return callApi({
      host: CORAL_HOST, path: API + '/resource', method: 'GET', signed: false,
      params: id => Object.assign(baseParams(id), {__t: String(Date.now())})
    });
  }
  // GET /v5/signin/query
  function signinQuery() {
    return callApi({
      host: CORAL_HOST, path: API + '/signin/query', method: 'GET', signed: false,
      params: id => Object.assign(baseParams(id), {signinCode: CFG.signInCode, __t: String(Date.now())})
    });
  }
  // POST /v5/signin/sign（参数全部在 query，body 为空）
  // 站点 bundle 993 模块原文：
  //   v={sign:"ut,kps,appId,timestamp,requestId,mode"}，b=y.mode||"NORMAL"
  //   function m(){return "".concat(Date.now(),"_").concat((0,d.A)())}  // requestId 生成
  // 即 requestId 必须是「毫秒时间戳_UUID」，mode 必须参与签名并随 query 提交（默认 NORMAL）
  function signinSign(options) {
    options = options || {};
    const mode = options.mode || 'NORMAL';
    return callApi({
      host: BAXIA_HOST, path: API + '/signin/sign', method: 'POST', beforeSend: options.beforeSend,
      params: id => {
        const p = {appId: CFG.appId, ut: id.ut, kps: id.kps, signinCode: CFG.signInCode,
          timestamp: Date.now(), requestId: Date.now() + '_' + uuid(), mode: mode};
        return Object.assign(p, {uc_param_str: UC_PARAM_STR, fve: FVE});
      },
      template: () => 'ut,kps,appId,timestamp,requestId,mode',
      signValues: (id, p) => ({ut: id.ut, kps: id.kps, appId: p.appId,
        timestamp: p.timestamp, requestId: p.requestId, mode: p.mode})
    });
  }
  // POST /v5/tomorrowCoin/claim
  // bundle chunk 385 原文：签名模板 ut,kps,appId,timestamp,requestId,bizDate；
  // query 传 appId/ut/kps/timestamp/requestId/sign，body 只传 {"bizDate":"..."}；
  // 服务端成功响应 data={bizDate,claimState:"CLAIMED",todayCoins}。
  function tomorrowCoinClaim(bizDate) {
    if (bizDate !== tomorrowCoinBizDate())
      return Promise.reject(new ProtocolError('BIZ_DATE_STALE', '领取日期已失效，请刷新后重试'));
    const body = JSON.stringify({bizDate: bizDate});
    return callApi({
      host: BAXIA_HOST, path: API + '/tomorrowCoin/claim', method: 'POST', body: body,
      params: id => ({appId: CFG.appId, ut: id.ut, kps: id.kps,
        timestamp: Date.now(), requestId: uuid()}),
      template: () => 'ut,kps,appId,timestamp,requestId,bizDate',
      signValues: (id, p) => ({ut: id.ut, kps: id.kps, appId: p.appId,
        timestamp: p.timestamp, requestId: p.requestId, bizDate: bizDate})
    });
  }
  // POST /v5/trigger（通用任务上报）
  // 规则（2026-11-26 抓包确认）：
  //   1) type=complete 把任务推进到 state=1（待领奖）；
  //   2) type=award 才真正发奖并置 state=2；
  //   3) 部分任务 complete 直接发奖（签到视频 4805642）；
  //   4) 广告回调会生成 publishId，客户端在 complete/award 时回传；
  //   5) 可重复任务的响应带 nextTask（同 tid、times+1），当日上限在 dayTimes.target。
  // extraParams：追加到 query 但不参与签名的参数（如 biz_award_type=video）
  function trigger(tid, type, value, publishId, ext, extraParams, beforeSend) {
    return callApi({
      host: BAXIA_HOST, path: API + '/trigger', method: 'POST', beforeSend,
      params: id => {
        const p = {appId: CFG.appId, moduleCode: CFG.taskModuleCode, kps: id.kps,
          tid: tid, type: type || 'complete', value: value === undefined ? 1 : value,
          requestId: uuid(), ext: ext === undefined ? '' : String(ext), salt: SIGN_SALT,
          entry: 'common', ut: id.ut};
        if (publishId !== undefined && publishId !== null && publishId !== '') p.publishId = publishId;
        if (extraParams && typeof extraParams === 'object') {
          Object.keys(extraParams).forEach(k => { p[k] = extraParams[k]; });
        }
        return Object.assign(p, {uc_param_str: UC_PARAM_STR, fve: FVE});
      },
      template: () => 'ut,tid,type,value,requestId',
      signValues: (id, p) => ({ut: id.ut, tid: p.tid, type: p.type, value: p.value, requestId: p.requestId})
    });
  }

  // ---------------- 砸金蛋（vault） ----------------
  // GET  coral2 /v5/vault/query ：无签名，读 roundId 与四个槽位状态
  function vaultQuery() {
    return callApi({
      host: CORAL_HOST, path: API + '/vault/query', method: 'GET', signed: false,
      params: id => ({appId: VAULT_APP_ID, ut: id.ut, kps: id.kps, sceneCode: VAULT_SCENE,
        uc_param_str: UC_PARAM_STR, fve: FVE, __t: String(Date.now())})
    });
  }
  // POST coral3 /v5/vault/trigger：body 是 form-urlencoded，publishId 传空串
  async function vaultTriggerTask(tid) {
    const id = await identity();
    const requestId = uuid();
    const timestamp = Date.now();
    const body = buildQuery({tid: tid, type: 'complete', value: 1, moduleCode: CFG.taskModuleCode,
      groupCode: 'active', publishId: '', entry: 'vault', from: 'vault', ext: '',
      requestId: requestId});
    const sign = await signValues(VAULT_SIGN_TEMPLATE_TRIGGER, {ut: id.ut, kps: id.kps,
      appId: VAULT_APP_ID, timestamp: timestamp, requestId: requestId, sceneCode: VAULT_SCENE,
      tid: tid, type: 'complete', value: 1}, VAULT_SIGN_SALT);
    log('[VAULT-SIGN] trigger tid=' + tid + ' ts=' + timestamp + ' rid=' + requestId +
      ' sign=' + sign + ' text=' + String(id.ut).slice(0, 16) + '…+kps+appId+ts+rid+scene+' + tid + '+complete+1');
    const query = buildQuery({appId: VAULT_APP_ID, sceneCode: VAULT_SCENE, timestamp: timestamp,
      requestId: requestId, sign: sign, uc_param_str: UC_PARAM_STR, fve: FVE});
    const result = await http('POST', BAXIA_HOST + API + '/vault/trigger?' + query, {
      headers: {'Content-Type': 'application/x-www-form-urlencoded',
        'x-bx-sign-template': SIGN_TEMPLATE_HEADER, 'x-bx-body-md5': md5(body)},
      body: body});
    log('POST /v5/vault/trigger(' + tid + ') → ' + codeOf(result));
    return result;
  }
  // POST coral2 /v5/vault/accept：body 是 json {roundId, digitType}
  async function vaultAccept(roundId, digitType) {
    const id = await identity();
    const requestId = uuid();
    const timestamp = Date.now();
    const body = JSON.stringify({roundId: roundId, digitType: digitType});
    const sign = await signValues(VAULT_SIGN_TEMPLATE_ACCEPT, {ut: id.ut, kps: id.kps,
      appId: VAULT_APP_ID, timestamp: timestamp, requestId: requestId, sceneCode: VAULT_SCENE,
      roundId: roundId, digitType: digitType}, VAULT_SIGN_SALT);
    log('[VAULT-SIGN] accept ' + digitType + ' ts=' + timestamp + ' rid=' + requestId +
      ' sign=' + sign + ' round=' + roundId.slice(0, 8) + '…');
    const query = buildQuery({appId: VAULT_APP_ID, sceneCode: VAULT_SCENE, timestamp: timestamp,
      requestId: requestId, sign: sign, uc_param_str: UC_PARAM_STR, fve: FVE});
    const result = await http('POST', CORAL_HOST + API + '/vault/accept?' + query, {
      headers: {'Content-Type': 'application/json',
        'x-bx-sign-template': SIGN_TEMPLATE_HEADER, 'x-bx-body-md5': md5(body)},
      body: body});
    log('POST /v5/vault/accept(' + digitType + ') → ' + codeOf(result) +
      ' · digit=' + (result && result.data && result.data.digit));
    return result;
  }
  // 单条砸蛋：定位槽位 → 把该槽位下所有未完成的视频任务都补上（千位是 2 个）→ 摇一次
  async function runVaultTask(task, report) {
    const q = await guard('vault:' + task.id + '#query', report, () => vaultQuery());
    if (!q || !ok(q)) return;
    const data = q.data || {};
    const roundId = data.roundId;
    const states = data.digitStates || {};
    let slotName = null;
    let slot = null;
    Object.keys(states).forEach(k => {
      const s = states[k] || {};
      if ((s.taskIds || []).map(Number).indexOf(Number(task.id)) >= 0) { slotName = k; slot = s; }
    });
    if (!slotName) { warn('任务 ' + task.id + ' 不在砸蛋槽位里（今日可能已结束）'); return; }
    log('砸蛋 ' + slotName + ' · 已摇 ' + slot.rollTimes + '/' + slot.maxRollTimes +
      (slot.accepted ? ' · 已领取' : '') + ' · 槽位任务 ' + (slot.taskIds || []).join('+'));
    if (slot.accepted || Number(slot.rollTimes) >= Number(slot.maxRollTimes)) {
      log('砸蛋 ' + slotName + ' 本日已摇满或已领取，跳过');
      return;
    }
    // 千位挂两个任务：逐个补，已经 state=2 的跳过
    const ids = (slot.taskIds || []).map(Number);
    for (let i = 0; i < ids.length; i++) {
      const tid = ids[i];
      const known = (state.taskList || []).filter(t => Number(t.id) === tid)[0];
      if (known && Number(known.state) === 2) {
        log('槽位任务 ' + tid + ' 已完成，跳过');
        continue;
      }
      const t = await guard('vault:' + tid + '#trigger', report, () => vaultTriggerTask(tid));
      if (!t || !ok(t)) { warn('vault/trigger ' + tid + ' 未成功，本条停止'); return; }
    }
    const fresh = await vaultQuery();
    const now = fresh && fresh.data && fresh.data.digitStates && fresh.data.digitStates[slotName];
    if (now && (now.accepted || Number(now.rollTimes) >= Number(now.maxRollTimes))) {
      log('砸蛋 ' + slotName + ' 当前无需再摇（' + now.rollTimes + '/' + now.maxRollTimes + '）');
      return;
    }
    const a = await guard('vault:' + slotName + '#accept', report,
      () => vaultAccept((fresh && fresh.data && fresh.data.roundId) || roundId, slotName));
    if (a && ok(a)) log('砸蛋 ' + slotName + ' 开奖：' + (a.data && a.data.digit));
  }

  // ---------------- 台账（防重复提交） ----------------
  function readLedger() {
    try {
      const raw = localStorage.getItem(LEDGER_KEY);
      const v = raw ? JSON.parse(raw) : null;
      if (v && typeof v === 'object' && v.date === today()) return v;
    } catch (_) {}
    return {date: today(), signin: null, tasks: {}};
  }
  function writeLedger(v) {
    try { localStorage.setItem(LEDGER_KEY, JSON.stringify(v)); } catch (_) {}
  }
  function clearLedger() {
    try { localStorage.removeItem(LEDGER_KEY); } catch (_) {}
  }
  function ledgerMark(kind, key, value) {
    const v = readLedger();
    if (kind === 'signin') v.signin = value;
    else if (kind === 'task') v.tasks[key] = value;
    writeLedger(v);
  }
  function ledgerHas(kind, key) {
    const v = readLedger();
    if (kind === 'signin') return !!v.signin;
    if (kind === 'task') return !!v.tasks[key];
    return false;
  }
  function taskDoneCount(id) {
    const v = readLedger();
    const entry = v.tasks[id];
    const n = entry && Number(entry.count);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function taskCap(task) {
    const profile = task && TESTED_TASKS[String(task.id)];
    if (profile && profile.cap > 0) return profile.cap;
    const dayTarget = task && task.dayTimes && Number(task.dayTimes.target);
    if (Number.isFinite(dayTarget) && dayTarget > 0) return dayTarget;
    const target = Number(task && task.target);
    if (Number.isFinite(target) && target > 0) return target;
    return 1;
  }

  // 搜索任务的搜索词：服务端在 task.ext.words 下发候选词，优先取带跳转 url 的运营词
  function searchWordOf(task) {
    const raw = task && task.raw ? task.raw : task;
    const words = raw && raw.ext && Array.isArray(raw.ext.words) ? raw.ext.words : [];
    const usable = words.filter(w => w && w.name);
    if (!usable.length) return '';
    const op = usable.filter(w => w.tag === 'operation');
    const pool = op.length ? op : usable;
    return String(pool[Math.floor(Math.random() * pool.length)].name);
  }
  // 任务 ext：搜索类拼 word:<词>，其余为空（与抓包一致）
  function taskExt(task, profile) {
    if (profile && profile.extPrefix === 'word:') {
      const word = searchWordOf(task);
      return word ? 'word:' + word : '';
    }
    return '';
  }
  // 任务画像：优先用实测配置；其余任务若属于已打通的协议事件（同一 /v5/trigger 两段式），
  // 用服务端下发的 publishId + target 走通用参数，标「通用」
  const GENERIC_EVENTS = ['quark_motivational_video', 'quark_search_word_event',
    'quark_click_event', 'call_app_token'];
  // 「日常任务」整体套用「App 回调已完成 → 只发 award」流程，仅排除这四条
  const DAILY_MODULE = '日常任务';
  const DAILY_KEEP_IDS = [1787941, 1786364, 1788047, 1797302]; // 预约 / 看今日 / 做任务提现 / 一起攒金币
  function taskProfile(task) {
    if (!task) return null;
    const raw = task.raw || task;
    // sourceModule = 服务端原模块（面板可能把任务改挂到别的分类显示）；
    // 画像规则（日常任务 complete→award 等）必须按原模块判定，不能被显示分组带偏
    const mod = task.sourceModule || task.module || (task.attrs && task.attrs.module_name) || null;
    if (mod && NO_TRIGGER_MODULES.indexOf(String(mod)) >= 0) return null;
    // id 可能挂在外层（列表项）或 raw（resource 原始任务）上，两处都取，
    const taskId = Number(task.id !== undefined && task.id !== null ? task.id : (raw ? raw.id : NaN));
    if (NO_TRIGGER_IDS.indexOf(taskId) >= 0) return null;
    const fixed = TESTED_TASKS[String(task.id)];
    if (fixed) return fixed;
    const pid = raw && raw.publishId !== undefined && raw.publishId !== null ? Number(raw.publishId) : NaN;
    const target = raw ? Number(raw.target) : NaN;
    // 日常任务：除保留的 4 条外，按芭芭农场 baba_3rd_trigger_event 的做法，
    // 直接发 complete(value=target) 由服务端裁决（状态 0→1 后再 award），不要求先跳 App
    if (String(mod || '') === DAILY_MODULE && DAILY_KEEP_IDS.indexOf(Number(task.id)) < 0) {
      return {
        cap: 1,
        twoPhase: true,
        label: '通用',
        publishIdValue: Number.isFinite(pid) && pid > 0 ? pid : undefined,
        value: Number.isFinite(target) && target > 0 ? target : 1,
        extraParams: {biz_award_type: 'video'}
      };
    }
    if (!raw || GENERIC_EVENTS.indexOf(raw.event) < 0) return null;
    // 砸金蛋（vault）：真接口是 /v5/vault/trigger + /v5/vault/accept。
    // 千位槽位挂两个任务（4803369 + 4803643），合并成一条，点一次把两个都补上再摇一次。
    // 只有拿到原生签名材料（salt + 模板）才开放触发，否则保持「待调试」。
    if (String(mod || '') === '砸金蛋' && raw.event === 'quark_motivational_video') {
      if (!VAULT_READY()) return null;
      return {cap: 1, twoPhase: false, label: '砸蛋', vault: true};
    }
    const daily = raw.dayTimes && Number(raw.dayTimes.target);
    // 小游戏（extra 带 game_id）需要 complete→award；纯跳转类 App 任务由 App 回调置完成后只发 award
    const isGame = String(raw.extra || '').indexOf('game_id') >= 0;
    const multi = raw.taskType === 'everydayTimes' && raw.event !== 'call_app_token';
    return {
      // everydayTypes 按日次数；everyday / single_time 以及全部小游戏都是单次任务
      cap: multi ? (Number.isFinite(daily) && daily > 0 ? daily : 1) : 1,
      twoPhase: true,
      label: '通用',
      publishIdValue: Number.isFinite(pid) && pid > 0 ? pid : undefined,
      value: Number.isFinite(target) && target > 0 ? target : 1,
      awardOnly: raw.event === 'call_app_token' && !isGame,
      extPrefix: raw.event === 'quark_search_word_event' ? 'word:' : undefined
    };
  }
  // ---------------- 运行器 ----------------
  function newReport(mode) {
    return {version: VERSION, mode: mode, runId: uuid(), signinDay: today(), startedAt: new Date().toISOString(),
      finishedAt: null, steps: [], ok: true, stopReason: null, rewards: []};
  }
  function record(report, name, result, note) {
    const step = {
      name: name,
      ok: !!(result && result.ok),
      code: result && result.code ? result.code : (result && result.error ? 'ERR' : null),
      note: note || null,
      at: new Date().toISOString()
    };
    report.steps.push(step);
    if (!step.ok && step.name !== 'signin-skip') report.ok = false;
    return step;
  }
  // 一次运行内只做减法：有疑问的任务不再写；不改勾选、服务端进度或下次运行。
  function heldThisRun(report, task) {
    const key = taskSelectionId(task);
    return !!(key && report && report.heldTasks && report.heldTasks[key]);
  }
  function holdAutoTask(report, task, options, reason) {
    if (!options.requireSelected) return false;
    if (state.stop || report.stopReason) return true; // 全局停止不能降级为普通跳过。
    const key = taskSelectionId(task);
    if (key && !heldThisRun(report, task)) {
      if (!report.heldTasks) report.heldTasks = Object.create(null);
      report.heldTasks[key] = reason;
      log('任务 held：task=' + key + ' · 阶段=写入前阻止 · 原因=' + brief(reason) + '。后续轮次不再提交，保留勾选。');
      panelRenderStatus();
    }
    return true;
  }
  function positiveReceipt(r) {
    const n = r && r.amount;
    return (typeof n === 'number' || typeof n === 'string') && Number.isFinite(Number(n)) && Number(n) > 0;
  }
  function rewardList(result) {
    const prizes = result && result.data && Array.isArray(result.data.prizes) ? result.data.prizes : [];
    return prizes.filter(p => p && p.win).map(p => ({
      mark: p.rewardItem && p.rewardItem.mark,
      name: p.rewardItem && p.rewardItem.name,
      amount: p.rewardItem && p.rewardItem.amount
    }));
  }
  // 统一守护：记录步骤、累计奖励、命中风控码立即停；返回原始响应供上层判断
  async function guard(name, report, fn) {
    if (state.stop) { report.stopReason = report.stopReason || 'USER_STOP'; return null; }
    try {
      const result = await fn();
      record(report, name, {ok: ok(result), code: codeOf(result)});
      if (ok(result) && result.data && Array.isArray(result.data.prizes)) {
        report.rewards = report.rewards.concat(rewardList(result));
      }
      if (!ok(result)) {
        const code = codeOf(result);
        if (RISK_RE.test(code)) { state.stop = true; report.stopReason = 'RISK:' + code; }
      }
      return result;
    } catch (error) {
      const code = error && error.code ? error.code : 'ERR';
      record(report, name, {ok: false, error: brief(error && error.message)});
      report.ok = false;
      if (code === 'IDENTITY' || code === 'ACCOUNT_CHANGED' || RISK_RE.test(code)) {
        state.stop = true;
        report.stopReason = code;
      }
      failLog(name + ' 失败：' + brief(error && error.message || error));
      return null;
    }
  }

  // 只读链路
  async function runReadOnly(report) {
    let homeData = null, signinData = null, resourceData = null;
    await guard('readonly-home', report, async () => (homeData = await home()));
    await guard('readonly-signin', report, async () => (signinData = await signinQuery()));
    await guard('readonly-resource', report, async () => (resourceData = await resource()));
    report.snapshot = {
      coinBalance: homeData && homeData.data ? homeData.data.coinBalance : null,
      cashBalance: homeData && homeData.data ? homeData.data.cashBalance : null,
      minConvertCoin: homeData && homeData.data ? homeData.data.minConvertCoin : null,
      todaySigned: null, signDays: null,
      tomorrowCoin: null,
      videoTasks: null
    };
    state.tomorrowCoin = parseTomorrowCoin(homeData);
    state.tomorrowCoinChecked = true;
    report.snapshot.tomorrowCoin = state.tomorrowCoin;
    state.taskList = listVideoTasks(resourceData, ok(signinData) ? signinData : null);
    applySigninState(signinData, report);
    state.taskListReady = ok(resourceData) || state.taskList.length > 0;
    updateSelectedTaskCounts(report.snapshot);
    dumpTasksDigest(resourceData);
    log('快照：金币 ' + report.snapshot.coinBalance +
      ' · 签到 ' + signinStatusLabel(report.snapshot.todaySigned) +
      ' · 回流宝箱 ' + tomorrowCoinLabel(report.snapshot.tomorrowCoin) +
      ' · 待做任务 ' + (report.snapshot.videoTasks === null ? '-' : report.snapshot.videoTasks) + ' 条');
    return report.snapshot;
  }

  // 回流宝箱：服务端只允许领取当天 bizDate 一次；已领 / 发放中 / 需登录都不重复提交。
  async function runTomorrowCoin(report, options = {}) {
    if (state.stop) return;
    let tc = state.tomorrowCoin;
    if (!tc && !state.tomorrowCoinChecked) {
      const h = await guard('tomorrow-coin:home', report, () => home());
      tc = parseTomorrowCoin(h);
      state.tomorrowCoin = tc;
      state.tomorrowCoinChecked = true;
      if (report.snapshot) report.snapshot.tomorrowCoin = tc;
    }
    if (!tc) {
      log('回流宝箱：服务端未下发，跳过');
      return record(report, 'tomorrow-coin', {ok: true, code: 'NONE'}, '未下发回流宝箱');
    }
    if (tc.claimState === 'CLAIMED') {
      log('回流宝箱：今日已领取 +' + tc.todayCoins + '，跳过');
      return record(report, 'tomorrow-coin', {ok: true, code: 'ALREADY'});
    }
    if (tc.claimState !== 'CLAIMABLE') {
      log('回流宝箱：当前状态 ' + tc.claimState + '，本轮不提交');
      return record(report, 'tomorrow-coin', {ok: true, code: tc.claimState || 'SKIP'});
    }
    if (tc.bizDate !== tomorrowCoinBizDate()) {
      warn('回流宝箱日期已失效（' + tc.bizDate + ' ≠ ' + tomorrowCoinBizDate() + '），不提交');
      return record(report, 'tomorrow-coin', {ok: false, code: 'BIZ_DATE_STALE'}, '领取日期已失效');
    }
    log('领取回流宝箱：' + tc.bizDate + ' +' + tc.todayCoins + ' 金币');
    const result = await guard('tomorrow-coin:claim', report, () => tomorrowCoinClaim(tc.bizDate));
    if (!result || !ok(result)) return;
    const claimed = parseTomorrowCoinClaim(result, tc.bizDate);
    if (!claimed) {
      return record(report, 'tomorrow-coin', {ok: false, code: 'INVALID_RESPONSE'}, '宝箱领取响应格式错误');
    }
    state.tomorrowCoin = Object.assign({}, tc, claimed,
      {tomorrowCoins: tc.tomorrowCoins, taskBonusCoins: tc.taskBonusCoins});
    if (report.snapshot) report.snapshot.tomorrowCoin = state.tomorrowCoin;
    if (claimed.claimState === 'PROCESSING') {
      log('回流宝箱发放中：+' + claimed.todayCoins + ' 金币，稍后刷新确认');
      return record(report, 'tomorrow-coin', {ok: true, code: 'PROCESSING'});
    }
    report.rewards.push({mark: 'tomorrow_coin', name: '回流宝箱', amount: claimed.todayCoins});
    log('回流宝箱到账：+' + claimed.todayCoins + ' 金币');
    return record(report, 'tomorrow-coin', {ok: true, code: claimed.claimState});
  }

  // query 的状态在 data，VIDEO 登记的状态在 data.state；外层 OK 本身不是签到凭据。
  function signinState(result) {
    const data = result && result.data;
    if (!data || typeof data !== 'object') return null;
    const merged = Object.assign({}, data, data.state && typeof data.state === 'object' &&
      !Array.isArray(data.state) ? data.state : {});
    delete merged.state;
    return merged;
  }
  function signinStatusLabel(value) {
    return value === true ? '已完成' : value === false ? '未完成' : '未确认';
  }
  function applySigninState(result, report) {
    const data = ok(result) ? signinState(result) : null;
    state.todaySigned = data && typeof data.todaySigned === 'boolean' ? data.todaySigned : null;
    state.signDays = data ? [data.completeDays ?? null, data.signDays ?? data.currentStreak ?? null] : null;
    if (report) {
      if (!report.snapshot) report.snapshot = {};
      report.snapshot.todaySigned = state.todaySigned;
      report.snapshot.signDays = state.signDays;
      report.signinConfirmed = state.todaySigned === true; // 新 query 可恢复确认，但不解除 held/writes。
    }
    state.signinTaskId = data ? taskSelectionId(data.videoTaskId) : null;
    for (const source of [data && data.videoTaskId, data && data.videoTask]) {
      const tid = taskSelectionId(source);
      if (tid) signinSourceIds.add(tid);
    }
    if (data && data.videoTask) {
      const rows = listVideoTasks(null, {data});
      // query/sign 的视频对象比 resource 同 id 的副本新；动态换 id 也不留下旧签到视频。
      state.taskList = state.taskList.filter(t => !isSigninVideo(t) &&
        !rows.some(row => Number(row.id) === Number(t.id))).concat(rows);
    }
    state.signinVideoId = null; // 新协议不打开播放器，也不等待原页观看。
    updateSelectedTaskCounts(report && report.snapshot);
    return data;
  }
  function signinVideoStatus(task) {
    if (!task || task.state === undefined || task.state === null || task.state === '') return 'unknown';
    const st = Number(task.state);
    if (st === 2 || st === 7) return 'done';
    const progress = task.progress, target = task.target;
    if (st === 0 && progress !== undefined && progress !== null && progress !== '' &&
        target !== undefined && target !== null && target !== '' &&
        Number.isFinite(Number(progress)) && Number(progress) >= 0 &&
        Number.isFinite(Number(target)) && Number(target) > Number(progress)) return 'pending';
    return 'unknown';
  }
  function holdSignin(report, task, code, note) {
    report.signinHeld = report.signinHeld || code;
    holdAutoTask(report, task, {requireSelected: true}, note || code);
    return record(report, 'signin', {ok: false, code}, note);
  }
  // 单独签到、分类、全自动与任务行共用：动态视频 complete(空 body、无 publishId) → VIDEO 登记。
  // 只读确认可以重复；任一写入失败/结果不明后，本 report 后续轮次绝不重放，也不降级 NORMAL。
  const signinRuns = new WeakMap();
  async function runSignin(report, id, options = {}, beforeVideo) {
    if (signinRuns.has(report)) return signinRuns.get(report);
    const pending = runSigninChain(report, id, options, beforeVideo);
    signinRuns.set(report, pending);
    try { return await pending; } finally { signinRuns.delete(report); }
  }
  async function runSigninChain(report, id, options = {}, beforeVideo) {
    const dayKey = report.signinDay || today();
    const initial = id || await identity();
    const idSnap = {kps: initial.kps, ut: initial.ut};
    const checkContext = async task => {
      pilotGuard(dayKey, idSnap);
      await identity(true); // 不依赖五分钟凭证缓存判断写入前后的换号。
      pilotGuard(dayKey, idSnap);
      if (beforeVideo) beforeVideo();
      if (task && !taskSelected(task)) fail('SIGNIN_UNCHECKED', '签到视频已取消勾选，未继续提交');
    };
    await checkContext();
    const query = await guard('signin-query', report, () => signinQuery());
    await checkContext();
    const data = applySigninState(query, report);
    if (!data || typeof data.todaySigned !== 'boolean')
      return holdSignin(report, null, 'SIGNIN_STATUS_UNKNOWN', '未取得服务端当日签到状态');
    if (data.todaySigned === true) {
      report.signinConfirmed = true;
      ledgerMark('signin', null, {at: Date.now(), code: 'ALREADY'});
      log('服务端确认今日已签到；不再提交视频或签到');
      return record(report, 'signin', {ok: true, code: 'ALREADY'});
    }
    const tid = taskSelectionId(data.videoTaskId);
    const task = data.videoTask;
    if (!tid || !task || taskSelectionId(task) !== tid)
      return holdSignin(report, task, 'SIGNIN_VIDEO_UNKNOWN', '当次 videoTaskId/视频对象缺失或不匹配');
    if (options.taskId != null && taskSelectionId(options.taskId) !== tid)
      return holdSignin(report, task, 'SIGNIN_TASK_CHANGED', '签到任务 id 已变化，请刷新后重试');
    if (!taskSelected(task))
      return record(report, 'signin-skip', {ok: true, code: 'UNCHECKED'}, '签到视频未勾选，不提交任何签到写入');
    if (task.event !== 'quark_motivational_video')
      return holdSignin(report, task, 'SIGNIN_EVENT_UNSUPPORTED', '未确认的签到视频 event，不走通用任务写入');
    if (report.signinHeld || heldThisRun(report, task)) return;
    const status = signinVideoStatus(task);
    if (status === 'unknown')
      return holdSignin(report, task, 'SIGNIN_VIDEO_STATUS_UNKNOWN', '签到视频状态未知，不推算完成进度');
    const writes = report.signinWrites || (report.signinWrites = {});
    if (status === 'pending') {
      if (writes.complete) return holdSignin(report, task, 'SIGNIN_WRITE_HELD', '本轮视频已提交，不自动重放');
      await checkContext(task);
      writes.complete = true;
      const complete = await guard('signin-video:' + tid + '#complete', report,
        () => trigger(Number(tid), 'complete', 1, undefined, undefined, undefined, () => checkContext(task)));
      // 奖励是这次请求的真实回执；即使随后停止/取消/换号，也不丢掉已返回的金额。
      const rewards = ok(complete) ? rewardList(complete).filter(positiveReceipt) : [];
      if (rewards.length) {
        report.taskRewards = report.taskRewards || {};
        report.taskRewards[tid] = (report.taskRewards[tid] || 0) +
          rewards.reduce((sum, r) => sum + Number(r.amount), 0);
      }
      await checkContext(task);
      if (!complete || !ok(complete))
        return holdSignin(report, task, 'SIGNIN_VIDEO_UNCONFIRMED', '视频提交失败或结果未知，本轮不重试');
      const cdata = complete.data || {}, cur = cdata.curTask;
      const curState = cur && cur.state != null ? Number(cur.state) : Number(cdata.state);
      const progress = cur && cur.progress;
      const target = cur && cur.target != null ? cur.target : task.target;
      const progressDone = progress !== undefined && progress !== null && progress !== '' &&
        Number.isFinite(Number(progress)) && Number.isFinite(Number(target)) && Number(target) > 0 &&
        Number(progress) >= Number(target);
      const confirmed = cur && taskSelectionId(cur) === tid &&
        (curState === 2 || curState === 7) && progressDone;
      const fresh = cur && taskSelectionId(cur) === tid ? Object.assign({}, task, cur) : task;
      if (fresh !== task) {
        if (Number.isFinite(curState)) fresh.state = curState;
        applySigninState({success: true, code: 'OK', data: Object.assign({}, data, {videoTask: fresh})}, report);
      }
      if (!confirmed || !rewards.length)
        return holdSignin(report, task, 'SIGNIN_VIDEO_UNCONFIRMED', '未同时确认视频完成状态与实际奖励，不登记 VIDEO');
      ledgerMark('task', tid, {at: Date.now(), count: Number(fresh.progress) || 1, cap: 1,
        code: 'OK', lastState: curState});
      log('签到视频实际奖励：' + rewards.map(r => r.mark + '×' + r.amount).join('、'));
    }
    if (writes.sign) return holdSignin(report, task, 'SIGNIN_WRITE_HELD', '本轮 VIDEO 已提交，不自动重放');
    await checkContext(task);
    writes.sign = true;
    const result = await guard('signin-video-sign', report,
      () => signinSign({mode: 'VIDEO', beforeSend: () => checkContext(task)}));
    await checkContext(task);
    if (!result || !ok(result))
      return holdSignin(report, task, 'SIGNIN_UNCONFIRMED', 'VIDEO 登记失败或结果未知，本轮不重试');
    const nested = result.data && result.data.state;
    if (nested && typeof nested.todaySigned === 'boolean') applySigninState(result, report);
    if (!nested || nested.todaySigned !== true) {
      const fresh = await guard('signin-confirm', report, () => signinQuery());
      await checkContext(task);
      applySigninState(fresh, report);
    }
    if (state.todaySigned !== true)
      return holdSignin(report, task, 'SIGNIN_UNCONFIRMED', '服务端未确认 todaySigned=true，不写签到台账');
    report.signinConfirmed = true;
    ledgerMark('signin', null, {at: Date.now(), code: 'VIDEO'});
    log('服务端确认 VIDEO 签到完成：' + brief(result.data && result.data.signDate));
    return record(report, 'signin', {ok: true, code: 'VIDEO'});
  }
  function isSigninVideo(t) {
    return !!t && (t.signinSource === true || signinSourceIds.has(taskSelectionId(t)) ||
      (state.signinTaskId != null && taskSelectionId(t) === state.signinTaskId) ||
      (displayTaskModule(t) === '签到' && t.event === 'quark_motivational_video'));
  }
  function pendingSigninVideo(t) {
    return isSigninVideo(t) && taskSelected(t) && state.todaySigned !== true &&
      t.event === 'quark_motivational_video' && signinVideoStatus(t.raw || t) !== 'unknown';
  }
  function offerSigninVideo(report, task, fromButton) {
    state.signinVideoId = task.id;
    const opened = fromButton && presentOriginalSigninVideo(task);
    const note = opened ? '已请求打开原页签到视频，观看结果以刷新为准' : '签到视频待观看：请在福利中心原页的签到区点「看视频」';
    log(note);
    return record(report, 'signin-video', {ok: true, code: 'AWAITING_VIEW'}, note);
  }
  // 「签到」分类任务：与日常/小游戏一键同构，逐条走任务行流程（runOneVideoTask），
  // 签到视频由共用日签链处理一次；这里仅保留其余签到分类任务。
  async function runSigninCategoryTasks(report, options = {}) {
    const current = await refreshTaskList({requireSignin: true});
    if (state.stop) return;
    if (!current) return record(report, 'signin-category', {ok: false, code: 'STATUS_UNKNOWN'}, '未取得新的签到任务状态');
    const onlyId = options.taskId == null ? null : Number(options.taskId);
    const list = tasksInDisplayModule(selectedTaskRows(current), '签到').filter(t =>
      !isSigninVideo(t) && (onlyId === null || Number(t.id) === onlyId) &&
      (onlyId !== null || (!taskIsDone(t) && effectiveDone(t) < effectiveCap(t, taskProfile(t)))));
    if (!list.length) return record(report, 'signin-category', {ok: true, code: 'NONE'}, '签到分类没有待办任务');
    log('签到分类：' + list.length + ' 条待提交 → ' +
      list.map(t => t.id + '（' + brief(t.name) + '）').join('、'));
    for (let i = 0; i < list.length; i++) {
      if (state.stop) break;
      const t = list[i];
      if (!taskSelected(t)) continue;
      const cap = effectiveCap(t, taskProfile(t));
      log('签到 ' + (i + 1) + '/' + list.length + '：' + t.id + ' ' + brief(t.name));
      await runOneVideoTask(t, report, {
        maxRoundsPerTask: Math.max(1, cap - effectiveDone(t)),
        gapMin: options.gapMin,
        gapMax: options.gapMax,
        requireSelected: true,
        openSigninVideo: options.openSigninVideo === true
      });
    }
  }
  // 「签到」分类是唯一业务入口：快捷按钮与全自动不再分别编排日签和分类任务。
  async function runSigninGroup(report, id, options = {}, beforeVideo) {
    if (state.stop) return;
    const signed = await runSignin(report, id, options, beforeVideo);
    if (!signed || !signed.ok || state.stop) return;
    if (beforeVideo) beforeVideo();
    if (tasksInDisplayModule(state.taskList, '签到').some(t => !isSigninVideo(t) &&
        taskSelected(t) && (options.taskId == null || Number(t.id) === Number(options.taskId))))
      await runSigninCategoryTasks(report, options);
    return signed;
  }

  // 激励视频任务
  function collectVideoTasks(resourceResult, signinResult) {
    const seen = new Set();
    const list = [];
    // Reuse the detailed UI list so automatic video batches follow the visible category overrides.
    const displayed = listVideoTasks(resourceResult, signinResult);
    for (const task of displayed) {
      const moduleName = displayTaskModule(task);
      const raw = task.raw || task;
      if (NO_TRIGGER_MODULES.indexOf(moduleName) >= 0 || moduleName === DAILY_MODULE) continue;
      const runnable = ['quark_motivational_video', 'quark_search_word_event',
        'quark_click_event', 'call_app_token'].includes(task.event);
      if (!runnable || !taskSelected(task) || !taskVisible(raw) || Number(task.state) !== 0 ||
          !(task.target === undefined || task.target === null || task.progress < task.target) || seen.has(task.id)) continue;
      seen.add(task.id); list.push(task);
    }
    return list;
  }
  // 面板任务列表：按页面模块分组列出任务（含已完成、未实现的任务）
  // 已实现：quark_motivational_video（视频/广告）、quark_search_word_event（搜索浏览）、
  // quark_click_event（点击类，如看今日热搜新闻）；没有抓包画像的任务只标「待调试」
  function listVideoTasks(resourceResult, signinResult) {
    const byId = {};
    const list = [];
    const push = (t, moduleName, signinSource = false) => {
      if (!t) return;
      // 上限以服务端 dayTimes.target 为准（会调整），缺失时用画像 cap
      const sourceModule = moduleName || '其他';
      // 面板分组覆盖：看视频领金币(1797267) / 一起攒金币兑现金(1797302) / 看视频金币轻松赚(1786329)
      // 服务端挂在原模块下，这里只改显示分组，画像仍按原模块算
      const displayModule = MODULE_OVERRIDES[String(t.id)] || sourceModule;
      const exist = byId[Number(t.id)];
      if (exist) {
        // 同一任务可能同时挂在两个模块（1786329：砸金蛋 + 大奖任务）。
        // 大奖任务那份带 publishId=11252，优先用它；否则保留先出现的那份。
        if (signinSource || (displayModule === '大奖任务' && exist.module !== '大奖任务')) {
          exist.module = displayModule;
          exist.sourceModule = sourceModule;
          exist.signinSource = signinSource;
          exist.event = t.event;
          exist.raw = t;
          exist.state = Number(t.state);
          exist.progress = t.progress === undefined ? null : t.progress;
          exist.target = t.target === undefined ? null : t.target;
          exist.dayTimes = t.dayTimes || null;
          exist.dayTarget = t.dayTimes && t.dayTimes.target !== undefined ? Number(t.dayTimes.target) : null;
          exist.dayProgress = t.dayTimes && t.dayTimes.progress !== undefined ? Number(t.dayTimes.progress) : null;
          const p2 = taskProfile(exist);
          exist.cap = effectiveCap(exist, p2);
          exist.done = effectiveDone(exist);
        }
        return;
      }
      const profile = taskProfile({raw: t, module: sourceModule});
      const cap = effectiveCap(t, profile);
      const entry = {
        id: Number(t.id),
        name: String(NAME_OVERRIDES[String(t.id)] || t.name || ''),
        event: t.event,
        module: displayModule,
        sourceModule: sourceModule,
        signinSource,
        state: Number(t.state),
        progress: t.progress === undefined ? null : t.progress,
        target: t.target === undefined ? null : t.target,
        times: t.times === undefined ? null : t.times,
        dayTarget: t.dayTimes && t.dayTimes.target !== undefined ? Number(t.dayTimes.target) : null,
        dayProgress: t.dayTimes && t.dayTimes.progress !== undefined ? Number(t.dayTimes.progress) : null,
        dayTimes: t.dayTimes || null,
        mark: (t.rewardItems && t.rewardItems[0] && t.rewardItems[0].mark) || null,
        cap: cap,
        done: 0,
        raw: t
      };
      entry.done = effectiveDone(entry);
      byId[entry.id] = entry;
      list.push(entry);
    };
    const content = resourceResult && resourceResult.data && Array.isArray(resourceResult.data.content)
      ? resourceResult.data.content : [];
    content.forEach(m => {
      const moduleName = (m.attributes && m.attributes.module_name) || '其他';
      (m.taskList || []).forEach(t => { if (taskVisible(t)) push(t, moduleName); });
    });
    const sd = signinState(signinResult);
    const sv = sd && sd.videoTask;
    if (sv && sv.event) push(sv, '签到', true);
    return list;
  }
  // 诊断：把全部任务的协议关键字段写进模块日志（Qfp 文件），用于补未抓包任务的画像
  function dumpTasksDigest(res) {
    if (state.tasksDumped) return;
    try {
      const content = res && res.data && Array.isArray(res.data.content) ? res.data.content : [];
      if (!content.length) return;
      content.forEach(m => {
        const moduleName = (m.attributes && m.attributes.module_name) || '';
        (m.taskList || []).forEach(t => {
          if (!t) return;
          pushLog('INF', '[TASK] #' + t.id + ' ' + brief(t.name) +
            ' | ' + moduleName + ' | ' + (t.event || '-') +
            ' | s' + t.state +
            (t.progress !== undefined ? ' p' + t.progress : '') +
            (t.target !== undefined ? '/' + t.target : '') +
            (t.publishId !== undefined ? ' pid' + t.publishId : ''));
        });
      });
      state.tasksDumped = true;
    } catch (_) {}
  }
  // 只刷新任务列表（只读请求）
  // 连续提交后 WebView 偶发 fetch 被中断（Failed to fetch），属网络层瞬时失败：
  // 自动重试一次，仍失败才记日志，不影响已完成的写操作结果。
  async function refreshTaskList(options = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await resource();
        const signin = await signinQuery();
        if (options.requireSignin && (!ok(res) || !ok(signin))) return null;
        applySigninState(signin, state.report);
        if (ok(res)) {
          state.taskList = listVideoTasks(res, ok(signin) ? signin : null);
          state.taskListReady = true;
          if (ok(signin) && !state.taskList.some(t => t.id === state.signinVideoId)) state.signinVideoId = null;
          updateSelectedTaskCounts();
        }
        dumpTasksDigest(res);
        return state.taskList;
      } catch (error) {
        if (attempt === 0) {
          log('刷新任务列表中断（' + brief(error && error.message) + '），800ms 后重试一次');
          await sleep(800);
          continue;
        }
        warn('刷新任务列表失败：' + brief(error && error.message) + '（可手动点「刷新数据」）');
      }
    }
    return options.requireSignin ? null : state.taskList;
  }
  // 搜索类任务参数已在抓包中确认（value=2、ext=word:<词>、publishId=11052），
  // 与视频任务共用 runOneVideoTask，不再需要单独的试探入口。
  // 服务端真实进度：手操、协议提交都会累进 dayTimes.progress，比本地台账权威
  function serverProgress(task) {
    if (task && task.dayTimes && Number.isFinite(Number(task.dayTimes.progress))) return Number(task.dayTimes.progress);
    if (task && Number.isFinite(Number(task.dayProgress))) return Number(task.dayProgress);
    return 0;
  }
  // 有效进度：服务端进度权威。服务端明确下发了 progress（哪怕是 0）就以它为准，
  // 只有服务端完全没给进度字段时才回落到本地台账——否则「一次 award 失败被误记台账」
  // 会把任务永久判成已满，按钮变灰点不动（美团 1792181 就是这个原因）。
  function effectiveDone(task) {
    const raw = task && task.raw ? task.raw : task;
    const dt = raw && raw.dayTimes;
    if (dt && dt.progress !== undefined && dt.progress !== null && Number.isFinite(Number(dt.progress))) {
      return Number(dt.progress);
    }
    if (raw && raw.progress !== undefined && raw.progress !== null && Number.isFinite(Number(raw.progress))) {
      return Number(raw.progress);
    }
    if (task && task.dayProgress !== undefined && task.dayProgress !== null && Number.isFinite(Number(task.dayProgress))) {
      return Number(task.dayProgress);
    }
    return taskDoneCount(task && task.id);
  }
  // 当日上限：服务端 dayTimes.target 权威（会随活动调整，如 10→15）；
  // 没有下发时才回落到实测画像的 cap。
  function effectiveCap(task, profile) {
    const raw = task && task.raw ? task.raw : task;
    // 砸蛋：一次点击=补齐槽位视频任务+摇一次；服务端 dayTimes.target=100 是广告累计，不是连发次数
    if (profile && profile.vault) return 1;
    const day = raw && raw.dayTimes && Number(raw.dayTimes.target);
    if (Number.isFinite(day) && day > 0) return day;
    if (profile && Number.isFinite(Number(profile.cap)) && Number(profile.cap) > 0) return Number(profile.cap);
    return taskCap(task);
  }
  // 单条视频任务：complete → 需要时 award → 按 nextTask/dayTimes 循环
  // dailyCap=当日上限（服务端优先，其次抓包画像）；roundLimit=本次最多跑几轮
  async function runOneVideoTask(task, report, options) {
    options = options || {};
    if (options.requireSelected && !taskSelected(task)) { log('任务 ' + task.id + ' 已取消勾选，跳过'); return; }
    if (options.requireSelected && (state.stop || report.stopReason || heldThisRun(report, task))) return;
    const hold = reason => holdAutoTask(report, task, options, reason);
    const noReceipt = items => !items.some(positiveReceipt) && hold('奖励未确认');
    // 签到任务行也查询当次动态 id，不能绕开 VIDEO 链或走通用 complete→award。
    if (isSigninVideo(task))
      return runSigninGroup(report, await identity(), Object.assign({}, options, {taskId: task.id}));
    const profile = taskProfile(task);
    if (!profile) return record(report, 'task:' + task.id, {ok: false, code: 'UNSUPPORTED_TASK'}, '任务来源或事件未确认，不提交');
    // 砸金蛋：走 vault 专用链路（补槽位视频任务 + 摇一次）
    if (profile && profile.vault) {
      await runVaultTask(task, report);
      return;
    }
    const dailyCap = effectiveCap(task, profile);
    const roundLimit = Number.isSafeInteger(options.maxRoundsPerTask) ? options.maxRoundsPerTask : dailyCap;
    let done = effectiveDone(task);
    const remaining = Math.max(0, dailyCap - done);
    if (done >= dailyCap) {
      log('任务 ' + task.id + ' 已达当日上限 ' + done + '/' + dailyCap +
        '（服务端 ' + serverProgress(task) + '，本机台账 ' + taskDoneCount(task.id) + '；' +
        '若页面显示进度更低，点页面刷新/下拉刷新后对照）');
      return;
    }
    log('任务 ' + task.id + ' 余量 ' + remaining + ' 次（服务端 ' + serverProgress(task) + '，本机 ' + taskDoneCount(task.id) + '）');
    const publishId = options.publishId !== undefined && options.publishId !== null
      ? options.publishId
      : (profile && profile.publishIdValue ? profile.publishIdValue : undefined);
    if (publishId) log('任务 ' + task.id + ' 带 publishId=' + publishId);
    // 抓包约定：value=本次上报计数（搜索任务=2），ext=任务附加信息（搜索任务=word:<词>）
    const triggerValue = profile && Number.isFinite(Number(profile.value)) ? Number(profile.value) : 1;
    const triggerExt = taskExt(task, profile);
    const triggerExtra = profile && profile.extraParams ? profile.extraParams : undefined;
    if (triggerExt) log('任务 ' + task.id + ' 带 ext=' + triggerExt);
    const gapMin = Number.isSafeInteger(options.gapMin) ? options.gapMin : TASK_GAP_MIN_MS;
    const gapMax = Number.isSafeInteger(options.gapMax) ? options.gapMax : TASK_GAP_MAX_MS;
    // 任务处于待领奖(state=1)时严禁再发 complete：服务端会把任务打成 state=3 并丢弃奖励，
    // 正确动作是先 award 把已有奖励领掉，再按 nextTask 决定是否继续。
    if (Number(task.state) === 1) {
      if (state.stop || (options.requireSelected && !taskSelected(task))) return;
      log('任务 ' + task.id + ' 当前待领奖(state=1)，先执行 award，跳过 complete');
      const pending = await guard('task:' + task.id + '#award:pending', report,
        () => trigger(task.id, 'award', triggerValue, publishId, triggerExt, triggerExtra));
      if (!pending || !ok(pending)) { hold('本次结果未确认'); return; }
      const pdata = pending.data || {};
      const pendingRewards = rewardList(pending);
      if (noReceipt(pendingRewards)) return;
      if (pendingRewards.length) {
        report.taskRewards = report.taskRewards || {};
        report.taskRewards[task.id] = (report.taskRewards[task.id] || 0) +
          pendingRewards.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
        log('任务 ' + task.id + ' 待领奖到账：' + pendingRewards.map(g => g.mark + '×' + g.amount).join('、'));
      }
      const pnext = pdata.nextTask;
      ledgerMark('task', task.id, {
        at: Date.now(), count: effectiveDone(task), cap: dailyCap,
        code: 'OK', lastState: Number(pdata.state)
      });
      if (!pnext || Number(pnext.state) !== 0) { log('任务 ' + task.id + ' 领奖后无后续轮次，结束'); return; }
      task = Object.assign({}, task, {state: Number(pnext.state)});
      done = Math.max(done, effectiveDone(task));
    }
    if ([2, 3, 7].indexOf(Number(task.state)) >= 0) {
      log('任务 ' + task.id + ' 当前状态 ' + task.state + '（2 已完成 / 3 失效 / 7 今日已满），不再提交');
      return;
    }
    // 跳转类 App 任务（call_app_token 且非小游戏）：App 回调已把服务端置完成，只发 award
    if (profile && profile.awardOnly) {
      if (state.stop || (options.requireSelected && !taskSelected(task))) return;
      // state=0 说明 App 侧还没完成（页面上仍是「去完成」），此时发 award 只会拿到 state=0
      if (Number(task.state) === 0) {
        log('任务 ' + task.id + ' 还未完成 App 跳转：请先在页面上点「去完成」，跳转并返回、按钮变成「领取」后再点触发');
        return;
      }
      log('任务 ' + task.id + ' 属于「回调已完成、直接领奖」类型，直接 award');
      const award = await guard('task:' + task.id + '#award:direct', report,
        () => trigger(task.id, 'award', triggerValue, publishId, triggerExt, triggerExtra));
      if (!award || !ok(award)) { hold('本次结果未确认'); return; }
      const adata = award.data || {};
      const rewards = rewardList(award);
      if (noReceipt(rewards)) return;
      if (rewards.length) {
        report.taskRewards = report.taskRewards || {};
        report.taskRewards[task.id] = (report.taskRewards[task.id] || 0) +
          rewards.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
        log('任务 ' + task.id + ' 到账：' + rewards.map(g => g.mark + '×' + g.amount).join('、'));
      } else if (Number(adata.state) === 0) {
        log('任务 ' + task.id + ' 仍未完成：请先在页面上点「去完成」，跳转并返回后再点触发');
        // 没完成就绝不写台账：写进去按钮会被判成「已达上限」变灰，只能清缓存才恢复
        return;
      } else {
        log('任务 ' + task.id + ' 无奖励字段（state=' + adata.state + '）');
      }
      ledgerMark('task', task.id, {
        at: Date.now(), count: dailyCap, cap: dailyCap, code: 'OK', lastState: Number(adata.state)
      });
      return;
    }
    let rounds = 0;
    while (done < dailyCap && rounds < roundLimit) {
      if (state.stop || (options.requireSelected && !taskSelected(task))) return;
      const round = done + 1;
      const gap = rand(gapMin, gapMax);
      log('等待 ' + Math.round(gap / 1000) + ' 秒后提交 ' + task.id + ' 第 ' + round + '/' + dailyCap + ' 次（' + brief(task.name) + '）');
      await sleep(gap);
      if (state.stop || (options.requireSelected && !taskSelected(task))) return;
      const complete = await guard('task:' + task.id + '#complete:' + round, report,
        () => trigger(task.id, 'complete', triggerValue, publishId, triggerExt, triggerExtra));
      if (!complete || !ok(complete)) {
        if (complete && codeOf(complete) === 'TASK_NOT_FOUND' && !publishId) {
          warn('任务 ' + task.id + ' 返回 TASK_NOT_FOUND：这类任务通常要求带 publishId（广告位常量），需抓包确认后再测');
        } else if (report.steps.length && /HTTP_TIMEOUT|HTTP_NETWORK/.test(String(report.steps[report.steps.length - 1].code || ''))) {
          warn('第 ' + round + ' 次提交结果未知（超时/网络异常），已停止本轮；不自动重发，下次运行以服务端进度为准');
        }
        hold('本次结果未确认');
        return;
      }
      let data = complete.data || {};
      let rewards = rewardList(complete);
      const stateOf = d => Number(d && (d.state !== undefined && d.state !== null ? d.state : (d.curTask && d.curTask.state)));
      if (stateOf(data) === 3) {
        warn('任务 ' + task.id + ' complete 返回 state=3（任务失效）：通常是提交时任务已处于待领奖/已领状态，' +
          '先刷新列表确认 state，待领奖应直接 award');
        hold('任务状态已失效');
        return;
      }
      // state=1 表示待领奖，必须再发一次 award
      if (stateOf(data) === 1) {
        await sleep(rand(800, 1600));
        if (state.stop || (options.requireSelected && !taskSelected(task))) return;
        const award = await guard('task:' + task.id + '#award:' + round, report,
          () => trigger(task.id, 'award', triggerValue, publishId, triggerExt, triggerExtra));
        if (!award || !ok(award)) { hold('本次结果未确认'); return; }
        rewards = rewards.concat(rewardList(award));
        data = award.data || data;
      }
      // 等本项已有步骤结束后再看回执；仅缺少明细不等于一定没到账，但不能据此推算本机进度。
      if (noReceipt(rewards)) return;
      if (stateOf(data) === 0 && !rewards.length) {
        warn('任务 ' + task.id + ' 状态未变且未见奖励，未记本地进度');
        return;
      }
      // 响应内最新进度优先于本地累加，保证中断后重发不重复、不漏算
      const fresh = serverProgress(data && data.curTask);
      done = Math.max(round, fresh);
      rounds += 1;
      ledgerMark('task', task.id, {
        at: Date.now(),
        count: done,
        cap: dailyCap,
        code: ok(complete) ? 'OK' : codeOf(complete),
        lastState: stateOf(data)
      });
      if (rewards.length) {
        report.taskRewards = report.taskRewards || {};
        report.taskRewards[task.id] = (report.taskRewards[task.id] || 0) + rewards.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
        log('任务 ' + task.id + ' 第 ' + done + ' 次到账：' + rewards.map(g => g.mark + '×' + g.amount).join('、'));
      } else {
        log('任务 ' + task.id + ' 第 ' + done + ' 次无奖励字段（state=' + stateOf(data) + '）');
      }
      const next = data.nextTask;
      if (!next || Number(next.state) !== 0) { log('任务 ' + task.id + ' 无后续轮次，结束'); return; }
    }
  }
  async function runVideos(report, options) {
    const limit = Number.isSafeInteger(options.maxVideos) ? options.maxVideos : 9;
    const res = await resource();
    record(report, 'videos-resource', {ok: ok(res), code: codeOf(res)});
    if (!ok(res)) return;
    const signin = await signinQuery();
    const tasks = selectedTaskRows(collectVideoTasks(res, signin))
      .filter(t => effectiveDone(t) < effectiveCap(t, taskProfile(t)))
      .slice(0, limit);
    if (!tasks.length) {
      log('没有可提交的视频任务');
      return record(report, 'videos', {ok: true, code: 'NONE'}, '无待办任务');
    }
    log('视频任务待提交 ' + tasks.length + ' 条：' + tasks.map(t => {
      const c = effectiveCap(t, taskProfile(t));
      return t.id + '（余 ' + (c - effectiveDone(t)) + '/' + c + '）';
    }).join('、'));
    for (let i = 0; i < tasks.length; i++) {
      if (state.stop) break;
      await runOneVideoTask(tasks[i], report, Object.assign({}, options, {requireSelected: true}));
    }
  }
  // 小游戏一键：只跑「小游戏任务」模块，逐条提交，单条失败不影响后续
  async function runGames(report, options) {
    await refreshTaskList();
    const games = selectedTaskRows(state.taskList || []).filter(t =>
      String(t.module || '') === '小游戏任务' &&
      !!taskProfile(t) &&
      !taskIsDone(t) &&
      effectiveDone(t) < effectiveCap(t, taskProfile(t)));
    if (!games.length) {
      log('小游戏任务没有可提交的条目');
      return record(report, 'games', {ok: true, code: 'NONE'}, '无待办任务');
    }
    log('小游戏一键：' + games.length + ' 条待提交 → ' +
      games.map(t => t.id + '（' + brief(t.name) + '）').join('、'));
    for (let i = 0; i < games.length; i++) {
      if (state.stop) break;
      const t = games[i];
      if (!taskSelected(t)) continue;
      log('小游戏 ' + (i + 1) + '/' + games.length + '：' + t.id + ' ' + brief(t.name));
      const cap = effectiveCap(t, taskProfile(t));
      await runOneVideoTask(t, report, {
        maxRoundsPerTask: Math.max(1, cap - effectiveDone(t)),
        gapMin: options.gapMin,
        gapMax: options.gapMax,
        requireSelected: true
      });
    }
  }

  function shouldSkipIdleExternalTask(task, options) {
    if (!options || !options.skipJumpZero || !task || String(task.event) !== 'call_app_token' ||
        Number(task.state) !== 0) return false;
    const profile = taskProfile(task);
    return !!(profile && profile.awardOnly && !profile.autoCompleteFromIdle);
  }
  // 日常任务一键：只跑服务端原属于「日常任务」的可触发任务（面板把它们挪到别的分类也照样覆盖），
  // 逐条走 complete→award，单条失败/未生效不影响后续
  async function runDaily(report, options) {
    await refreshTaskList();
    const daily = tasksInDisplayModule(selectedTaskRows(state.taskList || []), DAILY_MODULE).filter(t =>
      !!taskProfile(t) &&
      !taskIsDone(t) &&
      effectiveDone(t) < effectiveCap(t, taskProfile(t)) &&
      !shouldSkipIdleExternalTask(t, options));
    if (!daily.length) {
      log('日常任务没有可提交的条目');
      return record(report, 'daily', {ok: true, code: 'NONE'}, '无待办任务');
    }
    log('日常任务一键：' + daily.length + ' 条待提交 → ' +
      daily.map(t => t.id + '（' + brief(t.name) + '）').join('、'));
    for (let i = 0; i < daily.length; i++) {
      if (state.stop) break;
      const t = daily[i];
      if (!taskSelected(t)) continue;
      log('日常 ' + (i + 1) + '/' + daily.length + '：' + t.id + ' ' + brief(t.name));
      const cap = effectiveCap(t, taskProfile(t));
      await runOneVideoTask(t, report, {
        maxRoundsPerTask: Math.max(1, cap - effectiveDone(t)),
        gapMin: options.gapMin,
        gapMax: options.gapMax,
        requireSelected: true
      });
    }
  }

  // ---------------- 全自动编排（风险机制按芭芭农场 businessCheck 同构） ----------------
  // 每步之间检查：停止请求 / 页面与前台 / 日期 / 账号凭证，任一变化立即抛错终止本轮编排
  function pilotGuard(dayKey, idSnap) {
    if (state.stop) fail('USER_STOP', '已请求停止，后续步骤取消');
    if (!isWelfare() || document.hidden) fail('PAGE_CHANGED', '页面已变化或不在前台；未继续提交');
    if (today() !== dayKey) fail('DAY_CHANGED', '本地日期已变化；旧编排停止');
    if (idSnap && (state.accountChanged || !state.identity ||
        state.identity.kps !== idSnap.kps || state.identity.ut !== idSnap.ut)) {
      fail('ACCOUNT_CHANGED', '账号已变化；旧编排停止');
    }
  }
  // 大奖任务：只跑「大奖任务」模块里有画像、未完成、有剩余的任务（含从日常任务挪来的两条）
  async function runBigAward(report, options) {
    await refreshTaskList();
    const list = selectedTaskRows(state.taskList || []).filter(t =>
      String(t.module || '') === '大奖任务' &&
      !!taskProfile(t) &&
      !taskIsDone(t) &&
      effectiveDone(t) < effectiveCap(t, taskProfile(t)));
    if (!list.length) {
      log('大奖任务没有可提交的条目');
      return record(report, 'bigaward', {ok: true, code: 'NONE'}, '无待办任务');
    }
    log('大奖任务：' + list.length + ' 条待提交 → ' +
      list.map(t => t.id + '（' + brief(t.name) + '）').join('、'));
    for (let i = 0; i < list.length; i++) {
      if (state.stop) break;
      const t = list[i];
      if (!taskSelected(t)) continue;
      const cap = effectiveCap(t, taskProfile(t));
      log('大奖 ' + (i + 1) + '/' + list.length + '：' + t.id + ' ' + brief(t.name));
      await runOneVideoTask(t, report, {
        maxRoundsPerTask: Math.max(1, cap - effectiveDone(t)),
        gapMin: options.gapMin,
        gapMax: options.gapMax,
        requireSelected: true
      });
    }
  }
  // 搜索：只跑「搜索领红包」模块（quark_search_word_event，如 1786365）
  async function runSearch(report, options) {
    await refreshTaskList();
    const list = selectedTaskRows(state.taskList || []).filter(t =>
      String(t.module || '') === '搜索领红包' &&
      !!taskProfile(t) &&
      !taskIsDone(t) &&
      effectiveDone(t) < effectiveCap(t, taskProfile(t)));
    if (!list.length) {
      log('搜索任务没有可提交的条目');
      return record(report, 'search', {ok: true, code: 'NONE'}, '无待办任务');
    }
    log('搜索任务：' + list.length + ' 条待提交 → ' +
      list.map(t => t.id + '（' + brief(t.name) + '）').join('、'));
    for (let i = 0; i < list.length; i++) {
      if (state.stop) break;
      const t = list[i];
      if (!taskSelected(t)) continue;
      const cap = effectiveCap(t, taskProfile(t));
      log('搜索 ' + (i + 1) + '/' + list.length + '：' + t.id + ' ' + brief(t.name));
      await runOneVideoTask(t, report, {
        maxRoundsPerTask: Math.max(1, cap - effectiveDone(t)),
        gapMin: options.gapMin,
        gapMax: options.gapMax,
        requireSelected: true
      });
    }
  }
  // 提前收工判断与执行批次共用选择状态及 UI 分类；延后跳转的外部 App 任务不阻止收工。
  async function pilotNothingLeft() {
    const tc = state.tomorrowCoin;
    if (tc && tc.claimState === 'CLAIMABLE' && tc.bizDate === tomorrowCoinBizDate()) return false;
    const mods = ['签到', '大奖任务', '小游戏任务', '搜索领红包', DAILY_MODULE];
    const list = selectedTaskRows(state.taskList || []).filter(t =>
      mods.indexOf(displayTaskModule(t)) >= 0 && !!taskProfile(t) &&
      !taskIsDone(t) && effectiveDone(t) < effectiveCap(t, taskProfile(t)) &&
      !shouldSkipIdleExternalTask(t, {skipJumpZero: true}));
    return state.todaySigned === true && list.length === 0;
  }
  // 全自动：每日签到 + 选中任务分类（签到/大奖/小游戏/搜索/日常），按 3 轮编排。
  async function runWelfarePilot(report, id, options) {
    const dayKey = report.signinDay || today();
    const idSnap = id ? {kps: id.kps, ut: id.ut} : null;
    const gapMin = Number.isSafeInteger(options.gapMin) ? options.gapMin : 5000;
    const gapMax = Number.isSafeInteger(options.gapMax) ? options.gapMax : 9000;
    const ROUNDS = 3;
    let allDone = false;
    let doneRounds = 0;
    // 全自动期间不能熄屏，自动开；结束后恢复进入时状态（全部完成一定关，与芭芭农场一致）
    const keepAtStart = keepScreenOn;
    if (!keepScreenOn) applyKeep(1);
    try {
      for (let round = 1; round <= ROUNDS; round++) {
        if (state.stop) break;
        pilotGuard(dayKey, idSnap);
        if (round > 1) {
          await refreshTaskList();
          pilotGuard(dayKey, idSnap);
          if (state.stop) break;
          if (await pilotNothingLeft()) {
            allDone = true;
            doneRounds = round - 1;
            log('第 ' + round + ' 轮：检测到当日任务已全部完成，提前收工');
            break;
          }
        }
        doneRounds = round;
        log('第 ' + round + ' 轮｜1–2/7 签到分类（日签及已勾选的签到任务）');
        await runSigninGroup(report, id, {}, () => pilotGuard(dayKey, idSnap));
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        log('第 ' + round + ' 轮｜3/7 回流宝箱');
        await runTomorrowCoin(report, {});
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        log('第 ' + round + ' 轮｜4/7 大奖任务');
        await runBigAward(report, {gapMin: gapMin, gapMax: gapMax});
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        log('第 ' + round + ' 轮｜5/7 小游戏');
        await runGames(report, {gapMin: gapMin, gapMax: gapMax});
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        log('第 ' + round + ' 轮｜6/7 搜索');
        await runSearch(report, {gapMin: gapMin, gapMax: gapMax});
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        log('第 ' + round + ' 轮｜7/7 日常任务');
        await runDaily(report, {gapMin: gapMin, gapMax: gapMax, skipJumpZero: true});
        pilotGuard(dayKey, idSnap);
        if (state.stop) break;

        if (round < ROUNDS) {
          const gap = rand(gapMin, gapMax);
          log('第 ' + round + ' 轮完成｜' + Math.round(gap / 1000) + ' 秒后进入下一轮（可停）');
          await sleep(gap);
        }
      }
      log((state.stop ? '全自动已停止' :
        allDone ? '全自动结束（当日任务已全部完成，提前收工）' : '全自动结束') +
        '：完成 ' + doneRounds + ' 轮');
    } catch (error) {
      failLog('全自动中止：' + brief(error && error.message || error) +
        '（已完成 ' + doneRounds + ' 轮，步骤见日志）');
      throw error;
    } finally {
      applyKeep(allDone ? 0 : keepAtStart);
    }
  }

  async function run(mode, options) {
    mode = mode || 'readonly';
    options = options || {};
    if (state.running) {
      warn('已有任务在运行，忽略本次调用');
      return state.report;
    }
    state.running = true;
    // 进页等待期内也可能已经点过“停止全部”：那一次 stop 必须仍然生效，
    // 不能因为这里重置标志而让 8 秒后的全自动照常启动。
    const stopBeforeRun = state.stop === true;
    state.stop = false;
    state.tomorrowCoinChecked = false;
    const report = newReport(mode);
    state.report = report;
    const completionRun = mode === 'full' ? welfareCompletion.begin() : null;
    let fullReturned = false, runIdentity = null;
    log('开始运行：' + mode + '（版本 ' + VERSION + '）');
    let startCoin = null, completionEndedAt = null, completedCoinBalance = -1;
    try {
      // 等待期内已请求停止：连身份查询都不做，直接空跑收尾，避免任何业务请求。
      if (stopBeforeRun) {
        warn('已请求停止，本轮不执行任何步骤');
        throw new Error('USER_STOP: 请求停止，本轮未执行');
      }
      const id = await identity(true);
      // 运行开始时的账号切换只清台账，不阻断本次流程；运行中再次切换才停
      state.accountChanged = false;
      runIdentity = {kps: id.kps, ut: id.ut}; // finally 仍核对启动身份，不引用后续可变的 state.identity。
      // 记录开始金币（写操作模式结束后对比，判断奖励是否真正到账）
      if (mode !== 'readonly') {
        try {
          const h0 = await home();
          startCoin = h0 && h0.data && h0.data.coinBalance != null ? Number(h0.data.coinBalance) : null;
          if (startCoin != null) log('开始金币：' + startCoin);
        } catch (_) {}
      }
      if (mode === 'readonly') {
        await runReadOnly(report);
      } else if (mode === 'tomorrow') {
        await runReadOnly(report);
        if (!state.stop) await runTomorrowCoin(report, options);
      } else if (mode === 'task' || mode === 'taskLoop') {
        // 单条任务：task 只提交一次；taskLoop 按剩余次数连续提交（5–9 秒间隔）
        // 先拉最新 resource，用服务端真实进度算剩余；中断后重发从正确位置继续
        await refreshTaskList();
        const taskId = Number(options.taskId);
        const task = (state.taskList || []).filter(t => Number(t.id) === taskId)[0] ||
          {id: taskId, name: '任务 ' + taskId, target: 1};
        const remaining = Math.max(1, effectiveCap(task, taskProfile(task)) - effectiveDone(task));
        await runOneVideoTask(task, report, {
          maxRoundsPerTask: mode === 'taskLoop'
            ? Math.min(remaining, Number.isSafeInteger(options.maxRounds) ? options.maxRounds : remaining)
            : 1,
          publishId: options.publishId,
          gapMin: options.gapMin,
          gapMax: options.gapMax
        });
      } else if (mode === 'games') {
        // 小游戏一键：按顺序把「小游戏任务」模块里可触发且未完成的任务各跑一次
        await runGames(report, options);
      } else if (mode === 'daily') {
        // 日常任务一键：按顺序把「日常任务」模块里可触发且未完成的任务各跑一次
        await runDaily(report, options);
      } else {
        const snapshot = await runReadOnly(report);
        report.snapshot = snapshot;
        if (mode === 'signin' && !state.stop) await runSigninGroup(report, id, options);
        if (mode === 'videos' && !state.stop) await runVideos(report, options);
        if (mode === 'full' && !state.stop) {
          await runWelfarePilot(report, id, options);
          fullReturned = true;
        }
      }
    } catch (error) {
      report.ok = false;
      report.stopReason = error && error.code ? error.code : 'ERR';
      failLog('运行终止：' + brief(error && error.message || error));
    } finally {
      // 最后 home 与身份桥也是本轮的一部分：发布/拒绝回执之前始终持有 running 锁。
      try {
        if (mode !== 'readonly' && (startCoin != null || (mode === 'full' && completionRun && fullReturned))) {
          const h1 = await home();
          if (mode === 'full' && !ok(h1)) fail('FINAL_HOME', '最终金币查询未成功，不发布完成回执');
          const endCoin = ok(h1) && h1.data && h1.data.coinBalance != null ? Number(h1.data.coinBalance) : null;
          if (endCoin != null && Number.isFinite(endCoin)) {
            if (!report.snapshot) report.snapshot = {};
            report.snapshot.coinBalance = endCoin;
            if (Number.isSafeInteger(endCoin) && endCoin >= 0) completedCoinBalance = endCoin;
            if (startCoin != null) {
              const delta = endCoin - startCoin;
              log('金币变化：' + startCoin + ' → ' + endCoin + '（' + (delta > 0 ? '+' : '') + delta + '）' +
                (delta > 0 ? ' · 已到账' : ' · 无变化'));
            }
            try { panelRenderStatus(); } catch (_) {}
          }
        }
        if (mode === 'full') {
          if (!runIdentity || state.report !== report || !state.running)
            fail('RUN_CHANGED', '运行归属已变化，不发布旧完成回执');
          await identity(true); // home 等待期间可能换号；不能依赖五分钟身份缓存。
          pilotGuard(report.signinDay, runIdentity);
          if (state.report !== report || !state.running)
            fail('RUN_CHANGED', '运行归属已变化，不发布旧完成回执');
        }
        // 所有 await 之后才算最终资格；此处到发布没有异步间隙，其余原有门禁一项不减。
        const held = report.heldTasks && Object.keys(report.heldTasks).length > 0;
        const completionGate = {
          mode_full: mode === 'full', receipt_run_available: !!completionRun, full_returned: fullReturned,
          running: !!state.running, report_is_current: state.report === report, report_ok: report.ok === true,
          no_stop_reason: !report.stopReason, not_stopped: !state.stop, account_unchanged: !state.accountChanged,
          no_signin_video_pending: state.signinVideoId == null, signin_not_held: !report.signinHeld,
          report_signin_confirmed: report.signinConfirmed === true, today_signed: state.todaySigned === true,
          snapshot_today_signed: !!(report.snapshot && report.snapshot.todaySigned === true)
        };
        log('[completion-gate] ' + Object.keys(completionGate).map(k => k + '=' + completionGate[k]).join(' '));
        const completedNormally = Object.keys(completionGate).every(k => completionGate[k] === true);
        if (completedNormally) {
          try { completionEndedAt = typeof performance !== 'undefined' && Number.isFinite(performance.now())
            ? performance.now() : null; } catch (_) { completionEndedAt = null; }
          let published = false;
          try { published = welfareCompletion.complete(completionRun, completedCoinBalance, completionEndedAt) === true; } catch (_) {}
          if (published) log('[completion-receipt] generated=true');
          else log('[completion-receipt] generated=false reason=receipt_publish_failed · 阶段=回执发布');
        } else if (mode === 'full') {
          const reasons = [];
          if (!completionRun) reasons.push('receipt_run_unavailable');
          if (!fullReturned) reasons.push('full_not_returned');
          if (report.ok !== true) reasons.push('report_not_ok');
          if (report.stopReason) reasons.push('stop_reason');
          if (state.stop) reasons.push('stopped');
          if (state.accountChanged) reasons.push('account_changed');
          if (state.signinVideoId != null || report.signinHeld || report.signinConfirmed !== true ||
              state.todaySigned !== true || !report.snapshot || report.snapshot.todaySigned !== true) reasons.push('signin_pending');
          log('全自动未生成完成回执：' + (reasons.length ? reasons.join(',') : 'completion_gate') + ' · 阶段=回执门禁');
        }
      } catch (error) {
        if (mode === 'full') {
          report.ok = false;
          report.stopReason = report.stopReason || (error && error.code) || 'FINALIZATION';
          failLog('全自动未生成完成回执：最终核验失败 · ' + brief(error && error.message || error));
        }
      } finally {
        state.running = false;
        report.finishedAt = new Date().toISOString();
        const heldSummary = report.heldTasks ? Object.keys(report.heldTasks).sort().map(id =>
          id + '(' + brief(report.heldTasks[id]) + ')').join(', ') : '';
        log('运行结束：' + (report.ok ? '正常' : '异常') + (report.stopReason ? ' · ' + report.stopReason : '') +
          ' · 步骤 ' + report.steps.length + ' · 奖励 ' + report.rewards.length + ' 条' +
          (heldSummary ? ' · held[' + heldSummary + ']' : ''));
        if (state.report === report) try { window.__welfareReport = report; } catch (_) {}
      }
    }
    return report;
  }

  // ---------------- 对外入口 ----------------
  const api = {
    version: VERSION,
    config: CFG,
    get status() { return {running: state.running, stop: state.stop, logs: state.logs.slice(-80)}; },
    get report() { return state.report; },
    run: (mode, options) => run(mode, options),
    stop: () => { state.stop = true; warn('已请求停止后续步骤'); return true; },
    md5: md5,
    // 以下为只读排障用，不产生业务写操作
    read: {
      home: () => home(),
      resource: () => resource(),
      signin: () => signinQuery(),
      identity: () => identity(true),
      sign: (text) => invokeBridge('spam.sign', {text: String(text || ''), salt: SIGN_SALT})
    }
  };
  window.__welfare = api;

  // ---------------- 页面控制面板（纯 DOM，不依赖无障碍） ----------------
  const PANEL_ID = 'wfp-panel';
  let panelLogEl = null, panelStatusEl = null, panelModulesEl = null;
  let panelTaskListEl = null, panelBtns = [], panelTaskBtns = [], panelTomorrowBtn = null;
  function ensurePanelMounted() {
    if (!document.body) return false;
    const current = document.getElementById(PANEL_ID);
    const host = welfareCompletion.hostElement();
    if (host && current === host) return true;
    if (current && current !== host) return false;
    if (host) {
      document.body.appendChild(host);
      welfareCompletion.mount(host);
      panelRenderModules(); panelRenderStatus(); panelRenderTasks();
      return document.getElementById(PANEL_ID) === host;
    }
    mountPanel();
    return !!document.getElementById(PANEL_ID);
  }
  // 防熄屏：JS 维护状态并把开关写进 URL hash（qfp-keep=1/0），
  // 由 Java 侧 startHashPoller 每 1.5 秒轮询后调 View.setKeepScreenOn（与芭芭农场同一通道）
  let keepScreenOn = 0;
  let keepOnBtn = null;
  function applyKeep(on) {
    keepScreenOn = on ? 1 : 0;
    if (keepOnBtn) {
      keepOnBtn.textContent = '防熄屏：' + (keepScreenOn ? '开' : '关');
      keepOnBtn.className = 'wfp-keep' + (keepScreenOn ? ' wfp-keep-on' : '');
    }
    try { history.replaceState(null, '', '#qfp-keep=' + keepScreenOn); } catch (_) {}
  }
  // 自绘滚动条同步函数（mountPanel 里赋值；渲染/日志变化后调用）
  let panelScrollSync = null;
  // 二级任务列表的展开/收起状态（按模块名记忆，刷新后保持）
  const COLLAPSE_KEY = 'wfp_collapsed_modules_v1';
  const collapsedModules = new Set();
  (() => {
    try {
      const arr = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]');
      if (Array.isArray(arr)) arr.forEach(x => collapsedModules.add(String(x)));
    } catch (_) {}
  })();
  function saveCollapsedModules() {
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(Array.from(collapsedModules))); } catch (_) {}
  }
  function panelAppend(line) {
    if (!panelLogEl) return;
    const row = document.createElement('div');
    row.textContent = line;
    panelLogEl.appendChild(row);
    while (panelLogEl.childNodes.length > 80) panelLogEl.removeChild(panelLogEl.firstChild);
    panelLogEl.scrollTop = panelLogEl.scrollHeight;
    if (panelScrollSync) panelScrollSync();
  }
  // 进页自动：与芭芭农场同作用。开关持久化，进入福利中心、加载完成后延时执行全自动。
  const ENTRY_AUTO_KEY = 'wfp_entry_auto_enabled_v1';
  const ENTRY_AUTO_DELAY_MS = 8000;
  let entryAutoEnabled = (() => {
    try { return localStorage.getItem(ENTRY_AUTO_KEY) === '1'; } catch (_) { return false; }
  })();
  let entryAutoBtn = null, entryAutoTimer = null;
  function drawEntryAuto() {
    if (!entryAutoBtn) return;
    entryAutoBtn.textContent = '进福利中心自动：' + (entryAutoEnabled ? '开' : '关') + ' · v' + VERSION;
    entryAutoBtn.className = 'wfp-entry-auto' + (entryAutoEnabled ? ' wfp-on' : '');
    try { entryAutoBtn.setAttribute('aria-pressed', String(entryAutoEnabled)); } catch (_) {}
  }
  function cancelEntryAuto(note) {
    if (entryAutoTimer !== null) { clearTimeout(entryAutoTimer); entryAutoTimer = null; }
    if (note) panelAppend('[面板] ' + note);
  }
  // 8 秒等待期内“停止全部”必须立即生效：取消定时器，并留下 stop=true 让下次 run() 直接空跑，
  // 否则下一次 run() 开头重置 state.stop 会让已取消的全自动又活过来。
  function stopAll() {
    state.stop = true;
    const pending = entryAutoTimer !== null;
    cancelEntryAuto(pending ? '进页自动已取消（等待期内点了停止）' : '');
    return pending;
  }
  function armEntryAuto() {
    cancelEntryAuto();
    if (!entryAutoEnabled) return;
    log('进页自动已开启，' + Math.round(ENTRY_AUTO_DELAY_MS / 1000) + ' 秒后执行全自动；点停止或关开关可取消');
    entryAutoTimer = setTimeout(() => {
      entryAutoTimer = null;
      if (state.stop) { log('进页自动跳过：等待期内已请求停止'); return; }
      if (!entryAutoEnabled) return;
      if (state.running) { log('进页自动跳过：已有任务在运行'); return; }
      if (document.hidden) { log('进页自动跳过：页面不在前台，重进福利中心再执行'); return; }
      runFullAuto();
    }, ENTRY_AUTO_DELAY_MS);
  }
  function setEntryAutoEnabled(on) {
    const next = !!on;
    entryAutoEnabled = next;
    try { localStorage.setItem(ENTRY_AUTO_KEY, next ? '1' : '0'); } catch (_) {}
    drawEntryAuto();
    if (!next) {
      cancelEntryAuto('进页自动已关闭，待执行的全自动已取消');
      return;
    }
    armEntryAuto();
  }
  // 只定位原页公开的播放按钮。没有唯一匹配时仅收起面板，让用户自己点；不推测链接或观看结果。
  function presentOriginalSigninVideo(task) {
    if (!isWelfare() || document.hidden) return false;
    const box = document.getElementById(PANEL_ID);
    if (box) {
      box.classList.add('wfp-min');
      const tag = box.querySelector('.wfp-tag');
      if (tag) tag.textContent = '原页看视频 · 点此返回';
    }
    const id = taskSelectionId(task);
    if (!id) return false;
    const signArea = '[aria-label="签到"],[aria-label="每日签到"],[aria-label="签到奖励"]';
    const candidates = Array.from(document.querySelectorAll('button,[role="button"],a[href]')).filter(el => {
      if (box?.contains(el) || el.disabled || el.getAttribute('aria-disabled') === 'true' ||
          !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false;
      const label = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, '');
      const owner = el.closest('[data-task-id]');
      if (owner && owner.getAttribute('data-task-id') !== id) return false;
      return /^(?:去|立即)?(?:观看|看|播放)签到视频$|^签到(?:看|观看)视频(?:翻倍)?$/.test(label) ||
        ((!!owner || !!el.closest(signArea)) && /^(?:去|立即)?(?:看视频|观看视频|播放视频|观看)(?:翻倍)?$/.test(label));
    });
    if (candidates.length !== 1) return false;
    const el = candidates[0];
    el.scrollIntoView?.({block: 'center'});
    try { el.click(); return true; } catch (_) { return false; }
  }
  let signinReturnRefresh = null;
  function refreshSigninOnReturn() {
    if (state.signinVideoId == null || document.hidden || state.running || signinReturnRefresh) return;
    signinReturnRefresh = refreshTaskList().finally(() => { signinReturnRefresh = null; });
    return signinReturnRefresh;
  }
  window.addEventListener('pageshow', refreshSigninOnReturn);
  document.addEventListener?.('visibilitychange', refreshSigninOnReturn);
  function panelRenderStatus() {
    if (!panelStatusEl) return;
    const r = state.report;
    const s = r && r.snapshot;
    const lines = [];
    lines.push('金币：' + (s && s.coinBalance != null ? s.coinBalance : '—'));
    lines.push('签到：' + signinStatusLabel(s && s.todaySigned));
    lines.push('回流宝箱：' + tomorrowCoinLabel(state.tomorrowCoin));
    const p = state.taskProgress;
    lines.push('任务进度：' + (p ? p.done + '/' + p.total : '—'));
    lines.push('待做任务：' + (p ? (p.total - p.done) + ' 条' : '—'));
    const held = r && r.heldTasks ? Object.keys(r.heldTasks).length : 0;
    if (held) lines.push('本次跳过：' + held + ' 项（保留勾选）');
    if (state.signinVideoId != null) lines.push('视频签到：待服务端确认');
    if (state.running) lines.push('状态：运行中…');
    else if (!r) lines.push('状态：尚未运行');
    else if (r.stopReason) lines.push('状态：已停止（' + r.stopReason + '）');
    else if (r.ok && state.signinVideoId != null) lines.push('状态：等待视频签到确认');
    else lines.push('状态：' + (r.ok ? (held ? '已结束，有跳过项' : '完成') : '异常') + ' · ' + r.steps.length + ' 步 · 奖励 ' + r.rewards.length + ' 条');
    lines.push('协议参数：ut ' + (state.identity ? '已获取' : '未获取') +
      ' · kps ' + (state.identity ? '已获取' : '未获取') +
      ' · ucapi ' + (window.ucapi ? '可用' : '不可用') + '（仅内存，不显示原值）');
    panelStatusEl.textContent = lines.join('\n');
    panelRefreshSigninBtn();
    panelRefreshTomorrowBtn();
    if (panelScrollSync) panelScrollSync();
  }
  // 「单独签到」按钮状态：运行中禁用；检测到今日已签到也禁用（显示为不可选中）。
  function panelSigninDisabled() {
    return state.running || state.todaySigned === true;
  }
  function panelRefreshSigninBtn() {
    panelBtns.forEach(b => {
      if (b.dataset.mode !== 'signin') return;
      const done = state.todaySigned === true;
      b.disabled = panelSigninDisabled();
      b.textContent = done ? '今日已签到' : '单独签到';
      b.classList.toggle('wfp-btn-done', done);
      b.title = done ? '服务端确认今日已签到' : '';
    });
  }
  function panelTomorrowDisabled() {
    const t = state.tomorrowCoin;
    return state.running || !t || t.claimState !== 'CLAIMABLE' ||
      t.bizDate !== tomorrowCoinBizDate();
  }
  function panelRefreshTomorrowBtn() {
    if (!panelTomorrowBtn) return;
    const t = state.tomorrowCoin;
    const done = !!t && t.claimState === 'CLAIMED';
    panelTomorrowBtn.disabled = panelTomorrowDisabled();
    panelTomorrowBtn.textContent = done ? '宝箱已领' : '领宝箱';
    panelTomorrowBtn.classList.toggle('wfp-btn-done', done);
    panelTomorrowBtn.title = !t ? '未取得回流宝箱状态' :
      t.claimState === 'CLAIMABLE' ? '领取 ' + t.bizDate + ' 回流宝箱 +' + t.todayCoins :
      t.claimState === 'CLAIMED' ? '今日已领取 +' + t.todayCoins :
      '当前状态：' + t.claimState;
  }
  function panelSetBusy(busy) {
    panelBtns.forEach(b => {
      if (b.dataset.mode === 'stop') { b.disabled = !busy; return; }
      b.disabled = busy;
    });
    panelTaskBtns.forEach(b => { b.disabled = busy || b.dataset.unavailable === '1'; });
    panelRefreshSigninBtn();
    panelRefreshTomorrowBtn();
  }
  function panelSigninGroup(taskId) {
    const options = {};
    if (taskId != null) options.taskId = taskId;
    return panelRun('signin', options);
  }
  async function panelRun(mode, options) {
    if (state.running) { panelAppend('[面板] 已有任务在运行'); return; }
    panelSetBusy(true);
    panelAppend('[面板] 触发 ' + mode + (options && options.taskId ? ' #' + options.taskId : ''));
    try {
      await run(mode, Object.assign({maxVideos: 9}, options || {}));
    } finally {
      panelSetBusy(false);
      if (mode === 'task' || mode === 'taskLoop' || mode === 'games' || mode === 'daily' ||
          mode === 'signin' || mode === 'full' || mode === 'videos') {
        await refreshTaskList();
        panelRenderModules();
      }
      panelRenderStatus();
      panelRenderTasks();
    }
  }
  // 模块完成度：与「大奖任务」等模块块同级——块头 + 固定内容框，
  // 内容框不再单独滚动（整块随面板一起滚），点块头可折叠
  function panelRenderModules() {
    if (!panelModulesEl) return;
    panelModulesEl.textContent = '';
    const stats = state.moduleStats || [];
    const key = '模块完成度';
    const collapsed = collapsedModules.has(key);
    const head = document.createElement('div');
    head.className = 'wfp-group';
    const toggle = document.createElement('span');
    toggle.className = 'wfp-group-toggle';
    toggle.textContent = collapsed ? '▶' : '▼';
    const headName = document.createElement('span');
    headName.textContent = key;
    const headCount = document.createElement('span');
    headCount.className = 'wfp-group-count';
    const p = state.taskProgress;
    headCount.textContent = p ? p.done + '/' + p.total : '—';
    head.appendChild(toggle);
    head.appendChild(headName);
    head.appendChild(headCount);
    head.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (collapsedModules.has(key)) collapsedModules.delete(key);
      else collapsedModules.add(key);
      saveCollapsedModules();
      panelRenderModules();
    });
    panelModulesEl.appendChild(head);
    const boxEl = document.createElement('div');
    boxEl.className = 'wfp-tasks';
    if (collapsed) boxEl.style.display = 'none';
    if (!stats.length) {
      const empty = document.createElement('div');
      empty.className = 'wfp-mod-empty';
      empty.textContent = !p ? '暂无模块数据（点刷新数据）' : !state.taskList.length ? '暂无任务' :
        state.taskList.some(countedTask) ? '未勾选可执行任务' : '暂无可执行任务';
      boxEl.appendChild(empty);
    } else {
      stats.forEach(m => {
        const row = document.createElement('div');
        row.className = 'wfp-mod-row';
        const name = document.createElement('span');
        name.className = 'wfp-mod-name';
        name.textContent = m.module;
        const count = document.createElement('span');
        count.className = 'wfp-mod-count' + (m.done >= m.total ? ' wfp-mod-full' : '');
        count.textContent = m.done + '/' + m.total;
        row.appendChild(name);
        row.appendChild(count);
        boxEl.appendChild(row);
      });
    }
    panelModulesEl.appendChild(boxEl);
    if (panelScrollSync) panelScrollSync();
  }
  function taskStateLabel(t) {
    const s = Number(t.state);
    if (s === 2) return '已完成';
    if (s === 1) return '待领奖';
    if (s === 7) return '今日已满';
    if (s === 0) return '可做';
    return '状态' + (Number.isFinite(s) ? s : '?');
  }
  function panelRenderTasks() {
    if (!panelTaskListEl) return;
    panelTaskBtns = [];
    panelTaskListEl.textContent = '';
    const list = state.taskList || [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'wfp-empty';
      empty.textContent = '暂无任务（点「刷新数据」重试）';
      panelTaskListEl.appendChild(empty);
      return;
    }
    const groups = [];
    const index = {};
    list.forEach(t => {
      const key = t.module || '其他';
      if (!index[key]) { index[key] = {name: key, tasks: []}; groups.push(index[key]); }
      index[key].tasks.push(t);
    });
    groups.forEach(g => {
      // 每个模块=外层一个块：模块名固定在块头（不随任务滚动），任务放在块内
      const block = document.createElement('div');
      block.className = 'wfp-modblock';
      const head = document.createElement('div');
      head.className = 'wfp-group';
      const collapsed = collapsedModules.has(String(g.name));
      // 二级列表展开/收起按钮
      const toggle = document.createElement('span');
      toggle.className = 'wfp-group-toggle';
      toggle.textContent = collapsed ? '▶' : '▼';
      const headName = document.createElement('span');
      headName.textContent = g.name;
      const headCount = document.createElement('span');
      headCount.className = 'wfp-group-count';
      // 与模块完成度对齐：只统计可触发任务，待调试不计入；state=7/进度达标也算完成
      const stat = state.moduleStats.find(m => m.module === g.name);
      headCount.textContent = stat ? stat.done + '/' + stat.total : (g.tasks.some(countedTask) ? '0/0' : '待调试');
      head.appendChild(toggle);
      head.appendChild(headName);
      // 分类一键不会触发折叠；签到分类和顶部的单独签到共用同一入口。
      const oneKeyMode = g.name === '签到' ? 'signin' : String(g.name) === '小游戏任务' ? 'games'
        : (String(g.name) === DAILY_MODULE ? 'daily' : null);
      if (oneKeyMode) {
        const mid = document.createElement('span');
        mid.className = 'wfp-group-mid';
        const runBtn = document.createElement('button');
        runBtn.className = 'wfp-group-btn';
        runBtn.textContent = '一键';
        ['pointerdown', 'touchstart', 'mousedown', 'click'].forEach(ev => {
          runBtn.addEventListener(ev, e => e.stopPropagation());
        });
        runBtn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          if (oneKeyMode === 'signin') panelSigninGroup();
          else panelRun(oneKeyMode, {gapMin: 5000, gapMax: 9000});
        });
        mid.appendChild(runBtn);
        head.appendChild(mid);
      }
      head.appendChild(headCount);
      head.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const key = String(g.name);
        if (collapsedModules.has(key)) collapsedModules.delete(key);
        else collapsedModules.add(key);
        saveCollapsedModules();
        panelRenderTasks();
      });
      block.appendChild(head);
      const boxEl = document.createElement('div');
      boxEl.className = 'wfp-tasks';
      if (collapsed) boxEl.style.display = 'none';
      g.tasks.forEach(t => {
      const row = document.createElement('div');
      row.className = 'wfp-task';
      const check = document.createElement('input');
      check.className = 'wfp-task-check'; check.type = 'checkbox';
      check.checked = taskSelected(t); check.disabled = !taskSelectionId(t);
      check.setAttribute?.('aria-label', '自动任务：' + (t.name || ('任务 ' + t.id)));
      check.addEventListener('click', e => e.stopPropagation());
      check.addEventListener('change', () => {
        setTaskSelected(t, check.checked);
        updateSelectedTaskCounts();
      });
      const info = document.createElement('div');
      info.className = 'wfp-task-info';
      const name = document.createElement('div');
      name.className = 'wfp-task-name';
      name.textContent = t.name || ('任务 ' + t.id);
      const meta = document.createElement('div');
      meta.className = 'wfp-task-meta';
      const bits = ['#' + t.id, taskStateLabel(t)];
      if (t.dayTarget) bits.push('今日 ' + (t.dayProgress === null ? '-' : t.dayProgress) + '/' + t.dayTarget);
      else if (t.target) bits.push('进度 ' + (t.progress === null ? 0 : t.progress) + '/' + t.target);
      const remain = Math.max(0, t.cap - effectiveDone(t));
      if (t.cap > 1) bits.push('余 ' + remain + ' 次');
      if (t.mark) bits.push(t.mark);
      const profile = taskProfile(t);
      bits.push(isSigninVideo(t) ? '视频签到' : profile ? (profile.label || '已实测') : '待调试');
      if (profile && profile.awardOnly && Number(t.state) === 0) bits.push('需先跳转完成');
      meta.textContent = bits.join(' · ');
      info.appendChild(name);
      info.appendChild(meta);
      const actions = document.createElement('div');
      actions.className = 'wfp-task-actions';
      const st = Number(t.state);
      const blocked = [2, 3].indexOf(st) >= 0;
      if (isSigninVideo(t)) {
        const watch = document.createElement('button');
        watch.className = 'wfp-task-btn'; watch.textContent = '视频签到';
        watch.dataset.unavailable = pendingSigninVideo(t) ? '0' : '1';
        watch.disabled = state.running || watch.dataset.unavailable === '1';
        panelTaskBtns.push(watch);
        watch.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation();
          panelSigninGroup(t.id);
        });
        actions.appendChild(watch);
      } else if (!profile) {
        // 未抓包任务：只做蓝色「待调试」指示，不发任何写请求
        const todoBtn = document.createElement('button');
        todoBtn.className = 'wfp-task-btn wfp-task-todo';
        todoBtn.textContent = '待调试';
        todoBtn.disabled = true;
        actions.appendChild(todoBtn);
      } else {
        const btn = document.createElement('button');
        btn.className = 'wfp-task-btn' + (st === 1 ? ' wfp-task-award' : '');
        btn.textContent = st === 1 ? '领奖' : '触发';
        btn.disabled = state.running || blocked || (t.done >= t.cap);
        btn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          panelRun('task', {taskId: t.id, gapMin: 1200, gapMax: 2600});
        });
        panelTaskBtns.push(btn);
        actions.appendChild(btn);
        // 连发只给按日多次的任务（cap>1）；单次/单日任务只保留「触发」
        if (t.cap > 1) {
          const loopBtn = document.createElement('button');
          loopBtn.className = 'wfp-task-btn wfp-task-loop';
          loopBtn.textContent = '连发';
          loopBtn.disabled = state.running || blocked || (t.done >= t.cap);
          loopBtn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            panelRun('taskLoop', {taskId: t.id, gapMin: 5000, gapMax: 9000});
          });
          panelTaskBtns.push(loopBtn);
          actions.appendChild(loopBtn);
        }
      }
      row.appendChild(check);
      row.appendChild(info);
      row.appendChild(actions);
      boxEl.appendChild(row);
      });
      block.appendChild(boxEl);
      panelTaskListEl.appendChild(block);
    });
    if (panelScrollSync) panelScrollSync();
  }
  // 复制用文本：快照 + 步骤 + 奖励 + 全量日志，方便直接粘贴给外部排查
  function buildLogText() {
    const r = state.report;
    const lines = [];
    lines.push('=== 福利中心助手 v' + VERSION + ' ===');
    lines.push('时间：' + new Date().toISOString());
    try { lines.push('页面：' + String(location.href).split('?')[0]); } catch (_) {}
    if (r) {
      lines.push('模式：' + r.mode + ' | ok=' + r.ok + ' | stop=' + (r.stopReason || '-'));
      const s = r.snapshot;
      if (s) lines.push('快照：金币=' + s.coinBalance + ' 签到=' + s.todaySigned +
        ' 回流宝箱=' + tomorrowCoinLabel(s.tomorrowCoin) + ' 待做任务=' + s.videoTasks);
      if (Array.isArray(r.steps) && r.steps.length) {
        lines.push('步骤：');
        r.steps.forEach(x => lines.push('  ' + x.name + ' → ' + (x.ok ? 'OK' : (x.code || 'ERR'))));
      }
      if (Array.isArray(r.rewards) && r.rewards.length) {
        lines.push('奖励：' + r.rewards.map(x => x.mark + '×' + x.amount).join('、'));
      }
      if (r.taskRewards) lines.push('任务累计：' + JSON.stringify(r.taskRewards));
    }
    lines.push('--- 日志 ---');
    lines.push(state.logs.join('\n'));
    return lines.join('\n');
  }
  function copyText(text) {
    try {
      if (typeof document !== 'undefined' && document.body && document.execCommand) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        try { ta.setSelectionRange(0, text.length); } catch (_) {}
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) return true;
      }
    } catch (_) {}
    try {
      const api = window.ucapi;
      if (api && typeof api.invoke === 'function') {
        api.invoke('clipboard.setClipBoardString', {text: text, success: function () {}, fail: function () {}});
        return true;
      }
    } catch (_) {}
    return false;
  }
  const AUTO_LABEL = '全自动（最多 3 轮）';
  const AUTO_HINT = '先查询当日状态，领取回流宝箱，按勾选执行 complete → VIDEO 视频签到，再做其余任务；失败不降级 NORMAL。';
  async function runFullAuto() {
    if (state.running) { panelAppend('[面板] 已有任务在运行'); return; }
    panelAppend('[面板] ' + AUTO_LABEL + '：' + AUTO_HINT);
    await panelRun('full');
  }
  function mountPanel() {
    try {
      if (!document.body || document.getElementById(PANEL_ID)) return;
      const style = document.createElement('style');
      style.textContent =
        '#' + PANEL_ID + '{position:fixed;right:0;top:22%;z-index:2147483000;max-width:264px;' +
        'font:13px/1.55 system-ui,-apple-system,Roboto,sans-serif}' +
        '#' + PANEL_ID + ' section{margin-top:6px;background:#0e2a21;color:#eaf6f0;padding:12px;' +
        'border-radius:14px;max-width:252px;max-height:calc(78vh - 48px);overflow-y:auto;' +
        'box-shadow:0 6px 26px rgba(0,0,0,.45);border:1px solid #1d4a39}' +
        '#' + PANEL_ID + ' .wfp-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;' +
        'cursor:move;font-weight:700;font-size:14px;touch-action:none;user-select:none;' +
        '-webkit-user-select:none;margin-bottom:6px;color:#eaf6f0;background:#0e2a21;' +
        'border:1px solid #1d4a39;border-radius:14px;padding:8px 12px;box-shadow:0 6px 26px rgba(0,0,0,.45)}' +
        '#' + PANEL_ID + '.wfp-min .wfp-hd{margin-bottom:0}' +
        '#' + PANEL_ID + ' .wfp-tag{font-weight:400;opacity:.55;font-size:11px;white-space:nowrap}' +
        // 右侧细滚动条：平时淡化，鼠标/手指停留在面板上时变清晰
        '#' + PANEL_ID + ' section::-webkit-scrollbar,' +
        '#' + PANEL_ID + ' .wfp-tasks::-webkit-scrollbar,' +
        '#' + PANEL_ID + ' pre.wfp-log::-webkit-scrollbar{width:4px;height:4px}' +
        '#' + PANEL_ID + ' section::-webkit-scrollbar-thumb,' +
        '#' + PANEL_ID + ' .wfp-tasks::-webkit-scrollbar-thumb,' +
        '#' + PANEL_ID + ' pre.wfp-log::-webkit-scrollbar-thumb{' +
        'background:rgba(127,214,174,.16);border-radius:2px}' +
        '#' + PANEL_ID + ' section:hover::-webkit-scrollbar-thumb,' +
        '#' + PANEL_ID + ' .wfp-tasks:hover::-webkit-scrollbar-thumb,' +
        '#' + PANEL_ID + ' pre.wfp-log:hover::-webkit-scrollbar-thumb{' +
        'background:rgba(127,214,174,.5)}' +
        '#' + PANEL_ID + ' section::-webkit-scrollbar-track,' +
        '#' + PANEL_ID + ' .wfp-tasks::-webkit-scrollbar-track,' +
        '#' + PANEL_ID + ' pre.wfp-log::-webkit-scrollbar-track{background:transparent}' +
        '#' + PANEL_ID + ' button{background:linear-gradient(135deg,#19a06d,#0e7d52);color:#fff;border:0;' +
        'border-radius:10px;padding:7px 9px;font:600 13px/1 system-ui,-apple-system,Roboto,sans-serif;' +
        'box-shadow:0 1px 3px rgba(0,0,0,.28);cursor:pointer;transition:transform .05s}' +
        '#' + PANEL_ID + ' button:active{transform:scale(.96)}' +
        '#' + PANEL_ID + ' button:disabled{opacity:.38;box-shadow:none;transform:none}' +
        '#' + PANEL_ID + ' .wfp-stop{background:linear-gradient(135deg,#c0483f,#8e2f28)}' +
        '#' + PANEL_ID + ' pre.wfp-status{font:inherit;white-space:pre-wrap;margin:0 0 8px;background:#0a2019;' +
        'border:1px solid #1c4435;border-radius:9px;padding:8px;color:#cfe9dd}' +
        '#' + PANEL_ID + ' .wfp-label{margin:10px 0 4px;font-weight:700;font-size:11px;color:#7fd6ae;' +
        'letter-spacing:.6px;text-transform:uppercase;display:flex;justify-content:space-between}' +
        '#' + PANEL_ID + ' .wfp-tasks{max-height:none;overflow:visible;' +
        'background:#0a2019;border:1px solid #1c4435;border-radius:9px;padding:4px 6px}' +
        '#' + PANEL_ID + ' .wfp-group{position:sticky;top:0;z-index:1;background:#0e2a21}' +
        '#' + PANEL_ID + ' .wfp-tasklist{margin-top:6px}' +
        '#' + PANEL_ID + ' .wfp-modblock{margin:0 0 8px}' +
        '#' + PANEL_ID + ' .wfp-modblock:last-child{margin-bottom:0}' +
        '#' + PANEL_ID + ' .wfp-modblock>.wfp-tasks{padding:2px 6px}' +
        '#' + PANEL_ID + ' .wfp-mod-row{display:flex;align-items:center;justify-content:space-between;' +
        'gap:6px;padding:3px 4px;border-top:1px solid #ffffff1f;font-size:11px}' +
        '#' + PANEL_ID + ' .wfp-mod-row:first-child{border-top:0}' +
        '#' + PANEL_ID + ' .wfp-mod-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#eaf6f0}' +
        '#' + PANEL_ID + ' .wfp-mod-count{flex:0 0 auto;color:#8fc7b0;font-variant-numeric:tabular-nums}' +
        '#' + PANEL_ID + ' .wfp-mod-count.wfp-mod-full{color:#7fd6ae;font-weight:700}' +
        '#' + PANEL_ID + ' .wfp-mod-empty{padding:8px 4px;font-size:11px;color:#8fc7b0;text-align:center}' +
        '#' + PANEL_ID + ' .wfp-task{padding:6px 0;border-top:1px solid #ffffff1f;display:flex;' +
        'align-items:center;gap:6px}' +
        '#' + PANEL_ID + ' .wfp-task-check{flex:0 0 15px;width:15px;height:15px;margin:0;accent-color:#19a06d}' +
        '#' + PANEL_ID + ' .wfp-task:first-child{border-top:0}' +
        '#' + PANEL_ID + ' .wfp-group{display:flex;align-items:center;justify-content:flex-start;' +
        'margin:6px 0 2px;padding:3px 4px;font-size:11px;font-weight:700;color:#ffb86b;letter-spacing:.5px;' +
        'cursor:pointer;user-select:none;-webkit-user-select:none}' +
        '#' + PANEL_ID + ' .wfp-group-toggle{width:14px;flex:0 0 auto;font-size:10px;color:#ffb86b;' +
        'text-align:left}' +
        '#' + PANEL_ID + ' .wfp-group:first-child{margin-top:0}' +
        '#' + PANEL_ID + ' .wfp-group-count{font-weight:400;color:#8fc7b0;margin-left:auto;' +
        'font-variant-numeric:tabular-nums}' +
        '#' + PANEL_ID + ' .wfp-task-info{flex:1;min-width:0}' +
        '#' + PANEL_ID + ' .wfp-task-name{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
        '#' + PANEL_ID + ' .wfp-task-meta{font-size:11px;color:#8fc7b0;margin-top:1px;' +
        'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
        '#' + PANEL_ID + ' .wfp-task-actions{flex:0 0 auto;display:flex;align-items:center;gap:5px}' +
        '#' + PANEL_ID + ' .wfp-task-btn{padding:6px 8px;font-size:12px;white-space:nowrap}' +
        '#' + PANEL_ID + ' .wfp-task-loop{background:linear-gradient(135deg,#2f8f6b,#146b4d)}' +
        '#' + PANEL_ID + ' .wfp-task-award{background:linear-gradient(135deg,#c9803a,#9a5a1f)}' +
        '#' + PANEL_ID + ' .wfp-task-todo{background:linear-gradient(135deg,#3a86e0,#1d4f9e);' +
        'color:#dbeafe;opacity:1}' +
        '#' + PANEL_ID + ' .wfp-task-todo:disabled{opacity:1;background:linear-gradient(135deg,#3a86e0,#1d4f9e)}' +
        // 今日已签到：按钮置灰但仍可辨识（opacity 稍高，文字明确）
        '#' + PANEL_ID + ' button.wfp-btn-done:disabled{opacity:.55;cursor:not-allowed}' +
        '#' + PANEL_ID + ' .wfp-empty{padding:12px 8px;font-size:12px;color:#8fc7b0;text-align:center}' +
        '#' + PANEL_ID + ' .wfp-btnrow{display:flex;gap:6px;flex-wrap:wrap;margin:7px 0}' +
        '#' + PANEL_ID + ' .wfp-btnrow button{flex:1 1 auto}' +
        '#' + PANEL_ID + ' .wfp-btn-yellow{background:linear-gradient(135deg,#f5c542,#d9a316);' +
        'color:#3a2a00}' +
        '#' + PANEL_ID + ' .wfp-entry-auto{width:100%;background:linear-gradient(135deg,#19a06d,#0e7d52);' +
        'color:#eaf6f0}' +
        '#' + PANEL_ID + ' .wfp-entry-auto.wfp-on{box-shadow:inset 0 0 0 1px #35d99b}' +
        '#' + PANEL_ID + ' .wfp-entry-auto:not(.wfp-on){background:linear-gradient(135deg,#3c4a45,#26302c);' +
        'color:#b9c9c2}' +
        // 防熄屏：关=绿，开=红
        '#' + PANEL_ID + ' .wfp-keep{width:100%;background:linear-gradient(135deg,#19a06d,#0e7d52);color:#eaf6f0}' +
        '#' + PANEL_ID + ' .wfp-keep.wfp-keep-on{background:linear-gradient(135deg,#c0483f,#8e2f28)}' +
        '#' + PANEL_ID + ' pre.wfp-log{font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;' +
        'margin:0;background:#0a2019;border:1px solid #1c4435;border-radius:9px;padding:8px;color:#cfe9dd;' +
        'max-height:96px;overflow-y:auto;word-break:break-all}' +
        '#' + PANEL_ID + ' .wfp-group-btn{padding:2px 10px;font-size:10px;line-height:1.7;border-radius:8px;' +
        'background:linear-gradient(135deg,#2f8f6b,#146b4d);color:#fff;flex:0 0 auto}' +
        '#' + PANEL_ID + ' .wfp-group-mid{flex:1 1 auto;display:flex;justify-content:center;min-width:0}' +
        '#' + PANEL_ID + ' .wfp-scrollbar{position:absolute;right:0;width:14px;border-radius:7px 0 0 7px;' +
        'background:transparent;opacity:.55;transition:opacity .3s;' +
        'pointer-events:auto;touch-action:none;cursor:pointer;z-index:5}' +
        '#' + PANEL_ID + ' .wfp-scrollbar.wfp-scroll-active{opacity:1}' +
        '#' + PANEL_ID + ' .wfp-scrollthumb{position:absolute;left:0;width:14px;border-radius:7px 0 0 7px;' +
        'background:#7fd6ae}' +
        '#' + PANEL_ID + '.wfp-min .wfp-scrollbar{display:none}' +
        '#' + PANEL_ID + '.wfp-min section{display:none}';
      document.head ? document.head.appendChild(style) : document.documentElement.appendChild(style);

      const box = document.createElement('div');
      box.id = PANEL_ID;
      const section = document.createElement('section');
      const hd = document.createElement('div');
      hd.className = 'wfp-hd';
      const title = document.createElement('span');
      title.textContent = '福利中心助手';
      const tag = document.createElement('span');
      tag.className = 'wfp-tag';
      tag.textContent = '拖动/点按收起';
      hd.appendChild(title);
      hd.appendChild(tag);

      panelStatusEl = document.createElement('pre');
      panelStatusEl.className = 'wfp-status';
      panelStatusEl.textContent = '金币：—\n签到：—\n任务进度：—\n待做任务：—\n状态：尚未运行';

      // 模块完成度与任务模块同级：整块 = 块头 + 固定信息框（块头在 panelRenderModules 里生成）
      panelModulesEl = document.createElement('div');
      panelModulesEl.className = 'wfp-modblock';

      const taskListHeading = document.createElement('div');
      taskListHeading.className = 'wfp-label';
      taskListHeading.textContent = '任务列表（进度只统计已勾选的可执行任务）';
      panelTaskListEl = document.createElement('div');
      panelTaskListEl.className = 'wfp-tasklist';

      const autoRow = document.createElement('div');
      autoRow.className = 'wfp-btnrow';
      const autoBtn = document.createElement('button');
      autoBtn.dataset.mode = 'auto';
      autoBtn.textContent = AUTO_LABEL; autoBtn.title = AUTO_HINT;
      autoBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        runFullAuto();
      });
      const stopBtn = document.createElement('button');
      stopBtn.className = 'wfp-stop';
      stopBtn.dataset.mode = 'stop';
      stopBtn.textContent = '停止全部';
      stopBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        stopAll();
        panelAppend(state.running
          ? '[面板] 已停止：后续步骤全部取消'
          : '[面板] 已停止：已取消待执行的进页自动');
        panelRenderStatus();
      });
      panelBtns.push(autoBtn, stopBtn);
      autoRow.appendChild(autoBtn);
      autoRow.appendChild(stopBtn);

      // 防熄屏开关：放在停止全部下面。关=绿，开=红；全自动执行期间自动开启
      const keepRow = document.createElement('div');
      keepRow.className = 'wfp-btnrow';
      keepOnBtn = document.createElement('button');
      keepOnBtn.className = 'wfp-keep';
      keepOnBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        applyKeep(!keepScreenOn);
        panelAppend('[面板] 防熄屏：' + (keepScreenOn ? '开' : '关'));
      });
      keepRow.appendChild(keepOnBtn);
      applyKeep(keepScreenOn);

      // 进页自动开关：放在全自动上面，与芭芭农场同一作用
      const entryRow = document.createElement('div');
      entryRow.className = 'wfp-btnrow';
      entryAutoBtn = document.createElement('button');
      entryAutoBtn.className = 'wfp-entry-auto';
      entryAutoBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        setEntryAutoEnabled(!entryAutoEnabled);
      });
      drawEntryAuto();
      entryRow.appendChild(entryAutoBtn);

      const toolRow = document.createElement('div');
      toolRow.className = 'wfp-btnrow';
      [['readonly', '刷新数据'], ['signin', '单独签到']].forEach(item => {
        const b = document.createElement('button');
        b.dataset.mode = item[0];
        b.textContent = item[1];
        b.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          if (item[0] === 'signin') {
            if (state.todaySigned === true) { panelAppend('[面板] 今日已签到，无需重复签到'); return; }
            panelSigninGroup();
          } else panelRun(item[0]);
        });
        panelBtns.push(b);
        toolRow.appendChild(b);
      });
      panelTomorrowBtn = document.createElement('button');
      panelTomorrowBtn.textContent = '领宝箱';
      panelTomorrowBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        if (panelTomorrowDisabled()) {
          panelAppend('[面板] 回流宝箱当前不可领取（' + tomorrowCoinLabel(state.tomorrowCoin) + '）');
          return;
        }
        panelRun('tomorrow');
      });
      panelBtns.push(panelTomorrowBtn);
      toolRow.appendChild(panelTomorrowBtn);
      panelRefreshTomorrowBtn();
      const clearBtn = document.createElement('button');
      clearBtn.className = 'wfp-btn-yellow';
      clearBtn.textContent = '清除日志';
      clearBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        state.logs.length = 0;
        if (panelLogEl) panelLogEl.textContent = '';
        panelAppend('[面板] 日志已清除');
      });
      const copyBtn = document.createElement('button');
      copyBtn.className = 'wfp-btn-yellow';
      copyBtn.textContent = '复制日志';
      copyBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const text = buildLogText();
        const done = copyText(text);
        panelAppend(done ? '[面板] 日志已复制（' + state.logs.length + ' 条），可直接粘贴发送'
          : '[面板] 复制失败，请长按日志区手动选择');
      });
      panelBtns.push(copyBtn);
      // 清除 / 复制单独一行，两个按钮平分宽度
      const logRow = document.createElement('div');
      logRow.className = 'wfp-btnrow';
      logRow.appendChild(clearBtn);
      logRow.appendChild(copyBtn);

      const logHd = document.createElement('div');
      logHd.className = 'wfp-label';
      const logTitle = document.createElement('span');
      logTitle.textContent = '运行日志';
      logHd.appendChild(logTitle);
      panelLogEl = document.createElement('pre');
      panelLogEl.className = 'wfp-log';

      section.appendChild(panelStatusEl);
      section.appendChild(entryRow);
      section.appendChild(autoRow);
      const autoHint = document.createElement('div');
      autoHint.className = 'wfp-label'; autoHint.textContent = AUTO_HINT;
      section.appendChild(autoHint);
      section.appendChild(keepRow);
      section.appendChild(toolRow);
      section.appendChild(logRow);
      section.appendChild(logHd);
      section.appendChild(panelLogEl);
      section.appendChild(panelModulesEl);
      section.appendChild(taskListHeading);
      section.appendChild(panelTaskListEl);
      // 标题栏必须放在 section 外：收起只隐藏 section，标题常驻才能再点开
      box.appendChild(hd);
      box.appendChild(section);
      // 自绘右侧滑动条：Android WebView 的原生滚动条是叠加式且不可样式化，
      // 这里用 3px 细条跟随 section 的滚动位置；静止 1.2 秒后自动淡化。
      const scrollBar = document.createElement('div');
      scrollBar.className = 'wfp-scrollbar';
      const scrollThumb = document.createElement('div');
      scrollThumb.className = 'wfp-scrollthumb';
      scrollBar.appendChild(scrollThumb);
      box.appendChild(scrollBar);
      let scrollFadeTimer = null;
      function syncScrollbar() {
        const sh = section.scrollHeight, ch = section.clientHeight;
        if (!ch || sh <= ch + 2) { scrollBar.style.display = 'none'; return; }
        scrollBar.style.display = '';
        scrollBar.style.top = section.offsetTop + 'px';
        scrollBar.style.height = ch + 'px';
        const trackH = Math.max(20, ch - 10);
        const thumbH = Math.max(36, Math.round(trackH * ch / sh));
        const maxTop = Math.max(0, trackH - thumbH);
        const p = sh > ch ? section.scrollTop / (sh - ch) : 0;
        scrollThumb.style.height = thumbH + 'px';
        scrollThumb.style.top = Math.round(maxTop * Math.min(1, Math.max(0, p))) + 'px';
      }
      function flashScrollbar() {
        scrollBar.classList.add('wfp-scroll-active');
        if (scrollFadeTimer !== null) clearTimeout(scrollFadeTimer);
        scrollFadeTimer = setTimeout(() => {
          scrollBar.classList.remove('wfp-scroll-active');
          scrollFadeTimer = null;
        }, 1200);
      }
      section.addEventListener('scroll', () => { syncScrollbar(); flashScrollbar(); }, {passive: true});
      // 按住滑块可拖动：把手指/鼠标位移换算成 section.scrollTop
      let barDragging = false, barStartY = 0, barStartTop = 0, barPointerId = null;
      function thumbMetrics() {
        const sh = section.scrollHeight, ch = section.clientHeight;
        const trackH = Math.max(20, ch - 10);
        const thumbH = Math.max(36, Math.round(trackH * ch / sh));
        return {sh: sh, ch: ch, trackH: trackH, thumbH: thumbH, maxTop: Math.max(1, trackH - thumbH)};
      }
      scrollBar.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        const m = thumbMetrics();
        if (m.sh <= m.ch + 2) return;
        const rect = scrollBar.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const thumbTop = scrollThumb.offsetTop;
        const thumbH = scrollThumb.offsetHeight;
        // 点在轨道空白处：先跳转到该位置，再开始拖动
        if (y < thumbTop || y > thumbTop + thumbH) {
          const ratio = Math.min(1, Math.max(0, (y - thumbH / 2) / m.maxTop));
          section.scrollTop = ratio * (m.sh - m.ch);
        }
        barDragging = true;
        barStartY = e.clientY;
        barStartTop = section.scrollTop;
        barPointerId = e.pointerId;
        try { scrollBar.setPointerCapture(e.pointerId); } catch (_) {}
        scrollBar.classList.add('wfp-scroll-active');
        if (scrollFadeTimer !== null) { clearTimeout(scrollFadeTimer); scrollFadeTimer = null; }
      });
      scrollBar.addEventListener('pointermove', e => {
        if (!barDragging) return;
        e.preventDefault();
        const m = thumbMetrics();
        const delta = e.clientY - barStartY;
        const target = barStartTop + delta * (m.sh - m.ch) / m.maxTop;
        section.scrollTop = Math.min(m.sh - m.ch, Math.max(0, target));
        syncScrollbar();
      });
      function endBarDrag(e) {
        if (!barDragging) return;
        barDragging = false;
        if (barPointerId !== null && e && e.pointerId !== undefined) {
          try { scrollBar.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        barPointerId = null;
        flashScrollbar();
      }
      scrollBar.addEventListener('pointerup', endBarDrag);
      scrollBar.addEventListener('pointercancel', endBarDrag);
      scrollBar.addEventListener('lostpointercapture', endBarDrag);
      if (typeof ResizeObserver === 'function') {
        try { new ResizeObserver(() => syncScrollbar()).observe(section); } catch (_) {}
      }
      panelScrollSync = syncScrollbar;
      syncScrollbar();
      setTimeout(syncScrollbar, 300);
      // 拖动：按住标题移动；位移小于 6px 视为点击，切换收起
      let dragging = false, moved = false, startX = 0, startY = 0, originLeft = 0, originTop = 0;
      function panelPoint(e) {
        return e.touches && e.touches.length ? e.touches[0] : e;
      }
      function dragStart(e) {
        if (e.button !== undefined && e.button !== 0) return;
        const point = panelPoint(e);
        const rect = box.getBoundingClientRect();
        dragging = true;
        moved = false;
        startX = point.clientX;
        startY = point.clientY;
        originLeft = rect.left;
        originTop = rect.top;
        box.style.left = rect.left + 'px';
        box.style.top = rect.top + 'px';
        box.style.right = 'auto';
        box.style.bottom = 'auto';
      }
      function dragMove(e) {
        if (!dragging) return;
        const point = panelPoint(e);
        const dx = point.clientX - startX;
        const dy = point.clientY - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) > 6) moved = true;
        if (!moved) return;
        if (e.cancelable) e.preventDefault();
        const w = box.offsetWidth;
        const h = box.offsetHeight;
        const maxLeft = Math.max(0, window.innerWidth - w);
        const maxTop = Math.max(0, window.innerHeight - h);
        const left = Math.min(Math.max(0, originLeft + dx), maxLeft);
        const top = Math.min(Math.max(0, originTop + dy), maxTop);
        box.style.left = left + 'px';
        box.style.top = top + 'px';
      }
      function dragEnd() {
        if (!dragging) return;
        dragging = false;
        if (!moved) {
          box.classList.toggle('wfp-min');
          const min = box.classList.contains('wfp-min');
          tag.textContent = min ? '点按展开' : '拖动/点按收起';
          if (!min) refreshSigninOnReturn();
          if (panelScrollSync) setTimeout(panelScrollSync, 30);
        }
      }
      if (window.PointerEvent) {
        hd.addEventListener('pointerdown', dragStart);
        window.addEventListener('pointermove', dragMove, true);
        window.addEventListener('pointerup', dragEnd, true);
        window.addEventListener('pointercancel', dragEnd, true);
      } else {
        hd.addEventListener('touchstart', dragStart, {passive: true});
        window.addEventListener('touchmove', dragMove, {capture: true, passive: false});
        window.addEventListener('touchend', dragEnd, true);
        hd.addEventListener('mousedown', dragStart);
        window.addEventListener('mousemove', dragMove, true);
        window.addEventListener('mouseup', dragEnd, true);
      }
      // 面板内的点击不向页面冒泡（冒泡阶段拦截，避免吃掉自身按钮与标题的事件）
      ['click', 'pointerdown', 'touchstart', 'mousedown'].forEach(evt => {
        box.addEventListener(evt, e => e.stopPropagation());
      });
      document.body.appendChild(box);
      welfareCompletion.mount(box);
      log('面板已挂载');
      panelRenderModules();
      panelRenderStatus();
      panelRenderTasks();
    } catch (_) {}
  }
  // 面板与运行状态联动
  const originalLog = pushLog;
  // eslint-disable-next-line no-func-assign
  pushLog = function (level, message) {
    originalLog(level, message);
    panelAppend('[' + level + '] ' + message);
  };
  setTimeout(() => { panelReadyMount(); }, 1200);
  function panelReadyMount() {
    if (typeof document === 'undefined') return;
    if (document.body) mountPanel();
    else setTimeout(panelReadyMount, 400);
  }
  const runOriginal = run;
  run = async function (mode, options) {
    panelRenderStatus();
    panelSetBusy(true);
    try {
      return await runOriginal(mode, options);
    } finally {
      panelSetBusy(false);
      panelRenderStatus();
    }
  };

  // URL 触发：页面地址带 wf=signin|videos|full 时自动执行对应链路，
  // 不带 wf 时只跑只读自检。例：...routes/home?...&wf=full
  function modeFromUrl() {
    try {
      const raw = new URLSearchParams(location.search).get('wf');
      if (!raw) return null;
      const mode = String(raw).trim().toLowerCase();
      return ['readonly', 'signin', 'videos', 'full', 'tomorrow'].indexOf(mode) >= 0 ? mode : null;
    } catch (_) { return null; }
  }

  log('协议模块就绪 v' + VERSION + ' · 桥 ' + (bridgeApi() ? '可用' : '不可用') +
    ' · 默认只读，写操作可用 URL 参数 wf=signin|videos|full|tomorrow 触发');
  const bootMode = modeFromUrl();
  if (bootMode) log('URL 指定运行模式：' + bootMode);
  // 监听页内自带的 spam.sign 调用：砸蛋等原生入口的签名会走这里，
  // 打出来的 salt/text 就是补 VAULT_SIGN_* 常量需要的材料（只记录，不干预）。
  const hookSignBridge = () => {
    try {
      const api = window.ucapi;
      if (!api || typeof api.invoke !== 'function' || api.__wfpHooked) return false;
      const orig = api.invoke.bind(api);
      api.invoke = function (name, params, cb) {
        try {
          const n = String(name || '');
          if (n.indexOf('sign') >= 0) {
            log('[SIGN-SPY] ' + n +
              ' salt=' + (params && params.salt ? String(params.salt) : '-') +
              ' text=' + (params && params.text ? String(params.text) : '-'));
          }
        } catch (_) {}
        return orig(name, params, cb);
      };
      api.__wfpHooked = true;
      log('[SIGN-SPY] 已挂监听：页面自己签名时会打印 salt/text');
      return true;
    } catch (_) { return false; }
  };
  setTimeout(hookSignBridge, 1200);
  setTimeout(hookSignBridge, 6000);
  // 监听页内自己发出的 /v5/vault/* 与 /v5/trigger 请求，打印 requestId/body/sign，
  // 与 [SIGN-SPY] 的 text 对同一条 requestId，就能反推出原生签名模板（只记录，不改包）。
  const hookFetchSpy = () => {
    try {
      if (window.__wfpFetchHooked || typeof window.fetch !== 'function') return false;
      const orig = window.fetch;
      window.fetch = function (input, init) {
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (url.indexOf('/v5/vault/') >= 0 || url.indexOf('/v5/trigger') >= 0) {
            const q = url.split('?')[1] || '';
            const rid = (q.match(/requestId=([^&]+)/) || [])[1] || '';
            const sign = (q.match(/sign=([^&]+)/) || [])[1] || '';
            const body = init && init.body ? String(init.body) : '';
            log('[FETCH-SPY] ' + url.split('?')[0].replace(location.origin, '') +
              ' rid=' + decodeURIComponent(rid) + ' sign=' + decodeURIComponent(sign).slice(0, 16) +
              ' body=' + body.slice(0, 220));
          }
        } catch (_) {}
        return orig.apply(this, arguments);
      };
      window.__wfpFetchHooked = true;
      log('[FETCH-SPY] 已挂监听：页内 vault/trigger 请求会打印 requestId 与 sign');
      return true;
    } catch (_) { return false; }
  };
  setTimeout(hookFetchSpy, 1300);
  setTimeout(hookFetchSpy, 6000);
  // 2.5 秒后启动：默认只读自检；带 wf 参数时按参数执行。
  // 注入成功后自动再刷新一次任务列表（服务端进度会变，避免面板停留在旧数据）。
  // 只读完成后，如果「进福利中心自动」开着，再延时 8 秒跑全自动（与芭芭农场同作用）。
  setTimeout(() => {
    Promise.resolve(run(bootMode || 'readonly')).catch(() => {}).then(async () => {
      if (bootMode !== 'full') {
        await refreshTaskList();
        log('注入完成，已自动刷新任务列表');
        panelRenderStatus();
      }
      if (entryAutoEnabled && bootMode !== 'full') armEntryAuto();
    });
  }, 2500);
  window.__wfpRuntimeV1 = {
    document: document,
    api: api,
    state: state,
    reuse: function () {
      const host = welfareCompletion.hostElement();
      const current = document.getElementById(PANEL_ID);
      const detached = !!host && current !== host && !current;
      const mounted = ensurePanelMounted();
      if (detached && mounted) log('同document福利面板已重挂；任务与完成回执运行时保持不变');
      return mounted;
    }
  };
  return 'WFP_READY';
})();

