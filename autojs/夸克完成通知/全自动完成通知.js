'use strict';
// AutoJs6 · 只监听模块发出的农场/福利全自动完成通知，不再从面板推断或重复发通知。
// 用法：arguments 传 {流程:'farm'} 或 {流程:'welfare'}；默认 farm。
var 流程 = (function () {
    try {
        var a = engines.myEngine().execArgv || {};
        return a['流程'] === 'welfare' ? 'welfare' : 'farm';
    } catch (_) { return 'farm'; }
})();
var 通知 = require('./完成通知监听.js');
toastLog('等待模块完成通知：' + (流程 === 'farm' ? '芭芭农场' : '福利中心'));
通知.监听一次(流程, function (结果) {
    toastLog(结果.标题 + '，耗时 ' + 结果.耗时 + (结果.数量文本 ? '，今日获得 ' + 结果.数量文本 : ''));
    // 在这里接续你的后续操作；本脚本不点击页面、不发请求、不创建第二条通知。
});
