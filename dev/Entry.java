package io.eta.quarkfarm;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.webkit.ValueCallback;
import io.github.libxposed.api.XposedModule;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipFile;

public final class Entry extends XposedModule {
    private static final String PKG = "com.quark.browser", TAG = "QuarkFarmPilot";
    private String process;
    private boolean installed, readyLogged;
    private volatile int autoReturnMs;
    private volatile Context appContext;
    private volatile boolean partnerTried;
    private volatile boolean selfLaunch;
    private volatile long selfLaunchAt;
    private volatile String lastLaunchKey;
    private volatile long lastLaunchAt;
    private volatile long lastAnyLaunchAt;
    private volatile boolean lastKeepScreenOn;
    private static final long LAUNCH_DUP_MS = 60000L;
    private static final long LAUNCH_COOLDOWN_MS = 6000L;
    private static volatile Context LOG_CONTEXT;
    private static final String LOG_FILE = "qfp_log.txt";
    private static final java.util.ArrayDeque<String> EARLY_LOGS = new java.util.ArrayDeque<>();
    // 日志按天清理：跨天首个写入直接清空旧文件；单日超过上限只保留最近一段
    private static final long LOG_MAX_BYTES = 8L * 1024 * 1024;
    private static final long LOG_TRIM_BYTES = 4L * 1024 * 1024;
    private static final Object LOG_LOCK = new Object();
    // 注入是幂等的：同一页面每次 onPageFinished 都会重跑一遍，但只有状态真正变化时才值得记一行，
    // 否则农场 00:19–00:20 的 14 次注入光 log path / inject / inject result 就写出大半份日志。
    private static String lastLogPath;
    private static String lastInjectKey;
    private static String lastInjectResult;
    // diag 探针去重：同一页面同一组取值只写一次，避免每次注入都追加一行完全相同的文本。
    private static final java.util.Set<String> DIAG_SEEN = java.util.Collections.newSetFromMap(
            new java.util.concurrent.ConcurrentHashMap<String, Boolean>());
    private static final int DIAG_SEEN_MAX = 16;
    private static final java.util.Set<String> MANURE_LOG_SEEN = new java.util.HashSet<>();
    private static String manureLogSeenDay;
    private static String logDayKey;
    private static long logBytes = -1L;
    private static final String COOKIE_FILE =
            "/storage/emulated/0/Android/media/com.quark.browser/qfp_cmcc.txt";
    private volatile View lastView;
    private long lastDoneArmAt;
    private volatile boolean bridgeInstalled;
    private static volatile boolean bridgeLogged;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final DoneTransport doneTransport = new DoneTransport();

    public static final class LogBridge {
        @android.webkit.JavascriptInterface
        public void log(String message) {
            fileLog("JS " + message);
        }
    }

// Completion ping only wakes the native collector; guarded top-frame receipt is still checked.
    public static final class DoneBridge {
        private final java.lang.ref.WeakReference<View> view;
        private final DoneTransport transport;
        DoneBridge(View view, DoneTransport transport) {
            this.view = new java.lang.ref.WeakReference<>(view); this.transport = transport;
        }
        @android.webkit.JavascriptInterface
        public void autoDone() {
            View live = view.get();
            if (live == null) { fileLog("[done] bridge ping without WebView"); return; }
            live.post(() -> fileLog("[done] bridge ping scan=" + transport.requestScan(live)));
        }
    }

    static void fileLog(String message) {
        String line = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US)
                .format(new java.util.Date()) + " " + message + "\n";
        synchronized (LOG_LOCK) {
            if (logFile() == null) {
                if (EARLY_LOGS.size() >= 256) EARLY_LOGS.removeFirst();
                EARLY_LOGS.addLast(line);
                return;
            }
            if (!EARLY_LOGS.isEmpty()) {
                StringBuilder pending = new StringBuilder();
                while (!EARLY_LOGS.isEmpty()) pending.append(EARLY_LOGS.removeFirst());
                writeLogLocked(pending.toString());
            }
            writeLogLocked(line);
        }
    }

    private static String logDayKey() {
        return new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
    }

    private static String dayKeyOf(long millis) {
        return new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date(millis));
    }

    // 只在日志真正要写的时候做日期判定：跨天→清空；同一天→继承已写大小
    private static void ensureLogLocked(java.io.File f) {
        String today = logDayKey();
        if (!f.exists()) {
            logDayKey = today;
            logBytes = 0L;
            return;
        }
        long len = f.length();
        if (today.equals(logDayKey) && logBytes >= 0L && logBytes == len) return;
        if (logDayKey == null || !today.equals(logDayKey)) {
            // 文件属于旧的一天（或首次进入本进程）→ 旧内容一律丢弃，只留当天
            if (!today.equals(dayKeyOf(f.lastModified()))) {
                truncateLocked(f);
                logDayKey = today;
                logBytes = 0L;
                // 新一天的日志从空开始，去重记忆也必须归零，否则当天第一行会被误当成重复吞掉。
                lastLogPath = null;
                lastInjectKey = null;
                lastInjectResult = null;
                DIAG_SEEN.clear();
                return;
            }
            logDayKey = today;
        }
        logBytes = len;
        if (logBytes > LOG_MAX_BYTES) trimLocked(f);
    }

    private static void truncateLocked(java.io.File f) {
        try {
            java.io.FileOutputStream out = new java.io.FileOutputStream(f, false);
            out.close();
        } catch (Throwable ignored) {
        }
        logBytes = 0L;
    }

    // 单日超限：保留尾部 LOG_TRIM_BYTES，按行对齐，前面加一行说明
    private static void trimLocked(java.io.File f) {
        try {
            long len = f.length();
            long keep = Math.min(LOG_TRIM_BYTES, len);
            if (keep <= 0) return;
            byte[] buf = new byte[(int) keep];
            java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "r");
            raf.seek(len - keep);
            raf.readFully(buf);
            raf.close();
            int start = 0;
            if (len > keep) {
                while (start < buf.length && buf[start] != '\n') start++;
                if (start < buf.length) start++;
            }
            String head = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US)
                    .format(new java.util.Date())
                    + " [日志] 当日日志超过 " + (LOG_MAX_BYTES / 1024 / 1024) + "MB，已裁剪旧内容，仅保留最近 "
                    + (LOG_TRIM_BYTES / 1024 / 1024) + "MB\n";
            java.io.FileOutputStream out = new java.io.FileOutputStream(f, false);
            out.write(head.getBytes("UTF-8"));
            out.write(buf, start, buf.length - start);
            out.close();
            logBytes = f.length();
        } catch (Throwable ignored) {
        }
    }

    private static java.io.File logFile() {
        Context context = LOG_CONTEXT;
        if (context != null) {
            try {
                java.io.File dir = context.getExternalFilesDir(null);
                if (dir != null && (dir.isDirectory() || dir.mkdirs())) return new java.io.File(dir, LOG_FILE);
            } catch (Throwable ignored) { }
            try { return new java.io.File(context.getFilesDir(), LOG_FILE); } catch (Throwable ignored) { }
        }
        return null;
    }

    private static void writeLog(String text) {
        if (text == null || text.isEmpty()) return;
        synchronized (LOG_LOCK) { writeLogLocked(text); }
    }

    private static void writeLogLocked(String text) {
        try {
            byte[] bytes = text.getBytes("UTF-8");
            java.io.File f = logFile();
            if (f == null) {
                Log.w(TAG, "log unavailable: application context not ready");
                return;
            }
            java.io.File parent = f.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                Log.w(TAG, "log directory unavailable: " + parent);
                return;
            }
            ensureLogLocked(f);
            java.io.FileOutputStream out = new java.io.FileOutputStream(f, true);
            out.write(bytes);
            out.close();
            logBytes += bytes.length;
            if (logBytes > LOG_MAX_BYTES) trimLocked(f);
        } catch (Throwable failure) {
            Log.w(TAG, "log write failed: " + failure.getClass().getSimpleName());
        }
    }

    @Override public void onModuleLoaded(ModuleLoadedParam p) {
        process = p.getProcessName();
        fileLog("module loaded in " + process);
    }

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
                View view = (View) c.getArg(0);
                if (view != null && matches((String) c.getArg(1))) {
                    String target = (String) c.getArg(1);
                    if (isWelfare(target)) {
                        fileLog("welfare page finished, inject in " + WELFARE_DELAY_MS + "ms");
                        // 福利中心是 CSR 页面，主容器与首屏数据都晚于 onPageFinished；
                        // 等 2 秒再注入，避免面板挂在空白页或被路由重渲染清掉。
                        view.postDelayed(() -> inject(view, eval, url), WELFARE_DELAY_MS);
                    } else {
                        inject(view, eval, url, target);
                        view.postDelayed(() -> inject(view, eval, url, target), 1000);
                    }
                }
                return result;
            });
            // Start passive response capture before the page finishes loading.
            try {
                hook(client.getDeclaredMethod("onPageStarted", web, String.class, android.graphics.Bitmap.class)).intercept(c -> {
                    View early = (View) c.getArg(0);
                    if (early != null && isWelfare((String) c.getArg(1))) {
                        fileLog("welfare page start " + ((String) c.getArg(1)).split("\\?")[0]);
                    }
                    if (early != null && matches((String) c.getArg(1))) {
                        // 页面 JS 上下文建立前注册，Chromium/X5 才会把接口注入新上下文
                        addLogBridge(early, "Qfp");
                        addDoneBridge(early, "QfpDone", doneTransport);
                    }
                    Object result = c.proceed();
                    View view = (View) c.getArg(0);
                    String target = (String) c.getArg(1);
                    if (view != null && matches(target) && !isWelfare(target)) {
                        if (isManure(target)) inject(view, eval, url, target);
                        else inject(view, eval, url);
                    }
                    return result;
                });
            } catch (Exception | LinkageError e) {
                log(Log.WARN, TAG, "early capture unavailable: " + e.getClass().getSimpleName());
            }
            fileLog("hooks installing");
            try {
                hook(android.app.Dialog.class.getDeclaredMethod("show")).intercept(c -> {
                    Object out = c.proceed();
                    try {
                        final android.app.Dialog dialog = (android.app.Dialog) c.getThisObject();
                        fileLog("dialog shown: " + dialog.getClass().getName());
                        android.view.View decor = dialog.getWindow() == null ? null
                                : dialog.getWindow().getDecorView();
                        if (decor != null) {
                            // 只记录，不再自动点击：曾误触下载弹窗，改为人工确认。
                            decor.postDelayed(() -> logDialogTexts(dialog), 250);
                        }
                    } catch (Throwable ignored) {
                    }
                    return out;
                });
                fileLog("dialog hook installed");
            } catch (Throwable t) {
                fileLog("dialog hook failed: " + t.getClass().getSimpleName());
            }
            hook(android.content.ContextWrapper.class.getDeclaredMethod("startActivity", Intent.class)).intercept(c -> {
                Object result = c.proceed();
                Intent intent = (Intent) c.getArg(0);
                if (intent != null && intent.getData() != null) {
                    String raw = intent.getDataString();
                    if (isExternalDeepLink(raw)) {
                        if (selfLaunch && System.currentTimeMillis() - selfLaunchAt < 3000L) {
                            return result;
                        }
                        fileLog("deep link via ContextWrapper len=" + raw.length());
                        handleDeepLink(raw, false);
                    }
                }
                return result;
            });
            hook(android.app.Activity.class.getDeclaredMethod("startActivity", Intent.class)).intercept(c -> {
                Object result = c.proceed();
                Intent intent = (Intent) c.getArg(0);
                if (intent != null && intent.getData() != null) {
                    String raw = intent.getDataString();
                    if (isExternalDeepLink(raw)) {
                        if (selfLaunch && System.currentTimeMillis() - selfLaunchAt < 3000L) {
                            return result;
                        }
                        int len = 0;
                        int at = raw.indexOf("wbToken=");
                        if (at >= 0) {
                            int end = raw.indexOf('&', at);
                            len = (end < 0 ? raw.length() : end) - at - 8;
                        }
                        log(Log.INFO, TAG, "deep link external toLen=" + len + " autoMs=" + autoReturnMs);
                        fileLog("deep link via Activity toLen=" + len + " autoMs=" + autoReturnMs);
                        handleDeepLink(raw, false);
                    }
                }
                return result;
            });
            try {
                java.lang.reflect.Method override = null;
                String usedSignature = null;
                try {
                    override = client.getMethod("shouldOverrideUrlLoading", web, String.class);
                    usedSignature = "String";
                } catch (NoSuchMethodException ignored) {
                }
                if (override == null) {
                    try {
                        Class<?> request = Class.forName("android.webkit.WebResourceRequest");
                        override = client.getMethod("shouldOverrideUrlLoading", web, request);
                        usedSignature = "WebResourceRequest";
                    } catch (NoSuchMethodException | ClassNotFoundException ignored) {
                    }
                }
                if (override == null) {
                    Class<?> base = Class.forName("com.uc.webview.export.WebViewClient", false, cl);
                    try {
                        override = base.getDeclaredMethod("shouldOverrideUrlLoading", web, String.class);
                        usedSignature = "base/String";
                    } catch (NoSuchMethodException ignored) {
                    }
                }
                if (override == null) {
                    throw new NoSuchMethodException("no shouldOverrideUrlLoading variant");
                }
                final String signature = usedSignature;
                fileLog("sentinel hooking " + signature);
                hook(override).intercept(c -> {
                    Object arg = c.getArg(1);
                    String target = null;
                    if (arg instanceof String) {
                        target = (String) arg;
                    } else if (arg != null) {
                        try {
                            Object urlObj = arg.getClass().getMethod("getUrl").invoke(arg);
                            target = urlObj == null ? null : urlObj.toString();
                        } catch (Throwable ignored) {
                        }
                    }
                    if (target != null && target.startsWith("https://qfp.local/go?d=")) {
                        String raw = Uri.decode(target.substring("https://qfp.local/go?d=".length()));
                        if (isExternalDeepLink(raw)) {
                            fileLog("sentinel jump len=" + raw.length());
                            handleDeepLink(raw, true);
                        } else {
                            fileLog("sentinel rejected scheme");
                        }
                        return true;
                    }
                    return c.proceed();
                });
                fileLog("sentinel hook installed " + signature);
            } catch (Throwable t) {
                fileLog("sentinel hook failed: " + t.getClass().getSimpleName());
            }
            installed = true;
            log(Log.INFO, TAG, "farm WebView hook installed");
            fileLog("farm WebView hook installed");
        } catch (Exception | LinkageError e) {
            log(Log.WARN, TAG, "farm hook unavailable: " + e.getClass().getSimpleName());
        }
    }

    private static final String[] JUMP_HINTS = {"跳转", "打开", "离开", "外部应用", "中国移动"};
    private static final String[] CONFIRM_WORDS = {"确定", "确认", "继续", "打开", "允许", "是"};

    private static void collectTexts(android.view.View view, java.util.List<String> out,
                                     java.util.List<android.view.View> clickable, int depth) {
        if (view == null || depth > 24) {
            return;
        }
        if (view instanceof android.widget.TextView) {
            CharSequence text = ((android.widget.TextView) view).getText();
            if (text != null && text.length() > 0) {
                out.add(text.toString());
            }
            if (view.isClickable()) {
                clickable.add(view);
            }
        }
        if (view instanceof android.view.ViewGroup) {
            android.view.ViewGroup group = (android.view.ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                collectTexts(group.getChildAt(i), out, clickable, depth + 1);
            }
        }
    }

    private void logDialogTexts(android.app.Dialog dialog) {
        try {
            android.view.View decor = dialog.getWindow() == null ? null : dialog.getWindow().getDecorView();
            if (decor == null) {
                return;
            }
            java.util.ArrayList<String> texts = new java.util.ArrayList<>();
            java.util.ArrayList<android.view.View> clickable = new java.util.ArrayList<>();
            collectTexts(decor, texts, clickable, 0);
            StringBuilder all = new StringBuilder();
            for (String t : texts) {
                all.append(t).append('|');
            }
            String joined = all.toString();
            fileLog("dialog texts(" + texts.size() + "): "
                    + (joined.length() > 200 ? joined.substring(0, 200) : joined));
        } catch (Throwable t) {
            fileLog("dialog read error: " + t.getClass().getSimpleName());
        }
    }

    private static boolean isExternalDeepLink(String raw) {
        // 0.1.30: 不再只放行 com.greenpoint；任何带 "://" 的非 http(s) scheme 都按外部深链处理。
        if (raw == null) return false;
        String lower = raw.toLowerCase(java.util.Locale.US);
        if (lower.startsWith("http://") || lower.startsWith("https://")) return false;
        int at = lower.indexOf("://");
        return at > 0 && at + 3 < lower.length();
    }

    private void launchDeepLink(String raw) {
        if (raw == null || raw.isEmpty()) {
            fileLog("launch skipped: empty");
            return;
        }
        long now = System.currentTimeMillis();
        String key = Integer.toHexString(raw.hashCode()) + ":" + raw.length();
        if (key.equals(lastLaunchKey) && now - lastLaunchAt < LAUNCH_DUP_MS) {
            fileLog("launch suppressed dup " + (now - lastLaunchAt) + "ms");
            return;
        }
        if (now - lastAnyLaunchAt < LAUNCH_COOLDOWN_MS) {
            fileLog("launch suppressed cooldown " + (now - lastAnyLaunchAt) + "ms");
            return;
        }
        lastLaunchKey = key;
        lastLaunchAt = now;
        lastAnyLaunchAt = now;
        selfLaunch = true;
        selfLaunchAt = now;
        try {
            Context ctx = appContext;
            if (ctx == null) {
                fileLog("launch skipped: no context");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(raw));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            fileLog("launchDeepLink fired");
            scheduleReturn();
        } catch (Throwable t) {
            fileLog("launchDeepLink failed: " + t.getClass().getSimpleName());
        }
    }

    private void handleDeepLink(String raw, boolean allowLaunch) {
        if (allowLaunch) {
            launchDeepLink(raw);
        }
        if (partnerTried) {
            return;
        }
        int at = raw.indexOf("wbToken");
        if (at < 0) {
            fileLog("deep link has no wbToken param");
            return;
        }
        int valueStart = at + 7;
        if (raw.startsWith("%3D", valueStart)) {
            valueStart += 3;
        } else if (raw.startsWith("%3d", valueStart)) {
            valueStart += 3;
        } else if (raw.charAt(valueStart) == '=') {
            valueStart += 1;
        } else {
            fileLog("wbToken without separator at " + at);
            return;
        }
        int end = valueStart;
        while (end < raw.length() && raw.charAt(end) != '&' && !raw.startsWith("%26", end)) {
            end++;
        }
        String token = Uri.decode(raw.substring(valueStart, end));
        if (token.isEmpty() || token.length() > 2000) {
            fileLog("token rejected len=" + token.length());
            return;
        }
        String referer = "https://wx.10086.cn/";
        int uAt = raw.indexOf("url=");
        if (uAt < 0) {
            uAt = raw.indexOf("url%3D");
            if (uAt >= 0) {
                uAt += 6;
            }
        } else {
            uAt += 4;
        }
        if (uAt >= 0) {
            int uEnd = uAt;
            while (uEnd < raw.length() && raw.charAt(uEnd) != '&' && !raw.startsWith("%26", uEnd)) {
                uEnd++;
            }
            String candidate = Uri.decode(raw.substring(uAt, uEnd));
            if (candidate.startsWith("https://wx.10086.cn/") || candidate.startsWith("http://wx.10086.cn/")) {
                referer = candidate;
            }
        }
        partnerTried = true;
        fileLog("token captured len=" + token.length() + " refererLen=" + referer.length());
        if (new java.io.File("/storage/emulated/0/Android/media/com.quark.browser/qfp_partner.on").exists()) {
            runPartnerTask(token, referer);
        } else {
            fileLog("partner skipped (switch off)");
        }
    }

    private void runPartnerTask(final String token, final String referer) {
        new Thread(() -> {
            try {
                String cookie = new String(readFile(COOKIE_FILE), StandardCharsets.UTF_8).trim();
                if (cookie.isEmpty()) {
                    log(Log.WARN, TAG, "partner: cookie snapshot empty");
                    fileLog("partner: cookie snapshot empty");
                    return;
                }
                HttpURLConnection conn = (HttpURLConnection) new URL(
                        "https://wx.10086.cn/qwhdhub/api/mark/markRouter/doPartnerTask").openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json;charset=UTF-8");
                conn.setRequestProperty("Cookie", cookie);
                conn.setRequestProperty("Origin", "https://wx.10086.cn");
                String ref = referer;
                if (!ref.contains("wbToken=")) {
                    ref = "https://wx.10086.cn/qwhdhub/qwhdmark/1021122301?channelId=P00000122077"
                            + "&pageResource=kuakebrowser&wbToken=" + Uri.encode(token);
                }
                conn.setRequestProperty("Referer", ref);
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Login-Check", "1");
                conn.setRequestProperty("x-requested-with", "XMLHttpRequest");
                conn.setRequestProperty("User-Agent",
                        "Mozilla/5.0 (Linux; Android 13; 22041216C Build/TKQ1.220829.002; wv) "
                        + "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/121.0.0.0 "
                        + "Mobile Safari/537.36 MQQBrowser/6.2 TBS/048437 leadeon/12.5.6/CMCCIT");
                String body = "{\"partner\":\"kuakebrowser\",\"token\":\""
                        + token.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
                int code = conn.getResponseCode();
                String resp = new String(readFile(conn.getInputStream()), StandardCharsets.UTF_8);
                String brief = resp.length() > 320 ? resp.substring(0, 320) : resp;
                log(Log.INFO, TAG, "partner: HTTP " + code + " body=" + brief.replaceAll("\\s+", " "));
                fileLog("partner HTTP " + code + " " + brief.replaceAll("\\s+", " "));
                conn.disconnect();
            } catch (Throwable t) {
                log(Log.WARN, TAG, "partner failed: " + t);
                fileLog("partner failed " + t);
            }
        }, "qfp-partner").start();
    }

    private static byte[] readFile(String path) throws Exception {
        try (FileInputStream in = new FileInputStream(path)) {
            return readFile(in);
        }
    }

    private static byte[] readFile(java.io.InputStream in) throws Exception {
        java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int n;
        while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
        return buf.toByteArray();
    }

    private void scheduleReturn() {
        final int delay = autoReturnMs;
        if (delay <= 0) {
            return;
        }
        handler.postDelayed(() -> {
            try {
                Context app = appContext;
                if (app == null) {
                    log(Log.WARN, TAG, "auto-return has no context");
                    return;
                }
                Intent back = app.getPackageManager().getLaunchIntentForPackage(PKG);
                if (back == null) {
                    log(Log.WARN, TAG, "auto-return target unresolved");
                    return;
                }
                back.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                app.startActivity(back);
                log(Log.INFO, TAG, "auto-return fired after " + delay + "ms");
                fileLog("auto-return fired " + delay);
            } catch (Throwable t) {
                log(Log.WARN, TAG, "auto-return failed: " + t.getClass().getSimpleName());
            }
        }, delay);
    }

    private void startHashPoller(final View view, final Method url, final Method eval) {
        if (view == null) {
            return;
        }
        lastView = view;
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                long armNow = android.os.SystemClock.elapsedRealtime();
                if (armNow - lastDoneArmAt >= 5000L) {
                    lastDoneArmAt = armNow;
                    try { doneTransport.observe(view, eval, url); } catch (RuntimeException | LinkageError ignored) { }
                }
                try {
                    String current = (String) url.invoke(view);
                    if (current != null) {
                        int at = current.indexOf("qfp-auto=");
                        if (at >= 0) {
                            int end = current.indexOf('&', at);
                            String value = current.substring(at + 9, end < 0 ? Math.min(current.length(), at + 15) : end);
                            int parsed = Integer.parseInt(value.replaceAll("[^0-9]", ""));
                            if (parsed != autoReturnMs) {
                                autoReturnMs = Math.min(Math.max(parsed, 0), 60000);
                                log(Log.INFO, TAG, "auto-return set to " + autoReturnMs + "ms");
                            }
                        }
                        int kAt = current.indexOf("qfp-keep=");
                        if (kAt >= 0) {
                            int kEnd = current.indexOf('&', kAt);
                            String kValue = current.substring(kAt + 9,
                                    kEnd < 0 ? Math.min(current.length(), kAt + 10) : kEnd);
                            boolean keep = kValue.startsWith("1");
                            if (keep != lastKeepScreenOn) {
                                lastKeepScreenOn = keep;
                                try { view.setKeepScreenOn(keep); } catch (Throwable ignored) {
                                }
                                log(Log.INFO, TAG, "keep-screen-on " + keep);
                                fileLog("keep-screen-on " + keep);
                            }
                        }
                    }
                } catch (Throwable ignored) {
                }
                pollLog(view, eval);
                handler.postDelayed(this, 1500);
            }
        }, 1500);
    }

    private volatile int jsLogSeq = 0;

    // X5 的 addJavascriptInterface 对这个页面不生效（实测 window.Qfp 恒为 undefined），
    // 所以 JS 侧把日志写进 localStorage，这里定时 eval 拉回来增量落盘。
    private void pollLog(View view, Method eval) {
        try {
            eval.invoke(view,
                    "(function(){try{return encodeURIComponent(localStorage.getItem('qfp_log_v1')||'');}"
                            + "catch(e){return '';}})()",
                    (ValueCallback<String>) value -> {
                        try {
                            if (value == null) return;
                            String raw = value;
                            if (raw.length() < 2 || raw.charAt(0) != '"') return;
                            String payload = android.net.Uri.decode(raw.substring(1, raw.length() - 1));
                            if (payload.isEmpty()) return;
                            int max = -1;
                            StringBuilder out = new StringBuilder();
                            for (String line : payload.split("\n")) {
                                int bar = line.indexOf('|');
                                if (bar <= 0) continue;
                                int seq;
                                try { seq = Integer.parseInt(line.substring(0, bar).trim()); }
                                catch (Exception e) { continue; }
                                if (seq <= jsLogSeq) continue;
                                if (seq > max) max = seq;
                                out.append(line.substring(bar + 1)).append('\n');
                            }
                            if (max < 0) return;
                            jsLogSeq = max;
                            if (out.length() > 0) appendLog(out.toString());
                        } catch (Throwable ignored) {
                        }
                    });
        } catch (Throwable ignored) {
        }
    }

    private static void appendLog(String block) {
        try {
            String ts = new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US)
                    .format(new java.util.Date());
            StringBuilder sb = new StringBuilder();
            for (String line : block.split("\n")) {
                if (line.isEmpty()) continue;
                if (line.startsWith("[manure-v2]") && !rememberManureLog(line)) continue;
                sb.append(ts).append(" JS ").append(line).append('\n');
            }
            if (sb.length() == 0) return;
            writeLog(sb.toString());
        } catch (Throwable ignored) {
        }
    }

    private static boolean rememberManureLog(String line) {
        synchronized (MANURE_LOG_SEEN) {
            String today = logDayKey();
            if (!today.equals(manureLogSeenDay)) {
                MANURE_LOG_SEEN.clear();
                manureLogSeenDay = today;
                java.io.File file = logFile();
                if (file != null && file.isFile() && today.equals(dayKeyOf(file.lastModified()))) {
                    try (java.io.BufferedReader reader = new java.io.BufferedReader(
                            new java.io.InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
                        String old;
                        while ((old = reader.readLine()) != null) {
                            int at = old.indexOf(" JS ");
                            if (at >= 0) {
                                String message = old.substring(at + 4);
                                if (message.startsWith("[manure-v2]")) MANURE_LOG_SEEN.add(message);
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }
            return MANURE_LOG_SEEN.add(line);
        }
    }

    private void inject(View view, Method eval, Method url) {
        inject(view, eval, url, null);
    }

    private void inject(View view, Method eval, Method url, String observedUrl) {
        try {
            String current = observedUrl == null ? (String) url.invoke(view) : observedUrl;
            if (view.getWindowToken() == null || !matches(current)) return;
            String asset = assetFor(current);
            String script = loadScript(asset);
            if (appContext == null) {
                Context ctx = view.getContext();
                appContext = ctx == null ? null : ctx.getApplicationContext();
            }
            if (appContext != null) {
                LOG_CONTEXT = appContext;
                String path = String.valueOf(logFile());
                if (path != null && path.equals(lastLogPath)) {
                    // 路径固定，一次运行写一遍就够；重复写只会淹没真正的事件行。
                } else {
                    lastLogPath = path;
                    fileLog("log path=" + path);
                }
            }
            String injectKey = asset + " url=" + (current == null ? "null" : current.split("\\?")[0]);
            if (!injectKey.equals(lastInjectKey)) {
                lastInjectKey = injectKey;
                fileLog("inject " + injectKey);
            }
            if (lastView != view) {
                startHashPoller(view, url, eval);
            }
            addLogBridge(view, "Qfp");
            addDoneBridge(view, "QfpDone", doneTransport);
            eval.invoke(view, script, (ValueCallback<String>) value -> {
                if (isWelfare(current) || isManure(current) || isFarm(current)) {
                    // 重复注入的返回值几乎都是 QFP_READY / WFP_REUSED；只有首见或状态变化才记，
                    // 但页面切换（farm→welfare 等）时必须各自留痕，靠 injectKey 区分页面。
                    String result = String.valueOf(value);
                    String resultKey = injectKey + " => " + result;
                    if (!resultKey.equals(lastInjectResult)) {
                        lastInjectResult = resultKey;
                        fileLog("inject result " + result);
                    }
                }
                // Reused welfare documents keep their existing state logger; do not multiply pollers.
                if (isWelfare(current) && "\"WFP_READY\"".equals(value)) startWelfarePoller(view, eval, url);
                if (!readyLogged && "\"QFP_READY\"".equals(value)) {
                    readyLogged = true;
                    log(Log.INFO, TAG, "farm panel ready");
                }
            });
            // Completion collection is independent of the original hooks, log and task pollers.
            try { doneTransport.observe(view, eval, url); }
            catch (RuntimeException | LinkageError ignored) { }
            view.postDelayed(() -> {
                try {
                    eval.invoke(view, "(function(){try{return 'qfp=' + (typeof window.Qfp)"
                            + " + ',log=' + (window.Qfp && typeof window.Qfp.log)"
                            + " + ',panel=' + (!!document.getElementById('eta-quark-farm-pilot'))"
                            + " + ',active=' + (!!window.__QFP_ACTIVE__)"
                            + " + ',bridge=' + (typeof window.ucapi);}catch(e){return 'diag_err';}})()",
                            (ValueCallback<String>) v -> {
                                // diag 探针原本每次注入都写一行，农场页十几次注入就是十几行完全相同的文本。
                                // 它的用途是判断 runtime 是否复用、桥是否还在，只有取值变化才有信息量。
                                String diag = String.valueOf(v);
                                String diagKey = injectKey + " => " + diag;
                                if (DIAG_SEEN.add(diagKey)) {
                                    fileLog("diag " + diag);
                                    if (DIAG_SEEN.size() > DIAG_SEEN_MAX) DIAG_SEEN.clear();
                                }
                            });
                } catch (Throwable ignored) {
                }
            }, 2000);
        } catch (Exception e) {
            log(Log.WARN, TAG, "farm panel not injected: " + e.getClass().getSimpleName());
        }
    }

    // 福利中心页面的 Qfp 桥在部分 WebView 上下文不可用，改为每 5 秒回读一次 JS 状态写文件
    private void startWelfarePoller(View view, Method eval, Method url) {
        // The previous version stopped forever after 120 ticks (10 minutes), which is shorter than a real
        // full run (observed 14m55s). Past that point the page log vanished and the native DOM receipt
        // heartbeat stopped being re-armed, so a slow first run could silently lose its completion notice.
        // Lifecycle now follows the run state; the native heartbeat runs independently of this log poller.
        final boolean[] idle = {false};
        final Runnable[] task = new Runnable[1];
        final Runnable[] beat = new Runnable[1];
        task[0] = new Runnable() {
            @Override
            public void run() {
                try {
                    // Welfare page can outlive/recreate its JS runtime after the initial injection.
                    // Re-observe idempotently so the native DOM receipt poll remains alive without QfpDone.
                    try { doneTransport.observe(view, eval, url); }
                    catch (RuntimeException | LinkageError ignored) { }
                    String probe = "(function(){try{var w=window.__welfare;if(!w)return 'NO_WELFARE';"
                            + "var s=w.status||{};var r=w.report||{};"
                            + "return JSON.stringify({running:!!s.running,stop:r.stopReason||null,ok:r.ok,"
                            + "logs:(s.logs||[]).slice(-6),"
                            + "steps:(r.steps||[]).map(function(x){return x.name+':'+(x.ok?'OK':x.code);})});"
                            + "}catch(e){return 'ERR:'+e.message}})()";
                    eval.invoke(view, probe, (ValueCallback<String>) value -> {
                        if (value == null) return;
                        String text = String.valueOf(value);
                        if (text.contains("NO_WELFARE") || "null".equals(text) || "\"null\"".equals(text)) return;
                        // Track whether the page reports an idle state; an idle run must not keep us polling forever.
                        idle[0] = text.contains("\"running\":false");
                        fileLog("welfare " + text);
                    });
                } catch (Throwable ignored) {
                }
                // Idle pages stop the log poller, but the receipt heartbeat below keeps running.
                if (!idle[0] || view.getWindowToken() == null) view.postDelayed(task[0], 5000);
                else fileLog("welfare log poller idle; heartbeat continues");
            }
        };
        // Native receipt re-arm must not depend on the log poller's lifetime: a long run whose page goes
        // idle after the final home read still needs its receipt collected and delivered.
        beat[0] = new Runnable() {
            @Override
            public void run() {
                try { doneTransport.observe(view, eval, url); }
                catch (RuntimeException | LinkageError ignored) { }
                if (view.getWindowToken() != null) view.postDelayed(beat[0], 5000);
                else fileLog("welfare heartbeat stopped; view detached");
            }
        };
        view.postDelayed(task[0], 6000);
        view.postDelayed(beat[0], 11000);
    }

    // 夸克用 X5 内核 com.uc.webview.export.WebView，强转 android.webkit.WebView 会 CCE，
    // 之前被 catch 吞掉，导致 window.Qfp 从未注册、JS 日志全空转。这里按真实类反射注册。
    private static void addDoneBridge(View view, String name, DoneTransport transport) {
        try {
            Class<?> uc = Class.forName("com.uc.webview.export.WebView", false, view.getClass().getClassLoader());
            uc.getMethod("addJavascriptInterface", Object.class, String.class)
                    .invoke(view, new DoneBridge(view, transport), name);
        } catch (Throwable t) {
            fileLog("done bridge install failed: " + t.getClass().getSimpleName());
        }
    }

    private static void addLogBridge(View view, String name) {
        Object bridge = new LogBridge();
        try {
            Class<?> uc = Class.forName("com.uc.webview.export.WebView", false, view.getClass().getClassLoader());
            uc.getMethod("addJavascriptInterface", Object.class, String.class).invoke(view, bridge, name);
            if (!bridgeLogged) { bridgeLogged = true; fileLog("log bridge installed (uc webview)"); }
            return;
        } catch (Throwable t) {
            if (!bridgeLogged) { bridgeLogged = true; fileLog("log bridge uc failed: " + t.getClass().getSimpleName()); }
        }
        try {
            view.getClass().getMethod("addJavascriptInterface", Object.class, String.class)
                    .invoke(view, bridge, name);
            if (!bridgeLogged) { bridgeLogged = true; fileLog("log bridge installed (reflective)"); }
        } catch (Throwable t2) {
            if (!bridgeLogged) { bridgeLogged = true; fileLog("log bridge failed: " + t2.getClass().getSimpleName()); }
        }
    }

    private static final String FARM_PATH = "/apps/quark_baba_farm/routes/index";
    private static final String MANURE_PATH = "/apps/quark_baba_farm/routes/manure";
    private static final String WELFARE_PREFIX = "/apps/qk_rewards_center/";
    // 福利中心注入延迟：等 CSR 首屏渲染完成（0.1.185 起 4000ms -> 2000ms）
    private static final long WELFARE_DELAY_MS = 2000L;

    private static boolean isWelfare(String value) {
        if (value == null) return false;
        try {
            Uri uri = Uri.parse(value);
            String path = uri == null ? null : uri.getPath();
            return path != null && path.startsWith(WELFARE_PREFIX);
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean isManure(String value) {
        if (value == null) return false;
        try {
            Uri uri = Uri.parse(value);
            return uri != null && MANURE_PATH.equals(uri.getPath());
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean isFarm(String value) {
        if (value == null) return false;
        try {
            Uri uri = Uri.parse(value);
            return uri != null && FARM_PATH.equals(uri.getPath());
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean matches(String value) {
        if (value == null) return false;
        Uri uri = Uri.parse(value);
        String path = uri.getPath();
        return "https".equals(uri.getScheme()) && "b.quark.cn".equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && (FARM_PATH.equals(path) || MANURE_PATH.equals(path) ||
                (path != null && path.startsWith(WELFARE_PREFIX)));
    }

    // 按页面路径选择注入的脚本：农场用 farm.js，福利中心用 welfare.js
    private static String assetFor(String value) {
        try {
            Uri uri = Uri.parse(value);
            String path = uri == null ? null : uri.getPath();
            if (MANURE_PATH.equals(path)) return "assets/manure.js";
            return path != null && path.startsWith(WELFARE_PREFIX) ? "assets/welfare.js" : "assets/farm.js";
        } catch (Throwable t) {
            return "assets/farm.js";
        }
    }

    private String loadScript(String asset) throws Exception {
        try (ZipFile apk = new ZipFile(getModuleApplicationInfo().sourceDir);
             InputStream in = apk.getInputStream(apk.getEntry(asset));
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
