#!/bin/sh
# 一键回退到稳定版 0.2.4。
#
# 用途：后续开发版出现严重 bug 时，把手机上的模块换回已验证的 0.2.4。
#
# 用法（Android 侧 Shell 直接跑，不需要 git）：
#   sh dev/rollback-stable.sh              只看会做什么（默认 dry-run）
#   sh dev/rollback-stable.sh --apply      真的安装稳定版
#
# 用法（Linux 侧，能顺带恢复源码）：
#   sh dev/rollback-stable.sh --apply      安装 + git checkout 稳定版源码
#   sh dev/rollback-stable.sh --apply --keep-source   只装 APK，不动源码
#
# 约定：
#   STABLE_TAG      稳定版 tag
#   STABLE_APK      稳定版安装包（相对项目根）
#   STABLE_SHA256   稳定版整文件 SHA-256
set -eu
cd "$(dirname "$0")/.."

STABLE_TAG="stable-0.2.4"
STABLE_APK="dist/QuarkFarmPilot-0.2.4.apk"
STABLE_SHA256="ce7264630ffb926f7100297995096998c391a65ca477c943264b968a86d7fce8"
STABLE_CODE="204"
PKG="io.eta.quarkfarm"

APPLY=0
KEEP_SOURCE=0
for arg in "$@"; do
    case "$arg" in
        --apply) APPLY=1 ;;
        --keep-source) KEEP_SOURCE=1 ;;
        -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
        *) echo "未知参数：$arg（用 --help 看用法）" >&2; exit 2 ;;
    esac
done

say() { printf '%s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# ---------- 1. 校验稳定版安装包 ----------
[ -f "$STABLE_APK" ] || die "缺少稳定版安装包 $STABLE_APK"
ACTUAL=$(sha256sum "$STABLE_APK" | cut -d' ' -f1)
[ "$ACTUAL" = "$STABLE_SHA256" ] || die "$STABLE_APK 校验不符
  期望 $STABLE_SHA256
  实际 $ACTUAL"
say "稳定版安装包校验通过：$STABLE_APK"
say "  SHA-256 $STABLE_SHA256"

# ---------- 2. 环境能力 ----------
HAS_GIT=0
have git && [ -d .git ] && HAS_GIT=1
say "git 可用：$([ "$HAS_GIT" = 1 ] && echo 是 || echo 否（Android 侧无 git，源码恢复请到 Linux 侧跑）)"

if [ "$HAS_GIT" = 1 ]; then
    git rev-parse -q --verify "refs/tags/$STABLE_TAG" >/dev/null 2>&1 ||
        die "缺少 tag $STABLE_TAG"
    say "稳定版提交：$STABLE_TAG -> $(git rev-list -n 1 "$STABLE_TAG" | cut -c1-8)"
    DIRTY=$(git status --porcelain -- dev/ | wc -l | tr -d ' ')
    say "dev/ 未提交改动：$DIRTY 项"
fi

# ---------- 3. 当前装机版本 ----------
CUR_VER=$(dumpsys package "$PKG" 2>/dev/null | sed -n 's/.*versionName=\(.*\)/\1/p' | head -1)
CUR_CODE=$(dumpsys package "$PKG" 2>/dev/null | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -1)
say "当前装机：${CUR_VER:-未知}（versionCode ${CUR_CODE:-?}）"

if [ "$CUR_CODE" = "$STABLE_CODE" ]; then
    BASE=$(pm path "$PKG" | sed 's/package://')
    if [ -n "$BASE" ]; then
        cp "$BASE" /data/local/tmp/qfp-stable-cur.apk 2>/dev/null || true
        CUR_SHA=$(sha256sum /data/local/tmp/qfp-stable-cur.apk 2>/dev/null | cut -d' ' -f1 || true)
        if [ "$CUR_SHA" = "$STABLE_SHA256" ]; then
            say "装机已是稳定版 0.2.4 且 SHA 一致，无需回退。"
            [ "$KEEP_SOURCE" = 0 ] && [ "$HAS_GIT" = 1 ] && say "（如需同时恢复源码：git checkout $STABLE_TAG -- dev/）"
            exit 0
        fi
    fi
fi

# ---------- 4. dry-run ----------
if [ "$APPLY" = "0" ]; then
    say ""
    say "—— dry-run，以下是将要执行的动作（加 --apply 才真的做）——"
    say "1) 安装 $STABLE_APK（versionCode $STABLE_CODE）"
    if [ "$KEEP_SOURCE" = "1" ] || [ "$HAS_GIT" = 0 ]; then
        say "2) 跳过源码恢复"
    else
        say "2) git checkout $STABLE_TAG -- dev/ 恢复稳定版源码"
    fi
    say "3) 重启夸克使新模块生效"
    exit 0
fi

# ---------- 5. 源码恢复 ----------
if [ "$KEEP_SOURCE" = "1" ] || [ "$HAS_GIT" = 0 ]; then
    say "跳过源码恢复"
else
    if [ "$DIRTY" -gt 0 ]; then
        say "警告：dev/ 下有 $DIRTY 项未提交改动，将被 $STABLE_TAG 覆盖"
        say "       需要保留请 Ctrl-C，先 git stash 或 git commit"
        say "       5 秒后继续…"
        sleep 5
    fi
    git checkout "$STABLE_TAG" -- dev/
    say "源码已恢复到 $STABLE_TAG"
    if sh dev/verify.sh >/dev/null 2>&1; then
        say "恢复后自检：通过"
    else
        die "恢复后自检失败，请检查 dev/"
    fi
fi

# ---------- 6. 安装 ----------
say "安装 $STABLE_APK …"
TMP=/data/local/tmp/qfp-stable-0.2.4.apk
cp "$STABLE_APK" "$TMP"
INSTALLED=$(pm install -r -d "$TMP" 2>&1 | tail -1)
[ "$INSTALLED" = "Success" ] || die "安装失败：$INSTALLED"
say "安装成功"

# ---------- 7. 回读校验 ----------
NEW_VER=$(dumpsys package "$PKG" | sed -n 's/.*versionName=\(.*\)/\1/p' | head -1)
NEW_CODE=$(dumpsys package "$PKG" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -1)
say "已装版本：$NEW_VER（versionCode $NEW_CODE）"
[ "$NEW_CODE" = "$STABLE_CODE" ] || die "versionCode 不是 $STABLE_CODE，回退未生效"

BASE=$(pm path "$PKG" | sed 's/package://')
cp "$BASE" /data/local/tmp/qfp-stable-check.apk
BASE_SHA=$(sha256sum /data/local/tmp/qfp-stable-check.apk | cut -d' ' -f1)
[ "$BASE_SHA" = "$STABLE_SHA256" ] || die "装机 base.apk SHA 不符
  期望 $STABLE_SHA256
  实际 $BASE_SHA"
say "装机 base.apk SHA 与稳定版一致"

# ---------- 8. 重启宿主 ----------
am force-stop com.quark.browser
say "已重启夸克（下次打开页面加载 0.2.4 模块）"
say ""
say "回退完成：稳定版 0.2.4 已就位。"
