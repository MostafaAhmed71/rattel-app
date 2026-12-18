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
