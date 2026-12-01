#!/bin/sh
set -eu
cd "$(dirname "$0")"
LIBS="${LIBS:-/workspace/wb/libs}"
API="${XPOSED_API:-../xhy-main/app/libs/api-102.jar}"
KEY="${SIGN_KEY:-/workspace/.quarkfarm-debug.p12}"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT HUP INT TERM
mkdir -p "$T/classes" "$T/dex" "$T/sign" "$T/stubs"
node --check farm.js
node --check welfare.js
javac -d "$T/stubs" JavascriptInterface.java
javac --release 11 -cp "$LIBS/android.jar:$API:$T/stubs" -d "$T/classes" Entry.java
java -cp "$LIBS/r8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$LIBS/android.jar" --classpath "$API" --output "$T/dex" $(find "$T/classes" -name '*.class')
python3 pack.py "$T/dex/classes.dex" "$T/unsigned.apk"
if [ ! -f "$KEY" ]; then
  (umask 077; keytool -genkeypair -keystore "$KEY" -storetype PKCS12 -storepass android -alias quarkfarm -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=QuarkFarm Local Debug')
fi
javac -cp "$LIBS/apksig.jar" -d "$T/sign" Sign.java
java -cp "$LIBS/apksig.jar:$T/sign" Sign "$KEY" "$T/unsigned.apk" "$T/QuarkFarmPilot-0.1.166.apk"
cp "$T/QuarkFarmPilot-0.1.166.apk" .
unzip -t QuarkFarmPilot-0.1.166.apk
