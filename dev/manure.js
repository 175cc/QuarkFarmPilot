(function () {
  'use strict';
  // 施肥页仅装被动响应观察器；面板、定时编排和业务提交仍只在农场首页运行。
  function installManureCapture() {
    const FLAG = '__QFP_MANURE_CAPTURE_V2__';
    if (window[FLAG]) return 'QFP_MANURE_CAPTURE';
    window[FLAG] = true;
    try {
      const oldLog = String(localStorage.getItem('qfp_log_v1') || '');
      const oldRows = oldLog.split(String.fromCharCode(10));
      const kept = oldRows.filter(line => !line.includes('|[manure]'));
      if (kept.length !== oldRows.length)
        localStorage.setItem('qfp_log_v1', kept.filter(Boolean).join(String.fromCharCode(10)));
    } catch (_) {}
    const SEEN_KEY = 'qfp_manure_seen_v2';
    const seen = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]');
      if (Array.isArray(saved)) for (const key of saved.slice(-40)) seen.add(String(key));
    } catch (_) {}
    const xhrMeta = new WeakMap();
    const xhrHooked = new WeakSet();
    const sensitiveKey = /token|kps|cookie|authorization|password|secret|session|signature|uid|user.?id|account.?id|phone|mobile|invite.?code|nickname|^user(?:info)?$|^cip$|^ip(?:address)?$|^clientip$/i;
    let eventCount = 0;
    function bounded(value, depth) {
      if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        if (/^(?:Bearer\s+)?[A-Za-z0-9._-]{40,}$/.test(value)) return '[opaque:' + value.length + ']';
        const text = value.replace(/[\r\n]+/g, ' ');
        return text.length > 180 ? text.slice(0, 180) + '…[' + text.length + ']' : text;
      }
      if (Array.isArray(value)) {
        const rows = value.slice(0, 4).map(item => bounded(item, depth + 1));
        if (value.length > 4) rows.push('[+' + (value.length - 4) + ']');
        return rows;
      }
      if (typeof value === 'object') {
        if (depth >= 5) return '[object]';
        const keys = Object.keys(value), out = {};
        for (const key of keys.slice(0, 32))
          out[key] = sensitiveKey.test(key) ? '[redacted]' : bounded(value[key], depth + 1);
        if (keys.length > 32) out.__moreKeys = keys.length - 32;
        return out;
      }
      return String(value);
    }
    function log(message) {
      const text = String(message).replace(/[\r\n]+/g, ' ').slice(0, 2400);
      try { if (window.Qfp && typeof window.Qfp.log === 'function') { window.Qfp.log(text); return; } } catch (_) {}
      try {
        const lines = String(localStorage.getItem('qfp_log_v1') || '').split('\n').filter(Boolean);
        let seq = 0;
        for (const line of lines) {
          const bar = line.indexOf('|');
          if (bar > 0) { const n = Number(line.slice(0, bar)); if (Number.isFinite(n)) seq = Math.max(seq, n); }
        }
        lines.push((seq + 1) + '|' + text);
        localStorage.setItem('qfp_log_v1', lines.slice(-120).join('\n'));
      } catch (_) {}
    }
    function capture(method, rawUrl, status, contentType, body) {
      if (eventCount >= 40 || body == null) return;
      try {
        const u = new URL(rawUrl, location.href);
        if (u.hostname !== 'farm-server.quark.cn' && u.hostname !== 'b.quark.cn') return;
        const data = typeof body === 'string' ? JSON.parse(body) : body;
        if (!data || typeof data !== 'object') return;
        const history = u.hostname === 'farm-server.quark.cn' && u.pathname === '/manureHis' && Array.isArray(data.data);
        const manureSsr = u.hostname === 'b.quark.cn' &&
          u.pathname === '/api/v1/ssr/async-fetch/quark_baba_farm/manure';
        if (!history && !manureSsr) return;
        const historyRows = history ? data.data.map(row => bounded({createTime: row && row.createTime,
          detail: row && row.detail, from: row && row.from, title: row && row.title}, 0)) : null;
        const sample = JSON.stringify(history ? {keys: Object.keys(data), success: data.success,
          code: data.code, count: data.data.length, itemKeys: Object.keys(data.data[0] || {}), rows: historyRows}
          : bounded(data, 0));
        let hash = 2166136261;
        const keyText = method + '|' + u.host + u.pathname + '|' + status + '|' + sample;
        for (let i = 0; i < keyText.length; i++) { hash ^= keyText.charCodeAt(i); hash = Math.imul(hash, 16777619); }
        const key = (hash >>> 0).toString(16);
        if (seen.has(key)) return;
        seen.add(key);
        try { localStorage.setItem(SEEN_KEY, JSON.stringify(Array.from(seen).slice(-40))); } catch (_) {}
        eventCount++;
        // 只记参数键名与分页类键值（不记 kps/token 等敏感值），用于确定主动补拉的参数。
        const keys = [...u.searchParams.keys()];
        const paging = keys.filter(k => /page|size|limit|offset|count|num/i.test(k))
          .map(k => k + '=' + u.searchParams.get(k)).join('&');
        log('[manure-v2] params keys=' + keys.filter(k => !/kps|token|sign|auth|cookie/i.test(k)).join(',') +
          ' | paging=' + (paging || 'none'));
        const prefix = '[manure-v2] ' + String(method || 'GET').toUpperCase() + ' ' + u.host + u.pathname +
          ' status=' + status + ' type=' + String(contentType || '').slice(0, 80);
        if (historyRows) {
          log(prefix + ' meta=' + JSON.stringify({success: data.success, code: data.code,
            count: data.data.length, keys: Object.keys(data), itemKeys: Object.keys(data.data[0] || {})}));
          for (let offset = 0; offset < historyRows.length; offset += 8)
            log(prefix + ' rows[' + offset + ']=' + JSON.stringify(historyRows.slice(offset, offset + 8)));
        } else log(prefix + ' body=' + sample);
      } catch (_) {}
    }
    const XHR = typeof XMLHttpRequest === 'undefined' ? null : XMLHttpRequest;
    if (XHR && XHR.prototype && typeof XHR.prototype.open === 'function') {
      const originalOpen = XHR.prototype.open;
      XHR.prototype.open = function (method, url) {
        xhrMeta.set(this, {method: String(method || 'GET'), url: String(url || '')});
        if (!xhrHooked.has(this)) {
          this.addEventListener('load', function () {
            try {
              const meta = xhrMeta.get(this);
              if (!meta) return;
              let body = this.responseType === 'json' ? this.response : this.responseText;
              if (typeof body !== 'string' && body != null) body = JSON.stringify(body);
              capture(meta.method, this.responseURL || meta.url, this.status,
                this.getResponseHeader('content-type'), body);
            } catch (_) {}
          });
          xhrHooked.add(this);
        }
        return Reflect.apply(originalOpen, this, arguments);
      };
    }
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (input) {
        const rawUrl = typeof input === 'string' ? input : (input && (input.url || String(input)));
        const method = input && typeof input === 'object' && input.method ? input.method : 'GET';
        const promise = Reflect.apply(originalFetch, this, arguments);
        return promise.then(response => {
          try {
            const clone = response.clone();
            clone.text().then(body => capture(method, response.url || rawUrl, response.status,
              response.headers && response.headers.get ? response.headers.get('content-type') : '', body)).catch(() => {});
          } catch (_) {}
          return response;
        });
      };
    }
    log('[manure-v2] passive response capture armed');
    return 'QFP_MANURE_CAPTURE';
  }
  return installManureCapture();
})();
