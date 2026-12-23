package com.mostafa.rattel;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/* استقبال إشعارات Push عبر Firebase (FCM) — تصل والتطبيق مغلق.
   قاعدة البيانات تبقى على Supabase؛ Firebase للإشعارات فقط. */
public class RafiqMessagingService extends FirebaseMessagingService {

    static final String PREFS = "rattel_fcm";
    static final String KEY_TOKEN = "token";
    /* خروج من الحساب لم يكتمل بعده إلغاء رمز الجهاز (مثلًا بلا إنترنت) */
    static final String KEY_RESET = "reset_pending";
    /* آخر سبب لفشل الحصول على رمز الجهاز، يظهر في الإعدادات (بلا رموز) */
    static final String KEY_ERROR = "last_error";
    private static volatile boolean resetRunning = false;
    private static final String CHANNEL_ID = "rattel_updates";

    /* عزل آمن: تهيئة Firebase يدويًا داخل try/catch — فشلها لا يقفل التطبيق أبدًا */
    static boolean ensureFirebase(Context context) {
        try {
            if (!com.google.firebase.FirebaseApp.getApps(context).isEmpty()) return true;
            if (com.google.firebase.FirebaseApp.initializeApp(context) != null) return true;
            saveError(context, "init", new IllegalStateException("no firebase options"));
        } catch (Throwable t) {
            saveError(context, "init", t);
        }
        return false;
    }

    static void saveError(Context context, String stage, Throwable t) {
        Throwable root = t;
        while (root != null && root.getCause() != null && root.getCause() != root) root = root.getCause();
        String text = stage + ": " + (root == null ? "unknown"
                : root.getClass().getSimpleName() + " " + root.getMessage());
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_ERROR, text.length() > 180 ? text.substring(0, 180) : text).apply();
    }

    static String lastError(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_ERROR, "");
    }

    @Override
    public void onCreate() {
        ensureFirebase(this);
        super.onCreate();
    }

    static void saveToken(Context context, String token) {
        if (token == null || token.isEmpty() || resetPending(context)) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_TOKEN, token).remove(KEY_ERROR).apply();
    }

    static String savedToken(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_TOKEN, "");
    }

    static boolean resetPending(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_RESET, false);
    }

    /* عند الخروج: يُلغى رمز الجهاز حتى لا تصل إشعارات الحساب السابق إلى هذا
       الجهاز، ويحصل الحساب التالي على رمز جديد. العلامة تبقى حتى ينجح الإلغاء. */
    static void resetToken(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .remove(KEY_TOKEN).putBoolean(KEY_RESET, true).commit();
        runPendingReset(context);
    }

    static void runPendingReset(Context context) {
        if (resetRunning || !resetPending(context)) return;
        resetRunning = true;
        final Context app = context.getApplicationContext();
        try {
            ensureFirebase(app);
            com.google.firebase.messaging.FirebaseMessaging.getInstance().deleteToken()
                    .addOnCompleteListener(task -> {
                        if (task.isSuccessful()) {
                            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                                    .remove(KEY_RESET).commit();
                        } else {
                            saveError(app, "reset", task.getException());
                        }
                        resetRunning = false;
                    });
        } catch (Throwable t) {
            saveError(app, "reset", t);
            resetRunning = false;
        }
    }

    @Override
    public void onNewToken(String token) {
        saveToken(this, token);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        /* وصل على رمز حساب خرج صاحبه: لا يُعرض، ويُعاد طلب الإلغاء */
        if (resetPending(this)) {
            runPendingReset(this);
            return;
        }
        Map<String, String> data = message.getData();
        String title = firstNonEmpty(data.get("title"),
                message.getNotification() != null ? message.getNotification().getTitle() : null,
                "رفيق");
        String body = firstNonEmpty(data.get("body"),
                message.getNotification() != null ? message.getNotification().getBody() : null,
                "");
        showNotification(title, body, data);
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) {
            if (v != null && !v.isEmpty()) return v;
        }
        return "";
    }

    private void showNotification(String title, String body, Map<String, String> data) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "إشعارات رفيق", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("طلبات التسميع واعتماد الأوراد والمكافآت");
            channel.enableVibration(true);
            nm.createNotificationChannel(channel);
        }
        String notificationId = data.getOrDefault("id", "");
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.putExtra("rattel_notif_id", notificationId);
        intent.putExtra("rattel_notif_type", data.getOrDefault("type", ""));
        intent.putExtra("rattel_ward_id", data.getOrDefault("ward_id", ""));
        intent.putExtra("rattel_plan_id", data.getOrDefault("plan_id", ""));
        intent.putExtra("rattel_reward_id", data.getOrDefault("reward_id", ""));
        intent.putExtra("rattel_notif_title", title);
        intent.putExtra("rattel_notif_body", body);
        String key = notificationId.isEmpty()
                ? String.valueOf(System.currentTimeMillis()) : notificationId;
        intent.setData(Uri.parse("rattel://notification/" + Uri.encode(key)));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(this, key.hashCode(), intent, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        Notification notification = builder
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(pending)
                .setAutoCancel(true)
                /* حماية المكالمة: اهتزاز فقط دون صوت أثناء مكالمة جارية */
                .setDefaults(MainActivity.isInCall(this)
                        ? Notification.DEFAULT_VIBRATE
                        : Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
                .build();
        try {
            nm.notify(key.hashCode(), notification);
        } catch (Exception ignored) {
        }
    }
}
