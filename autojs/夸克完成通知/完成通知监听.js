// AutoJs6 6.8 · 只监听助手正式完成通知。require 本文件不会启动监听或操作手机。
'use strict';
var 通知源 = ['io.eta.quarkfarm', 'org.autojs.autojs6'];
var 标题表 = {farm:'芭芭农场任务已完成', welfare:'福利中心任务已完成'};
function 解析通知(流程, 通知) {
    if (!Object.prototype.hasOwnProperty.call(标题表, 流程) || !通知) return null;
    // 先看来源（模块或 AutoJs6 监听脚本），不读取其他应用的内容；自检通知不会命中。
    if (通知源.indexOf(String(通知.getPackageName())) < 0 || String(通知.getTitle()) !== 标题表[流程]) return null;
    var 文本 = String(通知.getText() || '');
    var m = /^耗时：(\d{2}):([0-5]\d):([0-5]\d)$/.exec(文本);
    if (!m) return null;
    var 秒 = Number(m[1])*3600 + Number(m[2])*60 + Number(m[3]);
    if (秒 > 86400) return null;
    return {流程:流程, 标题:标题表[流程], 耗时:文本.slice(3), 总秒数:秒};
}
function 监听一次(流程, 完成后) {
    if (!Object.prototype.hasOwnProperty.call(标题表,流程) || typeof 完成后 !== 'function') throw Error('需要有效的流程和回调');
    var 活跃 = true, 保活 = null;
    function 停止监听() {
        if (!活跃) return;
        活跃 = false;
        if (保活 !== null) clearInterval(保活);
        try { events.removeListener('notification', 收到); } catch (_) {}
    }
    function 收到(通知) {
        if (!活跃) return;
        var 信息;
        try { 信息 = 解析通知(流程,通知); } catch (_) { return; }
        if (!信息) return;
        停止监听();
        完成后(信息);
    }
    events.observeNotification();
    events.on('notification', 收到);
    保活 = setInterval(function () {}, 60000); // 不轮询通知；只让单独运行的示例保持监听。
    return 停止监听;
}
module.exports = {监听一次:监听一次, 解析通知:解析通知};
