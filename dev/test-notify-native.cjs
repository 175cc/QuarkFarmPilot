'use strict';
// Offline native regression gate. Reads source/JARs only; no APK reads, install, network or device actions.
// Reuse the frozen provider tests and Android doubles, never an old Entry implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const vm = require('node:vm'), crypto = require('node:crypto');
const {spawnSync, execFileSync} = require('node:child_process');
const root = __dirname;
const fixtures = path.join(root, 'legacy-fixtures');
const libs = process.env.LIBS || path.join(root, 'pc-build/libs');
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
assert.ok(entry.includes('public static final class DoneBridge'), 'native completion wake-up bridge exists');
assert.ok(entry.includes('public void autoDone()') && entry.includes('transport.requestScan(live)'), 'bridge wakes guarded receipt scan');
assert.ok(entry.includes('addDoneBridge(view,') && entry.includes('QfpDone') && entry.includes('doneTransport);'), 'active WebView receives completion bridge');
assert.ok(transport.includes('boolean requestScan(View view)') && transport.includes('session.readDone(view)'), 'wake-up does an immediate guarded DOM read');
assert.ok(transport.includes('outcome = "host_notify";\n                ok = postHostNotification(app, kind, id, elapsed, daily);'), 'completion is posted directly from host identity');
assert.ok(transport.includes('host.checkSelfPermission("android.permission.POST_NOTIFICATIONS")') && transport.includes('nm.getActiveNotifications()'), 'host sender respects host permission and confirms its own notification');
const farm = fs.readFileSync(path.join(root, 'farm.js'), 'utf8');
const welfare = fs.readFileSync(path.join(root, 'welfare.js'), 'utf8');
assert.equal((farm.match(/v0\.1\.169/g) || []).length, 1, 'farm source carries dev 0.1.169');
assert.doesNotMatch(farm, /v0\.1\.167/, 'farm source has no pre-stable version');
assert.equal((welfare.match(/const VERSION = '0\.5\.67';/g) || []).length, 1, 'welfare source carries dev 0.5.67');
assert.doesNotMatch(welfare, /const VERSION = '0\.5\.62';/, 'welfare source has no pre-stable version');
assert.ok(welfare.includes('window.QfpDone.autoDone()'), 'welfare completion also wakes the native transport');
assert.ok(welfare.includes("return 'WFP_REUSED';"), 'same-document welfare injection reuses one runtime');
assert.equal((entry.match(/startWelfarePoller\(view, eval, url\)/g) || []).length, 1, 'one conditional welfare logger start site');
assert.match(entry, /private void startWelfarePoller\(View view, Method eval, Method url\)/, 'welfare poller can re-arm native receipt collector');
assert.ok(entry.includes('Re-observe idempotently so the native DOM receipt poll remains alive without QfpDone'), 'welfare poller re-observes collector without bridge dependency');
assert.match(entry, /if \(isWelfare\(current\) && .*WFP_READY.*\.equals\(value\)\) startWelfarePoller\(view, eval, url\);/, 'only a newly created welfare runtime starts a state logger');
assert.ok(farm.includes('window.QfpDone.autoDone()'), 'normal completion wakes native transport');
assert.ok(farm.includes('const PILOT_REFRESH_DELAY_MS = 6000'), 'refresh grace gives completion delivery time');
const providerText = provider.toString('utf8');
const reference = JSON.parse(fs.readFileSync(path.join(fixtures, 'provider-reference.json'), 'utf8'));
// Same audited core; the only intended difference is the optional daily total in the receipt frame and text.
for (const invariant of ['private static boolean hostOrSelf(Context c, int uid)',
  'private static final class CompletionEndpoint extends Binder',
  'public static final class CompletionRelay extends BroadcastReceiver',
  'private static final class Journal {', 'static boolean inWindow(long start, long elapsed, long now)'])
  assert.ok(providerText.includes(invariant) && reference.invariants.includes(invariant), invariant);
assert.ok(providerText.includes('dailyTotal'), 'daily metric extension exists');
assert.ok(providerText.length - reference.length < 2600, 'provider stays close to the audited reference');
assert.doesNotMatch(transport, /\bhook\(|addJavascriptInterface|loadScript|setKeepScreenOn|localStorage|sessionStorage|startActivity|URLConnection/);
assert.equal((transport.match(/\beval\.invoke\(/g) || []).length, 1);
const build = fs.readFileSync(path.join(root, 'build.sh'), 'utf8');
assert.match(build, /Entry\.java DoneProvider\.java DoneTransport\.java/);
assert.match(build, /node test-notify-native\.cjs/);
assert.doesNotMatch(build, /unzip|apktool|jadx|adb|pm install/);
console.log('PASS direct completion wake-up + guarded receipt read; DoneProvider audited core invariants + optional daily-total extension');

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
          const expected = {label:0x1010001, icon:0x1010002, name:0x1010003, exported:0x1010010,
            authorities:0x1010018, description:0x1010020, path:0x101002a, minSdkVersion:0x101020c,
            versionCode:0x101021b, versionName:0x101021c, targetSdkVersion:0x1010270, allowBackup:0x1010280};
          assert.equal(ids[name], expected[strings[name]], 'resource map attribute index');
          if (strings[name] === 'icon') {
            assert.equal(t, 0x01, 'android:icon is TYPE_REFERENCE');
            assert.equal(v, 0x7f020000, 'android:icon points at drawable/ic_launcher');
          }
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
  assert.deepEqual(tree.attrs, {package:'io.eta.quarkfarm', versionCode:216, versionName:'0.2.16'});
  assert.deepEqual(child(tree, 'uses-sdk')[0].attrs, {minSdkVersion:24, targetSdkVersion:34});
  assert.deepEqual(child(tree, 'uses-permission').map(x => x.attrs.name),
    ['android.permission.POST_NOTIFICATIONS','android.permission.RECEIVE_BOOT_COMPLETED']);
  assert.deepEqual(child(tree, 'queries')[0].children, [{tag:'package',attrs:{name:'com.quark.browser'},children:[]}]);
  const app = child(tree, 'application')[0], p = child(app, 'provider');
  assert.equal(app.attrs.icon, 0x7f020000, 'application icon resource reference');
  assert.equal(app.attrs.allowBackup, false); assert.equal(p.length, 1);
  assert.deepEqual(p[0].attrs, {name:'io.eta.quarkfarm.DoneProvider', exported:true, authorities:'io.eta.quarkfarm.autodone'});
  assert.deepEqual(p[0].children, [{tag:'grant-uri-permission',attrs:{path:'/visibility'},children:[]}]);
  const rs = child(app, 'receiver'); assert.equal(rs.length, 2);
  assert.deepEqual(rs[0].attrs, {name:'io.eta.quarkfarm.DoneProvider$VisibilityReceiver', exported:false});
  assert.deepEqual(rs[0].children[0].children.map(x => x.attrs.name),
    ['android.intent.action.BOOT_COMPLETED','android.intent.action.MY_PACKAGE_REPLACED']);
  assert.deepEqual(rs[1], {tag:'receiver',attrs:{name:'io.eta.quarkfarm.DoneProvider$CompletionRelay', exported:true},children:[
    {tag:'intent-filter',attrs:{},children:[{tag:'action',attrs:{name:'io.eta.quarkfarm.action.AUTO_DONE_BIND'},children:[]}]}]});
}
checkManifest(manifest);
console.log('PASS in-memory manifest: resource IDs/types, permissions, queries, exact grant path and explicit-only relay');

// Build and inspect resources.arsc directly; no APK or generated PNG is needed for this gate.
const arsc = execFileSync('python3', ['-B', '-c',
  'import runpy,sys; p=runpy.run_path(sys.argv[1],run_name="qfp_icon_resources"); a=p["build_arsc"](); assert a==p["build_arsc"](); sys.stdout.buffer.write(a)',
  path.join(root, 'icon_resources.py')]);
function checkResources(buf) {
  const u16 = n => buf.readUInt16LE(n), u32 = n => buf.readUInt32LE(n);
  function pool(off) {
    assert.equal(u16(off), 1); assert.equal(u16(off + 2), 28);
    const count = u32(off + 8), start = u32(off + 20);
    return Array.from({length: count}, (_, i) => {
      const at = off + start + u32(off + 28 + 4 * i);
      const chars = buf[at], bytes = buf[at + 1];
      assert.equal(buf[at + 2 + bytes], 0);
      return buf.toString('utf8', at + 2, at + 2 + bytes).slice(0, chars);
    });
  }
  assert.equal(u16(0), 2); assert.equal(u16(2), 12); assert.equal(u32(4), buf.length);
  assert.equal(u32(8), 1, 'resources.arsc packageCount');
  const global = pool(12), packageAt = 12 + u32(12 + 4);
  assert.deepEqual(global, [
    'res/drawable-mdpi/ic_launcher.png', 'res/drawable-hdpi/ic_launcher.png',
    'res/drawable-xhdpi/ic_launcher.png', 'res/drawable-xxhdpi/ic_launcher.png',
    'res/drawable-xxxhdpi/ic_launcher.png'
  ]);
  assert.equal(u16(packageAt), 0x0200); assert.equal(u16(packageAt + 2), 288);
  assert.equal(u32(packageAt + 8), 0x7f, 'resources package id');
  assert.equal(packageAt + u32(packageAt + 4), buf.length, 'package reaches table end');
  const typePool = pool(packageAt + 288), typePoolSize = u32(packageAt + 288 + 4);
  const keyAt = packageAt + 288 + typePoolSize, keyPool = pool(keyAt);
  assert.deepEqual(typePool, ['attr', 'drawable']);
  assert.deepEqual(keyPool, ['ic_launcher']);
  let at = keyAt + u32(keyAt + 4);
  assert.equal(u16(at), 0x0202); assert.equal(buf[at + 8], 2); assert.equal(u32(at + 12), 1);
  at += u32(at + 4);
  const densities = [];
  while (at < packageAt + u32(packageAt + 4)) {
    assert.equal(u16(at), 0x0201); assert.equal(u16(at + 2), 84);
    assert.equal(buf[at + 8], 2); assert.equal(u32(at + 12), 1);
    assert.equal(u32(at + 16), 88, 'entriesStart is headerSize+offset-array');
    assert.equal(u32(at + 20), 64, 'ResTable_config size');
    densities.push(u16(at + 34));
    assert.equal(u32(at + 84), 0, 'entry offset for ic_launcher');
    const entry = at + 88;
    assert.equal(u16(entry), 8); assert.equal(u32(entry + 4), 0, 'key index');
    assert.equal(u16(entry + 8), 8); assert.equal(buf[entry + 11], 3, 'TYPE_STRING value');
    assert.equal(global[u32(entry + 12)],
      ['res/drawable-mdpi/ic_launcher.png', 'res/drawable-hdpi/ic_launcher.png',
        'res/drawable-xhdpi/ic_launcher.png', 'res/drawable-xxhdpi/ic_launcher.png',
        'res/drawable-xxxhdpi/ic_launcher.png'][densities.length - 1]);
    at += u32(at + 4);
  }
  assert.deepEqual(densities, [160, 240, 320, 480, 640]);
  assert.equal(at, packageAt + u32(packageAt + 4));
}
checkResources(arsc);
console.log('PASS in-memory resources.arsc: package 0x7f, drawable 0x02/entry 0, five density paths, entriesStart=88');

const packSource = fs.readFileSync(path.join(root, 'pack.py'), 'utf8');
assert.match(packSource, /MODULE_VERSION_CODE = 216/);
assert.match(packSource, /MODULE_VERSION_NAME = "0.2.16"/);
assert.match(packSource, /FARM_VERSION = "0\.1\.169"/);
assert.match(packSource, /WELFARE_VERSION = "0\.5\.67"/);
const packedFarm = execFileSync('python3', ['-B', '-c',
  'import runpy,sys; p=runpy.run_path(sys.argv[1],run_name="qfp_pack"); sys.stdout.buffer.write(p["asset_bytes"]("farm.js"))',
  path.join(root, 'pack.py')]);
const packedWelfare = execFileSync('python3', ['-B', '-c',
  'import runpy,sys; p=runpy.run_path(sys.argv[1],run_name="qfp_pack"); sys.stdout.buffer.write(p["asset_bytes"]("welfare.js"))',
  path.join(root, 'pack.py')]);
assert.deepEqual(packedFarm, fs.readFileSync(path.join(root, 'farm.js')), 'farm APK asset is source bytes');
assert.deepEqual(packedWelfare, fs.readFileSync(path.join(root, 'welfare.js')), 'welfare APK asset is source bytes');
console.log('PASS pack asset adapter: source versions are validated and copied byte-for-byte');

// Exercise the forward packer with temporary source/icon files and a Zip recorder.
// No APK/ZIP is opened or read back; the recorder observes each write as it occurs.
const zipCheck = JSON.parse(execFileSync('python3', ['-B', '-c', String.raw`import json,os,pathlib,runpy,shutil,sys,tempfile,zipfile
pack=pathlib.Path(sys.argv[1]).resolve(); source=pack.parent
loaded=runpy.run_path(str(pack),run_name="qfp_pack_zip")
# runpy returns a separate dict; patch the functions' actual global namespace.
p=loaded["pack_apk"].__globals__
records=[]
class Cursor:
    def __init__(self, owner): self.owner=owner
    def tell(self): return self.owner.offset
class Recorder:
    opened=0
    def __init__(self, filename, mode="r", compression=zipfile.ZIP_STORED):
        assert mode == "w"; self.filename=filename; self.compression=compression
        self.offset=0; self.fp=Cursor(self); self.records=[]; Recorder.last_records=self.records; Recorder.opened+=1
    def __enter__(self): return self
    def __exit__(self, *args): return False
    def writestr(self, info, data=None):
        if isinstance(info, zipfile.ZipInfo):
            name=info.filename; extra=info.extra; ctype=info.compress_type
        else:
            name=info; extra=b""; ctype=self.compression
        if isinstance(data, str): data=data.encode("utf-8")
        data=data or b""
        data_offset=self.offset+30+len(name.encode("utf-8"))+len(extra)
        self.records.append({"kind":"writestr","name":name,"compressType":ctype,"extra":extra.hex(),"dataOffset":data_offset,"dataHex":data.hex() if name=="resources.arsc" else None})
        self.offset=data_offset+len(data)
    def write(self, filename, arcname=None):
        name=arcname or pathlib.Path(filename).name; size=os.path.getsize(filename)
        self.records.append({"kind":"write","name":name,"source":str(filename),"size":size})
        self.offset += 30+len(name.encode("utf-8"))+size

def copy_sources(dst):
    for name in ("farm.js","welfare.js","manure.js"):
        shutil.copyfile(source/name, dst/name)

def make_tree(dst, complete):
    dst.mkdir(parents=True, exist_ok=True); copy_sources(dst)
    (dst/"classes.dex").write_bytes(b"dex")
    for index, relative in enumerate(p["_ICON_RESOURCES"].ICON_FILES):
        if complete or index != 4:
            target=dst/relative; target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"\\x89PNG\\r\\n\\x1a\\nqfp-"+bytes((index,)))

with tempfile.TemporaryDirectory() as temp:
    temp=pathlib.Path(temp); missing=temp/"missing"; make_tree(missing, False)
    p["BASE_DIR"]=missing; zipfile.ZipFile=Recorder
    try:
        p["pack_apk"](missing/"classes.dex", missing/"missing.apk")
    except FileNotFoundError as error:
        missing_message=str(error)
    else:
        raise AssertionError("pack_apk accepted missing launcher PNG")
    if Recorder.opened != 0: raise AssertionError("missing icon opened an output archive")
    complete=temp/"complete"; make_tree(complete, True); p["BASE_DIR"]=complete
    p["pack_apk"](complete/"classes.dex", complete/"complete.apk")
    print(json.dumps({"missingMessage":missing_message,"opened":Recorder.opened,"records":Recorder.last_records}))`, path.join(root, 'pack.py')], {encoding:'utf8'}));
assert.match(zipCheck.missingMessage, /all five launcher PNGs are required/);
assert.match(zipCheck.missingMessage, /drawable-xxxhdpi\/ic_launcher\.png/);
assert.equal(zipCheck.opened, 1, 'one forward recorder archive');
const names = zipCheck.records.map(x => x.name);
assert.ok(names.includes('AndroidManifest.xml') && names.includes('resources.arsc'));
assert.deepEqual(names.filter(x => x.match(/^res\/drawable-.+\/ic_launcher\.png$/)), [
  'res/drawable-mdpi/ic_launcher.png', 'res/drawable-hdpi/ic_launcher.png',
  'res/drawable-xhdpi/ic_launcher.png', 'res/drawable-xxhdpi/ic_launcher.png',
  'res/drawable-xxxhdpi/ic_launcher.png'
]);
const resourceRecord = zipCheck.records.find(x => x.name === 'resources.arsc');
assert.equal(resourceRecord.compressType, 0, 'resources.arsc is ZIP_STORED');
assert.equal(resourceRecord.dataOffset % 4, 0, 'resources.arsc data offset is 4-byte aligned');
const extraBytes = Buffer.from(resourceRecord.extra, 'hex');
const extraId = extraBytes.readUInt16LE(0), extraLength = extraBytes.readUInt16LE(2);
assert.equal(extraId, 0xd935, 'alignment field id');
assert.equal(resourceRecord.extra.length / 2, extraLength + 4, 'alignment extra field length');
checkResources(Buffer.from(resourceRecord.dataHex, 'hex'));
console.log('PASS forward pack recorder: missing icon fails before output; all five PNGs, STORED resources.arsc and 0xD935 alignment observed');

// Compile and run the full existing provider/journal/gate/UID/Binder regression suite against dev/DoneProvider.java.
let providerSuite = fs.readFileSync(path.join(fixtures, 'test-notify-provider.cjs'), 'utf8');
const oldJar = "path.join(root, 'pc-build/libs/android.jar')", oldSource = "path.join(root,'release/DoneProvider.java')";
assert(providerSuite.includes(oldJar) && providerSuite.includes(oldSource));
providerSuite = providerSuite.replace(oldJar, JSON.stringify(jar)).replace(oldSource, JSON.stringify(path.join(root, 'DoneProvider.java')));
providerSuite = providerSuite.replace(
  'eq(out.dataAvail(),4);int bit=out.readInt();eq(out.dataAvail(),0);return bit;',
  'check(out.dataAvail()>=4,"short relay result");int bit=out.readInt();if(code==2&&out.dataAvail()>0)out.readString();eq(out.dataAvail(),0);return bit;');
providerSuite = providerSuite.replace(
  'static Parcel body(String k,String id,long ms){Parcel p=strings(k,id);p.writeLong(ms);return p;}',
  'static Parcel body(String k,String id,long ms){Parcel p=strings(k,id);p.writeLong(ms);return p;} static Parcel bodyDaily(String k,String id,long ms,long daily){Parcel p=body(k,id,ms);p.writeLong(daily);return p;}');
providerSuite = providerSuite.replace(
  'eq(c.grants,0);eq(c.pm.queries,0);eq(nm.cancels,0);\n    System.out.println("PASS Binder/provider use one notification gate, lock and journal: duplicate, conflict, pending/recovery and concurrent finish");',
  'eq(c.grants,0);eq(c.pm.queries,0);eq(nm.cancels,0);\n    String dailyRun=id(System.currentTimeMillis(),39);int beforeDaily=nm.calls;eq(rpc(Q,2,bodyDaily("farm",dailyRun,0,777)),1);eq(nm.calls,beforeDaily+1);eq(note(17101).n.body,"耗时：00:00:00，今日获得：777肥料");\n    System.out.println("PASS Binder/provider legacy and daily-total frames, notification content, gate, journal and concurrent finish");');
vm.runInNewContext(providerSuite, {require, __dirname: root, process, console, Buffer}, {filename:'archived-provider-regression.cjs'});

const FIFO = '[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})(?:,[0-9a-f]{24}:[0-9]{1,8}:(?:-1|0|[1-9][0-9]{0,15})){0,7}';
function reader(p, id, prefix) {
  const a = 'https://b.quark.cn' + p, b = 'https://b.quark.cn:443' + p;
  const test = prefix ? `base.indexOf('${a}')===0||base.indexOf('${b}')===0` : `base==='${a}'||base==='${b}'`;
  return `(function(){try{if(window!==window.top)return null;var base=location.href.split(/[?#]/,1)[0];if(!(${test}))return null;`
    + `var n=document.getElementById('${id}');`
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
  // 回执常在后台标签/息屏时产生，隐藏状态不再是拒绝条件。
  assert.equal(evaluate({hidden:true}), value);
  for (const over of [{frame:true},{missing:true},{detached:true},{foreign:true},
    {url:'https://b.quark.cn.evil.invalid/apps/qk_rewards_center/routes/home'},
    {url:'https://u@b.quark.cn/apps/quark_baba_farm/routes/index'}, {value:value+',bad'}, {value:'a'.repeat(408)}, {value:'0123456789abcdef01234567:1234'}])
    assert.equal(evaluate(over), null);
}
console.log('PASS DOM readers: fixed panel IDs, FIFO bounds, top-frame/origin/document guards; hidden tab still readable');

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

  // Import just the frozen Android/UC/Relay doubles, not an old Entry, asset/ZIP fixture or test runner.
  const archivedHost = fs.readFileSync(path.join(fixtures, 'test-host-release.cjs'), 'utf8');
  // The archived relay double predates the optional daily total: drain any trailing longs it does not model.
  let hostHarness = archivedHost.split('\n').map(line => line.includes('FINISH request tail')
    ? '        while(in.dataAvail()>0)in.readLong();'
      + 'check(in.dataAvail()==0,"FINISH request tail");finishes.add(kind+"/"+id+":"+ms);'
    : line).join('\n');
  assert(hostHarness !== archivedHost, 'archived relay double must tolerate the optional daily total');
  hostHarness = hostHarness.replace('public boolean getBoolean(String k){if(malformed)', 'public String getString(String k,String d){Object v=data.get(k);return v instanceof String?(String)v:d;} public boolean getBoolean(String k){if(malformed)');
  const begin = hostHarness.indexOf('    const shims = [put('), end = hostHarness.indexOf("      put('s/Probe.java',", begin);
  assert(begin >= 0 && end > begin);
  const shimSource = hostHarness.slice(begin, end).trimEnd().replace(/,$/, '') + '];\nshims;';
  const shims = Array.from(vm.runInNewContext(shimSource, {put, readers, JSON}));
  // Production Entry is compiled and D8-checked above/below. The JVM harness only needs its
  // logging sink: isolate it so synthetic ACKs never pollute the phone's real qfp_log.txt.
  shims.push(put('s/io/eta/quarkfarm/Entry.java',
    'package io.eta.quarkfarm; final class Entry { static void fileLog(String message) { } }'));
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
  static long wall=System.currentTimeMillis();
  static final class Manual extends ScheduledThreadPoolExecutor {
    final Map<Runnable,Long> delayed=new LinkedHashMap<>();
    Manual(){super(1,r->{Thread t=new Thread(r,"QFP-finish");t.setDaemon(true);return t;});setMaximumPoolSize(1);}
    @Override public synchronized ScheduledFuture<?> schedule(Runnable r,long delay,TimeUnit unit){
      if(delay<=0)return super.schedule(r,0,unit);
      delayed.put(r,SystemClock.now+unit.toMillis(delay));return null;
    }
    synchronized void due(){for(Runnable r:new ArrayList<>(delayed.keySet()))if(delayed.get(r)<=SystemClock.now){delayed.remove(r);super.schedule(r,0,TimeUnit.MILLISECONDS);}}
  }
  static Object create()throws Exception {
    Object t;
    try {Constructor<?> c=TYPE.getDeclaredConstructor(ScheduledThreadPoolExecutor.class,java.util.function.LongSupplier.class,java.util.function.LongSupplier.class);
      c.setAccessible(true);t=c.newInstance(new Manual(),(java.util.function.LongSupplier)()->wall,(java.util.function.LongSupplier)()->SystemClock.now);
    } catch(NoSuchMethodException old) {Constructor<?> c=TYPE.getDeclaredConstructor();c.setAccessible(true);t=c.newInstance();}
    transports.add(t);return t;
  }
  static ThreadPoolExecutor pool(Object t)throws Exception{return (ThreadPoolExecutor)field(t,"deliveries");}
  static void idle(Object t)throws Exception {for(int i=0;i<2;i++){if(pool(t) instanceof Manual)((Manual)pool(t)).due();pool(t).submit(()->{}).get(6,TimeUnit.SECONDS);}}
  static void observe(Object t,WebView v)throws Exception {Method m=TYPE.getDeclaredMethod("observe",android.view.View.class,Method.class,Method.class);m.setAccessible(true);
    m.invoke(t,v,WebView.class.getMethod("evaluateJavascript",String.class,ValueCallback.class),WebView.class.getMethod("getUrl"));}
  static WebView view(Object t,String url)throws Exception {WebView v=new WebView();v.url=url;observe(t,v);return v;}
  static String id(){return String.format(Locale.US,"%012x%012x",wall,++sequence);}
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

    // Behavior gate: no more DOM reads after admission, including unavailable endpoint and real relay timeout.
    for(String loss:new String[]{"hide","detach","nav","timeout"}){
      Object independent=create();WebView page=view(independent,F);String run=fresh(page);
      mode="null";relay.mode=loss.equals("timeout")?"hold":"no-extras";
      int before=calls.size();tick(page);Runnable late=loss.equals("timeout")?relay.take():null;idle(independent);
      eq(calls.size(),before+1);ok(!acked(independent,false,run));
      WebView duplicate=view(independent,F);duplicate.receipt=page.receipt;send(independent,duplicate);eq(calls.size(),before+1);
      page.shown=false;page.url="https://other.invalid/";page.detachNow();duplicate.detachNow();
      if(late!=null)late.run();
      mode="ack";SystemClock.now+=10000;idle(independent); // Deliberately NO tick/requestScan.
      eq(calls.size(),before+2);ok(acked(independent,false,run));
      SystemClock.now+=10000;idle(independent);eq(calls.size(),before+2);
    }
    System.out.println("PASS autonomous retry after no endpoint/timeout and hide/detach/navigation, cross-View dedup, ACK cancels without more ticks");

    for(String m:new String[]{"pending","ok-false","malformed"}){
      mode=m;String r=fresh(f);int before=relay.binds;send(t,f);ok(!acked(t,false,r));eq(relay.binds,before);
      int n=calls.size();send(t,f);eq(calls.size(),n);SystemClock.now+=9999;send(t,f);eq(calls.size(),n);
      SystemClock.now++;mode="ack";send(t,f);eq(calls.size(),n+1);ok(acked(t,false,r));
    }
    for(String m:new String[]{"security","iae-absent","null","iae-present"}){
      mode=m;relay.mode="ok";String r=fresh(f);int b=relay.binds, releases=ContentProviderClient.released;send(t,f);
      eq(relay.binds,b+(m.equals("iae-present")?0:1));eq(acked(t,false,r),!m.equals("iae-present"));
      if(m.equals("iae-present")){eq(ContentProviderClient.released,releases+1);mode="ack";SystemClock.now+=10000;idle(t);}
    }
    mode="null";
    for(String m:new String[]{"code-zero","no-extras","missing-key","wrong-type","wrong-descriptor","descriptor-dead","send-denied",
      "ping-unhandled","ping-version","ping-short","ping-denied","ping-nonbit","ping-tail", "finish-dead","finish-unhandled",
      "finish-empty","finish-exception","finish-short","finish-zero","finish-nonbit","finish-tail","finish-fd","ok"}){
      relay.mode=m;mode="null";String r=fresh(f);send(t,f);eq(acked(t,false,r),m.equals("ok"));eq(Parcel.live.get(),0);mode="ack";SystemClock.now+=10000;idle(t);
    }
    mode="null";relay.mode="hold";String late=fresh(f);tick(f);Runnable callback=relay.take();idle(t);ok(!acked(t,false,late));
    int descriptors=relay.descriptors;callback.run();eq(relay.descriptors,descriptors);ok(!acked(t,false,late));
    mode="ack";SystemClock.now+=10000;send(t,f);ok(acked(t,false,late));
    eq(relay.faults,Collections.emptyList());eq(Parcel.live.get(),0);
    System.out.println("PASS provider-first, hostCanQuery=false-style access fallback, no fallback on business reply, 10s retry, strict off-UI relay PING/FINISH and late-result timeout");

    // 失焦/不可见不再阻塞读取：后台标签或息屏时的回执必须照常被读到。
    int n=calls.size();for(int i=0;i<3;i++){String r=fresh(f);f.focus=i!=0;f.shown=i!=1;f.visibility=i==2?4:0;send(t,f);eq(calls.size(),n+i+1);SystemClock.now+=5001;}
    n=calls.size();fresh(f);f.focus=true;f.shown=true;f.visibility=0;send(t,f);eq(calls.size(),n+1);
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

    // Completion time, not read time: an old start + elapsed leaves only 5 seconds.
    Object expiry=create();WebView ev=view(expiry,F);mode="null";relay.mode="no-extras";
    String aged=String.format(Locale.US,"%012x%012x",wall-130000,++sequence);ev.receipt=receipt(aged,15000);
    int expiryCalls=calls.size();send(expiry,ev);eq(calls.size(),expiryCalls+1);ev.detachNow();
    SystemClock.now+=4999;idle(expiry);eq(calls.size(),expiryCalls+1);
    SystemClock.now++;idle(expiry);eq(calls.size(),expiryCalls+1);eq(((Set<?>)field(field(expiry,"farmFinish"),"pending")).size(),0);
    Object wallExpiry=create();WebView we=view(wallExpiry,F);fresh(we);send(wallExpiry,we);int wallCalls=calls.size();
    wall+=120001;SystemClock.now+=10000;idle(wallExpiry);eq(calls.size(),wallCalls);wall-=120001;
    Object attempts=create();WebView av=view(attempts,F);fresh(av);send(attempts,av);int attemptCalls=calls.size();
    wall-=600000;for(int i=0;i<13;i++){SystemClock.now+=10000;idle(attempts);}wall+=600000;
    eq(calls.size(),attemptCalls+11);eq(((Set<?>)field(field(attempts,"farmFinish"),"pending")).size(),0);
    System.out.println("PASS completion+120s expiry, wall-clock expiry, backward-wall monotonic deadline and 12-attempt bound without ticks");
    mode="ack";

    Object bounded=create();WebView bf=view(bounded,F),bw=view(bounded,W);List<String> fi=new ArrayList<>(),wi=new ArrayList<>();
    for(int i=0;i<8;i++){fi.add(id()+":0:1");wi.add(id()+":0:1");}bf.receipt="\""+String.join(",",fi)+"\"";bw.receipt="\""+String.join(",",wi)+"\"";
    block=new CountDownLatch(1);tick(bf);tick(bw);tick(bf);tick(bw);
    eq(((Set<?>)field(field(bounded,"farmFinish"),"pending")).size(),8);eq(((Set<?>)field(field(bounded,"welfareFinish"),"pending")).size(),8);
    // Concurrent reads cannot admit a ninth receipt to either flow while all 16 are active.
    List<Thread> racers=new ArrayList<>();List<Throwable> errors=new CopyOnWriteArrayList<>();
    for(int i=0;i<24;i++){final boolean wf=i%2==0;final String candidate=receipt(id(),0);
      Thread race=new Thread(()->{try{Object slot=field(bounded,wf?"welfareFinish":"farmFinish");Method accept=slot.getClass().getDeclaredMethod("accept",android.view.View.class,String.class);accept.setAccessible(true);accept.invoke(slot,new WebView(),candidate);}catch(Throwable e){errors.add(e);}});
      racers.add(race);race.start();}
    for(Thread race:racers)race.join();eq(errors.size(),0);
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
  const original = fs.readFileSync(path.join(root, 'fixtures/DoneTransport-heartbeat.java'), 'utf8');
  assert(original.includes('retry only on a later eligible heartbeat'), 'old-code regression fixture must exist');
  {
    const mutant = path.join(work, 'old-transport'); fs.mkdirSync(mutant);
    const oldSource = put('old-source/DoneTransport.java', original);
    run('javac', [...jc, '-cp', [mock,prod,jar,api,compat].join(path.delimiter), '-d', mutant, oldSource]);
    const rejected = spawnSync('java', [...jvm, '-cp', [mutant,mock,prod,jar,api,compat].join(path.delimiter), 'TransportCheck'], {cwd:work,encoding:'utf8',timeout:15000});
    assert(!rejected.error, 'old implementation mutant must terminate, not time out');
    assert.notEqual(rejected.status, 0, 'old heartbeat-only implementation must fail autonomous retry');
    assert.match(rejected.stderr, /AssertionError/);
    // 冻结副本的 reader 仍带 visibilityState 门禁，与本版 reader 不一致，会在集合一致性检查处被拒；
    // 只断言它被可执行断言拒绝，而不是编译失败或源码正则匹配。
    assert.match(rejected.stderr, /AssertionError: check \d+: \(function\(\)\{try\{if\(window!==window\.top\)/, 'mutant rejected by executable reader assertion');
    assert.doesNotMatch(rejected.stdout, /PASS autonomous retry/);
    console.log('PASS original heartbeat-only implementation rejected by executable no-more-ticks retry regression');
  }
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
