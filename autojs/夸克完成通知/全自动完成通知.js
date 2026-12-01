'use strict';
// 夸克农场 / 福利中心「全自动完成」通知（AutoJs6 侧实现）
// 背景：0.1.169 模块没有声明任何权限，无法自己发通知；本脚本从无障碍面板文字判断结束与否，
// 自己发一条同标题、同「耗时：HH:MM:SS」格式的通知，供既有监听脚本/自动化链路复用。
// 只读：不点击页面、不发网络请求、不读写夸克数据；仅在自己进程发通知。
// 用法：arguments 传 {流程:'farm'} 或 {流程:'welfare'}；默认 farm。

var 流程 = (function () {
    try {
        var a = engines.myEngine().execArgv || {};
        return a['流程'] === 'welfare' ? 'welfare' : 'farm';
    } catch (_) { return 'farm'; }
})();

var 标题表 = { farm: '芭芭农场任务已完成', welfare: '福利中心任务已完成' };
var 通道 = 'qfp_autojs_done_v1';
var 通栏名 = '全自动完成（AutoJs6 监听）';
var 最大毫秒 = 3 * 60 * 60 * 1000;
var 轮询毫秒 = 1000;

function 补零(n) { return (n < 10 ? '0' : '') + n; }
function 格式化(毫秒) {
    var 秒 = Math.max(0, Math.round(毫秒 / 1000));
    var h = Math.floor(秒 / 3600), m = Math.floor((秒 % 3600) / 60), s = 秒 % 60;
    return 补零(h) + ':' + 补零(m) + ':' + 补零(s);
}

function 发通知(正文) {
    var ctx = context;
    var nm = ctx.getSystemService(android.content.Context.NOTIFICATION_SERVICE);
    var 构建;
    if (android.os.Build.VERSION.SDK_INT >= 26) {
        var ch = new android.app.NotificationChannel(通道, 通栏名, android.app.NotificationManager.IMPORTANCE_DEFAULT);
        nm.createNotificationChannel(ch);
        构建 = new android.app.Notification.Builder(ctx, 通道);
    } else {
        构建 = new android.app.Notification.Builder(ctx);
    }
    构建.setContentTitle(标题表[流程]).setContentText(正文)
        .setSmallIcon(android.R.drawable.ic_dialog_info).setAutoCancel(true);
    nm.notify(流程 === 'farm' ? 17101 : 17102, 构建.build());
}

function 找结束() {
    return className('android.widget.TextView').textMatches('.*全自动结束.*').findOnce();
}
function 找停止() {
    var 个 = className('android.widget.Button').textMatches('^停止(全自动|全部)?$').find();
    for (var i = 0; i < 个.size(); i++) {
        var b = 个.get(i);
        if (b && b.enabled()) return b;
    }
    return null;
}
function 找中止() {
    return className('android.widget.TextView').textMatches('.*全自动(已停止|中止).*').findOnce();
}
function 在夸克() {
    try { return String(currentPackage()) === 'com.quark.browser'; } catch (_) { return false; }
}

if (!auto.service) {
    toastLog('需要先开启 AutoJs6 无障碍服务');
    exit();
}

var 开始 = 0, 死线 = Date.now() + 最大毫秒, 已发 = false;
toastLog('等待夸克 ' + 流程 + ' 全自动结束…');

while (Date.now() < 死线) {
    try {
        if (!在夸克()) { sleep(轮询毫秒); continue; }
        if (找中止()) { toastLog('检测到已停止/中止，不发通知'); break; }
        if (开始 === 0 && 找停止()) { 开始 = Date.now(); toastLog('检测到全自动开始'); }
        var 结束 = 找结束();
        if (结束 && 开始 !== 0) {
            var 正文 = '耗时：' + 格式化(Date.now() - 开始);
            发通知(正文);
            已发 = true;
            toastLog(标题表[流程] + ' ' + 正文);
            break;
        }
    } catch (e) {
        // 页面切换、节点过期等都只影响本轮，继续等
    }
    sleep(轮询毫秒);
}

if (!已发) toastLog('未发送通知（超时或未检测到正常结束）');
