-- رفيق: تنفيذ واحد 2026-12-19 — اعتماد الورد ثم طلبات الانضمام/الحلقات (idempotent، لا حذف بيانات)
-- اعتماد الورد حتى مع أخطاء مسجلة
CREATE OR REPLACE FUNCTION public.approve_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
    v_mastered INT;
    v_self BOOLEAN;
    v_open INT; v_corrected INT;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    v_self := v_ward.student_id = auth.uid() AND public.is_self_student(v_ward.student_id);
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin() OR v_self) THEN
        RAISE EXCEPTION 'الاعتماد من معلم الطالب فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار الاعتماد';
    END IF;
    SELECT * INTO v_plan FROM public.plans WHERE id = v_ward.plan_id;
    IF v_plan.type <> 'far_review' AND EXISTS (
        SELECT 1 FROM public.wards w JOIN public.plans p ON p.id = w.plan_id
         WHERE w.student_id = v_ward.student_id AND p.type = 'far_review'
           AND p.status = 'active' AND w.status IN ('ready', 'requested', 'needs_repeat')
           AND w.due_on <= v_today) THEN
        RAISE EXCEPTION 'المراجعة البعيدة مستحقة أولًا';
    END IF;

    UPDATE public.wards
       SET status = 'approved', decided_at = now(), decided_by = auth.uid(),
           decision_note = p_note
     WHERE id = p_ward_id RETURNING * INTO v_ward;

    UPDATE public.wards SET status = 'ready'
     WHERE plan_id = v_ward.plan_id AND seq = v_ward.seq + 1 AND status = 'locked';

    INSERT INTO public.notifications (user_id, type, title, ward_id)
    VALUES (v_ward.student_id, 'ward_approved',
            CASE WHEN v_self THEN 'اعتمدتَ إتقان وردك بنفسك'
                 ELSE 'اعتمد معلمك إتقان الورد' END, p_ward_id);

    IF v_plan.type = 'basic_review' AND NOT EXISTS (
        SELECT 1 FROM public.plans
         WHERE student_id = v_ward.student_id AND type = 'far_review' AND status = 'active') THEN
        SELECT COALESCE(SUM(w.page_to - w.page_from + 1), 0) INTO v_mastered
          FROM public.wards w JOIN public.plans p ON p.id = w.plan_id
         WHERE w.student_id = v_ward.student_id AND p.type = 'basic_review'
           AND w.status = 'approved';
        IF v_mastered >= 60 THEN
            PERFORM public.create_plan_with_wards(
                v_ward.student_id, 'far_review',
                v_plan.page_from, LEAST(604, v_plan.page_from + 59),
                'quarter_juz', '{0,1,2,3,4,5,6}', 'ascending', v_today);
            INSERT INTO public.notifications (user_id, type, title)
            VALUES (v_ward.student_id, 'far_review_due', 'فُعّلت خطتك للمراجعة البعيدة');
        END IF;
    END IF;
    RETURN v_ward;
END $$;
GRANT EXECUTE ON FUNCTION public.approve_ward(UUID, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';

-- ===========================================================================
-- «رفيق» — طلبات الانضمام والحلقات (تحويل رُتِّل إلى رفيق)
-- يُشغَّل مرة واحدة في Supabase Dashboard ← SQL Editor ← الصق الملف كاملًا ← Run.
-- آمن لإعادة التشغيل قدر الإمكان (CREATE IF NOT EXISTS / DROP POLICY IF EXISTS /
-- CREATE OR REPLACE)، ولا يحذف أي بيانات قائمة ولا يعدّلها إلا ربط طالب قُبل
-- طلبه بمعلمه (profiles.teacher_id) عند القبول نفسه.
--
-- يعتمد على schema.sql الحالي كما هو: profiles (admin/teacher/student +
-- teacher_id + self_mode + is_active)، والدوال my_role()/is_admin()، وجدول
-- notifications (user_id/type/title/body)، وحارس الملف الشخصي الذي يسمح
-- بتغيير teacher_id للمدير أو بعلامة rattel.allow_profile_guard.
--
-- ملاحظات:
--   * لا يلغي هذا الملف وضع «رفيقي» ولا يفعّله؛ إلغاؤه قرار واجهة. الطالب
--     الجديد بلا ملف شخصي يُنشأ له ملف student بـ self_mode = FALSE عند
--     تقديم طلب الانضمام، ومن كان في «رفيقي» وقُبل طلبه يُربط بمعلمه
--     وينطفئ self_mode عنده لأن قيد profiles يمنع اجتماعهما.
--   * قيمة gender المتوقعة من الواجهة: 'male' أو 'female'.
--   * أول موافقة تكسب: القبول تحديث ذري مشروط بالحالة، فلا يقبل معلمان
--     الطلب نفسه، وبمجرد القبول يختفي الطلب من عند بقية المعلمين.
-- ===========================================================================

-- ===========================================================================
-- الجداول
-- ===========================================================================

-- الحلقات أولًا لأن طلب الانضمام يشير إليها.
CREATE TABLE IF NOT EXISTS public.halaqat (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    teacher_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name          TEXT NOT NULL CHECK (btrim(name) <> ''),
    schedule_text TEXT,
    capacity      INTEGER CHECK (capacity IS NULL OR capacity > 0),  -- فارغ = بلا حد
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_halaqat_teacher ON public.halaqat(teacher_id);

CREATE TABLE IF NOT EXISTS public.join_requests (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    full_name           TEXT NOT NULL CHECK (btrim(full_name) <> ''),
    age                 INTEGER CHECK (age IS NULL OR age BETWEEN 3 AND 120),
    gender              TEXT CHECK (gender IS NULL OR gender IN ('male', 'female')),
    country             TEXT,
    city                TEXT,
    memorized_amount    TEXT,   -- مقدار ما حفظه الطالب حتى الآن (نص حر من الواجهة)
    start_point         TEXT,   -- من أين يريد أن يبدأ
    goal                TEXT,   -- هدفه من الحفظ
    available_times     TEXT,   -- الأوقات المتاحة له (نص حر من الواجهة)
    contact             TEXT,   -- وسيلة تواصل (جوال/واتساب...)
    had_teacher_before  BOOLEAN NOT NULL DEFAULT FALSE,
    note                TEXT,
    status              TEXT NOT NULL DEFAULT 'pending_admin'
                        CHECK (status IN ('pending_admin', 'broadcast',
                                          'accepted', 'rejected', 'closed')),
    accepted_teacher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    halaqa_id           UUID REFERENCES public.halaqat(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at          TIMESTAMPTZ,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status <> 'accepted'
           OR (accepted_teacher_id IS NOT NULL AND decided_at IS NOT NULL))
);
-- طلب نشط واحد فقط لكل مستخدم (يمنع التكرار حتى مع تزامن الطلبات).
CREATE UNIQUE INDEX IF NOT EXISTS uq_join_requests_one_active
    ON public.join_requests(user_id)
    WHERE status IN ('pending_admin', 'broadcast');
CREATE INDEX IF NOT EXISTS idx_join_requests_status
    ON public.join_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_join_requests_accepted_teacher
    ON public.join_requests(accepted_teacher_id)
    WHERE accepted_teacher_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.halaqa_members (
    halaqa_id  UUID NOT NULL REFERENCES public.halaqat(id) ON DELETE CASCADE,
    student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (halaqa_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_halaqa_members_student
    ON public.halaqa_members(student_id);

-- رفض كل معلم على حدة: الطلب يبقى broadcast لغيره، والمدير يعرف إن رفض الكل.
CREATE TABLE IF NOT EXISTS public.join_request_rejections (
    join_request_id UUID NOT NULL REFERENCES public.join_requests(id) ON DELETE CASCADE,
    teacher_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (join_request_id, teacher_id)
);

DROP TRIGGER IF EXISTS trg_touch_join_requests ON public.join_requests;
CREATE TRIGGER trg_touch_join_requests BEFORE UPDATE ON public.join_requests
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
DROP TRIGGER IF EXISTS trg_touch_halaqat ON public.halaqat;
CREATE TRIGGER trg_touch_halaqat BEFORE UPDATE ON public.halaqat
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- سعة الحلقة تُفرض على أي إدراج (دالة أو مباشر): قفل صف الحلقة ثم العدّ،
-- فلا يتجاوز عضوان متزامنان السعة.
CREATE OR REPLACE FUNCTION public.enforce_halaqa_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_capacity INTEGER; v_count INTEGER;
BEGIN
    SELECT capacity INTO v_capacity FROM public.halaqat
     WHERE id = NEW.halaqa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الحلقة غير موجودة'; END IF;
    IF v_capacity IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.halaqa_members
                        WHERE halaqa_id = NEW.halaqa_id
                          AND student_id = NEW.student_id) THEN
        SELECT COUNT(*) INTO v_count FROM public.halaqa_members
         WHERE halaqa_id = NEW.halaqa_id;
        IF v_count >= v_capacity THEN
            RAISE EXCEPTION 'الحلقة ممتلئة، لا مكان شاغرًا فيها';
        END IF;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_halaqa_capacity ON public.halaqa_members;
CREATE TRIGGER trg_halaqa_capacity BEFORE INSERT ON public.halaqa_members
    FOR EACH ROW EXECUTE FUNCTION public.enforce_halaqa_capacity();

-- ===========================================================================
-- إشعارات طلبات الانضمام: أنواع جديدة + وجهة join_request_id
-- (القائمة كاملة كما في آخر schema.sql مضافًا إليها أنواع رفيق الأربعة)
-- ===========================================================================
ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS join_request_id UUID
        REFERENCES public.join_requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_join_request
    ON public.notifications(join_request_id) WHERE join_request_id IS NOT NULL;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'audio_recitation', 'audio_deleted', 'ward_approved',
    'ward_needs_repeat', 'far_review_due', 'error_corrected', 'reward_earned',
    'invite', 'system', 'plan_updated', 'live_session',
    'link_requested', 'link_approved', 'link_rejected',
    'join_requested', 'join_broadcast', 'join_accepted', 'join_rejected'));

-- ===========================================================================
-- دوال مساعدة للسياسات (security definer لتجنب تكرار RLS بين الحلقة وأعضائها)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.is_halaqa_teacher(p_halaqa_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.halaqat
                   WHERE id = p_halaqa_id AND teacher_id = auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.is_halaqa_member(p_halaqa_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.halaqa_members
                   WHERE halaqa_id = p_halaqa_id AND student_id = auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.halaqa_member_count(p_halaqa_id UUID) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COUNT(*)::INTEGER FROM public.halaqa_members WHERE halaqa_id = p_halaqa_id
$$;

REVOKE ALL ON FUNCTION public.is_halaqa_teacher(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_halaqa_member(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.halaqa_member_count(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_halaqa_teacher(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_halaqa_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.halaqa_member_count(UUID) TO authenticated;

-- ===========================================================================
-- Row Level Security + السياسات
-- ===========================================================================
ALTER TABLE public.join_requests          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.halaqat                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.halaqa_members         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.join_request_rejections ENABLE ROW LEVEL SECURITY;

-- join_requests: الطالب طلبه فقط، المدير الكل، المعلم ما هو broadcast
-- أو ما قُبل له هو (بعد قبول غيره يختفي الطلب من عنده تلقائيًا).
-- الإنشاء المباشر مقيد بـ pending_admin بلا معلم/حلقة، فلا يتجاوز أحد
-- مرحلة المدير؛ والطريق المعتاد دالة submit_join_request. لا تحديث مباشر:
-- كل القرارات عبر الدوال أدناه.
DROP POLICY IF EXISTS join_requests_select ON public.join_requests;
CREATE POLICY join_requests_select ON public.join_requests FOR SELECT TO authenticated
    USING (user_id = auth.uid()
           OR public.is_admin()
           OR (public.my_role() = 'teacher'
               AND (status = 'broadcast' OR accepted_teacher_id = auth.uid())));
DROP POLICY IF EXISTS join_requests_insert ON public.join_requests;
CREATE POLICY join_requests_insert ON public.join_requests FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid()
                AND status = 'pending_admin'
                AND accepted_teacher_id IS NULL
                AND halaqa_id IS NULL
                AND decided_at IS NULL
                AND public.my_role() = 'student');

-- halaqat: المعلم يدير حلقاته، الطالب يرى حلقته التي هو عضو فيها، المدير الكل.
-- لا تُخفَّض السعة تحت عدد الأعضاء الحاليين.
DROP POLICY IF EXISTS halaqat_select ON public.halaqat;
CREATE POLICY halaqat_select ON public.halaqat FOR SELECT TO authenticated
    USING (teacher_id = auth.uid()
           OR public.is_admin()
           OR public.is_halaqa_member(id));
DROP POLICY IF EXISTS halaqat_insert ON public.halaqat;
CREATE POLICY halaqat_insert ON public.halaqat FOR INSERT TO authenticated
    WITH CHECK (teacher_id = auth.uid()
                AND public.my_role() IN ('teacher', 'admin'));
DROP POLICY IF EXISTS halaqat_update ON public.halaqat;
CREATE POLICY halaqat_update ON public.halaqat FOR UPDATE TO authenticated
    USING (teacher_id = auth.uid() OR public.is_admin())
    WITH CHECK ((teacher_id = auth.uid() OR public.is_admin())
                AND (capacity IS NULL
                     OR capacity >= public.halaqa_member_count(id)));
DROP POLICY IF EXISTS halaqat_delete ON public.halaqat;
CREATE POLICY halaqat_delete ON public.halaqat FOR DELETE TO authenticated
    USING (teacher_id = auth.uid() OR public.is_admin());

-- halaqa_members: معلم الحلقة يدير أعضاءها (طلابه المرتبطين به فقط)،
-- والطالب يرى صفوف حلقته (معرفات فقط؛ الأسماء من العرض أدناه)، المدير الكل.
DROP POLICY IF EXISTS halaqa_members_select ON public.halaqa_members;
CREATE POLICY halaqa_members_select ON public.halaqa_members FOR SELECT TO authenticated
    USING (student_id = auth.uid()
           OR public.is_admin()
           OR public.is_halaqa_teacher(halaqa_id)
           OR public.is_halaqa_member(halaqa_id));
DROP POLICY IF EXISTS halaqa_members_insert ON public.halaqa_members;
CREATE POLICY halaqa_members_insert ON public.halaqa_members FOR INSERT TO authenticated
    WITH CHECK (public.is_admin()
                OR (public.is_halaqa_teacher(halaqa_id)
                    AND public.is_teacher_of(student_id)));
DROP POLICY IF EXISTS halaqa_members_delete ON public.halaqa_members;
CREATE POLICY halaqa_members_delete ON public.halaqa_members FOR DELETE TO authenticated
    USING (public.is_admin() OR public.is_halaqa_teacher(halaqa_id));

-- join_request_rejections: المدير يرى الكل، والمعلم رفضه هو فقط.
-- لا كتابة مباشرة: التسجيل عبر teacher_decide_join_request.
DROP POLICY IF EXISTS join_request_rejections_select ON public.join_request_rejections;
CREATE POLICY join_request_rejections_select ON public.join_request_rejections
    FOR SELECT TO authenticated
    USING (teacher_id = auth.uid() OR public.is_admin());

-- أسماء زملاء الحلقة فقط (لا بيانات أخرى): العرض يعمل بصلاحية مالكه
-- ويصفّي بنفسه — المدير، أو معلم الحلقة، أو عضو فيها.
CREATE OR REPLACE VIEW public.halaqa_member_names AS
SELECT m.halaqa_id,
       m.student_id,
       p.name AS student_name,
       m.joined_at
  FROM public.halaqa_members m
  JOIN public.profiles p ON p.id = m.student_id
 WHERE public.is_admin()
    OR public.is_halaqa_teacher(m.halaqa_id)
    OR public.is_halaqa_member(m.halaqa_id);
REVOKE ALL ON public.halaqa_member_names FROM PUBLIC, anon;
GRANT SELECT ON public.halaqa_member_names TO authenticated;

GRANT SELECT, INSERT ON public.join_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.halaqat TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.halaqa_members TO authenticated;
GRANT SELECT ON public.join_request_rejections TO authenticated;

-- ===========================================================================
-- الدوال الحساسة (security definer) — تُستدعى من التطبيق بـ rpc،
-- وكل دالة تتحقق من دور مناديها داخلها.
-- ===========================================================================

-- تقديم طلب انضمام: طالب مسجل (يُنشأ ملفه إن لم يوجد، بلا «رفيقي»)،
-- طلب نشط واحد فقط، وإشعار كل المديرين.
CREATE OR REPLACE FUNCTION public.submit_join_request(
    p_full_name TEXT,
    p_age INTEGER DEFAULT NULL,
    p_gender TEXT DEFAULT NULL,
    p_country TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_memorized_amount TEXT DEFAULT NULL,
    p_start_point TEXT DEFAULT NULL,
    p_goal TEXT DEFAULT NULL,
    p_available_times TEXT DEFAULT NULL,
    p_contact TEXT DEFAULT NULL,
    p_had_teacher_before BOOLEAN DEFAULT FALSE,
    p_note TEXT DEFAULT NULL)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
    v_me public.profiles%ROWTYPE;
    v_req public.join_requests%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF p_full_name IS NULL OR btrim(p_full_name) = '' THEN
        RAISE EXCEPTION 'الاسم الكامل مطلوب';
    END IF;
    IF p_age IS NOT NULL AND (p_age < 3 OR p_age > 120) THEN
        RAISE EXCEPTION 'العمر غير صحيح';
    END IF;
    IF p_gender IS NOT NULL AND p_gender NOT IN ('male', 'female') THEN
        RAISE EXCEPTION 'الجنس غير صحيح';
    END IF;

    SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND THEN
        -- حساب مصادقة جديد بلا ملف (تُستدعى الدالة بعد إنشاء الحساب مباشرة):
        -- طالب رفيق بلا معلم وبلا «رفيقي»، حتى يدخل التطبيق ويرى حالة طلبه.
        -- أعمدة profiles الفعلية: id/role/name/teacher_id/self_mode/is_active.
        INSERT INTO public.profiles (id, role, name, teacher_id, self_mode)
        VALUES (auth.uid(), 'student', btrim(p_full_name), NULL, FALSE)
        ON CONFLICT (id) DO NOTHING
        RETURNING * INTO v_me;
        IF NOT FOUND THEN  -- سبقه طلب متزامن بإنشاء الملف
            SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
        END IF;
    END IF;
    IF v_me.role <> 'student' OR NOT v_me.is_active THEN
        RAISE EXCEPTION 'طلب الانضمام للطلاب فقط';
    END IF;
    IF btrim(v_me.name) = '' THEN
        UPDATE public.profiles SET name = btrim(p_full_name)
         WHERE id = auth.uid() RETURNING * INTO v_me;
    END IF;
    IF v_me.teacher_id IS NOT NULL THEN
        RAISE EXCEPTION 'لديك معلم مرتبط بك بالفعل';
    END IF;
    IF EXISTS (SELECT 1 FROM public.join_requests
                WHERE user_id = auth.uid()
                  AND status IN ('pending_admin', 'broadcast')) THEN
        RAISE EXCEPTION 'لديك طلب انضمام قيد المراجعة بالفعل';
    END IF;

    BEGIN
        INSERT INTO public.join_requests (
            user_id, full_name, age, gender, country, city,
            memorized_amount, start_point, goal, available_times,
            contact, had_teacher_before, note)
        VALUES (
            auth.uid(), btrim(p_full_name), p_age, p_gender,
            NULLIF(btrim(COALESCE(p_country, '')), ''),
            NULLIF(btrim(COALESCE(p_city, '')), ''),
            NULLIF(btrim(COALESCE(p_memorized_amount, '')), ''),
            NULLIF(btrim(COALESCE(p_start_point, '')), ''),
            NULLIF(btrim(COALESCE(p_goal, '')), ''),
            NULLIF(btrim(COALESCE(p_available_times, '')), ''),
            NULLIF(btrim(COALESCE(p_contact, '')), ''),
            COALESCE(p_had_teacher_before, FALSE),
            NULLIF(btrim(COALESCE(p_note, '')), ''))
        RETURNING * INTO v_req;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'لديك طلب انضمام قيد المراجعة بالفعل';
    END;

    INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
    SELECT id, 'join_requested', 'طلب انضمام جديد إلى رفيق',
           v_req.full_name || ' قدّم طلب انضمام وينتظر مراجعتك قبل عرضه على المعلمين.',
           v_req.id
      FROM public.profiles WHERE role = 'admin' AND is_active;
    RETURN v_req;
END $$;

-- المدير يعرض الطلب على كل المعلمين: pending_admin ← broadcast فقط.
CREATE OR REPLACE FUNCTION public.admin_broadcast_join_request(p_id UUID)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.join_requests%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'عرض الطلب على المعلمين للمدير فقط';
    END IF;
    UPDATE public.join_requests
       SET status = 'broadcast'
     WHERE id = p_id AND status = 'pending_admin'
    RETURNING * INTO v_req;
    IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.join_requests WHERE id = p_id) THEN
            RAISE EXCEPTION 'الطلب ليس بانتظار مراجعة المدير';
        END IF;
        RAISE EXCEPTION 'طلب الانضمام غير موجود';
    END IF;

    INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
    SELECT id, 'join_broadcast', 'طالب جديد ينتظر معلمًا',
           v_req.full_name || ' قدّم طلب انضمام إلى رفيق؛ راجع بياناته واقبله إن ناسبك، فأول موافقة تكسب.',
           v_req.id
      FROM public.profiles WHERE role = 'teacher' AND is_active;
    INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
    VALUES (v_req.user_id, 'join_broadcast', 'طلبك وصل إلى المعلمين',
            'راجع المدير طلبك وعرضه على المعلمين؛ سيصلك إشعار عند قبول أحد المعلمين لك.',
            v_req.id);
    RETURN v_req;
END $$;

-- قبول داخلي مشترك (ليس RPC: لا تنفيذ له للمسجلين، تستدعيه الدالتان أدناه).
-- المطالبة بالطلب تحديث ذري مشروط بالحالة المسموحة: من يصل أولًا يكسب،
-- ومن يصل بعده يجد الحالة تغيّرت فيُرفض. أي فشل بعده (حلقة ممتلئة/طالب
-- ارتبط بمعلم آخر) يلغي العملية كلها فيعود الطلب لحالته.
CREATE OR REPLACE FUNCTION public.zadi_claim_join_request(
    p_id UUID, p_teacher_id UUID, p_halaqa_id UUID,
    p_allowed_statuses TEXT[], p_notify_admins BOOLEAN)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
    v_req public.join_requests%ROWTYPE;
    v_student public.profiles%ROWTYPE;
    v_teacher_name TEXT;
    v_halaqa_name TEXT;
BEGIN
    SELECT * INTO v_req FROM public.join_requests WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'طلب الانضمام غير موجود'; END IF;

    IF p_halaqa_id IS NOT NULL THEN
        SELECT name INTO v_halaqa_name FROM public.halaqat
         WHERE id = p_halaqa_id AND teacher_id = p_teacher_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'الحلقة المختارة ليست من حلقات هذا المعلم';
        END IF;
        -- فحص مبكر للسعة قبل المطالبة (والزناد يفرضها نهائيًا عند الإدراج).
        IF NOT EXISTS (SELECT 1 FROM public.halaqa_members
                        WHERE halaqa_id = p_halaqa_id
                          AND student_id = v_req.user_id)
           AND EXISTS (SELECT 1 FROM public.halaqat h
                        WHERE h.id = p_halaqa_id AND h.capacity IS NOT NULL
                          AND public.halaqa_member_count(h.id) >= h.capacity) THEN
            RAISE EXCEPTION 'الحلقة ممتلئة، اختر حلقة أخرى أو اقبل دون حلقة';
        END IF;
    END IF;

    -- أول موافقة تكسب: لا ينجح هذا التحديث إلا والطلب ما زال مفتوحًا.
    UPDATE public.join_requests
       SET status = 'accepted',
           accepted_teacher_id = p_teacher_id,
           halaqa_id = p_halaqa_id,
           decided_at = now()
     WHERE id = p_id AND status = ANY (p_allowed_statuses)
    RETURNING * INTO v_req;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'سبقك غيرك إلى هذا الطلب أو أُغلق بالفعل';
    END IF;

    SELECT * INTO v_student FROM public.profiles WHERE id = v_req.user_id;
    IF NOT FOUND OR v_student.role <> 'student' OR NOT v_student.is_active THEN
        RAISE EXCEPTION 'حساب الطالب غير مهيأ أو موقوف';
    END IF;
    IF v_student.teacher_id IS NOT NULL AND v_student.teacher_id <> p_teacher_id THEN
        RAISE EXCEPTION 'ارتبط الطالب بمعلم آخر بالفعل';
    END IF;

    -- ربط الطالب بمعلمه (العمود موجود فعلًا في profiles). علامة الحارس
    -- لأن المعلم القابل ليس مديرًا، وself_mode ينطفئ لقيده في profiles.
    PERFORM set_config('rattel.allow_profile_guard', '1', TRUE);
    UPDATE public.profiles
       SET teacher_id = p_teacher_id,
           self_mode = FALSE,
           name = CASE WHEN btrim(name) = '' THEN v_req.full_name ELSE name END
     WHERE id = v_req.user_id;
    PERFORM set_config('rattel.allow_profile_guard', '', TRUE);

    IF p_halaqa_id IS NOT NULL THEN
        INSERT INTO public.halaqa_members (halaqa_id, student_id)
        VALUES (p_halaqa_id, v_req.user_id)
        ON CONFLICT (halaqa_id, student_id) DO NOTHING;
    END IF;

    -- قبول المعلم يلغي رفضه السابق إن وُجد؛ رفض الباقيين يبقى سجلًا للمدير.
    DELETE FROM public.join_request_rejections
     WHERE join_request_id = p_id AND teacher_id = p_teacher_id;

    SELECT name INTO v_teacher_name FROM public.profiles WHERE id = p_teacher_id;
    INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
    VALUES (v_req.user_id, 'join_accepted', 'قُبل طلب انضمامك إلى رفيق',
            'أصبح معلمك: ' || COALESCE(NULLIF(v_teacher_name, ''), 'معلمك') ||
            COALESCE('، وأُضفت إلى حلقة «' || v_halaqa_name || '»', '') ||
            '. أهلًا بك، وبارك الله في حفظك.',
            v_req.id);
    IF p_notify_admins THEN
        INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
        SELECT id, 'join_accepted', 'قُبل طلب انضمام',
               COALESCE(NULLIF(v_teacher_name, ''), 'أحد المعلمين') ||
               ' قبل طلب ' || v_req.full_name || ' وأصبح معلمه.',
               v_req.id
          FROM public.profiles WHERE role = 'admin' AND is_active;
    END IF;
    RETURN v_req;
END $$;
REVOKE ALL ON FUNCTION public.zadi_claim_join_request(UUID, UUID, UUID, TEXT[], BOOLEAN)
    FROM PUBLIC, anon, authenticated;

-- المدير يقبل الطالب بنفسه كمعلم (من pending_admin أو broadcast)،
-- واختياريًا يضيفه إلى حلقة من حلقات المدير.
CREATE OR REPLACE FUNCTION public.admin_accept_join_request(
    p_id UUID, p_halaqa_id UUID DEFAULT NULL)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'قبول المدير للطلب للمدير فقط';
    END IF;
    RETURN public.zadi_claim_join_request(
        p_id, auth.uid(), p_halaqa_id,
        ARRAY['pending_admin', 'broadcast'], FALSE);
END $$;

-- قرار المعلم في طلب معروض (broadcast فقط؛ ما قبل العرض للمدير وحده):
-- القبول أول موافقة تكسب ويُشعر المدير والطالب، والرفض يُسجَّل ولا يقفل
-- الطلب على غيره، ويُشعَر المدير إذا رفض كل المعلمين المفعّلين.
CREATE OR REPLACE FUNCTION public.teacher_decide_join_request(
    p_id UUID, p_accept BOOLEAN, p_halaqa_id UUID DEFAULT NULL)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
    v_req public.join_requests%ROWTYPE;
    v_teachers INTEGER;
    v_rejections INTEGER;
BEGIN
    IF public.my_role() <> 'teacher'
       OR NOT EXISTS (SELECT 1 FROM public.profiles
                       WHERE id = auth.uid() AND is_active) THEN
        RAISE EXCEPTION 'قرار طلب الانضمام للمعلمين فقط';
    END IF;
    IF p_accept IS NULL THEN RAISE EXCEPTION 'حدّد القبول أو الرفض'; END IF;

    IF p_accept THEN
        RETURN public.zadi_claim_join_request(
            p_id, auth.uid(), p_halaqa_id, ARRAY['broadcast'], TRUE);
    END IF;

    SELECT * INTO v_req FROM public.join_requests
     WHERE id = p_id AND status = 'broadcast'
     FOR UPDATE;  -- لا يُسجَّل رفض على طلب قُبل في اللحظة نفسها
    IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.join_requests WHERE id = p_id) THEN
            RAISE EXCEPTION 'الطلب غير معروض على المعلمين الآن';
        END IF;
        RAISE EXCEPTION 'طلب الانضمام غير موجود';
    END IF;

    INSERT INTO public.join_request_rejections (join_request_id, teacher_id)
    VALUES (p_id, auth.uid())
    ON CONFLICT (join_request_id, teacher_id) DO NOTHING;

    SELECT COUNT(*) INTO v_teachers FROM public.profiles
     WHERE role = 'teacher' AND is_active;
    SELECT COUNT(*) INTO v_rejections FROM public.join_request_rejections r
      JOIN public.profiles t ON t.id = r.teacher_id
     WHERE r.join_request_id = p_id AND t.role = 'teacher' AND t.is_active;
    IF v_teachers > 0 AND v_rejections >= v_teachers THEN
        INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
        SELECT id, 'join_rejected', 'رفض كل المعلمين طلب انضمام',
               'طلب ' || v_req.full_name ||
               ' رفضه كل المعلمين المفعّلين؛ راجعه واقبله بنفسك أو أغلقه.',
               v_req.id
          FROM public.profiles WHERE role = 'admin' AND is_active;
    END IF;
    RETURN v_req;
END $$;

-- المدير يرفض الطلب أو يغلقه (تكملة لحالتي rejected/closed؛ الرفض هنا
-- قرار مدير نهائي، بخلاف رفض المعلم الذي لا يقفل الطلب).
CREATE OR REPLACE FUNCTION public.admin_close_join_request(
    p_id UUID, p_rejected BOOLEAN DEFAULT TRUE)
RETURNS public.join_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.join_requests%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'رفض الطلب أو إغلاقه للمدير فقط';
    END IF;
    UPDATE public.join_requests
       SET status = CASE WHEN COALESCE(p_rejected, TRUE)
                         THEN 'rejected' ELSE 'closed' END,
           decided_at = now()
     WHERE id = p_id AND status IN ('pending_admin', 'broadcast')
    RETURNING * INTO v_req;
    IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.join_requests WHERE id = p_id) THEN
            RAISE EXCEPTION 'الطلب محسوم بالفعل';
        END IF;
        RAISE EXCEPTION 'طلب الانضمام غير موجود';
    END IF;
    INSERT INTO public.notifications (user_id, type, title, body, join_request_id)
    VALUES (v_req.user_id, 'join_rejected',
            CASE WHEN v_req.status = 'rejected'
                 THEN 'لم يُقبل طلب انضمامك' ELSE 'أُغلق طلب انضمامك' END,
            'يمكنك التواصل مع إدارة رفيق أو تقديم طلب جديد لاحقًا.',
            v_req.id);
    RETURN v_req;
END $$;

-- إنشاء حلقة: للمعلم أو المدير، وتُسند لمنشئها.
CREATE OR REPLACE FUNCTION public.create_halaqa(
    p_name TEXT, p_schedule_text TEXT DEFAULT NULL,
    p_capacity INTEGER DEFAULT NULL)
RETURNS public.halaqat
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_halaqa public.halaqat%ROWTYPE;
BEGIN
    IF public.my_role() NOT IN ('teacher', 'admin')
       OR NOT EXISTS (SELECT 1 FROM public.profiles
                       WHERE id = auth.uid() AND is_active) THEN
        RAISE EXCEPTION 'إنشاء الحلقة للمعلم أو المدير فقط';
    END IF;
    IF p_name IS NULL OR btrim(p_name) = '' THEN
        RAISE EXCEPTION 'اسم الحلقة مطلوب';
    END IF;
    IF p_capacity IS NOT NULL AND p_capacity <= 0 THEN
        RAISE EXCEPTION 'سعة الحلقة يجب أن تكون أكبر من صفر أو فارغة بلا حد';
    END IF;
    INSERT INTO public.halaqat (teacher_id, name, schedule_text, capacity)
    VALUES (auth.uid(), btrim(p_name),
            NULLIF(btrim(COALESCE(p_schedule_text, '')), ''), p_capacity)
    RETURNING * INTO v_halaqa;
    RETURN v_halaqa;
END $$;

-- التنفيذ للمسجلين فقط، لا للزوار (الدالة الداخلية zadi_claim_* مستثناة أعلاه).
REVOKE ALL ON FUNCTION public.submit_join_request(TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_broadcast_join_request(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_accept_join_request(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.teacher_decide_join_request(UUID, BOOLEAN, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_close_join_request(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_halaqa(TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_join_request(TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_broadcast_join_request(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_accept_join_request(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.teacher_decide_join_request(UUID, BOOLEAN, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_close_join_request(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_halaqa(TEXT, TEXT, INTEGER) TO authenticated;

-- وصول فوري عبر Realtime لطلبات الانضمام والحلقات وأعضائها (RLS تُطبق).
DO $$
DECLARE t TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH t IN ARRAY ARRAY['join_requests', 'halaqat', 'halaqa_members'] LOOP
            IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                            WHERE pubname = 'supabase_realtime'
                              AND schemaname = 'public' AND tablename = t) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
            END IF;
        END LOOP;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
