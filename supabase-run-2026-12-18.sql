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
