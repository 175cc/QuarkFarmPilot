# QuarkFarmPilot

本项目只做正向开发：以现有源码为准，不拆包、不反编译。安装包按整文件保存，校验用整文件 SHA-256。

## ⭐ 稳定版 0.2.0（回退锚点）

**后续开发版出现严重 bug 时，回到这一版。** 详见 `docs/稳定版0.2.0.md`。

- 版本 `0.2.0` / `versionCode 200`，tag `stable-0.2.0`（提交 `1c4cfee`）
- APK `dist/QuarkFarmPilot-0.2.0.apk`，SHA-256 `d7df2dc1e77c6d7c9bd824641613a3cffe70d1af58d090fd7359a4263ffe0abc`
- 一键回退（Android 侧 Shell，无需 git）：

  ```sh
  cd /sdcard/Download/Eta/QuarkFarmPilot
  sh dev/rollback-stable.sh              # 先看计划
  sh dev/rollback-stable.sh --apply      # 真的回退
  ```

  脚本会校验 SHA → 比对装机版本 → 安装 → 回读 `versionCode`/`base.apk` SHA → 重启夸克，
  任一步不符即报错停下。Linux 侧加 `--apply` 还会 `git checkout stable-0.2.0 -- dev/` 恢复源码。
- 真机验证：农场 `今日获取肥料 32371（37 笔）`；福利中心 `v0.5.62 · 签到已完成 · 金币 97770`，
  「单独签到」在已签到时置灰为「今日已签到」；福利注入延迟 2s。

## 当前装机版本

- **0.2.0（versionCode 200）** —— 即上面的稳定版，`dev/QuarkFarmPilot-0.2.0.apk`。
- 全部历史版本与校验值见 `dist/SHA256SUMS.txt`；逐版改动细节见 `dev/README.md` 的「改动」小节。
- 离线测试 21/21（`sh dev/verify.sh`）。

### 0.2.0 相比早期版本的关键变化

- **0.1.182 起不再提供任何施肥功能**：手动施肥按钮、输入框、主动 `POST /watering` 链路、
  施肥配额与错误码表全部删除；面板也不再显示今日施肥次数 / 本平台剩余 / 最近施肥扣除。
  仅保留两处只读：页面自身 `/watering` 响应的镜像、流水里「施肥N次」的统计（只写日志）。
- **0.1.181**：今日获取肥料改读服务端 `GET /manureHis`（必须带 `pageNum=0&pageSize=50`）。
- **0.1.183**：1794628「体验千问」改走通用两段式 `complete→award`，真机确认 `coin_1088×1088` 到账。
- **0.1.184**：单独签到改走任务列表的签到任务行流程（逐条 `runOneVideoTask`）。
- **0.1.185**：今日已签到时「单独签到」按钮置灰为「今日已签到」；福利注入延迟 4000ms → 2000ms。

## 更早版本

- 0.1.181：接入服务端流水（今日获取肥料改用 `manureHis`）。
- 0.1.180：从 `archive/旧开发版/` 拉起的可维护基线（tag `baseline-0.1.180`）。
- 0.1.169 / versionCode 170：`dist/历史版本/`，SHA-256 `4e00b85570d4feb5802f149d86139e2c21cba7f175cfea73ebe0167ccaf30cf4`。该版本**没有通知能力**（包内未声明任何权限）。
- 校验表 `dist/SHA256SUMS.txt`（路径相对 `dist/`）。

## 后续改动已整体封存

`0.1.170`～`0.1.174` 的安装包、源码与构建工具全部移到：

- `archive/后续改动-0.1.170至0.1.174/apk/`：0.1.170、0.1.171、0.1.172、0.1.173、0.1.174 的 APK 与本目录校验表。
- `archive/后续改动-0.1.170至0.1.174/release-源码/`：原 `release/` 的 Java、JS、发行脚本与说明。
- `archive/后续改动-0.1.170至0.1.174/构建/`：`build-pc.py`、`pack.py`、`Sign.java`、`JavascriptInterface.java`、`pc-build/`、`fixtures/` 与 5 个发行测试。

说明：0.1.169 当年的构建源码没有单独留存，仓库里只有更早的 `archive/旧开发版/`（0.1.167 一系）。因此无法用现有源码重建 0.1.169，也不能靠拆包还原。

## 开发线 dev/

- 当前版本 **0.1.182 / versionCode 182**；tag：`baseline-0.1.180`、`0.1.181`、`0.1.182`。
- 复用原签名 `quarkfarm.p12`（证书 `ED030C56…`，与 0.1.169 相同，可覆盖安装）。
- 构建：`sh dev/build.sh`（`/sdcard` 是 noexec，不能直接 `./build.sh`）；验证：`sh dev/verify.sh`。
- 细节见 `dev/README.md`。

## 完成通知

当前稳定版 0.2.0 仍由 AutoJs6 侧监听页面结果；开发线 0.2.1-dev 已新增模块通知生产端，构建及离线回归通过，尚未做真实账号端到端验证。

- 开发版 0.2.1-dev：农场/福利全自动各自正常结束后，由模块 `io.eta.quarkfarm` 发送「芭芭农场任务已完成」或「福利中心任务已完成」，正文为 `耗时：HH:MM:SS`；AutoJs 监听器已接受模块与 AutoJs 两种来源。
- 开发版 0.2.2-dev：正文追加当天累计数量，形如 `耗时：00:12:34，今日获得：1800肥料` / `…43210金币`。农场取 `/manureHis` 当天正数入账合计，福利取收尾后回读的面板金币数；取不到就不写这一段。
- `脚本/夸克完成通知/完成通知监听.js`：同时接受 `io.eta.quarkfarm` 与 `org.autojs.autojs6` 两种来源，标题与耗时格式校验不变。
- 手机实际目录 `/storage/emulated/0/脚本/夸克完成通知/`；项目副本 `autojs/夸克完成通知/`。

AutoJs 监听脚本继续保留，只读监听、不点击、不发业务请求；模块通知新实现的真实全自动端到端验证仍待执行。

## 以前的文件

- `archive/旧开发版/`：0.1.167 一系的旧源码、历史测试与 audit 记录。
- `docs/历史资料/`：旧 README、交接与问题记录。
- `docs/文件迁移表.tsv`：按原文件名查位置。
