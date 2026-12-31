package com.mostafa.rattel;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationChannelGroup;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.DownloadManager;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.pm.ResolveInfo;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.view.View;
import android.view.MotionEvent;
import android.view.KeyEvent;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.view.Gravity;
import android.window.OnBackInvokedCallback;
import android.view.WindowManager;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.graphics.BitmapFactory;
import android.animation.ObjectAnimator;
import android.view.animation.LinearInterpolator;
import java.util.Locale;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import android.content.res.AssetFileDescriptor;
import java.nio.charset.StandardCharsets;
import android.util.Base64;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends Activity {
    private WebView webView;
    private PermissionRequest pendingWebPermission;
    private static final int MIC_PERMISSION_REQUEST = 1;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 2;
    private static final int CAMERA_PERMISSION_REQUEST = 3;
    private static final int LOCATION_PERMISSION_REQUEST = 4;
    private static final int ALL_PERMISSIONS_REQUEST = 5;
    private String pendingGeoOrigin;
    private GeolocationPermissions.Callback pendingGeoCallback;
    private static final String NOTIFICATION_CHANNEL_ID = "rattel_updates";
    private static int nextNotificationId = 1000;
    private long updateDownloadId = -1;
    private String pendingNotificationDestination = "";
    private String pendingInviteCode = "";
    private String pendingWidgetRoute = "";
    private BroadcastReceiver downloadReceiver;
    private String cachedFontBase64;
    private long lastRootBackAt = 0;
    private OnBackInvokedCallback backCallback;
    /* التعرف الصوتي النيتف («المصحف يسمعك»): WebView أندرويد لا يوفر
       webkitSpeechRecognition، فالضغط على «ابدأ التسميع» كان بلا أثر */
    private SpeechRecognizer speechRecognizer;
    private boolean speechWant;
    private boolean speechActive;
    private final Handler speechHandler = new Handler(Looper.getMainLooper());
    /* تسجيل «صوتك في الأذكار» نيتف: getUserMedia في WebView لا يستجيب
       على أجهزة كثيرة فكان «ابدأ التسجيل» بلا أثر */
    private MediaRecorder myVoiceRecorder;
    private MediaPlayer myVoicePlayer;
    private boolean myVoiceWant;
    /* بدائل التعرف الصوتي: كل خدمات الجهاز × لغات عربية بديلة قبل الاستسلام */

    /* ===== التعرف القرآني أوفلاين («المصحف يسمعك») =====
       تعرف نظام أندرويد العربي غير متاح على جهاز مصطفى، فالحل نموذج
       quran-asr-small (MIT، ‏36MB int8، متخصص في التلاوة) يعمل بمكتبة
       sherpa-onnx (Apache-2.0) المضمّنة، والنموذج يُنزَّل مرة واحدة
       باختيار المستخدم من Hugging Face ثم يعمل أوفلاين وصوته لا يغادر
       الجهاز. التحقق ببصمة SHA-256 المنشورة قبل الاعتماد. */
    private static final String ASR_MODEL_URL =
            "https://huggingface.co/Abdou/quran-asr-small/resolve/"
            + "89fa27a5f643fe6c565725f7869a7312337d9e3c/model.int8.onnx";
    private static final String ASR_TOKENS_URL =
            "https://huggingface.co/Abdou/quran-asr-small/resolve/"
            + "89fa27a5f643fe6c565725f7869a7312337d9e3c/tokens.txt";
    private static final String ASR_MODEL_SHA256 =
            "88f9df290d57b8890275d79187b77515aeeb12626a42bc76cbd0f8bfcaff00f0";
    private static final long ASR_MODEL_SIZE = 36081762L;
    private volatile boolean asrDownloading;
    private volatile int asrDownloadPct;
    private volatile boolean asrCapturing;
    private com.k2fsa.sherpa.onnx.OfflineRecognizer asrRecognizer;
    private final String[] speechLangs = {"ar-SA", "ar-EG", "ar", ""};
    private int speechLangIdx;
    private int speechServiceIdx;
    private java.util.List<ComponentName> speechServices;
    private boolean listenWant;
    private MediaRecorder listenRecorder;
    private MediaPlayer listenPlayer;
    private File listenFile() { return new File(getFilesDir(), "listen_record.m4a"); }
    /* تسجيل جلسة «المصحف يسمعك» كاملًا (WAV محلي، لا يغادر الجهاز)
       وخيوط الفك/الجزئي وحارس جلسة حتى لا تختلط نتائج جلسة سابقة */
    private File listenSessionFile() { return new File(getFilesDir(), "listen_session.wav"); }
    private final Object listenSessionLock = new Object();
    private final Object asrRecognizerLock = new Object();
    private volatile boolean asrDecodeBusy;
    private volatile long asrLastFinalSeq;
    private volatile long asrTaskSeq;
    private volatile long asrSessionSeq;
    private Thread asrCaptureThread;
    private void writeWavHeader(File f, long dataBytes, int sampleRate) {
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "rw")) {
            byte[] h = new byte[44];
            System.arraycopy("RIFF".getBytes("US-ASCII"), 0, h, 0, 4);
            putLe32(h, 4, 36 + dataBytes);
            System.arraycopy("WAVEfmt ".getBytes("US-ASCII"), 0, h, 8, 8);
            putLe32(h, 16, 16);            /* حجم fmt */
            putLe16(h, 20, 1);             /* PCM */
            putLe16(h, 22, 1);             /* قناة واحدة */
            putLe32(h, 24, sampleRate);
            putLe32(h, 28, sampleRate * 2L);
            putLe16(h, 32, 2);             /* block align */
            putLe16(h, 34, 16);            /* بت لكل عينة */
            System.arraycopy("data".getBytes("US-ASCII"), 0, h, 36, 4);
            putLe32(h, 40, dataBytes);
            raf.seek(0); raf.write(h);
        } catch (Exception ignored) {}
    }
    private void putLe32(byte[] b, int off, long v) {
        b[off] = (byte) v; b[off + 1] = (byte) (v >> 8);
        b[off + 2] = (byte) (v >> 16); b[off + 3] = (byte) (v >> 24);
    }
    private void putLe16(byte[] b, int off, int v) {
        b[off] = (byte) v; b[off + 1] = (byte) (v >> 8);
    }
    private void listenPlayJs(String status) {
        speechJs("window.__rafiqListenPlayStatus&&__rafiqListenPlayStatus('"
                + status + "')");
    }
    private void stopListenPlayerInternal() {
        if (listenPlayer != null) {
            try { listenPlayer.stop(); } catch (Exception ignored) {}
            try { listenPlayer.release(); } catch (Exception ignored) {}
            listenPlayer = null;
        }
    }
    private boolean playListenFileInternal(File f) {
        if (f == null || !f.exists() || f.length() <= 44) return false;
        runOnUiThread(() -> {
            try {
                stopListenPlayerInternal();
                listenPlayer = new MediaPlayer();
                listenPlayer.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                listenPlayer.setDataSource(f.getAbsolutePath());
                listenPlayer.setOnCompletionListener(mp -> {
                    try { mp.release(); } catch (Exception ignored) {}
                    if (listenPlayer == mp) listenPlayer = null;
                    listenPlayJs("ended");
                });
                listenPlayer.setOnErrorListener((mp, what, extra) -> {
                    try { mp.release(); } catch (Exception ignored) {}
                    if (listenPlayer == mp) listenPlayer = null;
                    listenPlayJs("stopped");
                    return true;
                });
                listenPlayer.prepare(); listenPlayer.start();
            } catch (Exception e) {
                listenPlayer = null; listenPlayJs("stopped");
            }
        });
        return true;
    }
    private void listenRecJs(String status) {
        speechJs("window.__rafiqListenRecordStatus&&__rafiqListenRecordStatus('" + status + "')");
    }
    private String startListenRecordInternal() {
        try {
            if (listenPlayer != null) { try { listenPlayer.release(); } catch (Exception ignored) {} listenPlayer = null; }
            if (listenRecorder != null) { try { listenRecorder.release(); } catch (Exception ignored) {} listenRecorder = null; }
            MediaRecorder rec = Build.VERSION.SDK_INT >= 31
                    ? new MediaRecorder(this) : new MediaRecorder();
            rec.setAudioSource(MediaRecorder.AudioSource.MIC);
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            rec.setAudioEncodingBitRate(96000);
            rec.setAudioSamplingRate(44100);
            rec.setMaxDuration(300000);
            rec.setOutputFile(listenFile().getAbsolutePath());
            rec.setOnInfoListener((r, what, extra) -> {
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED)
                    stopListenRecordInternal();
            });
            rec.prepare(); rec.start();
            listenRecorder = rec;
            listenRecJs("recording");
            return "recording";
        } catch (Exception e) {
            listenRecorder = null; listenRecJs("error"); return "error";
        }
    }
    private void stopListenRecordInternal() {
        MediaRecorder rec = listenRecorder; listenRecorder = null; listenWant = false;
        if (rec == null) return;
        try { rec.stop(); } catch (Exception ignored) {}
        try { rec.release(); } catch (Exception ignored) {}
        File f = listenFile();
        listenRecJs(f.exists() && f.length() > 0 ? "saved" : "error");
    }
    private java.util.List<ComponentName> querySpeechServices() {
        java.util.List<ComponentName> out = new ArrayList<>();
        out.add(null); /* الافتراضية أولًا */
        try {
            Intent intent = new Intent("android.speech.RecognitionService");
            for (ResolveInfo ri : getPackageManager().queryIntentServices(intent, 0)) {
                if (ri.serviceInfo == null) continue;
                ComponentName cn = new ComponentName(
                        ri.serviceInfo.packageName, ri.serviceInfo.name);
                if (!out.contains(cn)) out.add(cn);
            }
        } catch (Exception ignored) {}
        return out;
    }
    private void destroySpeechRecognizer() {
        if (speechRecognizer != null) {
            try { speechRecognizer.cancel(); } catch (Exception ignored) {}
            try { speechRecognizer.destroy(); } catch (Exception ignored) {}
            speechRecognizer = null;
        }
    }
    /* عند غياب العربية: جرّب اللغة التالية، ثم خدمة تعرف أخرى، قبل الخطأ */
    private boolean speechTryNextAlternative() {
        if (speechLangIdx + 1 < speechLangs.length) {
            speechLangIdx++;
        } else {
            if (speechServices == null) speechServices = querySpeechServices();
            if (speechServiceIdx + 1 >= speechServices.size()) return false;
            speechServiceIdx++;
            speechLangIdx = 0;
            destroySpeechRecognizer();
        }
        speechHandler.postDelayed(() -> startSpeechInternal(), 350);
        return true;
    }
    private File myVoiceFile() { return new File(getFilesDir(), "my_adhkar_voice.m4a"); }
    private void myVoiceJs(String status) {
        speechJs("window.__rafiqVoiceStatus&&__rafiqVoiceStatus('" + status + "')");
    }
    private String startMyVoiceInternal() {
        try {
            stopMyVoicePlayer();
            if (myVoiceRecorder != null) {
                try { myVoiceRecorder.release(); } catch (Exception ignored) {}
                myVoiceRecorder = null;
            }
            MediaRecorder rec = Build.VERSION.SDK_INT >= 31
                    ? new MediaRecorder(this) : new MediaRecorder();
            rec.setAudioSource(MediaRecorder.AudioSource.MIC);
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            rec.setAudioEncodingBitRate(96000);
            rec.setAudioSamplingRate(44100);
            rec.setMaxDuration(30000);
            rec.setOutputFile(myVoiceFile().getAbsolutePath());
            rec.setOnInfoListener((r, what, extra) -> {
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED)
                    stopMyVoiceInternal();
            });
            rec.prepare();
            rec.start();
            myVoiceRecorder = rec;
            myVoiceJs("recording");
            return "recording";
        } catch (Exception e) {
            myVoiceRecorder = null;
            myVoiceJs("error");
            return "error";
        }
    }
    private void stopMyVoiceInternal() {
        MediaRecorder rec = myVoiceRecorder;
        myVoiceRecorder = null;
        myVoiceWant = false;
        if (rec == null) return;
        try { rec.stop(); } catch (Exception ignored) {}
        try { rec.release(); } catch (Exception ignored) {}
        File f = myVoiceFile();
        myVoiceJs(f.exists() && f.length() > 0 ? "saved" : "error");
    }
    private void stopMyVoicePlayer() {
        if (myVoicePlayer != null) {
            try { myVoicePlayer.release(); } catch (Exception ignored) {}
            myVoicePlayer = null;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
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
        settings.setGeolocationEnabled(true);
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

            /* موقع WebView: امنحه فقط بعد إذن موقع أندرويد نفسه */
            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin, GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                if (pendingGeoCallback != null) {
                    pendingGeoCallback.invoke(pendingGeoOrigin, false, false);
                }
                pendingGeoOrigin = origin;
                pendingGeoCallback = callback;
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION},
                        LOCATION_PERMISSION_REQUEST);
            }

            @Override
            public void onGeolocationPermissionsHidePrompt() {
                pendingGeoOrigin = null;
                pendingGeoCallback = null;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            /* بث القصص: رابط Drive المباشر (uc?export=download) يرد
               بإعادة توجيه/تنزيل لا يفهمه عنصر <video> في WebView
               فيقف عند 0:00 بلا مدة. نعترض مضيفًا وهميًا ونمرر
               الطلب نيتف مع Range ونعيد MP4 صريحًا. */
            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {
                try {
                    Uri u = request.getUrl();
                    if (u != null && "stories.rafiq.local".equals(u.getHost())) {
                        String path = u.getPath();
                        if (path != null && path.startsWith("/story/")
                                && path.endsWith(".mp4")) {
                            int n = Integer.parseInt(path.substring(
                                    7, path.length() - 4));
                            return proxyStoryStream(request, n);
                        }
                    }
                } catch (Exception ignored) {}
                return super.shouldInterceptRequest(view, request);
            }
        });
        webView.addJavascriptInterface(new AndroidBridge(), "Android");
        webView.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        setContentView(webView);
        /* إيماءة الرجوع الحديثة (أندرويد ١٣+): نفس معالج زر الرجوع */
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::handleSystemBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        }
        captureNotificationDestination(getIntent());
        captureInviteCode(getIntent());
        captureWidgetRoute(getIntent());
        webView.loadUrl("file:///android_asset/index.html");
        /* تهيئة Firebase بعد فتح الواجهة وبعزل كامل: فشلها لا يمنع الإقلاع */
        webView.postDelayed(() -> RafiqMessagingService.ensureFirebase(MainActivity.this), 1500);
    }


    /* ===== بث القصص القرآنية عبر اعتراض WebView =====
       Drive لا يقدم رابط بث MP4 مباشرًا صالحًا لعنصر الفيديو:
       uc?export=download يعيد توجيهًا لملف تنزيل، فيعرض WebView
       الملصق ويقف عند 0:00 دون بيانات وصفية. هنا نجلب الملف
       نيتف مع تمرير Range (للبدء الفوري والتقديم) ونعيد الاستجابة
       بنوع video/mp4 صريح. التنزيل دون نت يبقى كما هو. */
    private String storyDriveId(int n) {
        try (InputStream in = getAssets().open("stories-catalog.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            JSONArray stories = new JSONObject(
                    new String(out.toByteArray(), StandardCharsets.UTF_8))
                    .getJSONArray("stories");
            for (int i = 0; i < stories.length(); i++) {
                JSONObject story = stories.getJSONObject(i);
                if (story.optInt("n") == n) return story.optString("id", "");
            }
        } catch (Exception ignored) {}
        return "";
    }

    private WebResourceResponse storyStreamError() {
        return new WebResourceResponse("text/plain", "UTF-8", 502,
                "Bad Gateway", new HashMap<>(),
                new java.io.ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse proxyStoryStream(
            WebResourceRequest request, int n) {
        String id = storyDriveId(n);
        if (id.isEmpty()) return storyStreamError();
        String range = null;
        if (request.getRequestHeaders() != null) {
            for (Map.Entry<String, String> h
                    : request.getRequestHeaders().entrySet()) {
                if ("Range".equalsIgnoreCase(h.getKey())) {
                    range = h.getValue();
                    break;
                }
            }
        }
        String url = "https://drive.google.com/uc?export=download"
                + "&confirm=t&id=" + Uri.encode(id);
        String cookies = "";
        try {
            for (int hop = 0; hop < 6; hop++) {
                String host = new URL(url).getHost();
                if (!("drive.google.com".equals(host)
                        || "drive.usercontent.google.com".equals(host))) {
                    return storyStreamError();
                }
                HttpURLConnection conn = (HttpURLConnection)
                        new URL(url).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent",
                        "Mozilla/5.0 (Linux; Android) Rafiq");
                conn.setRequestProperty("Accept", "video/mp4,*/*");
                if (range != null && !range.isEmpty()) {
                    conn.setRequestProperty("Range", range);
                }
                if (!cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
                int code = conn.getResponseCode();
                List<String> setCookies =
                        conn.getHeaderFields().get("Set-Cookie");
                if (setCookies != null) {
                    StringBuilder joined = new StringBuilder(cookies);
                    for (String c : setCookies) {
                        String pair = c.split(";", 2)[0];
                        if (joined.length() > 0) joined.append("; ");
                        joined.append(pair);
                    }
                    cookies = joined.toString();
                }
                if (code == 301 || code == 302 || code == 303
                        || code == 307 || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.isEmpty()) {
                        return storyStreamError();
                    }
                    url = new URL(new URL(url), location).toString();
                    continue;
                }
                String type = conn.getContentType();
                if ((code != 200 && code != 206) || type == null
                        || type.toLowerCase(Locale.US).startsWith("text/html")) {
                    conn.disconnect();
                    return storyStreamError();
                }
                Map<String, String> headers = new HashMap<>();
                headers.put("Accept-Ranges", "bytes");
                headers.put("Cache-Control", "no-store");
                long length = conn.getContentLengthLong();
                if (length >= 0) {
                    headers.put("Content-Length", String.valueOf(length));
                }
                String contentRange = conn.getHeaderField("Content-Range");
                if (contentRange != null) {
                    headers.put("Content-Range", contentRange);
                }
                return new WebResourceResponse("video/mp4", null, code,
                        code == 206 ? "Partial Content" : "OK", headers,
                        new BufferedInputStream(conn.getInputStream(), 65536));
            }
        } catch (Exception ignored) {}
        return storyStreamError();
    }

    @Override
    protected void onResume() {
        super.onResume();
        instance = this;
        appForeground = true;
        hideMediaPill();
        notifyPermissionsChanged();
    }

    @Override
    protected void onPause() {
        super.onPause();
        appForeground = false;
        /* خرج من التطبيق والصوت شغال: شريط عائم صغير (Dynamic Island) */
        if (nowPlayingTitle != null && !nowPlayingTitle.isEmpty() && nowPlayingPlaying)
            showMediaPill();
    }

    /* الواجهة تعيد فحص الصلاحيات فورًا: بعد منح/رفض من طلب النظام أو الرجوع
       من صفحات إعدادات أندرويد (النافذة العائمة، المنبه الدقيق، البطارية...) */
    private void notifyPermissionsChanged() {
        if (webView == null) return;
        webView.evaluateJavascript(
                "window.__rafiqPermissionsChanged&&window.__rafiqPermissionsChanged()",
                null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureNotificationDestination(intent);
        captureInviteCode(intent);
        captureWidgetRoute(intent);
        deliverNotificationDestination();
        deliverInviteCode();
        deliverWidgetRoute();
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

    /* اختصارات الويدجت: المصحف/الأذكار/القبلة/السبحة/الورد تفتح مكانها */
    private void captureWidgetRoute(Intent intent) {
        if (intent == null) return;
        String route = intent.getStringExtra("rattel_widget_route");
        if (route != null && !route.trim().isEmpty()) pendingWidgetRoute = route.trim();
    }

    private void deliverWidgetRoute() {
        if (webView == null || pendingWidgetRoute.isEmpty()) return;
        String route = pendingWidgetRoute;
        String script = "!!(window.__rafiqWidgetRoute && " +
                "(window.__rafiqWidgetRoute(" + JSONObject.quote(route) + "), true));";
        webView.evaluateJavascript(script, value -> {
            if ("true".equals(value)) pendingWidgetRoute = "";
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

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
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
        if ((requestCode == MIC_PERMISSION_REQUEST
                || requestCode == CAMERA_PERMISSION_REQUEST)
                && pendingWebPermission != null) {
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
        if (requestCode == MIC_PERMISSION_REQUEST && myVoiceWant) {
            myVoiceWant = false;
            if (hasMicPermission()) startMyVoiceInternal();
            else myVoiceJs("permission");
        }
        if (requestCode == MIC_PERMISSION_REQUEST && listenWant) {
            listenWant = false;
            if (hasMicPermission()) startListenRecordInternal();
            else listenRecJs("permission");
        }
        if (requestCode == MIC_PERMISSION_REQUEST && speechWant) {
            if (hasMicPermission() && asrModelReady()) startAsrCapture();
            else if (hasMicPermission()) startSpeechInternal();
            else speechJs("window.__rafiqSpeechError&&__rafiqSpeechError(9)");
        }
        if (requestCode == LOCATION_PERMISSION_REQUEST && pendingGeoCallback != null) {
            GeolocationPermissions.Callback callback = pendingGeoCallback;
            String origin = pendingGeoOrigin;
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
            callback.invoke(origin, hasLocationPermission(), false);
        }
        notifyPermissionsChanged();
    }


    private File asrDir() {
        File dir = new File(getFilesDir(), "quran-asr");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private boolean asrModelReady() {
        File model = new File(asrDir(), "model.int8.onnx");
        File tokens = new File(asrDir(), "tokens.txt");
        return model.exists() && model.length() == ASR_MODEL_SIZE
                && tokens.exists() && tokens.length() > 0;
    }

    private void asrJs(String script) { speechJs(script); }

    private void downloadAsrModelInternal() {
        if (asrDownloading || asrModelReady()) return;
        asrDownloading = true;
        asrDownloadPct = 0;
        new Thread(() -> {
            try {
                File tmp = new File(asrDir(), "model.int8.onnx.part");
                HttpURLConnection conn = (HttpURLConnection)
                        new URL(ASR_MODEL_URL).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setInstanceFollowRedirects(true);
                long total = conn.getContentLengthLong();
                if (total <= 0) total = ASR_MODEL_SIZE;
                java.security.MessageDigest digest =
                        java.security.MessageDigest.getInstance("SHA-256");
                long done = 0;
                int lastPct = -1;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        digest.update(buf, 0, n);
                        done += n;
                        int pct = (int) Math.min(99, done * 100 / total);
                        asrDownloadPct = pct;
                        if (pct != lastPct) {
                            lastPct = pct;
                            asrJs("window.__rafiqAsrDownload&&__rafiqAsrDownload("
                                    + pct + ",'downloading')");
                        }
                    }
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : digest.digest())
                    hex.append(String.format(Locale.US, "%02x", b));
                if (done != ASR_MODEL_SIZE
                        || !ASR_MODEL_SHA256.equals(hex.toString())) {
                    tmp.delete();
                    throw new Exception("sha256 mismatch");
                }
                File model = new File(asrDir(), "model.int8.onnx");
                if (model.exists()) model.delete();
                if (!tmp.renameTo(model)) throw new Exception("rename failed");
                /* tokens.txt صغير: يُنزَّل بعده مباشرة */
                HttpURLConnection tc = (HttpURLConnection)
                        new URL(ASR_TOKENS_URL).openConnection();
                tc.setConnectTimeout(20000);
                tc.setReadTimeout(30000);
                tc.setInstanceFollowRedirects(true);
                try (InputStream in = tc.getInputStream();
                     FileOutputStream out = new FileOutputStream(
                             new File(asrDir(), "tokens.txt"))) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                asrDownloadPct = 100;
                asrJs("window.__rafiqAsrDownload&&__rafiqAsrDownload(100,'ready')");
            } catch (Exception e) {
                asrJs("window.__rafiqAsrDownload&&__rafiqAsrDownload("
                        + asrDownloadPct + ",'error')");
            } finally {
                asrDownloading = false;
            }
        }, "rafiq-asr-download").start();
    }

    private com.k2fsa.sherpa.onnx.OfflineRecognizer asrRecognizer()
            throws Exception {
        if (asrRecognizer != null) return asrRecognizer;
        com.k2fsa.sherpa.onnx.OfflineRecognizerConfig config =
                new com.k2fsa.sherpa.onnx.OfflineRecognizerConfig();
        config.modelConfig.zipformerCtc.model =
                new File(asrDir(), "model.int8.onnx").getAbsolutePath();
        config.modelConfig.tokens =
                new File(asrDir(), "tokens.txt").getAbsolutePath();
        config.modelConfig.numThreads = 2;
        config.modelConfig.debug = false;
        config.modelConfig.provider = "cpu";
        asrRecognizer = new com.k2fsa.sherpa.onnx.OfflineRecognizer(config);
        return asrRecognizer;
    }

    /* تجهيز المقطع قبل الفك: حذف إزاحة DC، قص الصمت من الطرفين
       مع هامش ١٥٠ms، وتطبيع مستوى الصوت حتى لا يضيع الكلام الخافت
       ولا يتشوه العالي. */
    private float[] asrPrepare(float[] in, int sampleRate) {
        if (in.length == 0) return in;
        double mean = 0;
        for (float v : in) mean += v;
        mean /= in.length;
        float[] x = new float[in.length];
        for (int i = 0; i < in.length; i++) x[i] = (float) (in[i] - mean);
        int frame = sampleRate / 50; /* 20ms */
        int first = -1, last = -1;
        for (int s0 = 0; s0 + frame <= x.length; s0 += frame) {
            double e = 0;
            for (int i = s0; i < s0 + frame; i++) e += (double) x[i] * x[i];
            if (Math.sqrt(e / frame) > 0.008) {
                if (first < 0) first = s0;
                last = s0 + frame;
            }
        }
        if (first < 0) return new float[0];
        int pad = sampleRate * 3 / 20;
        int from = Math.max(0, first - pad);
        int to = Math.min(x.length, last + pad);
        float[] out = java.util.Arrays.copyOfRange(x, from, to);
        float peak = 0;
        for (float v : out) peak = Math.max(peak, Math.abs(v));
        if (peak > 0.001f) {
            float gain = Math.min(4.0f, 0.85f / peak);
            if (gain > 1.05f || peak > 0.95f)
                for (int i = 0; i < out.length; i++) out[i] *= gain;
        }
        return out;
    }

    /* تسجيل 16kHz وتقطيع عند السكتات (2026-12-20 تسريع الاستجابة):
       - الالتقاط في خيط والفك في خيط آخر، فلا يتوقف الميكروفون أثناء
         فك المقطع السابق (كان الفك داخل خيط الالتقاط فيضيع أول ما
         يُقال بعده ويتأخر كل شيء).
       - سكتة القطع: ٤٥٠ms بعد كلام ≥١٫٢ ثانية و٦٠٠ms بعد كلام أقصر
         (كانت ٨٠٠ms دائمًا) — المدّ صوت مسموع لا سكتة فلا يُقص،
         والهامش الأطول للكلمة القصيرة يحمي آخرها الخافت.
       - فك جزئي أثناء الكلام: لقطة من المقطع الجاري كل ١٫٢ ثانية
         بعد ١٫٦ ثانية كلام، إن كان خيط الفك خاملًا، لتلوين مؤقت
         فوري دون تقدّم نهائي.
       - حالة فورية عند القطع («سمعتك… جارٍ المطابقة») قبل الفك،
         وحالة عند بدء الكلام، فيعرف المستخدم أن صوته سُجّل فورًا.
       - صوت الجلسة كله يُحفظ WAV محليًا (listen_session.wav، حد
         ٢٠ دقيقة) لسماعه من لوحة النتيجة؛ لا يغادر الجهاز أبدًا.
       كل مقطع يُفك أوفلاين وتتلون كلماته، بلا إنترنت. */
    private void startAsrCapture() {
        if (asrCapturing) return;
        /* انتظر خروج خيط الالتقاط السابق حتى لا يتصارع ميكروفونان
           ولا ملف جلسة واحد (قراءة الإطار ٢٠ms فالانتظار قصير) */
        Thread prev = asrCaptureThread;
        if (prev != null && prev.isAlive()) {
            try { prev.join(400); } catch (InterruptedException ignored) {}
            if (prev.isAlive()) return;
        }
        asrCapturing = true;
        speechWant = true;
        final long session = ++asrSessionSeq;
        final java.util.concurrent.LinkedBlockingQueue<Object[]> decodeQueue =
                new java.util.concurrent.LinkedBlockingQueue<>();
        Thread capture = new Thread(() -> {
            AudioRecord recorder = null;
            java.io.BufferedOutputStream wavOut = null;
            long wavBytes = 0;
            try {
                asrJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('loading',"
                        + session + ")");
                com.k2fsa.sherpa.onnx.OfflineRecognizer recognizer = asrRecognizer();
                /* خيط الفك: وحده يستخدم النموذج، والجزئي البائت يُسقَط
                   إن سبقه مقطع نهائي أحدث */
                Thread decoder = new Thread(() -> {
                    while (true) {
                        Object[] task;
                        try { task = decodeQueue.take(); }
                        catch (InterruptedException e) { return; }
                        if (task[0] == null) return; /* سمّ الإنهاء بعد تصريف النهائيات */
                        float[] raw = (float[]) task[0];
                        boolean partial = (Boolean) task[1];
                        long seq = (Long) task[2];
                        if (partial && (seq < asrLastFinalSeq || !decodeQueue.isEmpty()))
                            continue;
                        asrDecodeBusy = true;
                        try {
                            float[] samples = asrPrepare(raw, 16000);
                            String text = "";
                            if (samples.length >= 4000) {
                                synchronized (asrRecognizerLock) {
                                    com.k2fsa.sherpa.onnx.OfflineStream stream =
                                            recognizer.createStream();
                                    stream.acceptWaveform(samples, 16000);
                                    recognizer.decode(stream);
                                    text = recognizer.getResult(stream).text;
                                    stream.release();
                                }
                            }
                            if (text == null) text = "";
                            if (partial && text.trim().isEmpty()) continue;
                            String safe = text.replace("\\", "\\\\")
                                    .replace("'", "\\'")
                                    .replace("\n", " ");
                            asrJs("window.__rafiqSpeechResult&&__rafiqSpeechResult('"
                                    + safe + "'," + (!partial) + "," + session + ")");
                        } catch (Throwable ignored) {
                            if (!partial) asrJs(
                                "window.__rafiqSpeechResult&&__rafiqSpeechResult('',true,"
                                + session + ")");
                        } finally {
                            asrDecodeBusy = false;
                        }
                    }
                }, "rafiq-asr-decode");
                decoder.start();
                int sampleRate = 16000;
                int minBuf = AudioRecord.getMinBufferSize(sampleRate,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT);
                recorder = new AudioRecord(
                        MediaRecorder.AudioSource.VOICE_RECOGNITION,
                        sampleRate, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        Math.max(minBuf, sampleRate * 2));
                if (recorder.getState() != AudioRecord.STATE_INITIALIZED)
                    throw new Exception("mic init failed");
                /* ملف جلسة جديد يدهس السابق: تسجيل واحد محفوظ فقط */
                synchronized (listenSessionLock) {
                    wavOut = new java.io.BufferedOutputStream(
                            new FileOutputStream(listenSessionFile()));
                    wavOut.write(new byte[44]); /* ترويسة WAV تُختم عند الإغلاق */
                }
                recorder.startRecording();
                asrJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('listening',"
                        + session + ")");
                java.util.ArrayList<Float> segment = new java.util.ArrayList<>();
                java.util.ArrayDeque<Float> preRoll = new java.util.ArrayDeque<>();
                short[] buf = new short[320]; /* 20ms */
                byte[] pcm = new byte[640];
                long speechMs = 0, silenceMs = 0, lastPartialAt = 0;
                boolean inSpeech = false;
                int onsetFrames = 0;
                double noiseFloor = 120.0;
                final long wavCap = 16000L * 2 * 60 * 20; /* ٢٠ دقيقة */
                while (asrCapturing && speechWant) {
                    int n = recorder.read(buf, 0, buf.length);
                    if (n <= 0) continue;
                    if (wavOut != null && wavBytes < wavCap) {
                        for (int i = 0; i < n; i++) {
                            pcm[i * 2] = (byte) (buf[i] & 0xff);
                            pcm[i * 2 + 1] = (byte) ((buf[i] >> 8) & 0xff);
                        }
                        try { wavOut.write(pcm, 0, n * 2); wavBytes += n * 2; }
                        catch (Exception ignored) { wavOut = null; }
                    }
                    double energy = 0;
                    for (int i = 0; i < n; i++) energy += (double) buf[i] * buf[i];
                    double rms = Math.sqrt(energy / n);
                    double threshold = Math.min(380.0, Math.max(200.0, noiseFloor * 2.4));
                    boolean loud = rms > threshold;
                    if (!inSpeech) {
                        if (!loud) noiseFloor = noiseFloor * 0.97 + rms * 0.03;
                        for (int i = 0; i < n; i++) {
                            preRoll.addLast(buf[i] / 32768.0f);
                            if (preRoll.size() > sampleRate * 3 / 10) preRoll.pollFirst();
                        }
                        onsetFrames = loud ? onsetFrames + 1 : 0;
                        if (onsetFrames >= 2) {
                            inSpeech = true; speechMs = 40; silenceMs = 0;
                            lastPartialAt = System.currentTimeMillis();
                            segment.addAll(preRoll); preRoll.clear();
                            asrJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('speaking',"
                                    + session + ")");
                        }
                        continue;
                    }
                    for (int i = 0; i < n; i++) segment.add(buf[i] / 32768.0f);
                    if (loud) { speechMs += 20; silenceMs = 0; }
                    else silenceMs += 20;
                    long now = System.currentTimeMillis();
                    /* فك جزئي أثناء الكلام إن كان الفك خاملًا */
                    if (speechMs >= 1600 && now - lastPartialAt >= 1200
                            && !asrDecodeBusy && decodeQueue.isEmpty()) {
                        lastPartialAt = now;
                        float[] snap = new float[segment.size()];
                        for (int i = 0; i < snap.length; i++) snap[i] = segment.get(i);
                        decodeQueue.offer(new Object[]{snap, Boolean.TRUE, ++asrTaskSeq});
                    }
                    long cutSilence = speechMs >= 1200 ? 450 : 600;
                    boolean cut = silenceMs >= cutSilence && speechMs >= 250;
                    boolean tooLong = segment.size() >= sampleRate * 15;
                    if (cut || tooLong) {
                        float[] samples = new float[segment.size()];
                        for (int i = 0; i < samples.length; i++)
                            samples[i] = segment.get(i);
                        segment.clear();
                        /* عند بلوغ الحد والكلام مستمر: ابدأ مقطعًا جديدًا
                           فورًا دون انتظار بداية صوت جديدة */
                        inSpeech = tooLong && loud;
                        speechMs = inSpeech ? 20 : 0;
                        silenceMs = 0; onsetFrames = 0;
                        lastPartialAt = now;
                        long seq = ++asrTaskSeq;
                        asrLastFinalSeq = seq;
                        /* رد فوري قبل الفك: «سمعتك… جارٍ المطابقة» */
                        asrJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('heard',"
                                + session + ")");
                        decodeQueue.offer(new Object[]{samples, Boolean.FALSE, seq});
                    }
                }
                decodeQueue.offer(new Object[]{null, Boolean.FALSE, 0L});
            } catch (Throwable e) {
                asrJs("window.__rafiqSpeechError&&__rafiqSpeechError(-2)");
                decodeQueue.offer(new Object[]{null, Boolean.FALSE, 0L});
            } finally {
                asrCapturing = false;
                if (recorder != null) {
                    try { recorder.stop(); } catch (Exception ignored) {}
                    recorder.release();
                }
                synchronized (listenSessionLock) {
                    if (wavOut != null) {
                        try { wavOut.flush(); wavOut.close(); } catch (Exception ignored) {}
                        writeWavHeader(listenSessionFile(), wavBytes, 16000);
                    }
                }
                asrJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('stopped',"
                        + session + ")");
            }
        }, "rafiq-asr-capture");
        asrCaptureThread = capture;
        capture.start();
    }

    private void speechJs(String script) {
        if (webView == null) return;
        runOnUiThread(() -> {
            try { webView.evaluateJavascript(script, null); } catch (Exception ignored) {}
        });
    }

    private void startSpeechInternal() {
        if (!speechWant || speechActive) return;
        try {
            if (speechRecognizer == null) {
                if (speechServices == null) speechServices = querySpeechServices();
                ComponentName svc = speechServiceIdx < speechServices.size()
                        ? speechServices.get(speechServiceIdx) : null;
                speechRecognizer = svc == null
                        ? SpeechRecognizer.createSpeechRecognizer(this)
                        : SpeechRecognizer.createSpeechRecognizer(this, svc);
                speechRecognizer.setRecognitionListener(new RecognitionListener() {
                    public void onReadyForSpeech(Bundle p) {
                        speechJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('listening')");
                    }
                    public void onBeginningOfSpeech() {}
                    public void onRmsChanged(float rms) {}
                    public void onBufferReceived(byte[] b) {}
                    public void onEndOfSpeech() {}
                    public void onError(int error) {
                        speechActive = false;
                        /* صمت/لا مطابقة/مشغول: أعد البدء ما دام المستخدم يسمّع */
                        if (speechWant && (error == SpeechRecognizer.ERROR_NO_MATCH
                                || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                                || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                                || error == SpeechRecognizer.ERROR_CLIENT)) {
                            speechHandler.postDelayed(() -> startSpeechInternal(), 450);
                            return;
                        }
                        if (speechWant && (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                                || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)
                                && speechTryNextAlternative()) return;
                        speechWant = false;
                        speechJs("window.__rafiqSpeechError&&__rafiqSpeechError(" + error + ")");
                    }
                    public void onResults(Bundle results) {
                        speechActive = false;
                        ArrayList<String> list = results.getStringArrayList(
                                SpeechRecognizer.RESULTS_RECOGNITION);
                        String text = (list != null && !list.isEmpty()) ? list.get(0) : "";
                        speechJs("window.__rafiqSpeechResult&&__rafiqSpeechResult("
                                + JSONObject.quote(text) + ",true)");
                        if (speechWant) speechHandler.postDelayed(
                                () -> startSpeechInternal(), 300);
                    }
                    public void onPartialResults(Bundle partial) {
                        ArrayList<String> list = partial.getStringArrayList(
                                SpeechRecognizer.RESULTS_RECOGNITION);
                        if (list != null && !list.isEmpty()) {
                            speechJs("window.__rafiqSpeechResult&&__rafiqSpeechResult("
                                    + JSONObject.quote(list.get(0)) + ",false)");
                        }
                    }
                    public void onEvent(int type, Bundle params) {}
                });
            }
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            String lang = speechLangs[Math.min(speechLangIdx, speechLangs.length - 1)];
            if (!lang.isEmpty())
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ar");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            speechActive = true;
            speechRecognizer.startListening(intent);
        } catch (Exception e) {
            speechActive = false;
            speechWant = false;
            speechJs("window.__rafiqSpeechError&&__rafiqSpeechError(-1)");
        }
    }

    private void stopSpeechInternal() {
        speechActive = false;
        try {
            if (speechRecognizer != null) {
                speechRecognizer.stopListening();
                speechRecognizer.cancel();
            }
        } catch (Exception ignored) {}
        speechJs("window.__rafiqSpeechStatus&&__rafiqSpeechStatus('stopped')");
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
                .setDefaults(isInCall(this)
                        ? Notification.DEFAULT_VIBRATE
                        : Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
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

    /* منبّه بدرجة منبّه الساعة: الأدق في أندرويد، يتجاوز Doze وتوفير
       الطاقة ولا يحتاج إذن المنبّه الدقيق. يُستخدم للأذان والأذكار والورد
       حتى تصل كل الأجهزة في اللحظة نفسها. */
    private static PendingIntent alarmShowIntent(Context ctx) {
        Intent open = new Intent(ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(ctx, 7901, open, flags);
    }
    private static String setReliableAlarm(Context ctx, long at, PendingIntent pending) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return "";
        try {
            if (Build.VERSION.SDK_INT >= 21) {
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, alarmShowIntent(ctx)), pending);
                return "exact";
            }
        } catch (Exception ignored) {}
        try {
            if (canExactAlarm(ctx)) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
                return "exact";
            }
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            return "inexact";
        } catch (Exception e) { return ""; }
    }
    /* انحراف ساعة الجهاز عن وقت الخادم (خادم - جهاز) بالملي ثانية،
       تحسبه الواجهة من ترويسة Date وتخزنه هنا لتصحيح الجدولة الأصلية */
    private static long clockOffsetMs(Context ctx) {
        return ctx.getSharedPreferences("rattel_clock", Context.MODE_PRIVATE)
                .getLong("offset_ms", 0);
    }

    /* ===== حماية المكالمة: لا صوت أذان/تنبيه أثناء مكالمة جارية =====
       AudioManager.getMode يكشف مكالمة الهاتف (MODE_IN_CALL) ومكالمات
       الإنترنت/جلسة التسميع الحي (MODE_IN_COMMUNICATION) دون أي إذن جديد. */
    static boolean isCallMode(int mode) {
        return mode == AudioManager.MODE_IN_CALL
                || mode == AudioManager.MODE_IN_COMMUNICATION;
    }
    static boolean isInCall(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            return am != null && isCallMode(am.getMode());
        } catch (Exception e) { return false; }
    }
    /* قرار الأذان أثناء المكالمة: ٠ شغّل الآن، ١ أجّل وجرّب بعد قليل،
       ٢ تجاوز الصوت واكتفِ بالإشعار (انتهت مهلة التأجيل). */
    static int adhanCallAction(boolean inCall, long now, long deferUntil) {
        if (!inCall) return 0;
        return now < deferUntil ? 1 : 2;
    }
    private static final long ADHAN_DEFER_WINDOW_MS = 5 * 60 * 1000L;
    private static final long ADHAN_DEFER_RETRY_MS = 30 * 1000L;

    /* يعيد "exact" أو "inexact" أو "" عند الفشل حتى تعرض الواجهة الحد بصدق */
    private static String scheduleReminderAlarm(Context ctx, long triggerAtMillis,
                                                String title, String body) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null || triggerAtMillis <= System.currentTimeMillis()) return "";
        return setReliableAlarm(ctx, triggerAtMillis,
                reminderPendingIntent(ctx, title, body));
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
                    .setDefaults(isInCall(context)
                            ? Notification.DEFAULT_VIBRATE
                            : Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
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
            if (intent == null) return;
            String act = intent.getAction();
            if (!Intent.ACTION_BOOT_COMPLETED.equals(act)
                    && !Intent.ACTION_TIME_CHANGED.equals(act)
                    && !Intent.ACTION_TIMEZONE_CHANGED.equals(act)
                    && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(act)) return;
            /* تغيّرت ساعة الجهاز/منطقته أو حُدّث التطبيق: إعادة جدولة كل شيء */
            SharedPreferences prefs =
                    context.getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE);
            long triggerAt = prefs.getLong("trigger_at", 0);
            if (triggerAt > System.currentTimeMillis()) {
                scheduleReminderAlarm(context, triggerAt,
                        prefs.getString("title", ""), prefs.getString("body", ""));
            }
            String adhanItems = context.getSharedPreferences(ADHAN_PREFS, Context.MODE_PRIVATE)
                    .getString("items", "");
            if (adhanItems != null && !adhanItems.isEmpty()) {
                scheduleAdhanAlarmsInternal(context, adhanItems);
            }
            String dhikrCfg = context.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE)
                    .getString("config", "");
            if (dhikrCfg != null && !dhikrCfg.isEmpty()) {
                scheduleDhikrInternal(context, dhikrCfg, false);
            }
            String fridayCfg = context.getSharedPreferences(FRIDAY_PREFS, Context.MODE_PRIVATE)
                    .getString("config", "");
            if (fridayCfg != null && !fridayCfg.isEmpty()) {
                scheduleFridayInternal(context, fridayCfg);
            }
        }
    }


    /* ===== منبّهات الأذان الأصلية (AlarmManager + MediaPlayer) =====
       الواجهة تحسب مواقيت الصلوات القادمة وتمررها هنا؛ يؤذن بصوت المؤذن
       المختار حتى والتطبيق مقفول، دون FCM. تُجدَّد عند كل فتح للتطبيق. */
    private static final String ADHAN_PREFS = "rattel_adhan";
    private static final String ADHAN_CHANNEL_ID = "rattel_adhan";
    private static final int ADHAN_CODE_BASE = 7500;
    private static final int ADHAN_PRE_CODE_BASE = 7600;
    private static final int ADHAN_MAX = 12;
    private static final int ADHAN_NOTIFICATION_ID = 7700;
    /* قناة جديدة: قناة الأذان القديمة إعداداتها ثابتة بعد إنشائها على
       الجهاز، والجديدة بظهور عام على القفل وبلا صوت افتراضي (الصوت
       هو الأذان نفسه) حتى يظهر الإشعار ولا يختفي. */
    private static final String ADHAN_ALARM_CHANNEL_ID = "rattel_adhan_alarm_v2";
    private static MediaPlayer adhanPlayer;
    private static volatile boolean adhanPlaying;
    private static volatile long adhanStartedAtMs;
    private static volatile String adhanPrayerName = "";
    private static Context adhanAppContext;
    private static BroadcastReceiver adhanScreenOffReceiver;

    /* منطق إيقاف الأذان بأي تفاعل (نقي قابل للاختبار): اللمس وأزرار
       الصوت والرجوع وإطفاء الشاشة (زر الباور) وحذف الإشعار توقف فورًا.
       مغادرة الشاشة (power_pause) تُمهل ١٫٢ ثانية أول التشغيل حتى لا
       يقتل سباقُ فتح شاشة القفل الأذانَ قبل أن يراه المستخدم. */
    static boolean adhanStopOnEvent(String event, boolean playing, long ageMs) {
        if (!playing || event == null) return false;
        if ("power_pause".equals(event)) return ageMs >= 1200;
        return "stop".equals(event) || "touch".equals(event)
                || "volume".equals(event) || "back".equals(event)
                || "screen_off".equals(event) || "delete".equals(event)
                || "media_stop".equals(event);
    }
    static boolean adhanShouldShowScreen(boolean isAdhan, int callAction) {
        return isAdhan && callAction == 0;
    }

    private static PendingIntent adhanPendingIntent(Context ctx, int code,
            String kind, String name, String url, int preMin) {
        return adhanPendingIntent(ctx, code, kind, name, url, preMin, 0);
    }
    private static PendingIntent adhanPendingIntent(Context ctx, int code,
            String kind, String name, String url, int preMin, long deferUntil) {
        Intent intent = new Intent(ctx, AdhanReceiver.class);
        intent.setAction("com.mostafa.rattel.ADHAN_" + kind + "_" + code);
        intent.setData(Uri.parse("rattel://adhan/" + kind + "/" + code));
        intent.putExtra("kind", kind);
        intent.putExtra("name", name == null ? "" : name);
        intent.putExtra("url", url == null ? "" : url);
        intent.putExtra("pre", preMin);
        intent.putExtra("deferUntil", deferUntil);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, code, intent, flags);
    }

    private static void cancelAdhanAlarmsInternal(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int i = 0; i < ADHAN_MAX; i++) {
            am.cancel(adhanPendingIntent(ctx, ADHAN_CODE_BASE + i, "adhan", "", "", 0));
            am.cancel(adhanPendingIntent(ctx, ADHAN_PRE_CODE_BASE + i, "pre", "", "", 0));
        }
        am.cancel(adhanPendingIntent(ctx, 7703, "adhan", "", "", 0));
    }

    private static String scheduleAdhanAlarmsInternal(Context ctx, String json) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return "";
        cancelAdhanAlarmsInternal(ctx);
        boolean exact = canExactAlarm(ctx);
        int scheduled = 0;
        try {
            JSONArray items = new JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < items.length() && i < ADHAN_MAX; i++) {
                JSONObject it = items.getJSONObject(i);
                long at = it.optLong("at", 0);
                if (at <= System.currentTimeMillis()) continue;
                String name = it.optString("name", "");
                String url = it.optString("url", "");
                int pre = it.optInt("pre", 0);
                PendingIntent pending = adhanPendingIntent(
                        ctx, ADHAN_CODE_BASE + i, "adhan", name, url, pre);
                setReliableAlarm(ctx, at, pending);
                prefetchAdhan(ctx, url);
                scheduled++;
                long preAt = at - pre * 60000L;
                if (pre > 0 && preAt > System.currentTimeMillis()) {
                    PendingIntent prePending = adhanPendingIntent(
                            ctx, ADHAN_PRE_CODE_BASE + i, "pre", name, url, pre);
                    setReliableAlarm(ctx, preAt, prePending);
                }
            }
        } catch (Exception e) {
            return "";
        }
        ctx.getSharedPreferences(ADHAN_PREFS, Context.MODE_PRIVATE).edit()
                .putString("items", json == null ? "[]" : json).apply();
        return scheduled > 0 ? "exact" : "";
    }

    private static void cancelAdhanNotification(Context ctx) {
        try {
            Context c = ctx != null ? ctx : adhanAppContext;
            if (c == null) return;
            NotificationManager nm = (NotificationManager)
                    c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(ADHAN_NOTIFICATION_ID);
        } catch (Exception ignored) {}
    }

    /* زر الباور لا يصل للتطبيق كحدث مفتاح؛ الذي يصل هو إطفاء الشاشة.
       مستقبِل ديناميكي أثناء الأذان فقط: إطفاء الشاشة = إيقاف فوري،
       حتى لو لم تظهر الشاشة أو الإشعار لأي سبب (إذن مرفوض مثلًا). */
    private static synchronized void registerAdhanScreenOff(Context ctx) {
        if (ctx == null || adhanScreenOffReceiver != null) return;
        final Context app = ctx.getApplicationContext();
        adhanAppContext = app;
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent intent) {
                if (intent != null
                        && Intent.ACTION_SCREEN_OFF.equals(intent.getAction())
                        && adhanStopOnEvent("screen_off", adhanPlaying,
                                System.currentTimeMillis() - adhanStartedAtMs)) {
                    stopAdhanPlayer();
                }
            }
        };
        try {
            IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
            if (Build.VERSION.SDK_INT >= 33) {
                app.registerReceiver(receiver, filter,
                        Context.RECEIVER_NOT_EXPORTED);
            } else {
                app.registerReceiver(receiver, filter);
            }
            adhanScreenOffReceiver = receiver;
        } catch (Exception ignored) {}
    }

    private static synchronized void unregisterAdhanScreenOff() {
        if (adhanScreenOffReceiver == null) return;
        try {
            if (adhanAppContext != null)
                adhanAppContext.unregisterReceiver(adhanScreenOffReceiver);
        } catch (Exception ignored) {}
        adhanScreenOffReceiver = null;
    }

    private static void notifyAdhanStoppedToWeb() {
        final MainActivity a = instance;
        if (a == null || a.webView == null) return;
        a.runOnUiThread(() -> {
            try {
                a.webView.evaluateJavascript(
                        "window.__rafiqAdhanStopped&&__rafiqAdhanStopped()", null);
            } catch (Exception ignored) {}
        });
    }

    private static synchronized void stopAdhanPlayer() {
        stopAdhanPlayerInternal(true);
    }

    /* إيقاف مركزي واحد لكل الطرق: زر الشاشة، زر الإشعار، اللمس،
       الباور/إطفاء الشاشة، أزرار الصوت، حذف الإشعار، إيقاف الواجهة.
       يوقف الصوت ويلغي الإشعار الثابت ويحرر مستقبِل إطفاء الشاشة
       ويُعلم الواجهة حتى لا تظن الأذان ما زال شغالًا. */
    private static synchronized void stopAdhanPlayerInternal(boolean notifyWeb) {
        boolean wasPlaying = adhanPlaying || adhanPlayer != null;
        if (adhanPlayer != null) {
            try { adhanPlayer.stop(); } catch (Exception ignored) {}
            try { adhanPlayer.release(); } catch (Exception ignored) {}
            adhanPlayer = null;
        }
        adhanPlaying = false;
        unregisterAdhanScreenOff();
        cancelAdhanNotification(null);
        if (wasPlaying && notifyWeb) notifyAdhanStoppedToWeb();
    }

    /* إيقاظ الشاشة لحظة الأذان حتى يرى المستخدم شاشته وزر الإيقاف،
       لا صوتًا من جهاز نائم لا يعرف مصدره ولا كيف يوقفه. */
    private static void wakeScreenForAdhan(Context ctx) {
        try {
            PowerManager pm = (PowerManager)
                    ctx.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            PowerManager.WakeLock lock = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK
                            | PowerManager.ACQUIRE_CAUSES_WAKEUP
                            | PowerManager.ON_AFTER_RELEASE,
                    "rafiq:adhan-screen");
            lock.setReferenceCounted(false);
            lock.acquire(15000);
        } catch (Exception ignored) {}
    }

    private static Intent adhanScreenIntent(Context ctx, String name) {
        Intent intent = new Intent(ctx, AdhanLockActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("name", name == null ? "" : name);
        return intent;
    }

    /* تنزيل صوت المؤذن مسبقًا وحفظه محليًا: الأذان لحظة وقته من الجهاز
       نفسه، لا بث مباشر من archive.org يتفاوت بدؤه بين الأجهزة والشبكات */
    private static File adhanCacheFile(Context ctx, String url) {
        File dir = new File(ctx.getFilesDir(), "adhan");
        return new File(dir, Integer.toHexString(url.hashCode()) + ".mp3");
    }
    private static boolean adhanCached(Context ctx, String url) {
        if (url == null || url.isEmpty()) return false;
        File f = adhanCacheFile(ctx, url);
        return f.exists() && f.length() > 100000;
    }
    private static void prefetchAdhan(final Context ctx, final String url) {
        if (url == null || url.isEmpty() || adhanCached(ctx, url)) return;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File f = adhanCacheFile(ctx, url);
                if (!f.getParentFile().exists()) f.getParentFile().mkdirs();
                File tmp = new File(f.getParentFile(), f.getName() + ".part");
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(20000); conn.setReadTimeout(60000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "Rafiq-Android");
                if (conn.getResponseCode() != 200) return;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                if (tmp.length() > 100000) {
                    if (f.exists()) f.delete();
                    tmp.renameTo(f);
                } else tmp.delete();
            } catch (Exception ignored) {
            } finally { if (conn != null) conn.disconnect(); }
        }).start();
    }

    private static synchronized void playAdhanAudio(final Context ctx, String url,
            final BroadcastReceiver.PendingResult pending) {
        playAdhanAudio(ctx, url, pending, "");
    }

    private static synchronized void playAdhanAudio(final Context ctx, String url,
            final BroadcastReceiver.PendingResult pending, String prayerName) {
        stopAdhanPlayerInternal(false);
        if (url == null || url.isEmpty()) {
            if (pending != null) pending.finish();
            return;
        }
        try {
            final MediaPlayer player = new MediaPlayer();
            adhanPlayer = player;
            adhanPlaying = true;
            adhanStartedAtMs = System.currentTimeMillis();
            adhanPrayerName = prayerName == null ? "" : prayerName;
            adhanAppContext = ctx.getApplicationContext();
            registerAdhanScreenOff(ctx);
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
            player.setWakeMode(ctx, android.os.PowerManager.PARTIAL_WAKE_LOCK);
            if (adhanCached(ctx, url)) player.setDataSource(adhanCacheFile(ctx, url).getAbsolutePath());
            else { player.setDataSource(url); prefetchAdhan(ctx, url); }
            player.setOnPreparedListener(mp -> {
                try { mp.start(); } catch (Exception ignored) {}
            });
            player.setOnCompletionListener(mp -> {
                synchronized (MainActivity.class) {
                    if (adhanPlayer == mp) {
                        adhanPlayer = null;
                        adhanPlaying = false;
                        unregisterAdhanScreenOff();
                        cancelAdhanNotification(ctx);
                        notifyAdhanStoppedToWeb();
                    }
                }
                try { mp.release(); } catch (Exception ignored) {}
                if (pending != null) pending.finish();
            });
            player.setOnErrorListener((mp, what, extra) -> {
                synchronized (MainActivity.class) {
                    if (adhanPlayer == mp) {
                        adhanPlayer = null;
                        adhanPlaying = false;
                        unregisterAdhanScreenOff();
                        cancelAdhanNotification(ctx);
                        notifyAdhanStoppedToWeb();
                    }
                }
                try { mp.release(); } catch (Exception ignored) {}
                if (pending != null) pending.finish();
                return true;
            });
            /* تجهيز متزامن لملف محلي صغير: لا فجوة بين المنبّه وبدء
               الصوت تُقتل فيها العملية أو تصل شاشة القفل فتوقفه. */
            player.prepare();
            player.start();
        } catch (Exception e) {
            adhanPlaying = false;
            unregisterAdhanScreenOff();
            cancelAdhanNotification(ctx);
            if (pending != null) pending.finish();
        }
    }

    public static class AdhanReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String kind = intent.getStringExtra("kind");
            if ("stop".equals(kind)) { stopAdhanPlayer(); return; }
            String name = intent.getStringExtra("name");
            String url = intent.getStringExtra("url");
            int pre = intent.getIntExtra("pre", 0);
            boolean isAdhan = "adhan".equals(kind);
            /* حماية المكالمة: وقت الأذان وهو يتكلم = إشعار صامت واهتزاز
               فقط، ويُعاد فحص انتهاء المكالمة كل ٣٠ ثانية حتى ٥ دقائق؛
               إن انتهت أُذّن، وإن طالت اكتُفي بالإشعار. */
            long deferUntil = intent.getLongExtra("deferUntil", 0);
            boolean deferredRetry = deferUntil > 0;
            if (isAdhan && !deferredRetry)
                deferUntil = System.currentTimeMillis() + ADHAN_DEFER_WINDOW_MS;
            int callAction = isAdhan
                    ? adhanCallAction(isInCall(context),
                            System.currentTimeMillis(), deferUntil)
                    : 0;
            if (callAction == 1) {
                setReliableAlarm(context,
                        System.currentTimeMillis() + ADHAN_DEFER_RETRY_MS,
                        adhanPendingIntent(context, 7703, "adhan", name, url, pre,
                                deferUntil));
                if (deferredRetry) return; /* الإشعار الصامت ظهر أول مرة فقط */
            }
            boolean showScreen = adhanShouldShowScreen(isAdhan, callAction);
            if (showScreen) wakeScreenForAdhan(context);
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationManager nm = (NotificationManager)
                        context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(ADHAN_CHANNEL_ID) == null) {
                    NotificationChannel channel = new NotificationChannel(
                            ADHAN_CHANNEL_ID, "الأذان ومواقيت الصلاة",
                            NotificationManager.IMPORTANCE_HIGH);
                    channel.setDescription("الأذان عند دخول وقت الصلاة والتنبيه قبلها");
                    channel.enableVibration(true);
                    nm.createNotificationChannel(channel);
                }
                if (nm != null
                        && nm.getNotificationChannel(ADHAN_ALARM_CHANNEL_ID) == null) {
                    NotificationChannel alarm = new NotificationChannel(
                            ADHAN_ALARM_CHANNEL_ID, "شاشة الأذان",
                            NotificationManager.IMPORTANCE_HIGH);
                    alarm.setDescription("شاشة الأذان وزر إيقافه فوق شاشة القفل");
                    alarm.enableVibration(true);
                    alarm.setSound(null, null);
                    alarm.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    nm.createNotificationChannel(alarm);
                }
            }
            boolean notifPerm = Build.VERSION.SDK_INT < 33
                    || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            == PackageManager.PERMISSION_GRANTED;
            try {
                NotificationManager nm0 = (NotificationManager)
                        context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm0 != null && !nm0.areNotificationsEnabled()) notifPerm = false;
            } catch (Exception ignored) {}
            if (notifPerm) {
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                Intent open = showScreen
                        ? adhanScreenIntent(context, name)
                        : new Intent(context, MainActivity.class)
                                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP
                                        | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent pendingOpen = PendingIntent.getActivity(
                        context, showScreen ? 7704 : 7701, open, flags);
                Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                        ? new Notification.Builder(context,
                                showScreen ? ADHAN_ALARM_CHANNEL_ID : ADHAN_CHANNEL_ID)
                        : new Notification.Builder(context);
                String title = isAdhan ? "حان وقت صلاة " + name
                        : "بقي " + pre + " دقيقة على صلاة " + name;
                builder.setSmallIcon(android.R.drawable.stat_notify_chat)
                        .setContentTitle(title)
                        .setContentText(isAdhan
                                ? (callAction == 0
                                        ? "رفيق يؤذن الآن — اضغط «إيقاف الأذان» لإيقافه"
                                        : "أنت في مكالمة؛ سيؤذّن رفيق بعد انتهائها")
                                : "استعد للصلاة")
                        .setStyle(new Notification.BigTextStyle().bigText(isAdhan
                                ? (callAction == 0
                                        ? "رفيق يؤذن الآن. اضغط «إيقاف الأذان» أو زر الباور أو أي زر لإيقافه."
                                        : "أنت في مكالمة؛ سيؤذّن رفيق بعد انتهائها")
                                : "استعد للصلاة"))
                        .setContentIntent(pendingOpen)
                        .setCategory(showScreen
                                ? Notification.CATEGORY_ALARM
                                : Notification.CATEGORY_REMINDER)
                        .setVisibility(Notification.VISIBILITY_PUBLIC)
                        .setPriority(Notification.PRIORITY_MAX)
                        .setShowWhen(true)
                        .setOnlyAlertOnce(true)
                        /* إشعار الأذان ثابت لا يختفي ولا يُمسح بالضغط حتى
                           يبقى زر الإيقاف ظاهرًا طول الأذان */
                        .setOngoing(showScreen)
                        .setAutoCancel(!showScreen)
                        .setDefaults(isAdhan || isInCall(context)
                                ? Notification.DEFAULT_VIBRATE
                                : Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
                if (showScreen) {
                    PendingIntent stop = adhanPendingIntent(
                            context, 7702, "stop", "", "", 0);
                    builder.addAction(android.R.drawable.ic_media_pause,
                            "إيقاف الأذان", stop);
                    builder.setDeleteIntent(stop);
                    /* شاشة كاملة فوق القفل مثل المنبّه، لا إشعار صغير
                       قد لا يراه المستخدم أصلًا */
                    builder.setFullScreenIntent(pendingOpen, true);
                }
                NotificationManager nm = (NotificationManager)
                        context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    try { nm.notify(ADHAN_NOTIFICATION_ID, builder.build()); }
                    catch (Exception ignored) {}
                }
            }
            if (showScreen) {
                /* احتياطي مباشر: الشاشة مطفأة/مقفولة، أو إذن الإشعارات
                   أو الظهور بملء الشاشة غير متاح — جرّب فتح شاشة الأذان
                   نفسها (قد يمنعها النظام فيبقى الإشعار وإيقاف الباور). */
                boolean lockedOrOff = false;
                try {
                    PowerManager pm = (PowerManager)
                            context.getSystemService(Context.POWER_SERVICE);
                    KeyguardManager km = (KeyguardManager)
                            context.getSystemService(Context.KEYGUARD_SERVICE);
                    lockedOrOff = (pm != null && !pm.isInteractive())
                            || (km != null && km.isKeyguardLocked());
                } catch (Exception ignored) {}
                if (lockedOrOff || !notifPerm || !canUseFullScreenIntent(context)) {
                    try { context.startActivity(adhanScreenIntent(context, name)); }
                    catch (Exception ignored) {}
                }
            }
            if (isAdhan && callAction == 0) {
                scheduleAfterAdhanAdhkar(context);
                final BroadcastReceiver.PendingResult pending = goAsync();
                playAdhanAudio(context.getApplicationContext(), url, pending, name);
            }
        }
    }

    /* ===== شاشة الأذان فوق القفل =====
       شكوى مصطفى: الأذان يشتغل والمستخدم لا يراه ولا يعرف كيف يوقفه،
       وحتى زر الباور لا يوقفه. الشاشة تظهر فوق القفل بزر إيقاف ضخم،
       وأي لمس أو زر صوت أو رجوع يوقف، وزر الباور يطفئ الشاشة فيصل
       ACTION_SCREEN_OFF ومغادرة الشاشة فيوقفان الصوت فورًا. */
    public static class AdhanLockActivity extends Activity {
        private final Handler handler = new Handler(Looper.getMainLooper());
        private long createdAtMs;
        private TextView titleView;
        private boolean stoppedHere;
        private final Runnable poll = new Runnable() {
            @Override public void run() {
                /* انتهى الأذان وحده أو أُوقف من الإشعار: أغلق الشاشة */
                if (!adhanPlaying
                        && System.currentTimeMillis() - createdAtMs > 3000) {
                    finish();
                    return;
                }
                handler.postDelayed(this, 500);
            }
        };

        @Override
        protected void onCreate(Bundle savedInstanceState) {
            super.onCreate(savedInstanceState);
            createdAtMs = System.currentTimeMillis();
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
            }
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            float d = getResources().getDisplayMetrics().density;

            LinearLayout root = new LinearLayout(this);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            root.setBackgroundColor(Color.parseColor("#FFF8EC"));

            /* هيدر بترولي بالشعار واسم رفيق */
            LinearLayout header = new LinearLayout(this);
            header.setOrientation(LinearLayout.HORIZONTAL);
            header.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            header.setGravity(Gravity.CENTER_VERTICAL);
            GradientDrawable hb = new GradientDrawable();
            hb.setColor(Color.parseColor("#094F58"));
            hb.setCornerRadii(new float[]{0, 0, 0, 0,
                    36 * d, 36 * d, 36 * d, 36 * d});
            header.setBackground(hb);
            header.setPadding((int) (22 * d), (int) (52 * d),
                    (int) (22 * d), (int) (26 * d));
            header.addView(islandLogoBox(this, d, 62));
            TextView appName = new TextView(this);
            appName.setText("رفيق");
            appName.setTextColor(Color.WHITE);
            appName.setTextSize(30);
            appName.setTypeface(plex(this, true));
            LinearLayout.LayoutParams nameLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            nameLp.setMarginStart((int) (14 * d));
            header.addView(appName, nameLp);
            root.addView(header, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT));

            LinearLayout body = new LinearLayout(this);
            body.setOrientation(LinearLayout.VERTICAL);
            body.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            body.setGravity(Gravity.CENTER_HORIZONTAL);
            body.setPadding((int) (28 * d), (int) (44 * d),
                    (int) (28 * d), (int) (36 * d));

            TextView pill = new TextView(this);
            pill.setText("الأذان الآن");
            pill.setTextColor(Color.WHITE);
            pill.setTextSize(16);
            pill.setTypeface(plex(this, true));
            pill.setGravity(Gravity.CENTER);
            pill.setPadding((int) (22 * d), (int) (8 * d),
                    (int) (22 * d), (int) (10 * d));
            GradientDrawable pb = new GradientDrawable();
            pb.setColor(Color.parseColor("#FE7A08"));
            pb.setCornerRadius(999 * d);
            pill.setBackground(pb);
            body.addView(pill, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT));

            titleView = new TextView(this);
            titleView.setTextColor(Color.parseColor("#094F58"));
            titleView.setTextSize(40);
            titleView.setTypeface(plex(this, true));
            titleView.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            titleLp.setMargins(0, (int) (26 * d), 0, 0);
            body.addView(titleView, titleLp);
            setPrayerTitle(getIntent().getStringExtra("name"));

            TextView sub = new TextView(this);
            sub.setText("رفيق يؤذن الآن");
            sub.setTextColor(Color.parseColor("#5F6F68"));
            sub.setTextSize(19);
            sub.setTypeface(plex(this, false));
            sub.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            subLp.setMargins(0, (int) (10 * d), 0, 0);
            body.addView(sub, subLp);

            /* موجة صوت برتقالية نابضة */
            LinearLayout wave = new LinearLayout(this);
            wave.setOrientation(LinearLayout.HORIZONTAL);
            wave.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
            wave.setGravity(Gravity.CENTER);
            int[] heights = {16, 34, 52, 34, 16, 34, 52, 34, 16};
            for (int i = 0; i < heights.length; i++) {
                View bar = new View(this);
                GradientDrawable bd = new GradientDrawable();
                bd.setColor(Color.parseColor("#FE7A08"));
                bd.setCornerRadius(4 * d);
                bar.setBackground(bd);
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                        (int) (7 * d), (int) (heights[i] * d));
                blp.setMargins((int) (4 * d), 0, (int) (4 * d), 0);
                wave.addView(bar, blp);
                ObjectAnimator pulse = ObjectAnimator.ofFloat(
                        bar, "scaleY", 1f, 0.35f, 1f);
                pulse.setDuration(620 + (i % 5) * 110L);
                pulse.setRepeatCount(ObjectAnimator.INFINITE);
                pulse.start();
            }
            LinearLayout.LayoutParams waveLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    (int) (64 * d));
            waveLp.setMargins(0, (int) (34 * d), 0, 0);
            body.addView(wave, waveLp);

            View spacer = new View(this);
            body.addView(spacer, new LinearLayout.LayoutParams(
                    1, 0, 1f));

            Button stop = new Button(this);
            stop.setText("إيقاف الأذان");
            stop.setTextColor(Color.WHITE);
            stop.setTextSize(25);
            stop.setTypeface(plex(this, true));
            stop.setAllCaps(false);
            GradientDrawable sb = new GradientDrawable();
            sb.setColor(Color.parseColor("#FE7A08"));
            sb.setCornerRadius(26 * d);
            stop.setBackground(sb);
            stop.setElevation(8 * d);
            stop.setOnClickListener(v -> stopAndFinish("stop"));
            body.addView(stop, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, (int) (78 * d)));

            TextView hint = new TextView(this);
            hint.setText("أو اضغط في أي مكان، أو زر الباور، أو أزرار الصوت للإيقاف");
            hint.setTextColor(Color.parseColor("#5F6F68"));
            hint.setTextSize(15);
            hint.setTypeface(plex(this, false));
            hint.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            hintLp.setMargins(0, (int) (18 * d), 0, 0);
            body.addView(hint, hintLp);

            root.addView(body, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
            setContentView(root);
            handler.postDelayed(poll, 500);
        }

        private void setPrayerTitle(String name) {
            if (titleView == null) return;
            String n = name == null || name.isEmpty() ? adhanPrayerName : name;
            titleView.setText(n == null || n.isEmpty()
                    ? "حان وقت الصلاة" : "حان وقت صلاة " + n);
        }

        @Override
        protected void onNewIntent(Intent intent) {
            super.onNewIntent(intent);
            setIntent(intent);
            createdAtMs = System.currentTimeMillis();
            setPrayerTitle(intent.getStringExtra("name"));
        }

        private void stopAndFinish(String event) {
            if (stoppedHere) return;
            if (!adhanStopOnEvent(event, adhanPlaying,
                    System.currentTimeMillis() - adhanStartedAtMs)
                    && !"stop".equals(event)) return;
            stoppedHere = true;
            stopAdhanPlayer();
            finish();
        }

        /* أي لمس على الشاشة يوقف الأذان */
        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            if (event.getAction() == MotionEvent.ACTION_DOWN
                    && System.currentTimeMillis() - createdAtMs > 350) {
                stopAndFinish("touch");
                return true;
            }
            return super.dispatchTouchEvent(event);
        }

        /* أزرار الصوت والرجوع وسماعة الرأس توقف الأذان */
        @Override
        public boolean dispatchKeyEvent(KeyEvent event) {
            int code = event.getKeyCode();
            if (event.getAction() == KeyEvent.ACTION_DOWN
                    && (code == KeyEvent.KEYCODE_VOLUME_UP
                            || code == KeyEvent.KEYCODE_VOLUME_DOWN
                            || code == KeyEvent.KEYCODE_VOLUME_MUTE
                            || code == KeyEvent.KEYCODE_BACK
                            || code == KeyEvent.KEYCODE_HEADSETHOOK
                            || code == KeyEvent.KEYCODE_MEDIA_STOP
                            || code == KeyEvent.KEYCODE_MEDIA_PAUSE
                            || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)) {
                stopAndFinish(code == KeyEvent.KEYCODE_BACK ? "back" : "volume");
                return true;
            }
            return super.dispatchKeyEvent(event);
        }

        /* زر الباور يطفئ الشاشة فتغادر الشاشة المقدمة: إيقاف فوري.
           مهلة ١٫٢ ثانية في المنطق تحمي سباق الفتح فوق القفل. */
        @Override
        protected void onPause() {
            super.onPause();
            if (!stoppedHere && !isFinishing()
                    && adhanStopOnEvent("power_pause", adhanPlaying,
                            System.currentTimeMillis() - adhanStartedAtMs)) {
                stoppedHere = true;
                stopAdhanPlayer();
                finish();
            }
        }

        @Override
        protected void onDestroy() {
            handler.removeCallbacks(poll);
            super.onDestroy();
        }
    }

    /* ===== تذكير الأذكار والصلاة على النبي: نافذة عائمة + إشعار احتياطي =====
       منبّه AlarmManager يعمل والتطبيق مغلق ويُعاد بعد إعادة التشغيل.
       النافذة العائمة تحتاج إذن SYSTEM_ALERT_WINDOW يمنحه المستخدم صراحة
       من إعدادات أندرويد؛ بدونه يظهر إشعار عالي الأولوية بدلًا منها. */
    private static final String DHIKR_PREFS = "rattel_dhikr";
    private static final String DHIKR_CHANNEL_ID = "rattel_dhikr_voice";
    private static final int DHIKR_CODE = 7801;
    private static final int DHIKR_NOTIF_ID = 7802;
    private static MediaPlayer dhikrPlayer;
    private static BroadcastReceiver.PendingResult dhikrPendingResult;
    private static View dhikrOverlayView;

    private static PendingIntent dhikrPendingIntent(Context ctx) {
        Intent intent = new Intent(ctx, DhikrReceiver.class);
        intent.setAction("com.mostafa.rattel.DHIKR_REMINDER");
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, DHIKR_CODE, intent, flags);
    }

    private static long dhikrNextAt(Context ctx, JSONObject cfg) {
        long offset = clockOffsetMs(ctx);
        long nowTrue = System.currentTimeMillis() + offset;
        int intervalMin = cfg.optInt("intervalMin", 60);
        if (intervalMin > 0) {
            /* محاذاة على حدود ساعة الحائط (من منتصف الليل بالتوقيت الصحيح)
               حتى تظهر على كل الأجهزة في اللحظة نفسها، لا من لحظة التفعيل */
            java.util.Calendar cal = java.util.Calendar.getInstance();
            cal.setTimeInMillis(nowTrue);
            cal.set(java.util.Calendar.HOUR_OF_DAY, 0);
            cal.set(java.util.Calendar.MINUTE, 0);
            cal.set(java.util.Calendar.SECOND, 0);
            cal.set(java.util.Calendar.MILLISECOND, 0);
            long step = intervalMin * 60000L;
            long next = cal.getTimeInMillis()
                    + ((nowTrue - cal.getTimeInMillis()) / step + 1) * step;
            return next - offset;
        }
        long now = nowTrue;
        String t = cfg.optString("dailyTime", "08:00");
        int hh = 8, mm = 0;
        try {
            String[] parts = t.split(":");
            hh = Integer.parseInt(parts[0]); mm = Integer.parseInt(parts[1]);
        } catch (Exception ignored) {}
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.set(java.util.Calendar.HOUR_OF_DAY, hh);
        cal.set(java.util.Calendar.MINUTE, mm);
        cal.set(java.util.Calendar.SECOND, 0);
        cal.set(java.util.Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= now) cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
        return cal.getTimeInMillis() - offset;
    }

    private static String scheduleDhikrInternal(Context ctx, String json, boolean fromFire) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return "";
        try {
            JSONObject cfg = new JSONObject(json == null ? "{}" : json);
            if (!cfg.optBoolean("on", false)) {
                am.cancel(dhikrPendingIntent(ctx));
                ctx.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
                return "off";
            }
            long at = dhikrNextAt(ctx, cfg);
            setReliableAlarm(ctx, at, dhikrPendingIntent(ctx));
            ctx.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE).edit()
                    .putString("config", cfg.toString()).putLong("next_at", at).apply();
            return "exact";
        } catch (Exception e) {
            return "";
        }
    }

    private static synchronized void finishDhikrPending() {
        if (dhikrPendingResult != null) {
            try { dhikrPendingResult.finish(); } catch (Exception ignored) {}
            dhikrPendingResult = null;
        }
    }

    private static AudioFocusRequest dhikrFocusRequest;
    private static Context dhikrAppContext;
    private static void requestDhikrAudioFocus(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                dhikrFocusRequest = new AudioFocusRequest.Builder(
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build())
                        .build();
                am.requestAudioFocus(dhikrFocusRequest);
            } else {
                am.requestAudioFocus(null, AudioManager.STREAM_NOTIFICATION,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
            }
        } catch (Exception ignored) {}
    }
    private static void abandonDhikrAudioFocus(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= 26 && dhikrFocusRequest != null) {
                am.abandonAudioFocusRequest(dhikrFocusRequest);
                dhikrFocusRequest = null;
            } else if (Build.VERSION.SDK_INT < 26) {
                am.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {}
    }

    private static synchronized void stopDhikrPlayer() {
        if (dhikrPlayer != null) {
            try { dhikrPlayer.stop(); } catch (Exception ignored) {}
            try { dhikrPlayer.release(); } catch (Exception ignored) {}
            dhikrPlayer = null;
        }
        finishDhikrPending();
        if (dhikrAppContext != null) abandonDhikrAudioFocus(dhikrAppContext);
    }

    /* صوت التذكير بصوت مصطفى نفسه، ملفات مضمّنة في assets/voices.
       لا TTS ولا أي صوت آخر. */
    private static synchronized void playDhikrVoice(final Context ctx, String file) {
        playDhikrVoice(ctx, file, true);
    }

    private static synchronized void playDhikrVoice(final Context ctx, String file,
                                                    boolean allowMine) {
        playDhikrVoice(ctx, file, allowMine, null);
    }

    /* pending من goAsync في مستقبِل المنبّه: يبقي عملية التطبيق حيّة حتى
       ينتهي الصوت. بدونه قد يقتل النظام العملية بعد onReceive والشاشة
       مقفولة، فيصل اهتزاز الإشعار وحده ويضيع الصوت (شكوى 2026-12-20). */
    private static synchronized void playDhikrVoice(final Context ctx, String file,
                                                    boolean allowMine,
                                                    BroadcastReceiver.PendingResult pending) {
        stopDhikrPlayer();
        dhikrAppContext = ctx.getApplicationContext();
        dhikrPendingResult = pending;
        if (file == null || file.isEmpty()) { finishDhikrPending(); return; }
        /* حماية المكالمة: لا صوت تذكير أثناء مكالمة/جلسة تسميع حية */
        if (isInCall(ctx)) { finishDhikrPending(); return; }
        try {
            final MediaPlayer player = new MediaPlayer();
            dhikrPlayer = player;
            /* على قناة الإشعارات كما قرر مصطفى، لا الوسائط ولا المنبه:
               يتحكم فيه مستوى صوت الإشعارات/الرنين، ويُسكَت بوضع
               الصامت/الاهتزاز كأي إشعار. */
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            player.setWakeMode(ctx, android.os.PowerManager.PARTIAL_WAKE_LOCK);
            /* تركيز صوتي مؤقت على قناة الإشعارات نفسها: يخفّض ما عداه
               لحظة الذكر بدل أن يضيع الصوت تحت وسائط أخرى أو يرفضه
               النظام كصوت خلفي بلا تركيز (أجهزة شاومي خاصة). */
            requestDhikrAudioFocus(ctx);
            /* صوت المستخدم المسجل («صوتك في الأذكار») يسبق الافتراضي */
            File mine = new File(ctx.getFilesDir(), "my_adhkar_voice.m4a");
            final boolean usingMine = allowMine && mine.exists() && mine.length() > 0;
            if (usingMine) {
                player.setDataSource(mine.getAbsolutePath());
            } else {
                try {
                    AssetFileDescriptor afd = ctx.getAssets().openFd(file);
                    player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                    afd.close();
                } catch (Exception compressed) {
                    /* openFd يرفض الأصل المضغوط داخل APK (سبب صمت النافذة
                       2026-12-20: إعادة ضغط البناء ضغطت voices/*.mp3).
                       لا صمت: انسخ الأصل لملف مؤقت وشغّله منه. */
                    File tmp = new File(ctx.getCacheDir(),
                            "dhikr_" + file.replaceAll("[^A-Za-z0-9._-]", "_"));
                    try (java.io.InputStream in = ctx.getAssets().open(file);
                         java.io.FileOutputStream out = new java.io.FileOutputStream(tmp)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    }
                    player.setDataSource(tmp.getAbsolutePath());
                }
            }
            player.setOnCompletionListener(mp -> {
                synchronized (MainActivity.class) {
                    if (dhikrPlayer == mp) {
                        dhikrPlayer = null; finishDhikrPending();
                        abandonDhikrAudioFocus(ctx);
                    }
                }
                try { mp.release(); } catch (Exception ignored) {}
            });
            player.setOnErrorListener((mp, what, extra) -> {
                BroadcastReceiver.PendingResult retryPending = null;
                synchronized (MainActivity.class) {
                    if (dhikrPlayer == mp) {
                        dhikrPlayer = null;
                        /* لا تُنهِ pending قبل محاولة الصوت الافتراضي */
                        retryPending = dhikrPendingResult;
                        dhikrPendingResult = null;
                    }
                }
                try { mp.release(); } catch (Exception ignored) {}
                /* تسجيل المستخدم تالف/غير قابل للتشغيل: لا صمت،
                   ارجع لفويس مصطفى الافتراضي المضمون */
                if (usingMine) playDhikrVoice(ctx, file, false, retryPending);
                else if (retryPending != null) {
                    try { retryPending.finish(); } catch (Exception ignored) {}
                }
                return true;
            });
            /* تجهيز وبدء متزامنان كما في المسار الذي كان يُسمَع أحيانًا.
               prepareAsync بلا OnPreparedListener يجهّز ولا يبدأ أبدًا،
               فتظهر النافذة صامتة حتى والهاتف مفتوح (كسر 1.1.16). */
            player.prepare();
            player.start();
            /* شبكة أمان: لا يبقى pending معلّقًا لو تعثّر المشغّل بلا خطأ
               ولا إتمام (أطول صوت مضمّن ~١٠ث، وتسجيل المستخدم حتى ٣٠ث) */
            if (pending != null) {
                new Handler(Looper.getMainLooper()).postDelayed(() -> {
                    synchronized (MainActivity.class) {
                        if (dhikrPendingResult == pending) finishDhikrPending();
                    }
                }, 35000L);
            }
        } catch (Exception e) {
            BroadcastReceiver.PendingResult retryPending = dhikrPendingResult;
            dhikrPendingResult = null;
            if (allowMine) playDhikrVoice(ctx, file, false, retryPending);
            else if (retryPending != null) {
                try { retryPending.finish(); } catch (Exception ignored) {}
            }
        }
    }

    private static boolean canDrawOverlay(Context ctx) {
        return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(ctx);
    }

    /* أصوات مصطفى الاحتياطية إن كان الإعداد المحفوظ من إصدار أقدم بلا voices:
       يظل الصوت صوته هو حتى قبل أن يفتح التطبيق بعد التحديث. */
    private static final String DHIKR_DEFAULT_VOICES =
        "{\"salawat\":[{\"file\":\"voices/salawat-1.mp3\",\"text\":\"صلِّ على محمد\"},{\"file\":\"voices/salawat-2.mp3\",\"text\":\"صلِّ على محمد\"},{\"file\":\"voices/salawat-3.mp3\",\"text\":\"صلِّ على محمد\"},{\"file\":\"voices/salawat-4.mp3\",\"text\":\"اللهم صلِّ وسلِّم على نبينا محمد\"},{\"file\":\"voices/salawat-5.mp3\",\"text\":\"اللهم صلِّ على محمد وعلى آل محمد\"}],"
        + "\"istighfar\":[{\"file\":\"voices/istighfar-1.mp3\",\"text\":\"أستغفر الله\"},{\"file\":\"voices/istighfar-2.mp3\",\"text\":\"اللهم اغفر لي وارحمني\"},{\"file\":\"voices/istighfar-3.mp3\",\"text\":\"اللهم اغفر للمسلمين والمسلمات\"},{\"file\":\"voices/istighfar-4.mp3\",\"text\":\"رب اغفر لي\"}],"
        + "\"hamd\":[{\"file\":\"voices/hamd-1.mp3\",\"text\":\"الحمد لله\"}],"
        + "\"tasbih\":[{\"file\":\"voices/tasbih-1.mp3\",\"text\":\"سبحان الله\"},{\"file\":\"voices/tasbih-2.mp3\",\"text\":\"سبحان الله وبحمده\"},{\"file\":\"voices/tasbih-3.mp3\",\"text\":\"سبحان الله العظيم\"}],"
        + "\"tahlil\":[{\"file\":\"voices/tahlil-3.mp3\",\"text\":\"لا إله إلا الله\"},{\"file\":\"voices/tahlil-1.mp3\",\"text\":\"لا إله إلا الله وحده لا شريك له، له الملك وله الحمد وهو على كل شيء قدير\"},{\"file\":\"voices/tahlil-2.mp3\",\"text\":\"لا إله إلا الله الملك الحق المبين\"}],"
        + "\"takbir\":[{\"file\":\"voices/takbir-1.mp3\",\"text\":\"الله أكبر\"}],"
        + "\"hawqala\":[{\"file\":\"voices/hawqala.mp3\",\"text\":\"لا حول ولا قوة إلا بالله\"}],"
        + "\"adhkar\":[{\"file\":\"voices/baqiyat.mp3\",\"text\":\"سبحان الله والحمد لله ولا إله إلا الله والله أكبر\"},{\"file\":\"voices/dua-basmala.mp3\",\"text\":\"بسم الله الرحمن الرحيم\"},{\"file\":\"voices/dua-hasbuna.mp3\",\"text\":\"حسبنا الله ونعم الوكيل\"},{\"file\":\"voices/dua-tawakkul.mp3\",\"text\":\"توكلت على الله\"},{\"file\":\"voices/dua-mashallah.mp3\",\"text\":\"ما شاء الله\"},{\"file\":\"voices/dua-quran.mp3\",\"text\":\"اللهم اجعل القرآن ربيع قلوبنا\"},{\"file\":\"voices/dua-hayy.mp3\",\"text\":\"يا حي يا قيوم برحمتك أستغيث\"},{\"file\":\"voices/dua-istirja.mp3\",\"text\":\"إنا لله وإنا إليه راجعون\"},{\"file\":\"voices/dua-yunus.mp3\",\"text\":\"لا إله إلا أنت سبحانك إني كنت من الظالمين\"},{\"file\":\"voices/dua-salam.mp3\",\"text\":\"اللهم أنت السلام ومنك السلام تباركت يا ذا الجلال والإكرام\"},{\"file\":\"voices/dua-aunni.mp3\",\"text\":\"اللهم أعني على ذكرك وشكرك وحسن عبادتك\"},{\"file\":\"voices/dua-afu.mp3\",\"text\":\"اللهم إنك عفو تحب العفو فاعف عني\"},{\"file\":\"voices/dua-qulub.mp3\",\"text\":\"يا مقلب القلوب ثبت قلبي على دينك\"},{\"file\":\"voices/dua-radit.mp3\",\"text\":\"رضيت بالله ربًا وبالإسلام دينًا وبمحمد صلى الله عليه وسلم\"},{\"file\":\"voices/dua-hifz.mp3\",\"text\":\"اللهم احفظنا من كل سوء\"},{\"file\":\"voices/dua-islah.mp3\",\"text\":\"اللهم أصلح لي ديني ودنياي وآخرتي\"},{\"file\":\"voices/dua-barakah.mp3\",\"text\":\"اللهم بارك لنا فيما رزقتنا\"},{\"file\":\"voices/dua-mawta.mp3\",\"text\":\"اللهم ارحم موتانا\"}]}";

    /* يختار التذكير الحالي بالتناوب على الأنواع المختارة، وداخل النوع يتناوب
       على فويسات مصطفى. يعيد {العنوان، النص، ملف الصوت}. */
    private static String[] dhikrPick(Context ctx, JSONObject cfg, boolean advance) {
        SharedPreferences prefs = ctx.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE);
        int idx = prefs.getInt("index", 0);
        JSONArray cats = cfg.optJSONArray("cats");
        String title = "ذكرٌ يطمئن به قلبك", body = "سبحان الله وبحمده", file = "voices/baqiyat.mp3";
        if (cats != null && cats.length() > 0) {
            JSONObject cat = cats.optJSONObject(Math.abs(idx) % cats.length());
            if (cat != null) {
                String id = cat.optString("id", "");
                title = cat.optString("title", title);
                body = cat.optString("text", "");
                JSONArray voices = cat.optJSONArray("voices");
                if (voices == null || voices.length() == 0) {
                    try { voices = new JSONObject(DHIKR_DEFAULT_VOICES).optJSONArray(id); }
                    catch (Exception ignored) {}
                }
                if (voices != null && voices.length() > 0) {
                    String key = "voice_" + id;
                    int vi = prefs.getInt(key, 0);
                    JSONObject v = voices.optJSONObject(Math.abs(vi) % voices.length());
                    if (v != null) {
                        file = v.optString("file", file);
                        String vt = v.optString("text", "");
                        if (!vt.isEmpty()) body = vt;
                    }
                    if (advance) prefs.edit().putInt(key, vi + 1).apply();
                }
                if (body.isEmpty()) body = title;
            }
        } else { /* إعداد قديم قبل الأنواع */
            String type = cfg.optString("type", "both");
            boolean salawat = "salawat".equals(type) || (!"dhikr".equals(type) && idx % 2 == 1);
            if (salawat) { title = "صلِّ على محمد ﷺ"; body = "صلِّ على محمد"; file = "voices/salawat-1.mp3"; }
        }
        if (advance) prefs.edit().putInt("index", idx + 1).apply();
        if (!cfg.optBoolean("sound", true)) file = "";
        return new String[]{title, body, file};
    }

    private static boolean canUseFullScreenIntent(Context ctx) {
        if (Build.VERSION.SDK_INT < 34) return true;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.canUseFullScreenIntent();
    }

    /* قرار مسار صوت التذكير (نقي للاختبار): ٠ بلا صوت، ٢ مشغّل
       التطبيق على USAGE_NOTIFICATION كما قرر مصطفى، لا وسائط ولا منبه.
       جرّبنا صوت الإشعار نفسه في 1.1.16 فكسر الصوت على جهازه تمامًا
       حتى والهاتف مفتوح، فرجعنا لمسار المشغّل الذي كان يُسمَع، مع
       إصلاح قاتليه: شاشة القفل لا توقف الصوت، والاختفاء التلقائي
       لا يقصّه، وgoAsync يبقي العملية حيّة حتى ينتهي. */
    static int dhikrSoundRoute(boolean hasFile, boolean mineVoice,
                               boolean notifPermission, boolean rawExists,
                               boolean channelCanSound, boolean inCall) {
        if (!hasFile || inCall) return 0;
        return 2;
    }

    private static boolean hasMyDhikrVoice(Context ctx) {
        File mine = new File(ctx.getFilesDir(), "my_adhkar_voice.m4a");
        return mine.exists() && mine.length() > 0;
    }

    private static void cancelLastDhikrNotification(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager)
                    ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            int lastId = ctx.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE)
                    .getInt("last_notif_id", 0);
            if (nm != null && lastId != 0) nm.cancel(lastId);
        } catch (Exception ignored) {}
    }

    /* إشعار التذكير. يعيد false دائمًا: على المستدعي تشغيل فويس الذكر بالمشغّل على
       قناة الإشعارات. شاشة القفل للعرض فقط ولا توقف الصوت. */
    private static boolean showDhikrNotification(Context ctx, String title, String body,
                                                 String file, int hideSec) {
        boolean hasFile = file != null && !file.isEmpty();
        boolean permission = Build.VERSION.SDK_INT < 33
                || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
        /* الإشعار للعرض والاهتزاز فقط بلا صوت؛ فويس الذكر يشغّله
           المستدعي بالمشغّل على قناة الإشعارات. صوت الإشعار نفسه
           كسر الصوت على جهاز مصطفى في 1.1.16 فلا نعود إليه. */
        int route = dhikrSoundRoute(hasFile, hasMyDhikrVoice(ctx), permission,
                false, false, isInCall(ctx));
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager)
                    ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(DHIKR_CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        DHIKR_CHANNEL_ID, "تذكير الأذكار والصلاة على النبي",
                        NotificationManager.IMPORTANCE_HIGH);
                channel.setDescription("أذكار وصلاة على النبي في الأوقات التي تختارها");
                channel.enableVibration(true);
                channel.setSound(null, null);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(channel);
            }
        }
        if (!permission) return false;
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        Intent open = new Intent(ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingOpen = PendingIntent.getActivity(ctx, DHIKR_NOTIF_ID, open, flags);
        Intent lock = new Intent(ctx, DhikrLockActivity.class);
        lock.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        lock.putExtra("title", title);
        lock.putExtra("body", body);
        /* بلا ملف دائمًا: الصوت إما صوت الإشعار أو مشغّل المستدعي،
           وشاشة القفل عرض و«التالي» فقط فلا تكرر ولا توقف. */
        lock.putExtra("file", "");
        lock.putExtra("hideSec", hideSec);
        PendingIntent pendingLock = PendingIntent.getActivity(ctx, DHIKR_NOTIF_ID + 1, lock, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(ctx, DHIKR_CHANNEL_ID)
                : new Notification.Builder(ctx);
        /* أثناء المكالمة: إشعار صامت فقط، لا شاشة كاملة تقطع المكالمة */
        if (!isInCall(ctx)) builder.setFullScreenIntent(pendingLock, true);
        Notification notification = builder
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(pendingOpen)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setPriority(Notification.PRIORITY_MAX)
                .setDefaults(Notification.DEFAULT_VIBRATE)
                .build();
        NotificationManager nm = (NotificationManager)
                ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;
        try {
            /* معرّف جديد كل مرة وإلغاء السابق: تحديث الإشعار نفسه قد
               لا يعيد التنبيه الصوتي، فتظهر النافذة صامتة أحيانًا. */
            SharedPreferences prefs = ctx.getSharedPreferences(
                    DHIKR_PREFS, Context.MODE_PRIVATE);
            int lastId = prefs.getInt("last_notif_id", 0);
            int notifId = DHIKR_NOTIF_ID + 100
                    + (int) ((System.currentTimeMillis() / 1000L) % 400);
            if (notifId == lastId) notifId++;
            if (lastId != 0) nm.cancel(lastId);
            nm.notify(notifId, notification);
            prefs.edit().putInt("last_notif_id", notifId).apply();
            return false;
        } catch (Exception e) {
            return false;
        }
    }


    /* ===== شريط تذكير الأذكار — الاتجاه ١ «زجاجي فاتح» (اختيار مصطفى 2026-12-19) =====
       شريط عاجي شفاف، شعار رفيق رمز فقط، نص الذكر، مؤشر صوت برتقالي،
       زر «التالي» بترولي، إغلاق دائري فاتح، وشريط تقدّم برتقالي أسفله
       ينقص حتى الاختفاء التلقائي. يُستخدم في النافذة العائمة وفوق شاشة القفل. */

    /* ===== مشغّل الوسائط العام: MediaSession + إشعار + شريط عائم =====
       أقرب مقابل أندرويد لـDynamic Island: إشعار وسائط بأزرار خارج
       التطبيق وعلى شاشة القفل، وشريط عائم صغير فوق التطبيقات بإذن
       النافذة العائمة الحالي، يظهر عند الخروج والصوت شغال. */
    private static MainActivity instance;
    private static boolean appForeground = true;
    private static MediaSession mediaSession;
    private static String nowPlayingTitle = "";
    private static String nowPlayingSub = "";
    private static boolean nowPlayingPlaying;
    private static View mediaPillView;
    private static TextView mediaPillTitle;
    private static TextView mediaPillSub;
    private static TextView mediaPillElapsed;
    private static TextView mediaPillRemaining;
    private static Button mediaPillToggle;
    private static View mediaIslandCollapsed;
    private static View mediaIslandExpanded;
    private static View mediaProgressTrack;
    private static View mediaProgressFill;
    private static View mediaProgressKnob;
    private static boolean mediaIslandIsExpanded;
    private static long nowPlayingPositionMs = -1;
    private static long nowPlayingDurationMs = -1;
    private static long nowPlayingUpdatedAtMs;
    private static final java.util.List<ObjectAnimator> mediaWaveAnimators =
            new java.util.ArrayList<>();
    private static final Handler mediaIslandHandler = new Handler(Looper.getMainLooper());
    private static final Runnable mediaIslandTick = new Runnable() {
        @Override public void run() {
            if (mediaPillView == null) return;
            refreshMediaPill();
            mediaIslandHandler.postDelayed(this, 500);
        }
    };
    private static android.graphics.Typeface plexBold;
    private static android.graphics.Typeface plexRegular;
    private static final int MEDIA_NOTIFICATION_ID = 7701;
    private static final String MEDIA_CHANNEL_ID = "rattel_media";

    public static class MediaActionReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent == null ? "" : intent.getStringExtra("action");
            if (action == null) action = "";
            if ("stop".equals(action)) {
                clearNowPlaying(context);
            }
            MainActivity a = instance;
            if (a != null && a.webView != null) {
                final String act = action;
                a.runOnUiThread(() -> {
                    try {
                        a.webView.evaluateJavascript(
                                "window.__rafiqMediaAction&&__rafiqMediaAction('"
                                        + act + "')", null);
                    } catch (Exception ignored) {}
                });
            } else if ("toggle".equals(action) || "stop".equals(action)) {
                stopDhikrPlayer();
                stopAdhanPlayer();
                clearNowPlaying(context);
            }
        }
    }

    private static PendingIntent mediaActionIntent(Context ctx, String action) {
        Intent intent = new Intent(ctx, MediaActionReceiver.class);
        intent.putExtra("action", action);
        return PendingIntent.getBroadcast(ctx, action.hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static synchronized MediaSession ensureMediaSession(Context ctx) {
        if (mediaSession != null) return mediaSession;
        try {
            mediaSession = new MediaSession(ctx, "RafiqMedia");
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override public void onPlay() { mediaJs("toggle"); }
                @Override public void onPause() { mediaJs("toggle"); }
                @Override public void onSkipToNext() { mediaJs("next"); }
                @Override public void onSkipToPrevious() { mediaJs("prev"); }
                @Override public void onStop() { mediaJs("stop"); }
            });
            mediaSession.setActive(true);
        } catch (Exception ignored) {}
        return mediaSession;
    }

    private static void mediaJs(String action) {
        MainActivity a = instance;
        if (a == null || a.webView == null) return;
        a.runOnUiThread(() -> {
            try {
                a.webView.evaluateJavascript(
                        "window.__rafiqMediaAction&&__rafiqMediaAction('"
                                + action + "')", null);
            } catch (Exception ignored) {}
        });
    }

    private static synchronized void updateNowPlaying(Context ctx, String title,
                                                      String sub, boolean playing) {
        updateNowPlaying(ctx, title, sub, playing, -1, -1);
    }

    private static synchronized void updateNowPlaying(Context ctx, String title,
                                                      String sub, boolean playing,
                                                      long positionMs, long durationMs) {
        String newTitle = title == null ? "" : title;
        if (!newTitle.equals(nowPlayingTitle)) {
            nowPlayingPositionMs = -1;
            nowPlayingDurationMs = -1;
        }
        nowPlayingTitle = newTitle;
        nowPlayingSub = sub == null ? "" : sub;
        nowPlayingPlaying = playing;
        if (positionMs >= 0) nowPlayingPositionMs = positionMs;
        if (durationMs > 0) nowPlayingDurationMs = durationMs;
        nowPlayingUpdatedAtMs = System.currentTimeMillis();
        Context app = ctx.getApplicationContext();
        try {
            MediaSession session = ensureMediaSession(app);
            if (session != null) {
                session.setMetadata(new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, nowPlayingTitle)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, nowPlayingSub)
                        .putString(MediaMetadata.METADATA_KEY_ALBUM, "رفيق")
                        .putLong(MediaMetadata.METADATA_KEY_DURATION,
                                nowPlayingDurationMs > 0 ? nowPlayingDurationMs : -1)
                        .build());
                session.setPlaybackState(new PlaybackState.Builder()
                        .setActions(PlaybackState.ACTION_PLAY
                                | PlaybackState.ACTION_PAUSE
                                | PlaybackState.ACTION_PLAY_PAUSE
                                | PlaybackState.ACTION_SKIP_TO_NEXT
                                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                                | PlaybackState.ACTION_STOP)
                        .setState(playing ? PlaybackState.STATE_PLAYING
                                        : PlaybackState.STATE_PAUSED,
                                nowPlayingPositionMs >= 0 ? nowPlayingPositionMs
                                        : PlaybackState.PLAYBACK_POSITION_UNKNOWN,
                                playing ? 1f : 0f)
                        .build());
                session.setActive(true);
            }
            NotificationManager nm = (NotificationManager)
                    app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26
                    && nm.getNotificationChannel(MEDIA_CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(MEDIA_CHANNEL_ID,
                        "مشغّل رفيق", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("التحكم في الصوت الشغال من رفيق");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(app, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent openPi = PendingIntent.getActivity(app, 7702, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(app, MEDIA_CHANNEL_ID)
                    : new Notification.Builder(app);
            b.setContentTitle(nowPlayingTitle)
                    .setContentText(nowPlayingSub)
                    .setSmallIcon(android.R.drawable.ic_media_play)
                    .setContentIntent(openPi)
                    .setOngoing(playing)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setOnlyAlertOnce(true)
                    .addAction(android.R.drawable.ic_media_previous, "السابق",
                            mediaActionIntent(app, "prev"))
                    .addAction(playing ? android.R.drawable.ic_media_pause
                                    : android.R.drawable.ic_media_play,
                            playing ? "إيقاف مؤقت" : "تشغيل",
                            mediaActionIntent(app, "toggle"))
                    .addAction(android.R.drawable.ic_media_next, "التالي",
                            mediaActionIntent(app, "next"))
                    .addAction(android.R.drawable.ic_menu_close_clear_cancel, "إنهاء",
                            mediaActionIntent(app, "stop"));
            if (session != null) {
                b.setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
            }
            nm.notify(MEDIA_NOTIFICATION_ID, b.build());
        } catch (Exception ignored) {}
        if (mediaPillView != null) refreshMediaPill();
        else if (!appForeground && playing) showMediaPill();
    }

    private static synchronized void clearNowPlaying(Context ctx) {
        nowPlayingTitle = "";
        nowPlayingSub = "";
        nowPlayingPlaying = false;
        nowPlayingPositionMs = -1;
        nowPlayingDurationMs = -1;
        try {
            NotificationManager nm = (NotificationManager) ctx
                    .getApplicationContext()
                    .getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(MEDIA_NOTIFICATION_ID);
        } catch (Exception ignored) {}
        hideMediaPill();
    }

    /* ===== الديناميك آيلاند بهوية رفيق (تصور مصطفى المعتمد 2026-12-19) =====
       كبسولة عاجية بإطار برتقالي وشعار رفيق وموجة صوت برتقالية ونقطة
       بترولية، منكمشة أعلى الشاشة؛ باللمس تتمدد بالسورة والشيخ وشريط
       التقدم والوقت وأزرار التحكم. تظهر عند الخروج والصوت شغال، قابلة
       للسحب، بإذن النافذة العائمة الحالي. */
    private static android.graphics.Typeface plex(Context ctx, boolean bold) {
        try {
            if (bold) {
                if (plexBold == null) plexBold = android.graphics.Typeface
                        .createFromAsset(ctx.getAssets(), "fonts/plex-arabic-700.ttf");
                return plexBold;
            }
            if (plexRegular == null) plexRegular = android.graphics.Typeface
                    .createFromAsset(ctx.getAssets(), "fonts/plex-arabic-500.ttf");
            return plexRegular;
        } catch (Exception e) {
            return bold ? android.graphics.Typeface.DEFAULT_BOLD
                    : android.graphics.Typeface.DEFAULT;
        }
    }

    private static GradientDrawable islandBg(float d, float radiusDp) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#FFF8EC"));
        bg.setCornerRadius(radiusDp * d);
        bg.setStroke(Math.max(2, (int) (2 * d)), Color.parseColor("#FE7A08"));
        return bg;
    }

    private static FrameLayout islandLogoBox(Context ctx, float d, int sizeDp) {
        FrameLayout box = new FrameLayout(ctx);
        GradientDrawable lb = new GradientDrawable();
        lb.setColor(Color.WHITE);
        lb.setCornerRadius(12 * d);
        lb.setStroke(Math.max(1, (int) (1.5f * d)), Color.parseColor("#FE7A08"));
        box.setBackground(lb);
        box.setClipToOutline(true);
        ImageView logo = new ImageView(ctx);
        try {
            InputStream in = ctx.getAssets().open("zadi-logo.png");
            logo.setImageBitmap(BitmapFactory.decodeStream(in));
            in.close();
        } catch (Exception ignored) {}
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int pad = (int) (4 * d);
        logo.setPadding(pad, pad, pad, pad);
        box.addView(logo, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        box.setLayoutParams(new LinearLayout.LayoutParams(
                (int) (sizeDp * d), (int) (sizeDp * d)));
        return box;
    }

    private static LinearLayout islandWaveform(Context ctx, float d) {
        LinearLayout wave = new LinearLayout(ctx);
        wave.setOrientation(LinearLayout.HORIZONTAL);
        wave.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        wave.setGravity(Gravity.CENTER_VERTICAL);
        int[] heights = {7, 14, 20, 14, 7};
        for (int i = 0; i < heights.length; i++) {
            View bar = new View(ctx);
            GradientDrawable bd = new GradientDrawable();
            bd.setColor(Color.parseColor("#FE7A08"));
            bd.setCornerRadius(2 * d);
            bar.setBackground(bd);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    (int) (4 * d), (int) (heights[i] * d));
            lp.setMargins((int) (2 * d), 0, (int) (2 * d), 0);
            wave.addView(bar, lp);
            ObjectAnimator pulse = ObjectAnimator.ofFloat(bar, "scaleY", 1f, 0.35f, 1f);
            pulse.setDuration(620 + i * 110L);
            pulse.setRepeatCount(ObjectAnimator.INFINITE);
            mediaWaveAnimators.add(pulse);
        }
        return wave;
    }

    private static void setIslandWavePlaying(boolean playing) {
        for (ObjectAnimator a : mediaWaveAnimators) {
            try {
                if (playing) { if (!a.isStarted()) a.start(); }
                else a.cancel();
            } catch (Exception ignored) {}
        }
    }

    private static Button islandCircleButton(Context ctx, float d, String glyph,
                                             String bgColor, int sizeDp, float textSp) {
        Button btn = new Button(ctx);
        btn.setText(glyph);
        btn.setTextSize(textSp);
        btn.setTextColor(Color.WHITE);
        btn.setTypeface(plex(ctx, true));
        btn.setPadding(0, 0, 0, 0);
        btn.setMinWidth(0); btn.setMinimumWidth(0);
        btn.setMinHeight(0); btn.setMinimumHeight(0);
        GradientDrawable bb = new GradientDrawable();
        bb.setColor(Color.parseColor(bgColor));
        bb.setShape(GradientDrawable.OVAL);
        btn.setBackground(bb);
        btn.setElevation(4 * d);
        btn.setLayoutParams(new LinearLayout.LayoutParams(
                (int) (sizeDp * d), (int) (sizeDp * d)));
        return btn;
    }

    private static String islandTime(long ms) {
        if (ms < 0) return "--:--";
        long sec = ms / 1000;
        String t = sec >= 3600
                ? String.format(Locale.US, "%d:%02d:%02d", sec / 3600,
                        (sec % 3600) / 60, sec % 60)
                : String.format(Locale.US, "%d:%02d", sec / 60, sec % 60);
        StringBuilder out = new StringBuilder();
        for (char c : t.toCharArray())
            out.append(c >= '0' && c <= '9' ? (char) ('٠' + (c - '0')) : c);
        return out.toString();
    }

    private static long islandPositionMs() {
        if (nowPlayingPositionMs < 0) return -1;
        long pos = nowPlayingPositionMs;
        if (nowPlayingPlaying)
            pos += Math.max(0, System.currentTimeMillis() - nowPlayingUpdatedAtMs);
        if (nowPlayingDurationMs > 0) pos = Math.min(pos, nowPlayingDurationMs);
        return pos;
    }

    private static void refreshMediaPill() {
        if (mediaPillTitle != null) mediaPillTitle.setText(nowPlayingTitle);
        if (mediaPillSub != null) mediaPillSub.setText(nowPlayingSub);
        if (mediaPillToggle != null)
            mediaPillToggle.setText(nowPlayingPlaying ? "❙❙" : "▶");
        setIslandWavePlaying(nowPlayingPlaying && mediaPillView != null);
        long pos = islandPositionMs();
        long dur = nowPlayingDurationMs;
        if (mediaPillElapsed != null) mediaPillElapsed.setText(islandTime(pos));
        if (mediaPillRemaining != null)
            mediaPillRemaining.setText(dur > 0 && pos >= 0
                    ? "-" + islandTime(Math.max(0, dur - pos)) : "--:--");
        if (mediaProgressTrack != null && mediaProgressFill != null
                && mediaProgressKnob != null) {
            mediaProgressTrack.post(() -> {
                int w = mediaProgressTrack.getWidth();
                if (w <= 0) return;
                float frac = dur > 0 && pos >= 0
                        ? Math.max(0f, Math.min(1f, (float) pos / (float) dur)) : 0f;
                int fillW = Math.round(w * frac);
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams)
                        mediaProgressFill.getLayoutParams();
                flp.width = fillW;
                flp.gravity = Gravity.RIGHT | Gravity.CENTER_VERTICAL;
                mediaProgressFill.setLayoutParams(flp);
                FrameLayout.LayoutParams klp = (FrameLayout.LayoutParams)
                        mediaProgressKnob.getLayoutParams();
                klp.gravity = Gravity.RIGHT | Gravity.CENTER_VERTICAL;
                klp.rightMargin = Math.max(0, fillW - klp.width / 2);
                mediaProgressKnob.setLayoutParams(klp);
            });
        }
    }

    private static synchronized void hideMediaPill() {
        mediaIslandHandler.removeCallbacks(mediaIslandTick);
        setIslandWavePlaying(false);
        mediaWaveAnimators.clear();
        if (mediaPillView == null) return;
        try {
            MainActivity a = instance;
            Context ctx = a != null ? a.getApplicationContext() : null;
            if (ctx != null) {
                WindowManager wm = (WindowManager)
                        ctx.getSystemService(Context.WINDOW_SERVICE);
                if (wm != null) wm.removeView(mediaPillView);
            }
        } catch (Exception ignored) {}
        mediaPillView = null;
        mediaPillTitle = null;
        mediaPillSub = null;
        mediaPillElapsed = null;
        mediaPillRemaining = null;
        mediaPillToggle = null;
        mediaIslandCollapsed = null;
        mediaIslandExpanded = null;
        mediaProgressTrack = null;
        mediaProgressFill = null;
        mediaProgressKnob = null;
        mediaIslandIsExpanded = false;
    }

    private static synchronized void showMediaPill() {
        MainActivity a = instance;
        if (a == null || nowPlayingTitle.isEmpty() || mediaPillView != null) return;
        Context app = a.getApplicationContext();
        if (!canDrawOverlay(app)) return;
        try {
            float d = app.getResources().getDisplayMetrics().density;
            int screenDp = (int) (app.getResources().getDisplayMetrics().widthPixels / d);
            int collapsedW = (int) (Math.min(232, screenDp - 32) * d);
            int expandedW = (int) (Math.min(380, screenDp - 24) * d);

            FrameLayout root = new FrameLayout(app);
            root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            root.setBackground(islandBg(d, 999));
            root.setElevation(16 * d);
            root.setClipToOutline(true);

            /* منكمشة: الشعار، نقطة بترولية، موجة برتقالية */
            LinearLayout collapsed = new LinearLayout(app);
            collapsed.setOrientation(LinearLayout.HORIZONTAL);
            collapsed.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            collapsed.setGravity(Gravity.CENTER_VERTICAL);
            collapsed.setPadding((int) (10 * d), (int) (7 * d),
                    (int) (14 * d), (int) (7 * d));
            collapsed.addView(islandLogoBox(app, d, 38));
            View spacer1 = new View(app);
            collapsed.addView(spacer1, new LinearLayout.LayoutParams(
                    0, 1, 1f));
            View dot = new View(app);
            GradientDrawable dotBg = new GradientDrawable();
            dotBg.setColor(Color.parseColor("#094F58"));
            dotBg.setShape(GradientDrawable.OVAL);
            dot.setBackground(dotBg);
            collapsed.addView(dot, new LinearLayout.LayoutParams(
                    (int) (9 * d), (int) (9 * d)));
            View spacer2 = new View(app);
            collapsed.addView(spacer2, new LinearLayout.LayoutParams(
                    0, 1, 1f));
            collapsed.addView(islandWaveform(app, d));
            root.addView(collapsed, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT));
            mediaIslandCollapsed = collapsed;

            /* متمددة: الشعار والسورة والشيخ والموجة والتقدم والتحكم */
            LinearLayout expanded = new LinearLayout(app);
            expanded.setOrientation(LinearLayout.VERTICAL);
            expanded.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            expanded.setPadding((int) (18 * d), (int) (16 * d),
                    (int) (18 * d), (int) (16 * d));
            expanded.setVisibility(View.GONE);

            LinearLayout header = new LinearLayout(app);
            header.setOrientation(LinearLayout.HORIZONTAL);
            header.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            header.setGravity(Gravity.CENTER_VERTICAL);
            FrameLayout logo = islandLogoBox(app, d, 58);
            ((LinearLayout.LayoutParams) logo.getLayoutParams())
                    .setMarginEnd((int) (12 * d));
            header.addView(logo);
            LinearLayout texts = new LinearLayout(app);
            texts.setOrientation(LinearLayout.VERTICAL);
            texts.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            mediaPillTitle = new TextView(app);
            mediaPillTitle.setTextColor(Color.parseColor("#094F58"));
            mediaPillTitle.setTextSize(22);
            mediaPillTitle.setTypeface(plex(app, true));
            mediaPillTitle.setMaxLines(1);
            mediaPillTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
            texts.addView(mediaPillTitle);
            mediaPillSub = new TextView(app);
            mediaPillSub.setTextColor(Color.parseColor("#0E6572"));
            mediaPillSub.setTextSize(14);
            mediaPillSub.setTypeface(plex(app, false));
            mediaPillSub.setMaxLines(1);
            mediaPillSub.setEllipsize(android.text.TextUtils.TruncateAt.END);
            texts.addView(mediaPillSub);
            header.addView(texts, new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout wave2 = islandWaveform(app, d);
            LinearLayout.LayoutParams waveLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            waveLp.setMarginStart((int) (8 * d));
            header.addView(wave2, waveLp);
            expanded.addView(header);

            FrameLayout track = new FrameLayout(app);
            FrameLayout.LayoutParams trackLp = new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, (int) (18 * d));
            trackLp.topMargin = (int) (14 * d);
            expanded.addView(track, trackLp);
            View trackBg = new View(app);
            GradientDrawable tbg = new GradientDrawable();
            tbg.setColor(Color.parseColor("#D8E2DC"));
            tbg.setCornerRadius(999 * d);
            trackBg.setBackground(tbg);
            FrameLayout.LayoutParams tbgLp = new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, (int) (6 * d));
            tbgLp.gravity = Gravity.CENTER_VERTICAL;
            track.addView(trackBg, tbgLp);
            mediaProgressFill = new View(app);
            GradientDrawable fbg = new GradientDrawable();
            fbg.setColor(Color.parseColor("#FE7A08"));
            fbg.setCornerRadius(999 * d);
            mediaProgressFill.setBackground(fbg);
            FrameLayout.LayoutParams fillLp = new FrameLayout.LayoutParams(
                    0, (int) (6 * d));
            fillLp.gravity = Gravity.RIGHT | Gravity.CENTER_VERTICAL;
            track.addView(mediaProgressFill, fillLp);
            mediaProgressKnob = new View(app);
            GradientDrawable kbg = new GradientDrawable();
            kbg.setColor(Color.parseColor("#094F58"));
            kbg.setShape(GradientDrawable.OVAL);
            mediaProgressKnob.setBackground(kbg);
            FrameLayout.LayoutParams knobLp = new FrameLayout.LayoutParams(
                    (int) (15 * d), (int) (15 * d));
            knobLp.gravity = Gravity.RIGHT | Gravity.CENTER_VERTICAL;
            track.addView(mediaProgressKnob, knobLp);
            mediaProgressTrack = track;

            LinearLayout times = new LinearLayout(app);
            times.setOrientation(LinearLayout.HORIZONTAL);
            times.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
            mediaPillElapsed = new TextView(app);
            mediaPillElapsed.setTextColor(Color.parseColor("#0E6572"));
            mediaPillElapsed.setTextSize(13);
            mediaPillElapsed.setTypeface(plex(app, false));
            times.addView(mediaPillElapsed);
            View tSpacer = new View(app);
            times.addView(tSpacer, new LinearLayout.LayoutParams(0, 1, 1f));
            mediaPillRemaining = new TextView(app);
            mediaPillRemaining.setTextColor(Color.parseColor("#0E6572"));
            mediaPillRemaining.setTextSize(13);
            mediaPillRemaining.setTypeface(plex(app, false));
            times.addView(mediaPillRemaining);
            expanded.addView(times);

            LinearLayout controls = new LinearLayout(app);
            controls.setOrientation(LinearLayout.HORIZONTAL);
            controls.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            controls.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams controlsLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            controlsLp.topMargin = (int) (10 * d);
            Button prev = islandCircleButton(app, d, "❙◀", "#094F58", 56, 17);
            prev.setContentDescription("السابق");
            prev.setOnClickListener(v -> mediaJs("prev"));
            controls.addView(prev);
            mediaPillToggle = islandCircleButton(app, d, "❙❙", "#FE7A08", 68, 22);
            mediaPillToggle.setContentDescription("تشغيل أو إيقاف مؤقت");
            ((LinearLayout.LayoutParams) mediaPillToggle.getLayoutParams())
                    .setMargins((int) (22 * d), 0, (int) (22 * d), 0);
            mediaPillToggle.setOnClickListener(v -> mediaJs("toggle"));
            controls.addView(mediaPillToggle);
            Button next = islandCircleButton(app, d, "▶❙", "#094F58", 56, 17);
            next.setContentDescription("التالي");
            next.setOnClickListener(v -> mediaJs("next"));
            controls.addView(next);
            expanded.addView(controls, controlsLp);
            root.addView(expanded, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT));
            mediaIslandExpanded = expanded;

            /* إغلاق صغير في المتمددة فقط */
            Button close = new Button(app);
            close.setText("✕");
            close.setTextSize(12);
            close.setTextColor(Color.parseColor("#094F58"));
            close.setTypeface(plex(app, true));
            close.setPadding(0, 0, 0, 0);
            close.setMinWidth(0); close.setMinimumWidth(0);
            close.setMinHeight(0); close.setMinimumHeight(0);
            GradientDrawable cbg = new GradientDrawable();
            cbg.setColor(Color.parseColor("#E3EDEA"));
            cbg.setShape(GradientDrawable.OVAL);
            close.setBackground(cbg);
            close.setContentDescription("إنهاء الصوت");
            close.setVisibility(View.GONE);
            close.setOnClickListener(v -> {
                clearNowPlaying(app);
                mediaJs("stop");
            });
            FrameLayout.LayoutParams closeLp = new FrameLayout.LayoutParams(
                    (int) (30 * d), (int) (30 * d));
            closeLp.gravity = Gravity.TOP | Gravity.LEFT;
            closeLp.setMargins((int) (10 * d), (int) (10 * d), 0, 0);
            root.addView(close, closeLp);

            WindowManager wm = (WindowManager)
                    app.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return;
            final WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                    collapsedW,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    Build.VERSION.SDK_INT >= 26
                            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                            : WindowManager.LayoutParams.TYPE_PHONE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            params.y = (int) (12 * d);

            final boolean[] suppressClick = {false};
            root.setOnClickListener(v -> {
                if (suppressClick[0]) { suppressClick[0] = false; return; }
                mediaIslandIsExpanded = !mediaIslandIsExpanded;
                boolean open = mediaIslandIsExpanded;
                collapsed.setVisibility(open ? View.GONE : View.VISIBLE);
                expanded.setVisibility(open ? View.VISIBLE : View.GONE);
                close.setVisibility(open ? View.VISIBLE : View.GONE);
                root.setBackground(islandBg(d, open ? 34 : 999));
                int from = params.width;
                int to = open ? expandedW : collapsedW;
                android.animation.ValueAnimator anim =
                        android.animation.ValueAnimator.ofInt(from, to);
                anim.setDuration(240);
                anim.setInterpolator(new android.view.animation.DecelerateInterpolator());
                anim.addUpdateListener(va -> {
                    params.width = (Integer) va.getAnimatedValue();
                    try { wm.updateViewLayout(root, params); }
                    catch (Exception ignored) {}
                });
                anim.start();
                refreshMediaPill();
            });

            final float[] drag = new float[4];
            final boolean[] dragging = {false};
            root.setOnTouchListener((v, e) -> {
                switch (e.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        drag[0] = e.getRawX(); drag[1] = e.getRawY();
                        drag[2] = params.x; drag[3] = params.y;
                        dragging[0] = false;
                        return false;
                    case MotionEvent.ACTION_MOVE:
                        if (Math.abs(e.getRawX() - drag[0]) > 14
                                || Math.abs(e.getRawY() - drag[1]) > 14) {
                            dragging[0] = true;
                            params.x = (int) (drag[2] + (e.getRawX() - drag[0]));
                            params.y = Math.max(0,
                                    (int) (drag[3] + (e.getRawY() - drag[1])));
                            try { wm.updateViewLayout(root, params); }
                            catch (Exception ignored) {}
                            return true;
                        }
                        return false;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        if (dragging[0]) suppressClick[0] = true;
                        return dragging[0];
                    default:
                        return false;
                }
            });
            wm.addView(root, params);
            mediaPillView = root;
            mediaIslandIsExpanded = false;
            refreshMediaPill();
            mediaIslandHandler.removeCallbacks(mediaIslandTick);
            mediaIslandHandler.postDelayed(mediaIslandTick, 500);
        } catch (Exception ignored) {}
    }

    private static class DhikrBar {
        FrameLayout root; TextView bodyView; Button next; Button close;
        private View progressFill; private ObjectAnimator progressAnim;
        void startProgress(int hideSec) {
            if (progressAnim != null) progressAnim.cancel();
            progressFill.setScaleX(1f);
            if (hideSec <= 0) return;
            progressFill.post(() -> {
                progressFill.setPivotX(progressFill.getWidth());
                progressAnim = ObjectAnimator.ofFloat(progressFill, "scaleX", 1f, 0f);
                progressAnim.setDuration(hideSec * 1000L);
                progressAnim.setInterpolator(new LinearInterpolator());
                progressAnim.start();
            });
        }
        void stopProgress() { if (progressAnim != null) progressAnim.cancel(); }
    }

    private static DhikrBar buildDhikrBar(Context ctx) {
        float d = ctx.getResources().getDisplayMetrics().density;
        DhikrBar bar = new DhikrBar();

        FrameLayout root = new FrameLayout(ctx);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#EBFFF8EC")); /* عاجي شفاف زجاجي */
        bg.setCornerRadius(28 * d);
        bg.setStroke((int) (1 * d), Color.parseColor("#CCFFFFFF"));
        root.setBackground(bg);
        root.setElevation(10 * d);
        root.setClipToOutline(true);
        bar.root = root;

        LinearLayout content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.HORIZONTAL);
        content.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        content.setGravity(Gravity.CENTER_VERTICAL);
        content.setPadding((int) (12 * d), (int) (10 * d), (int) (12 * d), (int) (14 * d));

        /* الشعار رمز فقط داخل مربع عاجي مستدير */
        FrameLayout logoBox = new FrameLayout(ctx);
        GradientDrawable lb = new GradientDrawable();
        lb.setColor(Color.parseColor("#FFF3E2"));
        lb.setCornerRadius(14 * d);
        logoBox.setBackground(lb);
        ImageView logo = new ImageView(ctx);
        try {
            InputStream in = ctx.getAssets().open("zadi-logo.png");
            logo.setImageBitmap(BitmapFactory.decodeStream(in));
            in.close();
        } catch (Exception ignored) {}
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int lp = (int) (5 * d);
        logo.setPadding(lp, lp, lp, lp);
        logoBox.addView(logo, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams((int) (46 * d), (int) (46 * d));
        logoLp.setMarginEnd((int) (10 * d));
        content.addView(logoBox, logoLp);

        /* نص الذكر + سطر «رفيق · تذكير الأذكار بصوتك» ومؤشر الصوت */
        LinearLayout texts = new LinearLayout(ctx);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        bar.bodyView = new TextView(ctx);
        bar.bodyView.setTextColor(Color.parseColor("#094F58"));
        bar.bodyView.setTextSize(18);
        bar.bodyView.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        bar.bodyView.setMaxLines(2);
        texts.addView(bar.bodyView);
        LinearLayout subRow = new LinearLayout(ctx);
        subRow.setOrientation(LinearLayout.HORIZONTAL);
        subRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        subRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView sub = new TextView(ctx);
        sub.setText("رفيق · تذكير الأذكار بصوتك");
        sub.setTextColor(Color.parseColor("#6B7A72"));
        sub.setTextSize(11);
        subRow.addView(sub);
        LinearLayout bars = new LinearLayout(ctx);
        bars.setOrientation(LinearLayout.HORIZONTAL);
        bars.setGravity(Gravity.CENTER_VERTICAL);
        int[] heights = {6, 11, 8, 13};
        for (int i = 0; i < heights.length; i++) {
            View b = new View(ctx);
            GradientDrawable bd = new GradientDrawable();
            bd.setColor(Color.parseColor("#FE7A08"));
            bd.setCornerRadius(2 * d);
            b.setBackground(bd);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    (int) (3 * d), (int) (heights[i] * d));
            blp.setMarginStart((int) (3 * d));
            bars.addView(b, blp);
            ObjectAnimator pulse = ObjectAnimator.ofFloat(b, "scaleY", 1f, 0.45f, 1f);
            pulse.setDuration(650 + i * 140L);
            pulse.setRepeatCount(ObjectAnimator.INFINITE);
            pulse.start();
        }
        LinearLayout.LayoutParams barsLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        barsLp.setMarginStart((int) (6 * d));
        subRow.addView(bars, barsLp);
        texts.addView(subRow);
        content.addView(texts, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        bar.next = new Button(ctx);
        bar.next.setText("التالي ›");
        bar.next.setTextSize(13);
        bar.next.setTextColor(Color.WHITE);
        bar.next.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        bar.next.setPadding((int) (14 * d), (int) (6 * d), (int) (14 * d), (int) (6 * d));
        bar.next.setMinWidth(0); bar.next.setMinimumWidth(0);
        bar.next.setMinHeight(0); bar.next.setMinimumHeight(0);
        GradientDrawable nb = new GradientDrawable();
        nb.setColor(Color.parseColor("#0E6572"));
        nb.setCornerRadius(999 * d);
        bar.next.setBackground(nb);
        LinearLayout.LayoutParams nextLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        nextLp.setMarginStart((int) (8 * d));
        content.addView(bar.next, nextLp);

        bar.close = new Button(ctx);
        bar.close.setText("✕");
        bar.close.setTextSize(13);
        bar.close.setTextColor(Color.parseColor("#0E6572"));
        bar.close.setPadding(0, 0, 0, 0);
        bar.close.setMinWidth(0); bar.close.setMinimumWidth(0);
        bar.close.setMinHeight(0); bar.close.setMinimumHeight(0);
        GradientDrawable cb = new GradientDrawable();
        cb.setColor(Color.parseColor("#E3EDEA"));
        cb.setShape(GradientDrawable.OVAL);
        bar.close.setBackground(cb);
        LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams((int) (34 * d), (int) (34 * d));
        closeLp.setMarginStart((int) (8 * d));
        content.addView(bar.close, closeLp);

        root.addView(content, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));

        /* شريط التقدّم البرتقالي أسفل الشريط */
        FrameLayout track = new FrameLayout(ctx);
        track.setBackgroundColor(Color.parseColor("#33FE7A08"));
        bar.progressFill = new View(ctx);
        bar.progressFill.setBackgroundColor(Color.parseColor("#FE7A08"));
        track.addView(bar.progressFill, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        FrameLayout.LayoutParams trackLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, (int) (3 * d));
        trackLp.gravity = Gravity.BOTTOM;
        trackLp.setMargins((int) (18 * d), 0, (int) (18 * d), (int) (5 * d));
        root.addView(track, trackLp);
        return bar;
    }

    private static void hideDhikrOverlay(Context ctx) {
        hideDhikrOverlay(ctx, false);
    }

    /* إخفاء العرض لا يوقف الصوت أبدًا (الاختفاء التلقائي بعد ثوانٍ كان
       يقصّ الذكر الأطول منها)؛ الإيقاف لزر الإغلاق الصريح وحده. */
    private static void hideDhikrOverlay(Context ctx, boolean stopSound) {
        if (dhikrAutoHide != null) { dhikrHandler.removeCallbacks(dhikrAutoHide); dhikrAutoHide = null; }
        if (dhikrOverlayView != null) {
            try {
                WindowManager wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
                if (wm != null) wm.removeView(dhikrOverlayView);
            } catch (Exception ignored) {}
            dhikrOverlayView = null;
        }
        if (stopSound) stopDhikrPlayer();
    }

    private static final Handler dhikrHandler = new Handler(Looper.getMainLooper());
    private static Runnable dhikrAutoHide;

    /* شريط صغير أعلى الشاشة لا يغطيها: نص الذكر وزرا «التالي» و«✕»،
       قابل للسحب، ويختفي تلقائيًا بعد hideSec ثانية (افتراضي ٨). */
    private static boolean showDhikrOverlay(final Context ctx, final JSONObject cfg) {
        return showDhikrOverlay(ctx, cfg, null);
    }

    private static boolean showDhikrOverlay(final Context ctx, final JSONObject cfg,
                                            BroadcastReceiver.PendingResult pending) {
        if (!canDrawOverlay(ctx)) return false;
        final Context app = ctx.getApplicationContext();
        hideDhikrOverlay(app);
        try {
            float d = app.getResources().getDisplayMetrics().density;
            DhikrBar bar = buildDhikrBar(app);
            FrameLayout card = bar.root;
            final TextView bodyView = bar.bodyView;
            Button next = bar.next;
            Button close = bar.close;

            final WindowManager wm = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return false;
            final WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                    (int) (Math.min(360, app.getResources().getDisplayMetrics().widthPixels / d - 24) * d),
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    Build.VERSION.SDK_INT >= 26
                            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                            : WindowManager.LayoutParams.TYPE_PHONE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            params.y = (int) (36 * d);

            final int hideSec = cfg.optInt("hideSec", 8);
            final Runnable[] armHide = new Runnable[1];
            armHide[0] = () -> {
                if (dhikrAutoHide != null) dhikrHandler.removeCallbacks(dhikrAutoHide);
                if (hideSec > 0) {
                    dhikrAutoHide = () -> hideDhikrOverlay(app);
                    dhikrHandler.postDelayed(dhikrAutoHide, hideSec * 1000L);
                }
            };
            final Runnable[] showNext = new Runnable[1];
            final boolean[] firstPick = {true};
            showNext[0] = () -> {
                String[] pick = dhikrPick(app, cfg, true);
                bodyView.setText(pick[1] != null && !pick[1].isEmpty() ? pick[1] : pick[0]);
                bar.startProgress(hideSec);
                /* pending المنبّه للصوت الأول فقط؛ «التالي» بيد المستخدم */
                BroadcastReceiver.PendingResult firstPending =
                        firstPick[0] ? pending : null;
                firstPick[0] = false;
                if (!pick[2].isEmpty()) playDhikrVoice(app, pick[2], true, firstPending);
                else {
                    stopDhikrPlayer();
                    if (firstPending != null) {
                        try { firstPending.finish(); } catch (Exception ignored) {}
                    }
                }
                armHide[0].run();
            };
            next.setOnClickListener(v -> showNext[0].run());
            close.setOnClickListener(v -> hideDhikrOverlay(app, true));

            /* سحب الشريط لأي مكان حتى لا يزعج المستخدم وهو يمسك الجوال */
            final float[] drag = new float[4];
            card.setOnTouchListener((v, e) -> {
                switch (e.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        drag[0] = e.getRawX(); drag[1] = e.getRawY();
                        drag[2] = params.x; drag[3] = params.y;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        params.x = (int) (drag[2] + (e.getRawX() - drag[0]));
                        params.y = (int) (drag[3] + (e.getRawY() - drag[1]));
                        try { wm.updateViewLayout(card, params); } catch (Exception ignored) {}
                        return true;
                    default:
                        return false;
                }
            });

            showNext[0].run();
            wm.addView(card, params);
            dhikrOverlayView = card;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static void fireDhikrReminder(Context ctx,
                                          BroadcastReceiver.PendingResult pending) {
        String json = ctx.getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE)
                .getString("config", "");
        if (json == null || json.isEmpty()) {
            if (pending != null) pending.finish();
            return;
        }
        try {
            JSONObject cfg = new JSONObject(json);
            if (!cfg.optBoolean("on", false)) {
                if (pending != null) pending.finish();
                return;
            }
            /* جدولة التالي أولًا حتى لا ينقطع التكرار مهما حدث */
            scheduleDhikrInternal(ctx, json, true);
            int hideSec = cfg.optInt("hideSec", 8);
            if (isInCall(ctx)) {
                /* أثناء المكالمة: إشعار صامت واهتزاز خفيف فقط؛ لا صوت،
                   لا نافذة عائمة، لا إيقاظ شاشة. التالي مجدول أصلًا. */
                String[] pick = dhikrPick(ctx, cfg, true);
                showDhikrNotification(ctx, pick[0], pick[1], "", hideSec);
                if (pending != null) pending.finish();
                return;
            }
            /* حالة الشاشة قبل إيقاظها: مطفأة = مسار القفل حتى لو لم
               يكن قفلًا آمنًا مفعّلًا بعد */
            boolean screenOff = false;
            try {
                android.os.PowerManager pm0 = (android.os.PowerManager)
                        ctx.getSystemService(Context.POWER_SERVICE);
                screenOff = pm0 != null && !pm0.isInteractive();
            } catch (Exception ignored) {}
            /* إيقاظ الشاشة حتى لو مقفولة قفلًا عاديًا (لا إيقاف قسري للتطبيق) */
            try {
                android.os.PowerManager pm = (android.os.PowerManager)
                        ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    android.os.PowerManager.WakeLock wl = pm.newWakeLock(
                            android.os.PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                                    | android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP
                                    | android.os.PowerManager.ON_AFTER_RELEASE,
                            "rafiq:dhikr");
                    wl.acquire((hideSec > 0 ? hideSec + 10 : 40) * 1000L);
                }
            } catch (Exception ignored) {}
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            boolean locked = screenOff || (km != null && km.isKeyguardLocked());
            if (locked) {
                /* الشاشة مقفولة/مطفأة: الصوت يُشغَّل من مستقبِل المنبّه نفسه
                   دائمًا، لا معلّقًا على فتح شاشة التذكير بملء الشاشة؛
                   فالنظام قد يكتفي بإشعار مهتز ولا يفتح الشاشة (شكوى
                   مصطفى: اهتزاز بلا صوت والهاتف مقفول، وبصوت وهو مفتوح).
                   الإشعار بلا ملف صوت حتى لا تُعيد الشاشة تشغيله مكررًا إن
                   فُتحت؛ هي للعرض وزر «التالي» فقط. */
                String[] pick = dhikrPick(ctx, cfg, true);
                boolean systemSound = showDhikrNotification(
                        ctx, pick[0], pick[1], pick[2], hideSec);
                if (!systemSound && !pick[2].isEmpty())
                    playDhikrVoice(ctx.getApplicationContext(), pick[2], true, pending);
                else if (pending != null) pending.finish();
                return;
            }
            if (!showDhikrOverlay(ctx, cfg, pending)) {
                String[] pick = dhikrPick(ctx, cfg, true);
                boolean systemSound = showDhikrNotification(
                        ctx, pick[0], pick[1], pick[2], hideSec);
                if (!systemSound && !pick[2].isEmpty())
                    playDhikrVoice(ctx.getApplicationContext(), pick[2], true, pending);
                else if (pending != null) pending.finish();
            }
        } catch (Exception ignored) {
            if (pending != null) {
                try { pending.finish(); } catch (Exception ignored2) {}
            }
        }
    }

    /* شريط التذكير فوق شاشة القفل العادية: يفتحه إشعار بملء الشاشة، يعرض
       الذكر ويشغّل فويس مصطفى، ويختفي تلقائيًا دون فتح قفل الهاتف. */
    public static class DhikrLockActivity extends Activity {
        private final Handler handler = new Handler(Looper.getMainLooper());
        private Runnable autoFinish;
        private TextView bodyView;
        private DhikrBar bar;
        private int hideSec = 8;

        @Override
        protected void onCreate(Bundle savedInstanceState) {
            super.onCreate(savedInstanceState);
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
            }
            hideSec = getIntent().getIntExtra("hideSec", 8);
            float d = getResources().getDisplayMetrics().density;
            LinearLayout root = new LinearLayout(this);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setGravity(Gravity.TOP | Gravity.CENTER_HORIZONTAL);
            root.setPadding((int) (16 * d), (int) (48 * d), (int) (16 * d), 0);

            bar = buildDhikrBar(this);
            bodyView = bar.bodyView;
            Button next = bar.next;
            Button close = bar.close;
            root.addView(bar.root, new LinearLayout.LayoutParams(
                    (int) (Math.min(360, getResources().getDisplayMetrics().widthPixels / d - 24) * d),
                    LinearLayout.LayoutParams.WRAP_CONTENT));
            setContentView(root);

            showPick(getIntent().getStringExtra("title"),
                    getIntent().getStringExtra("body"),
                    getIntent().getStringExtra("file"));
            next.setOnClickListener(v -> {
                try {
                    String json = getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE)
                            .getString("config", "");
                    JSONObject cfg = new JSONObject(json == null ? "{}" : json);
                    String[] pick = dhikrPick(this, cfg, true);
                    cancelLastDhikrNotification(this);
                    showPick(pick[0], pick[1], pick[2]);
                } catch (Exception ignored) {}
            });
            close.setOnClickListener(v -> {
                stopDhikrPlayer();
                cancelLastDhikrNotification(this);
                finish();
            });
        }

        private void showPick(String title, String body, String file) {
            bodyView.setText(body != null && !body.isEmpty() ? body : (title == null ? "" : title));
            if (bar != null) bar.startProgress(hideSec);
            /* بلا ملف = عرض فقط: الصوت صوت الإشعار أو مشغّل المنبّه،
               وإيقافه هنا كان يقتل الذكر لحظة فتح الشاشة فوق القفل
               (سبب الاهتزاز بلا صوت والهاتف مقفول). */
            if (file != null && !file.isEmpty()) playDhikrVoice(getApplicationContext(), file);
            if (autoFinish != null) handler.removeCallbacks(autoFinish);
            if (hideSec > 0) {
                autoFinish = this::finish;
                handler.postDelayed(autoFinish, hideSec * 1000L);
            }
        }

        @Override
        protected void onDestroy() {
            if (autoFinish != null) handler.removeCallbacks(autoFinish);
            if (bar != null) bar.stopProgress();
            /* لا إيقاف هنا: الاختفاء التلقائي بعد hideSec كان يقصّ
               صوت ذكر أطول منه. الإيقاف لزر الإغلاق الصريح وحده. */
            super.onDestroy();
        }
    }

    public static class DhikrReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            /* goAsync يبقي العملية حيّة حتى ينتهي صوت التذكير */
            fireDhikrReminder(context, goAsync());
        }
    }


    /* ===== تنبيهات يوم الجمعة: الصلاة على النبي + سورة الكهف =====
       منبّهات أسبوعية تعمل والتطبيق مغلق، وتُعاد بعد إعادة التشغيل.
       صوت الصلاة على النبي بصوت مصطفى المسجل داخل التطبيق. */
    private static final String FRIDAY_PREFS = "rattel_friday";
    private static final int FRIDAY_SALAWAT_CODE = 7901;
    private static final int FRIDAY_KAHF_CODE = 7902;
    private static final int FRIDAY_MAGHRIB_CODE = 7904;

    private static PendingIntent fridayPendingIntent(Context ctx, int code, String kind) {
        Intent intent = new Intent(ctx, FridayReceiver.class);
        intent.setAction("com.mostafa.rattel.FRIDAY_" + kind);
        intent.putExtra("kind", kind);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, code, intent, flags);
    }

    private static long nextFridayAt(int hh, int mm, boolean strictlyAfterNow) {
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.set(java.util.Calendar.HOUR_OF_DAY, hh);
        cal.set(java.util.Calendar.MINUTE, mm);
        cal.set(java.util.Calendar.SECOND, 0);
        cal.set(java.util.Calendar.MILLISECOND, 0);
        while (cal.get(java.util.Calendar.DAY_OF_WEEK) != java.util.Calendar.FRIDAY
                || (strictlyAfterNow && cal.getTimeInMillis() <= System.currentTimeMillis())) {
            cal.add(java.util.Calendar.DAY_OF_YEAR, 1);
        }
        return cal.getTimeInMillis();
    }

    private static int[] parseHm(String t, int dh, int dm) {
        try {
            String[] parts = String.valueOf(t).split(":");
            return new int[]{Integer.parseInt(parts[0]), Integer.parseInt(parts[1])};
        } catch (Exception e) {
            return new int[]{dh, dm};
        }
    }

    private static String scheduleFridayInternal(Context ctx, String json) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return "";
        try {
            JSONObject cfg = new JSONObject(json == null ? "{}" : json);
            ctx.getSharedPreferences(FRIDAY_PREFS, Context.MODE_PRIVATE).edit()
                    .putString("config", cfg.toString()).apply();
            if (cfg.optBoolean("salawatOn", false)) {
                int every = Math.max(15, cfg.optInt("salawatEveryMin", 60));
                int[] from = parseHm(cfg.optString("salawatFrom", "08:00"), 8, 0);
                int[] to = parseHm(cfg.optString("salawatTo", "18:00"), 18, 0);
                long now = System.currentTimeMillis();
                java.util.Calendar cal = java.util.Calendar.getInstance();
                boolean friday = cal.get(java.util.Calendar.DAY_OF_WEEK)
                        == java.util.Calendar.FRIDAY;
                long next;
                if (friday) {
                    java.util.Calendar start = (java.util.Calendar) cal.clone();
                    start.set(java.util.Calendar.HOUR_OF_DAY, from[0]);
                    start.set(java.util.Calendar.MINUTE, from[1]);
                    start.set(java.util.Calendar.SECOND, 0);
                    start.set(java.util.Calendar.MILLISECOND, 0);
                    java.util.Calendar end = (java.util.Calendar) cal.clone();
                    end.set(java.util.Calendar.HOUR_OF_DAY, to[0]);
                    end.set(java.util.Calendar.MINUTE, to[1]);
                    end.set(java.util.Calendar.SECOND, 0);
                    end.set(java.util.Calendar.MILLISECOND, 0);
                    if (now < start.getTimeInMillis()) {
                        next = start.getTimeInMillis();
                    } else if (now < end.getTimeInMillis()) {
                        long step = every * 60000L;
                        next = start.getTimeInMillis()
                                + ((now - start.getTimeInMillis()) / step + 1) * step;
                        if (next > end.getTimeInMillis()) {
                            next = nextFridayAt(from[0], from[1], true);
                        }
                    } else {
                        next = nextFridayAt(from[0], from[1], true);
                    }
                } else {
                    next = nextFridayAt(from[0], from[1], true);
                }
                setReliableAlarm(ctx, next,
                        fridayPendingIntent(ctx, FRIDAY_SALAWAT_CODE, "salawat"));
            } else {
                am.cancel(fridayPendingIntent(ctx, FRIDAY_SALAWAT_CODE, "salawat"));
            }
            if (cfg.optBoolean("maghribOn", true)) {
                int[] mt = parseHm(cfg.optString("maghribTime", "17:00"), 17, 0);
                setReliableAlarm(ctx, nextFridayAt(mt[0], mt[1], true),
                        fridayPendingIntent(ctx, FRIDAY_MAGHRIB_CODE, "maghrib"));
            } else {
                am.cancel(fridayPendingIntent(ctx, FRIDAY_MAGHRIB_CODE, "maghrib"));
            }
            if (cfg.optBoolean("kahfOn", false)) {
                int[] t = parseHm(cfg.optString("kahfTime", "09:00"), 9, 0);
                setReliableAlarm(ctx, nextFridayAt(t[0], t[1], true),
                        fridayPendingIntent(ctx, FRIDAY_KAHF_CODE, "kahf"));
            } else {
                am.cancel(fridayPendingIntent(ctx, FRIDAY_KAHF_CODE, "kahf"));
            }
            return "ok";
        } catch (Exception e) {
            return "";
        }
    }

    private static void fireFridayReminder(Context ctx, String kind,
                                           BroadcastReceiver.PendingResult pending) {
        String json = ctx.getSharedPreferences(FRIDAY_PREFS, Context.MODE_PRIVATE)
                .getString("config", "");
        if (json == null || json.isEmpty()) {
            if (pending != null) pending.finish();
            return;
        }
        try {
            JSONObject cfg = new JSONObject(json);
            boolean salawat = "salawat".equals(kind);
            boolean maghrib = "maghrib".equals(kind);
            if ((salawat && !cfg.optBoolean("salawatOn", false))
                    || (maghrib && !cfg.optBoolean("maghribOn", true))
                    || (!salawat && !maghrib && !cfg.optBoolean("kahfOn", false))) {
                if (pending != null) pending.finish();
                return;
            }
            /* جدولة التالي أولًا حتى لا ينقطع التكرار الأسبوعي */
            scheduleFridayInternal(ctx, json);
            String title = salawat ? "يوم الجمعة — صلِّ على محمد ﷺ"
                    : maghrib ? "ساعة الاستجابة — ادعُ الله"
                    : "يوم الجمعة — سورة الكهف";
            String body = salawat ? "صلِّ على محمد"
                    : maghrib ? "بقيت ساعة على مغرب الجمعة، وهي ساعة استجابة، فادعُ الله"
                    : "اقرأ سورة الكهف اليوم، واضغط هنا لفتح رفيق";
            /* الصوت من المستقبِل نفسه، والإشعار بلا ملف حتى لا يتكرر
               إن فتح النظام شاشة التذكير فوق القفل */
            boolean systemSound = showDhikrNotification(ctx, title, body,
                    salawat ? "voices/salawat-1.mp3" : "", 8);
            if (salawat && !systemSound && !isInCall(ctx)) {
                playDhikrVoice(ctx.getApplicationContext(),
                        "voices/salawat-1.mp3", true, pending);
            } else if (pending != null) pending.finish();
        } catch (Exception ignored) {
            if (pending != null) {
                try { pending.finish(); } catch (Exception ignored2) {}
            }
        }
    }

    public static class FridayReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            fireFridayReminder(context,
                    intent == null ? "" : intent.getStringExtra("kind"), goAsync());
        }
    }


    /* ===== أذكار بعد الصلاة تظهر لوحدها بعد كل أذان ===== */
    private static final String AFTER_ADHAN_PREFS = "rattel_after_adhan";
    private static final int AFTER_ADHAN_CODE = 7903;

    private static PendingIntent afterAdhanPendingIntent(Context ctx) {
        Intent intent = new Intent(ctx, AfterAdhanReceiver.class);
        intent.setAction("com.mostafa.rattel.AFTER_ADHAN_ADHKAR");
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, AFTER_ADHAN_CODE, intent, flags);
    }

    private static void scheduleAfterAdhanAdhkar(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(
                AFTER_ADHAN_PREFS, Context.MODE_PRIVATE);
        if (!prefs.getBoolean("on", true)) return;
        int delayMin = Math.max(1, prefs.getInt("delay_min", 10));
        setReliableAlarm(ctx,
                System.currentTimeMillis() + delayMin * 60000L,
                afterAdhanPendingIntent(ctx));
    }

    public static class AfterAdhanReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            BroadcastReceiver.PendingResult pending = goAsync();
            SharedPreferences prefs = context.getSharedPreferences(
                    AFTER_ADHAN_PREFS, Context.MODE_PRIVATE);
            if (!prefs.getBoolean("on", true)) { pending.finish(); return; }
            String body = "أستغفر الله (٣) · اللهم أنت السلام ومنك السلام، "
                    + "تباركت يا ذا الجلال والإكرام · سبحان الله (٣٣) · "
                    + "الحمد لله (٣٣) · الله أكبر (٣٣)";
            if (isInCall(context)) {
                showDhikrNotification(context, "أذكار بعد الصلاة", body, "", 8);
                pending.finish();
                return;
            }
            boolean systemSound = showDhikrNotification(context,
                    "أذكار بعد الصلاة", body, "voices/dua-salam.mp3", 8);
            if (!systemSound) playDhikrVoice(context.getApplicationContext(),
                    "voices/dua-salam.mp3", true, pending);
            else pending.finish();
        }
    }


    /* ===== وضع الصمت وقت الصلاة + تنبيه أذكار الوضوء ===== */
    private static final int SILENT_ON_CODE = 7905;
    private static final int SILENT_OFF_CODE = 7906;
    private static final int WUDU_CODE = 7907;

    private static PendingIntent silentPendingIntent(Context ctx, int code, String kind) {
        Intent intent = new Intent(ctx, SilentReceiver.class);
        intent.setAction("com.mostafa.rattel.SILENT_" + kind);
        intent.putExtra("kind", kind);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, code, intent, flags);
    }

    private static PendingIntent wuduPendingIntent(Context ctx, String prayerName) {
        Intent intent = new Intent(ctx, WuduReceiver.class);
        intent.setAction("com.mostafa.rattel.WUDU_ADHKAR");
        intent.putExtra("prayer", prayerName == null ? "الصلاة" : prayerName);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, WUDU_CODE, intent, flags);
    }

    public static class SilentReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String kind = intent == null ? "" : intent.getStringExtra("kind");
            NotificationManager nm = (NotificationManager)
                    context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || Build.VERSION.SDK_INT < 23) return;
            if (!nm.isNotificationPolicyAccessGranted()) return;
            try {
                if ("on".equals(kind)) {
                    int minutes = intent.getIntExtra("minutes", 20);
                    nm.setInterruptionFilter(
                            NotificationManager.INTERRUPTION_FILTER_NONE);
                    Intent off = new Intent(context, SilentReceiver.class);
                    off.setAction("com.mostafa.rattel.SILENT_off");
                    off.putExtra("kind", "off");
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                    setReliableAlarm(context,
                            System.currentTimeMillis() + Math.max(1, minutes) * 60000L,
                            PendingIntent.getBroadcast(
                                    context, SILENT_OFF_CODE, off, flags));
                } else {
                    nm.setInterruptionFilter(
                            NotificationManager.INTERRUPTION_FILTER_ALL);
                }
            } catch (Exception ignored) {}
        }
    }

    public static class WuduReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            String prayer = intent == null ? "الصلاة"
                    : intent.getStringExtra("prayer");
            showDhikrNotification(context, "أذكار الوضوء قبل " + prayer,
                    "توضأ واذكر الله، واضغط هنا لفتح رفيق", "", 8);
        }
    }

    public class AndroidBridge {
        @JavascriptInterface
        public String getFcmToken() {
            if (RafiqMessagingService.resetPending(MainActivity.this)) {
                RafiqMessagingService.runPendingReset(MainActivity.this);
                return "";
            }
            try {
                /* فشل التهيئة يبقي سببه الحقيقي ظاهرًا بدل خطأ تابع له */
                if (!RafiqMessagingService.ensureFirebase(MainActivity.this)) {
                    return RafiqMessagingService.savedToken(MainActivity.this);
                }
                com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken()
                        .addOnSuccessListener(token ->
                                RafiqMessagingService.saveToken(MainActivity.this, token))
                        .addOnFailureListener(e ->
                                RafiqMessagingService.saveError(MainActivity.this, "token", e));
            } catch (Throwable t) {
                RafiqMessagingService.saveError(MainActivity.this, "token", t);
            }
            return RafiqMessagingService.savedToken(MainActivity.this);
        }

        @JavascriptInterface
        public String getFcmError() {
            return RafiqMessagingService.lastError(MainActivity.this);
        }

        @JavascriptInterface
        public void resetFcmToken() {
            RafiqMessagingService.resetToken(MainActivity.this);
        }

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
        public boolean speechAvailable() {
            if (asrModelReady()) return true;
            try { return SpeechRecognizer.isRecognitionAvailable(MainActivity.this); }
            catch (Exception e) { return false; }
        }

        /* حالة حزمة التعرف القرآني: ready / missing / downloading:NN */
        @JavascriptInterface
        public String asrModelState() {
            if (asrModelReady()) return "ready";
            if (asrDownloading) return "downloading:" + asrDownloadPct;
            return "missing";
        }

        @JavascriptInterface
        public void downloadAsrModel() {
            downloadAsrModelInternal();
        }

        /* يعيد: listening / permission / unavailable */
        @JavascriptInterface
        public String startSpeech() {
            speechWant = true;
            speechLangIdx = 0; speechServiceIdx = 0; speechServices = null;
            runOnUiThread(() -> destroySpeechRecognizer());
            if (!speechAvailable()) { speechWant = false; return "unavailable"; }
            if (!MainActivity.this.hasMicPermission()) {
                runOnUiThread(() -> requestPermissions(
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        MIC_PERMISSION_REQUEST));
                return "permission";
            }
            /* النموذج القرآني أوفلاين أولًا إن نُزّل؛ تعرف النظام احتياط */
            if (asrModelReady()) { startAsrCapture(); return "listening"; }
            runOnUiThread(() -> startSpeechInternal());
            return "listening";
        }

        @JavascriptInterface
        public void stopSpeech() {
            speechWant = false;
            asrCapturing = false;
            runOnUiThread(() -> stopSpeechInternal());
        }

        /* يعيد: recording / permission / error */
        @JavascriptInterface
        public String startMyVoiceRecord() {
            if (!MainActivity.this.hasMicPermission()) {
                myVoiceWant = true;
                runOnUiThread(() -> requestPermissions(
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        MIC_PERMISSION_REQUEST));
                return "permission";
            }
            final String[] out = {"error"};
            runOnUiThread(() -> out[0] = startMyVoiceInternal());
            return "recording";
        }

        @JavascriptInterface
        public void stopMyVoiceRecord() {
            runOnUiThread(() -> stopMyVoiceInternal());
        }

        @JavascriptInterface
        public boolean myVoiceExists() {
            File f = myVoiceFile();
            return f.exists() && f.length() > 0;
        }

        @JavascriptInterface
        public boolean playMyVoice() {
            if (!myVoiceExists()) return false;
            runOnUiThread(() -> {
                try {
                    stopMyVoicePlayer();
                    myVoicePlayer = new MediaPlayer();
                    myVoicePlayer.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                    myVoicePlayer.setDataSource(myVoiceFile().getAbsolutePath());
                    myVoicePlayer.setOnCompletionListener(mp -> stopMyVoicePlayer());
                    myVoicePlayer.prepare();
                    myVoicePlayer.start();
                } catch (Exception e) { stopMyVoicePlayer(); }
            });
            return true;
        }

        @JavascriptInterface
        public void deleteMyVoice() {
            runOnUiThread(() -> {
                stopMyVoicePlayer();
                try { myVoiceFile().delete(); } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public String startListenRecord() {
            if (!MainActivity.this.hasMicPermission()) {
                listenWant = true;
                runOnUiThread(() -> requestPermissions(
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        MIC_PERMISSION_REQUEST));
                return "permission";
            }
            runOnUiThread(() -> startListenRecordInternal());
            return "recording";
        }

        @JavascriptInterface
        public void stopListenRecord() {
            runOnUiThread(() -> stopListenRecordInternal());
        }

        @JavascriptInterface
        public boolean playListenRecord() {
            return playListenFileInternal(listenFile());
        }

        /* سماع تسجيل جلسة التسميع كاملة (محلي فقط، لا رفع لأي خادم) */
        @JavascriptInterface
        public boolean listenSessionExists() {
            File f = listenSessionFile();
            return f.exists() && f.length() > 44;
        }

        @JavascriptInterface
        public boolean listenRecordExists() {
            File f = listenFile();
            return f.exists() && f.length() > 0;
        }

        @JavascriptInterface
        public boolean playListenSession() {
            if (asrCapturing) return false;
            /* انتظر ختم ترويسة WAV إن كان خيط الالتقاط يغلق الآن */
            Thread prev = asrCaptureThread;
            if (prev != null && prev.isAlive()) {
                try { prev.join(600); } catch (InterruptedException ignored) {}
            }
            return playListenFileInternal(listenSessionFile());
        }

        @JavascriptInterface
        public void stopListenPlay() {
            runOnUiThread(() -> {
                stopListenPlayerInternal();
                listenPlayJs("stopped");
            });
        }

        @JavascriptInterface
        public void updateNowPlaying(String title, String sub, boolean playing) {
            runOnUiThread(() -> MainActivity.updateNowPlaying(
                    MainActivity.this, title, sub, playing));
        }

        @JavascriptInterface
        public void updateNowPlayingProgress(String title, String sub, boolean playing,
                                             long positionMs, long durationMs) {
            runOnUiThread(() -> MainActivity.updateNowPlaying(
                    MainActivity.this, title, sub, playing, positionMs, durationMs));
        }

        @JavascriptInterface
        public void clearNowPlaying() {
            runOnUiThread(() -> MainActivity.clearNowPlaying(MainActivity.this));
        }

        @JavascriptInterface
        public boolean hasLocationPermission() {
            return MainActivity.this.hasLocationPermission();
        }

        @JavascriptInterface
        public void requestLocationPermission() {
            runOnUiThread(() -> {
                if (!MainActivity.this.hasLocationPermission()) {
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION},
                            LOCATION_PERMISSION_REQUEST);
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
        public String consumeWidgetRoute() {
            String route = pendingWidgetRoute;
            pendingWidgetRoute = "";
            return route;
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
        public void addCalendarEvent(String title, long beginMillis, long endMillis,
                                     String description, String weeklyDaysCsv) {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_INSERT);
                    intent.setData(Uri.parse("content://com.android.calendar/events"));
                    intent.putExtra("title", title == null ? "حلقة رفيق" : title);
                    intent.putExtra("beginTime", beginMillis);
                    intent.putExtra("endTime", endMillis);
                    intent.putExtra("description", description == null ? "" : description);
                    String[] names = {"SU", "MO", "TU", "WE", "TH", "FR", "SA"};
                    if (weeklyDaysCsv != null && !weeklyDaysCsv.trim().isEmpty()) {
                        StringBuilder byDay = new StringBuilder();
                        for (String part : weeklyDaysCsv.split(",")) {
                            try {
                                int d = Integer.parseInt(part.trim());
                                if (d >= 0 && d < 7) {
                                    if (byDay.length() > 0) byDay.append(",");
                                    byDay.append(names[d]);
                                }
                            } catch (Exception ignored) {}
                        }
                        if (byDay.length() > 0) {
                            intent.putExtra("rrule", "FREQ=WEEKLY;BYDAY=" + byDay);
                        }
                    }
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public String scheduleFridayReminders(String json) {
            return scheduleFridayInternal(MainActivity.this, json);
        }

        @JavascriptInterface
        public void setAfterAdhanAdhkar(int on, int delayMin) {
            getSharedPreferences(AFTER_ADHAN_PREFS, Context.MODE_PRIVATE).edit()
                    .putBoolean("on", on != 0)
                    .putInt("delay_min", Math.max(1, delayMin))
                    .apply();
            if (on == 0) {
                AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                if (am != null) am.cancel(afterAdhanPendingIntent(MainActivity.this));
            }
        }

        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void scheduleSilentPrayer(long atMillis, int minutes) {
            Intent intent = new Intent(MainActivity.this, SilentReceiver.class);
            intent.setAction("com.mostafa.rattel.SILENT_on");
            intent.putExtra("kind", "on");
            intent.putExtra("minutes", Math.max(1, minutes));
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            setReliableAlarm(MainActivity.this, atMillis,
                    PendingIntent.getBroadcast(
                            MainActivity.this, SILENT_ON_CODE, intent, flags));
        }

        @JavascriptInterface
        public void cancelSilentPrayer() {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(silentPendingIntent(MainActivity.this, SILENT_ON_CODE, "on"));
                am.cancel(silentPendingIntent(MainActivity.this, SILENT_OFF_CODE, "off"));
            }
            NotificationManager nm = (NotificationManager)
                    getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && Build.VERSION.SDK_INT >= 23
                    && nm.isNotificationPolicyAccessGranted()) {
                try {
                    nm.setInterruptionFilter(
                            NotificationManager.INTERRUPTION_FILTER_ALL);
                } catch (Exception ignored) {}
            }
        }

        @JavascriptInterface
        public void requestDndAccess() {
            runOnUiThread(() -> {
                try {
                    NotificationManager nm = (NotificationManager)
                            getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm != null && Build.VERSION.SDK_INT >= 23
                            && !nm.isNotificationPolicyAccessGranted()) {
                        startActivity(new Intent(
                                android.provider.Settings
                                        .ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS));
                    }
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void scheduleWuduReminder(long atMillis, String prayerName) {
            setReliableAlarm(MainActivity.this, atMillis,
                    wuduPendingIntent(MainActivity.this, prayerName));
        }

        /* إضافة الويدجت من داخل التطبيق: نافذة نظام تثبّته على الشاشة
           الرئيسية مباشرة (أندرويد ٨+ وبمشغّل يدعمها)، وإلا تشرح
           الواجهة الإضافة اليدوية من قائمة ويدجتات الجوال. */
        @JavascriptInterface
        public boolean pinWidget() {
            try {
                if (Build.VERSION.SDK_INT < 26) return false;
                android.appwidget.AppWidgetManager manager =
                        android.appwidget.AppWidgetManager.getInstance(MainActivity.this);
                if (manager == null || !manager.isRequestPinAppWidgetSupported())
                    return false;
                android.content.ComponentName provider =
                        new android.content.ComponentName(
                                MainActivity.this, RafiqWidgetProvider.class);
                return manager.requestPinAppWidget(provider, null, null);
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean hasWidget() {
            try {
                android.appwidget.AppWidgetManager manager =
                        android.appwidget.AppWidgetManager.getInstance(MainActivity.this);
                if (manager == null) return false;
                int[] ids = manager.getAppWidgetIds(
                        new android.content.ComponentName(
                                MainActivity.this, RafiqWidgetProvider.class));
                return ids != null && ids.length > 0;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void updateWidget(String prayer, String ward) {
            getSharedPreferences(RafiqWidgetProvider.PREFS, Context.MODE_PRIVATE)
                    .edit().putString("prayer", prayer).putString("ward", ward).apply();
            RafiqWidgetProvider.refreshAll(MainActivity.this);
        }

        /* بيانات الويدجت الكاملة v6: مدينة/هجري/صلاة قادمة بوقتها المطلق/
           مواقيت اليوم الخمسة/تقدم الورد — JSON واحد يحفظه المزوّد */
        @JavascriptInterface
        public void updateWidgetData(String json) {
            if (json == null || json.isEmpty()) return;
            getSharedPreferences(RafiqWidgetProvider.PREFS, Context.MODE_PRIVATE)
                    .edit().putString("data_json", json).apply();
            RafiqWidgetProvider.refreshAll(MainActivity.this);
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
        public void setClockOffset(long offsetMs) {
            getSharedPreferences("rattel_clock", Context.MODE_PRIVATE).edit()
                    .putLong("offset_ms", offsetMs).apply();
            String dhikrCfg = getSharedPreferences(DHIKR_PREFS, Context.MODE_PRIVATE)
                    .getString("config", "");
            if (dhikrCfg != null && !dhikrCfg.isEmpty()) {
                scheduleDhikrInternal(MainActivity.this, dhikrCfg, false);
            }
        }
        @JavascriptInterface
        public boolean isAdhanCached(String url) {
            return adhanCached(MainActivity.this, url);
        }
        @JavascriptInterface
        public void prefetchAdhan(String url) {
            MainActivity.prefetchAdhan(getApplicationContext(), url);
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
        public String scheduleAdhanAlarms(String json) {
            return scheduleAdhanAlarmsInternal(MainActivity.this, json);
        }

        @JavascriptInterface
        public void cancelAdhanAlarms() {
            cancelAdhanAlarmsInternal(MainActivity.this);
            getSharedPreferences(ADHAN_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
            stopAdhanPlayer();
        }

        @JavascriptInterface
        public void playAdhan(final String url) {
            playAdhanAudio(getApplicationContext(), url, null);
        }

        @JavascriptInterface
        public void stopAdhan() {
            stopAdhanPlayer();
        }


        @JavascriptInterface
        public String scheduleDhikrReminder(String json) {
            return scheduleDhikrInternal(MainActivity.this, json, false);
        }

        @JavascriptInterface
        public void cancelDhikrReminder() {
            scheduleDhikrInternal(MainActivity.this, "{\"on\":false}", false);
            hideDhikrOverlay(getApplicationContext(), true);
        }

        @JavascriptInterface
        public boolean canDrawOverlays() {
            return canDrawOverlay(MainActivity.this);
        }

        @JavascriptInterface
        public void openOverlaySettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 23) return;
                try {
                    Intent intent = new Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public String testDhikrReminder(String json) {
            try {
                JSONObject cfg = new JSONObject(json == null ? "{}" : json);
                cfg.put("on", true);
                final JSONObject finalCfg = cfg;
                final String[] result = {""};
                runOnUiThread(() -> {
                    if (showDhikrOverlay(MainActivity.this, finalCfg)) result[0] = "overlay";
                    else {
                        String[] pick = dhikrPick(MainActivity.this, finalCfg, true);
                        boolean systemSound = showDhikrNotification(
                                MainActivity.this, pick[0], pick[1], pick[2],
                                finalCfg.optInt("hideSec", 8));
                        if (!systemSound && !pick[2].isEmpty())
                            MainActivity.playDhikrVoice(getApplicationContext(), pick[2]);
                        result[0] = "notification";
                    }
                });
                return canDrawOverlay(MainActivity.this) ? "overlay" : "notification";
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void playDhikrVoice(final String file) {
            MainActivity.playDhikrVoice(getApplicationContext(), file);
        }

        @JavascriptInterface
        public void stopDhikrVoice() {
            stopDhikrPlayer();
        }

        @JavascriptInterface
        public boolean canUseFullScreenIntent() {
            return MainActivity.canUseFullScreenIntent(MainActivity.this);
        }

        @JavascriptInterface
        public void openFullScreenIntentSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 34) return;
                try {
                    Intent intent = new Intent(
                            Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        /* ===== شاشة صلاحيات أول دخول: فحص وطلب كل صلاحية من مكان واحد ===== */
        @JavascriptInterface
        public boolean hasNotificationPermission() {
            return MainActivity.this.hasNotificationPermission();
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            if (Build.VERSION.SDK_INT < 23) return true;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 23) return;
                try {
                    Intent intent = new Intent(
                            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(
                                Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Exception ignored) {}
                }
            });
        }

        /* صفحة معلومات التطبيق: الملاذ عند الرفض الدائم لصلاحية وقت التشغيل،
           ولخطوة «Remove restriction» لصلاحية النافذة العائمة */
        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        /* هل ما زال النظام يعرض نافذة الطلب؟ false بعد الرفض الدائم،
           وعندها يفتح زر «اسمح» صفحة التطبيق بدل طلب لا يظهر */
        @JavascriptInterface
        public boolean permissionRationale(String name) {
            if ("camera".equals(name)) {
                return shouldShowRequestPermissionRationale(
                        Manifest.permission.CAMERA);
            }
            if ("mic".equals(name)) {
                return shouldShowRequestPermissionRationale(
                        Manifest.permission.RECORD_AUDIO);
            }
            if ("location".equals(name)) {
                return shouldShowRequestPermissionRationale(
                        Manifest.permission.ACCESS_FINE_LOCATION);
            }
            if ("notifications".equals(name) && Build.VERSION.SDK_INT >= 33) {
                return shouldShowRequestPermissionRationale(
                        Manifest.permission.POST_NOTIFICATIONS);
            }
            return true;
        }


        /* ===== «اسمح للكل»: كل صلاحيات وقت التشغيل في طلب نظام واحد =====
           إشعارات + موقع + ميكروفون + كاميرا تُطلب دفعة واحدة من ضغطة
           واحدة؛ أندرويد يعرضها تباعًا بنفسه، والنتيجة تصل الواجهة عبر
           onRequestPermissionsResult ثم __rafiqPermissionsChanged لتكمل
           الواجهة تلقائيًا لصفحات إعدادات النظام الخاصة. */
        @JavascriptInterface
        public void requestAllRuntimePermissions() {
            runOnUiThread(() -> {
                java.util.ArrayList<String> want = new java.util.ArrayList<>();
                if (Build.VERSION.SDK_INT >= 33 && !hasNotificationPermission())
                    want.add(Manifest.permission.POST_NOTIFICATIONS);
                if (!hasLocationPermission()) {
                    want.add(Manifest.permission.ACCESS_FINE_LOCATION);
                    want.add(Manifest.permission.ACCESS_COARSE_LOCATION);
                }
                if (!hasMicPermission())
                    want.add(Manifest.permission.RECORD_AUDIO);
                if (!hasCameraPermission())
                    want.add(Manifest.permission.CAMERA);
                if (want.isEmpty()) { notifyPermissionsChanged(); return; }
                requestPermissions(want.toArray(new String[0]),
                        ALL_PERMISSIONS_REQUEST);
            });
        }

        @JavascriptInterface
        public boolean hasCameraPermission() {
            return MainActivity.this.hasCameraPermission();
        }

        @JavascriptInterface
        public void requestCameraPermission() {
            runOnUiThread(() -> {
                if (!hasCameraPermission())
                    requestPermissions(new String[]{Manifest.permission.CAMERA},
                            CAMERA_PERMISSION_REQUEST);
            });
        }

        /* عدم الإزعاج: لوضع الصمت وقت الصلاة */
        @JavascriptInterface
        public boolean hasDndAccess() {
            if (Build.VERSION.SDK_INT < 23) return true;
            NotificationManager nm = (NotificationManager)
                    getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.isNotificationPolicyAccessGranted();
        }

        /* ===== القراءات العشر: تنزيل أوفلاين نيتف =====
           الصوت من مصادره الأصلية في فهرس مستودع qiraat-audio
           (MP3Quran و«ن للقرآن»)، ويُحفظ في ملفات التطبيق الخاصة.
           التنزيل النيتف يتجاوز غياب CORS في مصدر المعصراوي. */
        private volatile boolean qiraatDlCancel;

        private File qiraatDir() {
            File dir = new File(getFilesDir(), "qiraat");
            if (!dir.exists()) dir.mkdirs();
            return dir;
        }

        private boolean qiraatKeyOk(String key) {
            return key != null && key.matches("\\d+_\\d+");
        }

        /* فهرس القراءات من assets مباشرة: fetch من file:///android_asset
           يُمنع على بعض أجهزة WebView (ظهر «تعذر تحميل فهرس القراءات»
           على جهاز مصطفى في 1.1.0) — نفس سبب readMushafPage */
        @JavascriptInterface
        public String readQiraatCatalog() {
            try (InputStream in = getAssets().open("qiraat-catalog.json")) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String qiraatList() {
            JSONArray out = new JSONArray();
            try {
                File[] files = qiraatDir().listFiles();
                if (files != null) {
                    for (File f : files) {
                        String n = f.getName();
                        if (n.endsWith(".mp3") && f.length() > 0) {
                            out.put(n.substring(0, n.length() - 4));
                        }
                    }
                }
            } catch (Exception ignored) {}
            return out.toString();
        }

        @JavascriptInterface
        public String qiraatPath(String key) {
            if (!qiraatKeyOk(key)) return "";
            File f = new File(qiraatDir(), key + ".mp3");
            return (f.exists() && f.length() > 0)
                    ? Uri.fromFile(f).toString() : "";
        }

        @JavascriptInterface
        public void cancelQiraatDownload() {
            qiraatDlCancel = true;
        }

        @JavascriptInterface
        public void downloadQiraat(String url, String key) {
            qiraatDlCancel = false;
            new Thread(() -> {
                boolean ok = false;
                File tmp = null;
                try {
                    if (!qiraatKeyOk(key) || url == null
                            || !url.startsWith("https://")) {
                        throw new IllegalArgumentException("bad qiraat download");
                    }
                    String host = new URL(url).getHost();
                    if (!("mp3quran.net".equals(host)
                            || host.endsWith(".mp3quran.net")
                            || "www.nquran.com".equals(host)
                            /* سور بلال سيف العشرون (حفص) */
                            || "archive.org".equals(host)
                            || host.endsWith(".archive.org"))) {
                        throw new IllegalArgumentException("untrusted host");
                    }
                    File dest = new File(qiraatDir(), key + ".mp3");
                    if (dest.exists() && dest.length() > 0) {
                        ok = true;
                    } else {
                        tmp = new File(qiraatDir(), key + ".part");
                        HttpURLConnection conn = (HttpURLConnection)
                                new URL(url).openConnection();
                        conn.setConnectTimeout(20000);
                        conn.setReadTimeout(30000);
                        conn.setRequestProperty("User-Agent", "Rafiq Android");
                        long total = conn.getContentLengthLong();
                        long got = 0;
                        int lastPct = -1;
                        try (InputStream in = conn.getInputStream();
                             FileOutputStream out = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                if (qiraatDlCancel) break;
                                out.write(buf, 0, n);
                                got += n;
                                if (total > 0) {
                                    int pct = (int) (got * 100 / total);
                                    if (pct != lastPct) {
                                        lastPct = pct;
                                        final int p = pct;
                                        runOnUiThread(() -> {
                                            if (webView != null) {
                                                webView.evaluateJavascript(
                                                    "window.qiraatNativeProgress&&"
                                                    + "qiraatNativeProgress('"
                                                    + key + "'," + p + ")", null);
                                            }
                                        });
                                    }
                                }
                            }
                        }
                        /* تحقق مقدمة MP3 كما في مستودع القراءات (مصدر
                           المعصراوي يرسل application/octet-stream) */
                        if (!qiraatDlCancel && tmp.length() > 3) {
                            byte[] head = new byte[3];
                            try (java.io.FileInputStream fis =
                                         new java.io.FileInputStream(tmp)) {
                                int read = fis.read(head);
                                boolean mp3 = read == 3
                                        && ((head[0] == 'I' && head[1] == 'D'
                                             && head[2] == '3')
                                            || ((head[0] & 0xFF) == 0xFF
                                                && (head[1] & 0xE0) == 0xE0));
                                if (mp3 && tmp.renameTo(dest)) ok = true;
                            }
                        }
                    }
                } catch (Exception ignored) {
                    ok = false;
                } finally {
                    if (!ok && tmp != null && tmp.exists()) tmp.delete();
                    final boolean result = ok;
                    runOnUiThread(() -> {
                        if (webView != null) {
                            webView.evaluateJavascript(
                                    "window.qiraatNativeDone&&qiraatNativeDone('"
                                    + key + "'," + result + ")", null);
                        }
                    });
                }
            }).start();
        }

/* ===== القصص القرآنية: فهرس وتنزيل أوفلاين نيتف =====
           الفيديو يُبث من مجلد مصطفى في Google Drive مباشرة، والتنزيل
           الاختياري يحفظه في ملفات التطبيق الخاصة للمشاهدة دون نت. */
        private volatile boolean storyDlCancel;

        private File storiesDir() {
            File dir = new File(getFilesDir(), "stories");
            if (!dir.exists()) dir.mkdirs();
            return dir;
        }

        @JavascriptInterface
        public String readStoriesCatalog() {
            try (InputStream in = getAssets().open("stories-catalog.json")) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String storiesList() {
            JSONArray out = new JSONArray();
            try {
                File[] files = storiesDir().listFiles();
                if (files != null) {
                    for (File f : files) {
                        String n = f.getName();
                        if (n.endsWith(".mp4") && f.length() > 0) {
                            out.put(Integer.parseInt(
                                    n.substring(0, n.length() - 4)));
                        }
                    }
                }
            } catch (Exception ignored) {}
            return out.toString();
        }

        @JavascriptInterface
        public String storyPath(int n) {
            if (n <= 0 || n > 999) return "";
            File f = new File(storiesDir(), n + ".mp4");
            return (f.exists() && f.length() > 0)
                    ? Uri.fromFile(f).toString() : "";
        }

        @JavascriptInterface
        public void cancelStoryDownload() {
            storyDlCancel = true;
        }

        @JavascriptInterface
        public void downloadStory(String url, int n) {
            storyDlCancel = false;
            new Thread(() -> {
                boolean ok = false;
                File tmp = null;
                try {
                    if (n <= 0 || n > 999 || url == null
                            || !url.startsWith("https://")) {
                        throw new IllegalArgumentException("bad story download");
                    }
                    String host = new URL(url).getHost();
                    if (!("drive.google.com".equals(host)
                            || "drive.usercontent.google.com".equals(host))) {
                        throw new IllegalArgumentException("untrusted host");
                    }
                    File dest = new File(storiesDir(), n + ".mp4");
                    if (dest.exists() && dest.length() > 0) {
                        ok = true;
                    } else {
                        tmp = new File(storiesDir(), n + ".part");
                        HttpURLConnection conn = (HttpURLConnection)
                                new URL(url).openConnection();
                        conn.setConnectTimeout(20000);
                        conn.setReadTimeout(60000);
                        conn.setRequestProperty("User-Agent", "Rafiq Android");
                        long total = conn.getContentLengthLong();
                        long got = 0;
                        int lastPct = -1;
                        try (InputStream in = conn.getInputStream();
                             FileOutputStream out = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[65536];
                            int r;
                            while ((r = in.read(buf)) > 0) {
                                if (storyDlCancel) break;
                                out.write(buf, 0, r);
                                got += r;
                                if (total > 0) {
                                    int pct = (int) (got * 100 / total);
                                    if (pct != lastPct) {
                                        lastPct = pct;
                                        final int p = pct;
                                        runOnUiThread(() -> {
                                            if (webView != null) {
                                                webView.evaluateJavascript(
                                                    "window.storyNativeProgress&&"
                                                    + "storyNativeProgress("
                                                    + n + "," + p + ")", null);
                                            }
                                        });
                                    }
                                }
                            }
                        }
                        /* تحقق مقدمة MP4 (ftyp) حتى لا يُحفظ رد HTML */
                        if (!storyDlCancel && tmp.length() > 8) {
                            byte[] head = new byte[8];
                            try (java.io.FileInputStream fis =
                                         new java.io.FileInputStream(tmp)) {
                                int read = fis.read(head);
                                boolean mp4 = read == 8
                                        && head[4] == 'f' && head[5] == 't'
                                        && head[6] == 'y' && head[7] == 'p';
                                if (mp4 && tmp.renameTo(dest)) ok = true;
                            }
                        }
                    }
                } catch (Exception ignored) {
                    ok = false;
                } finally {
                    if (!ok && tmp != null && tmp.exists()) tmp.delete();
                    final boolean result = ok;
                    runOnUiThread(() -> {
                        if (webView != null) {
                            webView.evaluateJavascript(
                                    "window.storyNativeDone&&storyNativeDone("
                                    + n + "," + result + ")", null);
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public String getVersionName() {
            try {
                String v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                return v == null ? "" : v;
            } catch (Exception e) {
                return "";
            }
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
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            try {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
            } catch (Exception ignored) {}
        }
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    /* زر/إيماءة رجوع النظام: الواجهة ترجع خطوة داخل التطبيق
       (طبقة/قارئ/شاشة سابقة/رئيسية) ولا تخرج إلا من الجذر،
       وعندها ضغطتان خلال ثانيتين للخروج. */
    private void handleSystemBack() {
        if (webView == null) { finish(); return; }
        webView.evaluateJavascript(
                "window.__rafiqHandleBack?window.__rafiqHandleBack():false",
                value -> {
                    if ("true".equals(value)) {
                        lastRootBackAt = 0;
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastRootBackAt < 2000) {
                        finish();
                    } else {
                        lastRootBackAt = now;
                        Toast.makeText(this, "اضغط رجوع مرة أخرى للخروج",
                                Toast.LENGTH_SHORT).show();
                    }
                });
    }

    @Override
    public void onBackPressed() {
        /* أندرويد ١٢ وأقدم؛ الأحدث يصل عبر OnBackInvokedCallback */
        if (Build.VERSION.SDK_INT < 33) handleSystemBack();
    }
}
