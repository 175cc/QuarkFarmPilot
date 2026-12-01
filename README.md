# QuarkFarmPilot

本项目只做正向开发：以现有源码为准，不拆包、不反编译。安装包按整文件保存，校验用整文件 SHA-256。

## 当前使用版本

- 手机实装：`dist/历史版本/QuarkFarmPilot-0.1.169.apk`（versionCode 170），SHA-256 `4e00b85570d4feb5802f149d86139e2c21cba7f175cfea73ebe0167ccaf30cf4`。
- 该版本**没有通知能力**：包内未声明任何权限（含 POST_NOTIFICATIONS），无法自己发通知。
- 更早版本：`dist/历史版本/`；校验表 `dist/SHA256SUMS.txt`（路径相对 `dist/`）。

## 后续改动已整体封存

`0.1.170`～`0.1.174` 的安装包、源码与构建工具全部移到：

- `archive/后续改动-0.1.170至0.1.174/apk/`：0.1.170、0.1.171、0.1.172、0.1.173、0.1.174 的 APK 与本目录校验表。
- `archive/后续改动-0.1.170至0.1.174/release-源码/`：原 `release/` 的 Java、JS、发行脚本与说明。
- `archive/后续改动-0.1.170至0.1.174/构建/`：`build-pc.py`、`pack.py`、`Sign.java`、`JavascriptInterface.java`、`pc-build/`、`fixtures/` 与 5 个发行测试。

说明：0.1.169 当年的构建源码没有单独留存，仓库里只有更早的 `archive/旧开发版/`（0.1.167 一系）。因此当前无法用现有源码重建 0.1.169，也不能靠拆包还原。

## 开发线（当前维护中）

- `dev/`：从 `archive/旧开发版/` 拉起的新基线，版本 **0.1.180 / versionCode 180**，配 `pack.py` 与 `build.sh`，复用原签名 `quarkfarm.p12`（证书 `ED030C56…`，与 0.1.169 相同，可覆盖安装）。
- 已验证：21 个旧测试全过、三个 assets 与源码逐字节一致、Manifest 为 0.1.180、v2 验签通过；产物 `dev/QuarkFarmPilot-0.1.180.apk`。
- 尚未安装、未做真机功能验证。细节见 `dev/README.md`。构建用 `sh build.sh`（`/sdcard` 是 noexec，不能直接 `./build.sh`）。

## 完成通知

0.1.169 自己不产通知，改由 AutoJs6 侧脚本产生，无需改动或重装模块：

- `脚本/夸克完成通知/全自动完成通知.js`：只读监听面板文字，检测到「全自动结束」时按 `耗时：HH:MM:SS` 发通知；标题仍是「芭芭农场任务已完成」「福利中心任务已完成」，通知源为 `org.autojs.autojs6`。传参 `{流程:'farm'}` 或 `{流程:'welfare'}`。
- `脚本/夸克完成通知/完成通知监听.js`：现在同时接受 `io.eta.quarkfarm` 与 `org.autojs.autojs6` 两种来源，标题与耗时格式校验不变。
- 手机实际目录 `/storage/emulated/0/脚本/夸克完成通知/`；项目副本 `autojs/夸克完成通知/`。

以上脚本只读页面文字、自己发通知，不点击、不发请求；尚未做过一次真实全自动运行的端到端验证。

## 以前的文件

- `archive/旧开发版/`：0.1.167 一系的旧源码、历史测试与 audit 记录。
- `docs/历史资料/`：旧 README、交接与问题记录。
- `docs/文件迁移表.tsv`：按原文件名查位置。
