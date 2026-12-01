/**
 * 夸克 · 芭芭农场 ：启动 + 等助手跑完 + 清理息屏
 *
 * 检测走无障碍（AutoJs 强项），不靠模块日志：
 *   按钮「全自动进行中…」 → 运行中
 *   结果区「全自动结束 / 已停止 / 中止」 → 结束
 * 面板被收起、无障碍拿不到节点时，自动退化为读模块日志兜底。
 *
 * 依赖公共模块：
 *   公共模块/屏幕控制.js  → 唤醒、上滑解锁、Root force-stop / 息屏
 *   公共模块/桌面清理.js  → 回桌面 + 双重点击一键清理
 *
 * 参数（engines.myEngine().execArgv，均可缺省）：
 *   cold       = "1"   冷启动 force-stop（需 root）
 *   skipOpen   = "1"   不发 intent，只等当前页面
 *   noWake     = "1"   跳过唤醒解锁
 *   waitDone   = "0"   不等助手，启动完就走
 *   autoStart  = "1"   未见运行中时自己点「全自动」（默认不自启）
 *   startSec   = 120   等「运行中」出现的最长秒数
 *   idleSec    = 120   运行中消失后再静默多久算结束
 *   waitMaxMin = 30    总等待上限（可写小数）
 *   clean      = "0"   跳过桌面一键清理
 *   screenOff  = "0"   跳过息屏（默认会息屏）
 */
"auto";
auto.waitFor();

var 夸克包名 = "com.quark.browser";
var 农场地址 = "https://b.quark.cn/apps/quark_baba_farm/routes/index";
var 日志路径 = "/storage/emulated/0/Android/media/com.quark.browser/qfp_log.txt";

var 参数 = {};
try { 参数 = engines.myEngine().execArgv || {}; } catch (错误) { 参数 = {}; }
var 冷启动 = String(参数.cold || "") === "1";
var 跳过打开 = String(参数.skipOpen || "") === "1";
var 跳过唤醒 = String(参数.noWake || "") === "1";
var 等待完成 = String(参数.waitDone || "1") !== "0";
var 自动启动 = String(参数.autoStart || "0") === "1";
var 启动宽限秒 = Number(参数.startSec) > 0 ? Number(参数.startSec) : 120;
var 空闲秒 = Number(参数.idleSec) > 0 ? Number(参数.idleSec) : 120;
var 上限秒 = Number(参数.waitMaxMin) > 0 ? Number(参数.waitMaxMin) * 60 : 30 * 60;
var 清理内存 = String(参数.clean || "1") !== "0";
var 结束息屏 = String(参数.screenOff || "1") !== "0";

function 日志(内容) { console.log("[芭芭农场] " + 内容); }

// ---------------- 公共模块 ----------------
function 加载模块(文件名) {
    var 候选路径 = [
        "./公共模块/" + 文件名,
        files.cwd() + "/公共模块/" + 文件名,
        "/storage/emulated/0/脚本/公共模块/" + 文件名
    ];
    for (var 序号 = 0; 序号 < 候选路径.length; 序号++) {
        try {
            var 模块 = require(候选路径[序号]);
            if (模块) { 日志("已加载公共模块：" + 候选路径[序号]); return 模块; }
        } catch (错误) {}
    }
    return null;
}

function 已安装(包名) {
    try { return !!app.getPackageName(包名); } catch (错误) { return false; }
}

function 冷启动夸克(屏幕) {
    if (!屏幕) { 日志("无公共模块，跳过 force-stop"); return; }
    var 结果 = 屏幕.rootShell("am force-stop " + 夸克包名);
    if (结果 && Number(结果.code) === 0) {
        日志("已 force-stop 夸克，等待进程回收");
        sleep(900);
    } else 日志("force-stop 失败（未授权 root），降级为热启动");
}

function 打开农场() {
    app.startActivity({
        action: "android.intent.action.VIEW",
        data: 农场地址,
        packageName: 夸克包名,
        flags: 0x10000000 // FLAG_ACTIVITY_NEW_TASK
    });
    日志("已发出 VIEW intent → " + 农场地址);
}

function 等待前台(超时毫秒) {
    var 截止 = Date.now() + (超时毫秒 || 10000);
    while (Date.now() < 截止) {
        try { if (currentPackage() === 夸克包名) return true; } catch (错误) { return false; }
        sleep(200);
    }
    return false;
}

// ---------------- 无障碍信号 ----------------
// 按钮：运行中 = 「全自动进行中…」；空闲 = 「全自动（签到→礼包→广告→游戏→App）」
function 农场运行中() {
    try { return textContains("全自动进行中").findOnce() !== null; } catch (错误) { return false; }
}

var 农场结束词 = ["全自动结束", "全自动已停止", "全自动中止", "全自动启动已取消", "自动执行未开始"];
function 农场结果文本() {
    for (var 序号 = 0; 序号 < 农场结束词.length; 序号++) {
        try {
            var 节点 = textContains(农场结束词[序号]).findOnce();
            if (节点) return String(节点.text() || "");
        } catch (错误) {}
    }
    return "";
}

// 面板收起时无障碍拿不到助手节点，返回 true → 走日志兜底
function 面板不可见() {
    try {
        return textContains("全自动").findOnce() === null && 农场结果文本() === "";
    } catch (错误) { return true; }
}

function 点击全自动() {
    var 按钮 = textContains("全自动（").findOnce();
    if (!按钮) 按钮 = textStartsWith("全自动").findOnce();
    if (!按钮) { 日志("找不到「全自动」按钮，未自启"); return false; }
    if (!按钮.clickable()) {
        var 父 = 按钮.parent();
        while (父 && !父.clickable()) 父 = 父.parent();
        if (!父) { 日志("「全自动」按钮不可点击，未自启"); return false; }
        父.click();
    } else 按钮.click();
    日志("已点击「全自动」");
    return true;
}

// ---------------- 日志兜底（只在面板收起时用） ----------------
function 文件长度() {
    try { return new java.io.File(日志路径).length(); } catch (错误) { return -1; }
}
function 读取新增(偏移) {
    var 文件 = new java.io.File(日志路径);
    if (!文件.exists()) return {偏移: 偏移, 文本: ""};
    var 总长 = 文件.length();
    if (总长 < 偏移) 偏移 = 0;
    if (总长 === 偏移) return {偏移: 偏移, 文本: ""};
    var 起读 = 偏移;
    if (总长 - 起读 > 512 * 1024) 起读 = 总长 - 512 * 1024;
    var 流 = new java.io.RandomAccessFile(文件, "r");
    流.seek(起读);
    var 缓冲 = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 总长 - 起读);
    流.readFully(缓冲);
    流.close();
    return {偏移: 总长, 文本: new java.lang.String(缓冲, "UTF-8")};
}
var 日志结束词 = ["全自动结束", "全自动已停止", "全自动中止", "全自动启动已取消"];

// ---------------- 等待助手完成 ----------------
function 等待助手完成() {
    var 基线结果 = 农场结果文本();
    var 日志位置 = 文件长度();
    var 开始 = Date.now();
    var 见过运行中 = false;
    var 最后活动 = 开始;
    var 已自启 = false;
    日志("开始等待：基线结果=" + (基线结果 ? 基线结果.replace(/\s+/g, " ").slice(0, 24) : "无"));
    while (true) {
        var 现在 = Date.now();
        var 运行中 = 农场运行中();

        // 阶段一：等「运行中」出现
        if (!见过运行中) {
            if (运行中) {
                见过运行中 = true;
                最后活动 = 现在;
                日志("检测到全自动运行中");
            } else if (!已自启 && 自动启动 && 现在 - 开始 > 12000) {
                已自启 = true;
                点击全自动();
            }
        }

        // 阶段二：运行中消失 + 结果文本刷新 = 完成
        if (见过运行中) {
            if (运行中) 最后活动 = 现在;
            else {
                var 结果 = 农场结果文本();
                if (结果 && 结果 !== 基线结果) {
                    日志("农场助手结束：" + 结果.replace(/\s+/g, " ").slice(0, 60));
                    return {ok: true, 原因: "结果文本"};
                }
                if (现在 - 最后活动 >= 空闲秒 * 1000) {
                    日志("运行中已消失且静默 " + 空闲秒 + "s，视为结束");
                    return {ok: true, 原因: "静默兜底"};
                }
            }
        }

        // 面板收起时无障碍无信号 → 只在该情况下读日志兜底
        if (面板不可见()) {
            var 读结果 = 读取新增(日志位置);
            日志位置 = 读结果.偏移;
            if (读结果.文本.length) {
                最后活动 = 现在;
                for (var 序号 = 0; 序号 < 日志结束词.length; 序号++) {
                    if (读结果.文本.indexOf(日志结束词[序号]) >= 0) {
                        日志("日志命中终止态：" + 日志结束词[序号]);
                        return {ok: true, 原因: "日志：" + 日志结束词[序号]};
                    }
                }
            }
        }

        if (!见过运行中 && 现在 - 开始 >= 启动宽限秒 * 1000) {
            日志("等了 " + 启动宽限秒 + "s 仍未检测到全自动运行（面板可能收起或未自动启动）");
            return {ok: false, 原因: "助手未启动"};
        }
        if (现在 - 开始 >= 上限秒 * 1000) {
            日志("等待超时，按结束处理");
            return {ok: false, 原因: "等待超时"};
        }
        sleep(1500);
    }
}

// ---------------- 收尾：清理 + 息屏 ----------------
function 收尾(屏幕) {
    if (清理内存) {
        var 清理 = 加载模块("桌面清理.js");
        if (清理 && typeof 清理.桌面点击一键清理 === "function") {
            var 清理结果 = 清理.桌面点击一键清理(undefined, undefined, 夸克包名);
            日志("桌面一键清理：" + (清理结果 ? "完成" : "未完成"));
        } else 日志("缺公共模块《桌面清理.js》，跳过清理");
    }
    if (结束息屏) {
        if (屏幕) { 日志("执行 Root 息屏"); 屏幕.执行息屏(); }
        else 日志("缺公共模块《屏幕控制.js》，跳过息屏");
    }
}

// ---------------- 主流程 ----------------
var 屏幕 = 加载模块("屏幕控制.js");

if (!已安装(夸克包名)) {
    toast("未安装夸克浏览器：" + 夸克包名);
    日志("未安装 " + 夸克包名 + "，终止");
    exit();
}

if (!跳过唤醒) {
    if (!屏幕) 日志("缺公共模块《屏幕控制.js》，跳过唤醒解锁");
    else if (!屏幕.唤醒解锁(3)) {
        toast("请先手动解锁手机");
        日志("唤醒解锁失败，终止");
        exit();
    } else 日志("屏幕已亮且已解锁");
}

if (!跳过打开) {
    if (冷启动) 冷启动夸克(屏幕);
    打开农场();
    sleep(1200);
    if (等待前台(10000)) {
        日志("前台校验通过：当前前台 = " + 夸克包名 + (冷启动 ? "（冷启动）" : "（热启动）"));
    } else {
        toast("未确认到夸克前台，看日志");
        日志("前台校验未通过：当前包名 = " + currentPackage());
    }
} else 日志("skipOpen：不发 intent，只等当前页面");

var 完成结果 = {ok: false, 原因: "未等待"};
if (等待完成) {
    完成结果 = 等待助手完成();
    日志("助手完成判定：" + (完成结果.ok ? "正常" : "兜底") + " · " + 完成结果.原因);
}

收尾(屏幕);
日志("流程结束");
