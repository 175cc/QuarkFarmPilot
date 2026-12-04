/**
 * AutoJs6 单入口：唤醒解锁 → 直链打开夸克芭芭农场 → 等待本轮完成通知 → 桌面清理并息屏。
 * 通知监听直接集成在本文件；只依赖公共模块/屏幕控制.js、公共模块/桌面清理.js。
 *
 * 可选参数：waitMaxMin（最长等待分钟数，默认 30，最大 720）。
 */
"use strict";
auto.waitFor();

var 夸克包名 = "com.quark.browser";
var 农场地址 = "https://b.quark.cn/apps/quark_baba_farm/routes/index";
var 通知包名 = "io.eta.quarkfarm";
var 通知标题 = "芭芭农场任务已完成";
var 通知ID = 17101;
var 默认等待分钟 = 30;
var 参数 = {};
try { 参数 = engines.myEngine().execArgv || {}; } catch (错误) {}
var 等待分钟 = Number(参数.waitMaxMin);
if (!isFinite(等待分钟) || 等待分钟 < 1) 等待分钟 = 默认等待分钟;
等待分钟 = Math.min(等待分钟, 720);
var 等待上限毫秒 = 等待分钟 * 60 * 1000;

function 日志(文字) { console.log("[芭芭农场] " + 文字); }

function 加载模块(文件名) {
    var 路径 = "/storage/emulated/0/脚本/公共模块/" + 文件名;
    try { return require(路径); }
    catch (错误) { throw new Error("无法加载公共模块《" + 文件名 + "》：" + 错误); }
}

function 解析完成通知(通知) {
    if (!通知) return null;
    try {
        if (String(通知.getPackageName()) !== 通知包名 || String(通知.getTitle()) !== 通知标题) return null;
        var 正文 = String(通知.getText() || "");
        var 匹配 = /^耗时：(\d{2}):([0-5]\d):([0-5]\d)(?:，今日获得：(—|0|[1-9]\d{0,15})(金币|肥料))?$/.exec(正文);
        if (!匹配) return null;
        var 秒数 = Number(匹配[1]) * 3600 + Number(匹配[2]) * 60 + Number(匹配[3]);
        if (秒数 > 86400) return null;
        if (匹配[5] && 匹配[5] !== "肥料") return null;
        var 数量 = 匹配[4] === undefined || 匹配[4] === "—" ? null : Number(匹配[4]);
        return {
            标题: 通知标题,
            正文: 正文,
            耗时: 匹配[1] + ":" + 匹配[2] + ":" + 匹配[3],
            数量文本: 数量 === null ? null : String(数量) + "肥料"
        };
    } catch (错误) { return null; }
}

// 以模块通知在通知栏中的发布时间确认它是脚本启动后新发出的，避免把旧通知当作本轮完成。
function 通知栏中有本轮通知(预期正文, 监听起始时间) {
    try {
        var 服务 = org.autojs.autojs.core.notification.NotificationListenerService.getInstance();
        if (!服务 || !服务.getConnected()) return false;
        var 列表 = 服务.getActiveNotifications();
        for (var 序号 = 0; 序号 < 列表.length; 序号++) {
            var 项 = 列表[序号];
            if (String(项.getPackageName()) !== 通知包名 || Number(项.getId()) !== 通知ID) continue;
            if (Number(项.getPostTime()) <= 监听起始时间) continue;
            var 原通知 = 项.getNotification();
            var extras = 原通知 && 原通知.extras;
            if (!extras) continue;
            var 标题 = String(extras.getCharSequence("android.title") || "");
            var 正文 = String(extras.getCharSequence("android.text") || "");
            if (标题 === 通知标题 && 正文 === 预期正文) return true;
        }
    } catch (错误) { 日志("读取通知发布时间失败：" + 错误); }
    return false;
}

function 清理并息屏(屏幕控制, 信息) {
    日志("已确认本轮农场完成通知：" + 信息.标题 + "；耗时 " + 信息.耗时 +
        (信息.数量文本 ? "；今日获得 " + 信息.数量文本 : ""));
    try {
        var 桌面清理 = 加载模块("桌面清理.js");
        if (桌面清理 && typeof 桌面清理.桌面点击一键清理 === "function") {
            var 已清理 = 桌面清理.桌面点击一键清理(undefined, undefined, 夸克包名);
            日志("桌面一键清理：" + (已清理 ? "完成" : "未完成"));
        } else 日志("没有可用的桌面清理函数");
    } catch (错误) { 日志("桌面清理异常：" + 错误); }
    finally {
        try {
            var 已息屏 = 屏幕控制.执行息屏();
            日志("息屏结果：" + (已息屏 ? "已确认" : "未确认"));
        } catch (错误) { 日志("息屏异常：" + 错误); }
    }
}

var 屏幕控制 = null;
var 已注册通知监听 = false;
var 完成信息 = null;
var 监听起始时间 = Date.now();
function 收到通知(通知) {
    if (完成信息) return;
    var 信息 = 解析完成通知(通知);
    if (!信息) return;
    if (!通知栏中有本轮通知(信息.正文, 监听起始时间)) {
        日志("收到匹配标题，但通知不是本轮新发出的，忽略");
        return;
    }
    完成信息 = 信息;
}

try {
    if (!app.getPackageName(夸克包名)) throw new Error("未安装夸克浏览器：" + 夸克包名);

    屏幕控制 = 加载模块("屏幕控制.js");
    var 通知服务 = org.autojs.autojs.core.notification.NotificationListenerService.getInstance();
    if (!通知服务 || !通知服务.getConnected()) {
        throw new Error("AutoJs6 通知监听服务未连接；未启动夸克");
    }

    // 先挂监听，再启动农场，避免任务完成得快时漏掉通知。
    events.observeNotification();
    events.on("notification", 收到通知);
    已注册通知监听 = true;
    监听起始时间 = Date.now();
    日志("已开始监听新的芭芭农场完成通知");

    if (!屏幕控制.唤醒解锁(3)) throw new Error("唤醒或解锁未成功，未启动农场");
    日志("屏幕已亮且已解锁");

    // 保持亮屏，避免等待期间息屏导致农场任务中断；超时或完成后会解除。
    try {
        if (typeof device.keepScreenOn === "function") {
            device.keepScreenOn(等待上限毫秒 + 60000);
            日志("已请求等待期间保持屏幕常亮");
        }
    } catch (错误) { 日志("保持屏幕常亮失败，继续等待：" + 错误); }

    app.startActivity({
        action: "android.intent.action.VIEW",
        data: 农场地址,
        packageName: 夸克包名,
        flags: 0x10000000
    });
    日志("已发出农场直链：" + 农场地址);

    var 前台截止 = Date.now() + 15000;
    while (Date.now() < 前台截止) {
        if (currentPackage() === 夸克包名) break;
        sleep(300);
    }
    if (currentPackage() !== 夸克包名) throw new Error("未确认夸克进入前台，停止等待");
    日志("前台已确认，等待农场完成通知；最长 " + 等待分钟 + " 分钟");

    var 等待截止 = Date.now() + 等待上限毫秒;
    while (!完成信息 && Date.now() < 等待截止) sleep(500);

    if (完成信息) 清理并息屏(屏幕控制, 完成信息);
    else {
        toastLog("等待农场完成通知超时；未执行清理或主动息屏");
        日志("等待超时，未收到本轮有效完成通知");
    }
} catch (错误) {
    toastLog("芭芭农场流程中止：" + 错误);
    日志("流程中止：" + 错误);
} finally {
    if (已注册通知监听) {
        try { events.removeListener("notification", 收到通知); } catch (错误) {}
    }
    try {
        if (typeof device.cancelKeepingAwake === "function") device.cancelKeepingAwake();
    } catch (错误) { 日志("解除常亮失败：" + 错误); }
}
