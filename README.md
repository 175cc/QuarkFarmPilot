# QuarkFarmPilot

本项目只做正向开发：以现有源码为准，不拆包、不反编译。安装包按整文件保存，校验用整文件 SHA-256。

## 稳定版 0.2.16

2026-12-13，`0.2.16-dev` 经离线回归、原签名构建与实机验证后转为稳定版；2026-12-18 补发 GitHub Release 与 gitee Release（含 APK 附件）。

| 组成 | 版本 |
| --- | --- |
| 模块 | 0.2.16 / versionCode 216 |
| 芭芭农场 | 0.1.169 |
| 福利中心 | 0.5.67 |

- 只修完成回执链路：删除 JS `visibilityState` 门禁与原生 `Session.foreground()` 门禁；农场哈希轮询每 5 秒补 `observe()`；`farm.js` 的 `complete()` 补返回值与日志；`manureHis` 补读加 8 秒超时；宿主通知加 `setOnlyAlertOnce(true)`；`scan miss` 判据由长度改为首字符。
- 24/24 离线套件 PASS（含 `test-notify-native` 173 条原生断言），原签名 v2 构建通过。
- 稳定 tag：`stable-0.2.16`（解引用 `d3a148d`）；APK：`releases/QuarkFarmPilot-0.2.16.apk`（238785 字节）。
- SHA-256：`7bae51fc91fa160ba5bbe4e3219711c81687cdf083a6c63d0578dff8f226149a`。
- 发布：GitHub [releases/tag/stable-0.2.16](https://github.com/175cc/QuarkFarmPilot/releases/tag/stable-0.2.16)、gitee [releases/tag/stable-0.2.16](https://gitee.com/z175cc/QuarkFarmPilot/releases/tag/stable-0.2.16)（release id 1476363，仓库已公开，附件可匿名直链下载）。
- 详细变更：`docs/稳定版0.2.16.md`、`docs/开发日志.md`。

## 历史稳定版 0.2.10

2026-12-06，`0.2.10-dev` 经离线回归、原签名构建和实机面板验证后转为稳定版。

| 组成 | 版本 |
| --- | --- |
| 模块 | 0.2.10 / versionCode 210 |
| 芭芭农场 | 0.1.169 |
| 福利中心 | 0.5.66 |

- 福利中心新增「回流宝箱」：`tomorrowCoin/claim` 协议领取，面板显示可领/已领，全自动增加 3/7 步；已领、发放中、需登录不重复提交。
- 宿主身份通知回退：Provider/Relay 交接失败时由 Hook 宿主进程发通知，不伪装模块包身份。
- 清理 2.0 之前旧版本与旧源码；构建工具链迁到 `dev/pc-build/`。
- 23/23 离线套件、93 场景福利签到、原生 173 断言、原签名 v2 构建通过。
- 稳定 tag：`stable-0.2.10`；APK：`releases/QuarkFarmPilot-0.2.10.apk`。
- SHA-256：`8a55ef6b8b918acbb35e0431547b308661dc94c5ddf1b94823d1dac5b63a409e`。
- 详细变更：`docs/开发日志.md`、`docs/稳定版0.2.10.md`、`dev/README.md`。

## 历史稳定版 0.2.4

2026-12-03，用户确认农场与福利中心完成通知均验证通过，将 0.2.3-dev 的已验证实现发布为稳定版。
本次仅更新图标、版本标记与发行资料，不改任务、通知权限、签到、施肥或账号保护逻辑。

| 组成 | 版本 |
| --- | --- |
| 模块 | 0.2.4 / versionCode 204 |
| 芭芭农场 | 0.1.168 |
| 福利中心 | 0.5.63 |

- APK：`dist/QuarkFarmPilot-0.2.4.apk`，校验值见 `dist/SHA256SUMS.txt`。
- 稳定 tag：`stable-0.2.4`；旧 tag `stable-0.2.0` 保留不动。
- 新图标取自用户提供的蓝色主体，裁去外围留白与角落标记，提供 48/72/96/144/192px 五密度资源。
- 通知由模块 `io.eta.quarkfarm` 发送；AutoJs6 仅监听，不再从页面推断并重复发送。
- 详细变更：`docs/开发日志.md`、`docs/稳定版0.2.4.md`、`dev/README.md`。

## 构建与验证

```sh
sh dev/verify.sh                 # 语法 + 全部离线测试
sh dev/verify.sh --build         # 继续构建原签名 APK
sh dev/rollback-stable.sh        # 查看稳定版回退计划
sh dev/rollback-stable.sh --apply
```

`/sdcard` 为 noexec，脚本使用 `sh` 调用。当前源码在 `dev/`，并非仍为开发版。
构建要求五密度图标全部存在，`resources.arsc` 不压缩并对齐；原证书缺失则直接失败，不生成替代签名。
图标原图、PNG 与 APK 保留本地，Git 仅跟踪生成源码、文本与校验表。

## 完成通知

- 农场、福利全自动分别正常收尾后发送「芭芭农场任务已完成」「福利中心任务已完成」。
- 正文：`耗时：HH:MM:SS，今日获得：<n>肥料|金币`；数值不可得时省略数量段。
- 农场数量来自当天 `manureHis` 正数入账；福利沿用收尾回读的面板金币。
- 等待签到视频、未确认奖励、手动停止、异常或账号变化等原有门禁保留。
- AutoJs6 运行脚本只放在手机目录 `/storage/emulated/0/脚本/`（完成通知脚本位于其 `夸克完成通知/` 子目录）；不在本仓库另存运行脚本副本。
- 0.2.3-dev 已由用户验证；0.2.4 仅图标和版本改动，具体构建/装机核验记录见稳定版文档。

## 业务范围

- 0.1.182 起不提供主动施肥功能；仅保留页面自身施肥响应镜像与流水统计，均只读。
- 今日肥料改用服务端 `GET /manureHis?pageNum=0&pageSize=50`，不用本机台账估算。
- 单独签到与签到分类共用任务入口；今日已签到时按钮置灰。
- 农场业务不改；福利签到仍遵循任务勾选、账号/日期/前台保护，已签到不重复提交；AutoJs6 完成通知监听脚本不变。

## 历史与资料

- 旧稳定版 `0.2.0` / versionCode 200，tag `stable-0.2.0`；历史说明 `docs/稳定版0.2.0.md`。
- 2.0 之前的源码、APK 和归档目录已清理；仅保留 0.2.0 及以后版本。
- 构建工具链与签名位于 `dev/pc-build/`。
- 各目录 `SHA256SUMS.txt` 记录本地二进制；原签名 p12 不入库。
- 旧交接资料：`docs/历史资料/`。
