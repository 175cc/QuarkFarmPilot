(function () {
  'use strict';
  // Standalone WebView asset. Default entry and refresh are read-only.
  const HOME = 'https://b.quark.cn/apps/qk_rewards_center/routes/home';
  const atHome = () => window === window.top && location.href.split(/[?#]/, 1)[0] === HOME &&
    (!location.hash || /^#(?:qfp-auto=0&)?qfp-keep=[01]$/.test(location.hash));
  if (!atHome()) return 'WFP_SKIP';
  const initialURL = location.href, HOST = 'wfp-panel';
  const SEL = 'wfp_task_selection_v1', TEXT_SEL = 'wfp_release_text_selection_v1';
  const ENTRY = 'wfp_entry_auto_enabled_v1', ENTRY_DELAY = 8000;
  const BOOK = 'wfp_release_attempts_v1'; // Reservations, never receipts.
  const taskRow = '[data-task-id],.task-item,.task-row,.task-card,.taskItem';
  const rowSel = taskRow+',li,[role="listitem"]';
  const areaSel = '[aria-label="签到"],[aria-label="每日签到"],[aria-label="签到奖励"],[aria-label="签到视频"]';
  const heading = 'h1,h2,h3,h4,h5,h6,[role="heading"],.task-name,.task-title,.taskName,.taskTitle';
  const control = 'button,[role="button"],.task-btn,.claim-btn,.sign-btn,.taskBtn';
  const status = '[role="status"],.task-status,.task-state,.taskStatus,.claim-status';
  const link = 'a,form,input,label,select,textarea,summary,iframe,video,audio,object,embed,script,' +
    '[role="link"],[href],[form],[formaction],[action],[target],[download],[contenteditable],[onclick],[popovertarget],' +
    '[commandfor],[aria-haspopup],[aria-controls],[aria-expanded],[aria-pressed],[aria-checked],[aria-labelledby],[aria-describedby],' +
    '[role="tab"],[role="switch"],[role="checkbox"],[role="menuitem"],[data-url],[data-link],[data-href],[data-scheme],[data-deeplink],[data-redirect],' +
    '[data-target-url],[data-jump-url],[data-route],[data-router],[data-intent],[data-redirect-url],[data-jump],[data-nav]';
  const island = 'nav,aside,dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[popover]';
  const busy = '[aria-busy="true"],.pending,.loading,.locked';
  const disabled = '[disabled],[aria-disabled="true"],.disabled';
  const risk = /购买|支付|付款|付费|充值|下单|订单|订阅|订购|续费|开通|会员|签约|签署|绑卡|银行卡|免密|代扣|押金|贷款|扣款|扣费|试用|消费|兑换|商品|购物|商城|领券|优惠券|校验|验证|授权|激活|登录校验|外部|第三方|站外|跳转|唤起|下载|安装|分享|邀请|广告|激励|娱乐|短剧|追剧|影视|直播|游戏|抽奖|翻牌|淘宝|京东|抖音|大众点评|[￥¥]|\d元|purchase|payment|checkout|subscribe|subscription|verify|captcha|external|redirect|deeplink|advert|rewarded|cinema|game|(?:^|[-_\s])ads?(?:$|[-_\s])/i;
  const words = s => s.split(' ');
  const names = {
    sign: words('签到 每日签到 今日签到 每日签到任务 签到奖励 每日签到领金币 签到领金币 完成今日签到'),
    video: words('签到视频 签到视频任务 每日签到视频 签到看视频 签到视频翻倍'),
    local: words('本页任务 本地任务 本地福利 本地奖励 本地任务奖励 本页任务奖励 每日福利 每日福利任务 每日奖励 每日任务 每日任务奖励 日常任务奖励 福利中心任务 福利中心奖励 每日登录奖励 访问福利中心 浏览福利中心 到访福利中心')
  };
  const spec = {
    sign: ['签到 立即签到 去签到 今日签到 签到领金币 去完成', '可签到 待签到 今日可签到 未签到', '已签到 今日已签到 今日已签 今天已签到 签到成功', 'sign signin sign-in check-in'],
    video: ['观看签到视频 看签到视频 播放签到视频 去观看签到视频 去看签到视频 立即观看签到视频 签到看视频 签到看视频翻倍 签到观看视频翻倍 去看视频 去观看 观看视频 播放视频 看视频', '待观看 待看 可观看', '已观看 观看完成 已看完 签到视频已完成 已完成', 'watch-signin-video signin-video play-signin-video'],
    finish: ['一键完成 一键完成任务', '待完成 未完成 可完成 可一键完成', '已完成 任务已完成 今日已完成 完成成功', 'complete one-click-complete finish'],
    claim: ['领取 立即领取 领取奖励 领取金币', '可领取 可领 可领奖 待领取 待领奖 奖励可领取 可领取奖励 已达标可领取', '已领取 已领 已领奖 今日已领取 奖励已领取 领取成功', 'claim receive claim-reward']
  };
  for (const op of Object.keys(spec)) spec[op] = spec[op].map(words);
  // Two documented titles and their short labels. They identify a reward, not an action to perform.
  const claimTitles = new Map([['去淘宝','去淘宝'],['去淘宝免费领话费','去淘宝'],
    ['去大众点评','去大众点评'],['去大众点评开红包','去大众点评']]);
  const namedType = name => Object.keys(names).find(k => names[k].includes(name)) || (claimTitles.has(name) ? 'local' : undefined);
  const vocabulary = new Set(Object.values(spec).flat(2));
  const localEvidence = new Set([...spec.claim.slice(0,3).flat(),...spec.finish.slice(0,3).flat()]);
  const nonlocal = /视频|看|播|听|读|刷|逛|玩|转发|收藏|跳至|答题|进店|攒次数|满额|浏览|搜索|访问|打卡|前往|进入|打开|启动|前置|切换|重新登录|关注|绑定|上传|打赏|助力|转账|提现|注销|删除|清空|重置|修改|红包口令|分钟|秒钟|倒计时|看完|停留|体验|渠道|外链|风控|人机|watch|video|player|browse|search|launch|navigate|openapp|checkpoint|challenge/i;
  // An uncertain caption is not a task identity, but an unknown-result toast is not a checkpoint either.
  const uncertainCaption = /签到|登录|机会|未知|不明|条件|解锁|异常|处理中|进行中|领取中|失败/;
  // A caption supplies an identity, never permission. Local operations still need a complete row.
  const shortLocal = s => typeof s === 'string' && /^[\u3400-\u9fffA-Za-z0-9·]{2,18}$/.test(s) && /[\u3400-\u9fff]/.test(s) &&
    !vocabulary.has(s) && !risk.test(s) && !nonlocal.test(s) && !uncertainCaption.test(s) && !/^(?:已|未|待|去|请|需|先|完成后|\d)/.test(s);
  const typeOf = s => namedType(s) || (shortLocal(s) ? 'local' : undefined);
  const familyOf = (type,name) => type === 'local' ? '本页:' + (claimTitles.get(name) || name) : type;
  const validFamily = f => f === 'sign' || f === 'video' || (typeof f === 'string' && f.startsWith('本页:') && typeOf(f.slice(3)) === 'local');
  const idOK = s => typeof s === 'string' && /^[1-9]\d{0,15}$/.test(s) && Number.isSafeInteger(Number(s));
  const all = (n,s) => Array.from(n.querySelectorAll(s));
  const norm = s => (s || '').trim().replace(/\s+/g,'');
  const text = n => norm(n.textContent);
  const day = () => { const d = new Date(); return [d.getFullYear(),d.getMonth()+1,d.getDate()].join('-'); };
  const initialDay = day();

  function shown(n,visual=false) {
    if (!n || !n.isConnected || n.getRootNode() !== document || n.closest(visual ? '[hidden]' : '[hidden],[inert],[aria-hidden="true"]')) return false;
    const r = n.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight)) return false;
    for (let e = n; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) <= 0.05 || s.contentVisibility === 'hidden') return false;
    }
    return true;
  }
  function exposed(n) {
    if (!shown(n) || typeof document.elementFromPoint !== 'function') return false;
    const r = n.getBoundingClientRect();
    const hit = document.elementFromPoint((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
      (Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2);
    return !!hit && n.contains(hit);
  }
  function readable(t) {
    if (!exposed(t.n) || all(t.n,'*').some(c => text(c) && !shown(c))) return false;
    if (!t.fragment) return true;
    // A row's box can be visible while its direct text is clipped behind a sibling.
    if (typeof document.createRange !== 'function') return false;
    const range = document.createRange(); range.selectNodeContents(t.fragment);
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
    return rects.length > 0 && rects.every(r => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
      document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2) === t.n);
  }
  const hintKeys = ['id','class','aria-label','title','data-action','data-type','data-event','data-module'];
  const badHint = (n,caption) => hintKeys.some(k => {
    const v = n.getAttribute(k) || '';
    return risk.test(v) && !(caption && (k === 'title' || k === 'aria-label') && norm(v) === caption.s);
  });
  function outsideTitle(n,skip) {
    if (n === skip) return '';
    return n.nodeType === 1 ? Array.from(n.childNodes,c => outsideTitle(c,skip)).join('') : n.nodeType === 3 ? n.nodeValue : '';
  }
  const region = 'section,article,main,[role="region"],[role="group"],[role="list"]';
  const groupNames = new Set([...names.sign,...names.video,...names.local,...words('福利中心 夸克福利中心 金币福利 福利任务 每日任务 日常任务 签到区 任务中心 任务列表 做任务赚金币 本地任务')]);
  function alienCaption(e, inRegion, local) {
    // A nearby module caption can be wrapped; do not read into a sibling card/list.
    for (let depth = 0; depth < 4 && e && !e.matches(rowSel+','+control+','+region); depth++) {
      if (e.matches(heading+',.section-title,.module-title') || (e.matches('div,header,span,strong,p') && !e.children.length)) {
        const s = text(e); return risk.test(s) || (local && !names.local.includes(s) && nonlocal.test(s)) ||
          (inRegion && e.matches(heading+',.section-title,.module-title') && !!s && !groupNames.has(s));
      }
      if (!e.matches('div,header,span,strong,p') || e.children.length !== 1) break;
      e = e.children[0];
    }
    return false;
  }
  function badContext(row,local,allowPending=false,caption=null) {
    // Exclude just the identified DOM caption (or its direct text node), never another occurrence of its words.
    const rowText = caption ? norm(outsideTitle(row,caption.fragment || caption.n)) : text(row);
    if (row.closest(link+','+control+','+island) || row.querySelector(link+','+island) || risk.test(rowText) ||
        (!allowPending && (row.closest(busy) || row.querySelector(busy)))) return true;
    const suspect = n => badHint(n,n === row || n === caption?.n ? caption : null) ||
      (caption && uncertainClaimAttr(n,row.contains(n))) || (local && hintKeys.some(k => {
      const s = n.getAttribute(k); return s && !names.local.includes(s) && nonlocal.test(s);
    }));
    for (let n = row; n; n = n.parentElement) {
      if (suspect(n) || (n !== row && (n.hasAttribute('data-action') || (n.matches(region) && n.hasAttribute('aria-label') && !groupNames.has(norm(n.getAttribute('aria-label'))))))) return true;
      const p = n.parentElement;
      if (p && Array.from(p.children).some(h => h !== n && alienCaption(h,p.matches(region),local))) return true;
    }
    return all(row,'*').some(suspect);
  }
  // Group semantic captions/controls as units. For classless markup retain the actual text owner,
  // not an ancestor selected by substring. Mixed direct text can describe a row, never a target.
  function tokens(row) {
    const result = [];
    function visit(n) {
      if (n !== row) {
        const role = n.matches(control) || n.hasAttribute('tabindex') ? 'button' : n.matches(heading) ? 'title' : n.matches(status) ? 'state' : null;
        if (role || !n.children.length) {
          const s = text(n); if (s || role) result.push({n,s,role:role || 'plain'}); return;
        }
      }
      for (const c of n.childNodes) {
        if (c.nodeType === 1) visit(c);
        else if (c.nodeType === 3 && norm(c.nodeValue)) result.push({n,s:norm(c.nodeValue),role:'text',fragment:c});
      }
    }
    visit(row); return result;
  }
  function plainBranch(row,n) {
    if (n === row || n.parentElement === row) return true;
    const p = n.parentElement;
    return p?.parentElement === row && p.matches('span,div') && p.children.length === 1 && text(p) === text(n);
  }
  function discover(body) {
    const cards = new Set(all(body,rowSel));
    const originalCount = cards.size;
    const hints = all(body,'div,span,p,strong,b,em,'+heading+','+control+','+status);
    if (cards.size > 160 || hints.length > 6000) return null;
    const candidate = (row,min) => {
      if (row !== body && row?.matches('div,section,article') && row.children.length >= min && row.children.length <= 8 && !row.querySelector(rowSel)) cards.add(row);
    };
    for (const h of hints) {
      if (h.closest(rowSel) || h.parentElement?.closest(control)) continue;
      // For a new caption, search outward from exact original action/state text, not from an arbitrary short string.
      if ((!h.children.length || h.matches(control+','+status)) && localEvidence.has(text(h))) {
        let p = h.parentElement;
        if (p?.matches('div,span') && p.children.length === 1 && text(p) === text(h)) p = p.parentElement;
        candidate(p,1);
      }
      if (h.matches(control)) continue;
      const direct = h.children.length > 0;
      if (direct ? (h.children.length > 8 || !Array.from(h.childNodes).some(n => n.nodeType === 3 && namedType(norm(n.nodeValue)))) : !namedType(text(h))) continue;
      let row = direct ? h : h.parentElement;
      if (!direct && row && row.children.length === 1 && row.matches('span,div') && text(row) === text(h)) row = row.parentElement;
      candidate(row,direct ? 1 : 2);
    }
    for (const r of all(body,areaSel)) {
      if (!r.closest(rowSel) && !Array.from(cards).some(c => c.contains(r) || r.contains(c))) cards.add(r);
    }
    if (cards.size > 160) return null;
    // Fixed-selector rows and inferred compact rows share one original page order.
    if (cards.size === originalCount) return Array.from(cards);
    return all(body,rowSel+','+areaSel+',div,section,article').filter(row => cards.has(row));
  }
  const flagKeys = words('data-state data-status data-task-state data-task-status data-claim-state data-claim-status');
  const claimData = new Set([...flagKeys,...words('data-task-id data-claimable data-ready data-pending data-disabled data-loading')]);
  function uncertainClaimAttr(n,inRow) {
    if (typeof n.getAttributeNames !== 'function') return true;
    return n.getAttributeNames().some(k => {
      if (/^on|^(?:xlink:href|to|url|route|open-type|formtarget)$/.test(k)) return true;
      if (!k.startsWith('data-')) return false;
      if (['data-action','data-event','data-type'].includes(k)) return !spec.claim[3].includes(n.getAttribute(k).toLowerCase());
      return inRow ? !(claimData.has(k) || (/^data-v-[0-9a-f]{4,16}$/.test(k) && !n.getAttribute(k))) :
        /href|url|link|route|nav|jump|target|intent|scheme|open|pay|coupon|redirect/.test(k);
    });
  }
  function flagsOK(nodes,op,done,actionHints) {
    const codes = done ? {sign:['signed'],video:['watched','completed'],finish:['completed','done'],claim:['claimed','received']}[op] :
      {sign:['ready','available','unsigned'],video:['ready','available','unwatched'],finish:['ready','available','incomplete'],claim:['ready','claimable','available','can_receive']}[op];
    return nodes.every(n => {
      if (['data-loading','data-pending','data-disabled'].some(k => n.hasAttribute(k) && !['0','false'].includes(n.getAttribute(k)))) return false;
      if (!done && ['data-ready','data-claimable'].some(k => n.hasAttribute(k) && !['1','true'].includes(n.getAttribute(k)))) return false;
      const hint = n.getAttribute('data-action');
      return (hint === null || actionHints.includes(hint.toLowerCase())) && flagKeys.every(k => {
        const v = n.getAttribute(k); return v === null || codes.includes(v.toLowerCase()) || spec[op][done ? 2 : 1].includes(v);
      });
    });
  }
  function interpret(row, rest, nodes, op, name) {
    const [actions,ready,done,hints] = spec[op];
    const exactDailySign = op === 'sign' && name === '完成今日签到';
    const a = [], r = [], d = [], meters = [];
    for (const t of rest) {
      if (done.includes(t.s)) d.push(t);
      else if (ready.includes(t.s) && t.role !== 'button') r.push(t);
      else if (actions.includes(t.s) && ['button','plain'].includes(t.role)) a.push(t);
      else if (['state','plain','text'].includes(t.role) && /^\d{1,4}\/\d{1,4}$/.test(t.s)) meters.push(t.s.split('/').map(Number));
      else if (exactDailySign && ['plain','text'].includes(t.role) &&
          (t.s === '连续签到，得提现额度' || /^\+\d{1,6}$/.test(t.s))) { /* exact observed sign-row description/reward only */ }
      else if (!['plain','text'].includes(t.role) || !/^\+?\d{1,6}(?:金币|积分)$/.test(t.s)) return null;
    }
    if (a.length > 1 || r.length > 1 || d.length > 1 || meters.length > 1) return null;
    const m = meters[0];
    if (m && (!m[1] || m[0] > m[1] || ((op === 'claim' || d.length) && m[0] !== m[1]))) return null;
    if (!flagsOK(nodes,op,!!d.length,hints)) return null;
    if (d.length) {
      if (r.length || (a.length && !a[0].n.closest(disabled))) return null;
      return {phase:'done',op,detail:d[0].s};
    }
    if (a.length !== 1 || (op === 'claim' && r.length !== 1)) return null;
    const target = a[0].n;
    if (!target.matches('button,span,div') || target.closest(disabled) || row.querySelector(disabled) ||
        (target.hasAttribute('role') && target.getAttribute('role') !== 'button') || target.querySelector(control) ||
        (target.tagName === 'BUTTON' && (target.form || (target.hasAttribute('type') && target.getAttribute('type').toLowerCase() !== 'button'))) ||
        getComputedStyle(target).pointerEvents === 'none' || !exposed(target)) return null;
    return {phase:'ready',op,target,detail:a[0].s};
  }
  function inspect(row,book,known) {
    const id = row.getAttribute('data-task-id');
    const out = {row,id,name:'未识别任务',phase:'unknown',detail:'未识别标题'};
    const children = all(row,'*');
    if (children.length > 48 || row.textContent.length > 640) return out;
    const ts = tokens(row), heads = ts.filter(t => t.role === 'title');
    const plain = ts.filter(t => ['plain','text'].includes(t.role));
    let titles = heads.length ? heads : plain.filter(t => t.s !== '签到' && namedType(t.s));
    if (!titles.length && plain.includes(ts[0]) && ts[0].s === '签到' && ts.length > 1) titles = [ts[0]];
    if (!titles.length && ts.some(t => localEvidence.has(t.s))) titles = plain.filter(t => shortLocal(t.s));
    let name = titles.length === 1 ? titles[0].s : '', type = typeOf(name);
    if (!titles.length && (idOK(id) || row.matches(areaSel))) {
      // A self-describing original sign/video caption may identify a compact explicit row.
      // Generic '去看视频', '领取' or a numeric ID alone does not establish ownership.
      const signArea = names.sign.includes(norm(row.closest(areaSel)?.getAttribute('aria-label')));
      const specific = ts.filter(t => t.s === '立即签到' || spec.sign[2].includes(t.s) || (signArea && spec.sign[0].includes(t.s)) ||
        t.s === '签到视频已完成' || (t.s.includes('签到') && spec.video[0].includes(t.s)));
      if (specific.length === 1) { name = specific[0].s.includes('视频') ? '签到视频' : '每日签到'; type = typeOf(name); }
    }
    if (!type) return out;
    const family = familyOf(type,name), key = id === null ? family : id;
    const claimTitle = claimTitles.has(name) ? titles[0] : null;
    Object.assign(out,{name,type,family,key,claimTitle});
    if ((id !== null && !idOK(id)) || row.querySelector(rowSel) || row.parentElement?.closest(rowSel)) { out.detail = '行边界或 ID 多义'; return out; }
    const aria = norm(row.getAttribute('aria-label'));
    if ((aria && aria !== name && !(type === 'sign' && names.sign.includes(aria))) || badContext(row,type === 'local',false,claimTitle)) { out.detail = '行语境不匹配'; return out; }
    const implicit = !row.matches(rowSel+','+areaSel);
    if (implicit && ts.some(t => !plainBranch(row,t.n))) { out.detail = '文字不在同一紧凑行'; return out; }
    if (!shown(row) || !ts.every(readable)) { out.detail = '隐藏、遮挡或屏外'; return out; }
    if (children.some(c => ['aria-label','title','alt'].some(k => c.hasAttribute(k) && norm(c.getAttribute(k)) !== text(c))) ||
        ts.some(t => t.role !== 'text' && t.n.querySelector(control+','+heading+','+status+',[tabindex]')) ||
        children.some(c => c.hasAttribute('role') && !['button','status','heading','presentation','none'].includes(c.getAttribute('role')))) {
      out.detail = '控件语义多义'; return out;
    }
    out.bound = true; out.detail = '状态未知或控件不唯一';
    const held = book?.find(x => x.key === key || x.family === family);
    if (held && (held.key !== key || held.family !== family || held.name !== name)) { out.detail = '任务绑定已变化'; return out; }
    const ops = claimTitle ? ['claim'] : held ? [held.op] : type === 'local' ? ['finish','claim'] : [type];
    const rest = ts.filter(t => t !== titles[0]), nodes = [row,...children];
    // A passive task-completed note is neither a ready state nor a claim receipt.
    const completed = claimTitle && rest.filter(t => ['state','plain','text'].includes(t.role) && ['已完成','任务已完成'].includes(t.s));
    const evidence = completed?.length === 1 ? rest.filter(t => t !== completed[0]) : rest;
    const results = ops.map(op => interpret(row,evidence,nodes,op,name)).filter(Boolean);
    if (results.length === 1) {
      const v = results[0], prior = known.get(family);
      if (claimTitle && v.phase === 'ready' && !v.target.matches('button,[role="button"]')) return out;
      if (type === 'local' && nodes.some(n => n.hasAttribute('data-event') && !spec[v.op][3].includes(n.getAttribute('data-event').toLowerCase()))) return out;
      if (type === 'local' && (row.hasAttribute('tabindex') || nodes.some(n => n.tagName.includes('-') || n.shadowRoot))) return out;
      if (v.phase === 'ready' && type === 'local' && children.some(n => n !== v.target &&
          (n.hasAttribute('data-action') || n.hasAttribute('data-event')))) return out;
      if (v.phase === 'ready' && !namedType(name) && v.op === 'finish') {
        if (!(row.matches(taskRow) && v.target.matches(control)) && !rest.some(t => ['可一键完成','可完成'].includes(t.s))) return out;
        if (rest.some(t => /^\d+\/\d+$/.test(t.s) && Number(t.s.split('/')[0]) !== Number(t.s.split('/')[1]))) return out;
      }
      // 'Task completed' on a reward card does not say that its reward was collected.
      if (v.phase === 'done' && v.op === 'finish' && !held &&
          !(prior?.key === key && prior.name === name && prior.finishRow === row) &&
          !rest.some(t => spec.finish[0].includes(t.s) && t.n.closest(disabled))) return out;
      Object.assign(out,v);
    }
    return out;
  }

  function preferences() {
    try {
      const read = (k,valid) => {
        const raw = localStorage.getItem(k), obj = raw === null ? {} : JSON.parse(raw);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length > 256 ||
            !Object.entries(obj).every(([s,v]) => valid(s) && v === false)) throw Error();
        return obj;
      };
      return {id:read(SEL,idOK),text:read(TEXT_SEL,validFamily)};
    } catch (_) { return null; }
  }
  function attempts() {
    try {
      const raw = sessionStorage.getItem(BOOK); if (raw === null) return [];
      const b = JSON.parse(raw);
      if (!b || !/^\d{4}-\d{1,2}-\d{1,2}$/.test(b.day) || !Array.isArray(b.items) || b.items.length > 128 ||
          !b.items.every(x => x && validFamily(x.family) && (x.key === x.family || idOK(x.key)) && typeOf(x.name) &&
            familyOf(typeOf(x.name),x.name) === x.family && (typeOf(x.name) === 'local' ? ['claim','finish'] : [x.family]).includes(x.op))) return null;
      return b.day === initialDay ? b.items : [];
    } catch (_) { return null; }
  }
  const overlaps = (a,b) => a.key === b.key || a.family === b.family;
  function reserve(row) {
    const items = attempts();
    if (!items || items.length >= 128 || day() !== initialDay || items.some(x => overlaps(row,x))) return false;
    const {key,family,name,op} = row;
    items.push({key,family,name,op});
    try {
      sessionStorage.setItem(BOOK,JSON.stringify({day:initialDay,items}));
      return attempts()?.some(x => x.key === key && x.family === family && x.name === name && x.op === op);
    } catch (_) { return false; }
  }

  // Compare only page-owned current-account markers, in memory. A target user's card isn't an account anchor.
  const currentIds = ['data-current-account-id','data-current-user-id','data-current-uid'];
  function accountMark(body) {
    const marked = all(body,currentIds.map(k => '['+k+']').join(','));
    if (marked.length > 16) return null;
    const roots = [document.documentElement,body,document.getElementById('app'),document.getElementById('root'),...all(body,'main,[role="main"],[aria-label="当前账号"],[aria-label="当前账户"],[aria-label="当前用户"]')];
    if (roots.length > 32) return null;
    const ids = new Set();
    for (const n of new Set([...roots,...marked])) {
      if (!n || n.closest(rowSel+','+island)) continue;
      for (const k of roots.includes(n) ? [...currentIds,'data-account-id','data-user-id','data-uid'] : currentIds) {
        const v = n.getAttribute(k); if (v === null) continue;
        if (!/^[a-zA-Z0-9_.:@-]{1,128}$/.test(v) || /^(?:0+|null|undefined|guest|anonymous|unknown)$/i.test(v)) return null;
        ids.add(v);
      }
    }
    return ids.size > 1 ? null : (ids.values().next().value || '');
  }
  const modal = 'dialog,[aria-modal="true"],[role="dialog"],[role="alertdialog"],[popover],.modal,.overlay,.mask,.modal-mask,.van-overlay,[data-modal="true"]';
  const notice = '[role="alert"],[role="status"],.toast,.error,.checkpoint,[data-checkpoint],[data-risk],h1,h2';
  const checkpoint = /风控|人机|安全验证|验证码|校验|切换账号|账号切换|账号异常|重新登录|登录失效|请登录|身份验证|captcha|challenge|checkpoint|account.switch/i;
  function interrupted(body) {
    const ns = all(body,modal+','+notice);
    return ns.length > 256 || ns.some(n => {
      if (n.matches(modal)) return (n.tagName === 'DIALOG' && n.hasAttribute('open')) || shown(n,true);
      if (!shown(n)) return false;
      const s = text(n), moduleName = n.matches('h1,h2') && /^(?:订阅|支付)?校验点$/.test(s);
      return n.matches('.checkpoint') || ['data-checkpoint','data-risk'].some(k => n.hasAttribute(k) && !['false','0','none'].includes(n.getAttribute(k))) ||
        (!moduleName && checkpoint.test(s)) || (n.matches('[role="alert"],.toast,.error') && risk.test(s));
    });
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

  function mount() {
    if (!atHome() || location.href !== initialURL || !document.body || document.getElementById(HOST)) return;
    const el = (tag,s) => { const n = document.createElement(tag); if (s) n.textContent = s; return n; };
    const body = document.body, host = el('div'); host.id = HOST;
    const done = completionSignals(host,'wfp_auto_done_v1','2');
    host.style.cssText = 'position:fixed;bottom:10px;left:6px;z-index:2147483647';
    const root = host.attachShadow({mode:'closed'}), css = el('style');
    css.textContent = ':host{all:initial}section,button{font:13px/1.45 system-ui}section{background:#182b38;color:white;max-width:min(86vw,290px);max-height:52vh;overflow:auto;padding:8px;border-radius:10px}button{margin:2px;padding:5px;border:0;border-radius:5px;background:#17637d;color:white}button:disabled{opacity:.5}label,small{display:block}pre{font:inherit;white-space:pre-wrap;margin:4px 0}[hidden]{display:none!important}';
    const box = el('section'), stats = el('pre'), info = el('small'), result = el('pre'), list = el('div');
    result.setAttribute('role','status');
    const known = new Map(), spent = new Map(), optedOut = new Set();
    let job = null, timer = 0, paintTimer = 0, signature = '', note = '进页只读，按勾选执行。';
    const samePage = () => atHome() && location.href === initialURL && day() === initialDay && document.body === body && host.parentElement === body;
    const visible = () => samePage() && !document.hidden && document.visibilityState === 'visible';
    const live = () => visible() && typeof document.hasFocus === 'function' && document.hasFocus();
    const picked = (r,p) => !!p && !optedOut.has(r.family) && p.text[r.family] !== false && (r.id === null || p.id[r.id] !== false);
    const confirms = (w,r) => r?.phase === 'done' && r.op === w.op && r.key === w.key && r.family === w.family && r.name === w.name &&
      (w.id !== null || w.row === r.row);
    let anchor = '', accountLost = false, promptWatch = false, entryMuted = false, entryTimer = 0, armedFor = '';
    const suppressEntry = location.hash.startsWith('#qfp-auto=0&');
    function entryOn() {
      try { return !entryMuted && localStorage.getItem(ENTRY) === '1'; } catch (_) { return false; }
    }
    function cancelEntry() { clearTimeout(entryTimer); entryTimer = 0; armedFor = ''; }
    function stop(message) { cancelEntry(); clearTimeout(timer); timer = 0; job = null; note = message; }
    function context() {
      const account = accountMark(body);
      if (anchor && anchor !== account) accountLost = true;
      if (!anchor && account) anchor = account;
      const block = accountLost || account === null ? '原页账号变化或不唯一，请重新进页。' :
        interrupted(body) ? '原页有弹层或校验提示，已停止。' : '';
      return {account,block};
    }
    // Remove only our overlay from layout during the synchronous inspection/dispatch. Never
    // bring an original control into view or uncover a page overlay. Finally restores our UI.
    function original(fn) {
      const v = host.style.display; host.style.display = 'none';
      try { return fn(); } finally { host.style.display = v; }
    }
    function snapshot() {
      const prefs = preferences(), book = attempts();
      const held = [...spent.values(),...(book || [])];
      const candidates = discover(body), seen = (candidates || []).map(r => inspect(r,held,known));
      const rows = new Map(), skipped = new Map();
      const skip = s => skipped.set(s,(skipped.get(s) || 0)+1);
      if (!candidates) skip('页面超出定位上限');
      for (const r of seen) {
        if (!r.family || !r.bound) { skip(r.detail); continue; }
        if (seen.some(v => v !== r && (v.family === r.family || (r.id !== null && v.id === r.id)))) { skip('同名或重复 ID'); continue; }
        const old = known.get(r.family), attempt = spent.get(r.family);
        if ((old && (old.key !== r.key || old.name !== r.name)) || (attempt && r.id === null && attempt.row !== r.row)) { skip('任务行已变化'); continue; }
        known.set(r.family,{key:r.key,id:r.id,type:r.type,name:r.name,family:r.family,
          finishRow:r.op === 'finish' ? r.row : r.op === 'claim' ? null : old?.finishRow});
        r.held = held.some(x => overlaps(r,x)); rows.set(r.family,r);
      }
      // A vanished/ambiguous row must not turn an outstanding 0/1 into an apparent completion.
      for (const [f,r] of known) if (!rows.has(f)) rows.set(f,{...r,phase:'unknown',detail:'任务行待重新确认',held:held.some(x => overlaps(r,x))});
      const scope = context();
      const samples = Array.from(new Set(seen.filter(r => r.detail === '未识别标题')
        .flatMap(r => tokens(r.row).filter(t => ['title','plain','text'].includes(t.role)).map(t => t.s))
        .filter(s => shortLocal(s)))).slice(0,4);
      return {rows,prefs,book,skipped,seen,samples,account:scope.account,block:scope.block || (!candidates ? '页面超出定位上限。' : '')};
    }
    const eligible = (r,s) => r && r.phase === 'ready' && !r.held && !s.block && s.book && picked(r,s.prefs);
    const watchHint = s => eligible(s.rows.get('video'),s);
    function signPlan(s,manual) {
      const daily = s.rows.get('sign'), video = s.rows.get('video'), queue = [];
      if (eligible(daily,s)) queue.push(daily);
      if (manual && (daily?.phase === 'done' || queue.length) && eligible(video,s)) queue.push(video);
      return queue;
    }
    function plan(s,full) { return signPlan(s,!full).concat(full ? Array.from(s.rows.values()).filter(r => r.type === 'local' && eligible(r,s)) : []); }
    function start(full,entryAccount='') {
      if (job || !live()) return;
      cancelEntry();
      let s;
      try { s = original(snapshot); } catch (_) { stop('原页读取中断，已停止。'); render(); return; }
      if (s.block || (entryAccount && (!entryOn() || s.account !== entryAccount))) { stop(s.block || '进页自动已取消。'); render(); return; }
      promptWatch = full;
      const queue = plan(s,full); // Freeze original identities and controls. Observations never append newly ready work.
      if (!queue.length) { note = '没有待执行的原页操作。'; render(); return; }
      job = {queue,pending:new Map(),sent:[],round:1,full,entry:!!entryAccount,account:s.account,daily:s.rows.get('sign'),
        signal:full ? done.begin() : null}; step();
    }
    function changedIssued(w,seen) {
      const matches = seen.filter(r => r.row === w.row || r.family === w.family || (w.id !== null && r.id === w.id));
      const r = matches[0], row = r?.row || (w.row.isConnected ? w.row : null);
      if (!row) return false; // Disappearance is neither a receipt nor permission to try again.
      return matches.length > 1 || row.getAttribute('data-task-id') !== w.id || (!w.id && row !== w.row) ||
        (r?.family && (r.family !== w.family || r.name !== w.name)) || badContext(row,w.type === 'local',true,r?.claimTitle) || checkpoint.test(text(row)) ||
        (w.type === 'local' && /视频|播放|前往|打开应用|去浏览|去搜索|外链|转账|提现|注销/.test(text(row).replace(w.name,'')));
    }
    function batchBlock(j,s) {
      if (s.block || !s.prefs || !s.book) return s.block || '本地记录不可读，已停止。';
      if (s.account !== j.account || (j.entry && !entryOn())) return '账号或进页开关已变化，已停止。';
      for (const w of j.sent) if (changedIssued(w,s.seen)) return '原页已触发行出现校验或任务绑定变化，已停止。';
      for (const w of j.queue) {
        const r = s.rows.get(w.family);
        if (!picked(w,s.prefs) || confirms(w,r) || (r?.held && r.key === w.key && r.name === w.name)) continue;
        if (!eligible(r,s) || r.key !== w.key || r.name !== w.name || r.row !== w.row || r.target !== w.target || r.op !== w.op)
          return '原页任务或控件已变化，已停止。';
      }
      return '';
    }
    function advance(j) {
      const s = snapshot(), block = batchBlock(j,s);
      if (block) { stop(block); return; }
      for (const [f,w] of j.pending) if (confirms(w,s.rows.get(f))) j.pending.delete(f);
      while (j.round === 1 && j.queue.length) {
        const w = j.queue.shift(), r = s.rows.get(w.family);
        if (!picked(w,s.prefs) || confirms(w,r)) continue;
        if (r?.held) { j.signal = null; continue; } // A reservation is not a receipt.
        // A missing sign receipt cancels only its dependent player. It never becomes a later-round write.
        if (w.op === 'video' && (j.full || !j.daily || !confirms(j.daily,s.rows.get('sign')))) continue;
        if (j.sent.length && !s.account) { stop('原页缺少可核对的账号标记，后续操作已停止。'); return; }
        if (!live() || job !== j || !exposed(r.target) || !reserve(r)) { stop('未取得唯一操作记录，已停止。'); return; }
        spent.set(r.family,r); j.pending.set(r.family,r); j.sent.push(r);
        note = r.op === 'video' ? '等待原页正常观看及同一行确认。' : '已点原页控件，等待确认：'+r.name;
        if (r.op === 'video') box.hidden = true;
        try { r.target.click(); } catch (_) { j.signal = null; note = '操作结果未知，此项只回读：'+r.name; }
        return;
      }
      if (!j.pending.size) {
        // A later scheduled readback settling the last issued action is also normal completion.
        if (j.full && j.sent.length && job === j && live()) done.complete(j.signal);
        stop(j.round === 1 ? '本批检查结束。完成数以原页任务行确认为准。' : '原页已确认；只读轮结束。');
      } else if (j.round === 3) stop('第 3 轮：仍有未确认项；保留逐项操作记录。');
      else note = '第 '+(++j.round)+' 轮仅回读：'+Array.from(j.pending.values(),w => w.name).join('、')+'。';
    }
    function step() {
      const j = job;
      if (!j || !live()) { stop('页面或前台已变化，已停止。'); render(); return; }
      try { original(() => advance(j)); } catch (_) { stop('原页读取中断，已停止。'); }
      if (job === j && live()) timer = setTimeout(step,j.round === 1 ? 550 : 1000);
      render();
    }
    function button(label,fn) {
      const b = el('button',label); b.type = 'button';
      b.addEventListener('click',e => { if (e.isTrusted && live() && !b.disabled) fn(); }); return b;
    }
    const fold = button('福利面板',() => { box.hidden = !box.hidden; render(); });
    const topSign = button('单独签到',() => start(false)), listSign = button('签到',() => start(false));
    const auto = button('全自动（最多 3 轮）',() => start(true));
    const refresh = button('刷新数据',() => { if (!job) note = '已重新读取原页。'; render(); });
    const halt = button('停止',() => { stop('已手动停止。'); render(); });
    function armEntry() {
      cancelEntry();
      if (job || !entryOn() || suppressEntry || !live()) return;
      try {
        const g = context();
        if (g.block || !g.account) { note = g.block || '进页自动未启动：原页缺少可核对的账号标记。'; return; }
        armedFor = g.account;
        note = '进页自动将在 8 秒后按勾选执行；停止或关闭开关可取消。';
        entryTimer = setTimeout(() => {
          const account = armedFor; cancelEntry();
          if (account && !job && entryOn() && live()) start(true,account); else render();
        },ENTRY_DELAY);
      } catch (_) { stop('原页状态未知，进页自动已取消。'); }
    }
    const entrySwitch = button('进福利中心自动：关',() => {
      const on = !entryOn(); cancelEntry();
      if (!on && job?.entry) stop('进页自动已关闭，本批已停止。');
      try {
        const v = on ? '1' : '0'; localStorage.setItem(ENTRY,v);
        if (localStorage.getItem(ENTRY) !== v) throw Error();
        entryMuted = false; note = on ? '进页自动已开启。' : '进页自动已关闭。';
        if (on) armEntry();
      } catch (_) { entryMuted = true; stop('开关未保存，本页进页自动已关闭。'); }
      render();
    });
    function select(r,on) {
      const p = preferences();
      if (!on) optedOut.add(r.family);
      try {
        if (!p) throw Error();
        const save = (k,m,id,cap) => {
          if (on) delete m[id]; else m[id] = false;
          if (Object.keys(m).length > cap) throw Error();
          localStorage.setItem(k,JSON.stringify(m));
        };
        // Keep the legacy map numeric-only. The unique caption also remembers an opt-out
        // when the same page layout switches between keyed and classless cards on re-entry.
        if (r.id !== null) save(SEL,p.id,r.id,200);
        save(TEXT_SEL,p.text,r.family,256);
        const saved = preferences();
        if (!saved || (saved.text[r.family] !== false) !== on || (r.id !== null && (saved.id[r.id] !== false) !== on)) throw Error();
        optedOut.delete(r.family);
      } catch (_) { optedOut.add(r.family); stop('选择未保存，本页保持未勾选。'); }
      signature = ''; render();
    }
    function render() {
      if (!host.isConnected) { stop('页面已变化。'); return; }
      if (host.hidden !== !samePage()) host.hidden = !samePage();
      if (!visible()) {
        if (job || entryTimer) stop('页面或前台已变化，已停止。');
        result.textContent = note; return;
      }
      const focused = live();
      if (!focused && (job || entryTimer)) stop('窗口失焦，自动批次已停止；返回后仅回读。');
      let s, block;
      try { original(() => { s = snapshot(); block = job ? batchBlock(job,s) : s.block; }); } catch (_) {
        stop('读取中断，状态未知。'); topSign.disabled = listSign.disabled = auto.disabled = halt.disabled = true;
        stats.textContent = '任务进度：未知'; result.textContent = note; list.replaceChildren(); signature = ''; return;
      }
      const entry = entryOn();
      entrySwitch.textContent = '进福利中心自动：'+(entry ? '开' : '关'); entrySwitch.setAttribute('aria-pressed',String(entry));
      if (block || (entryTimer && (!entry || s.account !== armedFor || !s.prefs || !s.book))) stop(block || '进页自动已取消。');
      const rows = Array.from(s.rows.values()), selected = rows.filter(r => picked(r,s.prefs));
      const done = selected.filter(r => r.phase === 'done').length;
      stats.textContent = !s.prefs ? '任务进度：未知（选择记录不可读）' : s.block ? '任务进度：未知（原页状态待确认）' : !rows.length ? '任务进度：未知（未定位到可确认身份的任务行）' : '任务进度：'+done+'/'+selected.length+'\n待做任务：'+(selected.length-done)+' 条（含未确认）';
      info.textContent = Array.from(s.skipped,([k,v]) => k+' ×'+v).join('；') +
        (s.samples.length ? '；未识别标题示例：'+s.samples.join('、') : '');
      const pendingNames = rows.filter(r => r.held && r.phase !== 'done').map(r => r.name);
      result.textContent = s.book ? note + (pendingNames.length ? ' 只读等待（未确认）：'+pendingNames.join('、')+'。' : '') +
        (promptWatch && watchHint(s) ? ' 签到视频请在原页自行观看。' : '') : '操作记录不可读，本页只读。';
      fold.disabled = entrySwitch.disabled = refresh.disabled = !focused;
      topSign.disabled = listSign.disabled = !focused || !!job || !plan(s,false).length;
      auto.disabled = !focused || !!job || (!plan(s,true).length && !watchHint(s)); halt.disabled = !job && !entryTimer; halt.hidden = halt.disabled;
      const data = rows.map(r => [r.key,r.name,picked(r,s.prefs),r.phase === 'done' ? '已确认：'+r.detail : r.held ? '已触发 · 未确认' : r.detail]);
      const sig = JSON.stringify([!!s.prefs,data]);
      if (signature !== sig) {
        signature = sig;
        list.replaceChildren(...data.map(([key,name,on,detail],i) => {
          const label = el('label'), c = el('input'); c.type = 'checkbox'; c.checked = on; c.disabled = !s.prefs || !focused;
          c.setAttribute('aria-label','自动任务：'+name);
          c.addEventListener('change',e => { if (e.isTrusted && live() && !c.disabled && c.isConnected) select(rows[i],c.checked); });
          label.append(c,el('span',name+' · '+detail)); return label;
        }));
        if (!rows.length) list.textContent = '尚未定位到可确认身份的任务行。';
      }
    }
    box.append(entrySwitch,topSign,auto,refresh,stats,result,el('strong','任务列表'),listSign,list,info);
    root.append(css,fold,halt,box); body.append(host);
    done.restore();
    const pause = message => { if (job || entryTimer) stop(message); render(); };
    window.addEventListener('pagehide',() => pause('页面已离开，自动批次已停止。'));
    window.addEventListener('blur',() => pause('窗口失焦，自动批次已停止；返回后仅回读。'));
    for (const e of ['popstate','hashchange']) window.addEventListener(e,() => pause('页面路由变化，自动批次已停止。'));
    window.navigation?.addEventListener('currententrychange',() => pause('页面路由变化，自动批次已停止。'));
    for (const e of ['focus','pageshow','storage','resize']) window.addEventListener(e,render);
    document.addEventListener('visibilitychange',() => {
      if (document.hidden || document.visibilityState !== 'visible') pause('页面进入后台，自动批次已停止；返回后仅回读。');
      else render();
    });
    const repaint = () => {
      if (paintTimer || !host.isConnected || document.hidden) return;
      paintTimer = setTimeout(() => { paintTimer = 0; render(); },120);
    };
    document.addEventListener('scroll',repaint,{passive:true,capture:true});
    if (typeof MutationObserver === 'function') new MutationObserver(records => {
      if (!records.some(r => r.target !== host)) return;
      if (job || entryTimer) {
        try {
          const g = context();
          if (!live() || g.block || g.account !== (job ? job.account : armedFor)) stop(g.block || '页面或账号已变化，已停止。');
        } catch (_) { stop('原页读取中断，已停止。'); }
      }
      repaint();
    }).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
    armEntry(); render();
  }
  if (!document.body) { document.addEventListener('DOMContentLoaded',mount,{once:true}); return 'WFP_WAIT'; }
  mount(); return 'WFP_READY';
})();
