# dev/：0.1.182 工作线

从 `archive/旧开发版/` 拉起的基线（0.1.180），已推进到 0.1.182。

## 基线说明

- 源码来源：`archive/旧开发版/`（文件内标注 0.1.167，但面板/协议实现与手机上的 0.1.169 一致）。
- 配套 `pack.py` 里原本硬编码 `versionCode 170` / `versionName 0.1.169`，说明这套工具链正是构建 0.1.169 的那一份。
- 因此本目录是 0.1.169 之后最接近的可维护源码；**不是**从安装包反推的代码。

## 版本

- 当前 `0.1.183` / `versionCode 183`（1794628 改走通用两段式）。
- 0.1.180 是基线（tag `baseline-0.1.180`）；0.1.181 接入服务端流水；0.1.182 移除施肥功能；0.1.183 修 1794628 画像。
- 不要复用 0.1.170～0.1.174 的版本号，那条线已封存在 `archive/后续改动-0.1.170至0.1.174/`。

## 工具链与签名

- 复用 `archive/后续改动-0.1.170至0.1.174/构建/pc-build/libs`：`android.jar`、`r8.jar`、`apksig.jar`、`api-102.jar`。
- 原签名 `pc-build/signing/quarkfarm.p12`，别名 `quarkfarm`，口令 `android`；证书 SHA-256 `ED030C56…B8BEF2`，与手机实装同证书，可覆盖安装。
- 缺失私钥时 `build.sh` 直接失败，不会生成替代证书。

## 构建与测试

```sh
sh verify.sh                     # 语法 + 21 项离线测试
sh verify.sh --build             # 再出 APK
sh build.sh                      # /sdcard 挂载为 noexec，必须用 sh 调用
```

- 构建流程：`node --check` 三个脚本 → javac(Entry) → d8 → pack.py（含 AXML 与 assets）→ apksig v1+v2 签名并验签。
- 产出：`QuarkFarmPilot-0.1.183.apk`。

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
