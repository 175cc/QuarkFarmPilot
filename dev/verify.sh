#!/bin/sh
# 改完先跑这个：语法 + 全部离线测试；加 --build 再出开发版 APK。
set -eu
cd "$(dirname "$0")"
node --check farm.js
node --check welfare.js
node --check manure.js
echo "语法检查通过"
n=0
for f in test-*.cjs; do
    if node "$f" >/tmp/qfp-test.$$ 2>&1; then
        n=$((n+1))
    else
        echo "FAIL $f"; tail -20 /tmp/qfp-test.$$
        rm -f /tmp/qfp-test.$$
        exit 1
    fi
done
rm -f /tmp/qfp-test.$$
echo "测试通过 $n/$n"
if [ "${1:-}" = "--build" ]; then
    sh build.sh
fi
