-- رُتِّل — مخطط قاعدة البيانات (Neon Postgres)
-- صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم.
--
-- القواعد المنفذة في المخطط:
--   * 3 أدوار: admin / teacher / student، والطالب مرتبط بمعلم واحد.
--   * دعوات أحادية الاستخدام صالحة 7 أيام، يُخزَّن تجزئة الرمز فقط.
--   * 3 خطط مستقلة لكل طالب: مراجعة أساسية / حفظ جديد / مراجعة بعيدة.
--   * الورد مقفول، الطالب يطلب التسميع، المعلم وحده يعتمد أو يطلب الإعادة.
--   * خطأ مفتوح يحجب اعتماد الإتقان (يُفرض في طبقة الـAPI).
--   * مراجعة بعيدة مستحقة تحجب فتح ورد الخطط الأخرى (يُفرض في طبقة الـAPI).
-- ملاحظة: لا Row Level Security هنا؛ كل فحوص الدور والملكية تتم في الـWorker.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- المستخدمون: الهوية من Clerk، والدور والارتباط بالمعلم عندنا.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clerk_id    TEXT NOT NULL UNIQUE,
    role        TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
    name        TEXT NOT NULL DEFAULT '',
    email       TEXT,
    -- الطالب فقط له معلم؛ المعلم والمدير بلا معلم.
    teacher_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (role = 'student' OR teacher_id IS NULL),
    CHECK (teacher_id IS NULL OR teacher_id <> id)
);
CREATE INDEX IF NOT EXISTS idx_users_teacher ON users(teacher_id) WHERE role = 'student';
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- ---------------------------------------------------------------------------
-- الدعوات: أحادية الاستخدام، صالحة 7 أيام من الإنشاء.
-- يُخزَّن SHA-256 للرمز فقط؛ الرمز نفسه يظهر مرة واحدة عند الإنشاء.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invites (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash  TEXT NOT NULL UNIQUE,
    role        TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
    -- دعوة الطالب تربطه بمعلمه؛ دعوة المعلم بلا معلم.
    teacher_id  UUID REFERENCES users(id) ON DELETE CASCADE,
    created_by  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
    used_at     TIMESTAMPTZ,
    used_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (role <> 'student' OR teacher_id IS NOT NULL),
    CHECK (role <> 'teacher' OR teacher_id IS NULL),
    CHECK (expires_at > created_at),
    CHECK (used_at IS NULL OR used_by IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_invites_teacher ON invites(teacher_id);
CREATE INDEX IF NOT EXISTS idx_invites_unused ON invites(expires_at) WHERE used_at IS NULL;

-- ---------------------------------------------------------------------------
-- الخطط: ثلاث خطط مستقلة لكل طالب. خطة المراجعة البعيدة تُنشأ تلقائيًا
-- عند تفعيلها (بعد إتقان 3 أجزاء كاملة في المراجعة الأساسية).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plans (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN ('basic_review', 'new_memorization', 'far_review')),
    surah_from  SMALLINT CHECK (surah_from BETWEEN 1 AND 114),
    surah_to    SMALLINT CHECK (surah_to BETWEEN 1 AND 114),
    page_from   SMALLINT NOT NULL CHECK (page_from BETWEEN 1 AND 604),
    page_to     SMALLINT NOT NULL CHECK (page_to BETWEEN 1 AND 604),
    -- مقدار الورد للحفظ الجديد: نصف وجه / وجه / وجهان. للمراجعة البعيدة ربع جزء يوميًا.
    amount      TEXT CHECK (amount IN ('half_page', 'full_page', 'two_pages', 'quarter_juz')),
    -- أيام التنفيذ: أرقام 0..6 (0=الأحد) كما في JS getDay.
    days        SMALLINT[] NOT NULL DEFAULT '{}',
    direction   TEXT NOT NULL DEFAULT 'ascending' CHECK (direction IN ('ascending', 'descending')),
    starts_on   DATE NOT NULL DEFAULT CURRENT_DATE,
    ends_on     DATE,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (surah_from IS NULL OR surah_to IS NULL OR surah_from <= surah_to),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
-- خطة نشطة واحدة من كل نوع لكل طالب.
CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_active_type
    ON plans(student_id, type) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_plans_student ON plans(student_id);

-- ---------------------------------------------------------------------------
-- الأوراد: وحدة التنفيذ داخل الخطة.
-- الدورة: locked -> ready -> requested -> approved | needs_repeat
-- الورد التالي لا يُفتح (ready) إلا بقرار المعلم بعد الاعتماد.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wards (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id      UUID NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    student_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seq          INTEGER NOT NULL CHECK (seq >= 1),
    page_from    SMALLINT NOT NULL CHECK (page_from BETWEEN 1 AND 604),
    page_to      SMALLINT NOT NULL CHECK (page_to BETWEEN 1 AND 604),
    due_on       DATE NOT NULL,
    status       TEXT NOT NULL DEFAULT 'locked'
                 CHECK (status IN ('locked', 'ready', 'requested', 'approved', 'needs_repeat')),
    request_note TEXT,
    requested_at TIMESTAMPTZ,
    decided_at   TIMESTAMPTZ,
    decided_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    decision_note TEXT,
    -- التسميع الصوتي المرسَل: مفتاح الملف في R2 (لاحقًا).
    audio_key    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (plan_id, seq),
    CHECK (page_from <= page_to),
    CHECK (status <> 'requested' OR requested_at IS NOT NULL),
    CHECK (status NOT IN ('approved', 'needs_repeat') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_wards_student_due ON wards(student_id, due_on);
CREATE INDEX IF NOT EXISTS idx_wards_student_status ON wards(student_id, status);
CREATE INDEX IF NOT EXISTS idx_wards_plan_seq ON wards(plan_id, seq);

-- ---------------------------------------------------------------------------
-- الأخطاء: مسجلة على موضعها في المصحف.
-- الدورة: open -> corrected (الطالب راجع) -> approved (المعلم اعتمد التصحيح).
-- أي خطأ open أو corrected على الورد يحجب اعتماد الإتقان.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS errors (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ward_id      UUID NOT NULL REFERENCES wards(id) ON DELETE CASCADE,
    student_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    page         SMALLINT NOT NULL CHECK (page BETWEEN 1 AND 604),
    surah        SMALLINT CHECK (surah BETWEEN 1 AND 114),
    ayah         SMALLINT CHECK (ayah >= 1),
    word_index   INTEGER CHECK (word_index >= 0),
    word_text    TEXT,
    category     TEXT NOT NULL CHECK (category IN ('forgetting', 'hesitation', 'substitution', 'mutashabihat', 'tajweed', 'other')),
    note         TEXT,
    status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'corrected', 'approved')),
    created_by   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    corrected_at TIMESTAMPTZ,
    approved_at  TIMESTAMPTZ,
    approved_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status <> 'corrected' OR corrected_at IS NOT NULL),
    CHECK (status <> 'approved' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_errors_ward_status ON errors(ward_id, status);
CREATE INDEX IF NOT EXISTS idx_errors_student ON errors(student_id, status);
CREATE INDEX IF NOT EXISTS idx_errors_category ON errors(student_id, category);

-- ---------------------------------------------------------------------------
-- المكافآت الأسبوعية: يحددها المعلم، تحفيز هادئ بلا منافسة.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rewards (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    teacher_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT,
    week_start  DATE NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'earned', 'given')),
    earned_at   TIMESTAMPTZ,
    given_at    TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (student_id, week_start)
);
CREATE INDEX IF NOT EXISTS idx_rewards_student ON rewards(student_id);

-- ---------------------------------------------------------------------------
-- الإشعارات داخل التطبيق (الدفع عبر FCM لاحقًا).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN (
                    'ward_requested', 'ward_approved', 'ward_needs_repeat',
                    'far_review_due', 'error_corrected', 'reward_earned',
                    'invite', 'system')),
    title       TEXT NOT NULL,
    body        TEXT,
    ward_id     UUID REFERENCES wards(id) ON DELETE SET NULL,
    read_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id) WHERE read_at IS NULL;

-- ---------------------------------------------------------------------------
-- تقدم الأذكار اليومي (صباح/مساء) بالتاريخ التعليمي Asia/Riyadh.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS adhkar_progress (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day         DATE NOT NULL,
    period      TEXT NOT NULL CHECK (period IN ('morning', 'evening')),
    -- عدّادات كل ذكر: {"dhikr_id": count, ...}
    counts      JSONB NOT NULL DEFAULT '{}'::jsonb,
    completed_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (student_id, day, period)
);
CREATE INDEX IF NOT EXISTS idx_adhkar_student_day ON adhkar_progress(student_id, day DESC);

-- ---------------------------------------------------------------------------
-- تحديث updated_at تلقائيًا.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['users', 'plans', 'wards', 'errors', 'adhkar_progress'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_%s ON %s', t, t);
        EXECUTE format('CREATE TRIGGER trg_touch_%s BEFORE UPDATE ON %s
                        FOR EACH ROW EXECUTE FUNCTION touch_updated_at()', t, t);
    END LOOP;
END $$;
