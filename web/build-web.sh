#!/usr/bin/env bash
# بناء نسخة الويب من «رُتِّل» من نفس أصول التطبيق — لا نسخ يدوي يتعفن.
# المصدر الوحيد: app/src/main/assets (+ licenses/ + web/landing.html + web/shots/)
# الناتج: web/dist/ جاهز للنشر على أي استضافة ثابتة (انظر web/README.md).
set -euo pipefail
cd "$(dirname "$0")/.."
ASSETS="app/src/main/assets"
DIST="web/dist"

rm -rf "$DIST"
mkdir -p "$DIST/mushaf/pages" "$DIST/fonts" "$DIST/licenses" "$DIST/shots"

# نفس كود التطبيق حرفيًا: تسجيل دخول Supabase من config.js، والمصحف
# يسقط تلقائيًا لـXHR على mushaf/pages/NNN.json عند غياب جسر أندرويد،
# وخط حفص من @font-face النسبي fonts/UthmanicHafs_V22.ttf.
cp "$ASSETS/index.html" "$DIST/index.html"
cp "$ASSETS/config.js"  "$DIST/config.js"
cp "$ASSETS/fonts/UthmanicHafs_V22.ttf" "$DIST/fonts/"
cp "$ASSETS/mushaf/pages/"*.json "$DIST/mushaf/pages/"

# التراخيص ترافق الخط والبيانات أينما نُشرا
cp licenses/KFGQPC-HAFS-EULA.txt licenses/quran-qcf4-data-MIT.txt licenses/lucide-ISC.txt "$DIST/licenses/"

# الصفحة التعريفية ولقطاتها
cp web/landing.html "$DIST/landing.html"
cp web/shots/*.jpg "$DIST/shots/"

pages=$(ls "$DIST/mushaf/pages" | wc -l)
if [ "$pages" -ne 604 ]; then
  echo "خطأ: صفحات المصحف $pages وليست 604" >&2; exit 1
fi
cmp -s "$ASSETS/index.html" "$DIST/index.html" || { echo "خطأ: index.html غير مطابق" >&2; exit 1; }
echo "تم: $DIST — صفحات مصحف: $pages — الحجم: $(du -sh "$DIST" | cut -f1)"
echo "انشر محتوى $DIST على استضافة ثابتة HTTPS (التفاصيل في web/README.md)"
