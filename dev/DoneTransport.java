package io.eta.quarkfarm;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.ContentProviderClient;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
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
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Independent, read-only completion heartbeat; never injects assets or changes task state. */
final class DoneTransport {
    private static final long POLL_MS = 1500L, READ_TIMEOUT_MS = 5000L;
    private static final int FIFO_SIZE = 8, MAX_FIFO_CHARS = FIFO_SIZE * (24 + 1 + 8 + 1 + 16) + FIFO_SIZE - 1;
    private static final String ITEM = "[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})", FIFO = ITEM + "(?:," + ITEM + "){0,7}";
    private static final Pattern QUOTED_FIFO = Pattern.compile("\"" + FIFO + "\"");
    private final ThreadPoolExecutor deliveries = new ThreadPoolExecutor(0, 1, 3L, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(2 * FIFO_SIZE), r -> {
                Thread t = new Thread(r, "QFP-finish"); t.setDaemon(true); return t;
            });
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
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { }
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

        FinishSlot(Page page, String kind, String id) {
            this.kind = kind;
            reader = guarded(page, "if(document.visibilityState!=='visible')return null;"
                    + "var n=document.getElementById('" + id + "');"
                    + "var s=n&&n.isConnected&&n.ownerDocument===document&&n.getAttribute('data-qfp-auto-done');"
                    + "return typeof s==='string'&&s.length<=" + MAX_FIFO_CHARS + "&&/^" + FIFO + "$/.test(s)?s:null;");
        }

        void accept(View view, String value) {
            // evaluateJavascript returns JSON, not a raw string. Reject a malformed snapshot as a whole.
            if (!QUOTED_FIFO.matcher(value).matches()) return;
            String[] items = value.substring(1, value.length() - 1).split(",");
            long[] elapsed = new long[items.length], daily = new long[items.length];
            for (int i = 0; i < items.length; i++) {
                int separator = items[i].indexOf(':', 25);
                if (separator < 0) return;
                elapsed[i] = Long.parseLong(items[i].substring(25, separator));
                daily[i] = Long.parseLong(items[i].substring(separator + 1));
                if (elapsed[i] > 86400000L || daily[i] < -1 || daily[i] > 0x38D7EA4C68000L) return;
            }
            Context context = view.getContext();
            Context app = context == null ? null : context.getApplicationContext();
            if (app == null) return;
            for (int i = 0; i < items.length; i++) offer(app, items[i].substring(0, 24), elapsed[i], daily[i]);
        }

        private synchronized void offer(Context app, String id, long elapsed, long daily) {
            Long next = history.get(id);
            if ((next != null && next > SystemClock.elapsedRealtime()) || pending.size() >= FIFO_SIZE || !pending.add(id)) return;
            try { deliveries.execute(() -> deliver(app, id, elapsed, daily)); }
            catch (RejectedExecutionException | SecurityException ignored) { pending.remove(id); }
        }

        private void deliver(Context app, String id, long elapsed, long daily) {
            boolean ok = false;
            try {
                Bundle data = new Bundle(); data.putString("runId", id); data.putLong("elapsedMs", elapsed); data.putLong("dailyTotal", daily);
                ContentResolver resolver = app.getContentResolver();
                Uri dest = Uri.parse("content://io.eta.quarkfarm.autodone");
                Bundle reply;
                try {
                    reply = resolver.call(dest, "finish", kind, data);
                } catch (SecurityException inaccessible) {
                    reply = null;
                } catch (IllegalArgumentException ambiguous) {
                    if (!providerUnavailable(resolver, dest)) throw ambiguous;
                    reply = null;
                }
                // A non-null business reply is final for this attempt, including permission denial / pending.
                ok = reply != null ? acknowledged(reply) : finishViaRelay(app, kind, id, elapsed, daily);
            } catch (ReflectiveOperationException | RemoteException | RuntimeException | LinkageError ignored) {
                // No ACK: retry only on a later eligible heartbeat, never on the UI thread.
            } finally {
                synchronized (this) {
                    history.put(id, ok ? Long.MAX_VALUE : SystemClock.elapsedRealtime() + 10000L);
                    if (history.size() > 128) history.remove(history.keySet().iterator().next());
                    pending.remove(id);
                }
            }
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
        @Override public void onReceive(Context context, Intent intent) {
            try { if (getResultCode() == -1) extras = getResultExtras(false); }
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
        app.sendOrderedBroadcast(intent, null, finalReceiver, null, 0, null, null);
        try { if (!finalReceiver.ready.await(2, TimeUnit.SECONDS)) return false; }
        catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); return false; }
        Bundle extras = finalReceiver.extras;
        if (extras == null) return false;
        extras.setClassLoader(null);
        Object value = Bundle.class.getMethod("getBinder", String.class).invoke(extras, "endpoint");
        if (!(value instanceof IBinder)) return false;
        IBinder endpoint = (IBinder) value;
        if (!FINISH_DESCRIPTOR.equals(endpoint.getInterfaceDescriptor())) return false;
        return relayCall(endpoint, RELAY_PING, null, null, 0L, 0L) && relayCall(endpoint, RELAY_FINISH, kind, id, elapsed, daily);
    }

    private static final int RELAY_PING = 1, RELAY_FINISH = 2;
    private static boolean relayCall(IBinder endpoint, int code, String kind, String id, long elapsed, long daily) throws RemoteException {
        Parcel data = Parcel.obtain(), reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(FINISH_DESCRIPTOR);
            if (code == RELAY_FINISH) { data.writeString(kind); data.writeString(id); data.writeLong(elapsed); data.writeLong(daily); }
            if (!endpoint.transact(code, data, reply, 0) || reply.hasFileDescriptors() || reply.dataAvail() < Integer.BYTES) return false;
            reply.readException();
            if (code == RELAY_PING && (reply.dataAvail() != 2 * Integer.BYTES || reply.readInt() != 1)) return false;
            return reply.dataAvail() == Integer.BYTES && reply.readInt() == 1;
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

        private boolean foreground(View view) {
            return view.getWindowVisibility() == View.VISIBLE && view.isShown() && view.hasWindowFocus();
        }

        private void readDone(View view) throws ReflectiveOperationException {
            long now = SystemClock.elapsedRealtime();
            if (!foreground(view) || (reading && now - readAt < READ_TIMEOUT_MS)) return;
            reading = true; readAt = now;
            final int request = ++ticket;
            eval.invoke(view, finish.reader, (ValueCallback<String>) value -> {
                if (closed || request != ticket) return;
                reading = false;
                if (value == null || value.length() < 28 || value.length() > MAX_FIFO_CHARS + 2) return;
                View live = ref.get();
                if (live == null) return;
                try {
                    if (current(live) && foreground(live)) finish.accept(live, value);
                } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { }
            });
        }

        @Override public void run() {
            View view = ref.get();
            if (view == null || closed) return;
            try {
                if (!current(view)) { stop(view); return; }
                readDone(view);
            } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { reading = false; }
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
