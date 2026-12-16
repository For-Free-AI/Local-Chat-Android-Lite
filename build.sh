#!/usr/bin/env bash
# Local Chat Android Lite —— 零第三方依赖手动构建脚本
# 用法: ./build.sh    产物: ./Chat_realease.apk
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SDK="${ANDROID_HOME:-/opt/android-sdk}"
BT="$SDK/build-tools/34.0.0"
PLAT="$SDK/platforms/android-34/android.jar"
BUILD="$ROOT/build"
KS="$BUILD/chat.keystore"
OUT="$ROOT/Chat_realease.apk"

for f in "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner" "$PLAT"; do
  [ -e "$f" ] || { echo "缺少 Android SDK 组件: $f（请设置 ANDROID_HOME）" >&2; exit 1; }
done
command -v javac >/dev/null || { echo "缺少 javac（需要 JDK 8+）" >&2; exit 1; }
command -v zip >/dev/null || { echo "缺少 zip" >&2; exit 1; }

rm -rf "$BUILD/classes" "$BUILD/dex"
mkdir -p "$BUILD/classes" "$BUILD/dex"

echo "[1/8] aapt2 编译资源"
"$BT/aapt2" compile --dir "$ROOT/res" -o "$BUILD/res.zip"

echo "[2/8] aapt2 link（含 assets）"
"$BT/aapt2" link -o "$BUILD/base.apk" -I "$PLAT" \
  --manifest "$ROOT/AndroidManifest.xml" -A "$ROOT/assets" \
  --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay "$BUILD/res.zip"

echo "[3/8] javac 编译 Java（--release 8）"
javac -Xlint:-options --release 8 -classpath "$PLAT" -d "$BUILD/classes" \
  "$ROOT/java/com/chat/app/MainActivity.java"

echo "[4/8] d8 生成 classes.dex"
"$BT/d8" --release --min-api 24 --lib "$PLAT" --output "$BUILD/dex" \
  "$BUILD/classes/com/chat/app/"*.class

echo "[5/8] 打包 DEX 进 APK"
cp "$BUILD/dex/classes.dex" "$BUILD/"
(cd "$BUILD" && zip -qj base.apk classes.dex)

echo "[6/8] 准备签名密钥（仅首次）"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -alias chat -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass chat2026 -keypass chat2026 \
    -dname "CN=Chat, OU=Local, O=Chat, C=CN" >/dev/null 2>&1
fi

echo "[7/8] zipalign 对齐 + apksigner 签名"
"$BT/zipalign" -f 4 "$BUILD/base.apk" "$BUILD/aligned.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:chat2026 --key-pass pass:chat2026 \
  --out "$OUT" "$BUILD/aligned.apk"

echo "[8/8] 校验"
"$BT/apksigner" verify "$OUT"
"$BT/aapt2" dump badging "$OUT" | head -1
echo "完成: $OUT ($(wc -c < "$OUT") bytes)"
