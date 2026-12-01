# QuarkFarmPilot：PC 开发与构建交接（0.1.166 / versionCode 167）

## 0.1.166 快照补记（2026-11-28）

- 事实基线：`pack.py` 唯一版本行为 `versionCode 167 / versionName 0.1.166`；项目同时含 `farm.js`（农场面板+协议）与 `welfare.js`（福利中心 v0.5.59），`Entry.java` 按页面路径分别注入 `assets/farm.js` / `assets/welfare.js`。本文件此前一直写 0.1.77，属文档滞后，代码从未回退。
- 今日奖励明细（本轮新增）：`qfp_gain_v1` 由 `{day,uid,total}` 扩展为 `{day,uid,total,items[]}`，`items` 每项 `{t:HH:MM, s:来源, a:数量}`，最多保留 40 条；面板在「今日获取肥料」下一行显示最近 5 条（`本机入账明细（最近 N 条）：`），空时显示 `本机入账明细：暂无`；每次入账追加 `[gain] +N 来源 · 今日合计 M` 日志。
- 五个入账点补齐来源标签：协议签到→`签到`；单任务提交与全自动任务→`任务:<任务名>`；施肥礼包→`施肥礼包`；明日礼包→`明日礼包`。
- 兼容性：旧 `qfp_gain_v1`（无 items）照常读取，金额不丢，只显示「暂无」明细；切号/跨日仍整体清空（原逻辑不变）。
- 产物与校验：源码 `farm.js` 166263 B `sha256 216162408ab5…`；重建 APK 107183 B `sha256 29f8133e34f7…`，`assets/farm.js` 与源码逐字节一致，v2 签名验证通过；`2026-11-28 23:42` 已覆盖安装（versionCode 167）。
- 测试：新增 `test-gain-detail.cjs`（明细带时间/来源/数量、重复点击不重复记、旧结构迁移）2 条通过；`test-pull.cjs` 相邻行断言同步更新。已知基线红（改动前用 `farm.js.bak` 复跑同样失败）：`test-protocol`、`test-finalize`、`test-water-limit`、`test-entry-auto`、`test-tomorrow-ui`、`test-write-guard`（31 组中 3 组）。
- 生效条件：模块 APK 更新后必须彻底结束夸克进程再打开农场，否则宿主仍持旧脚本；面板内部标签仍写 `v0.1.77`（历史遗留，未改），版本以 `pack.py` 为准。
- 未验证：真机签到/任务实际入账时明细行的显示效果；`/routes/manure`（施肥页 SSR）字段未纳入本机记账。

## 0.1.77：持久去重、全局异常停止与统一互斥

- 普通任务完成直接发奖，不增加领取步骤。任务请求按账号/日期/每日进度持久去重；进度不变或回滚不重发，未知响应不当成未提交。
- 所有助手写业务共用页面根令牌，准备阶段也互斥；全自动显式传令牌给子流程，手动调用不能混入。每条 POST 在真正发送前再次检查停止、页面和账号。
- 子阶段异常传到全自动，不继续后续阶段/下一轮/正常刷新；签到失败不再点击原页面二次兜底。普通 NOT_BEGIN 等只结束对应礼包业务，不标已领、不当账号黑名单。
- 单任务/广告/一键共用原有每日30次任务预算，只计实际发送；不影响独立签到/礼包/施肥额度。明确认证/限流触发共享30分钟客户端等待，不将其描述为平台解封阈值。
- 一键每项重新核实当前任务；台账缺失/损坏/无法持久写入或原生UID缺失时停止写请求。旧当日台账保守迁移，A→B→A仍保留各号记录。
- 本机Linux完整构建通过：17套离线回归（新增test-write-guard.cjs的31组全部通过）、原证书v2校验、APK资产一致性；classes.dex与0.1.76完全相同，Entry.java未改。未代跑真实业务。
- UI顺序、8秒开关、全自动不施肥、正常防息屏及Java旧轮询不变。页面版本为v0.1.77；新版安装后必须彻底结束旧夸克进程再打开才能加载新脚本。
- 详细机制、未改范围及验证见RELIABILITY.md和audit/write-guard-results.json。源码快照38文件，不含依赖和签名。

## 0.1.76：一键协议与自动广告位置交换（历史）

仅将一键按钮+停止+结果区与自动广告按钮+停止+结果区交换。现行父面板索引：15一键行、16一键结果、17自动返回隐藏行、18自动广告行、19自动广告结果；其它索引不动。test-all/stale/protocol同步引用，test-pull验证按钮与结果成对顺序。统计与所有业务/停止/自动运行逻辑不变，模式版本标记同步v0.1.76。

当前行为答疑：全自动正式启动（原生凭证与首页准备成功后）会自动applyKeep(1)，Java每1.5秒检查hash后给当前WebView设置keepScreenOn，不改系统息屏配置。8秒入口倒计时不自动开防熄屏；提前收工会关，其余结束/停止恢复启动前状态。仅折叠助手不停止；切后台保留全自动阶段等待回前台，但广告/一键/施肥子流程按可见性校验可能停止本轮。关闭当前文档后页内任务结束；Java旧WebView轮询仍未实施生命周期退出，不能宣称“退出农场就完整停止助手”。本次只回答，不改离页或防熄屏行为。

## 0.1.75：状态行顺序微调

仅将“今日获取肥料”移到“肥料”下一行。正常状态前3行为签到→肥料→今日获取肥料；统计表达式、其它状态行、按钮布局、自动执行与礼包逻辑不变。模式按钮版本标记同步为v0.1.75，test-pull增加相邻顺序断言。

## 复制项目

复制完整项目目录 `/storage/emulated/0/Download/Eta/QuarkFarmPilot/` 到 PC。

源码 ZIP 只包含源码、测试和文档；单独解压源码 ZIP 后，还需要原项目里的 `pc-build/`。不要重新生成签名，后续更新继续沿用原证书。

```text
QuarkFarmPilot/
├─ Entry.java / JavascriptInterface.java / Sign.java
├─ farm.js / welfare.js / pack.py
├─ build-pc.py / build.sh
├─ test-*.cjs                        18 套离线测试
├─ README.md / HANDOVER.md / BUG_REPORT.md
├─ WEBVIEW_POLLING_PLAN.md            轮询生命周期方案，当前未实施
├─ audit/                            离线审计探针
├─ pc-build/
│  ├─ dependencies.json              JAR 大小和 SHA256
│  ├─ libs/
│  │  ├─ android.jar
│  │  ├─ api-102.jar
│  │  ├─ apksig.jar
│  │  └─ r8.jar
│  └─ signing/quarkfarm.p12           项目原签名
└─ dist/                             已验证的 APK 与源码快照
```

## 本机工具

- JDK 17 或更高版本；Java 源码以 `--release 11` 编译。
- Node.js 18 或更高版本。
- Python 3.9 或更高版本。
- `JAVA_HOME` 可以指定 JDK；构建脚本优先使用它的 `bin/java` 和 `bin/javac`，避免 Windows PATH 中旧 JDK 抢先。
- JAR 和签名由项目自带，构建过程无需下载依赖。

## Windows PowerShell

```powershell
Set-Location 'C:\work\QuarkFarmPilot'
$env:JAVA_HOME = 'C:\Program Files\Java\jdk-17'
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
java -version
javac -version
node --version
py -3 --version
py -3 build-pc.py --test
```

路径按实际 JDK 安装位置填写。不要运行 Android 的 `pm/am/dumpsys`；它们不属于 PC 编译链。

## Linux / macOS

```sh
cd /path/to/QuarkFarmPilot
java -version
javac -version
node --version
python3 --version
python3 build-pc.py --test
```

仅运行测试、不编译：

```sh
python3 build-pc.py --test-only
```

指定产物目录：

```sh
python3 build-pc.py --test --out-dir ./release
```

不加 `--test` 仍会做 JavaScript 语法、依赖完整性、Java 编译、签名、ZIP CRC、版本与源码一致性检查，但不会运行全部离线回归。

## 完整构建链（0.1.70 已补齐）

1. Node 检查 `farm.js` 语法；`--test` 遍历全部 `test-*.cjs`，当前共 18 套，任何一套失败/超时即退出。
2. 校验 `pc-build/dependencies.json` 中所有 JAR 的大小与 SHA256；确认原签名和所需源文件存在。
3. 先编译 `JavascriptInterface.java` 到临时 `stubs/`。此注解只补项目自带 android.jar 的缺项，不打包进最终 dex。
4. 将 `android.jar + api-102.jar + stubs` 放入 javac classpath，编译 `Entry.java`。
5. D8 将真正的模块 class 转为 dex；调用 `pack.py` 打包。
6. `Sign.java` 使用原 key 签名，并通过 ApkVerifier 验证 v2 签名。
7. 校验 ZIP CRC、APK 内 `assets/farm.js` 与当前源码逐字节一致、版本符合 `pack.py`；构建中源码若变化则不发布产物。
8. 所有验证成功后原子替换产物，临时编译目录与临时 APK 自动清理。

产物按 `pack.py` 的版本自动命名：

```text
dist/QuarkFarmPilot-0.1.77.apk
```

`LIBS`、`XPOSED_API`、`SIGN_KEY` 可覆盖默认路径；正常迁移无需设置，默认从 `pc-build/` 读取。原 key 缺失会明确失败，不生成替代证书。

## 回归测试范围

- 原功能回归：farm / protocol / game-protocol / all / gift / pilot / pull / sign / stale / tmr。
- `test-main-fixes.cjs`：24 个签到、礼包、切号、停止相关边界用例。
- `test-finalize.cjs`：32 个提前收工、剩余次数、真实 reload 调用、完成结果恢复相关用例。
- `test-water-limit.cjs`：21个次数耗尽真包/字段兼容/账号与日期隔离用例，使用fixtures/watering-time-limit.json。
- `test-entry-auto.cjs`：30个精确定时8秒、取消/后台/桥/完成刷新防重入/冷启动回归。
- `test-entry-mode.cjs`：19个默认手动/开关切换/持久化/取消/已有运行保护回归。
- `test-tomorrow-ui.cjs`：21个已领取禁用/防重/跨号日期/版本化开关显示回归，fixture为捕获包的必要业务字段。
- 全部使用离线 WebView fixture，不触发真实签到、礼包、任务或施肥请求。
- 手动审计：`node audit/probe.cjs`；Java 游标/PC 编译审计：`python3 audit/native-probe.py`。

## 当前关键行为

- “进农场自动”开关默认关：进入仅注入，手动点击全自动一键执行；开启后进入或从关切开等8秒自动启动，localStorage记住用户选择。后台暂停、停止可取消倒计时，完成自刷新不重复跑。
- 全自动不施肥；手动连续施肥默认/上限 200，遇非 OK 即停。
- 提前收工只检查自动任务、签到、明日礼包，不以“还能手动施肥”判活。
- 全自动正常结束/提前收工后调用网页 `location.reload()` 一次，使原生 React 农场主页重新读取数据；停止或异常不刷新掉诊断结果。
- 完成摘要通过账号绑定的 one-shot `sessionStorage` 恢复，绝不自动重新执行任务。
- 日志相关问题按用户要求暂缓；`Entry.java` 轮询生命周期也未修改，方案在 `WEBVIEW_POLLING_PLAN.md`。

## 本轮验证与安装分工

0.1.70 的 **PC 脚本完整链已在当前 Linux/Debian 环境运行通过**，不是只做语法检查；16 套测试、编译、D8、原签名 v2 校验、JS 资产一致性均通过。本轮没有 Windows/macOS 实机复测，不把 Linux 结果表述为那些平台的实测。

设备上的覆盖安装仍使用 Android `pm install -r -d` 并核验版本。安装成功后完全退出并重新进入夸克农场页才加载新脚本；不因此变更 LSPosed 启用状态或作用域。
