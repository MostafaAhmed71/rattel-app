-- رفيق: SQL الميزات الجديدة (2026-12-19) — مُجهَّز ولم يُنفَّذ بعد.
-- يُشغَّل مرة واحدة في Supabase SQL Editor عندما يأمر مصطفى (idempotent، لا حذف بيانات).
-- تحذير: لا تُشغِّل schema.sql كاملًا أبدًا — فيه كتلة «خطأ مفتوح يحجب الاعتماد»
-- القديمة التي أُلغيت بتنفيذ supabase-run-rafiq-final-2026-12-19.sql.
-- يعتمد على: profiles + is_admin() + touch_updated_at() من schema.sql،
-- وجدول halaqat ودالتي is_halaqa_member()/is_halaqa_teacher() من ملف
-- الانضمام/الحلقات المنفَّذ 2026-12-19.
--
-- ما يغطيه (كان محليًا فقط في localStorage ويضيع بتغيير الجهاز/حذف التطبيق):
--   1) user_progress : مزامنة تقدم المستخدم (نشاط/نجوم، تحدي فجر، تحدي أذكار،
--      ختمة رمضان، نقاط الآية المفقودة، نجوم الأطفال، علامات المصحف، خطة فردية، إعدادات).
--   2) battles       : معركة حفظ حقيقية بين صديقين برمز (كانت محلية بلا طرف آخر).
--   3) khatmas       : ختمة جماعية حقيقية مقسمة الأجزاء (كانت محلية بلا مشاركة فعلية).
--   4) group_session_log : سجل حضور الحفظ الجماعي المباشر (لإحصائية المعلم الحقيقية).
--   5) حاوية my-voice الخاصة: صوت المستخدم في الأذكار (كان dataURL في localStorage
--      معرّضًا لحد الحجم والضياع).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ===========================================================================
-- 1) تقدم المستخدم المتزامن (مفتاح/قيمة JSON لكل مستخدم)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.user_progress (
    user_id    UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    data       JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.user_progress ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_progress_own ON public.user_progress;
CREATE POLICY user_progress_own ON public.user_progress FOR ALL TO authenticated
    USING (user_id = auth.uid() OR public.is_admin())
    WITH CHECK (user_id = auth.uid());
DROP TRIGGER IF EXISTS trg_user_progress_touch ON public.user_progress;
CREATE TRIGGER trg_user_progress_touch BEFORE UPDATE ON public.user_progress
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ===========================================================================
-- 2) معركة الحفظ بين صديقين
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.battles (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code             TEXT NOT NULL UNIQUE,
    creator_id       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    opponent_id      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    creator_done_at  TIMESTAMPTZ,
    opponent_done_at TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (opponent_id IS NULL OR opponent_id <> creator_id)
);
ALTER TABLE public.battles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS battles_participants ON public.battles;
CREATE POLICY battles_participants ON public.battles FOR SELECT TO authenticated
    USING (creator_id = auth.uid() OR opponent_id = auth.uid() OR public.is_admin());
-- الإنشاء/الانضمام/الإتمام عبر الدوال فقط (لا كتابة مباشرة).

CREATE OR REPLACE FUNCTION public.create_battle()
RETURNS public.battles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.battles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يلزم تسجيل الدخول'; END IF;
    INSERT INTO public.battles (code, creator_id)
    VALUES (upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)), auth.uid())
    RETURNING * INTO v;
    RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.join_battle(p_code TEXT)
RETURNS public.battles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.battles%ROWTYPE;
BEGIN
    SELECT * INTO v FROM public.battles WHERE code = upper(trim(p_code)) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'رمز التحدي غير موجود'; END IF;
    IF v.creator_id = auth.uid() THEN RETURN v; END IF;
    IF v.opponent_id IS NOT NULL AND v.opponent_id <> auth.uid() THEN
        RAISE EXCEPTION 'التحدي مكتمل بطرفين';
    END IF;
    UPDATE public.battles SET opponent_id = auth.uid() WHERE id = v.id RETURNING * INTO v;
    RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.finish_battle(p_code TEXT)
RETURNS public.battles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.battles%ROWTYPE;
BEGIN
    SELECT * INTO v FROM public.battles WHERE code = upper(trim(p_code)) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'رمز التحدي غير موجود'; END IF;
    IF v.creator_id = auth.uid() THEN
        UPDATE public.battles SET creator_done_at = COALESCE(creator_done_at, now())
        WHERE id = v.id RETURNING * INTO v;
    ELSIF v.opponent_id = auth.uid() THEN
        UPDATE public.battles SET opponent_done_at = COALESCE(opponent_done_at, now())
        WHERE id = v.id RETURNING * INTO v;
    ELSE
        RAISE EXCEPTION 'لست طرفًا في هذا التحدي';
    END IF;
    RETURN v;
END $$;

-- ===========================================================================
-- 3) الختمة الجماعية الحقيقية
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.khatmas (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code       TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL DEFAULT 'ختمتنا',
    creator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.khatma_parts (
    khatma_id UUID NOT NULL REFERENCES public.khatmas(id) ON DELETE CASCADE,
    juz       SMALLINT NOT NULL CHECK (juz BETWEEN 1 AND 30),
    user_id   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    done_at   TIMESTAMPTZ,
    PRIMARY KEY (khatma_id, juz)
);
ALTER TABLE public.khatmas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.khatma_parts ENABLE ROW LEVEL SECURITY;
-- فحص العضوية في دالة SECURITY DEFINER لا داخل السياسات: لو قرأت سياسة كل جدول
-- الجدول الآخر لفشلت كل قراءة بخطأ infinite recursion detected in policy.
CREATE OR REPLACE FUNCTION public.can_read_khatma(p_khatma_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.khatmas k
                   WHERE k.id = p_khatma_id AND k.creator_id = auth.uid())
        OR EXISTS (SELECT 1 FROM public.khatma_parts p
                   WHERE p.khatma_id = p_khatma_id AND p.user_id = auth.uid());
$$;
DROP POLICY IF EXISTS khatmas_read ON public.khatmas;
CREATE POLICY khatmas_read ON public.khatmas FOR SELECT TO authenticated
    USING (public.is_admin() OR public.can_read_khatma(id));
DROP POLICY IF EXISTS khatma_parts_read ON public.khatma_parts;
CREATE POLICY khatma_parts_read ON public.khatma_parts FOR SELECT TO authenticated
    USING (public.is_admin() OR public.can_read_khatma(khatma_id));
-- الحجز/الإتمام عبر الدوال فقط حتى لا يأخذ أحد جزء غيره.

CREATE OR REPLACE FUNCTION public.create_khatma(p_name TEXT DEFAULT 'ختمتنا')
RETURNS public.khatmas
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.khatmas%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يلزم تسجيل الدخول'; END IF;
    INSERT INTO public.khatmas (code, name, creator_id)
    VALUES (upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
            COALESCE(NULLIF(trim(p_name), ''), 'ختمتنا'), auth.uid())
    RETURNING * INTO v;
    INSERT INTO public.khatma_parts (khatma_id, juz)
    SELECT v.id, generate_series(1, 30);
    RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.khatma_by_code(p_code TEXT)
RETURNS TABLE (khatma_id UUID, name TEXT, juz SMALLINT, mine BOOLEAN, taken BOOLEAN, done BOOLEAN)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT k.id, k.name, p.juz,
           (p.user_id = auth.uid()), (p.user_id IS NOT NULL), (p.done_at IS NOT NULL)
    FROM public.khatmas k
    JOIN public.khatma_parts p ON p.khatma_id = k.id
    WHERE k.code = upper(trim(p_code))
    ORDER BY p.juz;
$$;

CREATE OR REPLACE FUNCTION public.claim_khatma_part(p_code TEXT, p_juz SMALLINT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
    SELECT id INTO v_id FROM public.khatmas WHERE code = upper(trim(p_code));
    IF v_id IS NULL THEN RAISE EXCEPTION 'رمز الختمة غير موجود'; END IF;
    UPDATE public.khatma_parts SET user_id = auth.uid()
    WHERE khatma_id = v_id AND juz = p_juz AND (user_id IS NULL OR user_id = auth.uid());
    IF NOT FOUND THEN RAISE EXCEPTION 'هذا الجزء محجوز لغيرك'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.finish_khatma_part(p_code TEXT, p_juz SMALLINT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
    SELECT id INTO v_id FROM public.khatmas WHERE code = upper(trim(p_code));
    IF v_id IS NULL THEN RAISE EXCEPTION 'رمز الختمة غير موجود'; END IF;
    UPDATE public.khatma_parts SET done_at = COALESCE(done_at, now())
    WHERE khatma_id = v_id AND juz = p_juz AND user_id = auth.uid();
    IF NOT FOUND THEN RAISE EXCEPTION 'هذا الجزء ليس لك'; END IF;
END $$;

-- ===========================================================================
-- 4) سجل حضور الحفظ الجماعي المباشر (إحصائية معلم حقيقية)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.group_session_log (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    halaqa_id  UUID NOT NULL REFERENCES public.halaqat(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_group_log_halaqa ON public.group_session_log(halaqa_id, joined_at DESC);
CREATE INDEX IF NOT EXISTS idx_group_log_user ON public.group_session_log(user_id, joined_at DESC);
ALTER TABLE public.group_session_log ENABLE ROW LEVEL SECURITY;
-- الأوقات من الخادم لا من الجهاز، والسطر بعد تسجيله لا يتغير فيه إلا وقت الخروج مرة واحدة.
CREATE OR REPLACE FUNCTION public.guard_group_session_log()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.joined_at := now();
        NEW.left_at := NULL;
    ELSE
        NEW := OLD;
        NEW.left_at := COALESCE(OLD.left_at, now());
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_group_log ON public.group_session_log;
CREATE TRIGGER trg_guard_group_log BEFORE INSERT OR UPDATE ON public.group_session_log
    FOR EACH ROW EXECUTE FUNCTION public.guard_group_session_log();
-- الحضور لعضو الحلقة أو معلمها فقط.
DROP POLICY IF EXISTS group_log_own_insert ON public.group_session_log;
CREATE POLICY group_log_own_insert ON public.group_session_log FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid()
                AND (public.is_halaqa_member(halaqa_id)
                     OR public.is_halaqa_teacher(halaqa_id)));
DROP POLICY IF EXISTS group_log_own_update ON public.group_session_log;
CREATE POLICY group_log_own_update ON public.group_session_log FOR UPDATE TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS group_log_read ON public.group_session_log;
CREATE POLICY group_log_read ON public.group_session_log FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.is_admin()
           OR EXISTS (SELECT 1 FROM public.halaqat h
                      WHERE h.id = group_session_log.halaqa_id AND h.teacher_id = auth.uid()));

-- ===========================================================================
-- 5) صوت المستخدم في الأذكار: حاوية خاصة، مسار كل مستخدم مجلده الخاص
-- ===========================================================================
INSERT INTO storage.buckets (id, name, public) VALUES ('my-voice', 'my-voice', FALSE)
ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS my_voice_own ON storage.objects;
CREATE POLICY my_voice_own ON storage.objects FOR ALL TO authenticated
    USING (bucket_id = 'my-voice' AND (storage.foldername(name))[1] = auth.uid()::text)
    WITH CHECK (bucket_id = 'my-voice' AND (storage.foldername(name))[1] = auth.uid()::text);

-- ===========================================================================
-- صلاحيات الدوال
-- ===========================================================================
REVOKE ALL ON FUNCTION public.create_battle() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_battle(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_battle(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_khatma(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_khatma(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.khatma_by_code(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_khatma_part(TEXT, SMALLINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_khatma_part(TEXT, SMALLINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_battle() TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_battle(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_battle(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_khatma(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_khatma(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.khatma_by_code(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_khatma_part(TEXT, SMALLINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_khatma_part(TEXT, SMALLINT) TO authenticated;
