-- رفيق: صلاحية دالة send-push على رموز الأجهزة (2026-12-23)
-- الدالة تقرأ رموز أجهزة صاحب الإشعار، وتحذف الرمز الذي أبلغ Firebase أنه ميت.
-- service_role مفتاح الخادم وحده؛ لا تتغير صلاحيات المستخدمين ولا الزوار ولا أي بيانات.
-- تكراره آمن.
GRANT SELECT, DELETE ON public.device_tokens TO service_role;

-- للتأكد: المتوقع true, true, false
SELECT has_table_privilege('service_role', 'public.device_tokens', 'SELECT') AS service_reads,
       has_table_privilege('service_role', 'public.device_tokens', 'DELETE') AS service_deletes,
       has_table_privilege('anon', 'public.device_tokens', 'SELECT') AS anon_reads;
