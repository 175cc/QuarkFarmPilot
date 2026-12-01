/**
 * AutoJs6 公共模块：唤醒、滑动解锁、回桌面、Root 息屏。
 * 从《只启动支付宝.js》提取；require 本模块不会自动操作屏幕。
 * 需要调用脚本先 auto.waitFor()；Root 命令需要 AutoJs6 的 Root 授权。
 * 只处理无密码/滑动锁屏，不输入密码，不绕过安全锁屏。
 *
 * var 屏幕 = require("/storage/emulated/0/脚本/公共模块/屏幕控制.js");
 * if (!屏幕.唤醒解锁(3)) throw new Error("请先手动解锁");
 * // ... 执行业务 ...
 * 屏幕.执行息屏();
 */

var 锁屏包名列表 = [
    "com.android.systemui", "com.android.keyguard", "com.miui.aod",
    "com.miui.keyguard", "com.oneplus.aod", "com.samsung.android.app.aodservice"
];
var 桌面包名列表 = [
    "com.miui.home", "com.android.launcher3", "com.android.launcher",
    "com.android.launcher2", "com.google.android.apps.nexuslauncher",
    "com.huawei.android.launcher", "com.oppo.launcher", "com.coloros.launcher",
    "com.vivo.launcher", "com.bbk.launcher2", "com.sec.android.app.launcher",
    "com.teslacoilsw.launcher"
];
var 缓存桌面包名 = null;

function rootShell(命令) {
    try {
        return shell(命令, { root: true });
    } catch (错误) {}
    // 兼容旧版 Auto.js 的布尔参数签名。
    try {
        return shell(命令, true);
    } catch (错误) {}
    return null;
}

function 屏幕是否亮() {
    try {
        var 状态 = device.isScreenOn();
        if (typeof 状态 === "boolean") return 状态;
    } catch (错误) {}
    try {
        return !!context.getSystemService("power").isInteractive();
    } catch (错误) {}
    // null 表示无法读取；既不能宣称已唤醒，也不能误报已息屏。
    return null;
}

/** 返回 already-on / woke / failed。 */
function 点亮屏幕() {
    if (屏幕是否亮()) return "already-on";
    toastLog("检测到黑屏，正在点亮屏幕...");
    try { device.wakeUp(); } catch (错误) {}
    sleep(900);
    if (!屏幕是否亮()) {
        toastLog("device.wakeUp 未生效，改用 Root 唤醒键");
        rootShell("input keyevent 224");
        sleep(1200);
    }
    // 唤醒使用明确的 WAKEUP 键，不用会反向关屏的 POWER 切换键。
    return 屏幕是否亮() ? "woke" : "failed";
}

function 是否锁屏() {
    try {
        if (typeof device.isLocked === "function") {
            var 状态 = device.isLocked();
            if (typeof 状态 === "boolean") return 状态;
        }
    } catch (错误) {}
    try {
        return !!context.getSystemService("keyguard").isKeyguardLocked();
    } catch (错误) {}
    var 包名 = currentPackage();
    return !包名 || 锁屏包名列表.indexOf(包名) >= 0;
}

function 上滑解锁() {
    swipe(device.width / 2, device.height * 0.82,
          device.width / 2, device.height * 0.25, 350);
    sleep(1300);
}

function 解锁直到锁屏消失(最多上滑次数) {
    最多上滑次数 = 最多上滑次数 || 3;
    for (var 次数 = 0; 次数 < 最多上滑次数; 次数++) {
        if (!是否锁屏()) return true;
        上滑解锁();
    }
    return !是否锁屏();
}

/** 不切换应用、不回桌面；仅确认屏幕已亮且锁屏已解除。 */
function 唤醒解锁(最多上滑次数) {
    var 点亮结果 = 点亮屏幕();
    if (点亮结果 === "failed") {
        toastLog("屏幕未能点亮，放弃");
        return false;
    }
    // 保留原脚本的黑屏唤醒后上滑处理；原本已亮时先判断是否锁屏。
    if (点亮结果 === "woke") {
        toastLog("屏幕由脚本点亮，执行上滑解锁");
        上滑解锁();
    }
    if (!解锁直到锁屏消失(最多上滑次数 || 3)) {
        toastLog("锁屏未解除；如有锁屏密码，请先手动解锁");
        return false;
    }
    return 屏幕是否亮() && !是否锁屏();
}

function 桌面包名() {
    if (缓存桌面包名) return 缓存桌面包名;
    try {
        var 包管理器 = context.getPackageManager();
        var 意图 = new android.content.Intent(android.content.Intent.ACTION_MAIN);
        意图.addCategory(android.content.Intent.CATEGORY_HOME);
        var 解析结果 = 包管理器.resolveActivity(意图, 0);
        if (解析结果 && 解析结果.activityInfo && 解析结果.activityInfo.packageName) {
            缓存桌面包名 = String(解析结果.activityInfo.packageName);
        }
    } catch (错误) {}
    if (!缓存桌面包名) {
        var 结果 = rootShell(
            "cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME"
        );
        var 文本 = 结果 ? String(结果.result !== undefined ? 结果.result : 结果) : "";
        var 匹配 = 文本.match(/([A-Za-z][A-Za-z0-9_.]*)\/[A-Za-z0-9_.$]+/);
        if (匹配) 缓存桌面包名 = 匹配[1];
    }
    if (缓存桌面包名) toastLog("系统桌面: " + 缓存桌面包名);
    return 缓存桌面包名;
}

function 是否在桌面(排除应用包名) {
    var 包名 = currentPackage();
    if (!包名 || 锁屏包名列表.indexOf(包名) >= 0) return false;
    if (包名 === 排除应用包名) return false;
    var 默认桌面 = 桌面包名();
    if (默认桌面 && 包名 === 默认桌面) return true;
    if (桌面包名列表.indexOf(包名) >= 0) return true;
    // 沿用支付宝原脚本的图标兜底；锁屏/SystemUI 已在上面排除。
    return textContains("电话").exists() || descContains("电话").exists();
}

/** 保留支付宝原脚本的点亮 → 解锁 → 双 Home → 判断桌面流程。 */
function 解锁并回桌面(最多重试次数, 排除应用包名) {
    最多重试次数 = 最多重试次数 || 4;
    var 点亮结果 = 点亮屏幕();
    if (点亮结果 === "failed") {
        toastLog("屏幕未能点亮，放弃");
        return false;
    }
    if (点亮结果 === "woke") {
        toastLog("屏幕由脚本点亮，立即上滑解锁");
        上滑解锁();
    } else {
        toastLog("屏幕原本就是亮的，无需强制解锁");
    }
    for (var 次数 = 1; 次数 <= 最多重试次数; 次数++) {
        if (是否锁屏()) {
            toastLog("第 " + 次数 + " 次：仍处于锁屏态，继续上滑解锁");
            解锁直到锁屏消失(3);
        } else {
            toastLog("第 " + 次数 + " 次：已无锁屏遮挡，直接执行 home");
        }
        home();
        sleep(1200);
        home();
        sleep(600);
        if (!是否锁屏() && 是否在桌面(排除应用包名)) {
            toastLog("已回到主桌面");
            return true;
        }
        toastLog("未在桌面，当前包名: " + currentPackage());
        sleep(500);
    }
    toastLog("多次尝试仍无法回到桌面（如有锁屏密码请先手动解锁）");
    return false;
}

/** 幂等息屏：已黑屏不发按键，使用 SLEEP 键并读回确认，不用 POWER 切换键。 */
function 执行息屏() {
    var 初始状态 = 屏幕是否亮();
    if (初始状态 === false) {
        toastLog("屏幕已是关闭状态");
        return true;
    }
    if (初始状态 !== true) {
        toastLog("无法读取屏幕状态，未执行息屏");
        return false;
    }
    toastLog("正在执行 Root 息屏...");
    var 结果 = rootShell("input keyevent 223");
    if (!结果 || Number(结果.code) !== 0) {
        toastLog("Root 息屏命令失败");
        return false;
    }
    for (var 次数 = 0; 次数 < 10; 次数++) {
        if (屏幕是否亮() === false) {
            toastLog("已确认息屏");
            return true;
        }
        sleep(100);
    }
    toastLog("息屏命令已执行，但未确认屏幕关闭");
    return false;
}

module.exports = {
    rootShell: rootShell,
    屏幕是否亮: 屏幕是否亮,
    点亮屏幕: 点亮屏幕,
    是否锁屏: 是否锁屏,
    上滑解锁: 上滑解锁,
    解锁直到锁屏消失: 解锁直到锁屏消失,
    唤醒解锁: 唤醒解锁,
    桌面包名: 桌面包名,
    是否在桌面: 是否在桌面,
    解锁并回桌面: 解锁并回桌面,
    执行息屏: 执行息屏
};
