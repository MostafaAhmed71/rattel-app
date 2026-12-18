# رُتِّل — إعداد الخادم (Supabase)

صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم.

المعمارية: **Supabase** واحد لكل شيء — قاعدة بيانات Postgres + مصادقة (Auth) +
تخزين (Storage للتسميع الصوتي لاحقًا). الحماية بـ**Row Level Security** على كل
جدول: الطالب يرى بياناته فقط، المعلم يرى طلابه فقط، المدير يرى الكل. العمليات
الحساسة (دعوة، خطة، طلب تسميع، اعتماد/إعادة) دوال SQL ‏`security definer`
تفرض القواعد في قاعدة البيانات نفسها، لا في الواجهة.

> **تحذير أمان:** مفتاح `service_role` يتجاوز كل الحماية. لا يوضع في التطبيق،
> ولا في Git، ولا يُرسل في الشات أبدًا. التطبيق يستخدم `anon key` فقط، وهو
> مفتاح عام وآمن ما دامت RLS مفعّلة.

## ١) تشغيل المخطط

1. ادخل [supabase.com/dashboard](https://supabase.com/dashboard) وافتح مشروعك.
2. من القائمة الجانبية افتح **SQL Editor** ← **New query**.
3. الصق محتوى [`supabase/schema.sql`](supabase/schema.sql) كاملًا واضغط **Run**.
   ينشئ الجداول: profiles، invites، plans، wards، errors، rewards،
   notifications، adhkar_progress، مع السياسات والدوال. آمن لإعادة التشغيل.
4. تأكد من ظهور الجداول في **Table Editor** وعليها علامة RLS مفعّلة.

## ٢) المصادقة

1. افتح **Authentication ← Providers** وفعّل **Email**.
2. يُفضَّل إيقاف التسجيل المفتوح أو تركه مع الدعوات: الحساب وحده لا يكفي،
   فالملف الشخصي والدور يُنشآن فقط عبر دعوة صالحة (`claim_invite`).

## ٣) أول مدير (مرة واحدة)

1. أنشئ حسابك: **Authentication ← Users ← Add user** ببريدك وكلمة سر.
2. في **SQL Editor** شغّل (استبدل البريد والاسم):

   ```sql
   INSERT INTO public.profiles (id, role, name)
   SELECT id, 'admin', '<اسمك>' FROM auth.users WHERE email = '<بريدك>';
   ```

3. بعدها كل الدخول بالدعوات: المدير يدعو المعلمين، والمعلم يدعو طلابه.

## ٤) ربط التطبيق

1. من **Project Settings ← API** انسخ:
   - **Project URL** — مثل `https://<project-ref>.supabase.co`
   - **anon public key** — المفتاح العام.
2. ضعهما في `app/src/main/assets/config.js` بدل الـplaceholders:

   ```js
   window.RATTEL_CONFIG = {
     supabaseUrl: 'https://<project-ref>.supabase.co',
     supabaseAnonKey: '<anon-key>'
   };
   ```

3. لا تضع `service_role` هنا ولا في أي مكان في التطبيق أو المستودع.

## الدوال المتاحة (تُستدعى من التطبيق بـrpc)

| الدالة | من يستخدمها | الوصف |
|---|---|---|
| `create_invite(p_role)` | مدير/معلم | إنشاء دعوة أحادية الاستخدام (7 أيام)، يرجع الرمز مرة واحدة |
| `claim_invite(p_token, p_name)` | حساب جديد | استخدام الدعوة وإنشاء الملف الشخصي بالدور والمعلم |
| `create_plan_with_wards(...)` | معلم الطالب/مدير | إنشاء خطة وتوليد أورادها (أول ورد مفتوح والباقي مقفول) |
| `request_ward(p_ward_id, p_note)` | الطالب | طلب التسميع |
| `approve_ward(p_ward_id, p_note)` | معلم الطالب | اعتماد الإتقان وفتح التالي (يُحجب بخطأ مفتوح أو مراجعة بعيدة مستحقة) |
| `repeat_ward(p_ward_id, p_note)` | معلم الطالب | طلب الإعادة |
| `correct_error(p_error_id)` | الطالب | مراجعة الخطأ وتصحيحه |
| `approve_error_correction(p_error_id)` | معلم الطالب | اعتماد التصحيح |

القراءة العادية (خططي، أورادي، طلابي، إشعاراتي) تتم مباشرة من الجداول،
وRLS تحصر كل مستخدم في بياناته.

## لاحقًا

- **Storage**: حاوية خاصة للتسميع الصوتي المرسَل (`wards.audio_path` جاهز).
- إشعارات دفع FCM فوق جدول notifications الحالي.
- ملفات `backend/db/` و`backend/api/` بقايا تجربة Neon/Clerk/Cloudflare
  السابقة، لا تُستخدم مع Supabase.
