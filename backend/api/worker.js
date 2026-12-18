// رُتِّل — Cloudflare Worker API (جافاسكربت خالصة، بدون مكتبات)
// صدقة جارية عن نفسي ووالديّ وزوجتي وأولادي وأخي وأخواتي، اجعلها اللهم خالصة لوجهك الكريم.
//
// المتغيرات السرية المطلوبة (wrangler secret put):
//   DATABASE_URL      رابط اتصال Neon Postgres
//   CLERK_JWKS_URL    https://<clerk-frontend-api>/.well-known/jwks.json
//   CLERK_SECRET_KEY  (محفوظ لاستخدامات لاحقة، لا يُستخدم في التحقق من JWT)
//
// القواعد المفروضة هنا في الخادم:
//   * كل نقطة تتحقق من الدور والملكية؛ الطالب لا يرى غير نفسه.
//   * الورد مقفول، الطالب يطلب التسميع، المعلم صاحب الطالب وحده يعتمد أو يطلب الإعادة.
//   * خطأ مفتوح (open/corrected) على الورد يحجب اعتماد الإتقان.
//   * مراجعة بعيدة مستحقة تحجب اعتماد/فتح أوراد الخطط الأخرى.
//   * دعوات أحادية الاستخدام صالحة 7 أيام، يُخزَّن تجزئة الرمز فقط.

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function fail(message, status = 400) {
  return json({ error: message }, status);
}

// ---------------------------------------------------------------------------
// Neon عبر HTTP SQL API
// ---------------------------------------------------------------------------
async function sql(env, query, params = []) {
  const host = new URL(env.DATABASE_URL).hostname;
  const res = await fetch(`https://${host}/sql`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": env.DATABASE_URL,
    },
    body: JSON.stringify({ query, params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("Neon error", res.status, JSON.stringify(data));
    throw new Error("db_error");
  }
  return data.rows || [];
}
async function one(env, query, params = []) {
  const rows = await sql(env, query, params);
  return rows[0] || null;
}

// ---------------------------------------------------------------------------
// تحقق JWT من Clerk (RS256 عبر JWKS وWebCrypto)
// ---------------------------------------------------------------------------
let jwksCache = { keys: null, fetchedAt: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function b64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function verifyClerkJwt(env, token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("bad_token");
  const header = b64urlToJson(parts[0]);
  const payload = b64urlToJson(parts[1]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("bad_token");

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) throw new Error("expired");
  if (payload.nbf && payload.nbf > now + 60) throw new Error("not_yet_valid");
  if (!payload.sub) throw new Error("bad_token");

  if (!jwksCache.keys || Date.now() - jwksCache.fetchedAt > 3600_000) {
    const res = await fetch(env.CLERK_JWKS_URL);
    if (!res.ok) throw new Error("jwks_unavailable");
    jwksCache = { keys: (await res.json()).keys || [], fetchedAt: Date.now() };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("unknown_key");

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!ok) throw new Error("bad_signature");
  return payload;
}

// يرجع { payload, user } أو Response خطأ جاهزًا.
async function requireAuth(request, env, { mustExist = true } = {}) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return { error: fail("يلزم تسجيل الدخول", 401) };
  let payload;
  try {
    payload = await verifyClerkJwt(env, token);
  } catch {
    return { error: fail("جلسة غير صالحة أو منتهية، سجّل الدخول من جديد", 401) };
  }
  const user = await one(env, "SELECT * FROM users WHERE clerk_id = $1", [payload.sub]);
  if (mustExist && !user) return { error: fail("الحساب غير مهيأ بعد، استدعِ /me/sync أولًا", 403) };
  if (user && !user.is_active) return { error: fail("هذا الحساب موقوف", 403) };
  return { payload, user };
}

// هل يحق لهذا المستخدم الوصول إلى بيانات هذا الطالب؟
function canAccessStudent(user, student) {
  if (!student || student.role !== "student") return false;
  if (user.role === "admin") return true;
  if (user.role === "teacher") return student.teacher_id === user.id;
  return user.id === student.id;
}

async function notify(env, userId, type, title, body = null, wardId = null) {
  await sql(
    env,
    "INSERT INTO notifications (user_id, type, title, body, ward_id) VALUES ($1,$2,$3,$4,$5)",
    [userId, type, title, body, wardId]
  );
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function riyadhToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
}
async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// توليد أوراد خطة: تقسيم مدى الصفحات حسب المقدار وتوزيعها على أيام التنفيذ.
// ---------------------------------------------------------------------------
function generateWards(plan) {
  const step = { half_page: 0.5, full_page: 1, two_pages: 2, quarter_juz: 5 }[plan.amount] || 1;
  const totalPages = Math.abs(plan.page_to - plan.page_from) + 1;
  const count = Math.ceil(totalPages / step);
  const days = Array.isArray(plan.days) && plan.days.length ? plan.days : [0, 1, 2, 3, 4, 5, 6];
  const wards = [];
  let date = new Date(`${plan.starts_on}T12:00:00Z`);
  for (let i = 0; i < count; i++) {
    while (!days.includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    const offset = Math.floor(i * step);
    const span = Math.max(1, Math.ceil(step));
    let from, to;
    if (plan.direction === "descending") {
      to = plan.page_to - offset;
      from = Math.max(plan.page_from, to - span + 1);
    } else {
      from = plan.page_from + offset;
      to = Math.min(plan.page_to, from + span - 1);
    }
    wards.push({
      seq: i + 1,
      page_from: from,
      page_to: to,
      due_on: date.toISOString().slice(0, 10),
      status: i === 0 ? "ready" : "locked",
    });
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return wards;
}

async function insertPlanWithWards(env, plan) {
  const created = await one(
    env,
    `INSERT INTO plans (student_id, type, surah_from, surah_to, page_from, page_to,
                        amount, days, direction, starts_on, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [
      plan.student_id, plan.type, plan.surah_from ?? null, plan.surah_to ?? null,
      plan.page_from, plan.page_to, plan.amount ?? null,
      `{${(plan.days || []).join(",")}}`, // مصفوفة Postgres كنص لتناسب Neon HTTP API
      plan.direction || "ascending", plan.starts_on, plan.created_by ?? null,
    ]
  );
  const wards = generateWards({ ...plan, starts_on: String(plan.starts_on).slice(0, 10) });
  for (const w of wards) {
    await sql(
      env,
      `INSERT INTO wards (plan_id, student_id, seq, page_from, page_to, due_on, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [created.id, plan.student_id, w.seq, w.page_from, w.page_to, w.due_on, w.status]
    );
  }
  return { plan: created, wards_count: wards.length };
}

// تفعيل المراجعة البعيدة تلقائيًا بعد إتقان 3 أجزاء (~60 صفحة) في المراجعة الأساسية.
async function maybeActivateFarReview(env, studentId) {
  const existing = await one(
    env,
    "SELECT id FROM plans WHERE student_id = $1 AND type = 'far_review' AND status = 'active'",
    [studentId]
  );
  if (existing) return null;
  const basic = await one(
    env,
    "SELECT * FROM plans WHERE student_id = $1 AND type = 'basic_review' AND status = 'active'",
    [studentId]
  );
  if (!basic) return null;
  const agg = await one(
    env,
    `SELECT COALESCE(SUM(page_to - page_from + 1), 0) AS pages
       FROM wards WHERE plan_id = $1 AND status = 'approved'`,
    [basic.id]
  );
  if (Number(agg.pages) < 60) return null;
  const result = await insertPlanWithWards(env, {
    student_id: studentId,
    type: "far_review",
    page_from: basic.page_from,
    page_to: Math.min(604, basic.page_from + 59),
    amount: "quarter_juz",
    days: [0, 1, 2, 3, 4, 5, 6],
    direction: "ascending",
    starts_on: riyadhToday(),
    created_by: null,
  });
  await notify(env, studentId, "far_review_due", "فُعّلت المراجعة البعيدة",
    "أتقنت ثلاثة أجزاء، فبدأت خطتك للمراجعة البعيدة: ربع جزء كل يوم.");
  return result.plan;
}

// ---------------------------------------------------------------------------
// النقاط
// ---------------------------------------------------------------------------
const routes = [
  ["GET", /^\/health$/, async () => json({ ok: true, app: "رُتِّل", time: new Date().toISOString() })],

  // تهيئة/مزامنة حساب المستخدم بعد تسجيل الدخول عبر Clerk.
  ["POST", /^\/me\/sync$/, async (req, env) => {
    const { payload, user, error } = await requireAuth(req, env, { mustExist: false });
    if (error) return error;
    const body = await readBody(req);
    const name = String(body.name || payload.name || "").slice(0, 120);
    const email = body.email || payload.email || null;
    if (user) {
      const updated = await one(
        env,
        "UPDATE users SET name = CASE WHEN $2 <> '' THEN $2 ELSE name END, email = COALESCE($3, email) WHERE id = $1 RETURNING *",
        [user.id, name, email]
      );
      return json({ user: updated });
    }
    // حساب جديد: طالب بلا معلم حتى يستخدم دعوة تحدد دوره ومعلمه.
    const created = await one(
      env,
      "INSERT INTO users (clerk_id, role, name, email) VALUES ($1,'student',$2,$3) RETURNING *",
      [payload.sub, name, email]
    );
    return json({ user: created, needs_invite: true }, 201);
  }],

  // إنشاء دعوة (معلم يدعو طلابه، مدير يدعو معلمين أو طلابًا).
  ["POST", /^\/invites$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("الطالب لا ينشئ دعوات", 403);
    const body = await readBody(req);
    const role = body.role === "teacher" ? "teacher" : "student";
    if (role === "teacher" && user.role !== "admin")
      return fail("دعوة المعلمين من مدير المنصة فقط", 403);
    let teacherId = null;
    if (role === "student") {
      teacherId = user.role === "teacher" ? user.id : body.teacher_id;
      if (!teacherId) return fail("حدّد teacher_id لدعوة الطالب");
      const teacher = await one(env, "SELECT id FROM users WHERE id = $1 AND role = 'teacher'", [teacherId]);
      if (!teacher) return fail("المعلم المحدد غير موجود", 404);
    }
    const token = randomToken();
    const invite = await one(
      env,
      `INSERT INTO invites (token_hash, role, teacher_id, created_by)
       VALUES ($1,$2,$3,$4) RETURNING id, role, teacher_id, expires_at`,
      [await sha256Hex(token), role, teacherId, user.id]
    );
    // الرمز يظهر مرة واحدة فقط؛ صالح 7 أيام وأحادي الاستخدام.
    return json({ invite, token }, 201);
  }],

  // استخدام دعوة: يحدد دور المستخدم ومعلمه.
  ["POST", /^\/invites\/claim$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role !== "student" || user.teacher_id)
      return fail("حسابك مرتبط بدور ومعلم بالفعل", 409);
    const body = await readBody(req);
    if (!body.token) return fail("أدخل رمز الدعوة");
    const invite = await one(
      env,
      `UPDATE invites SET used_at = now(), used_by = $2
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING *`,
      [await sha256Hex(String(body.token)), user.id]
    );
    if (!invite) return fail("الدعوة غير صالحة أو منتهية أو مستخدمة من قبل", 410);
    const updated = await one(
      env,
      "UPDATE users SET role = $2, teacher_id = $3 WHERE id = $1 RETURNING *",
      [user.id, invite.role, invite.teacher_id]
    );
    return json({ user: updated });
  }],

  // طلاب المعلم (المدير يرى الكل أو يفلتر بمعلم).
  ["GET", /^\/students$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("غير مصرح", 403);
    const teacherId = user.role === "teacher" ? user.id : new URL(req.url).searchParams.get("teacher_id");
    const students = teacherId
      ? await sql(env, "SELECT id, name, email, teacher_id, created_at FROM users WHERE role = 'student' AND teacher_id = $1 ORDER BY name", [teacherId])
      : await sql(env, "SELECT id, name, email, teacher_id, created_at FROM users WHERE role = 'student' ORDER BY name");
    return json({ students });
  }],

  // إنشاء خطة لطالب (معلمه أو المدير) مع توليد أورادها؛ الأول جاهز والباقي مقفول.
  ["POST", /^\/plans$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("الطالب لا ينشئ خططه؛ المعلم ينشئها له", 403);
    const body = await readBody(req);
    const student = await one(env, "SELECT * FROM users WHERE id = $1", [body.student_id]);
    if (!canAccessStudent(user, student)) return fail("هذا الطالب ليس من طلابك", 403);
    const types = ["basic_review", "new_memorization", "far_review"];
    if (!types.includes(body.type)) return fail("نوع الخطة غير صحيح");
    const pageFrom = Number(body.page_from), pageTo = Number(body.page_to);
    if (!(pageFrom >= 1 && pageTo <= 604 && pageFrom <= pageTo))
      return fail("مدى الصفحات غير صحيح (١ إلى ٦٠٤)");
    const amounts = ["half_page", "full_page", "two_pages", "quarter_juz"];
    const amount = amounts.includes(body.amount)
      ? body.amount
      : body.type === "far_review" ? "quarter_juz" : "full_page";
    const existing = await one(
      env,
      "SELECT id FROM plans WHERE student_id = $1 AND type = $2 AND status = 'active'",
      [student.id, body.type]
    );
    if (existing) return fail("للطالب خطة نشطة من هذا النوع بالفعل؛ أرشفها أولًا", 409);
    const result = await insertPlanWithWards(env, {
      student_id: student.id,
      type: body.type,
      surah_from: body.surah_from ?? null,
      surah_to: body.surah_to ?? null,
      page_from: pageFrom,
      page_to: pageTo,
      amount,
      days: Array.isArray(body.days) ? body.days.filter((d) => d >= 0 && d <= 6) : [],
      direction: body.direction === "descending" ? "descending" : "ascending",
      starts_on: body.starts_on || riyadhToday(),
      created_by: user.id,
    });
    return json(result, 201);
  }],

  ["GET", /^\/plans$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    const studentId = new URL(req.url).searchParams.get("student_id") || user.id;
    const student = await one(env, "SELECT * FROM users WHERE id = $1", [studentId]);
    if (!canAccessStudent(user, student)) return fail("غير مصرح بعرض خطط هذا الطالب", 403);
    const plans = await sql(
      env,
      `SELECT p.*,
              (SELECT COUNT(*) FROM wards w WHERE w.plan_id = p.id) AS wards_total,
              (SELECT COUNT(*) FROM wards w WHERE w.plan_id = p.id AND w.status = 'approved') AS wards_approved
         FROM plans p WHERE p.student_id = $1 ORDER BY p.created_at`,
      [studentId]
    );
    return json({ plans });
  }],

  // أوراد اليوم المستحقة (للطالب نفسه، أو لطالب عند معلمه).
  ["GET", /^\/wards\/today$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    const studentId = new URL(req.url).searchParams.get("student_id") || user.id;
    const student = await one(env, "SELECT * FROM users WHERE id = $1", [studentId]);
    if (!canAccessStudent(user, student)) return fail("غير مصرح", 403);
    const wards = await sql(
      env,
      `SELECT w.*, p.type AS plan_type
         FROM wards w JOIN plans p ON p.id = w.plan_id
        WHERE w.student_id = $1 AND w.due_on <= $2 AND w.status IN ('ready','requested','needs_repeat')
        ORDER BY w.due_on, w.seq`,
      [studentId, riyadhToday()]
    );
    return json({ today: riyadhToday(), wards });
  }],

  // الطالب يطلب التسميع.
  ["POST", /^\/wards\/([0-9a-f-]{36})\/request$/, async (req, env, wardId) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role !== "student") return fail("طلب التسميع من الطالب فقط", 403);
    const body = await readBody(req);
    const ward = await one(
      env,
      `UPDATE wards SET status = 'requested', requested_at = now(), request_note = $3
        WHERE id = $1 AND student_id = $2 AND status IN ('ready','needs_repeat')
        RETURNING *`,
      [wardId, user.id, body.note || null]
    );
    if (!ward) return fail("الورد غير موجود أو مقفول أو مطلوب بالفعل", 409);
    if (user.teacher_id)
      await notify(env, user.teacher_id, "ward_requested", "طلب تسميع جديد",
        `${user.name || "طالبك"} طلب تسميع ورد الصفحات ${ward.page_from}–${ward.page_to}`, ward.id);
    return json({ ward });
  }],

  // المعلم يعتمد الإتقان ويفتح الورد التالي.
  ["POST", /^\/wards\/([0-9a-f-]{36})\/approve$/, async (req, env, wardId) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("الاعتماد من المعلم فقط", 403);
    const ward = await one(
      env,
      `SELECT w.*, p.type AS plan_type, u.teacher_id
         FROM wards w JOIN plans p ON p.id = w.plan_id JOIN users u ON u.id = w.student_id
        WHERE w.id = $1`,
      [wardId]
    );
    if (!ward) return fail("الورد غير موجود", 404);
    if (user.role === "teacher" && ward.teacher_id !== user.id)
      return fail("هذا الطالب ليس من طلابك", 403);
    if (ward.status !== "requested") return fail("الورد ليس بانتظار قرار؛ الطالب لم يطلب التسميع", 409);

    const openErrors = await one(
      env,
      "SELECT COUNT(*) AS c FROM errors WHERE ward_id = $1 AND status IN ('open','corrected')",
      [wardId]
    );
    if (Number(openErrors.c) > 0)
      return fail("لا يمكن اعتماد الإتقان وهناك أخطاء مفتوحة لم تُصحح وتُعتمد", 409);

    if (ward.plan_type !== "far_review") {
      const farDue = await one(
        env,
        `SELECT w.id FROM wards w JOIN plans p ON p.id = w.plan_id
          WHERE w.student_id = $1 AND p.type = 'far_review' AND w.due_on <= $2
            AND w.status IN ('ready','requested','needs_repeat') LIMIT 1`,
        [ward.student_id, riyadhToday()]
      );
      if (farDue)
        return fail("المراجعة البعيدة مستحقة؛ تُعتمد أولًا قبل فتح ورد الخطط الأخرى", 409);
    }

    const body = await readBody(req);
    const approved = await one(
      env,
      `UPDATE wards SET status = 'approved', decided_at = now(), decided_by = $2, decision_note = $3
        WHERE id = $1 RETURNING *`,
      [wardId, user.id, body.note || null]
    );
    const next = await one(
      env,
      `UPDATE wards SET status = 'ready'
        WHERE id = (SELECT id FROM wards WHERE plan_id = $1 AND status = 'locked' ORDER BY seq LIMIT 1)
        RETURNING *`,
      [ward.plan_id]
    );
    if (!next)
      await sql(env, "UPDATE plans SET status = 'completed' WHERE id = $1", [ward.plan_id]);
    await notify(env, ward.student_id, "ward_approved", "اعتُمد إتقانك",
      next ? "فُتح لك الورد التالي." : "أتممت الخطة، بارك الله فيك.", ward.id);
    const farPlan = await maybeActivateFarReview(env, ward.student_id);
    return json({ ward: approved, next_ward: next, far_review_activated: !!farPlan });
  }],

  // المعلم يطلب الإعادة.
  ["POST", /^\/wards\/([0-9a-f-]{36})\/repeat$/, async (req, env, wardId) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("قرار الإعادة من المعلم فقط", 403);
    const ward = await one(
      env,
      "SELECT w.*, u.teacher_id FROM wards w JOIN users u ON u.id = w.student_id WHERE w.id = $1",
      [wardId]
    );
    if (!ward) return fail("الورد غير موجود", 404);
    if (user.role === "teacher" && ward.teacher_id !== user.id)
      return fail("هذا الطالب ليس من طلابك", 403);
    if (ward.status !== "requested") return fail("الورد ليس بانتظار قرار", 409);
    const body = await readBody(req);
    const updated = await one(
      env,
      `UPDATE wards SET status = 'needs_repeat', decided_at = now(), decided_by = $2, decision_note = $3
        WHERE id = $1 RETURNING *`,
      [wardId, user.id, body.note || null]
    );
    await notify(env, ward.student_id, "ward_needs_repeat", "أعد هذا الورد",
      body.note || "طلب معلمك إعادة الورد قبل الانتقال لما بعده.", ward.id);
    return json({ ward: updated });
  }],

  // تسجيل خطأ على موضعه في المصحف (المعلم صاحب الطالب).
  ["POST", /^\/errors$/, async (req, env) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("تسجيل الأخطاء من المعلم فقط", 403);
    const body = await readBody(req);
    const ward = await one(
      env,
      "SELECT w.*, u.teacher_id FROM wards w JOIN users u ON u.id = w.student_id WHERE w.id = $1",
      [body.ward_id]
    );
    if (!ward) return fail("الورد غير موجود", 404);
    if (user.role === "teacher" && ward.teacher_id !== user.id)
      return fail("هذا الطالب ليس من طلابك", 403);
    const categories = ["forgetting", "hesitation", "substitution", "mutashabihat", "tajweed", "other"];
    if (!categories.includes(body.category)) return fail("تصنيف الخطأ غير صحيح");
    const page = Number(body.page);
    if (!(page >= 1 && page <= 604)) return fail("رقم الصفحة غير صحيح");
    const created = await one(
      env,
      `INSERT INTO errors (ward_id, student_id, page, surah, ayah, word_index, word_text, category, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [ward.id, ward.student_id, page, body.surah ?? null, body.ayah ?? null,
       body.word_index ?? null, body.word_text ?? null, body.category, body.note ?? null, user.id]
    );
    return json({ error_record: created }, 201);
  }],

  // الطالب راجع الخطأ وصححه.
  ["POST", /^\/errors\/([0-9a-f-]{36})\/correct$/, async (req, env, errorId) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role !== "student") return fail("تصحيح الخطأ من الطالب نفسه", 403);
    const updated = await one(
      env,
      `UPDATE errors SET status = 'corrected', corrected_at = now()
        WHERE id = $1 AND student_id = $2 AND status = 'open' RETURNING *`,
      [errorId, user.id]
    );
    if (!updated) return fail("الخطأ غير موجود أو ليس مفتوحًا", 409);
    if (user.teacher_id)
      await notify(env, user.teacher_id, "error_corrected", "صحّح طالبك خطأ",
        `${user.name || "طالبك"} راجع خطأ في صفحة ${updated.page} وينتظر اعتمادك.`, updated.ward_id);
    return json({ error_record: updated });
  }],

  // المعلم يعتمد التصحيح.
  ["POST", /^\/errors\/([0-9a-f-]{36})\/approve-correction$/, async (req, env, errorId) => {
    const { user, error } = await requireAuth(req, env);
    if (error) return error;
    if (user.role === "student") return fail("اعتماد التصحيح من المعلم فقط", 403);
    const record = await one(
      env,
      "SELECT e.*, u.teacher_id FROM errors e JOIN users u ON u.id = e.student_id WHERE e.id = $1",
      [errorId]
    );
    if (!record) return fail("الخطأ غير موجود", 404);
    if (user.role === "teacher" && record.teacher_id !== user.id)
      return fail("هذا الطالب ليس من طلابك", 403);
    if (record.status !== "corrected") return fail("الطالب لم يصحح هذا الخطأ بعد", 409);
    const updated = await one(
      env,
      `UPDATE errors SET status = 'approved', approved_at = now(), approved_by = $2
        WHERE id = $1 RETURNING *`,
      [errorId, user.id]
    );
    return json({ error_record: updated });
  }],
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      for (const [method, pattern, handler] of routes) {
        if (request.method !== method) continue;
        const match = url.pathname.match(pattern);
        if (match) return await handler(request, env, match[1]);
      }
      return fail("نقطة غير موجودة", 404);
    } catch (e) {
      console.error(e);
      return fail("حدث خطأ في الخادم، حاول مرة أخرى", 500);
    }
  },
};
