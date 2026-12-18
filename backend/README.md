# رُتِّل — إعداد الخادم (الستاك المجاني)

صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم.

المعمارية: **Neon Postgres** (قاعدة البيانات، الخطة المجانية تسمح حتى 100 مشروع) +
**Clerk** (المصادقة) + **Cloudflare Workers** (الـAPI) + **R2** (التسميع الصوتي، لاحقًا) +
**Resend** (البريد، لاحقًا). لا أسرار حقيقية في هذا الملف؛ كل القيم placeholders تستبدلها بنفسك.

## ١) Neon — قاعدة البيانات

1. ادخل [console.neon.tech](https://console.neon.tech) وأنشئ حسابًا أو سجّل الدخول.
2. أنشئ مشروعًا جديدًا باسم `rattel` واختر أقرب منطقة (مثلًا AWS eu-central أو me-central إن توفرت).
3. من صفحة المشروع انسخ **Connection string**؛ شكله:
   `postgresql://<user>:<password>@<host>.neon.tech/<database>?sslmode=require`
   هذا هو `DATABASE_URL`. احفظه في مكان آمن ولا تضعه في الكود أو Git.
4. افتح **SQL Editor** داخل مشروع Neon، والصق محتوى [`db/schema.sql`](db/schema.sql) كاملًا وشغّله.
   ينشئ الجداول: users، invites، plans، wards، errors، rewards، notifications، adhkar_progress.
5. تأكد من ظهور الجداول في قسم **Tables**.

## ٢) Clerk — المصادقة

1. ادخل [dashboard.clerk.com](https://dashboard.clerk.com) وأنشئ تطبيقًا جديدًا باسم `رُتِّل`.
2. فعّل طرق الدخول التي تريدها (البريد وكلمة المرور تكفي للبداية).
3. من **API Keys** انسخ:
   - **Publishable key** (`pk_...`) — يستخدمه التطبيق، ليس سرًا.
   - **Secret key** (`sk_...`) — سر، لا يخرج من الخادم.
4. رابط JWKS للتحقق من الجلسات يكون على الصورة:
   `https://<clerk-frontend-api>/.well-known/jwks.json`
   حيث `<clerk-frontend-api>` هو نطاق تطبيقك في Clerk (يظهر في صفحة API Keys).
   هذا هو `CLERK_JWKS_URL`.

## ٣) Cloudflare Worker — الـAPI

1. ثبّت أداة النشر: `npm install -g wrangler` ثم `wrangler login`.
2. من مجلد `backend/api` أنشئ ملف `wrangler.toml`:

   ```toml
   name = "rattel-api"
   main = "worker.js"
   compatibility_date = "2026-12-18"
   ```

3. ضع الأسرار (ستُطلب منك القيم، لا تكتبها في أي ملف):

   ```bash
   wrangler secret put DATABASE_URL
   wrangler secret put CLERK_JWKS_URL
   wrangler secret put CLERK_SECRET_KEY
   ```

4. انشر: `wrangler deploy`
5. اختبر: افتح `https://rattel-api.<حسابك>.workers.dev/health`
   والمفروض أن يرجع: `{"ok":true,"app":"رُتِّل",...}`

## ٤) أول استخدام

1. سجّل الدخول من التطبيق عبر Clerk، ثم استدعِ `POST /me/sync` مع
   `Authorization: Bearer <session-token>` لتهيئة حسابك في قاعدة البيانات.
2. أول مدير منصة: عدّل دور حسابك يدويًا مرة واحدة من Neon SQL Editor:

   ```sql
   UPDATE users SET role = 'admin' WHERE email = '<بريدك>';
   ```

3. كمدير، أنشئ دعوة معلم عبر `POST /invites` بجسم `{"role":"teacher"}`،
   وأرسل الرمز للمعلم (يظهر مرة واحدة، صالح 7 أيام).
4. المعلم يستخدم الدعوة عبر `POST /invites/claim` بجسم `{"token":"<الرمز>"}`،
   ثم يدعو طلابه بنفس الطريقة بـ`{"role":"student"}`.

## النقاط المتاحة الآن

| النقطة | من يستخدمها | الوصف |
|---|---|---|
| `GET /health` | الكل | فحص سلامة الخادم |
| `POST /me/sync` | أي مسجل | تهيئة/مزامنة الحساب |
| `POST /invites` | مدير/معلم | إنشاء دعوة أحادية الاستخدام (7 أيام) |
| `POST /invites/claim` | حساب جديد | استخدام دعوة وتحديد الدور والمعلم |
| `GET /students` | معلم/مدير | قائمة الطلاب |
| `POST /plans` | معلم/مدير | إنشاء خطة لطالب مع توليد أورادها |
| `GET /plans?student_id=` | صاحب البيانات/معلمه/مدير | خطط طالب مع تقدمها |
| `GET /wards/today` | طالب/معلمه | الأوراد المستحقة اليوم |
| `POST /wards/:id/request` | طالب | طلب التسميع |
| `POST /wards/:id/approve` | معلم الطالب | اعتماد الإتقان وفتح التالي |
| `POST /wards/:id/repeat` | معلم الطالب | طلب الإعادة |
| `POST /errors` | معلم الطالب | تسجيل خطأ على موضعه |
| `POST /errors/:id/correct` | طالب | مراجعة الخطأ وتصحيحه |
| `POST /errors/:id/approve-correction` | معلم الطالب | اعتماد التصحيح |

قواعد مفروضة في الخادم: الورد مقفول حتى يفتحه المعلم، خطأ مفتوح يحجب الاعتماد،
مراجعة بعيدة مستحقة تحجب اعتماد أوراد الخطط الأخرى، والطالب لا يرى بيانات غيره.

## لاحقًا

- **R2**: تخزين التسميع الصوتي المرسَل (`wards.audio_key` جاهز في المخطط).
- **Resend**: بريد الدعوات والملخص الأسبوعي.
- إشعارات دفع FCM فوق جدول notifications الحالي.
