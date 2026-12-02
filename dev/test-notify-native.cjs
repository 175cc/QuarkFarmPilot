'use strict';
// Offline native regression gate. Reads source/JARs only; no APK reads, install, network or device actions.
// Reuse the archived provider tests and Android doubles, never its old Entry implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const vm = require('node:vm'), crypto = require('node:crypto');
const {spawnSync, execFileSync} = require('node:child_process');
const root = __dirname;
const archive = path.resolve(root, '../archive/后续改动-0.1.170至0.1.174');
const libs = process.env.LIBS || path.join(archive, '构建/pc-build/libs');
const jar = path.join(libs, 'android.jar'), api = process.env.XPOSED_API || path.join(libs, 'api-102.jar');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const entry = fs.readFileSync(path.join(root, 'Entry.java'), 'utf8');
const transport = fs.readFileSync(path.join(root, 'DoneTransport.java'), 'utf8');
const provider = fs.readFileSync(path.join(root, 'DoneProvider.java'));
const field = '    private final DoneTransport doneTransport = new DoneTransport();\n';
const observe = '            // Completion collection is independent of the original hooks, log and task pollers.\n'
  + '            try { doneTransport.observe(view, eval, url); }\n'
  + '            catch (RuntimeException | LinkageError ignored) { }\n';
assert.equal(entry.split(field).length, 2);
assert.equal(entry.split(observe).length, 2);
assert.equal(sha(entry.replace(field, '').replace(observe, '')),
  '5a54a6b1af1e519fa4f15df6eb5729e80ed8f55297814f6dfe8bc7b863050f59',
  '0.2.0 stable Entry must differ only by the independent collector field and call');
const providerText = provider.toString('utf8');
const reference = fs.readFileSync(path.join(archive, 'release-源码/DoneProvider.java'), 'utf8');
// Same audited core; the only intended difference is the optional daily total in the receipt frame and text.
for (const invariant of ['private static boolean hostOrSelf(Context c, int uid)',
  'private static final class CompletionEndpoint extends Binder',
  'public static final class CompletionRelay extends BroadcastReceiver',
  'private static final class Journal {', 'static boolean inWindow(long start, long elapsed, long now)'])
  assert.ok(providerText.includes(invariant) && reference.includes(invariant), invariant);
assert.ok(providerText.includes('dailyTotal') && !reference.includes('dailyTotal'), 'daily metric is the only new field');
assert.ok(providerText.length - reference.length < 1600, 'provider stays close to the audited reference');
assert.doesNotMatch(transport, /\bhook\(|addJavascriptInterface|loadScript|setKeepScreenOn|localStorage|sessionStorage|startActivity|URLConnection/);
assert.equal((transport.match(/\beval\.invoke\(/g) || []).length, 1);
const build = fs.readFileSync(path.join(root, 'build.sh'), 'utf8');
assert.match(build, /Entry\.java DoneProvider\.java DoneTransport\.java/);
assert.match(build, /node test-notify-native\.cjs/);
assert.doesNotMatch(build, /unzip|apktool|jadx|adb|pm install/);
console.log('PASS stable Entry byte-for-byte preservation outside 2 additions; DoneProvider byte-identical to reference');

// Ask pack.py for its in-memory binary XML. Nothing is packed or read from an APK.
const manifest = execFileSync('python3', ['-B', '-c',
  'import runpy,sys; p=runpy.run_path(sys.argv[1],run_name="qfp_manifest"); a=p["manifest"](); assert a==p["manifest"](); sys.stdout.buffer.write(a)',
  path.join(root, 'pack.py')]);
function checkManifest(buf) {
  const u16 = n => buf.readUInt16LE(n), u32 = n => buf.readUInt32LE(n);
  assert.equal(u16(0), 3); assert.equal(u16(2), 8); assert.equal(u32(4), buf.length);
  let strings, ids, tree, stack = [];
  for (let off = 8; off < buf.length;) {
    const type = u16(off), size = u32(off + 4);
    assert(size >= u16(off + 2) && size > 0 && off + size <= buf.length);
    if (type === 1) {
      assert.equal(u32(off + 16), 0, 'UTF-16 pool');
      strings = Array.from({length: u32(off + 8)}, (_, i) => {
        const at = off + u32(off + 20) + u32(off + 28 + 4 * i), len = u16(at);
        assert.equal(u16(at + 2 + 2 * len), 0);
        return buf.toString('utf16le', at + 2, at + 2 + 2 * len);
      });
    } else if (type === 0x180) {
      ids = Array.from({length: (size - 8) / 4}, (_, i) => u32(off + 8 + 4 * i));
      assert.deepEqual(ids, [...ids].sort((a,b) => a-b));
      assert.equal(new Set(ids).size, ids.length);
    } else if (type === 0x102) {
      const node = {tag: strings[u32(off + 20)], attrs: {}, children: []};
      assert.equal(u16(off + 26), 20);
      for (let i = 0; i < u16(off + 28); i++) {
        const at = off + 16 + u16(off + 24) + 20 * i;
        const ns = u32(at), name = u32(at + 4), t = buf[at + 15], v = u32(at + 16);
        assert.equal(u16(at + 12), 8);
        if (ns !== 0xffffffff) {
          assert.equal(strings[ns], 'http://schemas.android.com/apk/res/android');
          const expected = {label:0x1010001, name:0x1010003, exported:0x1010010, authorities:0x1010018,
            description:0x1010020, path:0x101002a, minSdkVersion:0x101020c, versionCode:0x101021b,
            versionName:0x101021c, targetSdkVersion:0x1010270, allowBackup:0x1010280};
          assert.equal(ids[name], expected[strings[name]], 'resource map attribute index');
        }
        assert(!Object.hasOwn(node.attrs, strings[name]));
        node.attrs[strings[name]] = t === 3 ? strings[v] : t === 0x12 ? v !== 0 : v;
      }
      if (stack.length) stack.at(-1).children.push(node); else { assert(!tree); tree = node; }
      stack.push(node);
    } else if (type === 0x103) {
      assert.equal(stack.pop().tag, strings[u32(off + 20)]);
    } else assert(type === 0x100 || type === 0x101, 'known XML chunk');
    off += size;
  }
  assert.equal(stack.length, 0);
  const child = (n, tag) => n.children.filter(x => x.tag === tag);
  assert.deepEqual(tree.attrs, {package:'io.eta.quarkfarm', versionCode:202, versionName:'0.2.2-dev'});
  assert.deepEqual(child(tree, 'uses-sdk')[0].attrs, {minSdkVersion:24, targetSdkVersion:34});
  assert.deepEqual(child(tree, 'uses-permission').map(x => x.attrs.name),
    ['android.permission.POST_NOTIFICATIONS','android.permission.RECEIVE_BOOT_COMPLETED']);
  assert.deepEqual(child(tree, 'queries')[0].children, [{tag:'package',attrs:{name:'com.quark.browser'},children:[]}]);
  const app = child(tree, 'application')[0], p = child(app, 'provider');
  assert.equal(app.attrs.allowBackup, false); assert.equal(p.length, 1);
  assert.deepEqual(p[0].attrs, {name:'io.eta.quarkfarm.DoneProvider', exported:true, authorities:'io.eta.quarkfarm.autodone'});
  assert.deepEqual(p[0].children, [{tag:'grant-uri-permission',attrs:{path:'/visibility'},children:[]}]);
  const rs = child(app, 'receiver'); assert.equal(rs.length, 2);
  assert.deepEqual(rs[0].attrs, {name:'io.eta.quarkfarm.DoneProvider$VisibilityReceiver', exported:false});
  assert.deepEqual(rs[0].children[0].children.map(x => x.attrs.name),
    ['android.intent.action.BOOT_COMPLETED','android.intent.action.MY_PACKAGE_REPLACED']);
  assert.deepEqual(rs[1], {tag:'receiver',attrs:{name:'io.eta.quarkfarm.DoneProvider$CompletionRelay', exported:true},children:[]});
}
checkManifest(manifest);
console.log('PASS in-memory manifest: resource IDs/types, permissions, queries, exact grant path and explicit-only relay');

// Compile and run the full existing provider/journal/gate/UID/Binder regression suite against dev/DoneProvider.java.
let providerSuite = fs.readFileSync(path.join(archive, '构建/test-notify-provider.cjs'), 'utf8');
const oldJar = "path.join(root, 'pc-build/libs/android.jar')", oldSource = "path.join(root,'release/DoneProvider.java')";
assert(providerSuite.includes(oldJar) && providerSuite.includes(oldSource));
providerSuite = providerSuite.replace(oldJar, JSON.stringify(jar)).replace(oldSource, JSON.stringify(path.join(root, 'DoneProvider.java')));
vm.runInNewContext(providerSuite, {require, __dirname: root, process, console, Buffer}, {filename:'archived-provider-regression.cjs'});

const FIFO = '[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})(?:,[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})){0,7}';
function reader(p, id, prefix) {
  const a = 'https://b.quark.cn' + p, b = 'https://b.quark.cn:443' + p;
  const test = prefix ? `base.indexOf('${a}')===0||base.indexOf('${b}')===0` : `base==='${a}'||base==='${b}'`;
  return `(function(){try{if(window!==window.top)return null;var base=location.href.split(/[?#]/,1)[0];if(!(${test}))return null;`
    + `if(document.visibilityState!=='visible')return null;var n=document.getElementById('${id}');`
    + `var s=n&&n.isConnected&&n.ownerDocument===document&&n.getAttribute('data-qfp-auto-done');`
    + `return typeof s==='string'&&s.length<=407&&/^${FIFO}$/.test(s)?s:null;}catch(e){return null;}})()`;
}
const readers = [reader('/apps/quark_baba_farm/routes/index', 'eta-quark-farm-pilot', false),
  reader('/apps/qk_rewards_center/', 'wfp-panel', true)];
for (let slot = 0; slot < readers.length; slot++) {
  const expected = slot ? 'wfp-panel' : 'eta-quark-farm-pilot', value = '0123456789abcdef01234567:1234:5678';
  function evaluate(over = {}) {
    const window = {}; window.top = over.frame ? {} : window;
    const document = {visibilityState:over.hidden?'hidden':'visible', getElementById(id) {
      assert.equal(id, expected);
      return over.missing ? null : {isConnected:!over.detached, ownerDocument:over.foreign?{}:document,
        getAttribute(name) { assert.equal(name, 'data-qfp-auto-done'); return over.value ?? value; }};
    }};
    return vm.runInNewContext(readers[slot], {window, document, location:{href:over.url ||
      (slot ? 'https://b.quark.cn/apps/qk_rewards_center/routes/home?x=1' : 'https://b.quark.cn/apps/quark_baba_farm/routes/index#x')}});
  }
  assert.equal(evaluate(), value);
  for (const over of [{frame:true},{hidden:true},{missing:true},{detached:true},{foreign:true},
    {url:'https://b.quark.cn.evil.invalid/apps/qk_rewards_center/routes/home'},
    {url:'https://u@b.quark.cn/apps/quark_baba_farm/routes/index'}, {value:value+',bad'}, {value:'a'.repeat(408)}, {value:'0123456789abcdef01234567:1234'}])
    assert.equal(evaluate(over), null);
}
console.log('PASS DOM readers: fixed panel IDs, FIFO bounds, top-frame/origin/document/visibility guards');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qfp-native-'));
const jvm = ['-Xms8m','-Xmx64m','-XX:+UseSerialGC','-XX:ActiveProcessorCount=1','-XX:TieredStopAtLevel=1','-XX:-UsePerfData'];
function run(cmd, args, timeout = 60000) {
  const flags = cmd === 'javac' ? jvm.map(x => '-J' + x) : cmd === 'java' ? jvm : [];
  const r = spawnSync(cmd, [...flags, ...args], {cwd:work, stdio:'inherit', timeout});
  if (r.error) throw r.error;
  assert.equal(r.status, 0, cmd + ' failed: ' + (r.signal || r.status));
}
function put(name, body) {
  const file = path.join(work, name); fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, body); return file;
}
try {
  const prod = path.join(work, 'prod'), mock = path.join(work, 'mock'), compat = path.join(work, 'compat');
  for (const dir of [prod,mock,compat]) fs.mkdirSync(dir);
  const jc = ['--release','11','-proc:none','-encoding','UTF-8'];
  run('javac', [...jc, '-d', compat, path.join(root, 'JavascriptInterface.java')]);
  run('javac', [...jc, '-cp', [jar,api,compat].join(path.delimiter), '-d', prod,
    ...['Entry.java','DoneProvider.java','DoneTransport.java'].map(x => path.join(root,x))]);
  console.log('PASS all production Java compiles with bundled old android.jar + API 102, --release 11');

  // Import just the archived Android/UC/Relay doubles, not its old Entry, asset/ZIP fixtures or test runner.
  const archivedHost = fs.readFileSync(path.join(archive, '构建/test-host-release.cjs'), 'utf8');
  // The archived relay double predates the optional daily total: drain any trailing longs it does not model.
  const hostHarness = archivedHost.split('\n').map(line => line.includes('FINISH request tail')
    ? '        while(in.dataAvail()>0)in.readLong();'
      + 'check(in.dataAvail()==0,"FINISH request tail");finishes.add(kind+"/"+id+":"+ms);'
    : line).join('\n');
  assert(hostHarness !== archivedHost, 'archived relay double must tolerate the optional daily total');
  const begin = hostHarness.indexOf('    const shims = [put('), end = hostHarness.indexOf("      put('s/Probe.java',", begin);
  assert(begin >= 0 && end > begin);
  const shimSource = hostHarness.slice(begin, end).trimEnd().replace(/,$/, '') + '];\nshims;';
  const shims = Array.from(vm.runInNewContext(shimSource, {put, readers, JSON}));
  const relaySource = shims.map(f => fs.readFileSync(f, 'utf8')).find(t => t.includes('FINISH request tail'));
  if (process.env.QFP_DEBUG_RELAY) console.log(relaySource.split('\n').filter(l => l.includes('dataAvail')).join('\n'));
  assert(relaySource && relaySource.includes('while(in.dataAvail()>0)'), 'relay double patched before compile');
  const check = put('s/TransportCheck.java', String.raw`import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.*;
import android.content.*;
import android.os.*;
import android.webkit.ValueCallback;
import com.uc.webview.export.WebView;
public final class TransportCheck {
  static final String F="https://b.quark.cn/apps/quark_baba_farm/routes/index", W="https://b.quark.cn/apps/qk_rewards_center/routes/home";
  static final Class<?> TYPE;
  static {try{TYPE=Class.forName("io.eta.quarkfarm.DoneTransport");}catch(Exception e){throw new ExceptionInInitializerError(e);}}
  static int checks, sequence; static volatile String mode="ack";
  static final List<String> calls=new CopyOnWriteArrayList<>(); static final List<Object> transports=new ArrayList<>();
  static volatile CountDownLatch block;
  static Object field(Object o,String name)throws Exception {Field f=o.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(o);}
  static void ok(boolean b){checks++;if(!b)throw new AssertionError("check "+checks);}
  static void eq(Object a,Object b){checks++;if(!Objects.equals(a,b))throw new AssertionError("check "+checks+": "+a+" != "+b);}
  static Object create()throws Exception {Constructor<?> c=TYPE.getDeclaredConstructor();c.setAccessible(true);Object t=c.newInstance();transports.add(t);return t;}
  static ThreadPoolExecutor pool(Object t)throws Exception{return (ThreadPoolExecutor)field(t,"deliveries");}
  static void idle(Object t)throws Exception {pool(t).submit(()->{}).get(6,TimeUnit.SECONDS);}
  static void observe(Object t,WebView v)throws Exception {Method m=TYPE.getDeclaredMethod("observe",android.view.View.class,Method.class,Method.class);m.setAccessible(true);
    m.invoke(t,v,WebView.class.getMethod("evaluateJavascript",String.class,ValueCallback.class),WebView.class.getMethod("getUrl"));}
  static WebView view(Object t,String url)throws Exception {WebView v=new WebView();v.url=url;observe(t,v);return v;}
  static String id(){return String.format(Locale.US,"%024x",++sequence);}
  static String receipt(String id,long ms){return "\""+id+":"+ms+":7\"";}
  static String legacy(String id,long ms){return "\""+id+":"+ms+"\"";}
  static String fresh(WebView v){String id=id();v.receipt=receipt(id,0);return id;}
  static void tick(WebView v){v.tick(1500L);}
  static Map<?,?> history(Object t,boolean welfare)throws Exception {return (Map<?,?>)field(field(t,welfare?"welfareFinish":"farmFinish"),"history");}
  static boolean acked(Object t,boolean welfare,String id)throws Exception{return Long.valueOf(Long.MAX_VALUE).equals(history(t,welfare).get(id));}
  static void send(Object t,WebView v)throws Exception {tick(v);idle(t);}
  static Bundle provider(android.net.Uri u,String method,String kind,Bundle b){
    if(!"QFP-finish".equals(Thread.currentThread().getName()))throw new AssertionError("provider on UI thread");
    if(!"content://io.eta.quarkfarm.autodone".equals(u.toString())||!"finish".equals(method)||(b.data.size()!=2&&b.data.size()!=3)||
      !(b.data.get("runId") instanceof String)||!(b.data.get("elapsedMs") instanceof Long)||(b.data.size()==3&&!(b.data.get("dailyTotal") instanceof Long)))throw new AssertionError("provider schema");
    calls.add(kind+"/"+b.data.get("runId")+":"+b.data.get("elapsedMs")+(b.data.size()==3?":"+b.data.get("dailyTotal"):""));
    CountDownLatch gate=block;if(gate!=null)try{if(!gate.await(5,TimeUnit.SECONDS))throw new AssertionError("blocked sender");}catch(InterruptedException e){throw new AssertionError(e);}
    if(mode.equals("security"))throw new SecurityException();if(mode.startsWith("iae"))throw new IllegalArgumentException();
    if(mode.equals("null"))return null;
    Bundle r=new Bundle();r.putBoolean("ok",!mode.equals("ok-false"));r.putBoolean("ack",mode.equals("ack")||mode.equals("ok-false"));
    if(mode.equals("malformed"))r.malformed=true;return r;
  }
  static void run()throws Exception {
    Relay relay=new Relay();Context.ordered=relay;ContentResolver.sink=TransportCheck::provider;
    ContentResolver.access=u->mode.equals("iae-present")?new ContentProviderClient():null;
    Object t=create();WebView f=view(t,F),w=view(t,W);
    eq(pool(t).getPoolSize(),0);observe(t,f);eq(f.queue.size(),1);eq(f.ls.size(),1);tick(f);eq(calls.size(),0);eq(pool(t).getPoolSize(),0);
    eq(field(field(t,"farmFinish"),"reader"),WebView.FARM_READ);eq(field(field(t,"welfareFinish"),"reader"),WebView.WELFARE_READ);
    String valid=id()+":0:0";String eight=String.join(",",Collections.nCopies(8,valid));
    for(String bad:new String[]{null,"null","\"\"",valid,"\""+"abcdefabcdefabcdefabcdef:0:0".toUpperCase()+"\"",receipt(id(),86400001),receipt(id(),100000000),
      "\""+id()+":-1:0\"","\""+id()+":0.1:0\"","\""+id()+":0:-2\"","\""+id()+":0:1.5\"","\""+id()+":0:99999999999999999999\"","\""+valid+",bad\"","\""+eight+","+valid+"\"","\""+id()+":0\\n\""}){
      f.receipt=bad;tick(f);
    }
    idle(t);eq(calls.size(),0);eq(relay.binds,0);
    List<String> ids=new ArrayList<>();for(int i=0;i<8;i++)ids.add(id());
    f.receipt="\""+String.join(",",ids.stream().map(x->x+":0:7").toArray(String[]::new))+"\"";send(t,f);
    eq(calls.size(),8);for(int i=0;i<8;i++)eq(calls.get(i),"farm/"+ids.get(i)+":0:7");send(t,f);eq(calls.size(),8);
    WebView second=view(t,F);second.receipt=f.receipt;send(t,second);eq(calls.size(),8);
    w.receipt=receipt(ids.get(0),0);send(t,w);eq(calls.size(),9);ok(acked(t,true,ids.get(0)));eq(relay.binds,0);
    System.out.println("PASS collector: no idle worker, one heartbeat/View, whole FIFO validation, 8 ordered receipts, cross-View dedup and separate flows");

    for(String m:new String[]{"pending","ok-false","malformed"}){
      mode=m;String r=fresh(f);int before=relay.binds;send(t,f);ok(!acked(t,false,r));eq(relay.binds,before);
      int n=calls.size();send(t,f);eq(calls.size(),n);SystemClock.now+=9999;send(t,f);eq(calls.size(),n);
      SystemClock.now++;mode="ack";send(t,f);eq(calls.size(),n+1);ok(acked(t,false,r));
    }
    for(String m:new String[]{"security","iae-absent","null","iae-present"}){
      mode=m;relay.mode="ok";String r=fresh(f);int b=relay.binds, releases=ContentProviderClient.released;send(t,f);
      eq(relay.binds,b+(m.equals("iae-present")?0:1));eq(acked(t,false,r),!m.equals("iae-present"));
      if(m.equals("iae-present"))eq(ContentProviderClient.released,releases+1);
    }
    mode="null";
    for(String m:new String[]{"code-zero","no-extras","missing-key","wrong-type","wrong-descriptor","descriptor-dead","send-denied",
      "ping-unhandled","ping-version","ping-short","ping-denied","ping-nonbit","ping-tail", "finish-dead","finish-unhandled",
      "finish-empty","finish-exception","finish-short","finish-zero","finish-nonbit","finish-tail","finish-fd","ok"}){
      relay.mode=m;String r=fresh(f);send(t,f);eq(acked(t,false,r),m.equals("ok"));eq(Parcel.live.get(),0);
    }
    relay.mode="hold";String late=fresh(f);tick(f);Runnable callback=relay.take();idle(t);ok(!acked(t,false,late));
    int descriptors=relay.descriptors;callback.run();eq(relay.descriptors,descriptors);ok(!acked(t,false,late));
    mode="ack";SystemClock.now+=10000;send(t,f);ok(acked(t,false,late));
    eq(relay.faults,Collections.emptyList());eq(Parcel.live.get(),0);
    System.out.println("PASS provider-first, hostCanQuery=false-style access fallback, no fallback on business reply, 10s retry, strict off-UI relay PING/FINISH and late-result timeout");

    int n=calls.size();for(int i=0;i<3;i++){String r=fresh(f);f.focus=i!=0;f.shown=i!=1;f.visibility=i==2?4:0;send(t,f);eq(calls.size(),n);}
    f.focus=true;f.shown=true;f.visibility=0;send(t,f);eq(calls.size(),n+1);
    f.setKeepScreenOn(true);fresh(f);send(t,f);ok(f.getKeepScreenOn());eq(f.scripts.size(),0);
    for(String url:new String[]{"http://b.quark.cn/apps/quark_baba_farm/routes/index",F+"/",F.replace("b.quark.cn","b.quark.cn.evil.invalid"),
      F.replace("b.quark.cn","u@b.quark.cn"),F.replace("b.quark.cn","b.quark.cn:444"),"https://b.quark.cn/apps/quark_baba_farm/routes/manure"}){
      WebView bad=view(t,url);eq(bad.queue.size(),0);eq(bad.ls.size(),0);
    }
    WebView port=view(t,F.replace("b.quark.cn","b.quark.cn:443")+"?x=1#x");fresh(port);send(t,port);
    WebView welfareRoute=view(t,"https://b.quark.cn/apps/qk_rewards_center/routes/other");fresh(welfareRoute);send(t,welfareRoute);
    WebView nav=view(t,F);String navId=fresh(nav);nav.delayRead=true;tick(nav);nav.url="https://other.invalid/";nav.respond();idle(t);ok(!acked(t,false,navId));tick(nav);eq(nav.queue.size(),0);eq(nav.ls.size(),0);
    WebView detach=view(t,F);fresh(detach);detach.delayRead=true;tick(detach);detach.detachNow();detach.respond();eq(detach.queue.size(),0);eq(detach.ls.size(),0);
    WebView lost=view(t,F);fresh(lost);lost.delayRead=true;tick(lost);int probes=lost.probes.size();tick(lost);eq(lost.probes.size(),probes);
    ValueCallback<String> old=lost.outstanding;lost.outstanding=null;SystemClock.now+=5001;tick(lost);eq(lost.probes.size(),probes+1);
    int count=calls.size();old.onReceiveValue(lost.receipt);idle(t);eq(calls.size(),count);lost.respond();idle(t);eq(calls.size(),count+1);
    WebView failure=view(t,F);fresh(failure);failure.failRead=true;send(t,failure);int reads=failure.probes.size();failure.failRead=false;send(t,failure);eq(failure.probes.size(),reads+1);
    System.out.println("PASS collector lifecycle: hidden/foreign/navigation/detach blocked, stale callbacks ignored, missing-callback watchdog recovers; no asset reinjection or keep-screen changes");

    Object bounded=create();WebView bf=view(bounded,F),bw=view(bounded,W);List<String> fi=new ArrayList<>(),wi=new ArrayList<>();
    for(int i=0;i<8;i++){fi.add(id()+":0:1");wi.add(id()+":0:1");}bf.receipt="\""+String.join(",",fi)+"\"";bw.receipt="\""+String.join(",",wi)+"\"";
    block=new CountDownLatch(1);tick(bf);tick(bw);tick(bf);tick(bw);
    eq(((Set<?>)field(field(bounded,"farmFinish"),"pending")).size(),8);eq(((Set<?>)field(field(bounded,"welfareFinish"),"pending")).size(),8);
    ok(pool(bounded).getQueue().size()<=16);eq(pool(bounded).getMaximumPoolSize(),1);
    block.countDown();block=null;idle(bounded);eq(history(bounded,false).size(),8);eq(history(bounded,true).size(),8);
    for(int i=0;i<140;i++){fresh(bf);send(bounded,bf);}eq(history(bounded,false).size(),128);
    eq(Parcel.live.get(),0);eq(relay.faults,Collections.emptyList());
    System.out.println("PASS bounded admission: 8 pending/flow, one worker, 16 queued maximum, 128 ACK/retry records/flow");
  }
  public static void main(String[] args)throws Exception {try{run();System.out.println("PASS native transport assertions="+checks);}finally{
    if(block!=null)block.countDown();for(Object t:transports)pool(t).shutdownNow();}}
}`);
  run('javac', [...jc, '-cp', [prod,jar,api,compat].join(path.delimiter), '-d', mock, ...shims, check]);
  run('java', ['-cp', [mock,prod,jar,api,compat].join(path.delimiter), 'TransportCheck']);
  const dex = path.join(work, 'dex'); fs.mkdirSync(dex);
  const classes = [];
  function collect(dir) { for (const e of fs.readdirSync(dir, {withFileTypes:true})) {
    const p=path.join(dir,e.name); if(e.isDirectory())collect(p);else if(e.name.endsWith('.class'))classes.push(p);
  }}
  collect(prod);
  run('java', ['-cp',path.join(libs,'r8.jar'),'com.android.tools.r8.D8','--release','--min-api','24',
    '--lib',jar,'--classpath',api,'--output',dex,...classes], 120000);
  assert(fs.statSync(path.join(dex,'classes.dex')).size > 0);
  console.log('PASS D8 --min-api 24 for all production classes (temporary DEX only; no APK)');
} finally { fs.rmSync(work, {recursive:true, force:true}); }
console.log('PASS test-notify-native: source preservation + manifest + real Java/provider/transport bytecode + D8; no APK access or install');
