package com.mostafa.rattel;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.SystemClock;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/*
 * ويدجت رفيق المعتمد v6 (2026-12-19): بترولي متوازن #094F58، عاجي،
 * برتقالي، بالشعار. الصلاة القادمة وحلقة عدّاد، مواقيت اليوم الخمسة،
 * ورد اليوم بحلقة تقدم، واختصارات المصحف/الأذكار/القبلة/السبحة.
 * البيانات تأتي من الواجهة عبر الجسر (updateWidgetData) وتُحفظ JSON،
 * والعدّاد يُعاد حسابه من وقت الأذان المحفوظ عند كل تحديث دقيقة.
 */
public class RafiqWidgetProvider extends AppWidgetProvider {
    public static final String PREFS = "rattel_widget";
    private static final String[] PRAYER_IDS = {"fajr", "dhuhr", "asr", "maghrib", "isha"};
    private static final int TICK_REQUEST = 7919;

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) updateOne(context, manager, id);
        scheduleMinuteTick(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager,
                                          int id, android.os.Bundle newOptions) {
        updateOne(context, manager, id);
    }

    @Override
    public void onDisabled(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(tickPendingIntent(context));
        } catch (Exception ignored) {}
    }

    public static void refreshAll(Context context) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            int[] ids = manager.getAppWidgetIds(
                    new ComponentName(context, RafiqWidgetProvider.class));
            for (int id : ids) updateOne(context, manager, id);
            if (ids.length > 0) scheduleMinuteTick(context);
        } catch (Exception ignored) {}
    }

    /* تحديث كل دقيقة حتى يتحرك العدّاد وحلقة التقدم دون فتح التطبيق.
       منبّه غير دقيق لا يوقظ الجهاز: عند الاستيقاظ يلحق بالوقت الصحيح
       لأنه محسوب من وقت الأذان المطلق لا من عدّ تنازلي محفوظ. */
    private static PendingIntent tickPendingIntent(Context context) {
        Intent intent = new Intent(context, RafiqWidgetProvider.class);
        intent.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(
                new ComponentName(context, RafiqWidgetProvider.class));
        intent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (android.os.Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, TICK_REQUEST, intent, flags);
    }

    private static void scheduleMinuteTick(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            long first = SystemClock.elapsedRealtime() + 60000L;
            am.setInexactRepeating(AlarmManager.ELAPSED_REALTIME, first, 60000L,
                    tickPendingIntent(context));
        } catch (Exception ignored) {}
    }

    private static int idOf(Context context, String name) {
        return context.getResources().getIdentifier(name, "id", context.getPackageName());
    }

    private static void setText(RemoteViews views, Context context, String idName, String text) {
        int id = idOf(context, idName);
        if (id != 0 && text != null && !text.isEmpty()) views.setTextViewText(id, text);
    }

    private static PendingIntent routeIntent(Context context, String route, int request) {
        Intent open = new Intent(context, MainActivity.class);
        open.setData(Uri.parse("rattel://widget/" + route));
        open.putExtra("rattel_widget_route", route);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (android.os.Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, request, open, flags);
    }

    private static String eastern(String s) {
        String digits = "٠١٢٣٤٥٦٧٨٩";
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            out.append(c >= '0' && c <= '9' ? digits.charAt(c - '0') : c);
        }
        return out.toString();
    }

    /* حلقة عدّاد الأذان: برتقالية على مسار شفاف، والوقت المتبقي في المنتصف */
    private static Bitmap countdownRing(long remainingMs, float progress) {
        int size = 420;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        float stroke = 34f;
        RectF rect = new RectF(stroke, stroke, size - stroke, size - stroke);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(stroke);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setColor(Color.argb(46, 255, 255, 255));
        canvas.drawArc(rect, 0, 360, false, paint);
        paint.setColor(Color.parseColor("#FE7A08"));
        canvas.drawArc(rect, -90, Math.max(0f, Math.min(1f, progress)) * 360f, false, paint);

        String main;
        if (remainingMs <= 0) {
            main = "--:--";
        } else {
            long totalMin = (remainingMs + 59999L) / 60000L;
            main = eastern((totalMin / 60) + ":" + String.format("%02d", totalMin % 60));
        }
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(Color.WHITE);
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        paint.setTextAlign(Paint.Align.CENTER);
        paint.setTextSize(104f);
        canvas.drawText(main, size / 2f, size / 2f + 28f, paint);
        paint.setColor(Color.parseColor("#D2E6E8"));
        paint.setTypeface(Typeface.DEFAULT);
        paint.setTextSize(42f);
        canvas.drawText("متبقٍّ للأذان", size / 2f, size / 2f + 92f, paint);
        return bmp;
    }

    /* حلقة تقدم الورد على البطاقة العاجية */
    private static Bitmap wardRing(int pct) {
        int size = 240;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        float stroke = 24f;
        RectF rect = new RectF(stroke, stroke, size - stroke, size - stroke);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(stroke);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setColor(Color.parseColor("#E8E2D5"));
        canvas.drawArc(rect, 0, 360, false, paint);
        paint.setColor(Color.parseColor("#FE7A08"));
        canvas.drawArc(rect, -90, Math.max(0, Math.min(100, pct)) * 3.6f, false, paint);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(Color.parseColor("#094F58"));
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        paint.setTextAlign(Paint.Align.CENTER);
        paint.setTextSize(62f);
        canvas.drawText(eastern(pct + "٪"), size / 2f, size / 2f + 22f, paint);
        return bmp;
    }

    private static void updateOne(Context context, AppWidgetManager manager, int id) {
        try {
            updateOneInner(context, manager, id);
        } catch (Exception e) {
            /* لا يموت الويدجت أبدًا: تخطيط مضغوط بسيط عند أي فشل */
            try {
                int compact = context.getResources().getIdentifier(
                        "widget_rafiq_compact", "layout", context.getPackageName());
                if (compact != 0)
                    manager.updateAppWidget(id,
                            new RemoteViews(context.getPackageName(), compact));
            } catch (Exception ignored) {}
        }
    }

    private static void updateOneInner(Context context, AppWidgetManager manager, int id) {
        String pkg = context.getPackageName();
        /* التخطيط الكامل يحتاج ارتفاعًا كبيرًا؛ دون ذلك المضغوط الآمن.
           المقاس الأدنى الضخم السابق كان يمنع الإضافة أصلًا. */
        /* تنبيه أندرويد: OPTION_APPWIDGET_MIN_HEIGHT هو الارتفاع في
           الوضع الأفقي، وMAX_HEIGHT هو الارتفاع الفعلي في الوضع الرأسي
           (والعكس للعرض). الاعتماد على MIN_HEIGHT وحده كان يبقي
           التخطيط المضغوط ظاهرًا حتى والويدجت كبير رأسيًا على لانشر
           مصطفى. نأخذ الارتفاع الفعلي بحسب اتجاه الشاشة الحالي،
           ونعتبر الكبير رأسيًا كاملًا حتى لو لم يصلنا تحديث خيارات. */
        int portraitHeight = 0, landscapeHeight = 0;
        try {
            android.os.Bundle opts = manager.getAppWidgetOptions(id);
            if (opts != null) {
                landscapeHeight = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);
                portraitHeight = opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
            }
        } catch (Exception ignored) {}
        boolean landscape = context.getResources().getConfiguration().orientation
                == android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        int actualHeight = landscape ? landscapeHeight : portraitHeight;
        boolean full = actualHeight >= 320 || portraitHeight >= 320;
        int layout = context.getResources().getIdentifier(
                full ? "widget_rafiq" : "widget_rafiq_compact", "layout", pkg);
        if (layout == 0) return;
        RemoteViews views = new RemoteViews(pkg, layout);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject data = null;
        try {
            String raw = prefs.getString("data_json", "");
            if (raw != null && !raw.isEmpty()) data = new JSONObject(raw);
        } catch (Exception ignored) {}

        long now = System.currentTimeMillis();
        long nextAt = data != null ? data.optLong("next_at", 0) : 0;
        long prevAt = data != null ? data.optLong("prev_at", 0) : 0;
        long remaining = nextAt > 0 ? nextAt - now : 0;
        float progress = 0.35f;
        if (nextAt > prevAt && prevAt > 0) {
            progress = (float) (now - prevAt) / (float) (nextAt - prevAt);
            progress = Math.max(0f, Math.min(1f, progress));
        }
        int wardPct = data != null ? data.optInt("ward_pct", 0) : 0;

        if (data != null) {
            setText(views, context, "widget_city", data.optString("city", ""));
            setText(views, context, "widget_hijri", data.optString("hijri", ""));
            setText(views, context, "widget_next_name", data.optString("next_name", ""));
            String nextTime = data.optString("next_time", "");
            if (!nextTime.isEmpty())
                setText(views, context, "widget_next_time", "الأذان " + nextTime);
            if (full) {
                setText(views, context, "widget_prev_label", data.optString("prev_label", ""));
                setText(views, context, "widget_next_label",
                        (data.optString("next_name", "") + " " + nextTime).trim());
            }
            setText(views, context, "widget_ward_title", data.optString("ward_title", ""));
            setText(views, context, "widget_ward_sub", data.optString("ward_sub", ""));

            String nextId = data.optString("next_id", "");
            if (full) {
            JSONArray times = data.optJSONArray("times");
            for (int i = 0; i < PRAYER_IDS.length; i++) {
                String pid = PRAYER_IDS[i];
                if (times != null) {
                    for (int j = 0; j < times.length(); j++) {
                        JSONObject t = times.optJSONObject(j);
                        if (t != null && pid.equals(t.optString("id"))) {
                            setText(views, context, "widget_time_" + pid,
                                    t.optString("time_short", ""));
                        }
                    }
                }
                boolean isNext = pid.equals(nextId);
                int cardId = idOf(context, "widget_card_" + pid);
                if (cardId != 0) {
                    views.setInt(cardId, "setBackgroundResource",
                            context.getResources().getIdentifier(
                                    isNext ? "widget_card_next_bg" : "widget_card_bg",
                                    "drawable", pkg));
                }
                int color = Color.parseColor(isNext ? "#FFFFFF" : "#094F58");
                for (String part : new String[]{"widget_icon_", "widget_name_", "widget_time_"}) {
                    int textId = idOf(context, part + pid);
                    if (textId != 0) views.setTextColor(textId, color);
                }
            }
            int segments = data.optInt("ward_segments", Math.round(wardPct / 20f));
            for (int i = 0; i < 5; i++) {
                int segId = idOf(context, "widget_seg_" + i);
                if (segId != 0) {
                    views.setInt(segId, "setBackgroundResource",
                            context.getResources().getIdentifier(
                                    i < segments ? "widget_segment_on" : "widget_segment_off",
                                    "drawable", pkg));
                }
            }
            }
        } else {
            String prayer = prefs.getString("prayer", "");
            if (prayer != null && !prayer.isEmpty())
                setText(views, context, "widget_next_time", prayer);
            setText(views, context, "widget_ward_sub",
                    prefs.getString("ward", "وردك اليوم بانتظارك"));
        }

        int ringId = idOf(context, "widget_countdown_ring");
        if (ringId != 0) views.setImageViewBitmap(ringId, countdownRing(remaining, progress));
        int wardRingId = full ? idOf(context, "widget_ward_ring") : 0;
        if (wardRingId != 0) views.setImageViewBitmap(wardRingId, wardRing(wardPct));
        int progressId = idOf(context, "widget_progress");
        if (progressId != 0)
            views.setProgressBar(progressId, 100, Math.round(progress * 100f), false);

        int rootId = idOf(context, "widget_root");
        if (rootId != 0) views.setOnClickPendingIntent(rootId, routeIntent(context, "home", 7910));
        int wardButtonId = idOf(context, "widget_ward_button");
        if (wardButtonId != 0)
            views.setOnClickPendingIntent(wardButtonId, routeIntent(context, "ward", 7911));
        String[] routes = {"mushaf", "adhkar", "qibla", "tasbih"};
        for (int i = 0; full && i < routes.length; i++) {
            int shortcutId = idOf(context, "widget_shortcut_" + routes[i]);
            if (shortcutId != 0)
                views.setOnClickPendingIntent(shortcutId,
                        routeIntent(context, routes[i], 7912 + i));
        }
        manager.updateAppWidget(id, views);
    }
}
