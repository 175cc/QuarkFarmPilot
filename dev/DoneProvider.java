package io.eta.quarkfarm;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.ContentProvider;
import android.content.ContentProviderOperation;
import android.content.ContentProviderResult;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Parcel;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/** The module's own, call-only provider. No dependency on the browser, hooks or UI. */
public final class DoneProvider extends ContentProvider {
    private static final String MODULE = "io.eta.quarkfarm", QUARK = "com.quark.browser";
    private static final String CHANNEL = "qfp_auto_done_v1", FULL = "qfp.full", PROBE = "qfp.probe";
    private static final String RECEIPT = MODULE + ".receipt", PERMISSION = "android.permission.POST_NOTIFICATIONS";
    private static final long DAY = 86_400_000L, SKEW = 120_000L;
    // Default single provider process. Serialize the whole journal/notify/confirm transition, not just writes.
    private static final Object LOCK = new Object();
    // Independent from journal fsync / notification IPC; shared by call() and the manifest receiver.
    private static final Object VISIBILITY_LOCK = new Object();
    private static final String VISIBILITY_URI = "content://io.eta.quarkfarm.autodone/visibility";

    private static void debugFinish(String message) {
        try {
            Class<?> entry = Class.forName("io.eta.quarkfarm.Entry");
            entry.getDeclaredMethod("fileLog", String.class).invoke(null, "[done] provider " + message);
        } catch (Throwable ignored) { }
    }

    private enum HostVisibility {
        VISIBLE, NOT_VISIBLE, UNKNOWN;

        static HostVisibility read(Context c) {
            if (Build.VERSION.SDK_INT < 33) return UNKNOWN;
            try {
                Object answer = PackageManager.class.getMethod("canPackageQuery", String.class, String.class)
                        .invoke(c.getPackageManager(), QUARK, MODULE);
                if (Boolean.TRUE.equals(answer)) return VISIBLE;
                if (Boolean.FALSE.equals(answer)) return NOT_VISIBLE;
            } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
                // Missing method/package, visibility filtering or framework failure: no observation.
            }
            return UNKNOWN;
        }
        Bundle attach(Bundle b) {
            b.putBoolean("hostVisibilityKnown", this != UNKNOWN);
            b.putBoolean("hostCanQuery", this == VISIBLE);
            return b;
        }
    }

    // Entry points validate the module context and hold its Binder identity for this entire operation.
    private static Bundle prepareHost(Context c) {
        synchronized (VISIBILITY_LOCK) {
            HostVisibility before = HostVisibility.read(c);
            if (before == HostVisibility.VISIBLE) return before.attach(reply(true, "host_visible"));
            boolean grantReturned = true;
            try {
                c.grantUriPermission(QUARK, Uri.parse(VISIBILITY_URI), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (RuntimeException | LinkageError failure) {
                grantReturned = false;
            }
            // A void return, even without an exception, is not evidence of visibility. Never cache a grant.
            HostVisibility after = HostVisibility.read(c);
            if (!grantReturned) return after.attach(reply(false, "host_grant_failed"));
            if (after == HostVisibility.VISIBLE) return after.attach(reply(true, "host_visible"));
            return after.attach(reply(false, after == HostVisibility.UNKNOWN ? "host_visibility_unknown" : "host_not_visible"));
        }
    }

    /** Non-exported manifest component; no provider lookup or notification work during boot/update. */
    public static final class VisibilityReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent intent) {
            if (c == null || intent == null || Build.VERSION.SDK_INT < 24) return;
            String action = intent.getAction();
            if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
            long token = Binder.clearCallingIdentity();
            try {
                if (MODULE.equals(c.getPackageName())) prepareHost(c);
            } finally { Binder.restoreCallingIdentity(token); }
        }
    }

    /** Manifest: exported, no intent-filter, same process as the provider. Discovery is not authorization. */
    public static final class CompletionRelay extends BroadcastReceiver {
        private static final String ACTION = "io.eta.quarkfarm.action.AUTO_DONE_BIND";
        private static CompletionEndpoint endpoint;
        private static synchronized IBinder endpointFor(Context app) {
            if (endpoint == null || endpoint.app != app) endpoint = new CompletionEndpoint(app);
            return endpoint;
        }
        @Override public void onReceive(Context c, Intent intent) {
            if (intent == null || !isOrderedBroadcast() || !ACTION.equals(intent.getAction())) return;
            debugFinish("relay receiver entered ordered=true");
            ComponentName dest = intent.getComponent();
            if (dest == null || !MODULE.equals(dest.getPackageName()) || !CompletionRelay.class.getName().equals(dest.getClassName())) return;
            // Do not read any input extras, URI, sender claims or pre-existing ordered result.
            Bundle result = null;
            long identity = Binder.clearCallingIdentity();
            try {
                if (Build.VERSION.SDK_INT >= 24 && c != null && MODULE.equals(c.getPackageName())) {
                    Context app = c.getApplicationContext();
                    if (app != null && MODULE.equals(app.getPackageName())) {
                        Bundle fresh = new Bundle();
                        Bundle.class.getMethod("putBinder", String.class, IBinder.class).invoke(fresh, "endpoint", endpointFor(app));
                        result = fresh;
                    }
                }
            } catch (ReflectiveOperationException | RuntimeException | LinkageError failure) {
                // No endpoint: replace even a caller-seeded RESULT_OK with a clean failure.
            } finally { Binder.restoreCallingIdentity(identity); }
            setResult(result == null ? Activity.RESULT_CANCELED : Activity.RESULT_OK, null, result);
            debugFinish("relay receiver endpoint=" + (result != null));
        }
    }

    private static final class CompletionEndpoint extends Binder {
        private static final String DESCRIPTOR = "io.eta.quarkfarm.autodone.v1";
        private static final int PING = 1, FINISH = 2;
        private final Context app;
        CompletionEndpoint(Context app) { this.app = app; attachInterface(null, DESCRIPTOR); }

        @Override protected boolean onTransact(int code, Parcel data, Parcel reply, int flags) {
            if (reply == null || data == null || (flags & IBinder.FLAG_ONEWAY) != 0) return false;
            if (code == IBinder.INTERFACE_TRANSACTION) { // standard descriptor query only
                if (data.dataAvail() != 0) return false;
                reply.writeString(DESCRIPTOR); return true;
            }
            if (code != PING && code != FINISH) return false;
            final int uid = Binder.getCallingUid(); // current transaction, never the broadcast sender
            data.enforceInterface(DESCRIPTOR);
            if (code == PING && (data.dataAvail() != 0 || data.hasFileDescriptors()))
                throw new IllegalArgumentException("ping takes no arguments");
            int bit = 0;
            String outcome = "uid_denied";
            final long identity = Binder.clearCallingIdentity();
            try {
                // The original full-UID check runs as the module. Never call provider.call() as self.
                boolean allowed = hostOrSelf(app, uid);
                if (code == PING) bit = allowed ? 1 : 0;
                else if (allowed) {
                    Bundle result = finishParcel(data);
                    bit = result.getBoolean("ack") ? 1 : 0;
                    outcome = result.getString("code", "unknown");
                }
            } catch (IOException | ReflectiveOperationException | RuntimeException | LinkageError failure) {
                outcome = failure.getClass().getSimpleName();
            } finally { Binder.restoreCallingIdentity(identity); }
            reply.writeNoException();
            if (code == PING) reply.writeInt(1); // protocol version
            reply.writeInt(bit);
            if (code == FINISH) reply.writeString(outcome);
            return true;
        }
        private Bundle finishParcel(Parcel data) throws IOException, ReflectiveOperationException {
            // Bounded frame: flow + 24-hex runId + elapsedMs [+ dailyTotal].
            if (data.hasFileDescriptors() || data.dataAvail() > 92) return reply(false, "bad_frame");
            Flow flow = Flow.of(data.readString());
            String run = data.readString();
            if (data.dataAvail() != Long.BYTES && data.dataAvail() != 2 * Long.BYTES) return reply(false, "bad_frame_longs");
            long elapsed = data.readLong();
            int remaining = data.dataAvail();
            final long daily;
            if (remaining == Long.BYTES) daily = data.readLong();
            else if (remaining == 0) daily = -1; // Legacy frame without the optional daily total.
            else return reply(false, "bad_frame_tail_" + remaining);
            int tailBytes = data.dataAvail();
            if (tailBytes != 0) return reply(false, "bad_frame_tail_" + tailBytes);
            return finishChecked(app, flow, run, elapsed, daily);
        }
    }

    private enum Flow {
        FARM("farm", 17101, 17201, "芭芭农场任务已完成", "农场通知通道自检", "肥料"),
        WELFARE("welfare", 17102, 17202, "福利中心任务已完成", "福利通知通道自检", "金币");
        final String key, title, probeTitle, unit;
        final int id, probeId;
        Flow(String k, int i, int p, String t, String d, String u) { key=k; id=i; probeId=p; title=t; probeTitle=d; unit=u; }
        static Flow of(String arg) { return "farm".equals(arg) ? FARM : "welfare".equals(arg) ? WELFARE : null; }
    }

    @Override public boolean onCreate() { return true; }
    private static Bundle reply(boolean ok, String code) {
        Bundle b = new Bundle(); b.putBoolean("ok", ok); b.putBoolean("ack", false); b.putString("code", code); return b;
    }
    private static Bundle ack(String code) { Bundle b=reply(true, code); b.putBoolean("ack", true); return b; }
    private static boolean hostOrSelf(Context c, int uid) {
        if (uid == Process.myUid()) return true;
        if (uid == 0 || uid == 2000) return false; // diagnostic identities are not completion writers
        try { return c.getPackageManager().getApplicationInfo(QUARK, 0).uid == uid; }
        catch (PackageManager.NameNotFoundException | SecurityException e) { return false; }
    }
    @Override public Bundle call(String method, String arg, Bundle b) {
        final int uid = Binder.getCallingUid();
        final long identity = Binder.clearCallingIdentity();
        try {
            Context c = getContext();
            if (c == null || !MODULE.equals(c.getPackageName())) return reply(false, "wrong_context");
            boolean diagnostic = uid == 0 || uid == 2000;
            boolean finish = "finish".equals(method), status = "status".equals(method);
            boolean probe = "probe".equals(method), clear = "clearProbe".equals(method);
            boolean prepare = "prepareHost".equals(method);
            if (!finish && !status && !probe && !clear && !prepare) return reply(false, "unsupported");
            boolean allowed;
            if (prepare) allowed = diagnostic || uid == Process.myUid();
            else if (probe || clear) allowed = diagnostic;
            else allowed = (status && diagnostic) || hostOrSelf(c, uid);
            if (!allowed) return reply(false, "denied");
            if (Build.VERSION.SDK_INT < 24) return reply(false, "unsupported_sdk"); // project minSdk = 24
            Flow flow = Flow.of(arg);
            String run = null; long elapsed = 0, daily = -1;
            try { // Authenticate first; never forward, stringify or log incoming objects.
                if (b != null) b.setClassLoader(null);
                if (finish) {
                    // Exact key set: {runId, elapsedMs} or {runId, elapsedMs, dailyTotal}. Nothing else.
                    if (flow == null || b == null || b.hasFileDescriptors() ||
                            !b.containsKey("runId") || !b.containsKey("elapsedMs")) return reply(false, "bad_args");
                    boolean withDaily = b.containsKey("dailyTotal");
                    if (b.size() != (withDaily ? 3 : 2)) return reply(false, "bad_args");
                    Object r=b.get("runId"), e=b.get("elapsedMs"), d=b.get("dailyTotal");
                    if (!(r instanceof String) || !(e instanceof Long)) return reply(false, "bad_args");
                    if (withDaily && !(d instanceof Long)) return reply(false, "bad_args");
                    run=(String)r; elapsed=(Long)e; daily=withDaily ? (Long)d : -1;
                } else if (arg != null || (b != null && (!b.isEmpty() || b.hasFileDescriptors()))) return reply(false, "bad_args");
            } catch (RuntimeException malformed) { return reply(false, "bad_args"); }
            if (finish) return finishChecked(c, flow, run, elapsed, daily);
            if (prepare) return prepareHost(c);
            synchronized (LOCK) {
                if (status) return status(c);
                NotificationManager nm = (NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return reply(false, "manager_unavailable");
                if (clear) { cancelProbes(nm); return reply(true, "probe_cleared"); }
                Gate gate = new Gate(c, nm, true);
                return gate.enabled() ? probe(c, nm) : reply(false, gate.code());
            }
        } catch (IOException e) { return reply(false, "journal_error"); }
        catch (ReflectiveOperationException | RuntimeException e) { return reply(false, "framework_error"); }
        finally { Binder.restoreCallingIdentity(identity); }
    }

    // Both authenticated transports enter exactly the same timestamp/gate/journal transition.
    private static Bundle finishChecked(Context c, Flow flow, String run, long elapsed, long daily) throws IOException, ReflectiveOperationException {
        if (flow == null || !validId(run) || elapsed < 0 || elapsed > DAY || daily < -1 || daily > 0x38D7EA4C68000L)
            return reply(false, "bad_args");
        synchronized (LOCK) {
            if (!inWindow(start(run), elapsed, System.currentTimeMillis())) return reply(false, "out_of_window");
            NotificationManager nm = (NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return reply(false, "manager_unavailable");
            Gate gate = new Gate(c, nm, true);
            return gate.enabled() ? finish(c, nm, flow, run, elapsed, daily) : reply(false, gate.code());
        }
    }

    private static boolean validId(String s) {
        if (s == null || s.length() != 24) return false;
        for (int i=0; i<24; i++) { char x=s.charAt(i); if (!(x>='0' && x<='9') && !(x>='a' && x<='f')) return false; }
        return true;
    }
    private static long start(String s) { return Long.parseLong(s.substring(0,12), 16); }
    static boolean inWindow(long start, long elapsed, long now) { // validated: start fits 48 bits, elapsed <= DAY
        long end = start + elapsed; return now >= end-SKEW && now <= end+SKEW;
    }
    private static String duration(long ms, Flow flow, long daily) {
        long s = ms / 1000;
        String clock = String.format(Locale.US, "耗时：%02d:%02d:%02d", s/3600, s/60%60, s%60);
        return daily < 0 ? clock : clock + "，今日获得：" + daily + flow.unit;
    }

    private static Bundle status(Context c) {
        HostVisibility host = HostVisibility.read(c); // observe only; preserve the original notification gate/code
        try {
            NotificationManager nm = (NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
            return host.attach(nm == null ? reply(false, "manager_unavailable") : new Gate(c, nm, true).status());
        } catch (ReflectiveOperationException | RuntimeException failure) {
            return host.attach(reply(false, "framework_error"));
        }
    }

    // These are public platform APIs, reflected by fixed names only because the bundled android.jar predates them.
    private static final class Gate {
        final boolean permission, manager, channels; final int importance;
        Gate(Context c, NotificationManager nm, boolean initialize) throws ReflectiveOperationException {
            permission = Build.VERSION.SDK_INT < 33 || c.checkPermission(PERMISSION, Process.myPid(), Process.myUid()) == PackageManager.PERMISSION_GRANTED;
            manager = (Boolean)NotificationManager.class.getMethod("areNotificationsEnabled").invoke(nm);
            channels = Build.VERSION.SDK_INT >= 26;
            if (!channels) { importance=-1; return; }
            Class<?> ch = Class.forName("android.app.NotificationChannel");
            java.lang.reflect.Method get = NotificationManager.class.getMethod("getNotificationChannel", String.class);
            Object found = get.invoke(nm, CHANNEL);
            if (found == null && initialize) {
                Object fresh = ch.getConstructor(String.class, CharSequence.class, int.class).newInstance(CHANNEL, "自动任务完成", 2); // IMPORTANCE_LOW
                ch.getMethod("setSound", Uri.class, Class.forName("android.media.AudioAttributes")).invoke(fresh, null, null);
                ch.getMethod("enableVibration", boolean.class).invoke(fresh, false);
                NotificationManager.class.getMethod("createNotificationChannel", ch).invoke(nm, fresh);
                found = get.invoke(nm, CHANNEL); // re-read; never upgrade/reconfigure an existing user setting
            }
            importance = found == null ? -1 : (Integer)ch.getMethod("getImportance").invoke(found);
        }
        boolean enabled() { return permission && manager && (!channels || importance > 0); }
        String code() {
            if (!permission) return "permission_denied";
            if (!manager) return "manager_disabled";
            if (channels && importance == -1) return "channel_missing";
            if (channels && importance <= 0) return "channel_disabled";
            return "ready";
        }
        Bundle status() {
            Bundle b=reply(true, code()); b.putString("packageName", MODULE); b.putString("channelId", CHANNEL);
            b.putBoolean("enabled", enabled()); b.putBoolean("permissionGranted", permission); b.putBoolean("managerEnabled", manager);
            b.putBoolean("channelRequired", channels); b.putBoolean("channelExists", channels && importance != -1);
            b.putBoolean("channelEnabled", !channels || importance > 0); b.putInt("channelImportance", importance); return b;
        }
    }

    private static Notification build(Context c, Flow f, boolean probe, long ms, long daily, UUID proof) throws ReflectiveOperationException {
        int sdk=Build.VERSION.SDK_INT;
        Notification.Builder b = sdk >= 26 ? Notification.Builder.class.getConstructor(Context.class, String.class).newInstance(c, CHANNEL) : new Notification.Builder(c);
        b.setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(probe ? f.probeTitle : f.title)
            .setContentText(probe ? "仅用于检查模块通知通道" : duration(ms, f, daily)).setPriority(-1)
            .setDefaults(0).setSound(null).setVibrate(null).setOnlyAlertOnce(true);
        if (probe && sdk >= 26) {
            Notification.Builder.class.getMethod("setTimeoutAfter", long.class).invoke(b, 60_000L);
            // Silent group children even if the user raised channel importance / selected a sound.
            Notification.Builder.class.getMethod("setGroup", String.class).invoke(b, PROBE);
            Notification.Builder.class.getMethod("setGroupAlertBehavior", int.class).invoke(b, 1); // GROUP_ALERT_SUMMARY
        }
        if (!probe) { // Unrelated random receipt, NOT runId, user data, a title, or an action.
            Bundle extra=new Bundle(); extra.putString(RECEIPT, proof.toString());
            Notification.Builder.class.getMethod("addExtras", Bundle.class).invoke(b, extra);
        }
        return b.build();
    }
    // Both diagnostic and real messages go through precisely the same module NotificationManager sender.
    private static void send(NotificationManager nm, Flow f, boolean diagnostic, Notification n) {
        nm.notify(diagnostic ? PROBE : FULL, diagnostic ? f.probeId : f.id, n);
    }
    private static void cancelProbes(NotificationManager nm) {
        try { nm.cancel(PROBE, Flow.FARM.probeId); } finally { nm.cancel(PROBE, Flow.WELFARE.probeId); }
    }
    private static Bundle probe(Context c, NotificationManager nm) throws ReflectiveOperationException {
        Notification farm=build(c, Flow.FARM, true, 0, -1, null), welfare=build(c, Flow.WELFARE, true, 0, -1, null);
        try {
            send(nm, Flow.FARM, true, farm); send(nm, Flow.WELFARE, true, welfare);
            Gate after=new Gate(c, nm, false);
            if (!after.enabled()) { cancelProbes(nm); return reply(false, after.code()); }
        } catch (RuntimeException | ReflectiveOperationException e) { cancelProbes(nm); throw e; }
        Bundle b=reply(true, "probe_submitted"); b.putInt("count", 2); return b;
    }

    private static boolean active(NotificationManager nm, Flow f, UUID proof) throws ReflectiveOperationException {
        Object[] list=(Object[])NotificationManager.class.getMethod("getActiveNotifications").invoke(nm);
        if (list == null) return false;
        Class<?> sbn=Class.forName("android.service.notification.StatusBarNotification");
        for (Object item : list) {
            if (item == null || !MODULE.equals(sbn.getMethod("getPackageName").invoke(item)) ||
                    !FULL.equals(sbn.getMethod("getTag").invoke(item)) || (Integer)sbn.getMethod("getId").invoke(item) != f.id) continue;
            Object note=sbn.getMethod("getNotification").invoke(item);
            Bundle extra=(Bundle)Notification.class.getField("extras").get(note);
            if (extra != null && proof.toString().equals(extra.getString(RECEIPT))) return true;
        }
        return false;
    }

    private static Bundle finish(Context c, NotificationManager nm, Flow f, String id, long elapsed, long daily) throws IOException, ReflectiveOperationException {
        Journal j=new Journal(c, f);
        Row row=j.rows.get(id); boolean first=row == null;
        if (first) {
            // Keep receipts for the entire range of *any* elapsed value for this start, not just this report.
            long now=System.currentTimeMillis();
            j.rows.entrySet().removeIf(e -> now > start(e.getKey()) + DAY + 2*SKEW);
            if (j.rows.size() >= Journal.MAX) return reply(false, "journal_full"); // never evict a replayable run
            row=new Row((int)elapsed, daily, UUID.randomUUID(), false);
            Notification n=build(c, f, false, elapsed, daily, row.proof); // all construction before reservation
            j.rows.put(id, row); j.save(); // durable PENDING before crossing the non-transactional Binder boundary
            try { send(nm, f, false, n); }
            catch (SecurityException denied) {
                // A confirmed permissions race is retryable when re-enabled. A persistent unexplained
                // denial must not make every poll call notify() again.
                Gate after=new Gate(c, nm, false);
                if (!after.enabled()) { j.rows.remove(id); j.save(); return reply(false, after.code()); }
                return reply(false, "notify_denied");
            }
            catch (RuntimeException unknown) { return reply(false, "pending"); }
        } else {
            // Journals written before the daily metric existed carry -1: only enforce what is recorded.
            if (row.ms != elapsed || (row.daily != -1 && row.daily != daily)) return reply(false, "elapsed_conflict");
            if (row.sent) return ack("duplicate"); // also works after dismissal, upgrade or process restart
        }
        // notify() is asynchronous and can silently drop. Absence is never success and is not permission to repost.
        // Retries only look for this exact receipt. A newer round, a dismissal or a probe cannot confirm an older one.
        boolean seen=active(nm, f, row.proof);
        Gate after=new Gate(c, nm, false); if (!after.enabled()) return reply(false, after.code());
        if (!seen) return reply(false, "pending");
        row.sent=true; j.save(); return ack(first ? "posted" : "recovered");
    }

    private static final class Row {
        final int ms; final long daily; final UUID proof; boolean sent;
        Row(int ms, long daily, UUID proof, boolean sent) { this.ms=ms; this.daily=daily; this.proof=proof; this.sent=sent; }
    }
    // One private, bounded, atomic snapshot per flow. Never treat unreadable/corrupt state as an empty ledger.
    // A process death before/after rename leaves the old/new complete snapshot. A leftover .new is never read.
    private static final class Journal {
        static final int MAX=256, MAGIC=0x51465031;
        final File path; final Map<String,Row> rows=new HashMap<>();
        Journal(Context c, Flow f) throws IOException, ReflectiveOperationException {
            File dir=(File)Context.class.getMethod("getNoBackupFilesDir").invoke(c);
            if (dir == null || !dir.isDirectory() || !dir.canRead()) throw new IOException();
            path=new File(dir, "qfp-auto-done-v1-"+f.key+".bin");
            if (!path.exists()) return;
            long len=path.length(); if (len<8 || len>8L+MAX*47L) throw new IOException();
            try (DataInputStream in=new DataInputStream(new BufferedInputStream(new FileInputStream(path)))) {
                if (in.readInt()!=MAGIC) throw new IOException();
                int count=in.readInt(); if (count<0 || count>MAX || len!=8L+count*47L) throw new IOException();
                for (int i=0; i<count; i++) {
                    String id=in.readUTF(); int ms=in.readInt();
                    UUID proof=new UUID(in.readLong(), in.readLong()); int state=in.readUnsignedByte();
                    if (!validId(id) || ms<0 || ms>DAY || state>1 || rows.put(id,new Row(ms,-1,proof,state==1))!=null) throw new IOException();
                }
                if (in.read()!=-1) throw new IOException();
            }
        }
        void save() throws IOException {
            File tmp=new File(path.getParentFile(), path.getName()+".new");
            try {
                try (FileOutputStream file=new FileOutputStream(tmp); DataOutputStream out=new DataOutputStream(new BufferedOutputStream(file))) {
                    out.writeInt(MAGIC); out.writeInt(rows.size());
                    for (Map.Entry<String,Row> e : rows.entrySet()) {
                        Row r=e.getValue(); out.writeUTF(e.getKey()); out.writeInt(r.ms);
                        out.writeLong(r.proof.getMostSignificantBits()); out.writeLong(r.proof.getLeastSignificantBits()); out.writeByte(r.sent ? 1 : 0);
                    }
                    out.flush(); file.getFD().sync();
                }
                if (!tmp.renameTo(path)) throw new IOException(); // same-directory POSIX atomic replace on Android
            } finally { if (tmp.isFile()) tmp.delete(); }
        }
    }

    private static UnsupportedOperationException unsupported() { return new UnsupportedOperationException("call only"); }
    @Override public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        throw new FileNotFoundException("call only"); // the visibility marker has no file or stream
    }
    @Override public Cursor query(Uri u,String[] p,String s,String[] a,String o) { throw unsupported(); }
    @Override public String getType(Uri u) { throw unsupported(); }
    @Override public Uri insert(Uri u,ContentValues v) { throw unsupported(); }
    @Override public int delete(Uri u,String s,String[] a) { throw unsupported(); }
    @Override public int update(Uri u,ContentValues v,String s,String[] a) { throw unsupported(); }
    @Override public int bulkInsert(Uri u,ContentValues[] v) { throw unsupported(); }
    @Override public ContentProviderResult[] applyBatch(java.util.ArrayList<ContentProviderOperation> ops) { throw unsupported(); }
}
