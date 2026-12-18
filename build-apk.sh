#!/bin/bash
set -e
export JAVA_HOME=$HOME/workspace/android-tools/jdk-17.0.21.1+2
export PATH=$JAVA_HOME/bin:$PATH
BT=$HOME/workspace/android-tools/android-14
AJAR=$HOME/workspace/android-tools/android-34/android.jar
APP=$HOME/workspace/rattel-app/app/src/main
OUT=$HOME/workspace/rattel-app/build
rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/res"
# compile resources
find "$APP/res" -type f | while read f; do "$BT/aapt2" compile -o "$OUT/res" "$f"; done
# link
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$AJAR" --manifest "$APP/AndroidManifest.xml" -A "$APP/assets" "$OUT"/res/*.flat --auto-add-overlay
# compile java
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 17 -target 17 -cp "$AJAR" -d "$OUT/classes" $(find "$APP/java" -name '*.java')
# dex
"$BT/d8" --lib "$AJAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
# add dex
cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes.dex
# align + sign
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
if [ ! -f "$HOME/workspace/rattel-app/debug.keystore" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$HOME/workspace/rattel-app/debug.keystore" -storepass android -keypass android -alias rattel -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Rattel,O=Mostafa,C=SA"
fi
"$BT/apksigner" sign --ks "$HOME/workspace/rattel-app/debug.keystore" --ks-pass pass:android --key-pass pass:android --out "$HOME/workspace/your_files/rattel.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify "$HOME/workspace/your_files/rattel.apk" && echo SIGN_OK
ls -lh "$HOME/workspace/your_files/rattel.apk"
