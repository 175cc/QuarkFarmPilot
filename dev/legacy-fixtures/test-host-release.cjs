'use strict';
// Linux only. Default: compile + exercise the host with local UI/ZIP fixtures in tmp.
// --check-assets DIR : read-only comparison with the pins in release/Entry.java.
// --bind-assets DIR APPROVED.sha256 : only update that Java file, after verifying an
// independent review manifest (sha256sum format, three bare file names, not URLs).
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const cp = require('node:child_process'), vm = require('node:vm');
const root = __dirname, host = path.join(root, 'release/Entry.java');
const source = fs.readFileSync(host, 'utf8');
const files = ['farm.js', 'manure.js', 'welfare.js'];
const legacy = new Set([
  '9e441c081a8a99caf3a35892504540e799f899bd23f794116f686f10960b734a',
  '080f1d202a3e673539e660e7e11dad3834ab5628e3778b3e091222c1effdf3d1',
  '2b3c9bf41f688b1a4b39a86b8bf6897f296f376af311820e34db970416cb8526',
]);
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
function slots(src, replacement) {
  const pins = {};
  const text = src.replace(/(\b(?:FARM|MANURE|WELFARE)\("[^"\n]+", "assets\/(\w+\.js)", ")([0-9a-f]{64}|)("\))/g,
    (_, prefix, name, old, end) => {
      assert(files.includes(name) && !(name in pins)); pins[name] = old;
      return prefix + (replacement ? replacement[name] : old) + end;
    });
  assert.deepEqual(Object.keys(pins).sort(), [...files].sort());
  return {pins, text};
}
function readSums(text) {
  const pins = {};
  for (const line of text.trimEnd().split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](farm\.js|manure\.js|welfare\.js)$/.exec(line);
    assert(m && !(m[2] in pins), 'invalid/duplicate release manifest entry'); pins[m[2]] = m[1];
  }
  assert.deepEqual(Object.keys(pins).sort(), [...files].sort(), 'incomplete release manifest');
  return pins;
}
function inputStatus(dir, pins) {
  return files.map(name => {
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) return 'missing';
    const st = fs.lstatSync(f);
    if (!st.isFile() || !st.size || st.size > 1024 * 1024) return 'invalid-size-or-type';
    const h = sha(fs.readFileSync(f));
    if (legacy.has(h)) return 'known-development';
    return !pins[name] ? 'unpinned' : h === pins[name] ? 'ok' : 'digest-mismatch';
  });
}
function run(cmd, ...args) {
  return cp.execFileSync(cmd, args, {encoding:'utf8', timeout:60000, stdio:['ignore','pipe','inherit']});
}
function test() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'qfp-host-'));
  function put(n,s) { const f=path.join(t,n); fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f,s); return f; }
  try {
    assert.equal((source.match(/\bhook\(/g)||[]).length,1);
    assert.deepEqual([...source.matchAll(/get(?:Declared)?Method\("(\w+)"/g)].map(x=>x[1]), ['evaluateJavascript','getUrl','onPageFinished','getBinder']);
    assert.match(source,/Bundle\.class\.getMethod\("getBinder", String\.class\)/);
    assert.equal((source.match(/\.sendOrderedBroadcast\(/g)||[]).length,1);
    assert.doesNotMatch(source, /onPageStarted|addJavascriptInterface|localStorage|URLConnection|CookieManager|FileOutputStream|DexClassLoader|startActivity|shouldInterceptRequest|android\.util\.Log|WebContentsDebugging|\b(?:log|exec|performClick)\s*\(/);
    assert.equal((source.match(/\beval\.invoke\s*\(/g)||[]).length,2);
    assert.deepEqual([...source.matchAll(/\beval\.invoke\(v, ([\w.]+), \(ValueCallback<String>\)/g)].map(x=>x[1]), ['script','finish.reader']);
    assert.equal((source.match(/\.postDelayed\(/g)||[]).length,3, 'only the original renders and keep heartbeat');
    assert.match(source,/Uri dest = Uri\.parse\("content:\/\/io\.eta\.quarkfarm\.autodone"\);/);
    assert.match(source,/reply = resolver\.call\(dest, "finish", kind, data\);/);
    assert.equal((source.match(/resolver\.call\(/g)||[]).length,1);
    // Only these exact two literal DOM reads count as probes. Any other evaluation still counts as an asset.
    const finishPages=[['farm','/apps/quark_baba_farm/routes/index','eta-quark-farm-pilot'],['welfare','/apps/qk_rewards_center/routes/home','wfp-panel']];
    const readers=finishPages.map(([,p,id])=>`if (window === window.top && (function(){var base=location.href.split(/[?#]/,1)[0];return base==='https://b.quark.cn${p}' || base==='https://b.quark.cn:443${p}';})()) {\n`+
      `(function(){if(document.visibilityState!=='visible')return null;var n=document.getElementById('${id}');var s=n&&n.isConnected&&n.ownerDocument===document&&n.getAttribute('data-qfp-auto-done');`+
      `return typeof s==='string'&&s.length<=271&&/^[0-9a-f]{24}:[0-9]{1,8}(?:,[0-9a-f]{24}:[0-9]{1,8}){0,7}$/.test(s)?s:null;})()\n} else { null; }`);
    const jars=['android.jar','api-102.jar'].map(n=>path.join(root,'pc-build/libs',n)).join(':');
    const jc=['-proc:none','--release','11','-encoding','UTF-8'];
    for(const n of ['actual','fixture','shim']) fs.mkdirSync(path.join(t,n));
    run('javac',...jc,'-cp',jars,'-d',path.join(t,'actual'),host);
    console.log('PASS release/Entry.java: javac --release 11 (android.jar + api-102.jar)');

    // The fixture copy changes only the three pins. No project JS is ever evaluated.
    const ret=['QFP_READY','MANURE_PANEL','WFP_READY'];
    const pins={};
    for(const [i,n] of files.entries()) {
      const js=`(function(){var e=document.createElement('aside');e.textContent='${n}';document.body.appendChild(e);return '${ret[i]}';})();\n`;
      put('inputs/'+n,js); pins[n]=sha(js);
    }
    const manifest=files.map(n=>pins[n]+'  '+n).join('\n');
    assert.deepEqual(readSums(manifest),pins);
    assert.throws(()=>readSums(manifest+'\n'+manifest));
    assert.deepEqual(inputStatus(path.join(t,'inputs'),pins),files.map(()=>'ok'));
    const fixtureSrc=put('bound/Entry.java',slots(source,pins).text);
    run('javac',...jc,'-cp',jars,'-d',path.join(t,'fixture'),fixtureSrc);

    // Real libxposed API classes; replace only Android/UC UI types in the JVM fixture.
    const shims = [put('s/android/app/AppComponentFactory.java','package android.app; public class AppComponentFactory {}'),
      put('s/android/content/pm/ApplicationInfo.java','package android.content.pm; public class ApplicationInfo { public String sourceDir; }'),
      put('s/android/os/RemoteException.java','package android.os; public class RemoteException extends Exception {}'),
      put('s/android/os/IBinder.java',`package android.os; public interface IBinder {
  int FIRST_CALL_TRANSACTION=1;
  default String getInterfaceDescriptor() throws RemoteException {throw new AssertionError("not a relay endpoint");}
  default boolean transact(int n,Parcel in,Parcel out,int flags) throws RemoteException {throw new AssertionError("not a relay endpoint");} }`),
      // Typed, ordered cells. Separate interface tokens from ordinary strings; no kernel IPC in this fixture.
      put('s/android/os/Parcel.java',`package android.os; import java.util.*; import java.util.concurrent.atomic.AtomicInteger;
public final class Parcel {
  public static final AtomicInteger live=new AtomicInteger(); private final List<Object> cells=new ArrayList<>(); private int pos;
  private static final class Token {final String s; Token(String s){this.s=s;}}
  public static Parcel obtain(){live.incrementAndGet();return new Parcel();}
  public void recycle(){if(pos<0)throw new AssertionError("double recycle");cells.clear();pos=-1;live.decrementAndGet();}
  public int dataAvail(){return 4*(cells.size()-pos);} private Object next(){return cells.get(pos++);}
  public void writeInterfaceToken(String s){cells.add(new Token(s));} public void enforceInterface(String s){if(!s.equals(((Token)next()).s))throw new SecurityException();}
  public void writeString(String s){cells.add(s);} public String readString(){return (String)next();}
  public void writeLong(long n){cells.add(n);} public long readLong(){return (Long)next();}
  public void writeInt(int n){cells.add(n);} public int readInt(){return (Integer)next();}
  public boolean fd; public boolean hasFileDescriptors(){return fd;}
  public void writeNoException(){writeInt(0);} public void readException(){if(readInt()!=0)throw new SecurityException();} }`),
      put('s/android/net/Uri.java',`package android.net; public class Uri { private final String s; private Uri(String s){this.s=s;}
  public static Uri parse(String s){return new Uri(s);} public String toString(){return s;} }`),
      put('s/android/os/SystemClock.java','package android.os; public class SystemClock {public static volatile long now=1000; public static long elapsedRealtime(){return now;}}'),
      put('s/android/os/Bundle.java',`package android.os; import java.util.*; public class Bundle {
  public final Map<String,Object> data=new HashMap<>(); public void putString(String k,String v){data.put(k,v);}
  public void putLong(String k,long v){data.put(k,v);} public void putBoolean(String k,boolean v){data.put(k,v);}
  public boolean malformed; public Thread binderThread;
  public boolean getBoolean(String k){if(malformed)throw new SecurityException("decode");return Boolean.TRUE.equals(data.get(k));}
  public void setClassLoader(ClassLoader cl){if(cl!=null)throw new AssertionError("custom loader");}
  public IBinder getBinder(String k){if(Thread.currentThread()!=binderThread)throw new AssertionError("getBinder outside worker");
    Object v=data.get(k);return v instanceof IBinder?(IBinder)v:null;} }`),
      put('s/android/content/ComponentName.java',`package android.content; public final class ComponentName {
  private final String p,n; public ComponentName(String p,String n){this.p=p;this.n=n;}
  public String getPackageName(){return p;} public String getClassName(){return n;} }`),
      put('s/android/content/Intent.java',`package android.content; import android.os.Bundle; import android.net.Uri;
public class Intent {public static final int FLAG_INCLUDE_STOPPED_PACKAGES=32; private final String action; private ComponentName component; private int flags;
  private Bundle extras; private Uri data; public Intent(String a){action=a;} public String getAction(){return action;}
  public Intent setComponent(ComponentName c){component=c;return this;} public ComponentName getComponent(){return component;}
  public Intent addFlags(int f){flags|=f;return this;} public int getFlags(){return flags;}
  public Intent putExtras(Bundle b){extras=b;return this;} public Bundle getExtras(){return extras;}
  public Intent setData(Uri u){data=u;return this;} public Uri getData(){return data;} }`),
      put('s/android/content/BroadcastReceiver.java',`package android.content; import android.os.Bundle;
public abstract class BroadcastReceiver {private int code;private Bundle extras;public abstract void onReceive(Context c,Intent i);
  public final int getResultCode(){return code;} public final void setResultCode(int n){code=n;}
  public final Bundle getResultExtras(boolean make){if(make&&extras==null)extras=new Bundle();return extras;}
  public final void setResultExtras(Bundle b){extras=b;} }`),
      put('s/android/content/ContentProviderClient.java',`package android.content; public class ContentProviderClient {
  public static int released; public boolean release(){released++;return true;} }`),
      put('s/android/content/ContentResolver.java',`package android.content; import android.net.Uri; import android.os.Bundle;
public class ContentResolver {public interface Sink {Bundle call(Uri u,String method,String arg,Bundle b);} public static Sink sink;
  public interface Access {ContentProviderClient acquire(Uri u);} public static Access access; public static int lookups;
  public ContentProviderClient acquireUnstableContentProviderClient(Uri u){lookups++;return access.acquire(u);}
  public Bundle call(Uri u,String method,String arg,Bundle b){return sink.call(u,method,arg,b);} }`),
      put('s/android/content/Context.java',`package android.content; import android.os.Bundle; import android.os.Handler;
public class Context {private static final Context app=new Context(); public Context getApplicationContext(){return app;}
  public ContentResolver getContentResolver(){if(this!=app)throw new AssertionError("not app context"); return new ContentResolver();}
  public interface Ordered {void send(Context c, Intent i, BroadcastReceiver r);} public static Ordered ordered;
  public void sendOrderedBroadcast(Intent i,String perm,BroadcastReceiver r,Handler scheduler,int code,String data,Bundle extras){
    if(this!=app||perm!=null||r==null||scheduler!=null||code!=0||data!=null||extras!=null)throw new AssertionError("ordered args");
    r.setResultCode(code);r.setResultExtras(extras);ordered.send(this,i,r);} }`),
      put('s/android/view/View.java',`package android.view;
import java.util.*; import android.os.IBinder;
public class View {
  public interface OnAttachStateChangeListener { void onViewAttachedToWindow(View v); void onViewDetachedFromWindow(View v); }
  public Set<OnAttachStateChangeListener> ls=new HashSet<>(); public Map<Runnable,Long> queue=new LinkedHashMap<>();
  public static final int VISIBLE=0; public int visibility=VISIBLE; public boolean shown=true, focus=true;
  public int getWindowVisibility(){return visibility;} public boolean isShown(){return shown;} public boolean hasWindowFocus(){return focus;}
  public android.content.Context getContext(){return new android.content.Context();}
  public IBinder token=new IBinder(){}; private boolean keep;
  public IBinder getWindowToken(){return token;} public boolean getKeepScreenOn(){return keep;} public void setKeepScreenOn(boolean k){keep=k;}
  public boolean postDelayed(Runnable r,long ms){queue.put(r,ms);return true;} public boolean removeCallbacks(Runnable r){return queue.remove(r)!=null;}
  public void addOnAttachStateChangeListener(OnAttachStateChangeListener l){ls.add(l);} public void removeOnAttachStateChangeListener(OnAttachStateChangeListener l){ls.remove(l);}
  public void tick(long ms){for(Runnable r:new ArrayList<>(queue.keySet()))if(Long.valueOf(ms).equals(queue.get(r))){queue.remove(r);r.run();}}
  public void detachNow(){token=null;for(OnAttachStateChangeListener l:new ArrayList<>(ls))l.onViewDetachedFromWindow(this);}
}`),put('s/com/uc/webview/export/WebView.java',`package com.uc.webview.export;
import android.view.View; import android.webkit.ValueCallback; import java.util.*;
public class WebView extends View {
  public static final String FARM_READ=${JSON.stringify(readers[0])}, WELFARE_READ=${JSON.stringify(readers[1])};
  public String url, next, value, receipt; public int reads; public List<String> scripts=new ArrayList<>(), probes=new ArrayList<>();
  public boolean delayRead,failRead,delayReady; public ValueCallback<String> outstanding,readyCallback;
  public String getUrl(){if(++reads==2 && next!=null)url=next;return url;}
  public void evaluateJavascript(String s,ValueCallback<String> cb){
    if(s.equals(FARM_READ)||s.equals(WELFARE_READ)){probes.add(s);if(failRead)throw new IllegalStateException();
      if(delayRead){if(outstanding!=null)throw new AssertionError("overlapping read");outstanding=cb;}else cb.onReceiveValue(receipt);
    }else{scripts.add(s);if(delayReady)readyCallback=cb;else cb.onReceiveValue(value);}}
  public void respond(){ValueCallback<String> cb=outstanding;outstanding=null;cb.onReceiveValue(receipt);}
}`),put('s/com/ucpro/feature/webwindow/webview/WebViewClientImpl.java',`package com.ucpro.feature.webwindow.webview;
import com.uc.webview.export.WebView; public class WebViewClientImpl { public void onPageFinished(WebView v,String url){} }`),
      put('s/Relay.java',String.raw`import android.content.*; import android.os.*; import java.util.*; import java.util.concurrent.*;
final class Relay implements Context.Ordered {
  static final String DESC="io.eta.quarkfarm.autodone.v1", PKG="io.eta.quarkfarm";
  final Thread ui=Thread.currentThread(); final BlockingQueue<Runnable> held=new ArrayBlockingQueue<>(2);
  final List<String> finishes=new CopyOnWriteArrayList<>(), faults=new CopyOnWriteArrayList<>();
  volatile String mode="code-zero"; int binds,descriptors,pings;
  void check(boolean good,String label){if(!good)faults.add(label);}
  public void send(Context app,Intent i,BroadcastReceiver r){
    final Thread sender=Thread.currentThread(); final String m=mode; binds++;
    check(sender!=ui&&"QFP-finish".equals(sender.getName()),"sender thread");
    ComponentName c=i.getComponent(); check(c!=null&&PKG.equals(c.getPackageName())&&(PKG+".DoneProvider$CompletionRelay").equals(c.getClassName())&&
      (PKG+".action.AUTO_DONE_BIND").equals(i.getAction())&&i.getData()==null&&i.getExtras()==null&&
      (i.getFlags()&~Intent.FLAG_INCLUDE_STOPPED_PACKAGES)==0,"bind intent");
    if(m.equals("send-denied"))throw new SecurityException(); if(m.equals("interrupted")){sender.interrupt();return;}
    IBinder ep=new IBinder(){
      public String getInterfaceDescriptor() throws RemoteException {check(Thread.currentThread()==sender,"descriptor thread");descriptors++;
        if(m.equals("descriptor-dead"))throw new RemoteException(); return m.equals("wrong-descriptor")?"other":DESC;}
      public boolean transact(int code,Parcel in,Parcel out,int flags) throws RemoteException {
        check(Thread.currentThread()==sender&&flags==0,"RPC thread/flags");in.enforceInterface(DESC);
        if(code==1){pings++;check(in.dataAvail()==0,"PING has payload");
          if(m.equals("ping-unhandled"))return false;out.writeNoException();out.writeInt(m.equals("ping-version")?2:1);
          if(!m.equals("ping-short"))out.writeInt(m.equals("ping-denied")?0:m.equals("ping-nonbit")?2:1);
          if(m.equals("ping-tail"))out.writeInt(1);return true;}
        check(code==2,"unexpected transaction");String kind=in.readString(),id=in.readString();long ms=in.readLong();
        check(in.dataAvail()==0,"FINISH request tail");finishes.add(kind+"/"+id+":"+ms);
        if(m.equals("finish-dead"))throw new RemoteException(); if(m.equals("finish-unhandled"))return false;
        if(m.equals("finish-empty"))return true;out.writeInt(m.equals("finish-exception")?-1:0);
        if(!m.equals("finish-short"))out.writeInt(m.equals("finish-zero")?0:m.equals("finish-nonbit")?2:1);
        if(m.equals("finish-tail"))out.writeInt(1);out.fd=m.equals("finish-fd");return true;
      }
    };
    Bundle b=new Bundle();b.binderThread=sender;if(!m.equals("missing-key"))b.data.put("endpoint",m.equals("wrong-type")?"not binder":ep);
    Runnable result=()->{r.setResultCode(m.equals("code-zero")?0:-1);r.setResultExtras(m.equals("no-extras")?null:b);r.onReceive(app,i);};
    if(m.equals("hold"))held.add(result);else result.run();
  }
  Runnable take() throws Exception {Runnable r=held.poll(4,TimeUnit.SECONDS);if(r==null)throw new AssertionError("no explicit bind");return r;}
}`),
      put('s/Probe.java',String.raw`import java.lang.reflect.*; import java.nio.file.*; import java.util.*; import java.util.zip.*;
import java.util.concurrent.*; import android.content.ContentResolver; import android.os.*;
import android.content.pm.ApplicationInfo; import com.uc.webview.export.WebView; import io.eta.quarkfarm.Entry;
import io.github.libxposed.api.XposedInterface; import io.github.libxposed.api.XposedInterface.*; import io.github.libxposed.api.XposedModuleInterface.*;
public class Probe {
  static final String P="com.quark.browser", OR="https://b.quark.cn", FP="/apps/quark_baba_farm/routes/index", F=OR+FP,
    M=OR+"/apps/quark_baba_farm/routes/manure", W=OR+"/apps/qk_rewards_center/routes/home", N="https://other.invalid"+FP;
  static final String[] names={"farm.js","manure.js","welfare.js"}; static final Object result=new Object();
  static int hooks, checks; static Hooker callback; static ApplicationInfo info=new ApplicationInfo(); static Path dir;
  static void ok(boolean condition){checks++;if(!condition)throw new AssertionError("check "+checks);}
  static <T>T proxy(Class<T> c,InvocationHandler h){return c.cast(Proxy.newProxyInstance(c.getClassLoader(),new Class<?>[]{c},h));}
  static AssertionError bad(Method m){return new AssertionError("unexpected API: "+m.getName());}
  static void setup(Entry e,String proc,String pkg){
    e.onModuleLoaded(proxy(ModuleLoadedParam.class,(o,m,a)->{if(m.getName().equals("getProcessName"))return proc;throw bad(m);}));
    e.onPackageReady(proxy(PackageReadyParam.class,(o,m,a)->{switch(m.getName()){case "getClassLoader":return Probe.class.getClassLoader();case "getPackageName":return pkg;default:throw bad(m);}}));
  }
  static void finish(WebView v,String observed) throws Throwable {
    int[] proceeds={0}; Object r=callback.intercept(proxy(Chain.class,(o,m,a)->{
      switch(m.getName()){case "proceed":ok(a==null);proceeds[0]++;return result;
        case "getArg":ok(proceeds[0]==1);return (int)a[0]==0?v:observed;default:throw bad(m);}}));ok(r==result&&proceeds[0]==1);
  }
  static WebView view(String url){WebView v=new WebView();v.url=url;v.value="\"QFP_READY\"";return v;}
  static void noJs(WebView v){ok(v.scripts.isEmpty()&&v.probes.isEmpty());}
  static void idle(WebView v){ok(v.queue.isEmpty()&&v.ls.isEmpty());}
  static void zip(String variant) throws Exception {
    Path file=dir.resolve("fixtures.zip");try(ZipOutputStream z=new ZipOutputStream(Files.newOutputStream(file))){
      for(String n:names){if(variant.equals("missing")&&n.equals(names[0]))continue;
        byte[] b=Files.readAllBytes(dir.resolve("inputs").resolve(variant.equals("swapped")&&n.equals(names[0])?names[1]:n));
        if(variant.equals("large"))b=new byte[1024*1024+1];z.putNextEntry(new ZipEntry("assets/"+n));z.write(b);
        if(variant.equals("changed"))z.write(10);z.closeEntry();}}
    info.sourceDir=file.toString();
  }
  static ThreadPoolExecutor worker; static int reply; static volatile CountDownLatch gate,entered;
  static final List<String> sent=new CopyOnWriteArrayList<>(); static final Relay relay=new Relay();
  static void connect(Entry e) throws Exception {
    Field field=Entry.class.getDeclaredField("deliveries");field.setAccessible(true);worker=(ThreadPoolExecutor)field.get(e);android.content.Context.ordered=relay;
  }
  static void drain() throws Exception {worker.submit(()->{}).get(5,TimeUnit.SECONDS);
    if(!relay.faults.isEmpty()||Parcel.live.get()!=0)throw new AssertionError("relay faults="+relay.faults+" parcels="+Parcel.live.get());}
  static String id(int n){return String.format(Locale.ROOT,"018bcfe56800%012x",n);}
  static String item(int n,long ms){return id(n)+":"+ms;} static String q(String raw){return "\""+raw+"\"";}
  static void beat(WebView v,String raw){v.receipt=q(raw);v.tick(1500);}
  static WebView opened(String u,String value) throws Throwable {WebView v=view(u);v.value=q(value);finish(v,u);if(u.startsWith(W))v.tick(4000);return v;}
  static void relayCases(WebView f,WebView w) throws Throwable {
    int base=sent.size(),binds=relay.binds,tx=relay.finishes.size();String row=item(600,86400000);
    reply=2;relay.mode="hold";beat(f,row);Runnable result=relay.take();beat(f,row);
    // The UI is still running while the worker waits. No record on the Intent; no RPC before result.
    ok(sent.size()==base+1&&sent.get(base).equals("farm/"+row)&&relay.binds==binds+1&&relay.finishes.size()==tx);
    result.run();drain();reply=3;relay.mode="ok";beat(w,row);drain();
    ok(relay.finishes.subList(tx,tx+2).equals(List.of("farm/"+row,"welfare/"+row)));
    SystemClock.now+=10000;f.tick(1500);w.tick(1500);drain();ok(sent.size()==base+2&&relay.binds==binds+2);
    int n=610;
    for(String m:List.of("send-denied","interrupted","no-extras","missing-key","wrong-type","wrong-descriptor","descriptor-dead",
        "ping-unhandled","ping-version","ping-short","ping-denied","ping-nonbit","ping-tail","finish-unhandled","finish-dead",
        "finish-empty","finish-exception","finish-zero","finish-nonbit","finish-short","finish-tail","finish-fd")){
      base=sent.size();binds=relay.binds;tx=relay.finishes.size();int pings=relay.pings;row=item(n++,13);reply=7;relay.mode=m;beat(f,row);drain();
      ok(sent.size()==base+1&&relay.binds==binds+1&&relay.finishes.size()==tx+(m.startsWith("finish-")?1:0));
      ok(relay.pings==pings+(m.startsWith("ping-")||m.startsWith("finish-")?1:0));
      if(m.startsWith("finish-"))ok(relay.finishes.get(tx).equals("farm/"+row));
      // No fake ACK, no immediate duplicate, and provider is tried first again after backoff.
      reply=0;SystemClock.now+=9999;f.tick(1500);drain();ok(sent.size()==base+1);
      SystemClock.now++;f.tick(1500);drain();ok(sent.size()==base+2&&relay.binds==binds+1);
    }
    row=item(690,0);base=sent.size();binds=relay.binds;tx=relay.finishes.size();int d=relay.descriptors;
    reply=2;relay.mode="hold";beat(f,row);Runnable late=relay.take();drain(); // no callback: real bounded wait on worker
    late.run();f.tick(1500);drain();ok(relay.descriptors==d&&relay.finishes.size()==tx&&sent.size()==base+1);
    SystemClock.now+=10000;beat(f,row);relay.take().run();drain();ok(relay.binds==binds+2&&relay.finishes.get(tx).equals("farm/"+row));
    System.out.println("PASS relay v1: provider first, explicit empty bind, off-UI PING/FINISH, strict replies, timeout/late result, per-slot ACK and retry");
  }
  static void missingGetter(Entry e) throws Throwable {
    connect(e);ContentResolver.sink=(u,m,k,b)->{sent.add(k);return null;};relay.mode="ok";
    WebView f=opened(F,"QFP_READY");beat(f,item(720,0));drain();SystemClock.now+=9999;f.tick(1500);drain();ok(relay.binds==1);
    SystemClock.now++;f.tick(1500);drain();ok(relay.binds==2&&sent.size()==2&&relay.descriptors==0&&relay.finishes.isEmpty());f.detachNow();
    System.out.println("PASS missing public Bundle.getBinder: no transaction or ACK; next eligible heartbeat retries");
  }
  static void receipts(Entry e) throws Throwable {
    connect(e);
    ok(worker.getMaximumPoolSize()==1&&worker.getCorePoolSize()==0&&worker.getQueue().remainingCapacity()==16&&worker.getPoolSize()==0);
    Thread ui=Thread.currentThread();ContentResolver.access=uri->{
      if(Thread.currentThread()==ui||!"content://io.eta.quarkfarm.autodone".equals(uri.toString()))throw new AssertionError("access probe");
      if(reply==7)return null;if(reply==12)throw new SecurityException();return new android.content.ContentProviderClient();};
    ContentResolver.sink=(uri,method,kind,b)->{
      boolean shape="content://io.eta.quarkfarm.autodone".equals(uri.toString())&&method.equals("finish")&&Thread.currentThread()!=ui&&
        b.data.keySet().equals(Set.of("runId","elapsedMs"))&&b.data.get("runId") instanceof String&&b.data.get("elapsedMs") instanceof Long;
      sent.add((shape?kind:"BAD")+"/"+b.data.get("runId")+":"+b.data.get("elapsedMs"));
      CountDownLatch g=gate;if(g!=null)try{entered.countDown();if(!g.await(5,TimeUnit.SECONDS))sent.add("blocked UI");}catch(InterruptedException ex){throw new AssertionError(ex);}
      if(reply==2)return null;if(reply==3)throw new SecurityException();
      if(reply==7)throw new IllegalArgumentException("Unknown authority io.eta.quarkfarm.autodone");
      if(reply==8)throw new IllegalArgumentException("bad_args");if(reply==9)throw new IllegalStateException();
      if(reply==12)throw new IllegalArgumentException("Unknown URI content://io.eta.quarkfarm.autodone");
      Bundle out=new Bundle();out.malformed=reply==11;if(reply==5)out.putString("ok","true");else if(reply!=4)out.putBoolean("ok",reply==0||reply==6||reply==13||reply==14);
      if(reply==13)out.putString("ack","true");else if(reply!=14)out.putBoolean("ack",reply==0||reply==4||reply==5||reply==10);return out;
    };
    // Welfare alone first, then farm alone (same runId, distinct kind). No keep hash required.
    WebView w=opened(W,"WFP_READY");beat(w,item(1,41));drain();ok(sent.equals(List.of("welfare/"+item(1,41))));
    ok(w.probes.equals(List.of(WebView.WELFARE_READ)));Files.writeString(dir.resolve("read-welfare.js"),w.probes.get(0));w.detachNow();
    WebView f=opened(F,"QFP_READY");beat(f,item(1,0)+","+item(1,3)+","+item(2,86400000));f.tick(1500);drain();
    ok(sent.equals(List.of("welfare/"+item(1,41),"farm/"+item(1,0),"farm/"+item(2,86400000))));
    ok(f.probes.equals(List.of(WebView.FARM_READ,WebView.FARM_READ))&&f.scripts.size()==1);Files.writeString(dir.resolve("read-farm.js"),f.probes.get(0));
    f.detachNow();f=opened(F,"QFP_READY");beat(f,item(2,86400000));w=opened(W,"WFP_READY");beat(w,item(1,41));drain();ok(sent.size()==3);
    WebView late=view(F);late.delayReady=true;finish(late,F);beat(late,item(2,86400000));ok(late.probes.isEmpty()&&late.readyCallback!=null);
    late.readyCallback.onReceiveValue(q("QFP_READY"));late.tick(1500);ok(late.probes.equals(List.of(WebView.FARM_READ)));late.detachNow();
    for(String[] hop:new String[][]{{F,W},{W,M},{F,N},{W,W+"/child"}}){WebView v=opened(hop[0],hop[0].equals(F)?"QFP_READY":"WFP_READY");
      v.url=hop[1];beat(v,item(7,7));ok(v.probes.isEmpty());idle(v);}
    String valid=item(3,4), nine=String.join(",",Collections.nCopies(9,valid));
    for(WebView v:new WebView[]{f,w})for(String invalid:new String[]{null,"null",valid,q(""),q(nine),q("x".repeat(272)),q(id(3).substring(1)+":1"),
      q(id(3)+"f:1"),q(id(3).toUpperCase(Locale.ROOT)+":4"),q(id(3)+":١"),q(id(3)+":+4"),q(id(3)+":-1"),q(id(3)+":1.0"),q(id(3)+":1e3"),
      q(id(3)+":000000000"),q(valid+","+item(4,86400001)),q(valid+","),q(valid+",bad"),q(valid+"\n"),q(id(3)+"\\u003a4")}){v.receipt=invalid;v.tick(1500);}
    drain();ok(sent.size()==3);
    for(String[] spec:new String[][]{{F,"QFP_WAIT"},{F,"WFP_READY"},{W,"QFP_READY"},{W,"WFP_SKIP"},{M,"QFP_READY"}}){
      WebView v=opened(spec[0],spec[1]);beat(v,valid);ok(v.probes.isEmpty());v.detachNow();}
    WebView v=opened(F+"#qfp-keep=1","QFP_READY");v.visibility=4;beat(v,valid);v.visibility=0;v.shown=false;beat(v,valid);
    v.shown=true;v.focus=false;beat(v,valid);ok(v.probes.isEmpty()&&v.getKeepScreenOn());
    v.focus=true;v.failRead=true;beat(v,valid);v.failRead=false;v.tick(1500);drain();ok(sent.size()==4&&sent.get(3).equals("farm/"+valid)&&v.getKeepScreenOn());v.detachNow();
    for(String change:new String[]{"origin","sibling","manure","child","token","focus","hidden","invisible","new-session","detach"}){
      v=opened(W,"WFP_READY");v.delayRead=true;beat(v,item(7,7));v.tick(1500);ok(v.outstanding!=null&&v.probes.size()==1);
      switch(change){case "origin":v.url=N;break;case "sibling":v.url=F;break;case "manure":v.url=M;break;case "child":v.url=W+"/child";break;
        case "token":v.token=null;break;case "focus":v.focus=false;break;case "hidden":v.shown=false;break;case "invisible":v.visibility=4;break;
        case "new-session":finish(v,W);break;case "detach":v.detachNow();break;}
      v.respond();v.detachNow();}
    drain();ok(sent.size()==4);
    // Failure is per (kind,runId), not a global stop. Advance the shim clock, never sleep.
    ok(relay.binds==0&&ContentResolver.lookups==0);
    for(int mode=1;mode<=14;mode++){int base=sent.size(),binds=relay.binds,lookups=ContentResolver.lookups,released=android.content.ContentProviderClient.released;
      String data=item(10+mode,50);reply=mode;beat(f,data);drain();ok(sent.size()==base+1);
      int expectedBinds=binds+(mode==2||mode==3||mode==7||mode==12?1:0);ok(relay.binds==expectedBinds&&relay.descriptors==0);
      ok(ContentResolver.lookups==lookups+(mode==7||mode==8||mode==12?1:0)&&android.content.ContentProviderClient.released==released+(mode==8?1:0));
      reply=0;SystemClock.now+=9999;f.tick(1500);drain();ok(sent.size()==base+1);beat(w,data);drain();ok(sent.get(base+1).equals("welfare/"+data));
      SystemClock.now++;f.tick(1500);drain();f.tick(1500);w.tick(1500);drain();ok(sent.size()==base+3&&sent.get(base+2).equals("farm/"+data)&&relay.binds==expectedBinds);}
    // Maximal 271-char FIFO in each slot, while a slow Binder holds the sole worker. The ninth pending farm id waits.
    List<String> batch=new ArrayList<>();for(int i=0;i<8;i++)batch.add(item(100+i,86400000));String max=String.join(",",batch);ok(max.length()==271);
    int base=sent.size();gate=new CountDownLatch(1);entered=new CountDownLatch(1);
    try {beat(f,max);ok(entered.await(5,TimeUnit.SECONDS));f.tick(1500);beat(w,max);w.tick(1500);beat(f,item(108,1));ok(worker.getQueue().size()==15);}
    finally {gate.countDown();gate=null;}drain();List<String> expected=new ArrayList<>();
    for(String kind:List.of("farm","welfare"))for(String row:batch)expected.add(kind+"/"+row);ok(sent.subList(base,sent.size()).equals(expected));
    f.tick(1500);drain();ok(sent.size()==base+17&&sent.get(base+16).equals("farm/"+item(108,1)));
    relayCases(f,w);f.detachNow();w.detachNow();idle(f);idle(w);
    System.out.println("PASS fixed finish IPC: independent slots, exact Bundle types, FIFO bounds, stale callbacks, dedup, retry and bounded off-UI delivery");
  }
  public static void main(String[] args) throws Throwable {
    dir=Paths.get(args[0]);zip("normal"); Entry e=new Entry();e.attachFramework(proxy(XposedInterface.class,(o,m,a)->{
      if(m.getName().equals("getModuleApplicationInfo"))return info;
      if(m.getName().equals("hook")){ok(((Method)a[0]).getName().equals("onPageFinished"));hooks++;
        return proxy(HookBuilder.class,(b,bm,ba)->{if(!bm.getName().equals("intercept"))throw bad(bm);callback=(Hooker)ba[0];return null;});}
      throw bad(m);}),()->{});
    setup(e,P+":worker",P);setup(e,P,"other.app");ok(hooks==0);setup(e,P,P);setup(e,P,P);ok(hooks==1);
    if(args[1].equals("no-get")){missingGetter(e);return;}
    if(args[1].equals("actual")){
      String[] urls={F,M,W}; for(int i=0;i<names.length;i++){
        WebView v=view(urls[i]);finish(v,urls[i]);v.tick(4000);boolean enabled=args[2].charAt(i)=='1';
        ok(v.scripts.size()==(enabled?1:0));if(enabled){ok(v.scripts.get(0).contains(Files.readString(dir.resolve("inputs").resolve(names[i]))));v.detachNow();}else{v.tick(1500);noJs(v);}idle(v);}
      System.out.println("PASS exact release host and resource bytes: farm/manure/welfare="+args[2]+" (1=loaded)");return;}
    for(String u:new String[]{null,"","not a URI","http://b.quark.cn"+FP,N,"https://b.quark.cn:444"+FP,"https://user@b.quark.cn"+FP,
        "https://b.quark.cn.invalid"+FP,"https://b.quark.cn:"+FP,F+"/",F+"-extra",F.replace("/routes/","%2Froutes/"),W+"/child",OR+"/apps/qk_rewards_center/other"}){
      WebView v=view(u);finish(v,u);noJs(v);idle(v);}
    WebView v=view("https://B.QUARK.CN:443"+FP+"?theme=1#qfp-auto=0&qfp-keep=1");finish(v,v.url);
    ok(v.scripts.size()==1&&v.getKeepScreenOn()&&v.queue.size()==1&&!v.queue.containsValue(1000L));
    Files.writeString(dir.resolve("guarded.js"),v.scripts.get(0));
    for(String suffix:new String[]{"?qfp-keep=1","#other=qfp-keep=1","#qfp-keep=10","#qfp-keep=0","#qfp-keep=1&qfp-keep=1"}){
      v.url=F+suffix;v.tick(1500);ok(!v.getKeepScreenOn()&&v.scripts.size()==1);}
    v.url=F+"#qfp-keep=1";v.tick(1500);ok(v.getKeepScreenOn());v.url=N;v.tick(1500);ok(!v.getKeepScreenOn());idle(v);
    v=view(F);v.setKeepScreenOn(true);finish(v,F);v.detachNow();ok(v.getKeepScreenOn());idle(v);
    WebView a=view(F+"#qfp-keep=1"),b=view(M);finish(a,F);finish(b,M);ok(a.getKeepScreenOn()&&!b.getKeepScreenOn());a.detachNow();ok(!a.getKeepScreenOn());idle(a);
    ok(b.scripts.size()==1&&b.scripts.get(0).contains("manure.js"));b.detachNow();
    v=view(F);v.value="QFP_READY";finish(v,F);ok(v.queue.containsValue(1000L));v.tick(1000);ok(v.scripts.size()==2);v.detachNow();
    v=view(F);v.value="\"QFP_WAIT\"";finish(v,F);v.url=M;v.tick(1000);ok(v.scripts.size()==1);idle(v);
    v=view(M);finish(v,F);noJs(v);idle(v);
    v=view(F);v.next=N;finish(v,F);noJs(v);idle(v);
    v=view(W);finish(v,W);ok(v.scripts.isEmpty()&&v.probes.isEmpty()&&v.queue.containsValue(4000L));v.url=F;v.tick(4000);noJs(v);idle(v);
    v=view(W+"#qfp-keep=1");v.value="\"WFP_READY\"";finish(v,W);v.tick(4000);ok(v.scripts.size()==1&&v.scripts.get(0).contains("welfare.js")&&v.getKeepScreenOn());
    v.url=N;finish(v,N);ok(!v.getKeepScreenOn());idle(v);v=view(F);v.token=null;finish(v,F);noJs(v);idle(v);
    for(String variant:new String[]{"missing","changed","swapped","large"}){zip(variant);v=view(F);finish(v,F);noJs(v);idle(v);}
    zip("normal");receipts(e);
    System.out.println("PASS JVM fixture: "+checks+" assertions (scope, routing, asset pins, navigation, ready, keep, detach)");
  }
}`)];
    const sh=path.join(t,'shim'), actual=path.join(t,'actual'), fixture=path.join(t,'fixture');
    run('javac',...jc,'-cp',actual+':'+jars,'-d',sh,...shims);
    const runtime=[sh,fixture,jars].join(':');
    process.stdout.write(run('java','-cp',runtime,'Probe',t,'bound'));
    // Same host bytecode, but the reflected public method is really absent from the runtime class.
    const old=path.join(t,'old-api');fs.mkdirSync(old);
    const bundleSrc=fs.readFileSync(path.join(t,'s/android/os/Bundle.java'),'utf8');
    const withoutGetter=bundleSrc.replace(' IBinder getBinder(', ' IBinder absentGetBinder(');assert.notEqual(withoutGetter,bundleSrc);
    run('javac',...jc,'-cp',runtime,'-d',old,put('old-src/android/os/Bundle.java',withoutGetter));
    process.stdout.write(run('java','-cp',old+':'+runtime,'Probe',t,'no-get'));
    const farmFixture=fs.readFileSync(path.join(t,'inputs/farm.js'),'utf8');
    const real=slots(source).pins;
    const mask=files.map(n=>{
      const f=path.join(root,'release',n), st=fs.existsSync(f)&&fs.lstatSync(f);
      // Missing input uses an inert nonmatching file. Real assets reach the JVM mock,
      // not the JS VM; the mock records dispatch but executes no project asset.
      const buf=st&&st.isFile()&&st.size<=1024*1024?fs.readFileSync(f):Buffer.from('/* missing */');
      put('inputs/'+n,buf); return sha(buf)===real[n]?'1':'0';
    }).join('');
    process.stdout.write(run('java','-cp',[sh,actual,jars].join(':'),'Probe',t,'actual',mask));
    const body=fs.readFileSync(path.join(t,'guarded.js'),'utf8');
    assert(body.includes(farmFixture));
    const f='https://b.quark.cn/apps/quark_baba_farm/routes/index';
    for(const [href,top,yes] of [[f+'?ui=1#qfp-keep=1',true,true],[f,false,false],[f+'/child',true,false],
      [f.replace('b.quark.cn','other.invalid'),true,false],[f.replace('b.quark.cn','user@b.quark.cn'),true,false],
      [f.replace('b.quark.cn','b.quark.cn:444'),true,false],[f.replace('/index','/manure'),true,false]]) {
      const window={},nodes=[]; window.top=top?window:{};
      const document={createElement:()=>({}),body:{appendChild:n=>nodes.push(n)}};
      const r=vm.runInNewContext(body,{window,location:new URL(href),document},{timeout:500,contextCodeGeneration:{strings:false,wasm:false}});
      assert.equal(r,yes?'QFP_READY':null); assert.deepEqual(nodes.map(n=>n.textContent),yes?['farm.js']:[]);
    }
    console.log('PASS renderer fixture: allowed top document mounts panel; 6 nonmatching contexts mount nothing');
    for(const [i,[kind,p,id]] of finishPages.entries()){
      const probe=fs.readFileSync(path.join(t,`read-${kind}.js`),'utf8'), url='https://b.quark.cn'+p, valid='018bcfe56800000000000001:23';
      assert.equal(probe,readers[i]);
      function read(opts={}){
        const {href=url, top=true, visibilityState='visible', present=true, own=true, connected=true, attr=valid}=opts;
        const gets=[],attrs=[],window={};window.top=top?window:{};
        const document={visibilityState,getElementById(n){gets.push(n);return present&&{isConnected:connected,ownerDocument:own?document:{},getAttribute(a){attrs.push(a);return attr;}};}};
        const value=vm.runInNewContext(probe,{window,location:{href},document},{timeout:500,contextCodeGeneration:{strings:false,wasm:false}});
        return [value,gets,attrs];
      }
      for(const href of [url+'?theme=1#qfp-keep=0',url.replace('.cn/','.cn:443/')])assert.deepEqual(read({href}),[valid,[id],['data-qfp-auto-done']]);
      for(const opts of [{top:false},{visibilityState:'hidden'},{href:url+'/child'},{href:url+'/'},{href:url.replace('https:','http:')},
        {href:url.replace('b.quark.cn','user@b.quark.cn')},{href:url.replace('.cn/','.cn:444/')},{href:url.replace('.cn/','.cn.invalid/')},
        {href:'https://b.quark.cn/apps/quark_baba_farm/routes/manure'},{href:'https://b.quark.cn'+finishPages[1-i][1]}]) assert.deepEqual(read(opts),[null,[],[]]);
      for(const opts of [{connected:false},{own:false},{present:false}]) assert.deepEqual(read(opts),[null,[id],[]]);
      for(const attr of [null,'','x'.repeat(272),Array(9).fill(valid).join(','),valid+',',valid.toUpperCase(),valid+'\n'])assert.deepEqual(read({attr}),[null,[id],['data-qfp-auto-done']]);
    }
    console.log('PASS fixed DOM readers: only own visible top route, connected host and whitelisted attribute');
  } finally { fs.rmSync(t,{recursive:true,force:true}); }
}
function main(args) {
  if (!args.length) return test();
  const [op,dir,manifest]=args;
  if (!((op==='--check-assets'&&args.length===2)||(op==='--bind-assets'&&args.length===3))) throw Error('usage: [--check-assets DIR | --bind-assets DIR APPROVED.sha256]');
  const pins=manifest?readSums(fs.readFileSync(manifest,'utf8')):slots(source).pins;
  const status=inputStatus(dir,pins);
  files.forEach((n,i)=>console.log(`${n}: ${status[i]}`));
  if(status.some(x=>x!=='ok')){process.exitCode=1;return;}
  if(op==='--bind-assets'){
    const updated=slots(source,pins).text; assert.equal(fs.readFileSync(host,'utf8'),source,'host changed; re-run');
    fs.writeFileSync(host,updated);console.log('Bound reviewed digests in release/Entry.java');
  }
}
try{main(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
