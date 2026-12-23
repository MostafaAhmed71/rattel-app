// إرسال إشعار Push عبر Firebase Cloud Messaging (FCM HTTP v1)
// يُستدعى من Trigger على جدول notifications (انظر supabase-run-fcm-2026-12-19.sql).
// الأسرار المطلوبة في Supabase (Edge Functions → Secrets):
//   FCM_SERVICE_ACCOUNT = محتوى JSON لمفتاح حساب خدمة Firebase كاملًا
//                         (Project settings → Service accounts → Generate new private key)
// SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY يوفّرهما Supabase تلقائيًا.
// النداء مقبول فقط بمفتاح service_role (المحفوظ في Vault باسم fcm_function_key).
// خيار Verify JWT وحده لا يكفي: يقبل anon key العام الموجود داخل التطبيق.
// لا يوضع مفتاح حساب الخدمة في التطبيق ولا في Git ولا يُرسل في الشات أبدًا.

import { createClient } from "jsr:@supabase/supabase-js@2";

const FCM_PROJECT_ID = "momo-bb45b";

function base64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getAccessToken(serviceAccount: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const pem = serviceAccount.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");
  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  );
  const jwt = `${unsigned}.${base64url(new Uint8Array(signature))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) {
    throw new Error(`OAuth token failed: ${res.status} ${JSON.stringify(json)}`);
  }
  return json.access_token;
}

async function sha256(value: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// بصمة آخر مفتاح تأكدنا منه، حتى لا نسأل الخادم مع كل إشعار
let trusted = { hash: "", until: 0 };

// لا نقارن المفتاح حرفيًا بـ SUPABASE_SERVICE_ROLE_KEY: للمشروع أكثر من مفتاح سري
// صحيح، وقيمة المتغير قد تختلف عن المحفوظ في Vault مع أن الاثنين صالحان.
// نسأل خادم Supabase نفسه: هذا المسار لا يفتحه إلا مفتاح سري صحيح، ويرفض
// anon وحسابات المستخدمين (403) والمفاتيح المزورة (401).
async function isTrustedCaller(req: Request): Promise<boolean> {
  const given = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!given) return false;
  const hash = await sha256(given);
  if (hash === trusted.hash && Date.now() < trusted.until) return true;
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/admin/users?page=1&per_page=1`, {
    headers: { apikey: given, Authorization: `Bearer ${given}` },
  });
  await res.body?.cancel();
  if (res.status !== 200) return false;
  trusted = { hash, until: Date.now() + 10 * 60 * 1000 };
  return true;
}

Deno.serve(async (req) => {
  try {
    // قبل قراءة أي شيء من الطلب: لا يُقبل إلا نداء قاعدة البيانات
    if (!(await isTrustedCaller(req))) {
      console.error("send-push: rejected, caller key is not a valid service key");
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
    }

    const payload = await req.json();
    // صيغة Database Webhook / Trigger: { record: {...} } أو الإشعار نفسه مباشرة
    const n = payload.record ?? payload;
    if (!n?.user_id || !n?.title) {
      return new Response(JSON.stringify({ skipped: "no user_id/title" }), { status: 200 });
    }

    const rawServiceAccount = Deno.env.get("FCM_SERVICE_ACCOUNT");
    if (!rawServiceAccount) {
      return new Response(JSON.stringify({ error: "FCM_SERVICE_ACCOUNT secret is not set" }), { status: 500 });
    }
    const serviceAccount = JSON.parse(rawServiceAccount);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: tokens, error } = await supabase
      .from("device_tokens")
      .select("token")
      .eq("user_id", n.user_id);
    if (error) throw error;
    if (!tokens?.length) {
      return new Response(JSON.stringify({ sent: 0, reason: "no device tokens" }), { status: 200 });
    }

    const accessToken = await getAccessToken(serviceAccount);
    let sent = 0;
    const deadTokens: string[] = [];
    for (const { token } of tokens) {
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${FCM_PROJECT_ID}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token,
              data: {
                id: String(n.id ?? ""),
                type: String(n.type ?? ""),
                title: String(n.title ?? "رفيق"),
                body: String(n.body ?? ""),
                ward_id: String(n.ward_id ?? ""),
                plan_id: String(n.plan_id ?? ""),
                reward_id: String(n.reward_id ?? ""),
              },
              android: { priority: "HIGH" },
            },
          }),
        },
      );
      if (res.ok) {
        sent++;
      } else {
        const text = await res.text();
        // رمز جهاز ميت/ملغي — احذفه حتى لا نرسل له مجددًا
        if (res.status === 404 || text.includes("UNREGISTERED") || text.includes("INVALID_ARGUMENT")) {
          deadTokens.push(token);
        } else {
          console.error("FCM send failed", res.status, text);
        }
      }
    }
    if (deadTokens.length) {
      await supabase.from("device_tokens").delete().in("token", deadTokens);
    }
    return new Response(JSON.stringify({ sent, removed: deadTokens.length }), { status: 200 });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
