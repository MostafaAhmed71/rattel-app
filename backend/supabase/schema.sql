-- رُتِّل — مخطط Supabase (قاعدة بيانات + مصادقة + تخزين في خدمة واحدة)
-- صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم.
--
-- التشغيل: Supabase Dashboard ← SQL Editor ← الصق هذا الملف كاملًا ← Run.
-- آمن لإعادة التشغيل (IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS).
--
-- القواعد:
--   * 3 أدوار: admin / teacher / student، والطالب مرتبط بمعلم واحد.
--   * دعوات أحادية الاستخدام صالحة 7 أيام، يُخزَّن تجزئة SHA-256 للرمز فقط.
--   * 3 خطط مستقلة: مراجعة أساسية / حفظ جديد / مراجعة بعيدة (تُنشأ تلقائيًا).
--   * الورد مقفول، الطالب يطلب التسميع، المعلم وحده يعتمد أو يطلب الإعادة.
--   * خطأ مفتوح/مصحَّح غير معتمد يحجب اعتماد الإتقان.
--   * مراجعة بعيدة مستحقة تحجب اعتماد أوراد الخطط الأخرى.
--   * Row Level Security على كل جدول: الطالب بياناته، المعلم طلابه، المدير الكل.
--   * العمليات الحساسة دوال security definer فقط؛ لا تحديث مباشر للأوراد.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ===========================================================================
-- الجداول
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
    id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
    name        TEXT NOT NULL DEFAULT '',
    teacher_id  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (role = 'student' OR teacher_id IS NULL),
    CHECK (teacher_id IS NULL OR teacher_id <> id)
);
CREATE INDEX IF NOT EXISTS idx_profiles_teacher ON public.profiles(teacher_id) WHERE role = 'student';
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

CREATE TABLE IF NOT EXISTS public.invites (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash  TEXT NOT NULL UNIQUE,
    role        TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
    teacher_id  UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_by  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
    used_at     TIMESTAMPTZ,
    used_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (role <> 'student' OR teacher_id IS NOT NULL),
    CHECK (role <> 'teacher' OR teacher_id IS NULL),
    CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_invites_unused ON public.invites(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS public.plans (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN ('basic_review', 'new_memorization', 'far_review')),
    surah_from  SMALLINT CHECK (surah_from BETWEEN 1 AND 114),
    surah_to    SMALLINT CHECK (surah_to BETWEEN 1 AND 114),
    page_from   SMALLINT NOT NULL CHECK (page_from BETWEEN 1 AND 604),
    page_to     SMALLINT NOT NULL CHECK (page_to BETWEEN 1 AND 604),
    amount      TEXT CHECK (amount IN ('half_page', 'full_page', 'two_pages', 'quarter_juz')),
    days        SMALLINT[] NOT NULL DEFAULT '{}',  -- 0=الأحد .. 6=السبت
    direction   TEXT NOT NULL DEFAULT 'ascending' CHECK (direction IN ('ascending', 'descending')),
    starts_on   DATE NOT NULL DEFAULT CURRENT_DATE,
    ends_on     DATE,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
    created_by  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (surah_from IS NULL OR surah_to IS NULL OR surah_from <= surah_to),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_active_type
    ON public.plans(student_id, type) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_plans_student ON public.plans(student_id);

CREATE TABLE IF NOT EXISTS public.wards (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id      UUID NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
    student_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    seq          INTEGER NOT NULL CHECK (seq >= 1),
    page_from    SMALLINT NOT NULL CHECK (page_from BETWEEN 1 AND 604),
    page_to      SMALLINT NOT NULL CHECK (page_to BETWEEN 1 AND 604),
    due_on       DATE NOT NULL,
    status       TEXT NOT NULL DEFAULT 'locked'
                 CHECK (status IN ('locked', 'ready', 'requested', 'approved', 'needs_repeat')),
    request_note TEXT,
    requested_at TIMESTAMPTZ,
    decided_at   TIMESTAMPTZ,
    decided_by   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    decision_note TEXT,
    audio_path   TEXT,  -- مسار التسميع الصوتي في Supabase Storage
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (plan_id, seq),
    CHECK (page_from <= page_to),
    CHECK (status <> 'requested' OR requested_at IS NOT NULL),
    CHECK (status NOT IN ('approved', 'needs_repeat') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_wards_student_due ON public.wards(student_id, due_on);
CREATE INDEX IF NOT EXISTS idx_wards_student_status ON public.wards(student_id, status);

CREATE TABLE IF NOT EXISTS public.errors (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ward_id      UUID NOT NULL REFERENCES public.wards(id) ON DELETE CASCADE,
    student_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    page         SMALLINT NOT NULL CHECK (page BETWEEN 1 AND 604),
    surah        SMALLINT CHECK (surah BETWEEN 1 AND 114),
    ayah         SMALLINT CHECK (ayah >= 1),
    word_index   INTEGER CHECK (word_index >= 0),
    word_text    TEXT,
    category     TEXT NOT NULL CHECK (category IN ('forgetting', 'hesitation', 'substitution', 'mutashabihat', 'tajweed', 'other')),
    note         TEXT,
    status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'corrected', 'approved')),
    created_by   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    corrected_at TIMESTAMPTZ,
    approved_at  TIMESTAMPTZ,
    approved_by  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status <> 'corrected' OR corrected_at IS NOT NULL),
    CHECK (status <> 'approved' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_errors_ward_status ON public.errors(ward_id, status);
CREATE INDEX IF NOT EXISTS idx_errors_student ON public.errors(student_id, status);

CREATE TABLE IF NOT EXISTS public.rewards (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    teacher_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT,
    week_start  DATE NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'earned', 'given')),
    earned_at   TIMESTAMPTZ,
    given_at    TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (student_id, week_start)
);

CREATE TABLE IF NOT EXISTS public.notifications (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN (
                    'ward_requested', 'ward_approved', 'ward_needs_repeat',
                    'far_review_due', 'error_corrected', 'reward_earned',
                    'invite', 'system')),
    title       TEXT NOT NULL,
    body        TEXT,
    ward_id     UUID REFERENCES public.wards(id) ON DELETE SET NULL,
    read_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON public.notifications(user_id) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS public.adhkar_progress (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    day         DATE NOT NULL,
    period      TEXT NOT NULL CHECK (period IN ('morning', 'evening')),
    counts      JSONB NOT NULL DEFAULT '{}'::jsonb,
    completed_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (student_id, day, period)
);

-- تحديث updated_at + حماية دور الملف الشخصي من التعديل الذاتي
CREATE OR REPLACE FUNCTION public.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['profiles','plans','wards','errors','adhkar_progress'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_%s ON public.%s', t, t);
        EXECUTE format('CREATE TRIGGER trg_touch_%s BEFORE UPDATE ON public.%s
                        FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at()', t, t);
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.guard_profile_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    -- تغيير الدور/المعلم للمدير فقط (أو من SQL Editor بلا جلسة مستخدم)
    IF (NEW.role <> OLD.role OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id)
       AND auth.uid() IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin') THEN
        RAISE EXCEPTION 'لا يمكن تغيير الدور أو المعلم إلا بواسطة المدير';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_profile ON public.profiles;
CREATE TRIGGER trg_guard_profile BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role();

-- ===========================================================================
-- دوال مساعدة للسياسات (security definer لتجنب تكرار RLS)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.my_role() RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT role FROM public.profiles WHERE id = auth.uid()
$$;

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE(public.my_role() = 'admin', FALSE)
$$;

CREATE OR REPLACE FUNCTION public.is_teacher_of(p_student UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles
                   WHERE id = p_student AND teacher_id = auth.uid())
$$;

-- هل يحق لي رؤية بيانات هذا الطالب؟ (هو نفسه / معلمه / المدير)
CREATE OR REPLACE FUNCTION public.can_see_student(p_student UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT p_student = auth.uid() OR public.is_admin() OR public.is_teacher_of(p_student)
$$;

-- ===========================================================================
-- Row Level Security + السياسات
-- ===========================================================================
ALTER TABLE public.profiles        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invites         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wards           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.errors          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rewards         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adhkar_progress ENABLE ROW LEVEL SECURITY;

-- profiles: أرى نفسي، المعلم يرى طلابه، المدير يرى الكل. الإنشاء عبر claim_invite فقط.
DROP POLICY IF EXISTS profiles_select ON public.profiles;
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
    USING (id = auth.uid() OR teacher_id = auth.uid() OR public.is_admin());
DROP POLICY IF EXISTS profiles_update ON public.profiles;
CREATE POLICY profiles_update ON public.profiles FOR UPDATE TO authenticated
    USING (id = auth.uid() OR public.is_admin())
    WITH CHECK (id = auth.uid() OR public.is_admin());
DROP POLICY IF EXISTS profiles_delete ON public.profiles;
CREATE POLICY profiles_delete ON public.profiles FOR DELETE TO authenticated
    USING (public.is_admin());

-- invites: منشئها والمدير فقط. الإنشاء/الاستخدام عبر الدوال.
DROP POLICY IF EXISTS invites_select ON public.invites;
CREATE POLICY invites_select ON public.invites FOR SELECT TO authenticated
    USING (created_by = auth.uid() OR public.is_admin());
DROP POLICY IF EXISTS invites_delete ON public.invites;
CREATE POLICY invites_delete ON public.invites FOR DELETE TO authenticated
    USING ((created_by = auth.uid() OR public.is_admin()) AND used_at IS NULL);

-- plans/wards: قراءة لصاحب البيانات، والكتابة عبر الدوال فقط (لا INSERT/UPDATE مباشر).
DROP POLICY IF EXISTS plans_select ON public.plans;
CREATE POLICY plans_select ON public.plans FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));
DROP POLICY IF EXISTS plans_update ON public.plans;
CREATE POLICY plans_update ON public.plans FOR UPDATE TO authenticated
    USING (public.is_teacher_of(student_id) OR public.is_admin())
    WITH CHECK (public.is_teacher_of(student_id) OR public.is_admin());
DROP POLICY IF EXISTS wards_select ON public.wards;
CREATE POLICY wards_select ON public.wards FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));

-- errors: قراءة لصاحب البيانات، تسجيل من معلم الطالب، والتصحيح/الاعتماد عبر الدوال.
DROP POLICY IF EXISTS errors_select ON public.errors;
CREATE POLICY errors_select ON public.errors FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));
DROP POLICY IF EXISTS errors_insert ON public.errors;
CREATE POLICY errors_insert ON public.errors FOR INSERT TO authenticated
    WITH CHECK (created_by = auth.uid()
                AND (public.is_teacher_of(student_id) OR public.is_admin()));

-- rewards: الطالب يقرأ، معلمه يدير.
DROP POLICY IF EXISTS rewards_select ON public.rewards;
CREATE POLICY rewards_select ON public.rewards FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));
DROP POLICY IF EXISTS rewards_write ON public.rewards;
CREATE POLICY rewards_write ON public.rewards FOR ALL TO authenticated
    USING (teacher_id = auth.uid() OR public.is_admin())
    WITH CHECK (teacher_id = auth.uid() OR public.is_admin());

-- notifications: إشعاراتي فقط، وأعلّمها مقروءة.
DROP POLICY IF EXISTS notifications_select ON public.notifications;
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated
    USING (user_id = auth.uid());
DROP POLICY IF EXISTS notifications_update ON public.notifications;
CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- adhkar_progress: بيانات الطالب نفسه (ومعلمه/المدير قراءة).
DROP POLICY IF EXISTS adhkar_select ON public.adhkar_progress;
CREATE POLICY adhkar_select ON public.adhkar_progress FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));
DROP POLICY IF EXISTS adhkar_write ON public.adhkar_progress;
CREATE POLICY adhkar_write ON public.adhkar_progress FOR ALL TO authenticated
    USING (student_id = auth.uid()) WITH CHECK (student_id = auth.uid());

-- ===========================================================================
-- الدوال الحساسة (security definer) — تُستدعى من التطبيق بـ rpc
-- ===========================================================================

-- إنشاء دعوة: يرجع الرمز الخام مرة واحدة فقط.
DROP FUNCTION IF EXISTS public.create_invite(TEXT);
CREATE OR REPLACE FUNCTION public.create_invite(p_role TEXT, p_teacher_id UUID DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_me public.profiles%ROWTYPE;
    v_token TEXT;
BEGIN
    SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND OR NOT v_me.is_active THEN
        RAISE EXCEPTION 'حسابك غير مهيأ بعد';
    END IF;
    IF p_role = 'teacher' AND v_me.role <> 'admin' THEN
        RAISE EXCEPTION 'دعوة المعلم من المدير فقط';
    END IF;
    IF p_role = 'student' AND v_me.role NOT IN ('teacher', 'admin') THEN
        RAISE EXCEPTION 'دعوة الطالب من المعلم أو المدير فقط';
    END IF;
    IF p_role NOT IN ('teacher', 'student') THEN
        RAISE EXCEPTION 'دور الدعوة غير صحيح';
    END IF;
    IF p_teacher_id IS NOT NULL THEN
        IF p_role <> 'student' OR v_me.role <> 'admin' THEN
            RAISE EXCEPTION 'اختيار معلم الطالب المدعو للمدير فقط';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.profiles
                       WHERE id = p_teacher_id AND role = 'teacher' AND is_active) THEN
            RAISE EXCEPTION 'المعلم المختار غير موجود أو موقوف';
        END IF;
    END IF;
    v_token := encode(gen_random_bytes(24), 'hex');
    INSERT INTO public.invites (token_hash, role, teacher_id, created_by)
    VALUES (encode(digest(v_token, 'sha256'), 'hex'), p_role,
            CASE WHEN p_role = 'student' AND v_me.role = 'teacher' THEN v_me.id
                 WHEN p_role = 'student' THEN p_teacher_id END,
            v_me.id);
    RETURN v_token;
END $$;

-- استخدام دعوة بعد إنشاء حساب Auth: ينشئ الملف الشخصي بالدور والمعلم.
CREATE OR REPLACE FUNCTION public.claim_invite(p_token TEXT, p_name TEXT DEFAULT '')
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_invite public.invites%ROWTYPE;
    v_profile public.profiles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()) THEN
        RAISE EXCEPTION 'حسابك مهيأ بالفعل';
    END IF;
    SELECT * INTO v_invite FROM public.invites
     WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
       AND used_at IS NULL AND expires_at > now()
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'رابط الدعوة غير صالح أو منتهٍ'; END IF;

    INSERT INTO public.profiles (id, role, name, teacher_id)
    VALUES (auth.uid(), v_invite.role, COALESCE(p_name, ''), v_invite.teacher_id)
    RETURNING * INTO v_profile;

    UPDATE public.invites SET used_at = now(), used_by = auth.uid() WHERE id = v_invite.id;
    RETURN v_profile;
END $$;

-- توليد أوراد خطة: مقدار × أيام تنفيذ × اتجاه. أول ورد ready والباقي locked.
CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        -- أول تاريخ تنفيذ من v_due ضمن أيام التنفيذ
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;  -- حماية من حلقة لا نهائية
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

-- طلب التسميع: الطالب صاحب الورد، من ready/needs_repeat فقط.
CREATE OR REPLACE FUNCTION public.request_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_teacher UUID;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF v_ward.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الورد ليس وردك'; END IF;
    IF v_ward.status NOT IN ('ready', 'needs_repeat') THEN
        RAISE EXCEPTION 'الورد مقفول أو بانتظار قرار المعلم بالفعل';
    END IF;
    UPDATE public.wards
       SET status = 'requested', requested_at = now(), request_note = p_note,
           decided_at = NULL, decided_by = NULL, decision_note = NULL
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    SELECT teacher_id INTO v_teacher FROM public.profiles WHERE id = v_ward.student_id;
    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, ward_id)
        VALUES (v_teacher, 'ward_requested', 'طالب يطلب التسميع', p_ward_id);
    END IF;
    RETURN v_ward;
END $$;

-- اعتماد الإتقان: معلم الطالب فقط، بلا خطأ مفتوح، وبلا مراجعة بعيدة مستحقة.
-- يفتح الورد التالي، ويفعّل المراجعة البعيدة بعد إتقان ~3 أجزاء أساسية.
CREATE OR REPLACE FUNCTION public.approve_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
    v_mastered INT;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'الاعتماد من معلم الطالب فقط';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار الاعتماد';
    END IF;
    IF EXISTS (SELECT 1 FROM public.errors
               WHERE ward_id = p_ward_id AND status IN ('open', 'corrected')) THEN
        RAISE EXCEPTION 'يوجد خطأ مفتوح يحجب اعتماد الإتقان';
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

    -- فتح الورد التالي في نفس الخطة
    UPDATE public.wards SET status = 'ready'
     WHERE plan_id = v_ward.plan_id AND seq = v_ward.seq + 1 AND status = 'locked';

    INSERT INTO public.notifications (user_id, type, title, ward_id)
    VALUES (v_ward.student_id, 'ward_approved', 'اعتمد معلمك إتقان الورد', p_ward_id);

    -- تفعيل المراجعة البعيدة تلقائيًا بعد إتقان 3 أجزاء (~60 صفحة) أساسية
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

-- طلب الإعادة: معلم الطالب فقط، والورد يبقى على الطالب.
CREATE OR REPLACE FUNCTION public.repeat_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'قرار الإعادة من معلم الطالب فقط';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار القرار';
    END IF;
    UPDATE public.wards
       SET status = 'needs_repeat', decided_at = now(), decided_by = auth.uid(),
           decision_note = p_note
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    INSERT INTO public.notifications (user_id, type, title, body, ward_id)
    VALUES (v_ward.student_id, 'ward_needs_repeat', 'طلب معلمك إعادة الورد', p_note, p_ward_id);
    RETURN v_ward;
END $$;

-- تصحيح الخطأ: الطالب يراجع، ثم المعلم يعتمد التصحيح.
CREATE OR REPLACE FUNCTION public.correct_error(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.status <> 'open' THEN RAISE EXCEPTION 'الخطأ ليس مفتوحًا'; END IF;
    UPDATE public.errors SET status = 'corrected', corrected_at = now()
     WHERE id = p_error_id RETURNING * INTO v_err;
    RETURN v_err;
END $$;

CREATE OR REPLACE FUNCTION public.approve_error_correction(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF NOT (public.is_teacher_of(v_err.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'اعتماد التصحيح من معلم الطالب فقط';
    END IF;
    IF v_err.status <> 'corrected' THEN RAISE EXCEPTION 'الخطأ لم يُصحَّح بعد'; END IF;
    UPDATE public.errors
       SET status = 'approved', approved_at = now(), approved_by = auth.uid()
     WHERE id = p_error_id RETURNING * INTO v_err;
    RETURN v_err;
END $$;

-- التنفيذ للمسجلين فقط، لا للزوار.
REVOKE ALL ON FUNCTION public.create_invite(TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_invite(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_plan_with_wards(UUID, TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.request_ward(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_ward(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.repeat_ward(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.correct_error(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_error_correction(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invite(TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_invite(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_plan_with_wards(UUID, TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_ward(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ward(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.repeat_ward(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.correct_error(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_error_correction(UUID) TO authenticated;

-- ===========================================================================
-- أول مدير (مرة واحدة، بعد إنشاء حسابك من التطبيق أو Authentication):
--   INSERT INTO public.profiles (id, role, name)
--   SELECT id, 'admin', 'مصطفى' FROM auth.users WHERE email = '<بريدك>';
-- ===========================================================================

-- ===========================================================================
-- نسخة النشر: التسميع الصوتي المرسَل (Supabase Storage) + دوال مساعدة
-- آمن لإعادة التشغيل. المسار: {student_id}/{ward_id}-{timestamp}.webm
-- ===========================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('recitations', 'recitations', FALSE)
ON CONFLICT (id) DO UPDATE SET public = FALSE;

-- الطالب يرفع ويقرأ ملفاته فقط (أول مجلد في المسار = معرفه)
DROP POLICY IF EXISTS recitations_student_insert ON storage.objects;
CREATE POLICY recitations_student_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'recitations'
                AND (storage.foldername(name))[1] = auth.uid()::TEXT);
DROP POLICY IF EXISTS recitations_student_select ON storage.objects;
CREATE POLICY recitations_student_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'recitations'
           AND ((storage.foldername(name))[1] = auth.uid()::TEXT
                OR public.is_admin()
                OR public.is_teacher_of(((storage.foldername(name))[1])::UUID)));
DROP POLICY IF EXISTS recitations_student_update ON storage.objects;
CREATE POLICY recitations_student_update ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'recitations'
           AND (storage.foldername(name))[1] = auth.uid()::TEXT)
    WITH CHECK (bucket_id = 'recitations'
                AND (storage.foldername(name))[1] = auth.uid()::TEXT);
DROP POLICY IF EXISTS recitations_student_delete ON storage.objects;
CREATE POLICY recitations_student_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'recitations'
           AND (storage.foldername(name))[1] = auth.uid()::TEXT);

-- ربط التسجيل بالورد: الطالب صاحب الورد فقط، والمسار داخل مجلده.
CREATE OR REPLACE FUNCTION public.set_ward_audio(p_ward_id UUID, p_path TEXT)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_teacher UUID;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF v_ward.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الورد ليس وردك'; END IF;
    IF p_path NOT LIKE auth.uid()::TEXT || '/%' THEN
        RAISE EXCEPTION 'مسار التسجيل غير صالح';
    END IF;
    UPDATE public.wards SET audio_path = p_path WHERE id = p_ward_id
    RETURNING * INTO v_ward;
    SELECT teacher_id INTO v_teacher FROM public.profiles WHERE id = v_ward.student_id;
    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, ward_id)
        VALUES (v_teacher, 'ward_requested', 'أرسل طالبك تسميعًا صوتيًا', p_ward_id);
    END IF;
    RETURN v_ward;
END $$;

-- مراجعة المتشابهات: الطالب يعلّم الخطأ مصححًا ويُبلَّغ معلمه.
CREATE OR REPLACE FUNCTION public.mark_mutashabihat_reviewed(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE; v_teacher UUID;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.category <> 'mutashabihat' THEN RAISE EXCEPTION 'هذا الخطأ ليس من المتشابهات'; END IF;
    IF v_err.status = 'open' THEN
        UPDATE public.errors SET status = 'corrected', corrected_at = now()
         WHERE id = p_error_id RETURNING * INTO v_err;
    END IF;
    SELECT teacher_id INTO v_teacher FROM public.profiles WHERE id = v_err.student_id;
    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, body, ward_id)
        VALUES (v_teacher, 'error_corrected', 'راجع طالبك موضع متشابهات',
                COALESCE(v_err.word_text, ''), v_err.ward_id);
    END IF;
    RETURN v_err;
END $$;

REVOKE ALL ON FUNCTION public.set_ward_audio(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_mutashabihat_reviewed(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_ward_audio(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_mutashabihat_reviewed(UUID) TO authenticated;

-- منح صلاحيات الجداول للمستخدمين المسجلين (RLS تحكم الصفوف بعدها)
GRANT SELECT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT SELECT, DELETE ON public.invites TO authenticated;
GRANT SELECT, UPDATE ON public.plans TO authenticated;
GRANT SELECT ON public.wards TO authenticated;
GRANT SELECT, INSERT ON public.errors TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rewards TO authenticated;
GRANT SELECT, UPDATE ON public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.adhkar_progress TO authenticated;

-- ===========================================================================
-- تحديثات التطبيق: إصدارات APK يفحصها التطبيق عند الفتح
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.app_releases (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_code INTEGER NOT NULL UNIQUE CHECK (version_code >= 1),
    version_name TEXT NOT NULL,
    apk_url      TEXT NOT NULL,
    notes        TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS app_releases_select ON public.app_releases;
CREATE POLICY app_releases_select ON public.app_releases FOR SELECT TO anon, authenticated
    USING (TRUE);
DROP POLICY IF EXISTS app_releases_write ON public.app_releases;
CREATE POLICY app_releases_write ON public.app_releases FOR ALL TO authenticated
    USING (public.is_admin()) WITH CHECK (public.is_admin());
GRANT SELECT ON public.app_releases TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.app_releases TO authenticated;

-- Bucket عام لملفات APK: قراءة للجميع، كتابة للمدير فقط.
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

-- إصلاح: دعوة طالب من المدير دون معلم محدد مسموحة (يُسند المعلم لاحقًا)
ALTER TABLE public.invites DROP CONSTRAINT IF EXISTS invites_check;

-- ===========================================================================
-- تعيين معلم اختياري عند إنشاء دعوة طالب من المدير
-- (قسم مستقل آمن لإعادة التشغيل؛ يكفي تشغيله وحده على مشروع قائم)
-- ===========================================================================
DROP FUNCTION IF EXISTS public.create_invite(TEXT);
CREATE OR REPLACE FUNCTION public.create_invite(p_role TEXT, p_teacher_id UUID DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_me public.profiles%ROWTYPE;
    v_token TEXT;
BEGIN
    SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND OR NOT v_me.is_active THEN
        RAISE EXCEPTION 'حسابك غير مهيأ بعد';
    END IF;
    IF p_role = 'teacher' AND v_me.role <> 'admin' THEN
        RAISE EXCEPTION 'دعوة المعلم من المدير فقط';
    END IF;
    IF p_role = 'student' AND v_me.role NOT IN ('teacher', 'admin') THEN
        RAISE EXCEPTION 'دعوة الطالب من المعلم أو المدير فقط';
    END IF;
    IF p_role NOT IN ('teacher', 'student') THEN
        RAISE EXCEPTION 'دور الدعوة غير صحيح';
    END IF;
    IF p_teacher_id IS NOT NULL THEN
        IF p_role <> 'student' OR v_me.role <> 'admin' THEN
            RAISE EXCEPTION 'اختيار معلم الطالب المدعو للمدير فقط';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.profiles
                       WHERE id = p_teacher_id AND role = 'teacher' AND is_active) THEN
            RAISE EXCEPTION 'المعلم المختار غير موجود أو موقوف';
        END IF;
    END IF;
    v_token := encode(gen_random_bytes(24), 'hex');
    INSERT INTO public.invites (token_hash, role, teacher_id, created_by)
    VALUES (encode(digest(v_token, 'sha256'), 'hex'), p_role,
            CASE WHEN p_role = 'student' AND v_me.role = 'teacher' THEN v_me.id
                 WHEN p_role = 'student' THEN p_teacher_id END,
            v_me.id);
    RETURN v_token;
END $$;
REVOKE ALL ON FUNCTION public.create_invite(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invite(TEXT, UUID) TO authenticated;

-- ===== تعديل الخطة: إعادة حساب المتبقي فقط دون مساس بالسجلات =====
-- تُحفظ كما هي: الأوراد المعتمدة، وطلبات التسميع القائمة (requested/needs_repeat)،
-- وأي ورد مرتبط بخطأ أو تسجيل صوتي. تُحذف فقط الأوراد المقفولة/الجاهزة
-- الخالية من الأخطاء والتسجيلات، وتُولَّد أوراد جديدة للنطاق المعدَّل
-- متخطيةً صفحات الأوراد المحفوظة. الأخطاء والمكافآت لا تُمس أصلًا.
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'ward_approved', 'ward_needs_repeat', 'far_review_due',
    'error_corrected', 'reward_earned', 'invite', 'system', 'plan_updated'));
CREATE OR REPLACE FUNCTION public.update_plan_with_wards(
    p_plan_id UUID,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT;
    v_due DATE;
    v_from INT; v_to INT;
    v_preserved INT;
    v_open INT;
    v_last_due DATE;
    v_first_new BOOLEAN := TRUE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
BEGIN
    SELECT * INTO v_plan FROM public.plans WHERE id = p_plan_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطة غير موجودة'; END IF;
    IF NOT (public.is_teacher_of(v_plan.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'تعديل الخطة لمعلم الطالب أو المدير فقط';
    END IF;
    IF p_amount NOT IN ('half_page', 'full_page', 'two_pages', 'quarter_juz') THEN
        RAISE EXCEPTION 'مقدار الورد غير صحيح';
    END IF;
    IF p_direction NOT IN ('ascending', 'descending') THEN
        RAISE EXCEPTION 'اتجاه الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    -- الأوراد المحفوظة: معتمدة/قيد التسميع/مرتبطة بخطأ أو تسجيل
    SELECT COUNT(*), COALESCE(MAX(seq), 0), MAX(due_on),
           COUNT(*) FILTER (WHERE status IN ('requested', 'needs_repeat', 'ready'))
      INTO v_preserved, v_seq, v_last_due, v_open
      FROM public.wards w
     WHERE w.plan_id = p_plan_id
       AND (w.status IN ('approved', 'requested', 'needs_repeat')
            OR w.audio_path IS NOT NULL
            OR EXISTS (SELECT 1 FROM public.errors e WHERE e.ward_id = w.id));

    -- حذف المتبقي القابل لإعادة الحساب فقط
    DELETE FROM public.wards w
     WHERE w.plan_id = p_plan_id
       AND w.status IN ('locked', 'ready')
       AND w.audio_path IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.errors e WHERE e.ward_id = w.id);

    UPDATE public.plans
       SET surah_from = p_surah_from, surah_to = p_surah_to,
           page_from = v_lo, page_to = v_hi, amount = p_amount,
           days = p_days, direction = p_direction,
           starts_on = CASE WHEN v_preserved = 0 THEN p_starts_on ELSE starts_on END,
           updated_at = now()
     WHERE id = p_plan_id
     RETURNING * INTO v_plan;

    -- بداية تواريخ المتبقي: التاريخ المختار، أو بعد آخر ورد محفوظ/اليوم أيهما أبعد
    v_due := p_starts_on;
    IF v_preserved > 0 THEN
        v_due := GREATEST(v_due, v_last_due + 1, v_today);
    END IF;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        -- تخطي ما تغطيه الأوراد المحفوظة حتى لا يتكرر ورد معتمد/قائم
        IF NOT EXISTS (
            SELECT 1 FROM public.wards w
             WHERE w.plan_id = p_plan_id
               AND w.page_from <= v_to AND w.page_to >= v_from) THEN
            v_seq := v_seq + 1;
            WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
                v_due := v_due + 1;
            END LOOP;
            INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
            VALUES (p_plan_id, v_plan.student_id, v_seq, v_from, v_to, v_due,
                    CASE WHEN v_first_new AND v_open = 0 THEN 'ready' ELSE 'locked' END);
            v_first_new := FALSE;
            v_due := v_due + 1;
        END IF;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 4000;  -- حماية من حلقة لا نهائية
    END LOOP;

    UPDATE public.plans
       SET ends_on = (SELECT MAX(due_on) FROM public.wards WHERE plan_id = p_plan_id),
           updated_at = now()
     WHERE id = p_plan_id
     RETURNING * INTO v_plan;

    INSERT INTO public.notifications (user_id, type, title)
    VALUES (v_plan.student_id, 'plan_updated', 'عدّل معلمك خطتك، راجع أورادك المتبقية');
    RETURN v_plan;
END $$;
REVOKE ALL ON FUNCTION public.update_plan_with_wards(UUID, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_plan_with_wards(UUID, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;

-- ===========================================================================
-- وجهات الإشعارات ووقت إرسال التسميع الصوتي
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم (أو المخطط كاملًا) على مشروع
-- Supabase حتى تحمل الإشعارات الجديدة plan_id/reward_id ويُحفظ وقت الإرسال.
-- التطبيق يعمل قبل التنفيذ أيضًا بالاعتماد على ward_id الحالي.
-- ===========================================================================
ALTER TABLE public.wards
    ADD COLUMN IF NOT EXISTS audio_sent_at TIMESTAMPTZ;
UPDATE public.wards
   SET audio_sent_at = COALESCE(audio_sent_at, updated_at)
 WHERE audio_path IS NOT NULL AND audio_sent_at IS NULL;

ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS plan_id UUID REFERENCES public.plans(id) ON DELETE SET NULL;
ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS reward_id UUID REFERENCES public.rewards(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_ward
    ON public.notifications(ward_id) WHERE ward_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_plan
    ON public.notifications(plan_id) WHERE plan_id IS NOT NULL;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'audio_recitation', 'ward_approved', 'ward_needs_repeat',
    'far_review_due', 'error_corrected', 'reward_earned',
    'invite', 'system', 'plan_updated'));

-- إثراء أي إشعار قديم/جديد يحمل ward_id بخطة الورد تلقائيًا.
CREATE OR REPLACE FUNCTION public.enrich_notification_destination()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.plan_id IS NULL AND NEW.ward_id IS NOT NULL THEN
        SELECT w.plan_id INTO NEW.plan_id
          FROM public.wards w WHERE w.id = NEW.ward_id;
    END IF;
    IF NEW.plan_id IS NULL AND NEW.type = 'plan_updated' THEN
        SELECT p.id INTO NEW.plan_id
          FROM public.plans p
         WHERE p.student_id = NEW.user_id
         ORDER BY p.updated_at DESC NULLS LAST, p.created_at DESC
         LIMIT 1;
    END IF;
    IF NEW.plan_id IS NULL AND NEW.type = 'far_review_due' THEN
        SELECT p.id INTO NEW.plan_id
          FROM public.plans p
         WHERE p.student_id = NEW.user_id AND p.type = 'far_review'
         ORDER BY p.created_at DESC
         LIMIT 1;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_enrich_notification_destination ON public.notifications;
CREATE TRIGGER trg_enrich_notification_destination
BEFORE INSERT ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.enrich_notification_destination();

-- ربط التسجيل بالورد مع وقت الإرسال وإشعار صوتي مميز يحمل الورد والخطة.
CREATE OR REPLACE FUNCTION public.set_ward_audio(p_ward_id UUID, p_path TEXT)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_teacher UUID;
    v_student_name TEXT;
    v_plan_type TEXT;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF v_ward.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الورد ليس وردك'; END IF;
    IF p_path NOT LIKE auth.uid()::TEXT || '/%' THEN
        RAISE EXCEPTION 'مسار التسجيل غير صالح';
    END IF;

    UPDATE public.wards
       SET audio_path = p_path, audio_sent_at = now()
     WHERE id = p_ward_id
    RETURNING * INTO v_ward;

    SELECT teacher_id, name INTO v_teacher, v_student_name
      FROM public.profiles WHERE id = v_ward.student_id;
    SELECT type INTO v_plan_type FROM public.plans WHERE id = v_ward.plan_id;

    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications
            (user_id, type, title, body, ward_id, plan_id)
        VALUES (
            v_teacher, 'audio_recitation', 'وصل تسميع صوتي جديد',
            COALESCE(v_student_name, 'طالبك') || ' أرسل تسميعه لورد ' ||
                v_ward.seq::TEXT || ' (الصفحات ' || v_ward.page_from::TEXT ||
                '–' || v_ward.page_to::TEXT || '). اضغط لفتح جلسة التسميع.',
            p_ward_id, v_ward.plan_id);
    END IF;
    RETURN v_ward;
END $$;
REVOKE ALL ON FUNCTION public.set_ward_audio(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_ward_audio(UUID, TEXT) TO authenticated;

-- إشعار مكافأة يحمل reward_id حتى يفتح الضغط صفحة المكافآت.
CREATE OR REPLACE FUNCTION public.notify_reward_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO public.notifications
            (user_id, type, title, body, reward_id)
        VALUES (
            NEW.student_id, 'reward_earned',
            CASE WHEN NEW.status = 'given' THEN 'مُنحت مكافأة جديدة'
                 WHEN NEW.status = 'earned' THEN 'استحققت مكافأة'
                 ELSE 'مكافأة أسبوعية جديدة' END,
            NEW.title || COALESCE(' · ' || NULLIF(NEW.description, ''), ''),
            NEW.id);
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_notify_reward_change ON public.rewards;
CREATE TRIGGER trg_notify_reward_change
AFTER INSERT OR UPDATE OF status ON public.rewards
FOR EACH ROW EXECUTE FUNCTION public.notify_reward_change();

-- ===========================================================================
-- حذف التسميع الصوتي بيد المعلم/المدير
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم على مشروع Supabase حتى يعمل
-- زر «حذف التسجيل»؛ قبله يعرض التطبيق تنبيهًا بذلك بدل الفشل الصامت.
-- ===========================================================================
ALTER TABLE public.wards
    ADD COLUMN IF NOT EXISTS audio_sent_at TIMESTAMPTZ;
ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS plan_id UUID REFERENCES public.plans(id) ON DELETE SET NULL;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'audio_recitation', 'audio_deleted', 'ward_approved',
    'ward_needs_repeat', 'far_review_due', 'error_corrected', 'reward_earned',
    'invite', 'system', 'plan_updated'));

-- المعلم/المدير يحذف ملف تسجيل طالبِه من Storage (الطالب يحذف ملفاته أصلًا).
DROP POLICY IF EXISTS recitations_teacher_delete ON storage.objects;
CREATE POLICY recitations_teacher_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'recitations'
           AND (public.is_admin()
                OR public.is_teacher_of(((storage.foldername(name))[1])::UUID)));

-- مسح ربط التسجيل بالورد وإشعار الطالب، وإرجاع مسار الملف ليحذفه التطبيق
-- من Storage. المنفذ: مدير أو معلم الطالب فقط.
CREATE OR REPLACE FUNCTION public.delete_ward_audio(p_ward_id UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_old_path TEXT;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF NOT (public.is_admin() OR public.is_teacher_of(v_ward.student_id)) THEN
        RAISE EXCEPTION 'حذف التسجيل للمعلم أو المدير فقط';
    END IF;
    IF v_ward.audio_path IS NULL THEN
        RAISE EXCEPTION 'لا يوجد تسجيل صوتي لهذا الورد';
    END IF;
    v_old_path := v_ward.audio_path;

    UPDATE public.wards
       SET audio_path = NULL, audio_sent_at = NULL
     WHERE id = p_ward_id;

    INSERT INTO public.notifications (user_id, type, title, body, ward_id, plan_id)
    VALUES (
        v_ward.student_id, 'audio_deleted', 'حُذف تسجيلك الصوتي',
        'حذف معلمك تسجيلك لورد ' || v_ward.seq::TEXT ||
        ' (الصفحات ' || v_ward.page_from::TEXT || '–' ||
        v_ward.page_to::TEXT || '). يمكنك تسجيل تسميع جديد وإرساله.',
        p_ward_id, v_ward.plan_id);
    RETURN v_old_path;
END $$;
REVOKE ALL ON FUNCTION public.delete_ward_audio(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_ward_audio(UUID) TO authenticated;

-- ===========================================================================
-- تسجيل الخطأ على الكلمة نفسها: verse_key + مواضع الكلمات
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم على مشروع Supabase حتى تُحفظ
-- أعمدة verse_key/word_position_from/word_position_to؛ قبله يحفظ التطبيق
-- الخطأ بالحقول القديمة وينبّه لذلك. لا إحداثيات x/y: marker_x/marker_y
-- غير موجودة في الجدول ولا تُستخدم.
-- ===========================================================================
ALTER TABLE public.errors
    ADD COLUMN IF NOT EXISTS verse_key TEXT,
    ADD COLUMN IF NOT EXISTS word_position_from INTEGER CHECK (word_position_from >= 1),
    ADD COLUMN IF NOT EXISTS word_position_to INTEGER CHECK (word_position_to >= 1);
CREATE INDEX IF NOT EXISTS idx_errors_verse_key ON public.errors(verse_key);

-- ===========================================================================
-- جلسة التسميع المباشرة (مكالمة صوتية حية WebRTC)
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم على مشروع Supabase حتى يعمل زر
-- «ابدأ جلسة تسميع مباشرة»؛ قبله يعرض التطبيق تنبيهًا بذلك.
-- الصوت ينتقل بين الجهازين مباشرة ولا يمر بقاعدة البيانات؛ هنا فقط
-- سجل الجلسة ورمز قناة الإشارة العشوائي وإشعار المعلم.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.live_sessions (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ward_id    UUID NOT NULL REFERENCES public.wards(id) ON DELETE CASCADE,
    student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    teacher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    room_token TEXT NOT NULL UNIQUE,
    status     TEXT NOT NULL DEFAULT 'waiting'
               CHECK (status IN ('waiting','active','ended')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at TIMESTAMPTZ,
    ended_at   TIMESTAMPTZ
);
-- جلسة واحدة منتظرة/جارية لكل ورد في الوقت نفسه.
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_sessions_one_open
    ON public.live_sessions(ward_id) WHERE status IN ('waiting','active');
CREATE INDEX IF NOT EXISTS idx_live_sessions_student
    ON public.live_sessions(student_id, created_at DESC);

ALTER TABLE public.live_sessions ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.live_sessions TO authenticated;
-- القراءة: الطالب صاحب الورد ومعلمه والمدير فقط (رمز القناة لا يصل لغيرهم).
-- لا كتابة مباشرة إطلاقًا: الإنشاء/الانضمام/الإنهاء عبر الدوال أدناه.
DROP POLICY IF EXISTS live_sessions_select ON public.live_sessions;
CREATE POLICY live_sessions_select ON public.live_sessions FOR SELECT TO authenticated
    USING (public.can_see_student(student_id));

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'audio_recitation', 'audio_deleted', 'ward_approved',
    'ward_needs_repeat', 'far_review_due', 'error_corrected', 'reward_earned',
    'invite', 'system', 'plan_updated', 'live_session'));

-- إغلاق الجلسات المعلقة (انتظار تجاوز ١٥ دقيقة أو مكالمة تجاوزت ٣ ساعات).
CREATE OR REPLACE FUNCTION public.expire_live_sessions()
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    UPDATE public.live_sessions
       SET status = 'ended', ended_at = now()
     WHERE (status = 'waiting' AND created_at < now() - interval '15 minutes')
        OR (status = 'active'  AND created_at < now() - interval '3 hours')
$$;
REVOKE ALL ON FUNCTION public.expire_live_sessions() FROM PUBLIC, anon, authenticated;

-- الطالب يبدأ جلسة مباشرة لورده: ينشئ رمز قناة عشوائيًا، يجعل الورد
-- «مطلوبًا»، ويُشعر معلمه (أو المديرين إن لم يكن له معلم).
CREATE OR REPLACE FUNCTION public.start_live_session(p_ward_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_teacher UUID;
    v_student_name TEXT;
    v_teacher_name TEXT;
    v_plan_type TEXT;
    v_session public.live_sessions%ROWTYPE;
BEGIN
    PERFORM public.expire_live_sessions();
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'بدء الجلسة المباشرة لصاحب الورد فقط';
    END IF;
    IF v_ward.status NOT IN ('ready','requested','needs_repeat') THEN
        RAISE EXCEPTION 'هذا الورد غير متاح للتسميع الآن';
    END IF;
    IF EXISTS (SELECT 1 FROM public.live_sessions
                WHERE ward_id = p_ward_id AND status IN ('waiting','active')) THEN
        RAISE EXCEPTION 'توجد جلسة مباشرة جارية لهذا الورد أصلًا';
    END IF;

    SELECT teacher_id, name INTO v_teacher, v_student_name
      FROM public.profiles WHERE id = v_ward.student_id;
    SELECT name INTO v_teacher_name FROM public.profiles WHERE id = v_teacher;
    SELECT type INTO v_plan_type FROM public.plans WHERE id = v_ward.plan_id;

    INSERT INTO public.live_sessions (ward_id, student_id, teacher_id, room_token)
    VALUES (p_ward_id, v_ward.student_id, v_teacher,
            replace(gen_random_uuid()::TEXT, '-', ''))
    RETURNING * INTO v_session;

    IF v_ward.status IN ('ready','needs_repeat') THEN
        UPDATE public.wards
           SET status = 'requested', requested_at = now()
         WHERE id = p_ward_id;
    END IF;

    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, body, ward_id, plan_id)
        VALUES (v_teacher, 'live_session', 'طالبك يسمّع مباشرة الآن',
            COALESCE(v_student_name, 'طالبك') || ' بدأ جلسة تسميع مباشرة لورد ' ||
            v_ward.seq::TEXT || ' (الصفحات ' || v_ward.page_from::TEXT ||
            '–' || v_ward.page_to::TEXT || '). اضغط للانضمام وسماعه لحظيًا.',
            p_ward_id, v_ward.plan_id);
    ELSE
        INSERT INTO public.notifications (user_id, type, title, body, ward_id, plan_id)
        SELECT id, 'live_session', 'طالب يسمّع مباشرة الآن',
            COALESCE(v_student_name, 'طالب') || ' بدأ جلسة تسميع مباشرة لورد ' ||
            v_ward.seq::TEXT || ' (الصفحات ' || v_ward.page_from::TEXT ||
            '–' || v_ward.page_to::TEXT || '). اضغط للانضمام وسماعه لحظيًا.',
            p_ward_id, v_ward.plan_id
          FROM public.profiles WHERE role = 'admin' AND is_active;
    END IF;

    RETURN to_jsonb(v_session) || jsonb_build_object(
        'teacher_name', COALESCE(v_teacher_name, 'المعلم'),
        'student_name', COALESCE(v_student_name, 'الطالب'));
END $$;
REVOKE ALL ON FUNCTION public.start_live_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_live_session(UUID) TO authenticated;

-- المعلم (أو المدير) ينضم لجلسة منتظرة لورد طالبِه.
CREATE OR REPLACE FUNCTION public.join_live_session(p_ward_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_session public.live_sessions%ROWTYPE;
    v_student_name TEXT;
BEGIN
    PERFORM public.expire_live_sessions();
    SELECT * INTO v_session FROM public.live_sessions
     WHERE ward_id = p_ward_id AND status IN ('waiting','active')
     ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'لا توجد جلسة مباشرة منتظرة لهذا الورد';
    END IF;
    IF NOT (public.is_admin() OR public.is_teacher_of(v_session.student_id)) THEN
        RAISE EXCEPTION 'الانضمام للجلسة المباشرة لمعلم الطالب أو المدير فقط';
    END IF;
    UPDATE public.live_sessions
       SET status = 'active', started_at = COALESCE(started_at, now())
     WHERE id = v_session.id
    RETURNING * INTO v_session;
    SELECT name INTO v_student_name FROM public.profiles WHERE id = v_session.student_id;
    RETURN to_jsonb(v_session) || jsonb_build_object(
        'student_name', COALESCE(v_student_name, 'الطالب'));
END $$;
REVOKE ALL ON FUNCTION public.join_live_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_live_session(UUID) TO authenticated;

-- أي طرف في الجلسة (الطالب/معلمه/المدير) ينهيها.
CREATE OR REPLACE FUNCTION public.end_live_session(p_session_id UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_session public.live_sessions%ROWTYPE;
BEGIN
    SELECT * INTO v_session FROM public.live_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    IF NOT public.can_see_student(v_session.student_id) THEN
        RAISE EXCEPTION 'إنهاء الجلسة لأطرافها فقط';
    END IF;
    UPDATE public.live_sessions
       SET status = 'ended', ended_at = COALESCE(ended_at, now())
     WHERE id = p_session_id;
END $$;
REVOKE ALL ON FUNCTION public.end_live_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.end_live_session(UUID) TO authenticated;

-- ===========================================================================
-- مصحف الطالب الفارغ في الجلسة المباشرة: الآيات التي أظهرها المعلم
-- آمن لإعادة التشغيل. الطالب يرى الصفحة فارغة، والمعلم يُظهر آية آية؛
-- الحالة تُبث عبر قناة الجلسة وتُحفظ هنا حتى تصل لو أُعيد فتح الشاشة.
-- ===========================================================================
ALTER TABLE public.live_sessions
    ADD COLUMN IF NOT EXISTS revealed_ayahs JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS revealed_updated_at TIMESTAMPTZ;

-- المعلم (أو المدير) فقط يحدّث الآيات المُظهَرة لجلسة طالبِه المفتوحة.
CREATE OR REPLACE FUNCTION public.set_live_revealed_ayahs(
    p_session_id UUID, p_revealed_ayahs JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_session public.live_sessions%ROWTYPE;
    v_revealed JSONB;
BEGIN
    IF p_revealed_ayahs IS NULL OR jsonb_typeof(p_revealed_ayahs) <> 'array'
       OR jsonb_array_length(p_revealed_ayahs) > 1000 THEN
        RAISE EXCEPTION 'قائمة الآيات المُظهَرة غير صالحة';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_revealed_ayahs) AS vk
                WHERE vk !~ '^[0-9]{1,3}:[0-9]{1,3}$') THEN
        RAISE EXCEPTION 'صيغة مفتاح آية غير صالحة';
    END IF;
    -- إزالة التكرار مع حفظ ترتيب الإظهار.
    SELECT COALESCE(jsonb_agg(vk ORDER BY ord), '[]'::jsonb) INTO v_revealed
      FROM (SELECT vk, MIN(ord) AS ord
              FROM jsonb_array_elements_text(p_revealed_ayahs)
                   WITH ORDINALITY AS t(vk, ord)
             GROUP BY vk) dedup;

    SELECT * INTO v_session FROM public.live_sessions
     WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الجلسة المباشرة غير موجودة'; END IF;
    IF v_session.status NOT IN ('waiting','active') THEN
        RAISE EXCEPTION 'الجلسة المباشرة منتهية';
    END IF;
    IF NOT (public.is_admin() OR public.is_teacher_of(v_session.student_id)) THEN
        RAISE EXCEPTION 'إظهار الآيات لمعلم الطالب أو المدير فقط';
    END IF;

    UPDATE public.live_sessions
       SET revealed_ayahs = v_revealed, revealed_updated_at = now()
     WHERE id = p_session_id
    RETURNING * INTO v_session;
    RETURN jsonb_build_object(
        'revealed_ayahs', v_session.revealed_ayahs,
        'revealed_updated_at', v_session.revealed_updated_at);
END $$;
REVOKE ALL ON FUNCTION public.set_live_revealed_ayahs(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_live_revealed_ayahs(UUID, JSONB) TO authenticated;

-- ===========================================================================
-- وضع «رفيقي»: طالب يحفظ بنفسه دون معلم
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم على مشروع Supabase حتى يعمل
-- التسجيل دون دعوة وإنشاء الخطط والاعتماد الذاتي؛ قبله يعرض التطبيق
-- تنبيهًا صريحًا بذلك ولا يتأثر تسجيل الدعوة القائم.
-- القواعد:
--   * profiles.self_mode = TRUE لطالب بلا معلم فقط (teacher_id فارغ).
--   * الاعتماد/الإعادة/إنشاء الخطة ذاتيًا لصاحب «رفيقي» وحده؛ طالب مع
--     معلم لا يستطيع اعتماد نفسه لأن كل دالة تتحقق من self_mode وملكية
--     الورد، وself_mode لا يُغيَّر بتحديث مباشر (حارس الملف الشخصي).
--   * قواعد الورد المقفول وحجب المراجعة البعيدة المستحقة كما هي تمامًا.
--   * الربط بمعلم لاحقًا بدعوة طالب عادية دون فقد أي تقدم: يصبح
--     teacher_id هو معلم الدعوة وينطفئ self_mode في نفس العملية.
-- ===========================================================================
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS self_mode BOOLEAN NOT NULL DEFAULT FALSE;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_self_mode_check') THEN
        ALTER TABLE public.profiles ADD CONSTRAINT profiles_self_mode_check
            CHECK (NOT self_mode OR (role = 'student' AND teacher_id IS NULL));
    END IF;
END $$;

-- هل هذا الطالب في وضع «رفيقي» (بلا معلم)؟
CREATE OR REPLACE FUNCTION public.is_self_student(p_student UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles
                   WHERE id = p_student AND role = 'student'
                     AND self_mode AND teacher_id IS NULL AND is_active)
$$;

-- حارس الملف الشخصي: يشمل self_mode، ويسمح لدوال رفيقي الموثوقة فقط
-- (security definer تضع علامة جلسة محلية) بتغيير المعلم/الوضع عند الربط.
CREATE OR REPLACE FUNCTION public.guard_profile_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF (NEW.role <> OLD.role
        OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
        OR NEW.self_mode IS DISTINCT FROM OLD.self_mode)
       AND auth.uid() IS NOT NULL
       AND COALESCE(current_setting('rattel.allow_profile_guard', TRUE), '') <> '1'
       AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin') THEN
        RAISE EXCEPTION 'لا يمكن تغيير الدور أو المعلم أو وضع رفيقي إلا بواسطة المدير';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_profile ON public.profiles;
CREATE TRIGGER trg_guard_profile BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role();

-- تسجيل «رفيقي» دون دعوة: ملف طالب بلا معلم لحساب مصادقة قائم بلا ملف.
CREATE OR REPLACE FUNCTION public.register_self_student(p_name TEXT DEFAULT '')
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_profile public.profiles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()) THEN
        RAISE EXCEPTION 'حسابك مهيأ بالفعل';
    END IF;
    INSERT INTO public.profiles (id, role, name, teacher_id, self_mode)
    VALUES (auth.uid(), 'student', COALESCE(p_name, ''), NULL, TRUE)
    RETURNING * INTO v_profile;
    RETURN v_profile;
END $$;

-- إنشاء الخطة: نفس توليد الأوراد، مع السماح لصاحب «رفيقي» بإنشاء خطته
-- لنفسه فقط (p_student_id = هو). طالب مع معلم يبقى ممنوعًا.
CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()
            OR (p_student_id = auth.uid() AND public.is_self_student(p_student_id))) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

-- غلاف صريح لواجهة «رفيقي»: خطتي لنفسي فقط.
CREATE OR REPLACE FUNCTION public.create_self_plan(
    p_type TEXT, p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'إنشاء الخطة ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    RETURN public.create_plan_with_wards(auth.uid(), p_type, p_page_from, p_page_to,
        p_amount, p_days, p_direction, p_starts_on, p_surah_from, p_surah_to);
END $$;

-- تسجيل خطأ ذاتي في وردي: خطأ حقيقي بأنواعه وموضعه، يظهر في مراجعة أخطائي.
CREATE OR REPLACE FUNCTION public.record_self_error(
    p_ward_id UUID, p_page INT, p_surah INT, p_ayah INT,
    p_word_text TEXT, p_category TEXT,
    p_verse_key TEXT DEFAULT NULL,
    p_word_position_from INT DEFAULT NULL,
    p_word_position_to INT DEFAULT NULL,
    p_note TEXT DEFAULT NULL)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_err public.errors%ROWTYPE;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'تسجيل الخطأ ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id;
    IF NOT FOUND OR v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'هذا الورد ليس وردك';
    END IF;
    IF v_ward.status NOT IN ('ready', 'requested', 'needs_repeat') THEN
        RAISE EXCEPTION 'لا تُسجَّل أخطاء على ورد مقفول أو معتمد';
    END IF;
    INSERT INTO public.errors (ward_id, student_id, page, surah, ayah, word_index,
                               word_text, category, note, created_by,
                               verse_key, word_position_from, word_position_to)
    VALUES (p_ward_id, auth.uid(), p_page, p_surah, p_ayah,
            CASE WHEN p_word_position_from IS NULL THEN NULL ELSE p_word_position_from - 1 END,
            p_word_text, p_category, p_note, auth.uid(),
            p_verse_key, p_word_position_from, p_word_position_to)
    RETURNING * INTO v_err;
    RETURN v_err;
END $$;

-- اعتماد الإتقان: معلم الطالب/المدير، أو صاحب «رفيقي» لورده وحده.
-- حجب الخطأ المفتوح والمراجعة البعيدة المستحقة كما هو دون تغيير.
CREATE OR REPLACE FUNCTION public.approve_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
    v_mastered INT;
    v_self BOOLEAN;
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
    IF EXISTS (SELECT 1 FROM public.errors
               WHERE ward_id = p_ward_id AND status IN ('open', 'corrected')) THEN
        RAISE EXCEPTION 'يوجد خطأ مفتوح يحجب اعتماد الإتقان';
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

-- طلب الإعادة: معلم الطالب/المدير، أو صاحب «رفيقي» لورده وحده.
CREATE OR REPLACE FUNCTION public.repeat_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_self BOOLEAN;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    v_self := v_ward.student_id = auth.uid() AND public.is_self_student(v_ward.student_id);
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin() OR v_self) THEN
        RAISE EXCEPTION 'قرار الإعادة من معلم الطالب فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار القرار';
    END IF;
    UPDATE public.wards
       SET status = 'needs_repeat', decided_at = now(), decided_by = auth.uid(),
           decision_note = p_note
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    INSERT INTO public.notifications (user_id, type, title, body, ward_id)
    VALUES (v_ward.student_id, 'ward_needs_repeat',
            CASE WHEN v_self THEN 'قررتَ إعادة الورد' ELSE 'طلب معلمك إعادة الورد' END,
            p_note, p_ward_id);
    RETURN v_ward;
END $$;

-- تصحيح الخطأ: طالب مع معلم ينتظر اعتماد معلمه كما هو؛ صاحب «رفيقي»
-- لا معلم له فيُعتمد تصحيحه مباشرة حتى لا يحجب اعتماد ورده للأبد.
CREATE OR REPLACE FUNCTION public.correct_error(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.status <> 'open' THEN RAISE EXCEPTION 'الخطأ ليس مفتوحًا'; END IF;
    IF public.is_self_student(auth.uid()) THEN
        UPDATE public.errors
           SET status = 'approved', corrected_at = now(),
               approved_at = now(), approved_by = auth.uid()
         WHERE id = p_error_id RETURNING * INTO v_err;
    ELSE
        UPDATE public.errors SET status = 'corrected', corrected_at = now()
         WHERE id = p_error_id RETURNING * INTO v_err;
    END IF;
    RETURN v_err;
END $$;

-- ربط صاحب «رفيقي» بمعلم لاحقًا بدعوة طالب عادية، دون فقد أي تقدم.
CREATE OR REPLACE FUNCTION public.link_teacher_invite(p_token TEXT)
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_invite public.invites%ROWTYPE;
    v_profile public.profiles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'الربط بمعلم لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_invite FROM public.invites
     WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
       AND role = 'student' AND teacher_id IS NOT NULL
       AND used_at IS NULL AND expires_at > now()
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'رمز دعوة المعلم غير صالح أو منتهٍ'; END IF;

    PERFORM set_config('rattel.allow_profile_guard', '1', TRUE);
    UPDATE public.profiles
       SET teacher_id = v_invite.teacher_id, self_mode = FALSE
     WHERE id = auth.uid()
    RETURNING * INTO v_profile;
    PERFORM set_config('rattel.allow_profile_guard', '', TRUE);

    UPDATE public.invites SET used_at = now(), used_by = auth.uid() WHERE id = v_invite.id;
    INSERT INTO public.notifications (user_id, type, title)
    VALUES (v_invite.teacher_id, 'invite', 'ارتبط بك طالب كان يحفظ بنفسه في وضع رفيقي');
    RETURN v_profile;
END $$;

REVOKE ALL ON FUNCTION public.is_self_student(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_self_student(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_self_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_self_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_teacher_invite(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_self_student(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_self_student(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_self_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_self_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_teacher_invite(TEXT) TO authenticated;

-- ===========================================================================
-- حزمة المعلم: حفظ درجة الورد تاريخيًا + التراجع عن آخر خطأ في الجلسة
-- آمن لإعادة التشغيل. يجب تنفيذ هذا القسم على مشروع Supabase حتى تُحفظ
-- الدرجة في قاعدة البيانات ويعمل حذف الخطأ؛ قبله تحسب الواجهة الدرجة من
-- الأخطاء وصفحات الورد بنفس معادلة شاشة النتيجة، ويعرض زر التراجع تنبيهًا
-- صريحًا بضرورة التنفيذ ولا يحذف شيئًا من الشاشة وحدها.
-- القواعد:
--   * الدرجة تُحفظ على الورد نفسه عند قرار المعلم (اعتماد/إعادة) فقط،
--     وبواسطة معلم الطالب أو المدير أو صاحب «رفيقي» لورده وحده.
--   * حذف الخطأ لمن سجّله بنفسه فقط (created_by) وهو معلم الطالب أو
--     المدير، وخطأ غير معتمد التصحيح، وورد لم يُعتمد بعد؛ لا سياسة حذف
--     عامة على جدول errors.
-- ===========================================================================
ALTER TABLE public.wards
    ADD COLUMN IF NOT EXISTS grade_score SMALLINT
        CHECK (grade_score IS NULL OR grade_score BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS grade_words INTEGER
        CHECK (grade_words IS NULL OR grade_words >= 0),
    ADD COLUMN IF NOT EXISTS grade_error_words INTEGER
        CHECK (grade_error_words IS NULL OR grade_error_words >= 0),
    ADD COLUMN IF NOT EXISTS grade_recorded_at TIMESTAMPTZ;

-- حفظ درجة الورد عند القرار: الدرجة محسوبة في الواجهة من كلمات الورد
-- وأخطائه (نفس معادلة شاشة النتيجة) لأن عدد كلمات الصفحة في بيانات
-- المصحف داخل التطبيق لا في قاعدة البيانات.
CREATE OR REPLACE FUNCTION public.record_ward_grade(
    p_ward_id UUID, p_score INT, p_words INT DEFAULT 0,
    p_error_words INT DEFAULT 0)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_self BOOLEAN;
BEGIN
    IF p_score IS NULL OR p_score < 0 OR p_score > 100
       OR COALESCE(p_words, 0) < 0 OR COALESCE(p_error_words, 0) < 0 THEN
        RAISE EXCEPTION 'قيم الدرجة غير صحيحة';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    v_self := v_ward.student_id = auth.uid()
              AND public.is_self_student(v_ward.student_id);
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin() OR v_self) THEN
        RAISE EXCEPTION 'حفظ الدرجة من معلم الطالب فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF v_ward.status NOT IN ('approved', 'needs_repeat') THEN
        RAISE EXCEPTION 'الدرجة تُحفظ بعد قرار الاعتماد أو الإعادة فقط';
    END IF;
    UPDATE public.wards
       SET grade_score = p_score, grade_words = COALESCE(p_words, 0),
           grade_error_words = COALESCE(p_error_words, 0),
           grade_recorded_at = now()
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    RETURN v_ward;
END $$;

-- التراجع عن خطأ سجّله المعلم في جلسته: حذف فعلي مقيد بمسجّله.
CREATE OR REPLACE FUNCTION public.delete_session_error(p_error_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE; v_ward_status TEXT;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.created_by <> auth.uid()
       OR NOT (public.is_teacher_of(v_err.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'حذف الخطأ لمن سجّله من معلمي الطالب فقط';
    END IF;
    IF v_err.status = 'approved' THEN
        RAISE EXCEPTION 'لا يُحذف خطأ اعتُمد تصحيحه';
    END IF;
    SELECT status INTO v_ward_status FROM public.wards WHERE id = v_err.ward_id;
    IF v_ward_status = 'approved' THEN
        RAISE EXCEPTION 'لا تُحذف أخطاء ورد معتمد';
    END IF;
    DELETE FROM public.errors WHERE id = p_error_id;
    RETURN jsonb_build_object('deleted', TRUE, 'error_id', v_err.id,
                              'ward_id', v_err.ward_id);
END $$;

REVOKE ALL ON FUNCTION public.record_ward_grade(UUID, INT, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_session_error(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_ward_grade(UUID, INT, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_session_error(UUID) TO authenticated;

-- ===========================================================================
-- إصلاح: تعارض أسماء الأعمدة مع متغيرات الإخراج في دوال رفيقي
-- (column "teacher_id" does not exist عند register_self_student)
-- آمن لإعادة التشغيل.
-- ===========================================================================
DROP FUNCTION IF EXISTS public.register_self_student(TEXT);
DROP FUNCTION IF EXISTS public.link_teacher_invite(TEXT);
CREATE OR REPLACE FUNCTION public.register_self_student(p_name TEXT DEFAULT '')
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_profile public.profiles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()) THEN
        RAISE EXCEPTION 'حسابك مهيأ بالفعل';
    END IF;
    INSERT INTO public.profiles (id, role, name, teacher_id, self_mode)
    VALUES (auth.uid(), 'student', COALESCE(p_name, ''), NULL, TRUE)
    RETURNING * INTO v_profile;
    RETURN v_profile;
END $$;

CREATE OR REPLACE FUNCTION public.link_teacher_invite(p_token TEXT)
RETURNS public.profiles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
#variable_conflict use_column
DECLARE
    v_invite public.invites%ROWTYPE;
    v_profile public.profiles%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'سجّل الدخول أولًا'; END IF;
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'الربط بمعلم لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_invite FROM public.invites
     WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex')
       AND role = 'student' AND teacher_id IS NOT NULL
       AND used_at IS NULL AND expires_at > now()
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'رمز دعوة المعلم غير صالح أو منتهٍ'; END IF;
    PERFORM set_config('rattel.allow_profile_guard', '1', TRUE);
    UPDATE public.profiles
       SET teacher_id = v_invite.teacher_id, self_mode = FALSE
     WHERE id = auth.uid()
    RETURNING * INTO v_profile;
    PERFORM set_config('rattel.allow_profile_guard', '', TRUE);
    UPDATE public.invites SET used_at = now(), used_by = auth.uid() WHERE id = v_invite.id;
    INSERT INTO public.notifications (user_id, type, title)
    VALUES (v_invite.teacher_id, 'invite', 'ارتبط بك طالب كان يحفظ بنفسه في وضع رفيقي');
    RETURN v_profile;
END $$;

REVOKE ALL ON FUNCTION public.register_self_student(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_teacher_invite(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_self_student(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_teacher_invite(TEXT) TO authenticated;


-- ===========================================================================
-- إصلاح: توقيعات قديمة مختلفة لدالتي رفيقي في قاعدة البيانات
-- (create_self_plan بتوقيع آخر فلا يجدها التطبيق) — حذف كل النسخ وإعادة الإنشاء
-- آمن لإعادة التشغيل.
-- ===========================================================================
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT oid::regprocedure AS sig FROM pg_proc
           WHERE proname IN ('create_self_plan','record_self_error')
             AND pronamespace = 'public'::regnamespace
  LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig || ' CASCADE';
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.create_self_plan(
    p_type TEXT, p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'إنشاء الخطة ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    RETURN public.create_plan_with_wards(auth.uid(), p_type, p_page_from, p_page_to,
        p_amount, p_days, p_direction, p_starts_on, p_surah_from, p_surah_to);
END $$;

CREATE OR REPLACE FUNCTION public.record_self_error(
    p_ward_id UUID, p_page INT, p_surah INT, p_ayah INT,
    p_word_text TEXT, p_category TEXT,
    p_verse_key TEXT DEFAULT NULL,
    p_word_position_from INT DEFAULT NULL,
    p_word_position_to INT DEFAULT NULL,
    p_note TEXT DEFAULT NULL)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_err public.errors%ROWTYPE;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'تسجيل الخطأ ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id;
    IF NOT FOUND OR v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'هذا الورد ليس وردك';
    END IF;
    IF v_ward.status NOT IN ('ready', 'requested', 'needs_repeat') THEN
        RAISE EXCEPTION 'لا تُسجَّل أخطاء على ورد مقفول أو معتمد';
    END IF;
    INSERT INTO public.errors (ward_id, student_id, page, surah, ayah, word_index,
                               word_text, category, note, created_by,
                               verse_key, word_position_from, word_position_to)
    VALUES (p_ward_id, auth.uid(), p_page, p_surah, p_ayah,
            CASE WHEN p_word_position_from IS NULL THEN NULL ELSE p_word_position_from - 1 END,
            p_word_text, p_category, p_note, auth.uid(),
            p_verse_key, p_word_position_from, p_word_position_to)
    RETURNING * INTO v_err;
    RETURN v_err;
END $$;

REVOKE ALL ON FUNCTION public.create_self_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_self_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_self_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_self_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- ===========================================================================
-- دوال رفيقي بأسماء فريدة: توقيعات create_self_plan/record_self_error في
-- قاعدة البيانات تتغير من مصدر خارجي، فلا يعتمد التطبيق عليها.
-- آمن لإعادة التشغيل.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.create_rafiqi_plan(
    p_type TEXT, p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'إنشاء الخطة ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    RETURN public.create_plan_with_wards(auth.uid(), p_type, p_page_from, p_page_to,
        p_amount, p_days, p_direction, p_starts_on, p_surah_from, p_surah_to);
END $$;

CREATE OR REPLACE FUNCTION public.record_rafiqi_error(
    p_ward_id UUID, p_page INT, p_surah INT, p_ayah INT,
    p_word_text TEXT, p_category TEXT,
    p_verse_key TEXT DEFAULT NULL,
    p_word_position_from INT DEFAULT NULL,
    p_word_position_to INT DEFAULT NULL,
    p_note TEXT DEFAULT NULL)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_err public.errors%ROWTYPE;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'تسجيل الخطأ ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id;
    IF NOT FOUND OR v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'هذا الورد ليس وردك';
    END IF;
    IF v_ward.status NOT IN ('ready', 'requested', 'needs_repeat') THEN
        RAISE EXCEPTION 'لا تُسجَّل أخطاء على ورد مقفول أو معتمد';
    END IF;
    INSERT INTO public.errors (ward_id, student_id, page, surah, ayah, word_index,
                               word_text, category, note, created_by,
                               verse_key, word_position_from, word_position_to)
    VALUES (p_ward_id, auth.uid(), p_page, p_surah, p_ayah,
            CASE WHEN p_word_position_from IS NULL THEN NULL ELSE p_word_position_from - 1 END,
            p_word_text, p_category, p_note, auth.uid(),
            p_verse_key, p_word_position_from, p_word_position_to)
    RETURNING * INTO v_err;
    RETURN v_err;
END $$;

REVOKE ALL ON FUNCTION public.create_rafiqi_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_rafiqi_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rafiqi_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_rafiqi_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- ===========================================================================
-- إصلاح نهائي: حذف كل نسخ دوال رفيقي الفريدة وإعادة إنشائها بالتوقيع الصحيح
-- ===========================================================================
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT oid::regprocedure AS sig FROM pg_proc
           WHERE proname IN ('create_rafiqi_plan','record_rafiqi_error')
             AND pronamespace = 'public'::regnamespace
  LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig || ' CASCADE';
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.create_rafiqi_plan(
    p_type TEXT, p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'إنشاء الخطة ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    RETURN public.create_plan_with_wards(auth.uid(), p_type, p_page_from, p_page_to,
        p_amount, p_days, p_direction, p_starts_on, p_surah_from, p_surah_to);
END $$;

CREATE OR REPLACE FUNCTION public.record_rafiqi_error(
    p_ward_id UUID, p_page INT, p_surah INT, p_ayah INT,
    p_word_text TEXT, p_category TEXT,
    p_verse_key TEXT DEFAULT NULL,
    p_word_position_from INT DEFAULT NULL,
    p_word_position_to INT DEFAULT NULL,
    p_note TEXT DEFAULT NULL)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_err public.errors%ROWTYPE;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'تسجيل الخطأ ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id;
    IF NOT FOUND OR v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'هذا الورد ليس وردك';
    END IF;
    IF v_ward.status NOT IN ('ready', 'requested', 'needs_repeat') THEN
        RAISE EXCEPTION 'لا تُسجَّل أخطاء على ورد مقفول أو معتمد';
    END IF;
    INSERT INTO public.errors (ward_id, student_id, page, surah, ayah, word_index,
                               word_text, category, note, created_by,
                               verse_key, word_position_from, word_position_to)
    VALUES (p_ward_id, auth.uid(), p_page, p_surah, p_ayah,
            CASE WHEN p_word_position_from IS NULL THEN NULL ELSE p_word_position_from - 1 END,
            p_word_text, p_category, p_note, auth.uid(),
            p_verse_key, p_word_position_from, p_word_position_to)
    RETURNING * INTO v_err;
    RETURN v_err;
END $$;

REVOKE ALL ON FUNCTION public.create_rafiqi_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_rafiqi_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rafiqi_plan(TEXT, INT, INT, TEXT, SMALLINT[], TEXT, DATE, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_rafiqi_error(UUID, INT, INT, INT, TEXT, TEXT, TEXT, INT, INT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';

-- إصلاح: إعادة is_self_student المفقودة التي تعتمد عليها دوال رفيقي
CREATE OR REPLACE FUNCTION public.is_self_student(p_student UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles
                   WHERE id = p_student AND role = 'student'
                     AND self_mode AND teacher_id IS NULL AND is_active)
$$;
REVOKE ALL ON FUNCTION public.is_self_student(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_self_student(UUID) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- إصلاح: إعادة دوال الخطط والاعتماد بنسخها الموسعة لرفيقي
CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()
            OR (p_student_id = auth.uid() AND public.is_self_student(p_student_id))) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

CREATE OR REPLACE FUNCTION public.approve_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
    v_mastered INT;
    v_self BOOLEAN;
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
    IF EXISTS (SELECT 1 FROM public.errors
               WHERE ward_id = p_ward_id AND status IN ('open', 'corrected')) THEN
        RAISE EXCEPTION 'يوجد خطأ مفتوح يحجب اعتماد الإتقان';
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

CREATE OR REPLACE FUNCTION public.repeat_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_self BOOLEAN;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    v_self := v_ward.student_id = auth.uid() AND public.is_self_student(v_ward.student_id);
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin() OR v_self) THEN
        RAISE EXCEPTION 'قرار الإعادة من معلم الطالب فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار القرار';
    END IF;
    UPDATE public.wards
       SET status = 'needs_repeat', decided_at = now(), decided_by = auth.uid(),
           decision_note = p_note
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    INSERT INTO public.notifications (user_id, type, title, body, ward_id)
    VALUES (v_ward.student_id, 'ward_needs_repeat',
            CASE WHEN v_self THEN 'قررتَ إعادة الورد' ELSE 'طلب معلمك إعادة الورد' END,
            p_note, p_ward_id);
    RETURN v_ward;
END $$;

CREATE OR REPLACE FUNCTION public.correct_error(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.status <> 'open' THEN RAISE EXCEPTION 'الخطأ ليس مفتوحًا'; END IF;
    IF public.is_self_student(auth.uid()) THEN
        UPDATE public.errors
           SET status = 'approved', corrected_at = now(),
               approved_at = now(), approved_by = auth.uid()
         WHERE id = p_error_id RETURNING * INTO v_err;
    ELSE
        UPDATE public.errors SET status = 'corrected', corrected_at = now()
         WHERE id = p_error_id RETURNING * INTO v_err;
    END IF;
    RETURN v_err;
END $$;

NOTIFY pgrst, 'reload schema';

-- إصلاح: أعمدة ناقصة في قاعدة البيانات تعتمد عليها الدوال والتطبيق
ALTER TABLE public.plans ADD COLUMN IF NOT EXISTS ends_on DATE;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS audio_path TEXT;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS audio_sent_at TIMESTAMPTZ;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_score SMALLINT;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_words INTEGER;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_error_words INTEGER;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_recorded_at TIMESTAMPTZ;
ALTER TABLE public.errors ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE public.errors ADD COLUMN IF NOT EXISTS approved_by UUID;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS plan_id UUID;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS reward_id UUID;
NOTIFY pgrst, 'reload schema';


-- إصلاح نهائي شامل للخطط ورفيقي
ALTER TABLE public.plans ADD COLUMN IF NOT EXISTS ends_on DATE;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS audio_path TEXT;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS audio_sent_at TIMESTAMPTZ;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_score SMALLINT;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_words INTEGER;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_error_words INTEGER;
ALTER TABLE public.wards ADD COLUMN IF NOT EXISTS grade_recorded_at TIMESTAMPTZ;
ALTER TABLE public.errors ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE public.errors ADD COLUMN IF NOT EXISTS approved_by UUID;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS plan_id UUID;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS reward_id UUID;
CREATE OR REPLACE FUNCTION public.is_self_student(p_student UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles
                   WHERE id = p_student AND role = 'student'
                     AND self_mode AND teacher_id IS NULL AND is_active)
$$;
REVOKE ALL ON FUNCTION public.is_self_student(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_self_student(UUID) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- إصلاح: إعادة دوال الخطط والاعتماد بنسخها الموسعة لرفيقي
CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()
            OR (p_student_id = auth.uid() AND public.is_self_student(p_student_id))) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()
            OR (p_student_id = auth.uid() AND public.is_self_student(p_student_id))) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos <= v_hi)
       OR (p_direction = 'descending' AND v_pos + v_step - 1 >= v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step - 0.5)::INT);
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

CREATE OR REPLACE FUNCTION public.create_rafiqi_plan(
    p_type TEXT, p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'إنشاء الخطة ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    RETURN public.create_plan_with_wards(auth.uid(), p_type, p_page_from, p_page_to,
        p_amount, p_days, p_direction, p_starts_on, p_surah_from, p_surah_to);
END $$;

CREATE OR REPLACE FUNCTION public.record_rafiqi_error(
    p_ward_id UUID, p_page INT, p_surah INT, p_ayah INT,
    p_word_text TEXT, p_category TEXT,
    p_verse_key TEXT DEFAULT NULL,
    p_word_position_from INT DEFAULT NULL,
    p_word_position_to INT DEFAULT NULL,
    p_note TEXT DEFAULT NULL)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_err public.errors%ROWTYPE;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'تسجيل الخطأ ذاتيًا لصاحب وضع رفيقي فقط';
    END IF;
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id;
    IF NOT FOUND OR v_ward.student_id <> auth.uid() THEN
        RAISE EXCEPTION 'هذا الورد ليس وردك';
    END IF;
    IF v_ward.status NOT IN ('ready', 'requested', 'needs_repeat') THEN
        RAISE EXCEPTION 'لا تُسجَّل أخطاء على ورد مقفول أو معتمد';
    END IF;
    INSERT INTO public.errors (ward_id, student_id, page, surah, ayah, word_index,
                               word_text, category, note, created_by,
                               verse_key, word_position_from, word_position_to)
    VALUES (p_ward_id, auth.uid(), p_page, p_surah, p_ayah,
            CASE WHEN p_word_position_from IS NULL THEN NULL ELSE p_word_position_from - 1 END,
            p_word_text, p_category, p_note, auth.uid(),
            p_verse_key, p_word_position_from, p_word_position_to)
    RETURNING * INTO v_err;
    RETURN v_err;
END $$;

CREATE OR REPLACE FUNCTION public.approve_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_ward public.wards%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
    v_mastered INT;
    v_self BOOLEAN;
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
    IF EXISTS (SELECT 1 FROM public.errors
               WHERE ward_id = p_ward_id AND status IN ('open', 'corrected')) THEN
        RAISE EXCEPTION 'يوجد خطأ مفتوح يحجب اعتماد الإتقان';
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

CREATE OR REPLACE FUNCTION public.repeat_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_self BOOLEAN;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    v_self := v_ward.student_id = auth.uid() AND public.is_self_student(v_ward.student_id);
    IF NOT (public.is_teacher_of(v_ward.student_id) OR public.is_admin() OR v_self) THEN
        RAISE EXCEPTION 'قرار الإعادة من معلم الطالب فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF v_ward.status <> 'requested' THEN
        RAISE EXCEPTION 'الورد ليس بانتظار القرار';
    END IF;
    UPDATE public.wards
       SET status = 'needs_repeat', decided_at = now(), decided_by = auth.uid(),
           decision_note = p_note
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    INSERT INTO public.notifications (user_id, type, title, body, ward_id)
    VALUES (v_ward.student_id, 'ward_needs_repeat',
            CASE WHEN v_self THEN 'قررتَ إعادة الورد' ELSE 'طلب معلمك إعادة الورد' END,
            p_note, p_ward_id);
    RETURN v_ward;
END $$;

CREATE OR REPLACE FUNCTION public.correct_error(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.status <> 'open' THEN RAISE EXCEPTION 'الخطأ ليس مفتوحًا'; END IF;
    IF public.is_self_student(auth.uid()) THEN
        UPDATE public.errors
           SET status = 'approved', corrected_at = now(),
               approved_at = now(), approved_by = auth.uid()
         WHERE id = p_error_id RETURNING * INTO v_err;
    ELSE
        UPDATE public.errors SET status = 'corrected', corrected_at = now()
         WHERE id = p_error_id RETURNING * INTO v_err;
    END IF;
    RETURN v_err;
END $$;

NOTIFY pgrst, 'reload schema';

-- ===========================================================================
-- طلبات ربط «رفيقي» بمعلم عبر مدير النظام (أسماء فريدة لتفادي التعارض)
-- آمن لإعادة التشغيل. الطالب في وضع رفيقي يطلب، المدير يربطه بأي معلم أو يرفض.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.rafiqi_link_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    student_name TEXT NOT NULL DEFAULT '',
    note         TEXT,
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'rejected')),
    teacher_id   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    decided_by   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    decided_at   TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status <> 'approved' OR teacher_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rafiqi_link_pending
    ON public.rafiqi_link_requests(student_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_rafiqi_link_status
    ON public.rafiqi_link_requests(status, created_at);

ALTER TABLE public.rafiqi_link_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rafiqi_link_select ON public.rafiqi_link_requests;
CREATE POLICY rafiqi_link_select ON public.rafiqi_link_requests
    FOR SELECT TO authenticated
    USING (student_id = auth.uid() OR public.is_admin());
-- لا كتابة مباشرة: الطلب والقرار عبر الدوال فقط.

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'ward_requested', 'audio_recitation', 'audio_deleted', 'ward_approved',
    'ward_needs_repeat', 'far_review_due', 'error_corrected', 'reward_earned',
    'invite', 'system', 'plan_updated', 'live_session',
    'link_requested', 'link_approved', 'link_rejected'));

CREATE OR REPLACE FUNCTION public.rattel_request_teacher_link(p_note TEXT DEFAULT NULL)
RETURNS public.rafiqi_link_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.rafiqi_link_requests%ROWTYPE; v_name TEXT; v_admin RECORD;
BEGIN
    IF NOT public.is_self_student(auth.uid()) THEN
        RAISE EXCEPTION 'طلب الارتباط لطالب رفيقي فقط';
    END IF;
    IF EXISTS (SELECT 1 FROM public.rafiqi_link_requests
                WHERE student_id = auth.uid() AND status = 'pending') THEN
        RAISE EXCEPTION 'لديك طلب ارتباط قيد المراجعة بالفعل';
    END IF;
    SELECT name INTO v_name FROM public.profiles WHERE id = auth.uid();
    INSERT INTO public.rafiqi_link_requests (student_id, student_name, note)
    VALUES (auth.uid(), COALESCE(v_name, ''), NULLIF(btrim(COALESCE(p_note, '')), ''))
    RETURNING * INTO v_req;
    FOR v_admin IN SELECT id FROM public.profiles WHERE role = 'admin' AND is_active LOOP
        INSERT INTO public.notifications (user_id, type, title, body)
        VALUES (v_admin.id, 'link_requested', 'طلب ارتباط بمعلم من طالب رفيقي',
                COALESCE(v_name, 'طالب') || ' يطلب الارتباط بمعلم');
    END LOOP;
    RETURN v_req;
END $$;

CREATE OR REPLACE FUNCTION public.rattel_admin_approve_link_request(
    p_request_id UUID, p_teacher_id UUID)
RETURNS public.rafiqi_link_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.rafiqi_link_requests%ROWTYPE; v_teacher_name TEXT;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'الربط لمدير النظام فقط'; END IF;
    SELECT * INTO v_req FROM public.rafiqi_link_requests
     WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'طلب الارتباط غير موجود'; END IF;
    IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'الطلب ليس معلقًا'; END IF;
    SELECT name INTO v_teacher_name FROM public.profiles
     WHERE id = p_teacher_id AND role = 'teacher' AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'اختر معلمًا مفعّلًا'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles
                    WHERE id = v_req.student_id AND role = 'student'
                      AND self_mode AND teacher_id IS NULL) THEN
        RAISE EXCEPTION 'الطالب لم يعد في وضع رفيقي';
    END IF;
    PERFORM set_config('rattel.allow_profile_guard', '1', TRUE);
    UPDATE public.profiles
       SET teacher_id = p_teacher_id, self_mode = FALSE
     WHERE id = v_req.student_id;
    PERFORM set_config('rattel.allow_profile_guard', '', TRUE);
    UPDATE public.rafiqi_link_requests
       SET status = 'approved', teacher_id = p_teacher_id,
           decided_by = auth.uid(), decided_at = now()
     WHERE id = p_request_id RETURNING * INTO v_req;
    INSERT INTO public.notifications (user_id, type, title, body)
    VALUES (v_req.student_id, 'link_approved', 'ارتبطت بمعلمك',
            'أصبح معلمك: ' || COALESCE(v_teacher_name, 'معلمك') ||
            '. تقدمك وخططك كما هي، وقرار اعتماد الأوراد له من الآن.');
    INSERT INTO public.notifications (user_id, type, title, body)
    VALUES (p_teacher_id, 'link_approved', 'طالب جديد ارتبط بك',
            COALESCE(v_req.student_name, 'طالب') || ' أصبح من طلابك بقرار مدير النظام.');
    RETURN v_req;
END $$;

CREATE OR REPLACE FUNCTION public.rattel_admin_reject_link_request(p_request_id UUID)
RETURNS public.rafiqi_link_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.rafiqi_link_requests%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'الرفض لمدير النظام فقط'; END IF;
    SELECT * INTO v_req FROM public.rafiqi_link_requests
     WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'طلب الارتباط غير موجود'; END IF;
    IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'الطلب ليس معلقًا'; END IF;
    UPDATE public.rafiqi_link_requests
       SET status = 'rejected', decided_by = auth.uid(), decided_at = now()
     WHERE id = p_request_id RETURNING * INTO v_req;
    INSERT INTO public.notifications (user_id, type, title, body)
    VALUES (v_req.student_id, 'link_rejected', 'طلب الارتباط لم يُقبل',
            'يمكنك الاستمرار في وضع رفيقي أو إرسال طلب جديد لاحقًا.');
    RETURN v_req;
END $$;

REVOKE ALL ON FUNCTION public.rattel_request_teacher_link(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rattel_admin_approve_link_request(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rattel_admin_reject_link_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rattel_request_teacher_link(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rattel_admin_approve_link_request(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rattel_admin_reject_link_request(UUID) TO authenticated;
GRANT SELECT ON public.rafiqi_link_requests TO authenticated;
NOTIFY pgrst, 'reload schema';


-- ===========================================================================
-- المدير معلم أيضًا: يستطيع المدير اختيار نفسه معلمًا لطالب مدعو، وربط
-- طالب رفيقي بنفسه من طلبات الارتباط. لا قيد على profiles/invites يمنع
-- teacher_id لمدير (التحقق كان داخل الدالتين فقط: role='teacher').
-- آمن لإعادة التشغيل.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.create_invite(p_role TEXT, p_teacher_id UUID DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_me public.profiles%ROWTYPE;
    v_token TEXT;
BEGIN
    SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND OR NOT v_me.is_active THEN
        RAISE EXCEPTION 'حسابك غير مهيأ بعد';
    END IF;
    IF p_role = 'teacher' AND v_me.role <> 'admin' THEN
        RAISE EXCEPTION 'دعوة المعلم من المدير فقط';
    END IF;
    IF p_role = 'student' AND v_me.role NOT IN ('teacher', 'admin') THEN
        RAISE EXCEPTION 'دعوة الطالب من المعلم أو المدير فقط';
    END IF;
    IF p_role NOT IN ('teacher', 'student') THEN
        RAISE EXCEPTION 'دور الدعوة غير صحيح';
    END IF;
    IF p_teacher_id IS NOT NULL THEN
        IF p_role <> 'student' OR v_me.role <> 'admin' THEN
            RAISE EXCEPTION 'اختيار معلم الطالب المدعو للمدير فقط';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.profiles
                       WHERE id = p_teacher_id AND role IN ('teacher','admin') AND is_active) THEN
            RAISE EXCEPTION 'المعلم المختار غير موجود أو موقوف';
        END IF;
    END IF;
    v_token := encode(gen_random_bytes(24), 'hex');
    INSERT INTO public.invites (token_hash, role, teacher_id, created_by)
    VALUES (encode(digest(v_token, 'sha256'), 'hex'), p_role,
            CASE WHEN p_role = 'student' AND v_me.role = 'teacher' THEN v_me.id
                 WHEN p_role = 'student' THEN p_teacher_id END,
            v_me.id);
    RETURN v_token;
END $$;
REVOKE ALL ON FUNCTION public.create_invite(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invite(TEXT, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.rattel_admin_approve_link_request(
    p_request_id UUID, p_teacher_id UUID)
RETURNS public.rafiqi_link_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_req public.rafiqi_link_requests%ROWTYPE; v_teacher_name TEXT;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'الربط لمدير النظام فقط'; END IF;
    SELECT * INTO v_req FROM public.rafiqi_link_requests
     WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'طلب الارتباط غير موجود'; END IF;
    IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'الطلب ليس معلقًا'; END IF;
    SELECT name INTO v_teacher_name FROM public.profiles
     WHERE id = p_teacher_id AND role IN ('teacher','admin') AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'اختر معلمًا مفعّلًا'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles
                    WHERE id = v_req.student_id AND role = 'student'
                      AND self_mode AND teacher_id IS NULL) THEN
        RAISE EXCEPTION 'الطالب لم يعد في وضع رفيقي';
    END IF;
    PERFORM set_config('rattel.allow_profile_guard', '1', TRUE);
    UPDATE public.profiles
       SET teacher_id = p_teacher_id, self_mode = FALSE
     WHERE id = v_req.student_id;
    PERFORM set_config('rattel.allow_profile_guard', '', TRUE);
    UPDATE public.rafiqi_link_requests
       SET status = 'approved', teacher_id = p_teacher_id,
           decided_by = auth.uid(), decided_at = now()
     WHERE id = p_request_id RETURNING * INTO v_req;
    INSERT INTO public.notifications (user_id, type, title, body)
    VALUES (v_req.student_id, 'link_approved', 'ارتبطت بمعلمك',
            'أصبح معلمك: ' || COALESCE(v_teacher_name, 'معلمك') ||
            '. تقدمك وخططك كما هي، وقرار اعتماد الأوراد له من الآن.');
    INSERT INTO public.notifications (user_id, type, title, body)
    VALUES (p_teacher_id, 'link_approved', 'طالب جديد ارتبط بك',
            COALESCE(v_req.student_name, 'طالب') || ' أصبح من طلابك بقرار مدير النظام.');
    RETURN v_req;
END $$;
REVOKE ALL ON FUNCTION public.rattel_admin_approve_link_request(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rattel_admin_approve_link_request(UUID, UUID) TO authenticated;
NOTIFY pgrst, 'reload schema';


-- ===========================================================================
-- إصلاح الترتيب والتواصل والحالة (2026-12-18). آمن لإعادة التشغيل.
--   ١) نطاق صفحات الورد: كل ورد كان يأخذ صفحة زائدة ويتداخل مع التالي.
--      المعادلة الصحيحة: page_to = CEIL(pos + step) - 1، ونصف الوجه يغطي
--      نصفي كل صفحة. الخطط القائمة لا تتغير تلقائيًا: حفظ الخطة من شاشة
--      «تعديل الخطة» يعيد توليد الأوراد المتبقية بالمعادلة الصحيحة.
--   ٢) طلب التسميع لطالب بلا معلم (وليس في رفيقي) يصل للمديرين.
--   ٣) تصحيح الطالب لخطئه يُشعر معلمه، ورسالة حجب الاعتماد تفرّق بين خطأ
--      مفتوح وتصحيح ينتظر اعتماد المعلم.
--   ٤) التطبيق يغلق الجلسات المباشرة المعلقة عند كل مزامنة.
--   ٥) عدّادات الأوراد لكل خطة (إجمالي/معتمد) دون جلب كل الأوراد.
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.create_plan_with_wards(
    p_student_id UUID, p_type TEXT,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT := 0;
    v_due DATE := p_starts_on;
    v_from INT; v_to INT;
BEGIN
    IF NOT (public.is_teacher_of(p_student_id) OR public.is_admin()
            OR (p_student_id = auth.uid() AND public.is_self_student(p_student_id))) THEN
        RAISE EXCEPTION 'الخطة ينشئها معلم الطالب أو المدير فقط، أو الطالب نفسه في وضع رفيقي';
    END IF;
    IF p_type NOT IN ('basic_review', 'new_memorization', 'far_review') THEN
        RAISE EXCEPTION 'نوع الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    INSERT INTO public.plans (student_id, type, surah_from, surah_to, page_from, page_to,
                              amount, days, direction, starts_on, created_by)
    VALUES (p_student_id, p_type, p_surah_from, p_surah_to, v_lo, v_hi,
            p_amount, p_days, p_direction, p_starts_on, auth.uid())
    RETURNING * INTO v_plan;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos < v_hi + 1)
       OR (p_direction = 'descending' AND v_pos + v_step > v_lo) LOOP
        v_seq := v_seq + 1;
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step)::INT - 1);
        WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
            v_due := v_due + 1;
        END LOOP;
        INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
        VALUES (v_plan.id, p_student_id, v_seq, v_from, v_to, v_due,
                CASE WHEN v_seq = 1 THEN 'ready' ELSE 'locked' END);
        v_due := v_due + 1;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 2000;
    END LOOP;

    UPDATE public.plans SET ends_on = v_due - 1 WHERE id = v_plan.id
    RETURNING * INTO v_plan;
    RETURN v_plan;
END $$;

CREATE OR REPLACE FUNCTION public.update_plan_with_wards(
    p_plan_id UUID,
    p_page_from INT, p_page_to INT,
    p_amount TEXT DEFAULT 'full_page',
    p_days SMALLINT[] DEFAULT '{0,1,2,3,4,5,6}',
    p_direction TEXT DEFAULT 'ascending',
    p_starts_on DATE DEFAULT CURRENT_DATE,
    p_surah_from INT DEFAULT NULL, p_surah_to INT DEFAULT NULL)
RETURNS public.plans
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_plan public.plans%ROWTYPE;
    v_step NUMERIC := CASE p_amount
        WHEN 'half_page' THEN 0.5 WHEN 'full_page' THEN 1
        WHEN 'two_pages' THEN 2 WHEN 'quarter_juz' THEN 5 ELSE 1 END;
    v_lo INT := LEAST(p_page_from, p_page_to);
    v_hi INT := GREATEST(p_page_from, p_page_to);
    v_pos NUMERIC;
    v_seq INT;
    v_due DATE;
    v_from INT; v_to INT;
    v_preserved INT;
    v_open INT;
    v_last_due DATE;
    v_first_new BOOLEAN := TRUE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Riyadh')::DATE;
BEGIN
    SELECT * INTO v_plan FROM public.plans WHERE id = p_plan_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطة غير موجودة'; END IF;
    IF NOT (public.is_teacher_of(v_plan.student_id) OR public.is_admin()) THEN
        RAISE EXCEPTION 'تعديل الخطة لمعلم الطالب أو المدير فقط';
    END IF;
    IF p_amount NOT IN ('half_page', 'full_page', 'two_pages', 'quarter_juz') THEN
        RAISE EXCEPTION 'مقدار الورد غير صحيح';
    END IF;
    IF p_direction NOT IN ('ascending', 'descending') THEN
        RAISE EXCEPTION 'اتجاه الخطة غير صحيح';
    END IF;
    IF p_days IS NULL OR array_length(p_days, 1) IS NULL THEN
        p_days := '{0,1,2,3,4,5,6}';
    END IF;

    SELECT COUNT(*), COALESCE(MAX(seq), 0), MAX(due_on),
           COUNT(*) FILTER (WHERE status IN ('requested', 'needs_repeat', 'ready'))
      INTO v_preserved, v_seq, v_last_due, v_open
      FROM public.wards w
     WHERE w.plan_id = p_plan_id
       AND (w.status IN ('approved', 'requested', 'needs_repeat')
            OR w.audio_path IS NOT NULL
            OR EXISTS (SELECT 1 FROM public.errors e WHERE e.ward_id = w.id));

    DELETE FROM public.wards w
     WHERE w.plan_id = p_plan_id
       AND w.status IN ('locked', 'ready')
       AND w.audio_path IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.errors e WHERE e.ward_id = w.id);

    UPDATE public.plans
       SET surah_from = p_surah_from, surah_to = p_surah_to,
           page_from = v_lo, page_to = v_hi, amount = p_amount,
           days = p_days, direction = p_direction,
           starts_on = CASE WHEN v_preserved = 0 THEN p_starts_on ELSE starts_on END,
           updated_at = now()
     WHERE id = p_plan_id
     RETURNING * INTO v_plan;

    v_due := p_starts_on;
    IF v_preserved > 0 THEN
        v_due := GREATEST(v_due, v_last_due + 1, v_today);
    END IF;

    v_pos := CASE WHEN p_direction = 'descending' THEN v_hi + 1 - v_step ELSE v_lo END;
    WHILE (p_direction <> 'descending' AND v_pos < v_hi + 1)
       OR (p_direction = 'descending' AND v_pos + v_step > v_lo) LOOP
        v_from := GREATEST(v_lo, FLOOR(v_pos)::INT);
        v_to := LEAST(v_hi, CEIL(v_pos + v_step)::INT - 1);
        -- تخطي ما تغطيه الأوراد المحفوظة كاملًا حتى لا يتكرر ورد معتمد/قائم
        IF NOT EXISTS (
            SELECT 1 FROM public.wards w
             WHERE w.plan_id = p_plan_id
               AND w.page_from <= v_from AND w.page_to >= v_to) THEN
            v_seq := v_seq + 1;
            WHILE NOT (EXTRACT(DOW FROM v_due)::SMALLINT = ANY (p_days)) LOOP
                v_due := v_due + 1;
            END LOOP;
            INSERT INTO public.wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
            VALUES (p_plan_id, v_plan.student_id, v_seq, v_from, v_to, v_due,
                    CASE WHEN v_first_new AND v_open = 0 THEN 'ready' ELSE 'locked' END);
            v_first_new := FALSE;
            v_due := v_due + 1;
        END IF;
        v_pos := v_pos + CASE WHEN p_direction = 'descending' THEN -v_step ELSE v_step END;
        EXIT WHEN v_seq > 4000;
    END LOOP;

    UPDATE public.plans
       SET ends_on = (SELECT MAX(due_on) FROM public.wards WHERE plan_id = p_plan_id),
           updated_at = now()
     WHERE id = p_plan_id
     RETURNING * INTO v_plan;

    INSERT INTO public.notifications (user_id, type, title)
    VALUES (v_plan.student_id, 'plan_updated', 'عدّل معلمك خطتك، راجع أورادك المتبقية');
    RETURN v_plan;
END $$;

-- طلب التسميع: لمعلم الطالب، أو للمديرين إن لم يكن له معلم وليس في رفيقي.
CREATE OR REPLACE FUNCTION public.request_ward(p_ward_id UUID, p_note TEXT DEFAULT NULL)
RETURNS public.wards
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_ward public.wards%ROWTYPE; v_teacher UUID; v_name TEXT; v_self BOOLEAN;
BEGIN
    SELECT * INTO v_ward FROM public.wards WHERE id = p_ward_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الورد غير موجود'; END IF;
    IF v_ward.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الورد ليس وردك'; END IF;
    IF v_ward.status NOT IN ('ready', 'needs_repeat') THEN
        RAISE EXCEPTION 'الورد مقفول أو بانتظار قرار المعلم بالفعل';
    END IF;
    UPDATE public.wards
       SET status = 'requested', requested_at = now(), request_note = p_note,
           decided_at = NULL, decided_by = NULL, decision_note = NULL
     WHERE id = p_ward_id RETURNING * INTO v_ward;
    SELECT teacher_id, name, self_mode INTO v_teacher, v_name, v_self
      FROM public.profiles WHERE id = v_ward.student_id;
    IF v_teacher IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, ward_id)
        VALUES (v_teacher, 'ward_requested', 'طالب يطلب التسميع', p_ward_id);
    ELSIF NOT COALESCE(v_self, FALSE) THEN
        INSERT INTO public.notifications (user_id, type, title, body, ward_id)
        SELECT id, 'ward_requested', 'طالب بلا معلم يطلب التسميع',
               COALESCE(NULLIF(v_name, ''), 'طالب') || ' ليس له معلم حاليًا؛ اربطه بمعلم أو قرّر بنفسك.',
               p_ward_id
          FROM public.profiles WHERE role = 'admin' AND is_active;
    END IF;
    RETURN v_ward;
END $$;
REVOKE ALL ON FUNCTION public.request_ward(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_ward(UUID, TEXT) TO authenticated;

-- تصحيح الخطأ: يُشعر المعلم حتى يعتمد التصحيح (وإلا يبقى حاجبًا للاعتماد).
CREATE OR REPLACE FUNCTION public.correct_error(p_error_id UUID)
RETURNS public.errors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_err public.errors%ROWTYPE; v_teacher UUID; v_name TEXT;
BEGIN
    SELECT * INTO v_err FROM public.errors WHERE id = p_error_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الخطأ غير موجود'; END IF;
    IF v_err.student_id <> auth.uid() THEN RAISE EXCEPTION 'هذا الخطأ ليس خطأك'; END IF;
    IF v_err.status <> 'open' THEN RAISE EXCEPTION 'الخطأ ليس مفتوحًا'; END IF;
    IF public.is_self_student(auth.uid()) THEN
        UPDATE public.errors
           SET status = 'approved', corrected_at = now(),
               approved_at = now(), approved_by = auth.uid()
         WHERE id = p_error_id RETURNING * INTO v_err;
    ELSE
        UPDATE public.errors SET status = 'corrected', corrected_at = now()
         WHERE id = p_error_id RETURNING * INTO v_err;
        SELECT teacher_id, name INTO v_teacher, v_name
          FROM public.profiles WHERE id = v_err.student_id;
        IF v_teacher IS NOT NULL THEN
            INSERT INTO public.notifications (user_id, type, title, body, ward_id)
            VALUES (v_teacher, 'error_corrected', 'صحّح طالبك خطأً وينتظر اعتمادك',
                    COALESCE(NULLIF(v_name, ''), 'طالبك') ||
                    COALESCE(' · ' || NULLIF(v_err.word_text, ''), ''),
                    v_err.ward_id);
        END IF;
    END IF;
    RETURN v_err;
END $$;
REVOKE ALL ON FUNCTION public.correct_error(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_error(UUID) TO authenticated;

-- اعتماد الورد: نفس القواعد، مع رسالة حجب تفرّق بين المفتوح والمصحَّح.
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
    SELECT COUNT(*) FILTER (WHERE status = 'open'),
           COUNT(*) FILTER (WHERE status = 'corrected')
      INTO v_open, v_corrected
      FROM public.errors WHERE ward_id = p_ward_id;
    IF v_open > 0 THEN
        RAISE EXCEPTION 'يوجد % خطأ مفتوح على هذا الورد يحجب اعتماد الإتقان', v_open;
    END IF;
    IF v_corrected > 0 THEN
        RAISE EXCEPTION 'صحّح الطالب % خطأ وينتظر اعتمادك للتصحيح من جلسة التسميع قبل اعتماد الورد', v_corrected;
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
REVOKE ALL ON FUNCTION public.approve_ward(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_ward(UUID, TEXT) TO authenticated;

-- إغلاق الجلسات المباشرة المعلقة: يستدعيها التطبيق عند كل مزامنة.
-- (تغلق فقط ما تجاوز مهلته، فلا ضرر من إتاحتها للمسجلين.)
GRANT EXECUTE ON FUNCTION public.expire_live_sessions() TO authenticated;

-- عدّادات الأوراد لكل خطة يراها المستخدم (RLS تُطبق: security invoker).
CREATE OR REPLACE FUNCTION public.rattel_ward_counts()
RETURNS TABLE (plan_id UUID, student_id UUID, total INT, done INT, requested INT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
    SELECT w.plan_id, w.student_id,
           COUNT(*)::INT,
           COUNT(*) FILTER (WHERE w.status = 'approved')::INT,
           COUNT(*) FILTER (WHERE w.status = 'requested')::INT
      FROM public.wards w
     GROUP BY w.plan_id, w.student_id
$$;
REVOKE ALL ON FUNCTION public.rattel_ward_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rattel_ward_counts() TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ===========================================================================
-- الوصول الفوري للإشعارات عبر Supabase Realtime (postgres_changes).
-- التطبيق يشترك في إدراجات notifications الخاصة به (RLS تُطبق على الاشتراك)،
-- فيصل طلب التسميع/الجلسة المباشرة/الاعتماد للطرف الآخر خلال ثانية.
-- آمن لإعادة التشغيل.
-- ===========================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                        WHERE pubname = 'supabase_realtime'
                          AND schemaname = 'public' AND tablename = 'notifications') THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    END IF;
END $$;
