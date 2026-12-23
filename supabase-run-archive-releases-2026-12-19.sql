-- رفيق 3.7.0: أرشفة حقيقية للحلقات + حاوية releases العامة لرابط تحديث دائم
-- آمن لإعادة التشغيل (idempotent). يُشغَّل مرة واحدة في Supabase SQL Editor.
ALTER TABLE public.halaqat ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_halaqat_archived ON public.halaqat(archived_at);
-- سياسة التحديث الحالية halaqat_update (المعلم صاحب الحلقة أو المدير) تغطي الأرشفة وإلغاءها.

-- حاوية عامة لملفات APK: قراءة للجميع، كتابة للمدير فقط.
INSERT INTO storage.buckets (id, name, public) VALUES ('releases', 'releases', TRUE)
ON CONFLICT (id) DO UPDATE SET public = TRUE;
DROP POLICY IF EXISTS releases_public_select ON storage.objects;
CREATE POLICY releases_public_select ON storage.objects FOR SELECT TO anon, authenticated
    USING (bucket_id = 'releases');
DROP POLICY IF EXISTS releases_admin_insert ON storage.objects;
CREATE POLICY releases_admin_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'releases' AND public.is_admin());
DROP POLICY IF EXISTS releases_admin_update ON storage.objects;
CREATE POLICY releases_admin_update ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'releases' AND public.is_admin())
    WITH CHECK (bucket_id = 'releases' AND public.is_admin());
DROP POLICY IF EXISTS releases_admin_delete ON storage.objects;
CREATE POLICY releases_admin_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'releases' AND public.is_admin());
NOTIFY pgrst, 'reload schema';
