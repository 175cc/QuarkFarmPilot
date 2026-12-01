/**
 * 夸克直链启动 —— 用包名精确调起夸克，直达芭芭农场 / 福利中心
 *
 * 运行方式：
 *   1) AutoJs6 里直接点运行 → 弹选择框（芭芭农场 / 福利中心）
 *   2) 带参数免弹框：arguments = { target: 'farm' | 'welfare', cold: '1' }
 *      - target：farm=芭芭农场，welfare=福利中心
 *      - cold：'1' 表示先 force-stop 再拉（需 root；无 root 自动跳过）
 *
 * 关键点：必须用 app.startActivity + packageName 指定 com.quark.browser；
 * 用 app.openUrl() 会走系统默认浏览器（被 Via 抢走）。
 */
"auto";

var PKG = "com.quark.browser";
var ENTRIES = {
  farm: {name: "芭芭农场", url: "https://b.quark.cn/apps/quark_baba_farm/routes/index"},
  welfare: {name: "福利中心", url: "https://b.quark.cn/apps/qk_rewards_center/routes/home"}
};

var argv = {};
try { argv = engines.myEngine().execArgv || {}; } catch (e) { argv = {}; }

function log(msg) {
  console.log("[夸克启动] " + msg);
}

// 夸克是否安装
function hasQuark() {
  try { return !!app.getPackageName(PKG); } catch (e) { return false; }
}

// 是否 root（force-stop 才需要）
function isRoot() {
  try {
    var r = shell("id", true);
    return !!r && r.code === 0 && String(r.result).indexOf("uid=0") >= 0;
  } catch (e) {
    return false;
  }
}

// 直链调起：指定包名，不经过系统默认浏览器
function openEntry(entry, cold) {
  if (!hasQuark()) {
    toast("未安装夸克浏览器：" + PKG);
    log("未安装 " + PKG + "，终止");
    return false;
  }
  if (cold) {
    if (isRoot()) {
      shell("am force-stop " + PKG, true);
      log("已 force-stop 夸克，等待进程回收");
      sleep(900);
    } else {
      log("无 root，跳过 force-stop，直接复用后台页面");
    }
  }
  app.startActivity({
    action: "android.intent.action.VIEW",
    data: entry.url,
    packageName: PKG,
    flags: 0x10000000 // FLAG_ACTIVITY_NEW_TASK
  });
  log("已发出 VIEW intent → " + entry.name + " · " + entry.url);
  return true;
}

// 前台校验：需要无障碍服务，没开时直接返回 false，不影响启动
function waitForeground(timeoutMs) {
  var end = Date.now() + (timeoutMs || 8000);
  while (Date.now() < end) {
    try {
      if (currentPackage() === PKG) return true;
    } catch (e) {
      log("前台校验不可用（无障碍未开）：" + e.message);
      return false;
    }
    sleep(200);
  }
  return false;
}

// ---------------- 主流程 ----------------
var keys = Object.keys(ENTRIES);
var target = String(argv.target || "").toLowerCase();

if (keys.indexOf(target) < 0) {
  var names = keys.map(function (k) { return ENTRIES[k].name; });
  var idx = dialogs.select("选择要打开的夸克入口", names);
  if (idx < 0) {
    log("用户取消");
    exit();
  }
  target = keys[idx];
}

var entry = ENTRIES[target];
var cold = String(argv.cold || "") === "1";
log("目标：" + entry.name + (cold ? "（冷启动）" : "（热启动）"));

if (openEntry(entry, cold)) {
  sleep(1200);
  if (waitForeground(10000)) {
    toast("已在夸克内打开" + entry.name);
    log("前台校验通过：当前前台 = " + PKG);
  } else {
    toast("未确认到夸克前台，看日志");
    log("前台校验未通过：检查无障碍是否开启，或系统是否把 VIEW 交给了其它浏览器");
  }
}
