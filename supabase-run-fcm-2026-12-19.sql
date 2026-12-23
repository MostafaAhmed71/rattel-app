-- رفيق: إشعارات Push عبر Firebase (FCM) — قاعدة البيانات تبقى على Supabase
-- يُشغّل مرة واحدة في Supabase SQL Editor (idempotent، لا يحذف بيانات).
-- قبل أن يعمل الإرسال فعليًا يلزم سرّان يحفظهما مصطفى بنفسه (لا يُرسلان في الشات):
--   1) Edge Functions → Secrets:  FCM_SERVICE_ACCOUNT = JSON مفتاح حساب خدمة Firebase
--   2) Vault (SQL أدناه معلّق):   fcm_function_key = service_role key للمشروع
-- ونشر Edge Function باسم send-push من backend/supabase/functions/send-push/index.ts

-- 1) رموز أجهزة المستخدمين
CREATE TABLE IF NOT EXISTS public.device_tokens (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    platform   TEXT NOT NULL DEFAULT 'android',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON public.device_tokens(user_id);

ALTER TABLE public.device_tokens ENABLE ROW LEVEL SECURITY;

-- المستخدم يسجّل/يحدّث/يحذف رموز أجهزته فقط؛ القراءة للإرسال تتم بـservice_role داخل Edge Function
DROP POLICY IF EXISTS device_tokens_select ON public.device_tokens;
CREATE POLICY device_tokens_select ON public.device_tokens FOR SELECT TO authenticated
    USING (user_id = auth.uid());
DROP POLICY IF EXISTS device_tokens_insert ON public.device_tokens;
CREATE POLICY device_tokens_insert ON public.device_tokens FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS device_tokens_update ON public.device_tokens;
CREATE POLICY device_tokens_update ON public.device_tokens FOR UPDATE TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS device_tokens_delete ON public.device_tokens;
CREATE POLICY device_tokens_delete ON public.device_tokens FOR DELETE TO authenticated
    USING (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.device_tokens TO authenticated;

-- 2) عند إدراج إشعار جديد: استدعِ Edge Function send-push عبر pg_net
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.notify_push_on_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, vault, net
AS $$
DECLARE
    v_key text;
BEGIN
    SELECT decrypted_secret INTO v_key
      FROM vault.decrypted_secrets
     WHERE name = 'fcm_function_key'
     LIMIT 1;
    -- إن لم يُحفظ السر بعد، لا نعطّل إدراج الإشعار نفسه
    IF v_key IS NULL OR v_key = '' THEN
        RETURN NEW;
    END IF;
    PERFORM net.http_post(
        url := 'https://uesnyectlvwdxkdlrfdy.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_key
        ),
        body := jsonb_build_object('record', to_jsonb(NEW))
    );
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_push ON public.notifications;
CREATE TRIGGER trg_notify_push
    AFTER INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.notify_push_on_notification();

-- 3) خطوة مصطفى اليدوية (مرة واحدة، لا تُرسل القيمة في الشات):
--    احفظ service_role key للمشروع في Vault بتشغيل هذا السطر وحده بعد وضع القيمة:
-- SELECT vault.create_secret('<SERVICE_ROLE_KEY>', 'fcm_function_key');
--    (إن وُجد سر بنفس الاسم: SELECT vault.update_secret(id, '<SERVICE_ROLE_KEY>')
--     FROM vault.secrets WHERE name = 'fcm_function_key';)
