# 从这里开始：QuarkFarmPilot 0.1.166（versionCode 167）

一句话：LSPosed 模块，注入夸克浏览器的芭芭农场页与福利中心页，提供面板 + 协议自动化。
宿主 `com.quark.browser`；模块 `io.eta.quarkfarm`；两个脚本 `farm.js`（农场）、`welfare.js`（福利中心 v0.5.59）。

## 1. 换电脑后 5 步

1. 整个目录拷走（**必须带 `pc-build/`**，签名 `pc-build/signing/quarkfarm.p12` 在里面，丢了只能换签名，覆盖安装会失败）。
2. 装 JDK 17+、Node 18+、Python 3.9+；`JAVA_HOME` 指到 JDK，别让旧 JDK 抢先。
3. 只跑离线回归（不编译）：
   ```sh
   python3 build-pc.py --test-only
   ```
4. 全链构建（编译 + D8 + 打包 + 原证书 v2 签名 + 校验）：
   ```sh
   python3 build-pc.py --test
   ```
   产物：`dist/QuarkFarmPilot-0.1.166.apk`。
5. 装机：`pm install -r -d <apk>`。**APK 放在 `/storage/...` 会因 fuse 权限装不上**（system_server 读不到），先
   `cp xxx.apk /data/local/tmp/ && pm install -r -d /data/local/tmp/xxx.apk`。
   装完必须**彻底结束夸克进程**再打开农场，否则宿主还拿旧脚本（`Entry.java` 在 `onPackageReady` 只 `loadScript` 一次）。

## 2. 本机已跑通、可核查的事实

- 构建链（本机 Debian chroot，根目录跑）：`node --check farm.js` → `javac --release 11` → D8 → `pack.py` → `Sign`（原 key）→ `ApkVerifier` v2 通过 → `unzip -t` 全 OK。
- 产物：`dist/QuarkFarmPilot-0.1.166.apk` 107183 B，`sha256 269c6791ee0faa6d33c7510f81073e20a9f6f70cb89e589dbc5a8d810562d355`；包内 `assets/farm.js` 166264 B `sha256 02c4eb14d18b0123f14395e8cacf8021fbe808e620114544f95fd235595f33b7`，与源码逐字节一致（版本标签已改 v0.1.166）。
- 安装：`2026-11-28 23:42` 覆盖安装成功，`dumpsys` 读回 `versionCode 167 / versionName 0.1.166`。
- 上一版 APK 留在 `dist/QuarkFarmPilot-0.1.166.apk.bak`（`sha256 9eb935ac…`），源码上一版在 `farm.js.bak`（`sha256 e827ca3e…`），各一份，不累积。

## 3. 测试已全绿（2026-11-30 修复 6 套历史红）

历史 6 套红测试全部修复，`python3 build-pc.py --test-only` 全绿（18 套）：

| 套件 | 原首个失败 → 修复 |
|---|---|
| `test-protocol` | 8 !== 5 → mount 补拉 3 GET + 协议 5 请求，改为按增量断言 |
| `test-finalize` | 1 !== 0 → 补拉请求排空 + home 计数偏移 + panel 默认展开 |
| `test-water-limit` | 3 !== 2 → home 计数 +1（mount 补拉） |
| `test-entry-auto` | false !== true → panel 默认展开（hidden=false） |
| `test-tomorrow-ui` | 3 !== 1 → 补拉 /home 计数 + 版本标签断言改 v0.1.166 |
| `test-write-guard` | 31 组中 3 组 → native 场景先 flush 排空 credentialPromise |

## 4. 这次改了什么（今日奖励明细）

- 存储：`qfp_gain_v1` 从 `{day,uid,total}` 扩成 `{day,uid,total,items[{t,s,a}]}`，最多 40 条；旧数据照读，金额不丢，明细显示「暂无」。
- 面板：`draw()` 在「今日获取肥料」下一行输出 `本机入账明细（最近 N 条）：` + `· HH:MM 来源 +N`，取最近 5 条。
- 入账点补来源：协议签到 `签到`；单任务/全自动 `任务:<任务名>`；`施肥礼包`；`明日礼包`。
- 日志：每笔 `[gain] +N 来源 · 今日合计 M`。
- 测试：新增 `test-gain-detail.cjs`（时间/来源/数量、重复点击不重复记、旧结构迁移）；`test-pull.cjs` 相邻行断言同步。
- 版本标签：面板 `entryModeBtn` 的 `· v0.1.77` 改为 `· v0.1.166`（历史遗留，与 pack.py 版本对齐），`test-tomorrow-ui` 的版本断言同步。

## 5. 踩过的坑（省时间）

- `cat 大文件 > 目标` 在 sdcard 上可能先截断再失败 → 目标变 0 字节。可靠写法：`cat src > dst.tmp && mv dst.tmp dst`，写完 `sha256sum` 回读。
- Linux 侧直接 `python3` 写 `/storage/...` 偶发静默丢写 → 先写 `/workspace`（= `/data/local/tmp/eta`），再 Android 侧 `cat`。
- `edit_file` 改 `farm.js` 偶发假 `NOT_UTF8_TEXT` → 改用 python 替换 + 断言旧串唯一。
- `build.sh` 带 BOM，`sh build.sh` 会报 shebang → `sed '1s/^\xEF\xBB\xBF//'` 后再跑。
- `ProxyPin` 里夸克页面流量常常不在（VPN 隧道/WebView 直连），抓不到就用模块日志 `[gain]/[water]/[gift]/[proto]`。

## 6. 文件地图

```
START_HERE.md            本文件（先看这个）
README.md                功能速览 + 版本历史
HANDOVER.md              详细交接：接口、错误码、凭证链路、DOM 索引、待办
PC开发交接.md             PC 迁移与构建命令
RELIABILITY.md           0.1.77 的写请求可靠性设计
BUG_REPORT.md            缺陷与修复记录
项目总结.md              农场+福利中心+砸金蛋总览、AutoJs 配套
WEBVIEW_POLLING_PLAN.md  旧 WebView 轮询方案（未实施）
farm.js / welfare.js     两个注入脚本（唯一业务代码）
Entry.java               Xposed 入口、X5 hook、注入路由、hash 轮询
pack.py                  手写 AXML/ARSC + 打包（版本号唯一处：第 115 行）
build.sh / build-pc.py   手机端 / PC 端构建
test-*.cjs               18 套离线 WebView fixture 回归
fixtures/                真包裁剪后的业务字段
audit/                   离线审计探针
pc-build/                依赖 JAR + 原签名（勿外传）
autojs/                  AutoJs 辅助脚本（调起/等待完成/唤醒解锁/息屏）
dist/                    已验证 APK、上一版备份、本交接 ZIP
```
