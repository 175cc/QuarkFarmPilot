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
import io.github.libxposed.api.XposedModule;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.lang.reflect.Method;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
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
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

public final class Entry extends XposedModule {
    private static final String PKG = "com.quark.browser", HOST = "b.quark.cn";
    private static final long WELFARE_DELAY_MS = 4000L, KEEP_INTERVAL_MS = 1500L;
    private static final int MAX_ASSET = 1024 * 1024;
    private static final int FIFO_SIZE = 8, MAX_FIFO_CHARS = FIFO_SIZE * (24 + 1 + 8) + FIFO_SIZE - 1;
    private static final String ITEM = "[0-9a-f]{24}:[0-9]{1,8}", FIFO = ITEM + "(?:," + ITEM + "){0,7}";
    private static final Pattern QUOTED_FIFO = Pattern.compile("\"" + FIFO + "\"");
    // No worker exists until a confirmed receipt arrives; the single worker retires when idle.
    private final ThreadPoolExecutor deliveries = new ThreadPoolExecutor(0, 1, 3L, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(2 * FIFO_SIZE), r -> {
                Thread t = new Thread(r, "QFP-finish"); t.setDaemon(true); return t;
            });
    private final FinishSlot farmFinish = new FinishSlot(Page.FARM, "farm", "eta-quark-farm-pilot", "QFP_READY");
    private final FinishSlot welfareFinish = new FinishSlot(Page.WELFARE, "welfare", "wfp-panel", "WFP_READY");
    private volatile String process;
    private boolean installed;
    private final Map<View, Session> sessions = Collections.synchronizedMap(new WeakHashMap<>());

    private enum Page {
        // Pin reviewed release bytes per slot. Empty = deliberately disabled, not a wildcard.
        FARM("/apps/quark_baba_farm/routes/index", "assets/farm.js", "8c99e0bfe6e49e16191bb9b00bd52d128dbadf41d29bb922d1ca566b74b36960"),
        MANURE("/apps/quark_baba_farm/routes/manure", "assets/manure.js", "3d980b539e2801a50406fc260f607b98907fe24dfdf8c5e2137bd0a6674e7d9e"),
        WELFARE("/apps/qk_rewards_center/routes/home", "assets/welfare.js", "e46c684fb2f183d68d5539d80a9b1fdd9bc07c6185442e48d601b75511d86f36");
        final String path, asset, sha256;
        Page(String path, String asset, String sha256) {
            this.path = path; this.asset = asset; this.sha256 = sha256;
        }
    }

    private static URI parse(String url) {
        if (url == null) return null;
        try { return URI.create(url); } catch (IllegalArgumentException e) { return null; }
    }

    private static Page pageFor(URI uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || !HOST.equalsIgnoreCase(uri.getHost())) return null;
        String a = uri.getRawAuthority();
        if (!HOST.equalsIgnoreCase(a) && !(HOST + ":443").equalsIgnoreCase(a)) return null;
        for (Page p : Page.values()) if (p.path.equals(uri.getRawPath())) return p;
        return null;
    }

    private static boolean wantsKeep(URI uri) {
        String f = uri.getRawFragment();
        if (f == null) return false;
        boolean on = false;
        for (String part : f.split("&")) {
            if (!part.startsWith("qfp-keep=")) continue;
            if (on || !"qfp-keep=1".equals(part)) return false;
            on = true;
        }
        return on;
    }

    @Override public void onModuleLoaded(ModuleLoadedParam p) { process = p.getProcessName(); }

    @Override public synchronized void onPackageReady(PackageReadyParam p) {
        if (installed || !PKG.equals(process) || !PKG.equals(p.getPackageName())) return;
        try {
            ClassLoader cl = p.getClassLoader();
            Class<?> web = Class.forName("com.uc.webview.export.WebView", false, cl);
            Class<?> client = Class.forName("com.ucpro.feature.webwindow.webview.WebViewClientImpl", false, cl);
            Method eval = web.getMethod("evaluateJavascript", String.class, ValueCallback.class);
            Method url = web.getMethod("getUrl");
            hook(client.getDeclaredMethod("onPageFinished", web, String.class)).intercept(c -> {
                Object result = c.proceed();
                try {
                    View view = (View) c.getArg(0);
                    if (view != null) finished(view, pageFor(parse((String) c.getArg(1))), eval, url);
                } catch (RuntimeException | LinkageError ignored) { }
                return result;
            });
            installed = true;
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { }
    }

    private void finished(View view, Page page, Method eval, Method url) {
        Session old = sessions.remove(view);
        if (old != null) old.stop(view);
        if (page == null || page.sha256.length() != 64 || view.getWindowToken() == null) return;
        Session s = new Session(view, page, eval, url);
        sessions.put(view, s);
        view.addOnAttachStateChangeListener(s);
        if (page == Page.WELFARE) {
            if (!view.postDelayed(s.render, WELFARE_DELAY_MS)) s.stop(view);
        } else {
            view.postDelayed(s.render, 1000L);
            s.render.run();
        }
    }

    // The renderer may navigate after getUrl() and before evaluation. Only the enum path
    // enters this source; the block preserves the packaged script's JS completion value.
    private static String guarded(Page p, String script) {
        String origin = "https://" + HOST;
        return "if (window === window.top && (function(){var base=location.href.split(/[?#]/,1)[0];"
                + "return base==='" + origin + p.path + "' || base==='" + origin + ":443" + p.path
                + "';})()) {\n" + script + "\n} else { null; }";
    }

    // Each slot has its own fixed DOM read, admission budget and (runId -> retry-at / ACK) history.
    // No URL, selector, method or destination is supplied by page content.
    private final class FinishSlot {
        final String kind, readyValue, reader;
        final Set<String> pending = new HashSet<>();
        final LinkedHashMap<String, Long> history = new LinkedHashMap<>(32, 0.75f, true);

        FinishSlot(Page page, String kind, String id, String ready) {
            this.kind = kind; readyValue = "\"" + ready + "\"";
            reader = guarded(page, "(function(){if(document.visibilityState!=='visible')return null;"
                    + "var n=document.getElementById('" + id + "');"
                    + "var s=n&&n.isConnected&&n.ownerDocument===document&&n.getAttribute('data-qfp-auto-done');"
                    + "return typeof s==='string'&&s.length<=" + MAX_FIFO_CHARS + "&&/^" + FIFO + "$/.test(s)?s:null;})()");
        }

        void accept(View v, String value) {
            // evaluateJavascript returns JSON, not a raw string. Valid ASCII needs no escaping.
            if (!QUOTED_FIFO.matcher(value).matches()) return;
            String[] items = value.substring(1, value.length() - 1).split(",");
            long[] elapsed = new long[items.length];
            for (int i = 0; i < items.length; i++) {
                elapsed[i] = Long.parseLong(items[i].substring(25));
                if (elapsed[i] > 86400000L) return; // Reject the whole malformed snapshot before dispatch.
            }
            Context app = v.getContext().getApplicationContext();
            if (app == null) return;
            for (int i = 0; i < items.length; i++) offer(app, items[i].substring(0, 24), elapsed[i]);
        }

        private synchronized void offer(Context app, String id, long elapsed) {
            Long next = history.get(id);
            if ((next != null && next > SystemClock.elapsedRealtime()) || pending.size() >= FIFO_SIZE || !pending.add(id)) return;
            try { deliveries.execute(() -> deliver(app, id, elapsed)); }
            catch (RejectedExecutionException | SecurityException ignored) { pending.remove(id); } // Retry from a later heartbeat.
        }

        private void deliver(Context app, String id, long elapsed) {
            boolean ok = false;
            try {
                Bundle data = new Bundle(); data.putString("runId", id); data.putLong("elapsedMs", elapsed);
                ContentResolver resolver = app.getContentResolver();
                Uri dest = Uri.parse("content://io.eta.quarkfarm.autodone");
                Bundle reply;
                try {
                    reply = resolver.call(dest, "finish", kind, data);
                } catch (SecurityException inaccessible) {
                    reply = null;
                } catch (IllegalArgumentException ambiguous) {
                    // Unknown authority and application exceptions can share this type. Verify reachability
                    // only on this error path, without matching localized text or issuing a second finish.
                    if (!providerUnavailable(resolver, dest)) throw ambiguous;
                    reply = null;
                }
                // Keep decoding OUTSIDE the access-error catch. Any non-null business reply is final for this attempt.
                ok = reply != null ? acknowledged(reply) : finishViaRelay(app, kind, id, elapsed);
            } catch (ReflectiveOperationException | RemoteException | RuntimeException | LinkageError ignored) {
                // No ACK: leave retry to a later eligible heartbeat.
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
        probe.release(); // old compile SDK; no business call on this handle
        return false;
    }

    private static boolean acknowledged(Bundle reply) {
        return reply != null && reply.getBoolean("ok") && reply.getBoolean("ack");
    }

    // One rendezvous per attempt. With a null scheduler this callback can run on the main thread.
    // It holds no View, runId or worker task, and never decodes extras, transacts, or marks delivery.
    private static final class RelayResult extends BroadcastReceiver {
        final CountDownLatch ready = new CountDownLatch(1);
        Bundle extras; // published by countDown; read only after successful await
        @Override public void onReceive(Context context, Intent intent) {
            try { if (getResultCode() == -1) extras = getResultExtras(false); }
            catch (RuntimeException | LinkageError ignored) { /* no endpoint */ }
            finally { ready.countDown(); }
        }
    }

    private static final String FINISH_DESCRIPTOR = "io.eta.quarkfarm.autodone.v1";
    private static boolean finishViaRelay(Context app, String kind, String id, long elapsed)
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
        return relayCall(endpoint, RELAY_PING, null, null, 0L) && relayCall(endpoint, RELAY_FINISH, kind, id, elapsed);
    }

    // CompletionEndpoint v1, synchronous: PING -> version, allowed; FINISH -> durable acknowledgement bit.
    private static final int RELAY_PING = 1, RELAY_FINISH = 2;
    private static boolean relayCall(IBinder endpoint, int code, String kind, String id, long elapsed) throws RemoteException {
        Parcel data = Parcel.obtain(), reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(FINISH_DESCRIPTOR);
            if (code == RELAY_FINISH) { data.writeString(kind); data.writeString(id); data.writeLong(elapsed); }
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
        final Runnable render = this::inject;
        String script;
        boolean closed, polling, ownsKeep, ready, reading;

        Session(View v, Page page, Method eval, Method url) {
            ref = new WeakReference<>(v); this.page = page; this.eval = eval; this.url = url;
            finish = page == Page.FARM ? farmFinish : page == Page.WELFARE ? welfareFinish : null;
        }

        private URI current(View v) throws ReflectiveOperationException {
            if (closed || v.getWindowToken() == null || sessions.get(v) != this) return null;
            URI live = parse((String) url.invoke(v));
            return pageFor(live) == page ? live : null;
        }

        void inject() {
            View v = ref.get();
            if (v == null || closed) return;
            try {
                if (current(v) == null) { stop(v); return; }
                if (script == null) {
                    String body = loadScript(page);
                    if (body == null) { stop(v); return; }
                    script = guarded(page, body);
                }
                if (current(v) == null) { stop(v); return; }
                eval.invoke(v, script, (ValueCallback<String>) value -> {
                    if ("\"QFP_READY\"".equals(value)) v.removeCallbacks(render);
                    if (finish != null && finish.readyValue.equals(value)) {
                        try { ready = current(v) != null; }
                        catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { }
                    }
                });
                if (!polling && !closed) run();
            } catch (Exception | LinkageError ignored) { stop(v); }
        }

        private boolean foreground(View v) {
            return v.getWindowVisibility() == View.VISIBLE && v.isShown() && v.hasWindowFocus();
        }

        // Called only by the existing keep heartbeat, after current(v). Never re-run an asset to get a receipt.
        private void readDone(View v) {
            if (!ready || reading) return;
            try {
                if (!foreground(v)) return;
                reading = true;
                eval.invoke(v, finish.reader, (ValueCallback<String>) value -> {
                    reading = false;
                    // Usually null/empty: do not re-query the WebView for a non-receipt.
                    if (value == null || value.length() < 28 || value.length() > MAX_FIFO_CHARS + 2) return;
                    try {
                        if (current(v) != null && foreground(v)) finish.accept(v, value);
                    } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { }
                });
            } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) { reading = false; }
        }

        @Override public void run() {
            View v = ref.get();
            if (v == null || closed) return;
            try {
                URI live = current(v);
                if (live == null) { stop(v); return; }
                if (wantsKeep(live)) {
                    if (!v.getKeepScreenOn()) { v.setKeepScreenOn(true); ownsKeep = true; }
                } else if (ownsKeep) { v.setKeepScreenOn(false); ownsKeep = false; }
                if (polling) readDone(v); // The immediate initial pass still only sets keep-on.
                polling = true;
                if (!v.postDelayed(this, KEEP_INTERVAL_MS)) stop(v);
            } catch (Exception | LinkageError ignored) { stop(v); }
        }

        void stop(View v) {
            if (closed) return;
            closed = true;
            v.removeCallbacks(render);
            v.removeCallbacks(this);
            v.removeOnAttachStateChangeListener(this);
            sessions.remove(v, this);
            if (ownsKeep) { v.setKeepScreenOn(false); ownsKeep = false; }
            script = null;
        }

        @Override public void onViewDetachedFromWindow(View v) { stop(v); }
        @Override public void onViewAttachedToWindow(View v) { }
    }

    private String loadScript(Page page) throws Exception {
        try (ZipFile apk = new ZipFile(getModuleApplicationInfo().sourceDir)) {
            return readAsset(apk, page);
        }
    }

    // Trust only this slot's reviewed bytes inside the module APK, never path alone.
    private static String readAsset(ZipFile apk, Page page) throws Exception {
        if (page.sha256.length() != 64) return null;
        ZipEntry entry = apk.getEntry(page.asset);
        if (entry == null || entry.isDirectory() || entry.getSize() < 1 || entry.getSize() > MAX_ASSET) return null;
        try (InputStream in = apk.getInputStream(entry); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) {
                if (out.size() + n > MAX_ASSET) return null;
                out.write(buf, 0, n);
            }
            byte[] bytes = out.toByteArray();
            if (bytes.length != entry.getSize()) return null;
            StringBuilder hex = new StringBuilder(64);
            for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) {
                hex.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
            }
            return page.sha256.contentEquals(hex) ? new String(bytes, StandardCharsets.UTF_8) : null;
        }
    }
}
