#!/bin/bash
set -e
# يبني من مجلده نفسه أينما كان (clone جديد أو غيره)
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="${ANDROID_TOOLS:-$HOME/workspace/android-tools}"
export JAVA_HOME="${JAVA_HOME:-$TOOLS/jdk-17.0.21.1+2}"
export PATH=$JAVA_HOME/bin:$PATH
BT=$TOOLS/android-14
AJAR=$TOOLS/android-34/android.jar
APP=$ROOT/app/src/main
LIBS=$ROOT/app/libs
OUT=$ROOT/build
KEYSTORE=$ROOT/debug.keystore
APK_OUT="${APK_OUT:-$ROOT/rafiq.apk}"
# مفتاح التوقيع هو نفسه لكل النسخ؛ غيابه خطأ قاتل — لا يُنشأ مفتاح جديد أبدًا
if [ ! -f "$KEYSTORE" ]; then
  echo "ERROR: debug.keystore غير موجود في $ROOT — ضعه يدويًا قبل البناء. لن يُنشأ مفتاح جديد." >&2
  exit 1
fi
rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/res" "$OUT/libs" "$OUT/gen"

# فك مكتبات Firebase (AAR/JAR في app/libs) — البناء يدوي بلا Gradle
EXTRA_PACKAGES=""
LIB_JARS=""
for f in "$LIBS"/*; do
  name=$(basename "$f" | sed 's/\.[^.]*$//')
  mkdir -p "$OUT/libs/$name"
  case "$f" in
    *.aar) (cd "$OUT/libs/$name" && unzip -q -o "$f") ;;
    *.jar) cp "$f" "$OUT/libs/$name/classes.jar" ;;
  esac
  if [ -f "$OUT/libs/$name/classes.jar" ]; then LIB_JARS="$LIB_JARS $OUT/libs/$name/classes.jar"; fi
  # مكتبات داخلية داخل AAR إن وجدت
  for inner in "$OUT/libs/$name"/libs/*.jar; do
    [ -f "$inner" ] && LIB_JARS="$LIB_JARS $inner"
  done
  if [ -f "$OUT/libs/$name/AndroidManifest.xml" ]; then
    pkg=$(grep -o 'package="[^"]*"' "$OUT/libs/$name/AndroidManifest.xml" | head -1 | sed 's/package="//;s/"//')
    if [ -n "$pkg" ]; then
      case ":$EXTRA_PACKAGES:" in *":$pkg:"*) ;; *) EXTRA_PACKAGES="${EXTRA_PACKAGES:+$EXTRA_PACKAGES:}$pkg" ;; esac
    fi
  fi
done

# compile resources (التطبيق + المكتبات) — zip لكل مصدر حتى لا تتصادم أسماء values
"$BT/aapt2" compile --dir "$APP/res" -o "$OUT/res/app.zip"
RES_ZIPS="$OUT/res/app.zip"
for d in "$OUT/libs"/*; do
  [ -d "$d/res" ] || continue
  z="$OUT/res/$(basename "$d").zip"
  if "$BT/aapt2" compile --dir "$d/res" -o "$z" 2>/dev/null; then RES_ZIPS="$RES_ZIPS $z"; fi
done
# link + توليد R.java لحزم المكتبات
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$AJAR" --manifest "$APP/AndroidManifest.xml" -A "$APP/assets" \
  --extra-packages "$EXTRA_PACKAGES" --java "$OUT/gen" $RES_ZIPS --auto-add-overlay
# compile java
CP="$AJAR$(echo "$LIB_JARS" | tr ' ' ':')"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 17 -target 17 -cp "$CP" -d "$OUT/classes" \
  $(find "$APP/java" -name '*.java') $(find "$OUT/gen" -name '*.java')
# dex (كودنا + كل مكتبات Firebase)
"$BT/d8" --lib "$AJAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class') $LIB_JARS
# add dex (قد تكون أكثر من classes.dex)
cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes*.dex
# مكتبات sherpa-onnx النيتف (التعرف القرآني أوفلاين) — arm64 + v7 فقط
if [ -d "$APP/jniLibs" ]; then
  (cd "$APP" && zip -q -r "$OUT/unsigned.apk" jniLibs -x "*.md")
  # zip يضعها تحت jniLibs/ وأندرويد يقرأ lib/<abi>/ — نعيد التسمية داخل الأرشيف
  python3 - "$OUT/unsigned.apk" <<'PYEOF'
import sys, zipfile, shutil, os
apk = sys.argv[1]
tmp = apk + ".tmp"
with zipfile.ZipFile(apk) as zin, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        name = item.filename
        if name.startswith("jniLibs/"):
            name = "lib/" + name[len("jniLibs/"):]
        # حافظ على نوع ضغط كل عنصر كما أنتجه aapt2/zip: resources.arsc
        # وassets/voices/*.mp3 لازم STORED — الأول رفض تثبيت (1.1.4)،
        # والثاني openFd يرفضه مضغوطًا فتظهر نافذة الأذكار بلا صوت
        # (شكوى 2026-12-20). إعادة الضغط الشاملة كانت السبب في الحالتين.
        info = zipfile.ZipInfo(name, date_time=item.date_time)
        info.compress_type = item.compress_type
        info.external_attr = item.external_attr
        zout.writestr(info, zin.read(item.filename))
shutil.move(tmp, apk)
PYEOF
fi
# align + sign
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android --out "$APK_OUT" "$OUT/aligned.apk"
"$BT/apksigner" verify "$APK_OUT" && echo SIGN_OK
# حارس: resources.arsc مضغوط = رفض تثبيت على أندرويد ١١+، أوقف البناء
python3 - "$APK_OUT" <<'PYEOF'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
i = z.getinfo("resources.arsc")
assert i.compress_type == zipfile.ZIP_STORED, "resources.arsc compressed: install will fail"
voices = [n for n in z.infolist() if n.filename.startswith("assets/voices/")]
assert voices and all(n.compress_type == zipfile.ZIP_STORED for n in voices), \
    "voices compressed: openFd fails, dhikr overlay silent"
print("RESOURCES_ARSC_STORED_OK VOICES_STORED_OK", len(voices))
PYEOF
ls -lh "$APK_OUT"
