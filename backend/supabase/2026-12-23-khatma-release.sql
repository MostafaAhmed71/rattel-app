-- رفيق: ترك جزء محجوز في الختمة الجماعية (2026-12-23)
-- يُشغَّل مرة واحدة بعد 2026-12-19-features.sql. تكراره آمن، ولا يحذف بيانات.
-- دونه لا يستطيع من حجز جزءًا بالخطأ أن يتركه لغيره.

CREATE OR REPLACE FUNCTION public.release_khatma_part(p_code TEXT, p_juz SMALLINT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
    SELECT id INTO v_id FROM public.khatmas WHERE code = upper(trim(p_code));
    IF v_id IS NULL THEN RAISE EXCEPTION 'رمز الختمة غير موجود'; END IF;
    UPDATE public.khatma_parts SET user_id = NULL
    WHERE khatma_id = v_id AND juz = p_juz AND user_id = auth.uid() AND done_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'لا يمكن ترك هذا الجزء'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.release_khatma_part(TEXT, SMALLINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_khatma_part(TEXT, SMALLINT) TO authenticated;
NOTIFY pgrst, 'reload schema';
