# QuarkFarmPilot 交接（截至 0.1.166 / versionCode 167）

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

## 0.1.74：模式开关与已领明日礼包UI

- 用户截图无开关时已核验：安装APK与dist哈希相同且包含entryModeBtn，日志中夸克主进程11:25安装hook早于0.1.73的12:06安装。Entry.java在onPackageReady一次loadScript并由hook捕获String，故旧宿主进程即使刷新农场也继续用旧脚本。本轮不重写Java热更新逻辑，明确需要彻底结束并重启宿主；不把仅安装成功说成旧页面已更新。
- entryModeBtn依旧pilotRow.children[4]，CSS `order:-1;flex:0 0 100%;width:100%;box-sizing:border-box;white-space:nowrap`，在全自动按钮上方独立整行，文字带v0.1.74。避免和停止/防熄屏/复制挤到一起；模式逻辑/存储键/默认手动不变。
- ProxyPin当前缓存只有2条TOMORROW_GIFT请求，两条都NOT_BEGIN、msg任务未开始；本次未找到成功领取响应。相邻/home明确tomorrowGift.status=ADVANCE_NOTICE、todayReceived=true、pointAmount=15600；**禁用以true为准，NOT_BEGIN不单独当已领取**。fixtures只保留相关业务字段，不存凭证/traceId/个人标识。
- readTomorrowGiftClaim从SSR初始和权威/home更新状态，drawGift给tmrBtn增加tomorrowAlreadyClaimed条件，handler显式检查disabled。已领后即灰；施肥礼包仍按其自身busy规则控制，不互相误锁。
- claimTomorrowGift先GET当前账号/home，true返回0跳过POST；未明确字段/失败拒绝提交；尚未领才签名和POST一次TOMORROW。失败只GET回查UI不重试，成功领取立即设置day+owner的页内证明，防晚到false回包撤销true；账号reset和日期变化正确释放该证明。
- 新test-tomorrow-ui21覆盖true禁用、初始/权威差异、缺/错误字段、直接调用防重、NOT_BEGIN真假区别、busy并发、跨天/切号/旧回包、版本化整行开关。原main-fixes和entry-auto可领取用例的/home mock改为明确未领取，总16套通过。Entry.java/日志/轮询/PC构建/手动施肥不动。

## 0.1.73：用户决定自动还是手动一键（历史）

- 新`ENTRY_AUTO_ENABLED_KEY=qfp_entry_auto_enabled_v1`，localStorage严格读`'1'`才开启，缺失/坏值/读取失败默认关闭即手动。该设置是本机用户偏好，不按账号清除，存的仅0/1。
- `entryModeBtn`追加pilotRow第5个控件index4，标签`进农场自动：开/关`；现有全自动/停止/防熄屏/复制保持indices0–3，父面板DOM顺序不变。
- `setEntryAutoEnabled`保存设置：关时cancelEntryPilot，仅取消未来自动启动，不中断已经开始的任务；开时空闲页面beginEntryCountdown重新8秒。`entryPilotReady`先完成摘要恢复再决定是否计时，`entryAutoEnabledAt`保证从用户开启时开始计8秒。
- arm/tick/visibility都校验entryAutoEnabled；缺设置时initialize显示手动模式提示，不安排计时器。已完成刷新仍先消费结果标记而不重复跑；手动操作/停止仅取消本页，不改变已保存模式。
- 其他任务运行时切开只保存为下次进入，不创建并发执行。重新设置true不反复延长倒计时；关再开从最后开启时计8秒。
- 原test-entry-auto fixture显式写开关1验证原自动行为；新增test-entry-mode19用例验证默认手动、开关点击/持久化/取消/重启计时/后台/已在途任务/完成结果恢复。合计15套全过。
- 版本0.1.73/74，安装不自动重开夸克或代发业务。全自动不施肥、耗尽真包、主页刷新及Java/日志/PC逻辑未重写。

## 0.1.72：农场注入后8秒全自动（历史；0.1.73仅开关开启时自动执行）

- `initializeEntryPilot()` 在 mount 完成后只初始化一次，默认挂载后8秒直接 `runPilot()`，不用 GUI 合成点击或额外 AutoJs 脚本；原URL农场检查、__QFP_ACTIVE__/root防重复仍在。
- `entryPilotTick` 只在当前农场且visible执行；后台暂停，回来由visibilitychange重新计8秒；桥缺失时最多再等待30秒（不发业务），超时保留手动入口。
- `entryPilotPending` 时停止按钮可用；stopPilot取消倒计时，本页不自行恢复。手动高级业务入口先cancelEntryPilot，避免与8秒自动流程竞争；runPilot的`pilotPreparing/pilotStartCancelEpoch`允许在原生凭证或首页回查期间停止，不被回包重置。
- runPilot准备阶段统一取原生当前号、GET /home后再进入签到/礼包/任务，解决“没点助手面板导致tmrReceived初始未知而跳过礼包”的冷启动依赖；前置失败不POST。
- 完成刷新时`markEntryReload`写sessionStorage['qfp_entry_reload_once_v1']，并在URL hash加`qfp-entry-reload=<timestamp>`（不发服务器、不包含kps）。下次mount消费标记并先restorePilotFinish；同账号完成恢复只跳过自动启动，2分钟后标记无效。storage异常时hash兜底避免自动刷新→再跑全自动的循环。
- restorePilotFinish返回是否同号完成摘要已恢复；旧版本遗留的合法完成摘要也会跳过一次自动启动；如果已换号到B且摘要来自A，允许在8秒后执行新账号。
- 一次真正新建农场文档只启动一次；重复onPageFinished/再次inject不会叠加。自动执行仍不施肥，手动200和耗尽标记不变。
- 测试：`test-entry-auto.cjs`30个用例使用精确clock（7999ms不执行，8000ms执行），涵盖body挂载、前台暂停、手动取消/接管、桥有界等待、准备期停止、完成reload防重入、session/hash兜底、切号、新页、冷启动未领礼包。原test-farm通用fixture仅对entryPilotTick隔离timer，opts.autoEntry可启用；专用入口测试用实际生产源与精确scheduler。
- Entry.java/日志实现/PC脚本未改，仍不实施旧WebView生命周期方案。0.1.72/73已构建安装，业务验证仍离线；本轮不替用户打开农场代跑自动任务。

## 0.1.71：施肥耗尽真包修复

- 真包确认：ProxyPin三条POST /watering均HTTP200但业务拒绝，已独立读取最新响应，`{success:false,code:"WateringTimeLimitError",msg:"今天的浇水次数已经用完啦，明天再来吧"}`；相邻/home剩余0。保存的fixture仅保留success/code/msg，不包含原始URL、kps、cookie、traceId或设备参数。
- `waterServerMessage`优先msg，兼容message，非字符串忽略。无data合法拒绝，不得计成功/消耗，不根据此包填造todayWatered=200。
- 精确WateringTimeLimitError确认用尽，confirmWaterExhausted归0并清waterLeftEstimated；独立`qfp_water_exhausted_v1`记录`day+owner+code+msg`，最多32个账号。账号优先原生uId，缺失时仅用kps短指纹，不存kps原值；不与任务/签到共享锁。
- 按设备本地日期自动过期，切号分别判断，A→B→A仍不重复试探当天A。applyHome遇同号当天已确认耗尽时保留0，避免晚到旧缓存把额度恢复。
- runWatering入口强制刷新原生凭证，已耗尽直接提示不POST；原页面拒绝经responseCurrent确认后同样更新状态。ut/miniwua准备后再次检查停止和耗尽，阻止尚未发出的POST。
- 仅此精确码记当天耗尽。限流/超时仍只停本轮；其他拒绝停止并显示原文，已有上限兜底逻辑维持。
- 验证：原12套+test-water-limit的21个用例全部执行完成；包括真实无data拒绝、msg兼容、停止/剩余0、不误记200、旧home/旧账号回包、切号/跨天/重载/本地标记损坏。所有测试离线，未重放真请求。
- 0.1.71/72使用原证书构建并安装；Entry.java、日志实现、PC构建脚本、主页刷新机制、面板结构均未改。

## 0.1.70：本轮范围与验证

1. 日志问题按用户要求不改：`jsLog()`、`pilotNote()` 和 Java 日志游标均保持原样。
2. 提前收工旧逻辑确实把 `canWater` 作为仍有工作，因此余额充足时无法提前收工。新 `pilotNothingLeft(c)` 使用同一份凭证 GET task/home/sign；只检查全自动执行的任务、签到、明日礼包。失败/缺字段返回 unknown(null)，不误称完成；还可手动施肥不阻挡退出。提前收工只显示实际已执行的轮次。
3. `state.waterLeftEstimated` 表示施肥成功后本机暂估；每次严格成功 POST 减1，拒绝不减；`runWatering` 的 finally 仅 GET `/home`，有权威字段时覆盖估算并清标记，失败时保留“估算待回查”。切号后的旧回查不能覆盖新号。
4. `build-pc.py` 补齐 stubs 注解编译、全部 test-*.cjs、--test-only、依赖大小/hash和构建中源码不变校验、签名/ZIP/资产校验后原子发布。完整 portable build 本轮在当前 Debian/Linux 实跑通过；Windows/macOS本轮没有实机验证。
5. 旧 WebView 轮询只给方案在 `WEBVIEW_POLLING_PLAN.md`（单有效Runnable/弱引用/generation/detach取消），Entry.java逐字节未修改。
6. `runPilot` 正常结束或提前收工后，`scheduleFarmRefresh` 等约1秒并重新核验原生账号，调用 `location.reload()` 一次，真正重载站点主页。后台等待回前台，切号/开始其他操作/超过2分钟则取消旧刷新。停止或异常不自动reload。
7. `qfp_pilot_finish_v1` 在 sessionStorage 单次携带 `{owner,at,result,open,keep}`，不存kps。刷新后只恢复同号、2分钟内的完成摘要/面板与防熄屏状态，读取后删除；绝不自动重跑任务。现有完整日志不做跨页修复。
8. 原11套 + `test-finalize.cjs` **32个边界用例**通过，均离线；`audit/probe.cjs`提前收工/剩余次数标fixed:true，PC审计compile_exit=0。APK用原证书，v2/ZIP/JS一致性均验证。

## 0.1.69：优先缺陷第 1–4 项已修复

- 仅修改签到、礼包和自动/一键的取消流程；面板布局、输入 200、手动施肥规则、日志游标和 PC 构建脚本不变。
- 签到：先 GET `querySignIn`，已签只回查不再 POST；缓存签名失败后清 `res`，终态必须 `protocolOK`；候选不重复尝试，`SIGN_IN_*` 业务拒绝不得当成签名错误。
- 礼包：`giftEnsure(c, taskType)` 直接请求当前所需类型，返回首次成功 `res` 供调用方消费。`claimTomorrowGift` 不再请求 `MULTI_OPEN_GIFT`；探测成功的奖励/领取只处理一次。
- 施肥礼包：`runGift` 在置 busy 后强制刷新当前号原生凭证并回查 `/home`。`giftBusy` 同时控制明日/施肥礼包按钮，避免重入。
- 停止：`autoCancelEpoch/allCancelEpoch` 随停止递增，每个执行绑定起始代号；前置读取回包不清用户停止。`autoSubmit` 在取 ut/签名等待后、POST 前复核取消；未发送任务不计失败台账，已在途并成功的请求仍计账一次。
- 验证：原 10 套 + `test-main-fixes` 新增 24 个边界用例全部通过。新增测试带超时与完整计数校验，防止假定时器挂起后 Node 静默退出造成“假绿”。
- `audit/probe.cjs` 已区分前 4 项 `fixed:true`，继续复现尚未修复的判活/复制日志/剩余次数问题。完整状态见 `BUG_REPORT.md`。

## 位置与构建
- 目录：`/storage/emulated/0/Download/Eta/QuarkFarmPilot/`，Linux 侧同路径可见。
- 源码：`Entry.java`（Xposed 注入 / WebView hook / 日志通道 / startHashPoller）、`farm.js`（面板与协议逻辑，~107KB UTF-8）、`pack.py`（手写 AXML + arsc）、`build.sh`。
- 构建：`cd 项目目录 && LIBS=/workspace/wb/libs sh build.sh`，产物根目录固定名 `QuarkFarmPilot-0.1.11.apk`，拷贝为 `dist/QuarkFarmPilot-0.1.XX.apk`。
- 版本号只在 `pack.py` 第 115 行一处：`("versionCode", 78, True), ("versionName", "0.1.77", True)`。
- 构建产物属主会被 Linux 环境改成 10196:1023，装前 `chown 10196:1023`；`dist/` 只留最新一份。
- **必须在 Linux 环境构建（node/python3/javac 都在那边）**；`python3`/`pm`/`am` 分属两边，别写进同一条 `&&` 链。

## 安装
```
cp dist/QuarkFarmPilot-0.1.XX.apk /data/local/tmp/qfp.apk
pm install -r -d /data/local/tmp/qfp.apk
rm -f /data/local/tmp/qfp.apk
dumpsys package io.eta.quarkfarm | grep version
am force-stop com.quark.browser
am start -a android.intent.action.VIEW \
  -d 'https://b.quark.cn/apps/quark_baba_farm/routes/index' \
  -n com.quark.browser/com.ucpro.MainActivity
```
`resolve-activity` 对 https 返回 `MiuiResolverActivity`，不要用；直接指定 `com.ucpro.MainActivity`。

## 宿主与接口
- 宿主夸克 `com.quark.browser`（uid 10243）；农场页 `https://b.quark.cn/apps/quark_baba_farm/routes/index`。
- 业务接口 `https://farm-server.quark.cn`：`/home`、`/watering`、`/task/queryTaskList`、`/task/triggerTask`、`/task/querySignIn`、`/task/triggerSignIn`、`/task/drawCustomTaskAward`。
- SSR：`https://b.quark.cn/api/v1/ssr/async-fetch/quark_baba_farm/index?...&x_stream=0`，数据在 `window.__INITIAL_PROPS__.initialProps.initialData.homeData`。
- 前端 bundle（离线副本 `/workspace/qfp-recon/`）：`15.bf1977.js`（任务/签到/施肥协议）、`pages_index_index.88bc3c.js`（账号与登录态）、`545.ae37c0.js`（UC 桥封装）。
- 常量：`SELF_CHECK_SALT=sy5th908xb9bmgiz2ssy0cykzezkq1jf`、`appId=quark_baba_farm_task`、`UC_PARAM_STR=dnfrpfbivessbtbmnilauputogpintnwmtsvcppcprsnnnchmicckpos`。

## ★ 账号凭证必须来自原生桥（0.1.64 修复切号后任务不执行）
- **根因**：任务列表的 `kps` 原来是 `retainTaskParams()` 从"页面自己发出的 queryTaskList 请求"里抓的。切号后旧页面残留请求仍带旧 `kps`，模块用它请求 → **服务端按旧 kps 返回旧号的任务（state=2 已完成）**；而 `/home` 走 cookie 返回新号数据（肥料/进度都对）→ 两边串号，任务全被误判「今日已做」。`userInfo` 里也没有 id/uid/nick，只有 `inviteCode`（11 字符），不足以证明任务归属。
- **正确来源**（站点 bundle 实证）：`pages_index_index.88bc3c.js` 用 `window.ucapi.invoke("account.getUserInfo", {vCode})` 返回 `{kps_wg, uId, ...}`；`15.bf1977.js` 的 `queryTaskList`/`triggerSignIn`/`querySignIn` 在 `t.kps` 为空时也回退到 `ug()` 取 `kps_wg`。
- **修复**：
  - `refreshCredentials(reason, force)` 调 `account.getUserInfo` 取 `kps_wg` + `uId`，写入 `cred{kps, appId, version, nativeUid}`；成功后 `nativeVerified=true`，之后 `retainTaskParams` 不再覆盖（页面残留请求抢不回旧 kps）。
  - 每次 `kps`/`uId` 变化 `cred.version++` 并清空 `tasks`；所有异步入口（sign/single/water/auto/all/pilot/tomorrow/pull）先用新凭证。
  - `transportContext()` 给每个页面回包打上 `version+nativeUid+kps`，`responseCurrent()` 丢弃晚到的旧号响应（日志 `[stale]`）。
  - `protocolRequest` 出口再校验 `sameCredential(c)`，中途切号不会把旧任务发给新号。
  - 台账 `qfp_ledger_v1`、今日获取 `qfp_gain_v1` 都**按 uid 强绑定**（`raw.uid !== currentUid` 直接视为空，缺 uid 也视为空）。
  - `readHome()` 首读一次后置 `initialReadDone`，避免 SSR 里旧号的 `__INITIAL_PROPS__` 反复覆盖新号数据。
  - `pullNow` 改成严格顺序：`refresh → /home → queryTaskList → querySignIn`，任一步失败只报「待刷新」，不再拿旧列表判定已完成。
  - `runAll` 把「风控冷却 / 今日提交上限」判定挪到新凭证+新列表之后，并清 `allStopRequested`（之前被切号重置误置 true 会直接空转）。
- **真机验证（2026-11-24 01:38）**：
  ```
  [cred] pull:panel 原生凭证已刷新 v=2 uid#=edee88c0 kps#=1cebb7a4
  [task] 新任务快照 v=2 count=18
  [task-row] 1784421|看视频得肥料|s=0|p=0/1|day=0/10|quark_motivational_video
  [refresh] 当前号首页/任务/签到已重拉 v=2 tasks=18
  ```
  切号前同样的号读到的是全 `s=2`；现在 18 个任务全是 `s=0`，与页面截图一致。
- 诊断日志只输出 FNV-1a 短指纹（`uid#`/`kps#`），不写 kps、cookie、邀请码原值。

## ★ 账号切换检测（0.1.60–0.1.61）
- `accountKey(h)` 从 `/home` 的 `userInfo` 取指纹，唯一可用字段是 `inviteCode`（实测 userInfo 只有 `avatar, fresher, inviteCode, hasAuthorized, hasSubscribed, firstLogin, devisionCode, extInfoMap, quarkFarmHasAuth`）。
- `switchAccount(next)` 变化时调 `resetAccountState()`：清 `protocolAttempts`、`tasks`、`drawnTasks`、`taskShapeSignature`、`memoryLedger`、`gainMemory`、`pullAt`、台账/获取两个 localStorage 键，把 `state` 所有字段置空，重置签到状态，并置 `auto/all/water/pilotStopRequested=true` 让旧循环退出。

## ★ JS 日志通道（0.1.58 打通）
- `window.Qfp` 在 X5 内核下**永远不存在**（`addJavascriptInterface` 对已加载页面不注入，`diag qfp=undefined,panel=true,bridge=object`）。别用 `((android.webkit.WebView) view).addJavascriptInterface(...)`。
- JS 写 `localStorage['qfp_log_v1']`（`seq|text`，留 120 条）；Java `startHashPoller` 每 1500ms `eval encodeURIComponent(...)` 拉回、`Uri.decode` 还原、按 `jsLogSeq` 增量写 `HH:mm:ss JS xxx`。`android.jar` stub 无 `org.json`，`Uri.decode` 绕开。

## 真机实测响应（2026-11-23）
- `/watering` 成功 data 只有 `upgrade, canExchange, currentCost, leftHappyPoint, currentStage, exchangeUrl, resourceInfo, helpMode, captain, speedUp, statistics`，**无 limit/used/remain**；`statistics.dailyAppWateringCount` = 服务端今日已施肥次数（可信）。
- `/home` 的 `gameInfo.accountInfo` 只有 `wateringLeftTimes, wateringCost, sunAmount, hasMigrate, costName, randomSeed, happyPoint`，**无今日获取肥料字段**（`[gain] hit=none`），只能本机记录。
- `wateringLeftTimes=0` 不能断言就是 200 上限（可能未种树/别的端用完），文案已中性化。

## 施肥错误码（bundle 15.bf1977.js 枚举原文）
```
TIMEOUT / FLOW_CONTROL / FAIL_SYS_TRAFFIC_LIMIT -> 网络类，重试即可，不是触顶
WateringTimeLimitError   -> 今日次数用完
WateringTimeOverError    -> 请求量超过剩余
UserFuqiNotEnoughError   -> 肥料不足
UserHasNoSeedError / NoSuchSeedError -> 无种子
```
判定顺序：先 `WATER_RETRY_RE`（不置 waterLeft=0）→ 再 `WATER_TIME_LIMIT_RE`/`WATER_TIME_OVER_RE`/`WATER_CAP_RE`（置 0 停）→ 其余「服务端拒绝」。

## ★ 什么是跨平台共享、什么不是
- **只有施肥次数（每日 200）是夸克+淘宝+UC 跨平台合计**。
- **任务（游戏/去App/广告/签到/明日礼包）是夸克平台独有**，不要用"别的端做过"解释 state=2；state=2 出现时先怀疑凭证串号（见上）。

## 面板布局（0.1.66 起）
```
0 状态 pre
1 全自动行：[0 全自动][1 停止全自动][2 防熄屏][3 复制日志][4 进农场自动开关]
2 全自动结果
3 签到行：[0 签到][1 领取施肥礼包][2 领明日礼包]   （同一行，CSS flex-wrap:nowrap）
4 礼包结果
5 连续施肥行：[0 次数输入][1 连续施肥][2 停止施肥]
6 施肥结果
7 任务列表标题   8 任务列表   9 任务列表注
10 协议自检按钮(隐藏)  11 自检输出(隐藏)  12 协议标题  13 协议列表  14 协议结果
15 自动做广告行  16 自动结果  17 自动返回行(隐藏)  18 一键全部行  19 一键结果
```
- 全自动 UI 已提到最上方（签到之前）；签到不再带「（仅今天）」，三个按钮合并到 `signRow` 一行。
- 隐藏项用 `class="qfp-hide"`（`display:none!important`），DOM 保留，测试索引不变。
- **改 DOM 顺序必须同步改测试索引**（0.1.66 现行：test-farm `sign[3].children[0]/list[8]/taskNote[9]/diag[10]/diag[11]`，test-sign `signBtn[3].children[0]`，test-gift `gift[3].children[1]/giftResult[4]/water[5]/waterResult[6]`，test-tmr `tmr[3].children[2]`，test-all/test-stale `all[18]/allResult[19]`，test-protocol `list[13]/result[14]/autoRow[15]/autoResult[16]`，test-game-protocol `[13]/[14]`，test-pilot `water[5]/[6]` + `pilot[1]/pilotResult[2]`）。

## 当前功能（0.1.74）
- 全自动 6 阶段：签到 → 明日礼包 → 广告/视频 → 游戏 → 去App → 施肥（**跳过，不自动施肥**）；3 轮，轮间 60–80s；第 2 轮起 `pilotNothingLeft` 提前收工。
- **全自动不自动施肥**（0.1.65 起）：第 6 阶段只记 `施肥：全自动已跳过`，绝不触发 `runWatering`；施肥交给用户手动。
- **日志复制维持现有逻辑**：复制 `pilotLogText`（最多12000字），clipboard失败回退textarea+copy。用户本轮要求不处理日志串轮/明细，页面刷新后保留完成摘要而不修复完整日志。
- 延时：全自动任务间 6–12s、一键内部 6–12s、点击前抖动 0.8–2.4s、施肥单次 1.2–2.4s。
- 施肥不自动领礼包（0.1.49 起），手动按钮保留；防熄屏走 URL hash + `setKeepScreenOn`。
- 施肥 `target=min(输入, 余额可负担, wateringLeftTimes)`，`waterLeft===0` 一个请求都不发。
- **手动连续施肥输入上限 200、默认值 200**（0.1.67/0.1.68）：`WATER_MAX=200`、输入框 `max=200`、初值 `value='200'`；输入超过 200 会被钳成 200（`Math.min`），再按余额可负担次数和 `wateringLeftTimes` 收窄。
- **状态区精简（0.1.68）**：只保留 签到 / 肥料 / 明日礼包金额 / 拆包礼包 / 今日施肥次数 / 今日获取肥料 / 协议参数；已删除 签到说明副行（仅在 failed/unknown/pending 时显示）、单次成本、生长进度、明日礼包进度、签到控件整段（含协议查询）、底部「全部动作已协议化」提示。
- **施肥遇拒即停、不重试**：任何非 `OK` 响应都走 catch 收尾——限流/超时(`TIMEOUT`/`FLOW_CONTROL`/`FAIL_SYS_TRAFFIC_LIMIT`)只停本轮、不清 `waterLeft`；触顶类清 `waterLeft=0` 当天不再发；其他拒绝（肥料不足等）同样立即停止。

## 测试
- 18 套 Node fixture，零真实网络：`test-farm test-protocol test-game-protocol test-all test-gift test-pilot test-pull test-sign test-stale test-tmr test-main-fixes test-finalize test-water-limit test-entry-auto test-entry-mode test-tomorrow-ui test-write-guard test-gain-detail`（项目目录、Linux 环境）。
- `test-farm.cjs` 是共享 harness：`setup(withSign, opts)` 支持 `opts.storage`（共享 localStorage 模拟）；`window.ucapi` 的 setter 会包装 `invoke`，把 `account.getUserInfo` 拦截返回 `{result:'success', kps_wg, uId:'fixture-user'}`；`page.setNativeAccount(account)` 可切换原生返回（传 `Error` 模拟失败）。页面自身 XHR 的 `kps` 会同步成 fixture 的 `fixtureKps`。
- fixture 里协议请求先 `flush()` 3 次 microtask 再 `drive()`，否则 8s 超时先触发。

## 协作约定
- 改前覆盖 `X.bak`（只留一份），改完清理临时文件。
- 只改指定点，不顺手重写；改动攒批一次装。
- 日志：`/storage/emulated/0/Android/media/com.quark.browser/qfp_log.txt`，前缀 `[pilot]/[all]/[auto]/[water]/[gift]/[proto]/[gain]/[acct]/[cred]/[task]/[task-row]/[refresh]/[stale]`。
- 面板操作可用 AutoJs6 MCP（`ui_find`/`ui_set_text`/`ui_click`/`ui_scroll`）；面板滚动容器 = 第一个 `scrollable=true` 节点。
- **工具坑**：
  - `edit_file` 对 `farm.js` 偶发 `NOT_UTF8_TEXT` 假报错，改用 Linux `python3` 替换。
  - **Linux 直接写 `/storage/emulated/0/...` 可能静默丢失**（同脚本写 `pack.py` 成功、写 `farm.js` 两次都丢，mtime 变内容不变）。可靠写法：先写 `/workspace`（= `/data/local/tmp/eta`），再 Android 侧 `cat /data/local/tmp/eta/xxx > /storage/.../farm.js`，写完 `sha256sum`/`grep` 回读验证。

## 待办 / 未验证
- 暂缓：文件日志游标/复制日志串轮和明细；旧WebView轮询只给方案尚未实施。提前收工、剩余次数、PC编译本轮已修，见 `BUG_REPORT.md` 最新状态。
- 本轮只做离线业务回归与 APK 安装验证，不自动触发真实签到、礼包或任务 POST。

1. 协议签到首次真机首签是否通过（需未签到的新日期）。
2. 拆包/明日礼包签名顺序首次是否一次命中（需未领状态）。
3. 撞 200 次上限真实错误码未采到（肥料不足先被拦）。
4. 「一键全部协议」端到端提交未在 0.1.64 上跑过（本次只验证到任务快照全 s=0；真实 POST 提交留给下一轮）。
5. 夸克页面流量不走 ProxyPin VPN 隧道（`list_flows` 里没有任何 `farm-server.quark.cn`），抓包取证只能靠模块日志，别再指望 ProxyPin。

## 项目结构（0.1.70）

```
Entry.java / JavascriptInterface.java / Sign.java   Xposed 入口与签名helper
farm.js                                             面板+协议（~108KB）
pack.py                                             手写 AXML/arsc 打包（版本号唯一处：第 115 行）
build.sh / build-pc.py                              手机 Linux / PC 构建
test-*.cjs                                          17 套离线回归
HANDOVER.md                                         本文档
WEBVIEW_POLLING_PLAN.md                             旧WebView轮询方案，未实施
README.md                                           当前版本速览
PC开发交接.md                                        PC / Trae 迁移说明
xhy-main/                                           Xposed API jar 来源（build.sh 依赖，勿删）
pc-build/                                           PC 构建依赖 + 签名（含密钥，勿外传）
dist/QuarkFarmPilot-0.1.77.apk                      当前安装版本
dist/QuarkFarmPilot-src-0.1.77.zip                  源码/测试/审计快照（38 个文件，依赖和签名仍在项目原目录）
```

- 备份策略：改动前覆盖刷新单份 `X.bak`；产物经验证后只保留新 APK 与对应源码快照，重建仍需现有依赖和原签名。
- 重建流程：解压 zip → `LIBS=/workspace/wb/libs sh build.sh` → 按 README 安装。
