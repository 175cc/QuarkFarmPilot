# dev/：夸克农场与福利中心开发线

从 0.1.180 基线延续的开发线，维护范围包含农场和福利中心；2.0 之前的源码与版本包已清理。

## 基线说明

- 当前源码是 0.2.0 之后的维护线；2.0 之前的源码、APK 与归档目录已按用户要求删除。
- 本目录不是从安装包反推的代码。

## 版本

- 当前稳定版：`0.2.10` / `versionCode 210`，tag `stable-0.2.10`；农场内部 `0.1.169`，福利内部 `0.5.66`。
- 当前稳定版：`0.2.16` / `versionCode 216`（2026-12-13 由 0.2.16-dev 转正）；农场内部 `0.1.169`，福利内部 `0.5.67`。
- 旧稳定回退锚点 `stable-0.2.0` 保留不动；0.2.3-dev 已由用户确认真实验证通过。
- 稳定版 0.2.4 只更换应用图标、更新三处版本号与发行资料；0.2.5-dev 追加农场颜色反馈和流水倒序；0.2.6-dev 修复原生回执独立重试，任务业务和 Binder 帧协议不改。
- 历史：0.1.180 基线 → 0.1.181 服务端流水 → 0.1.182 移除施肥 → 0.1.183–0.1.185 修复与签到改进 → 0.2.0 稳定版。
- 不要复用 2.0 之前的版本号；旧版本号段和相关源码已清理。

## 工具链与签名

- 构建依赖固定在 `dev/pc-build/libs`：`android.jar`、`r8.jar`、`apksig.jar`、`api-102.jar`。
- 原签名 `dev/pc-build/signing/quarkfarm.p12`，别名 `quarkfarm`，口令 `android`；证书 SHA-256 `ED030C56…B8BEF2`，与手机实装同证书，可覆盖安装。
- `dev/legacy-fixtures/` 只保留原生回归用的冻结测试 fixture（provider/host 测试与审计元数据），不是可安装的旧版本，也不含旧产品源码。
- 缺失私钥时 `build.sh` 直接失败，不会生成替代证书。

## 构建与测试

```sh
sh verify.sh                     # 语法 + 全部离线测试
sh verify.sh --build             # 再出 APK
sh rollback-stable.sh            # 回退到稳定版 0.2.0（先 dry-run，加 --apply 执行）
sh build.sh                      # /sdcard 挂载为 noexec，必须用 sh 调用
```

- APK 构建产物固定归档到项目根目录 `releases/`；`dev/` 只保留源码和工具，不在源码目录堆积 APK。
- 当前稳定产物：`QuarkFarmPilot-0.2.10.apk`。

## 0.2.16：完成回执的可见性与门禁修复（2026-12-13，稳定版）

由 `0.2.16-dev / 216` 转正，未改业务逻辑，只修「任务跑完但原生收不到回执」这条链路上的三处缺陷。

- **移除 JS 侧可见性门禁**：`FinishSlot` 的读取脚本原先带 `if(document.visibilityState!=='visible')return null;`，页面在后台标签或息屏时回执被永久读不到。已删除。
- **移除原生侧前台门禁**：`Session.foreground()`（`getWindowVisibility()==VISIBLE && isShown() && hasWindowFocus()`）原先同时卡住 `readDone()` 与 `requestScan()`，且失败时静默 return、不留日志。已删除；现在只保留 `current()`（页面 URL + window token + session 归属）。
- **农场页补自愈**：农场原先只在注入时调用一次 `observe()`，session 被 stop 后没有重建路径（福利页有 5 秒心跳链）。现于既有哈希轮询里按 5 秒节流补一次 `observe()`。
- **补齐可观测性**：
  - 新增 `[done] scan miss flow=<kind> reason=no-receipt|bad-format len=N`，60 秒节流一行。`reason=no-receipt` 表示读器正常执行、DOM 里暂无回执；`bad-format` 表示读到值但不匹配 FIFO。
  - `farm.js` 的 `complete()` 改为返回布尔并输出 `[completion-receipt] generated=true runId=… host=mounted|null QfpDone=called|threw|unavailable` 或 `generated=false reason=…`，与福利侧对齐。
  - `published` 标志延后到 DOM 与 sessionStorage 写入成功之后置位，失败不再永久失去重发机会。
  - 新增 `[pilot] 回执已跳过 reason=not_finished_normally …`，覆盖「文案显示正常结束但不发回执」的静默分支。
- **超时保护**：完成前那次 `manureHis` 补读加 8 秒上限，避免协议无响应时 `finally` 卡死导致回执永不发布。
- **通知去重**：宿主通知加 `setOnlyAlertOnce(true)`，同一 runId 重试不再重复响铃。

### 实机验证（2026-12-13）

| 时间 | flow | 链路 |
| --- | --- | --- |
| 01:20:28 | farm | `generated=true` → `enqueued` → `receipt valid admitted=1` → `host notification posted` → `ack=true code=host_notify` |
| 01:37:52 | welfare | `enqueued` → `receipt valid admitted=1` → `host notification posted` → `ack=true code=host_notify` |
| 02:37:14 | welfare | 同上，且发生在非前台焦点态，验证前台门禁确已不再是阻断条件 |

- 系统侧佐证：`NotificationRecord` 的 `tag=qfp.host.done.<runId>` 与日志 runId 逐字符一致，`when` 换算与 `posted` 秒级吻合，`airtimeCount=2` 说明确实亮屏。
- 修复前（0.2.15-dev，2026-12-12）同一份日志里 `enqueued / receipt valid / admitted / ack` 全为 0。

### 已知边界

- 通知由宿主 `com.quark.browser` 身份发出（`qfp_host_completion_v1`，id 27101/27102）。下游监听须按宿主包名 + `qfp.host.done.*` tag 过滤；模块自己渠道 `qfp_auto_done_v1`（id 17101/17102）仅在宿主发通知失败时兜底。
- `QfpDone` 桥在 X5 上恒不可用（`window.Qfp` 同为 `undefined`，见 `Entry.java` 既有注释），只影响「立即唤醒」，不影响投递；实测延迟仍在 0~1 秒。
- `bad-format` 分支尚无实机样本。

## 0.2.15-dev：等待期内停止立即生效 + 日志按内容去重（2026-12-09）

### 一、8 秒进页等待期内“停止全部”现在真的能停

- 实机现象：进入福利中心后注入，面板先跑一次只读（约 2.5 秒），再等 8 秒才启动全自动；
  这 8 秒里点「停止全部」，界面上按钮能按，但**到点照样启动全自动**。
- 原有缺陷：`stopBtn` 只设了 `state.stop = true` 并取消定时器；但如果那一刻定时器已经触发，
  `run()` 开头第一句就是 `state.stop = false`，把刚点下的停止抹掉，全自动照常跑。
- 修复：`run()` 记录 `stopBeforeRun` 后再重置；若为真则**不发任何请求**直接中止（含身份查询）。
  `stopAll()` 统一处理：置停止标志、取消定时器、等下一帧的 `run()` 也认这笔停止。
- 面板文案区分两种情形：「已停止：后续步骤全部取消」对正在运行的跑；
  「已停止：已取消待执行的进页自动」对纯等待期点停。

### 二、日志按内容去重

- 农场 00:19:04–00:20:52 的 108 秒写出约 698KB，占当日整份 `qfp_log.txt` 的 98%。
  来源是 14 次注入各写 `log path=` + `inject` + `inject result`，加 `diag` 每 2 秒一行，内容重复。
- `log path` 仅路径变化时写；`inject` 仅 asset/URL 变化时写；`inject result` 与 `diag` 去重键
  带页面+asset（农场写过的 `QFP_READY` 不会吞掉福利首条），`DIAG_SEEN` 上限 16 条；
  跨天滚动清空日志时一并清空去重记忆。

### 验证与产物

- `test-welfare-panel` 新增“等待期内停止取消运行且不留残留”用例；24/24 通过。
- 已装机 `0.2.15-dev / 215`，SHA-256 `2a243f06…`（`dist/SHA256SUMS.txt` 同步更新）。
- 0.2.14 保持原产物 `24ca6d84…` 不动（上一轮构建曾覆盖，已从装机副本恢复）。



- 实机（0.2.14，2026-12-09 首轮）：农场 00:19:04–00:20:52 的 108 秒内写出约 **698KB**，占当日整份
  `qfp_log.txt` 的 98%。来源是 14 次注入各写 `log path=` + `inject` + `inject result` 三行，
  加上 `diag` 探针每 2 秒 ×N 行，内容几乎完全重复。
- 修复：`log path` 仅在路径变化时写；`inject` 仅在 asset/URL 变化时写；`inject result` 与 `diag`
  的去重键带上页面+asset（农场写过的 `QFP_READY` 不会吞掉福利的首次结果）；`DIAG_SEEN` 上限 16 条。
- 跨天滚动清空日志时一并清空去重记忆，避免当天第一行被误判为重复而吞掉。
- **不改动**任何投递、门禁、去重协议与心跳逻辑；纯日志噪声收敛。
- 离线：`test-filelog-diagnostics` 新增 8 条断言（去重键必须含页面、缓存有界、跨天重置等），24/24 通过。
- 已归档 `QuarkFarmPilot-0.2.15-dev.apk`（SHA-256 `f17125a1…`）；**尚未装机、尚未实机验证**，
  等 2026-12-10 首轮核对农场段日志体积。

## 0.2.14-dev：心跳不再对已 detach 的页面起重探针（2026-12-08）

- 实机（0.2.13，另一台设备）出现 `[done] collector arm failed=InvocationTargetException`：独立心跳每 5 秒
  无条件调 `observe()`，页面已 detach 时 `observe()` 首个动作 `url.invoke(view)` 即抛被包装的异常。
- 该失败紧跟 `collector armed` 或 `heartbeat stopped; view detached`，未丢回执；属噪声。
- 修复：`observe()` 在反射探测 URL 之前先判 `view.getWindowToken() == null` 直接返回。
- 离线：`test-filelog-diagnostics` 新增“detach 守卫必须早于 `url.invoke()`”断言，24/24 通过。

## 0.2.13-dev：福利轮询器生命周期 + 农场可观测性（2026-12-08）

- 实机问题（0.2.11，14:34 首轮）：福利 full 结束到通知投递之间出现 **6 分钟日志空白**。根因是
  `startWelfarePoller` 的 `if (ticks[0]++ > 120) return;` —— 120 次 × 5 秒 = **10 分钟硬上限**，
  到点后永久停止，不再 `doneTransport.observe()`；首轮实际跑 14 分 55 秒，越过上限后回执只能等
  页面重新加载才被捡起（14:49:19 重载 → 14:50:27 才投递）。
- 修复：日志轮询改为按页面运行状态决定续停（`running:false` 才停），回执心跳拆成独立 `beat[0]` 链，
  每 5 秒重新 `observe()`，不再受日志轮询寿命影响。投递、去重、重试与通知门禁不改。
- 农场可观测性：`inject result` 原先只记福利/施肥，农场页的返回值看不到；现补上，且 `diag` 探针新增
  `active=!!window.__QFP_ACTIVE__`，用于判断农场页 14 次连续注入是否真的复用了同一 runtime。
- 离线：`test-filelog-diagnostics` 新增“不得有 tick 上限”“心跳必须独立成链”“农场注入结果与
  `__QFP_ACTIVE__` 必须可观测”等断言；`sh dev/verify.sh` 24/24 通过，D8 与签名 v2 通过。
- 已装机 `0.2.13-dev / 213`。**尚未验证**：10 分钟上限的修复需一次超过 10 分钟的 full 才能验收；
  农场通知缺失（0.2.11 首轮、`flow=farm` 无任何记录）根因未定，等明日农场首轮日志。
- 已排除的错误假设：曾怀疑农场结束后的 `location.reload()` 太快、销毁 DOM 回执，遂在 `complete()` 后
  加 4 秒延迟；查证 `PILOT_REFRESH_DELAY_MS` 本就有 6 秒（原生 `POLL_MS=1500`，可轮询约 4 次），
  假设不成立，改动已完整回退，勿重复尝试。

## 0.2.11-dev：完成回执诊断日志去重（2026-12-07）

- 实机问题：福利 full 完成回执发布后，页面每 5 秒幂等重读同一份 DOM 快照，`[done] receipt valid ... admitted=0`
  随之每秒追加一行，`qfp_log.txt` 在 20 分钟内涨到 510KB \/ 1511 行；回执与投递本身正常。
- 修复：`DoneTransport.FinishSlot` 记忆上一次快照（`lastSnapshot` \/ `lastAdmitted`），
  **快照内容未变且未新接纳回执时不写日志**；有新的回执真正被接纳（`admitted > 0` 且数值变化）才再记一行。
  投递、去重、重试、期限与通知门禁全部不改。
- 实机验收（2026-12-07 20:15，同一天第二次 full）：`admitted=1` 全程只出现 **1 次**，日志 **18.8KB \/ 162 行**（原同流程 510KB）；
  `enqueued → admitted=1 → attempt n=1 → host notification posted → ack=true code=host_notify` 全通；
  系统通知栏实存 `id=27102 tag=qfp.host.done.01a2506e773d2c68e002629c`，tag 为当轮新回执。
- 回归：`test-filelog-diagnostics` 新增快照变更门禁断言，`sh dev/verify.sh` **24/24** 通过；D8 `--min-api 24` 与原签名 v2 校验通过。
- 同轮次`今日获得：0金币`（金币 48310 未变）属正常——当天第二次运行；带正数金额的通知文案待次日首次运行复核。

## 0.2.10 稳定版：福利回流宝箱

- 2026-12-06 ProxyPin 抓包确认：`POST coral3 /quark/welfare/v5/tomorrowCoin/claim`，
  签名模板 `ut,kps,appId,timestamp,requestId,bizDate`，body `{"bizDate":"YYYY-MM-DD"}`。
- 成功响应 `data={bizDate,claimState:"CLAIMED",todayCoins:5000}`；`home.data.tomorrowCoin`
  提供 `claimState/todayCoins/tomorrowCoins/taskBonusCoins`。
- 福利面板新增「回流宝箱」状态与「领宝箱」按钮；full 在签到后增加 3/7 步自动领取，
  已领 / 发放中 / 需登录不重复提交，`pilotNothingLeft` 不会在可领时提前收工。
- 福利内部版本 `0.5.66`；离线回归覆盖真实请求模板、body/md5、一次性领取、按钮与状态刷新。
- 尚未用真实账号再次领取（本次抓包已由用户手动点击成功），不把离线结果当真实到账。

## 0.2.10 稳定版：宿主身份通知回退

- 模块 Provider/Relay 交接失败时，在 Hook 所在宿主进程使用宿主 Context 发布完成通知；不伪装模块包身份。
- 检查宿主通知权限、渠道状态，并核对活动通知；失败保留重试。模块 Provider/Relay 仍优先。
- 真实 HyperOS 完成通知端到端验收待测。

## 0.2.8-dev：日志目录修复

- 原生诊断日志改写入模块专属 external files 目录；不可用时回退内部 files 目录，避免依赖夸克共享目录。
- 本次修复尚待在设备端实测 ACK。

## 0.2.7-dev：福利视频签到顺序与数据确认

- 单独签到、签到分类、单行及 full 共用当次 `query → complete(value=1，无 publishId) → signin/sign(mode=VIDEO)`；不先 NORMAL，不失败降级。
- 使用当次动态 videoTaskId；已签到零写入，视频已完成但未签到只续 VIDEO；未知写入当轮不重放，保留用户勾选。
- 奖励只计实际 prizes.amount，空 sign rewards 不重复；严格归一 query.data / sign.data.state，同步 state、snapshot、任务进度，金币取最后 home。
- 读取失败不会把已知签到来源变成通用 complete→award；full 最终 home/身份核验/发布期间持有运行锁，停止、换号、跨日、后台均不能发旧回执。
- 新签到 93 场景、23/23 套件、原生 173 断言、原证书 v2 与装机整包校验通过；未运行真实账号任务，不把离线结果当真实奖励到账。
- 详见 `../docs/开发版0.2.7-dev.md`。农场、原生传输及 AutoJs6 监听不改，0.2.4 转为历史稳定版。

## 0.2.5-dev：农场面板体验改进

- 自动准备/运行时将「停止全自动」红色标出；防熄屏开启时也用红色标出该开关，状态变化即时刷新；结束后恢复正常颜色。
- 服务端入账明细严格按 `createTime` 倒序，最近记录在顶部。
- 内部版本提升为农场 `0.1.169`、福利 `0.5.64`；模块 `0.2.5-dev / 205`。稳定版仍为 0.2.4。
- 回归：`sh verify.sh` 22/22 通过；功能细节见 `../docs/开发日志.md`。

## 0.2.4 稳定版：新图标与统一发行标记

- 模块 `0.2.4 / 204`，农场 `0.1.168`，福利 `0.5.63`；稳定 tag `stable-0.2.4`。
- 图标来自用户提供图片的蓝色主体，生成五密度 PNG；`android:icon=0x7f020000`。
- 新增独立 `icon_resources.py` 前向生成资源表；`resources.arsc` STORED 且四字节对齐。
- `generate-icon.py` 负责原图裁切与密度生成，图像本地保留、哈希入库；构建要求五张 PNG 全部存在。
- 农场与福利源码相对已验证版本仅版本字符串变化；不改 Binder、门禁、奖励或任务流程。
- 用户已确认真实通知验证通过；本次发行核验见 `../docs/稳定版0.2.4.md`，完整日志 `../docs/开发日志.md`。

## 0.2.3-dev：福利重复注入与完成回执

- 实机日志确认：农场 `15:55:43 ack:posted`；福利随后反复 `WFP_READY`，新只读实例覆盖运行报告，但没有福利 native 回执投递。通知权限与通道正常。
- 同 document 重复注入返回 `WFP_REUSED`，复用原 API、运行锁、面板与回执；面板被移除时重挂原节点，不重复执行 boot/进页自动。
- 福利正常 full 在 DOM/storage 发布回执后调用 `QfpDone.autoDone()`，桥缺失或异常时仍保留轮询回执。等待签到视频、停止与异常等原有门禁不变，并输出具体阻断原因；held 仅作诊断，不单独阻断完成回执。
- Java 仅在新 runtime 的 `WFP_READY` 回调启动福利状态日志轮询，避免每次重复注入都新增轮询器。农场、Binder/provider 与业务请求逻辑不改。
- 原生离线测试日志与真实 `qfp_log.txt` 隔离，避免合成 ACK 混入真机证据；仍编译并 D8 检查完整生产源码。
- 当时离线通过后等待真实 full；2026-12-03 用户已明确反馈「验证通过」，进入 0.2.4 稳定发行。

## 0.2.1-dev / 0.2.2-dev：全自动完成通知 + 今日获得

农场与福利中心的全自动分别计时；只有成功走完各自的正常收尾闸门，才把一次完成回执写入页面面板 DOM 队列。AutoJs 可按现有标题和 `耗时：HH:MM:SS` 监听模块 `io.eta.quarkfarm` 发出的通知。

- 农场从全自动正式启动开始计时；取消、手动停止、异常或账号/上下文失效不发。
- 福利只对 `full` 流程通知；等待原页签到视频、跳过/待确认任务、停止、异常或账号变化不发。
- 回执使用页面 `sessionStorage` 保存最多 8 条、每条 120 秒 TTL；农场页面刷新后可恢复，原生侧只读取固定页面/面板属性，不点击也不发业务请求。
- 通知由模块自身发送，农场与福利分别使用既有标题/ID；发送失败不改变任务结果。Android 13+ 需允许模块的通知权限及通知通道。
- 装机：`dev/QuarkFarmPilot-0.2.2-dev.apk`（`dist/` 同名副本已归档并登记进 `SHA256SUMS.txt`），SHA-256 `dbefbbbb214b12d397d0d8ae84b3ffb2fca840010029d99f0429a929471739a0`；
  Android 13 通知权限已授予，provider `status` 返回 `code=ready`（`hostCanQuery=false` 走窄 Binder 兜底）。
- 0.2.2-dev 在正文追加数量段，两边口径**不同**，阅读时勿混淆：
  - 农场：收尾时再拉一次 `/manureHis`，取当天（本地零点起）正数入账合计 → `今日获得：<n>肥料`（真·当天累计）。
  - 福利中心：取最终 `home` 的 `coinBalance` 总额 → `今日获得：<n>金币`，**这是金币账户总额，不是当日增量**。
    因此同一天第二次运行会显示与第一次相同的大数（如 `48311`），属预期，不是重复计数也不是 bug。
    面板「金币」一行同源，两者始终一致。
- 取不到数值时该段整体省略（不写 0、不猜），AutoJs 解析器把数量解析为 `null`。
- 离线回归覆盖正常/负向收尾、耗时回执、刷新恢复、过期清理、原生 UID/权限/通道和传输路径；尚未做真实夸克账号端到端回归。

## 0.2.0：标记为稳定版（回退锚点）

0.1.185 的全部功能经真机验证后，版本号升到 **0.2.0 / versionCode 200** 并打 tag `stable-0.2.0`。
这一版不再引入新功能，只作为后续开发的回退基准。

- 回退入口：`sh dev/rollback-stable.sh`（dry-run）/ `--apply`（真执行）。详见 `docs/稳定版0.2.0.md`。
- 脚本校验：APK SHA-256 → 当前装机版本 → 安装 → 回读 `versionCode` 与 `base.apk` SHA → 重启夸克，
  任一步不符即报错停下。
- Android 侧没有 `git`/`python3`，脚本会自动跳过源码恢复并提示到 Linux 侧跑。
- 已实测：装 0.2.1-dev（versionCode 201）后跑 `--apply`，成功退回 0.2.0 且 SHA 一致。

**发新开发版时的规矩**：从 0.2.0 拉分支、版本号必须 > 200、不要动 `stable-0.2.0` tag、
出严重 bug 直接跑回退脚本。

## 0.1.185 改动：签到完成即置灰按钮 + 福利注入延迟 4s→2s

两处独立改动：

1. **「单独签到」按钮随签到状态置灰**（`welfare.js`）
   - `state.todaySigned` 新增（`null` 未知 / `true` 已签 / `false` 未签），三处同步：
     `runReadOnly` 的只读快照、`refreshTaskList` 的 `signinQuery` 结果、`runSignin` 提交或确认后。
   - 新增 `panelSigninDisabled()` / `panelRefreshSigninBtn()`：`state.todaySigned === true` 时
     按钮 `disabled = true`、文字变「今日已签到」、加 `wfp-btn-done` 类。
   - `panelRenderStatus()` 末尾调用刷新，任何状态刷新都会带动按钮外观。
   - 点击处理器再挡一层：已签到时只追加日志「今日已签到，无需重复签到」，不启动运行。
   - CSS 补 `button.wfp-btn-done:disabled{opacity:.55;cursor:not-allowed}`（原有
     `button:disabled{opacity:.38}` 会让文字太淡）。
   - 只读判定，不发任何写请求；服务端翻回未签到后按钮自动恢复可点。

2. **福利中心注入延迟 `WELFARE_DELAY_MS` 4000L → 2000L**（`Entry.java`）
   - 仍保留延迟注入（CSR 首屏晚于 `onPageFinished`），只是从 4 秒缩到 2 秒。

回归：`test-welfare-panel.cjs` 新增一组——已签到时按钮改名且 `disabled`、点击不启动运行、
未签到经真实 `refreshTaskList` 后恢复可点；21/21 通过。

## 0.1.184 改动：单独签到改走任务列表的签到任务流程

原来「单独签到」按钮（顶部工具行 `[readonly 刷新数据][signin 单独签到]`）与「签到」分类「一键」
虽然都调用 `panelSigninGroup()` → `run('signin')`，但 `runSigninCategoryTasks` 只
`find` 一个待看签到视频，签到分类里的其它任务行根本没被走一遍，与日常/小游戏一键的行为不一致。

改法：

- `runSigninCategoryTasks` 改成与 `runDaily`/`runGames` 同构：`refreshTaskList({requireSignin:true})`
  → `tasksInDisplayModule(selectedTaskRows(current), '签到')` → 逐条 `runOneVideoTask`，
  带 `maxRoundsPerTask / gapMin / gapMax / requireSelected / openSigninVideo`。
- `taskId` 语义保留：指定 id 时只跑那一行（任务行「触发」按钮仍精确命中）；不指定时跑全部待办行。
- `runOneVideoTask` 的签到视频分支改为透传 `options.openSigninVideo`，
  这样「单独签到」按钮能打开原页签到视频，批量一键不会误开。
- `panelRun` 结束后的刷新名单补上 `'signin'`——原来漏了，点完单独签到任务列表不刷新。

签到视频仍只走原页观看，不提交通用 complete/award（`runOneVideoTask` 提前 return）。

回归：`test-task-selection.cjs` 新增——单点 `taskId` 只命中该行、不指定时走全部待办行、
批量不自动开视频页而按钮透传 `openSigninVideo: true`、签到视频不发通用触发；21/21 通过。

## 0.1.183 改动：1794628「体验千问」不再等手动跳转

真机实测：1794628 与去百度/去携程同型，页面上不需要点「去完成」，返回后按钮直接变「领取」。
原画像把它标成 `awardOnly: true`，`runOneVideoTask` 的 award-only 分支在 `state=0` 时直接
`log('还未完成 App 跳转…')` 并 return，导致协议侧零请求。

改法（`welfare.js` `TESTED_TASKS[1794628]`）：

```js
1794628: {cap: 1, twoPhase: true, label: '已实测', publishIdValue: 9860, value: 1,
  autoCompleteFromIdle: true},
```

- 去掉 `awardOnly`：`runOneVideoTask` 不再走 award-only 分支，改走通用两段式
  `complete(state 0→1) → award(state 1→2)`。
- 加 `autoCompleteFromIdle`：`shouldSkipIdleExternalTask` 返回 false，`runDaily`
  的 `skipJumpZero` 与 `pilotNothingLeft` 都不会把它当「需跳转任务」跳过。
- `publishId=9860`、`value=1` 保持 HAR 抓包值不变；`twoPhase` 字段当前无读取点，仅留档。
- 面板徽标由「待实测 · 需先跳转完成」变为「已实测」。

回归：`test-task-selection.cjs` 新增三条断言——画像无 `awardOnly`、idle state 不跳过、
`runTask` 实际发出 `['complete','award']` 且首包带 `publishId=9860 / value=1`；
原「其它 App 跳转任务仍跳过」的断言改用无画像 id `9990001` 承载，21/21 仍全过。

## 0.1.182 改动：整体移除施肥功能

用户要求不靠夸克施肥，因此把施肥能力整条链路删除，不再有任何主动施肥请求。

已删除：

- 手动「连续施肥 / 停止施肥」按钮、次数输入框、结果区（面板少了 2 个元素）。
- 主动 `POST /watering` 链路：`runWateringBody` / `stopWatering` / `runWatering`。
- 施肥配额本地状态 `WATER_EXHAUSTED_KEY`、施肥错误码表（`WATER_TIME_LIMIT_RE` 等）、`miniwuaHeaders`（仅施肥使用）。
- 面板上的「今日施肥次数」「本平台剩余」「最近施肥扣除」三行。

保留（重要，别误删）：

- 页面自身 `/watering` 响应的**只读镜像**：页面自己施肥后同步余额与进度，本模块绝不主动发请求。
- `manureHis` 流水里「施肥N次」的**只读统计**：仅写日志，用于了解跨平台用量，不驱动任何动作。

面板现在的顺序：状态 → 全自动 → 签到+礼包同一行 → 任务列表 → 自检 → 协议 → 一键 → 自动。施肥行删除后，原 `panel.children[7]` 起的元素整体前移 2。

## 0.1.181 改动：今日数据改用服务端流水

「今日获取肥料」原来靠本机台账估算，漏记广告/游戏/跨端奖励。0.1.181 起改读服务端 `GET /manureHis`。

接口事实（实测，务必按此处理）：

- 响应结构 `{success, code, data: [{createTime, detail, from, title}]}`，**`data` 本身是数组**。
- **必须显式传 `pageNum=0&pageSize=50`**。不带分页只回 1 条，会导致「今日获取肥料」显示 0。
- `detail` 是带符号字符串（`+1600` / `-3000`）；`title` 形如 `任务奖励` / `签到` / `明日肥料` / `施肥5次` / `其他`；`from` 为 `夸克农场` / `支付宝农场` 等。
- 流水**跨平台合并**：夸克页能看到支付宝施肥记录。
- 统计口径：今日获取肥料 = 当天（本地零点起）正数入账求和。
- 代码位置：`farm.js` 的 `readManureToday()` / `applyManure()`；`endpoint()` 白名单、`accept()` 的 `MANURE_PATH` 分支、`pullNow()` 的只读补拉。
- 注意 `accept()` 里已有 `const d = x.data`，manureHis 分支要判 `Array.isArray(d)`；`protocolOK()` 要求 data 是对象，**不能**用来判 manureHis 成功。
- 施肥页 `/routes/manure` 的请求由 `manure.js` 发出，`farm.js` 的日志钩子覆盖不到；查请求参数要改 `manure.js`。

## 已核对（2026-12-01）

- 21 个 `test-*.cjs` 全部通过（`test-water-limit.cjs` 随施肥功能一并删除）。
- APK 内 `assets/farm.js`、`welfare.js`、`manure.js` 与源码逐字节一致。
- Manifest 为 `0.1.182`；v2 验签通过；证书与 0.1.169 相同。
- APK SHA-256：`97d5c8eaa49800830c5cef8b4ab55312fc09da263b5d44d7a7488279c7feec28`。
- 装机后 `base.apk` SHA-256 读回一致；真机面板确认无施肥控件，流水统计正常（今日 37964 / 38 笔）。
