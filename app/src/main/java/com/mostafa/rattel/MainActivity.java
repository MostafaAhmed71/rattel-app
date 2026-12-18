package com.mostafa.rattel;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import android.util.Base64;

public class MainActivity extends Activity {
    private WebView webView;
    private PermissionRequest pendingWebPermission;
    private static final int MIC_PERMISSION_REQUEST = 1;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 2;
    private static final int CAMERA_PERMISSION_REQUEST = 3;
    private static final String NOTIFICATION_CHANNEL_ID = "rattel_updates";
    private static int nextNotificationId = 1000;
    private long updateDownloadId = -1;
    private String pendingNotificationDestination = "";
    private String pendingInviteCode = "";
    private BroadcastReceiver downloadReceiver;
    private String cachedFontBase64;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        createNotificationChannel();
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        /* قراءة بيانات صفحات المصحف من assets دون إنترنت */
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowContentAccess(true);
        /* لا نطلب الميكروفون عند الفتح؛ يُطلب وقت التسجيل عبر الجسر أو طلب WebView */
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleWebPermissionRequest(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebPermission == request) pendingWebPermission = null;
            }
        });
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new AndroidBridge(), "Android");
        webView.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        setContentView(webView);
        captureNotificationDestination(getIntent());
        captureInviteCode(getIntent());
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureNotificationDestination(intent);
        captureInviteCode(intent);
        deliverNotificationDestination();
        deliverInviteCode();
    }

    private void captureNotificationDestination(Intent intent) {
        if (intent == null || !intent.hasExtra("rattel_notif_type")) return;
        try {
            JSONObject dest = new JSONObject();
            dest.put("id", intent.getStringExtra("rattel_notif_id"));
            dest.put("type", intent.getStringExtra("rattel_notif_type"));
            dest.put("ward_id", intent.getStringExtra("rattel_ward_id"));
            dest.put("plan_id", intent.getStringExtra("rattel_plan_id"));
            dest.put("reward_id", intent.getStringExtra("rattel_reward_id"));
            dest.put("title", intent.getStringExtra("rattel_notif_title"));
            dest.put("body", intent.getStringExtra("rattel_notif_body"));
            pendingNotificationDestination = dest.toString();
        } catch (Exception ignored) {
            pendingNotificationDestination = "";
        }
    }

    private void deliverNotificationDestination() {
        if (webView == null || pendingNotificationDestination.isEmpty()) return;
        String payload = pendingNotificationDestination;
        pendingNotificationDestination = "";
        String script = "!!(window.__rattelNotificationDestination && " +
                "(window.__rattelNotificationDestination(" + JSONObject.quote(payload) + "), true));";
        webView.evaluateJavascript(script, value -> {
            if (!"true".equals(value)) pendingNotificationDestination = payload;
        });
    }

    private void captureInviteCode(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null || !"rattel".equals(data.getScheme())
                || !"invite".equals(data.getHost())) return;
        String code = data.getQueryParameter("code");
        if (code == null || code.trim().isEmpty()) {
            String path = data.getLastPathSegment();
            code = path == null ? "" : path;
        }
        if (code != null && !code.trim().isEmpty()) pendingInviteCode = code.trim();
    }

    private void deliverInviteCode() {
        if (webView == null || pendingInviteCode.isEmpty()) return;
        String code = pendingInviteCode;
        String script = "!!(window.__rattelInviteCode && " +
                "(window.__rattelInviteCode(" + JSONObject.quote(code) + "), true));";
        webView.evaluateJavascript(script, value -> {
            if ("true".equals(value)) pendingInviteCode = "";
        });
    }

    private boolean hasCameraPermission() {
        return checkSelfPermission(Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasMicPermission() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void handleWebPermissionRequest(PermissionRequest request) {
        boolean wantsAudio = false;
        boolean wantsVideo = false;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) wantsAudio = true;
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) wantsVideo = true;
        }
        if (wantsVideo && !hasCameraPermission()) {
            if (pendingWebPermission != null) pendingWebPermission.deny();
            pendingWebPermission = request;
            requestPermissions(new String[]{Manifest.permission.CAMERA},
                    CAMERA_PERMISSION_REQUEST);
            return;
        }
        if (wantsAudio && !hasMicPermission()) {
            /* Chromium يرفض الالتقاط إن مُنح مورد WebView قبل صلاحية أندرويد؛
               احتفظ بالطلب واطلب الصلاحية ثم امنحه عند الموافقة */
            if (pendingWebPermission != null) pendingWebPermission.deny();
            pendingWebPermission = request;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},
                    MIC_PERMISSION_REQUEST);
            return;
        }
        request.grant(request.getResources());
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if ((requestCode != MIC_PERMISSION_REQUEST
                && requestCode != CAMERA_PERMISSION_REQUEST)
                || pendingWebPermission == null) return;
        PermissionRequest request = pendingWebPermission;
        pendingWebPermission = null;
        boolean ok = requestCode == CAMERA_PERMISSION_REQUEST
                ? hasCameraPermission() : hasMicPermission();
        if (ok) {
            request.grant(request.getResources());
        } else {
            request.deny();
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(NOTIFICATION_CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
                NOTIFICATION_CHANNEL_ID, "إشعارات رُتِّل", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("طلبات التسميع واعتماد الأوراد والمكافآت");
        channel.enableVibration(true);
        nm.createNotificationChannel(channel);
    }

    private boolean hasNotificationPermission() {
        return Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
    }

    private void showSystemNotification(String title, String body) {
        showSystemNotification(title, body, "", "", "", "", "");
    }

    private void showSystemNotification(String title, String body, String type,
                                        String wardId, String planId, String rewardId,
                                        String notificationId) {
        if (!hasNotificationPermission()) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("rattel_notif_id", notificationId == null ? "" : notificationId);
        intent.putExtra("rattel_notif_type", type == null ? "" : type);
        intent.putExtra("rattel_ward_id", wardId == null ? "" : wardId);
        intent.putExtra("rattel_plan_id", planId == null ? "" : planId);
        intent.putExtra("rattel_reward_id", rewardId == null ? "" : rewardId);
        intent.putExtra("rattel_notif_title", title == null ? "" : title);
        intent.putExtra("rattel_notif_body", body == null ? "" : body);
        /* data مميز + requestCode مختلف حتى لا تخلط PendingIntent وجهات الإشعارات */
        String key = (notificationId == null || notificationId.isEmpty())
                ? String.valueOf(nextNotificationId) : notificationId;
        intent.setData(Uri.parse("rattel://notification/" + Uri.encode(key)));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(
                this, key.hashCode(), intent, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
                : new Notification.Builder(this);
        Notification notification = builder
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title == null || title.isEmpty() ? "رُتِّل" : title)
                .setContentText(body == null ? "" : body)
                .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
                .build();
        try {
            nm.notify(nextNotificationId++, notification);
        } catch (Exception ignored) {
            /* التنبيه داخل التطبيق يظهر على أي حال */
        }
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }

    private void installDownloadedApk(long downloadId) {
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        Uri uri = dm.getUriForDownloadedFile(downloadId);
        if (uri == null) {
            toast("تعذر العثور على ملف التحديث بعد تنزيله");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (Exception e) {
            toast("تعذر فتح مثبّت التحديث، اسمح للتطبيق بتثبيت التطبيقات من الإعدادات");
        }
    }

    private void startUpdateDownload(String url) {
        try {
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle("تحديث رُتِّل");
            request.setDescription("جارٍ تنزيل النسخة الجديدة");
            request.setMimeType("application/vnd.android.package-archive");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "rattel-update.apk");
            updateDownloadId = dm.enqueue(request);
            toast("بدأ تنزيل التحديث");

            if (downloadReceiver != null) {
                try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) {}
            }
            downloadReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                    if (id != updateDownloadId) return;
                    DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(id));
                    boolean ok = false;
                    if (cursor != null && cursor.moveToFirst()) {
                        int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                        ok = status == DownloadManager.STATUS_SUCCESSFUL;
                        cursor.close();
                    }
                    if (ok) {
                        toast("اكتمل التنزيل، أكّد التثبيت");
                        installDownloadedApk(id);
                    } else {
                        toast("فشل تنزيل التحديث، تحقق من الاتصال وحاول مرة أخرى");
                    }
                }
            };
            IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(downloadReceiver, filter);
            }
        } catch (Exception e) {
            toast("تعذر بدء تنزيل التحديث، تحقق من الاتصال وحاول مرة أخرى");
        }
    }

    /* ===== تذكير ورد اليوم المجدول (AlarmManager دون مكتبات) =====
       تنبيه دقيق إن منح المستخدم إذنه (أندرويد ١٢+)، وإلا تنبيه غير دقيق
       قد يؤخره النظام دقائق خاصة مع توفير البطارية. يُحفظ الموعد في
       SharedPreferences ويُعاد جدولته بعد إعادة تشغيل الجهاز. */
    private static final String REMINDER_PREFS = "rattel_reminder";
    private static final int REMINDER_REQUEST_CODE = 7401;
    private static final int REMINDER_NOTIFICATION_ID = 7402;

    private static PendingIntent reminderPendingIntent(Context ctx, String title, String body) {
        Intent intent = new Intent(ctx, ReminderReceiver.class);
        intent.setAction("com.mostafa.rattel.WARD_REMINDER");
        intent.putExtra("title", title == null ? "" : title);
        intent.putExtra("body", body == null ? "" : body);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, REMINDER_REQUEST_CODE, intent, flags);
    }

    private static boolean canExactAlarm(Context ctx) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    /* يعيد "exact" أو "inexact" أو "" عند الفشل حتى تعرض الواجهة الحد بصدق */
    private static String scheduleReminderAlarm(Context ctx, long triggerAtMillis,
                                                String title, String body) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null || triggerAtMillis <= System.currentTimeMillis()) return "";
        PendingIntent pending = reminderPendingIntent(ctx, title, body);
        try {
            if (canExactAlarm(ctx)) {
                am.setExactAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP, triggerAtMillis, pending);
                return "exact";
            }
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pending);
            return "inexact";
        } catch (Exception e) {
            return "";
        }
    }

    public static class ReminderReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String title = intent.getStringExtra("title");
            String body = intent.getStringExtra("body");
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationManager nm = (NotificationManager)
                        context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(NOTIFICATION_CHANNEL_ID) == null) {
                    NotificationChannel channel = new NotificationChannel(
                            NOTIFICATION_CHANNEL_ID, "إشعارات رُتِّل",
                            NotificationManager.IMPORTANCE_HIGH);
                    channel.setDescription("طلبات التسميع واعتماد الأوراد والمكافآت");
                    channel.enableVibration(true);
                    nm.createNotificationChannel(channel);
                }
            }
            if (Build.VERSION.SDK_INT >= 33
                    && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            Intent open = new Intent(context, MainActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.putExtra("rattel_notif_type", "ward_reminder");
            open.putExtra("rattel_notif_title", title == null ? "" : title);
            open.putExtra("rattel_notif_body", body == null ? "" : body);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pending = PendingIntent.getActivity(
                    context, REMINDER_NOTIFICATION_ID, open, flags);
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(context, NOTIFICATION_CHANNEL_ID)
                    : new Notification.Builder(context);
            Notification notification = builder
                    .setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setContentTitle(title == null || title.isEmpty() ? "رُتِّل" : title)
                    .setContentText(body == null ? "" : body)
                    .setStyle(new Notification.BigTextStyle()
                            .bigText(body == null ? "" : body))
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
                    .build();
            NotificationManager nm = (NotificationManager)
                    context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                try { nm.notify(REMINDER_NOTIFICATION_ID, notification); }
                catch (Exception ignored) {}
            }
            /* موعد واحد فقط؛ الواجهة تعيد الجدولة عند فتح التطبيق وجلب البيانات */
            context.getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE)
                    .edit().remove("trigger_at").apply();
        }
    }

    public static class BootReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
            SharedPreferences prefs =
                    context.getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE);
            long triggerAt = prefs.getLong("trigger_at", 0);
            if (triggerAt > System.currentTimeMillis()) {
                scheduleReminderAlarm(context, triggerAt,
                        prefs.getString("title", ""), prefs.getString("body", ""));
            }
        }
    }

    public class AndroidBridge {
        @JavascriptInterface
        public boolean hasMicPermission() {
            return MainActivity.this.hasMicPermission();
        }

        @JavascriptInterface
        public void requestMicPermission() {
            runOnUiThread(() -> {
                if (!MainActivity.this.hasMicPermission()) {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},
                            MIC_PERMISSION_REQUEST);
                }
            });
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33 && !hasNotificationPermission()) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            NOTIFICATION_PERMISSION_REQUEST);
                }
            });
        }

        @JavascriptInterface
        public void showNotification(final String title, final String body) {
            runOnUiThread(() -> showSystemNotification(title, body));
        }

        @JavascriptInterface
        public void showNotificationDest(final String title, final String body,
                                         final String type, final String wardId,
                                         final String planId, final String rewardId,
                                         final String notificationId) {
            runOnUiThread(() -> showSystemNotification(
                    title, body, type, wardId, planId, rewardId, notificationId));
        }

        @JavascriptInterface
        public String consumeInviteCode() {
            String code = pendingInviteCode;
            pendingInviteCode = "";
            return code;
        }

        /* مشاركة أندرويد الأصلية: واتساب/تيليجرام وكل تطبيقات المشاركة */
        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_SUBJECT, title == null ? "" : title);
                    send.putExtra(Intent.EXTRA_TEXT, text == null ? "" : text);
                    startActivity(Intent.createChooser(send,
                            title == null || title.isEmpty() ? "مشاركة" : title));
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public String consumeNotificationDestination() {
            String payload = pendingNotificationDestination;
            pendingNotificationDestination = "";
            return payload;
        }

        @JavascriptInterface
        public void updateApp(final String url) {
            runOnUiThread(() -> startUpdateDownload(url));
        }

        /* قراءة صفحة مصحف من assets مباشرة: XHR من file:///android_asset
           يُمنع على بعض أجهزة WebView فيعلق فتح الصفحات للأبد */
        @JavascriptInterface
        public String readMushafPage(int page) {
            if (page < 1 || page > 604) return "";
            String name = String.format(java.util.Locale.US,
                    "mushaf/pages/%03d.json", page);
            try (InputStream in = getAssets().open(name)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        /* خط حفص base64 مرة واحدة: @font-face بمسار file:// نسبي قد يُمنع
           بنفس سبب XHR، فيحقنه JS كـdata URI */
        @JavascriptInterface
        public String readFontBase64() {
            if (cachedFontBase64 != null) return cachedFontBase64;
            try (InputStream in = getAssets().open("fonts/UthmanicHafs_V22.ttf")) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
                cachedFontBase64 = Base64.encodeToString(
                        out.toByteArray(), Base64.NO_WRAP);
                return cachedFontBase64;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String scheduleWardReminder(long triggerAtMillis, String title, String body) {
            String mode = scheduleReminderAlarm(
                    MainActivity.this, triggerAtMillis, title, body);
            if (!mode.isEmpty()) {
                getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE).edit()
                        .putLong("trigger_at", triggerAtMillis)
                        .putString("title", title == null ? "" : title)
                        .putString("body", body == null ? "" : body)
                        .apply();
            }
            return mode;
        }

        @JavascriptInterface
        public void cancelWardReminder() {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(reminderPendingIntent(MainActivity.this, "", ""));
            getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE)
                    .edit().clear().apply();
        }

        @JavascriptInterface
        public boolean canScheduleExactAlarms() {
            return canExactAlarm(MainActivity.this);
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 31) return;
                try {
                    Intent intent = new Intent(
                            Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public int getVersionCode() {
            try {
                if (Build.VERSION.SDK_INT >= 28) {
                    return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
                }
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            } catch (Exception e) {
                return 0;
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
