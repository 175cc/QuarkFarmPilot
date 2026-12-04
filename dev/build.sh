#!/bin/sh
# 0.1.180 工作线构建脚本（基于旧开发版源码 + 原签名）
# 依赖复用 archive/后续改动-0.1.170至0.1.174/构建/pc-build 里的 android.jar / r8 / apksig。
set -eu
cd "$(dirname "$0")"
TOOL=$(cd .. && pwd)/archive/后续改动-0.1.170至0.1.174/构建
LIBS="${LIBS:-$TOOL/pc-build/libs}"
API="${XPOSED_API:-$LIBS/api-102.jar}"
KEY="${SIGN_KEY:-$TOOL/pc-build/signing/quarkfarm.p12}"
OUT="${OUT:-QuarkFarmPilot-0.2.7-dev.apk}"
[ -f "$KEY" ] || { echo "缺少原签名 $KEY；不使用替代证书" >&2; exit 1; }
[ -f "$LIBS/android.jar" ] || { echo "缺少 $LIBS/android.jar" >&2; exit 1; }
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT HUP INT TERM
mkdir -p "$T/classes" "$T/dex" "$T/sign" "$T/stubs"
node --check farm.js
node --check welfare.js
node --check manure.js
javac -d "$T/stubs" JavascriptInterface.java
LIBS="$LIBS" XPOSED_API="$API" node test-notify-native.cjs
javac --release 11 -encoding UTF-8 -cp "$LIBS/android.jar:$API:$T/stubs" -d "$T/classes" Entry.java DoneProvider.java DoneTransport.java
java -cp "$LIBS/r8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$LIBS/android.jar" --classpath "$API" --output "$T/dex" $(find "$T/classes" -name '*.class')
python3 pack.py "$T/dex/classes.dex" "$T/unsigned.apk"
javac -cp "$LIBS/apksig.jar" -d "$T/sign" Sign.java
java -cp "$LIBS/apksig.jar:$T/sign" Sign "$KEY" "$T/unsigned.apk" "$T/$OUT"
cp "$T/$OUT" .
test -s "$OUT" && echo "BUILD OK $OUT"
