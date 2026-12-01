# dev/：0.1.180 工作线

从 `archive/旧开发版/` 拉起来的新基线，用于在 0.1.169 之后继续开发。

## 基线说明

- 源码来源：`archive/旧开发版/`（文件内标注 0.1.167，但面板/协议实现与手机上的 0.1.169 一致）。
- 配套 `pack.py` 里原本硬编码 `versionCode 170` / `versionName 0.1.169`，说明这套工具链正是构建 0.1.169 的那一份。
- 因此本目录是 0.1.169 之后最接近的可维护源码；**不是**从安装包反推的代码。

## 版本

- 目标版本 `0.1.180` / `versionCode 180`（已在 `pack.py` 改好）。
- 不要复用 0.1.170～0.1.174 的版本号，那条线已封存在 `archive/后续改动-0.1.170至0.1.174/`。

## 工具链与签名

- 复用 `archive/后续改动-0.1.170至0.1.174/构建/pc-build/libs`：`android.jar`、`r8.jar`、`apksig.jar`、`api-102.jar`。
- 原签名 `pc-build/signing/quarkfarm.p12`，别名 `quarkfarm`，口令 `android`；证书 SHA-256 `ED030C56…B8BEF2`，与手机实装 0.1.169 同证书，可覆盖安装。
- 缺失私钥时 `build.sh` 直接失败，不会生成替代证书。

## 构建与测试

```sh
sh build.sh                      # /sdcard 挂载为 noexec，必须用 sh 调用
for f in test-*.cjs; do node "$f" || echo "FAIL $f"; done
```

- 构建流程：`node --check` 三个脚本 → javac(Entry) → d8 → pack.py（含 AXML 与 assets）→ apksig v1+v2 签名并验签。
- 产出：`QuarkFarmPilot-0.1.180.apk`。

## 已核对（2026-12-01）

- 21 个 `test-*.cjs` 全部通过。
- APK 内 `assets/farm.js`、`welfare.js`、`manure.js` 与源码逐字节一致。
- Manifest 含 `io.eta.quarkfarm` 与 `0.1.180`，不含 `0.1.169`。
- v2 验签通过；证书与 0.1.169 相同。
- APK SHA-256：`335ebea0ab13d5a30d7bbfacd08da44484c88e9fd1689b98840da728c13a7d9e`（本次构建）。
- **尚未安装到手机，也尚未做任何真机功能验证。**
