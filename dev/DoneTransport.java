package io.eta.quarkfarm;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.ContentProviderClient;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.net.Uri;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Parcel;
import android.os.RemoteException;
import android.os.SystemClock;
import android.view.View;
import android.webkit.ValueCallback;
import java.lang.ref.WeakReference;
import java.lang.reflect.Method;
import java.net.URI;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.function.LongSupplier;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Independent, read-only completion heartbeat; never injects assets or changes task state. */
final class DoneTransport {
    private static void debugLog(String message) {
        try { Entry.fileLog(message); } catch (Throwable ignored) { }
    }
    private static final long POLL_MS = 1500L, READ_TIMEOUT_MS = 5000L;
    private static final int FIFO_SIZE = 8, MAX_FIFO_CHARS = FIFO_SIZE * (24 + 1 + 8 + 1 + 16) + FIFO_SIZE - 1;
    private static final String ITEM = "[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})", FIFO = ITEM + "(?:," + ITEM + "){0,7}";
    private static final Pattern QUOTED_FIFO = Pattern.compile("\"" + FIFO + "\"");
    private static final long RETRY_MS = 10000L, MAX_AGE_MS = 120000L;
    private static final int MAX_ATTEMPTS = 12;
    private final ScheduledThreadPoolExecutor deliveries;
    private final LongSupplier wallClock, monotonicClock;

    DoneTransport() {
        this(new ScheduledThreadPoolExecutor(1, r -> {
            Thread t = new Thread(r, "QFP-finish"); t.setDaemon(true); return t;
        }), System::currentTimeMillis, SystemClock::elapsedRealtime);
    }

    // Package-private injection keeps retry/deadline tests deterministic, without changing Binder code.
    DoneTransport(ScheduledThreadPoolExecutor worker, LongSupplier wall, LongSupplier monotonic) {
        deliveries = worker; wallClock = wall; monotonicClock = monotonic;
        worker.setMaximumPoolSize(1);
        worker.setKeepAliveTime(3L, TimeUnit.SECONDS);
        worker.allowCoreThreadTimeOut(true); // No prestart; idle workers retire after the final job.
        worker.setRemoveOnCancelPolicy(true);
    }

    // Immutable admitted payload: never retains a View, Session, Activity or DOM callback.
    private static final class Job {
        final Context app;
        final String kind, id;
        final long elapsed, daily, expires, deadline;
        Job(Context app, String kind, String id, long elapsed, long daily, long expires, long deadline) {
            this.app = app; this.kind = kind; this.id = id; this.elapsed = elapsed; this.daily = daily;
            this.expires = expires; this.deadline = deadline;
        }
    }
    private final FinishSlot farmFinish = new FinishSlot(Page.FARM, "farm", "eta-quark-farm-pilot");
    private final FinishSlot welfareFinish = new FinishSlot(Page.WELFARE, "welfare", "wfp-panel");
    private final Map<View, Session> sessions = Collections.synchronizedMap(new WeakHashMap<>());

    private enum Page {
        FARM("/apps/quark_baba_farm/routes/index", false),
        WELFARE("/apps/qk_rewards_center/", true);
        final String path; final boolean prefix;
        Page(String path, boolean prefix) { this.path = path; this.prefix = prefix; }
    }

    private static Page pageFor(String value) {
        try {
            URI uri = URI.create(value);
            if (!"https".equals(uri.getScheme()) ||
                    !("b.quark.cn".equals(uri.getRawAuthority()) || "b.quark.cn:443".equals(uri.getRawAuthority()))) return null;
            String path = uri.getRawPath();
            for (Page page : Page.values())
                if (path != null && (page.prefix ? path.startsWith(page.path) : path.equals(page.path))) return page;
        } catch (IllegalArgumentException | NullPointerException ignored) { }
        return null;
    }

    /** Called on the existing injection thread; repeated injections share one heartbeat per View. */
    void observe(View view, Method eval, Method url) {
        if (view == null) return;
        // The independent heartbeat calls this every few seconds, including after the page is torn down.
        // Urging getUrl() on a detached view throws InvocationTargetException, which surfaced as harmless but
        // noisy "collector arm failed" lines; neither an attached window nor a session can exist then anyway.
        if (view.getWindowToken() == null) return;
        try {
            Page page = pageFor((String) url.invoke(view));
            Session old = sessions.get(view);
            if (old != null && old.page == page && view.getWindowToken() != null) return;
            if (old != null) old.stop(view);
            if (page == null || view.getWindowToken() == null) return;
            Session session = new Session(view, page, eval, url);
            sessions.put(view, session);
            view.addOnAttachStateChangeListener(session);
            if (!view.postDelayed(session, POLL_MS)) session.stop(view);
            else debugLog("[done] collector armed page=" + page.name().toLowerCase(java.util.Locale.ROOT));
        } catch (ReflectiveOperationException | RuntimeException | LinkageError failure) {
            debugLog("[done] collector arm failed=" + failure.getClass().getSimpleName());
        }
    }

// Immediate wake-up from injected completion bridge; guarded DOM reader remains authoritative.
    boolean requestScan(View view) {
        if (view == null) return false;
        Session session = sessions.get(view);
        if (session == null || session.closed) return false;
        try {
            if (!session.current(view)) return false;
            session.readDone(view);
            return true;
        } catch (ReflectiveOperationException | RuntimeException | LinkageError failure) {
            debugLog("[done] wake scan failed=" + failure.getClass().getSimpleName());
            return false;
        }
    }

    // Native and renderer checks agree, including top frame, exact authority and the welfare path prefix.
    private static String guarded(Page page, String body) {
        String a = "https://b.quark.cn" + page.path, b = "https://b.quark.cn:443" + page.path;
        String test = page.prefix ? "base.indexOf('" + a + "')===0||base.indexOf('" + b + "')===0"
                : "base==='" + a + "'||base==='" + b + "'";
        return "(function(){try{if(window!==window.top)return null;var base=location.href.split(/[?#]/,1)[0];"
                + "if(!(" + test + "))return null;" + body + "}catch(e){return null;}})()";
    }

    // FinishSlot and the provider-first / explicit receiver / narrow Binder protocol are from the mature release.
    private final class FinishSlot {
        final String kind, reader;
        final Set<String> pending = new HashSet<>();
        final LinkedHashMap<String, Long> history = new LinkedHashMap<>(32, 0.75f, true);
        // Polling re-reads the same DOM snapshot every few seconds; log it only when it actually changed.
        String lastSnapshot = null;
        int lastAdmitted = -1;
        // 读取结果为空时每 60s 只记一行，避免 1.5s 轮询刷爆日志。
        long lastScanLogAt = 0L;

        FinishSlot(Page page, String kind, String id) {
            this.kind = kind;
            // 页面在后台标签或息屏时 visibilityState 不为 visible，回执会被永久读不到。
            reader = guarded(page, "var n=document.getElementById('" + id + "');"
                    + "var s=n&&n.isConnected&&n.ownerDocument===document&&n.getAttribute('data-qfp-auto-done');"
                    + "return typeof s==='string'&&s.length<=" + MAX_FIFO_CHARS + "&&/^" + FIFO + "$/.test(s)?s:null;");
        }

        boolean accept(View view, String value) {
            // evaluateJavascript returns JSON, not a raw string. Reject a malformed snapshot as a whole.
            if (!QUOTED_FIFO.matcher(value).matches()) { debugLog("[done] receipt invalid/empty"); return false; }
            String[] items = value.substring(1, value.length() - 1).split(",");
            long[] elapsed = new long[items.length], daily = new long[items.length];
            for (int i = 0; i < items.length; i++) {
                int separator = items[i].indexOf(':', 25);
                if (separator < 0) return false;
                elapsed[i] = Long.parseLong(items[i].substring(25, separator));
                daily[i] = Long.parseLong(items[i].substring(separator + 1));
                if (elapsed[i] > 86400000L || daily[i] < -1 || daily[i] > 0x38D7EA4C68000L) return false;
            }
            Context context = view.getContext();
            Context app = context == null ? null : context.getApplicationContext();
            if (app == null) return false;
            int admitted = 0;
            for (int i = 0; i < items.length; i++) if (offer(app, items[i].substring(0, 24), elapsed[i], daily[i])) admitted++;
            // The page polls the same snapshot on a timer; keep the trace to one line per distinct snapshot and
            // re-log only when a new receipt actually gets admitted, so the diagnostic file cannot grow unbounded.
            if (!value.equals(lastSnapshot) || (admitted > 0 && admitted != lastAdmitted)) {
                debugLog("[done] receipt valid flow=" + kind + " count=" + items.length + " admitted=" + admitted);
            }
            lastSnapshot = value;
            lastAdmitted = admitted;
            return true;
        }

        private synchronized boolean offer(Context app, String id, long elapsed, long daily) {
            if (history.containsKey(id) || pending.contains(id) || pending.size() >= FIFO_SIZE) return false;
            long now = wallClock.getAsLong(), mono = monotonicClock.getAsLong();
            long completed = Long.parseLong(id.substring(0, 12), 16) + elapsed;
            long expires = completed + MAX_AGE_MS;
            // Match the provider's completion window, never extend it by the receipt-read time.
            if (now >= expires) { debugLog("[done] expired flow=" + kind); return false; }
            long remaining = Math.min(MAX_AGE_MS, expires - now);
            Job job = new Job(app, kind, id, elapsed, daily, expires, mono + remaining);
            pending.add(id); // At most 8/flow, hence 16 total queued/running/delayed jobs.
            if (!schedule(job, 1, 0)) { pending.remove(id); return false; }
            debugLog("[done] enqueued flow=" + kind);
            return true;
        }

        private boolean schedule(Job job, int attempt, long delay) {
            try { deliveries.schedule(() -> deliver(job, attempt), delay, TimeUnit.MILLISECONDS); return true; }
            catch (RejectedExecutionException | SecurityException ignored) { return false; }
        }

        private boolean expired(Job job) {
            return wallClock.getAsLong() >= job.expires || monotonicClock.getAsLong() >= job.deadline;
        }

        private void remember(String id, boolean acknowledged) {
            history.put(id, acknowledged ? Long.MAX_VALUE : 0L);
            if (history.size() > 128) history.remove(history.keySet().iterator().next());
            pending.remove(id);
        }

        private void deliver(Job job, int attempt) {
            synchronized (this) {
                if (!pending.contains(job.id)) return;
                if (expired(job)) { remember(job.id, false); debugLog("[done] expired flow=" + kind); return; }
            }
            Context app = job.app; String id = job.id;
            long elapsed = job.elapsed, daily = job.daily;
            debugLog("[done] attempt flow=" + kind + " n=" + attempt);
            boolean ok = false;
            String outcome = "exception";
            try {
                // Prefer host-owned notifications; only retain the audited module path if the host
                // explicitly cannot post (for example permission/channel disabled).
                outcome = "host_notify";
                ok = postHostNotification(app, kind, id, elapsed, daily);
                if (!ok) {
                    Bundle data = new Bundle(); data.putString("runId", id); data.putLong("elapsedMs", elapsed); data.putLong("dailyTotal", daily);
                    ContentResolver resolver = app.getContentResolver();
                    Uri dest = Uri.parse("content://io.eta.quarkfarm.autodone");
                    Bundle reply;
                    try { reply = resolver.call(dest, "finish", kind, data); }
                    catch (SecurityException inaccessible) { reply = null; }
                    catch (IllegalArgumentException ambiguous) {
                        if (!providerUnavailable(resolver, dest)) throw ambiguous;
                        reply = null;
                    }
                    if (reply != null) {
                        outcome = reply.getString("code", "unknown");
                        ok = acknowledged(reply);
                    } else {
                        outcome = "relay";
                        ok = finishViaRelay(app, kind, id, elapsed, daily);
                    }
                }
            } catch (ReflectiveOperationException | RemoteException | RuntimeException | LinkageError failure) {
                outcome = failure.getClass().getSimpleName();
                debugLog("[done] delivery error=" + outcome);
                // Non-ACK business replies and transport failures both retry, without a DOM heartbeat.
            } finally {
                debugLog("[done] delivery flow=" + kind + " ack=" + ok + " code=" + outcome);
                synchronized (this) {
                    if (ok || expired(job) || attempt >= MAX_ATTEMPTS) {
                        remember(id, ok);
                        if (!ok) debugLog("[done] expired flow=" + kind + " attempts=" + attempt);
                    } else {
                        long remaining = Math.min(job.expires - wallClock.getAsLong(), job.deadline - monotonicClock.getAsLong());
                        // One continuation/job; no sleep and no overlapping send, even across repeated reads.
                        if (schedule(job, attempt + 1, Math.min(RETRY_MS, Math.max(0L, remaining))))
                            debugLog("[done] retry flow=" + kind + " n=" + (attempt + 1));
                        else remember(id, false);
                    }
                }
            }
        }
    }

    /** Last-resort host-owned notification; uses only the hooked app's identity and permissions. */
    private static boolean postHostNotification(Context host, String kind, String id, long elapsed, long daily) {
        final String channelId = "qfp_host_completion_v1";
        final String tag = "qfp.host.done." + id;
        try {
            if (Build.VERSION.SDK_INT >= 33 && host.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                debugLog("[done] host notification permission denied");
                return false;
            }
            NotificationManager nm = (NotificationManager) host.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || !nm.areNotificationsEnabled()) {
                debugLog("[done] host notifications disabled");
                return false;
            }
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel channel = nm.getNotificationChannel(channelId);
                if (channel == null) {
                    nm.createNotificationChannel(new NotificationChannel(channelId, "自动任务完成提醒",
                            NotificationManager.IMPORTANCE_DEFAULT));
                    channel = nm.getNotificationChannel(channelId);
                }
                if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    debugLog("[done] host completion channel disabled");
                    return false;
                }
            }
            long seconds = elapsed / 1000L;
            String duration = String.format(java.util.Locale.US, "耗时：%02d:%02d:%02d",
                    seconds / 3600L, seconds / 60L % 60L, seconds % 60L);
            String title = "welfare".equals(kind) ? "福利中心任务已完成" : "芭芭农场任务已完成";
            String unit = "welfare".equals(kind) ? "金币" : "肥料";
            if (daily >= 0) duration += "，今日获得：" + daily + unit;
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(host, channelId) : new Notification.Builder(host);
            // 同一 runId 重试时 tag 不变，setOnlyAlertOnce 让后续更新不再重复响铃/震动。
            Notification notification = builder.setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title).setContentText(duration).setAutoCancel(true)
                    .setOnlyAlertOnce(true)
                    .setWhen(System.currentTimeMillis()).build();
            int notificationId = "welfare".equals(kind) ? 27102 : 27101;
            nm.notify(tag, notificationId, notification);
            if (Build.VERSION.SDK_INT >= 23) {
                for (android.service.notification.StatusBarNotification active : nm.getActiveNotifications())
                    if (tag.equals(active.getTag()) && active.getId() == notificationId) {
                        debugLog("[done] host notification posted package=" + host.getPackageName());
                        return true;
                    }
                debugLog("[done] host notification not active after notify");
                return false;
            }
            debugLog("[done] host notification notify accepted package=" + host.getPackageName());
            return true;
        } catch (SecurityException denied) {
            debugLog("[done] host notification security=" + denied.getClass().getSimpleName());
            return false;
        } catch (RuntimeException | LinkageError failure) {
            debugLog("[done] host notification error=" + failure.getClass().getSimpleName());
            return false;
        }
    }

    private static boolean providerUnavailable(ContentResolver resolver, Uri dest) {
        ContentProviderClient probe;
        try { probe = resolver.acquireUnstableContentProviderClient(dest); }
        catch (SecurityException inaccessible) { return true; }
        if (probe == null) return true;
        probe.release();
        return false;
    }

    private static boolean acknowledged(Bundle reply) {
        return reply != null && reply.getBoolean("ok") && reply.getBoolean("ack");
    }

    private static final class RelayResult extends BroadcastReceiver {
        final CountDownLatch ready = new CountDownLatch(1);
        Bundle extras;
        int resultCode;
        @Override public void onReceive(Context context, Intent intent) {
            try { resultCode = getResultCode(); if (resultCode == -1) extras = getResultExtras(false); }
            catch (RuntimeException | LinkageError ignored) { }
            finally { ready.countDown(); }
        }
    }

    private static final String FINISH_DESCRIPTOR = "io.eta.quarkfarm.autodone.v1";
    private static boolean finishViaRelay(Context app, String kind, String id, long elapsed, long daily)
            throws ReflectiveOperationException, RemoteException {
        RelayResult finalReceiver = new RelayResult();
        Intent intent = new Intent("io.eta.quarkfarm.action.AUTO_DONE_BIND")
                .setComponent(new ComponentName("io.eta.quarkfarm", "io.eta.quarkfarm.DoneProvider$CompletionRelay"))
                .addFlags(Intent.FLAG_INCLUDE_STOPPED_PACKAGES);
        debugLog("[done] relay send=" + intent);
        app.sendOrderedBroadcast(intent, null, finalReceiver, null, 0, null, null);
        try { if (!finalReceiver.ready.await(2, TimeUnit.SECONDS)) { debugLog("[done] relay receiver timeout"); return false; } }
        catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); debugLog("[done] relay interrupted"); return false; }
        Bundle extras = finalReceiver.extras;
        if (extras == null) { debugLog("[done] relay no endpoint result code=" + finalReceiver.resultCode); return false; }
        extras.setClassLoader(null);
        extras.setClassLoader(null);
        Object value = Bundle.class.getMethod("getBinder", String.class).invoke(extras, "endpoint");
        if (!(value instanceof IBinder)) { debugLog("[done] relay missing binder endpoint"); return false; }
        IBinder endpoint = (IBinder) value;
        if (!FINISH_DESCRIPTOR.equals(endpoint.getInterfaceDescriptor())) { debugLog("[done] relay descriptor mismatch"); return false; }
        boolean ping = relayPing(endpoint);
        if (!ping) { debugLog("[done] relay ping rejected"); return false; }
        String result = relayFinish(endpoint, kind, id, elapsed, daily);
        boolean finished = result != null && result.startsWith("ack:");
        debugLog("[done] relay finish result=" + (result == null ? "protocol_error" : result));
        return finished;
    }

    private static final int RELAY_PING = 1, RELAY_FINISH = 2;
    private static boolean relayPing(IBinder endpoint) throws RemoteException {
        Parcel data = Parcel.obtain(), reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(FINISH_DESCRIPTOR);
            if (!endpoint.transact(RELAY_PING, data, reply, 0) || reply.hasFileDescriptors() || reply.dataAvail() < 2 * Integer.BYTES) return false;
            reply.readException();
            return reply.dataAvail() == 2 * Integer.BYTES && reply.readInt() == 1 && reply.readInt() == 1;
        } finally { reply.recycle(); data.recycle(); }
    }
    private static String relayFinish(IBinder endpoint, String kind, String id, long elapsed, long daily) throws RemoteException {
        Parcel data = Parcel.obtain(), reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(FINISH_DESCRIPTOR);
            data.writeString(kind); data.writeString(id); data.writeLong(elapsed); data.writeLong(daily);
            if (!endpoint.transact(RELAY_FINISH, data, reply, 0) || reply.hasFileDescriptors() || reply.dataAvail() < Integer.BYTES) return null;
            reply.readException();
            if (reply.dataAvail() == Integer.BYTES) return reply.readInt() == 1 ? "ack:legacy" : "nack:legacy";
            if (reply.dataAvail() < Integer.BYTES) return null;
            int bit = reply.readInt();
            String reason = reply.readString();
            if (reply.dataAvail() != 0) return null;
            return (bit == 1 ? "ack:" : "nack:") + String.valueOf(reason);
        } finally { reply.recycle(); data.recycle(); }
    }

    private final class Session implements Runnable, View.OnAttachStateChangeListener {
        final WeakReference<View> ref;
        final Page page;
        final FinishSlot finish;
        final Method eval, url;
        boolean closed, reading;
        int ticket;
        long readAt;

        Session(View view, Page page, Method eval, Method url) {
            ref = new WeakReference<>(view); this.page = page; this.eval = eval; this.url = url;
            finish = page == Page.FARM ? farmFinish : welfareFinish;
        }

        private boolean current(View view) throws ReflectiveOperationException {
            return !closed && view.getWindowToken() != null && sessions.get(view) == this
                    && pageFor((String) url.invoke(view)) == page;
        }

        private void readDone(View view) throws ReflectiveOperationException {
            long now = SystemClock.elapsedRealtime();
            // 不再要求窗口可见且有焦点：完成回执恰恰常在用户切走、息屏、页面在后台标签时产生。
            // 轮询本身有 1.5s 间隔与 READ_TIMEOUT_MS 保护，后台多读几行 JS 的代价可忽略。
            if (reading && now - readAt < READ_TIMEOUT_MS) return;
            reading = true; readAt = now;
            final int request = ++ticket;
            eval.invoke(view, finish.reader, (ValueCallback<String>) value -> {
                if (closed || request != ticket) return;
                reading = false;
                // evaluateJavascript 只回传 JSON 文本：JS 的 null/undefined 到这里都是字面量 "null"，
                // 真正的回执是带引号的 FIFO 串。用首字符区分「没回执」和「格式不对」，别再只看长度。
                if (value == null || !value.startsWith("\"") || value.length() < 30 || value.length() > MAX_FIFO_CHARS + 2) {
                    if (now - finish.lastScanLogAt >= 60000L) {
                        finish.lastScanLogAt = now;
                        String why = value == null || "null".equals(value) ? "no-receipt"
                                : "bad-format len=" + value.length();
                        debugLog("[done] scan miss flow=" + finish.kind + " reason=" + why);
                    }
                    return;
                }
                View live = ref.get();
                if (live == null) return;
                try {
                    if (current(live)) {
                        finish.accept(live, value);
                    }
                } catch (ReflectiveOperationException | RuntimeException | LinkageError failure) {
                    debugLog("[done] receipt read failed=" + failure.getClass().getSimpleName());
                }
            });
        }

        @Override public void run() {
            View view = ref.get();
            if (view == null || closed) return;
            try {
                if (!current(view)) { debugLog("[done] collector stopped: page changed/detached"); stop(view); return; }
                readDone(view);
            } catch (ReflectiveOperationException | RuntimeException | LinkageError failure) {
                reading = false; debugLog("[done] poll error=" + failure.getClass().getSimpleName());
            }
            if (!closed && !view.postDelayed(this, POLL_MS)) stop(view);
        }

        void stop(View view) {
            if (closed) return;
            closed = true; ++ticket;
            view.removeCallbacks(this);
            view.removeOnAttachStateChangeListener(this);
            sessions.remove(view, this);
        }
        @Override public void onViewDetachedFromWindow(View view) { stop(view); }
        @Override public void onViewAttachedToWindow(View view) { }
    }
}
