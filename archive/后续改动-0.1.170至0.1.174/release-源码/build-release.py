#!/usr/bin/env python3
"""Linux, Python 3.8+, Node.js with node:test, JDK 17+. From the project root:
  python3 release/build-release.py --check-manifest  # staged binary XML only, no APK/key
  python3 release/build-release.py --check-only      # pins, components + five suites, no APK/key
  python3 release/build-release.py               # same checks, then sign/verify/publish
Approval lives in release/Entry.java, not in this driver. No pin-writing mode.
"""
import argparse
import fcntl
import hashlib
import json
import os
import resource
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PKG, VERSION, CODE = 'io.eta.quarkfarm', '0.1.174', 175
APK = f'QuarkFarmPilot-{VERSION}.apk'
ASSETS = ('farm.js', 'welfare.js', 'manure.js')
HOST_GATE = 'test-host-release.cjs'
SUITES = ('test-farm-release.cjs', 'test-welfare-release.cjs', 'test-manure-release.cjs', HOST_GATE, 'test-notify-provider.cjs')
ISOLATED_SUITES = {'test-farm-release.cjs': ('farm', 25), 'test-welfare-release.cjs': ('welfare', 44)}
FIXTURE = 'fixtures/tomorrow-gift-received.json'
DEPS = 'pc-build/dependencies.json'
# Toolchain, not asset approvals. These are the original files for this release.
TOOL_SHA = {
    'build-pc.py': '0368d4cc0ea1fb29fccbce7d82941d30e81eb4b02c68a3701d99c8e1d03f3af2',
    'pack.py': '3b8a560913cdbbbd87648615e293652052cc767a5186308391a91d1457cb7910',
    'Sign.java': 'f2df4c8971553f1ce390fc7d68aacac20cfddea3bf08add229aae4884ac6cb16',
    'JavascriptInterface.java': '7ed9731413d9a1dee7d2dcb736e9ac6f6856d2b588d81468ac21fad8abbb5f6b',
}
DEPS_SHA = '5ca3d488df6bf10c00becf4f697f49716d9a2ccbea32e1f690d43d43491ab682'
# The read-only gate interprets the Java pins; changing the gate itself requires review.
GATE_SHA = 'feaca25a4deca3a50ade38f47fd13a7c03e721a85268b6f9c0cf334c2f2723b9'
# Public leaf cert DER SHA-256, verified against dist/QuarkFarmPilot-0.1.169.apk (v2).
CERT_SHA = 'ed030c5617529c5a4e0dfdc051bba403ae807d4df92723d5211d3e1764b8bef2'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read_at(root, rel):
    """Open each component relative to the previous directory fd. Never follow links."""
    parts = Path(rel).parts  # rel is a fixed name or from the pinned dependency table
    require(parts and not Path(rel).is_absolute() and '..' not in parts, 'bad input path')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    parent = os.open(root, flags)
    try:
        for part in parts[:-1]:
            child = os.open(part, flags, dir_fd=parent)
            os.close(parent)
            parent = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(fd, 'rb') as f:
            st = os.fstat(f.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_size > 0, f'not a nonempty regular file: {rel}')
            if parts[0] == 'release':
                require(st.st_nlink == 1, f'linked release input: {rel}')
                if rel.endswith('.js'):
                    require(st.st_size <= 1024 * 1024, f'asset exceeds host size limit: {rel}')
            data = f.read(st.st_size + 1)
            require(len(data) == st.st_size, f'input changed while reading: {rel}')
            return data
    finally:
        os.close(parent)


def put(root, rel, data):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open('xb') as f:
        f.write(data)


def audited(rel, digest):
    data = read_at(ROOT, rel)
    require(sha(data) == digest, f'original build input changed: {rel}')
    return data


def replace_line(data, old, new):
    # Byte edits to a digest-pinned LF file. Do not decode/re-encode its BOM or untouched lines.
    needle = old.encode('ascii') + b'\n'
    require(data.count(needle) == 1 and needle[:-1] in data.splitlines(),
            'original staging anchor missing or ambiguous: ' + old)
    return data.replace(needle, new.encode('ascii') + b'\n', 1)


def patch_pack(data):
    require(sha(data) == TOOL_SHA['pack.py'], 'unexpected original pack.py')
    desc = '    ("description", 0x01010020, TYPE_STRING),'
    data = replace_line(data, desc, '\n'.join((
        '    ("exported", 0x01010010, TYPE_INT_BOOLEAN),',
        '    ("authorities", 0x01010018, TYPE_STRING),', desc,
        '    ("path", 0x0101002a, TYPE_STRING),')))
    old = '        ("versionCode", 170, True), ("versionName", "0.1.169", True)])'
    data = replace_line(data, old,
        f'        ("versionCode", {CODE}, True), ("versionName", "{VERSION}", True)])')
    sdk = '    body += build_end_tag("uses-sdk")'
    data = replace_line(data, sdk, sdk + '''
    for perm in ("android.permission.POST_NOTIFICATIONS", "android.permission.RECEIVE_BOOT_COMPLETED"):
        body += build_start_tag("uses-permission", [("name", perm, True)]) + build_end_tag("uses-permission")
    body += build_start_tag("queries", [])
    body += build_start_tag("package", [("name", "com.quark.browser", True)]) + build_end_tag("package")
    body += build_end_tag("queries")''')
    close = '    body += build_end_tag("application") + build_end_tag("manifest")'
    return replace_line(data, close, '''    body += build_start_tag("provider", [("name", "io.eta.quarkfarm.DoneProvider", True),
        ("exported", -1, True), ("authorities", "io.eta.quarkfarm.autodone", True)])
    body += build_start_tag("grant-uri-permission", [("path", "/visibility", True)]) + build_end_tag("grant-uri-permission")
    body += build_end_tag("provider")
    body += build_start_tag("receiver", [("name", "io.eta.quarkfarm.DoneProvider$VisibilityReceiver", True), ("exported", 0, True)])
    body += build_start_tag("intent-filter", [])
    for action in ("android.intent.action.BOOT_COMPLETED", "android.intent.action.MY_PACKAGE_REPLACED"):
        body += build_start_tag("action", [("name", action, True)]) + build_end_tag("action")
    body += build_end_tag("intent-filter") + build_end_tag("receiver")
    body += build_start_tag("receiver", [("name", "io.eta.quarkfarm.DoneProvider$CompletionRelay", True), ("exported", -1, True)])
    # ComponentName-only rendezvous. Receiving the endpoint confers no notification privilege.
    body += build_end_tag("receiver")
''' + close)


def patch_pc(data):
    require(sha(data) == TOOL_SHA['build-pc.py'], 'unexpected original build-pc.py')
    inputs = "    required_sources = ('Entry.java', 'JavascriptInterface.java', 'Sign.java', 'farm.js', 'welfare.js', 'manure.js', 'pack.py')"
    compile_line = "        run([javac, '--release', '11', '-encoding', 'UTF-8', '-cp', classpath, '-d', classes, ROOT / 'Entry.java'])"
    data = replace_line(data, inputs, inputs.replace("'Entry.java',", "'Entry.java', 'DoneProvider.java',"))
    return replace_line(data, compile_line, compile_line.replace("'Entry.java']", "'Entry.java', ROOT / 'DoneProvider.java']"))


def stage_tools(build):
    patches = {'pack.py': patch_pack, 'build-pc.py': patch_pc}
    for name, digest in TOOL_SHA.items():
        original = audited(name, digest)
        put(build, name, patches[name](original) if name in patches else original)


def stage_deps(check, manifest_only):
    table = audited(DEPS, DEPS_SHA)
    put(check, DEPS, table)
    spec = json.loads(table)
    for item in spec['dependencies']:
        if manifest_only and item['file'] not in ('libs/android.jar', 'libs/apksig.jar'):
            continue
        rel = 'pc-build/' + item['file']
        data = audited(rel, item['sha256'])
        require(len(data) == item['bytes'], f'dependency size: {rel}')
        put(check, rel, data)
    return table, spec['signing']


def check_components(check, env):
    # Compile a linkage check, never run the component constructors. This file does not enter D8.
    with tempfile.TemporaryDirectory(prefix='component-check-', dir=check.parent) as td:
        probe = Path(td)
        put(probe, 'ComponentContract.java', b'''import io.eta.quarkfarm.DoneProvider;
final class ComponentContract {
    android.content.ContentProvider provider() { return new DoneProvider(); }
    android.content.BroadcastReceiver receiver() { return new DoneProvider.VisibilityReceiver(); }
    android.content.BroadcastReceiver relay() { return new DoneProvider.CompletionRelay(); }
}
''')
        result = subprocess.run(['javac', '--release', '11', '-proc:none', '-implicit:none', '-sourcepath', '',
                                 '-encoding', 'UTF-8', '-cp', check / 'pc-build/libs/android.jar', '-d', probe,
                                 check / 'release/DoneProvider.java', probe / 'ComponentContract.java'],
                                cwd=probe, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, timeout=90)
        components = ('DoneProvider', 'DoneProvider$VisibilityReceiver', 'DoneProvider$CompletionRelay')
        require(result.returncode == 0, 'manifest components must be public and constructible: ' +
                ', '.join(components) + '\n' + result.stdout[-2500:])
        for name in components:
            require((probe / 'io/eta/quarkfarm' / (name + '.class')).is_file(), 'missing compiled ' + name)


def environment(work, lean=False):
    path = [p for p in os.get_exec_path() if os.path.isabs(p)]
    if os.environ.get('JAVA_HOME'):
        path.insert(0, str(Path(os.environ['JAVA_HOME']).resolve() / 'bin'))
    # No inherited SIGN_KEY/LIBS/XPOSED_API, JVM/Node options or Python module paths.
    # Fixed phone-friendly bounds; no user-provided JVM/Node startup arguments are inherited.
    return {'PATH': os.pathsep.join(path), 'HOME': str(work), 'TMPDIR': str(work), 'LC_ALL': 'C.UTF-8',
            'JAVA_TOOL_OPTIONS': ('-Xms8m -Xmx96m -XX:TieredStopAtLevel=1' if lean else '-Xms16m -Xmx192m') + ' -Xss512k -XX:+UseSerialGC -XX:ActiveProcessorCount=1 -XX:ReservedCodeCacheSize=32m -Djava.util.concurrent.ForkJoinPool.common.parallelism=1',
            'NODE_OPTIONS': '--max-old-space-size=48' if lean else '--max-old-space-size=96', 'UV_THREADPOOL_SIZE': '1', 'MALLOC_ARENA_MAX': '1'}


def isolated_checks(check, env, suite):
    label, minimum = ISOLATED_SUITES[suite]
    # V8 VM contexts also allocate native memory outside the JS heap. Start a fresh bounded
    # process for EACH registered case (including generated names); never skip assertion bodies.
    base = ['node', '--jitless', '--single-threaded', '--regexp-interpret-all', '--v8-pool-size=1',
            '--max-old-space-size=64', '--max-semi-space-size=2', '--expose-gc', suite]
    def bounds():
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_DATA, (320 << 20, 320 << 20))
    def call(arg):
        return subprocess.run([*base, arg], cwd=check, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                              preexec_fn=bounds, timeout=75)
    discovered = call('--qfp-list-cases')
    prefix = 'QFP_CASE_PLAN '
    plan = [line[len(prefix):] for line in discovered.stdout.splitlines() if line.startswith(prefix)]
    require(discovered.returncode == 0 and len(plan) == 1, f'{suite}: offline case discovery failed')
    names = json.loads(plan[0])
    require(isinstance(names, list) and all(isinstance(n, str) and n.strip() for n in names),
            f'{suite}: expected a list of nonempty case names')
    require(len(set(names)) == len(names), f'{suite}: duplicate case name')
    require(len(names) >= minimum, f'{suite}: got {len(names)} cases, minimum {minimum}')
    for i, name in enumerate(names):
        result = call(f'--qfp-case={i}')
        markers = [line for line in result.stdout.splitlines() if line.startswith('QFP_CASE_PASSED ')]
        if result.returncode or markers != [f'QFP_CASE_PASSED {i}']:
            print(f'{suite} case {i} ({name}) failed: exit={result.returncode}', flush=True)
            print(result.stdout[-6000:], flush=True)
            raise RuntimeError(f'{suite}: case did not pass')
        if (i + 1) % 8 == 0:
            print(f'{label} offline cases: {i + 1}/{len(names)}', flush=True)
    print(f'{label.upper()}_ALL_PASSED', len(names), 'isolated cases, none skipped', flush=True)


def run_checks(check, env, table):
    sources = {r: read_at(ROOT, r) for r in ('release/Entry.java', 'release/DoneProvider.java', *SUITES, FIXTURE)}
    actual = sha(sources[HOST_GATE])
    require(actual == GATE_SHA, f'reviewed host asset checker changed: {HOST_GATE} expected={GATE_SHA} actual={actual}')
    for name in ASSETS:
        rel = 'release/' + name
        try:
            sources[rel] = read_at(ROOT, rel)
        except FileNotFoundError:
            pass  # leave absent so the gate reports ALL slots; still mandatory below
    for rel, data in sources.items():
        put(check, rel, data)
    # The existing read-only gate checks each Java slot, size and known legacy hashes.
    gate = subprocess.run(['node', HOST_GATE, '--check-assets', 'release'], cwd=check, env=env,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True, timeout=60)
    print(gate.stdout, end='', flush=True)
    require(gate.returncode == 0 and all('release/' + n in sources for n in ASSETS)
            and sorted(gate.stdout.splitlines()) == sorted(n + ': ok' for n in ASSETS),
            'release asset approval failed; no tests, signing or publication')

    check_components(check, env)
    for suite in SUITES:
        print(f'TEST {suite}', flush=True)
        if suite in ISOLATED_SUITES:
            isolated_checks(check, env, suite)
        else:
            subprocess.run(['node', suite], cwd=check, env=env, stdin=subprocess.DEVNULL, check=True, timeout=360)
    for rel, data in sources.items():
        require(read_at(check, rel) == data == read_at(ROOT, rel), f'test/release input changed: {rel}')
    require(read_at(check, DEPS) == table, 'dependency table changed during tests')
    return sources


MODULE = {
    'META-INF/xposed/java_init.list': b'io.eta.quarkfarm.Entry\n',
    'META-INF/xposed/scope.list': b'com.quark.browser\n',
    'META-INF/xposed/module.prop': b'minApiVersion=101\ntargetApiVersion=102\nstaticScope=true\nexceptionMode=protective\n',
}


def verify_dex(dex):
    # A descriptor anywhere in the string pool is not evidence the class is defined in the APK.
    size = len(dex)
    require(size >= 0x70 and dex[:4] == b'dex\n' and dex[4:7].isdigit() and dex[7] == 0,
            'missing DEX header')
    def u32(off):
        require(0 <= off <= size - 4, 'DEX word out of bounds')
        return struct.unpack_from('<I', dex, off)[0]
    require((u32(32), u32(36), u32(40)) == (size, 0x70, 0x12345678), 'invalid DEX header')
    def table(header, stride):
        count, off = u32(header), u32(header + 4)
        require(count > 0 and 0x70 <= off and off % 4 == 0 and off + stride * count <= size, 'invalid DEX table')
        return count, off
    ns, strings = table(0x38, 4)
    nt, types = table(0x40, 4)
    nc, classes = table(0x60, 32)
    def descriptor(index):
        require(index < nt, 'bad DEX type index')
        s = u32(types + 4 * index)
        require(s < ns, 'bad DEX string index')
        pos = u32(strings + 4 * s)
        for _ in range(5):  # string_data_item begins with a ULEB128 UTF-16 length
            require(pos < size, 'truncated DEX string length')
            pos += 1
            if dex[pos - 1] < 128:
                break
        else:
            raise ValueError('invalid DEX string length')
        end = dex.find(b'\0', pos)
        require(end >= pos, 'unterminated DEX descriptor')
        return dex[pos:end]
    needed = {b'Lio/eta/quarkfarm/DoneProvider;': b'Landroid/content/ContentProvider;',
              b'Lio/eta/quarkfarm/DoneProvider$VisibilityReceiver;': b'Landroid/content/BroadcastReceiver;',
              b'Lio/eta/quarkfarm/DoneProvider$CompletionRelay;': b'Landroid/content/BroadcastReceiver;'}
    found = set()
    for i in range(nc):
        off = classes + 32 * i
        name = descriptor(u32(off))
        if name in needed:
            flags = u32(off + 4)
            require(name not in found and flags & 1 and not flags & 0x600 and descriptor(u32(off + 8)) == needed[name],
                    f'invalid manifest component class_def: {name!r}')
            found.add(name)
    require(found == set(needed), f'missing manifest component class_defs: {sorted(set(needed) - found)!r}')


def verify_zip(apk, sources, manifest_bytes):
    expected_bytes = {**MODULE, 'AndroidManifest.xml': manifest_bytes, **{'assets/' + n: sources['release/' + n] for n in ASSETS}}
    names = set(expected_bytes) | {'classes.dex', 'META-INF/MANIFEST.MF',
                                   'META-INF/QUARKFAR.SF', 'META-INF/QUARKFAR.RSA'}
    with zipfile.ZipFile(apk) as z:
        require(len(z.infolist()) == len(names) and set(z.namelist()) == names, 'extra, missing or duplicate ZIP member')
        require(z.testzip() is None, 'APK CRC failure')
        for name, expected in expected_bytes.items():
            require(z.read(name) == expected, f'packaged bytes differ: {name}')
        verify_dex(z.read('classes.dex'))


# Source-file mode: this independent reader is never an input to D8 or the packer.
VERIFY_JAVA = '''import java.io.File;
import java.nio.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.ZipFile;
import android.R.attr;
import com.android.apksig.ApkVerifier;
import com.android.apksig.internal.apk.AndroidBinXmlParser;
import static com.android.apksig.internal.apk.AndroidBinXmlParser.*;
class ReleaseVerify {
  static void check(boolean ok, String what) { if (!ok) throw new IllegalStateException(what); }
  static final String NS = "http://schemas.android.com/apk/res/android";
  // SDK field constants, not IDs imported from the writer's RES_ATTRS.
  static final Map<String,Integer> IDS = Map.ofEntries(
    Map.entry("label", attr.label), Map.entry("name", attr.name), Map.entry("exported", attr.exported),
    Map.entry("authorities", attr.authorities), Map.entry("description", attr.description), Map.entry("path", attr.path),
    Map.entry("minSdkVersion", attr.minSdkVersion), Map.entry("versionCode", attr.versionCode),
    Map.entry("versionName", attr.versionName), Map.entry("targetSdkVersion", attr.targetSdkVersion), Map.entry("allowBackup", attr.allowBackup));

  static void resourceMap(ByteBuffer b) {
    int n=b.limit(), maps=0;
    check(n>=8 && b.getInt(0)==0x00080003 && b.getInt(4)==n, "binary XML header");
    int[] want=IDS.values().stream().mapToInt(Integer::intValue).sorted().toArray();
    for (int off=8; off<n;) {
      check(n-off>=8, "truncated XML chunk");
      int kind=Short.toUnsignedInt(b.getShort(off)), h=Short.toUnsignedInt(b.getShort(off+2)), size=b.getInt(off+4);
      check(h>=8 && size>=h && size<=n-off && (size&3)==0, "invalid XML chunk size");
      if (kind==0x0180) {
        check(++maps==1 && h==8 && size==8+4*want.length, "XML resource map size/count");
        for (int i=0; i<want.length; i++) check(b.getInt(off+8+4*i)==want[i], "SDK resource map ID/order: " + i);
      }
      off+=size;
    }
    check(maps==1, "missing XML resource map");
  }

  static final class Tree {
    final AndroidBinXmlParser p;
    Tree(ByteBuffer bytes) throws Exception { p=new AndroidBinXmlParser(bytes); }
    void tag(int event, String name) throws Exception {
      check(p.next()==event && name.equals(p.getName()) && "".equals(p.getNamespace()), "expected element: " + name);
    }
    void start(String tag, Map<String,?> attrs) throws Exception {
      tag(EVENT_START_ELEMENT,tag);
      check(p.getAttributeCount()==attrs.size(), "attribute count: " + tag);
      int prev=-1;
      for (int i=0;i<p.getAttributeCount();i++) {
        String name=p.getAttributeName(i), where=tag + "@" + name;
        Object want=attrs.get(name);
        int id=p.getAttributeNameResourceId(i), type=p.getAttributeValueType(i);
        check(want!=null && id>prev && id==IDS.getOrDefault(name, "package".equals(name)?0:-1), "attribute ID/order: " + where);
        check((id==0?"":NS).equals(p.getAttributeNamespace(i)), "attribute namespace: " + where);
        prev=id;
        if (want instanceof String v) check(type==VALUE_TYPE_STRING && v.equals(p.getAttributeStringValue(i)), where);
        else if (want instanceof Integer v) check(type==VALUE_TYPE_INT && v==p.getAttributeIntValue(i), where);
        else if (want instanceof Boolean v) check(type==VALUE_TYPE_BOOLEAN && v==p.getAttributeBooleanValue(i), where);
        else throw new IllegalStateException(where);
      }
    }
    void end(String tag) throws Exception { tag(EVENT_END_ELEMENT,tag); }
    void leaf(String tag, Map<String,?> attrs) throws Exception { start(tag,attrs); end(tag); }
  }

  static void manifest(byte[] xml, String pkg, String ver, int code) throws Exception {
    var bytes=ByteBuffer.wrap(xml).order(ByteOrder.LITTLE_ENDIAN);
    resourceMap(bytes);
    Tree t=new Tree(bytes);
    t.start("manifest",Map.of("package",pkg,"versionCode",code,"versionName",ver));
    t.leaf("uses-sdk",Map.of("minSdkVersion",24,"targetSdkVersion",34));
    t.leaf("uses-permission",Map.of("name","android.permission.POST_NOTIFICATIONS"));
    t.leaf("uses-permission",Map.of("name","android.permission.RECEIVE_BOOT_COMPLETED"));
    t.start("queries",Map.of());
    t.leaf("package",Map.of("name","com.quark.browser"));
    t.end("queries");
    t.start("application",Map.of("label","夸克芭芭农场助手","description","仅在夸克芭芭农场显示状态及手动签到入口","allowBackup",false));
    t.start("provider",Map.of("name",pkg+".DoneProvider","exported",true,"authorities",pkg+".autodone"));
    t.leaf("grant-uri-permission",Map.of("path","/visibility"));
    t.end("provider");
    t.start("receiver",Map.of("name",pkg+".DoneProvider$VisibilityReceiver","exported",false));
    t.start("intent-filter",Map.of());
    t.leaf("action",Map.of("name","android.intent.action.BOOT_COMPLETED"));
    t.leaf("action",Map.of("name","android.intent.action.MY_PACKAGE_REPLACED"));
    t.end("intent-filter"); t.end("receiver");
    t.start("receiver",Map.of("name",pkg+".DoneProvider$CompletionRelay","exported",true));
    t.end("receiver"); t.end("application"); t.end("manifest");
    check(t.p.next()==EVENT_END_DOCUMENT,"extra manifest node");
  }

  public static void main(String[] a) throws Exception {
    byte[] xml;
    if (a.length==5 && a[0].equals("manifest")) {
      xml=Files.readAllBytes(Path.of(a[1]));
    } else {
      check(a.length==6 && a[0].equals("apk"), "verify mode/arguments");
      var r=new ApkVerifier.Builder(new File(a[1])).build().verify();
      check(r.isVerified() && r.isVerifiedUsingV2Scheme() && r.getSignerCertificates().size()==1, "APK signature");
      byte[] der=r.getSignerCertificates().get(0).getEncoded();
      check(a[5].equals(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(der))), "signer fingerprint");
      try (var z=new ZipFile(a[1]); var in=z.getInputStream(z.getEntry("AndroidManifest.xml"))) { xml=in.readAllBytes(); }
    }
    manifest(xml,a[2],a[3],Integer.parseInt(a[4]));
  }
}
'''


def publish(verified_bytes, sources):
    dist = ROOT / 'dist'
    dist.mkdir(exist_ok=True)
    dfd = os.open(dist, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    tmp = None
    try:
        fcntl.flock(dfd, fcntl.LOCK_EX)  # serialize releases of this driver
        require(not os.path.lexists(dist / APK), f'dist/{APK} already exists')
        blob = verified_bytes
        with tempfile.NamedTemporaryFile(prefix='.' + APK + '.', suffix='.tmp', dir=dist, delete=False) as f:
            tmp = Path(f.name)
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        require(read_at(dist, tmp.name) == blob, 'dist copy mismatch')
        for rel, data in sources.items():
            require(read_at(ROOT, rel) == data, f'input changed before publication: {rel}')
        os.replace(tmp.name, APK, src_dir_fd=dfd, dst_dir_fd=dfd)
        print(f'PUBLISHED dist/{APK}\n{PKG} versionName={VERSION} versionCode={CODE}\nAPK SHA256={sha(blob)}\ncert SHA256={CERT_SHA}')
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
        os.close(dfd)


def independent_verify(work, dep_root, env, mode, target):
    libs = dep_root / 'pc-build/libs'
    cp = os.pathsep.join(str(libs / n) for n in ('apksig.jar', 'android.jar'))
    args = [mode, target, PKG, VERSION, str(CODE)] + ([CERT_SHA] if mode == 'apk' else [])
    subprocess.run(['java', '-cp', cp, work / 'ReleaseVerify.java', *args], cwd=work, env=env,
                   stdin=subprocess.DEVNULL, check=True, timeout=120)


def check_manifest(work, check, env):
    stage_tools(work)
    # No mock APK, signing key or device. Execute only the pinned-and-patched staging copy.
    cmd = 'import runpy,sys; sys.stdout.buffer.write(runpy.run_path(sys.argv[1])["manifest"]())'
    xml = subprocess.check_output([sys.executable, '-I', '-B', '-c', cmd, work / 'pack.py'],
                                  cwd=work, env=env, stdin=subprocess.DEVNULL, timeout=30)
    put(work, 'AndroidManifest.axml', xml)
    put(work, 'ReleaseVerify.java', VERIFY_JAVA.encode('utf-8'))
    independent_verify(work, check, env, 'manifest', work / 'AndroidManifest.axml')
    print(f'MANIFEST OK {PKG} {VERSION}/{CODE} bytes={len(xml)} SHA256={sha(xml)}', flush=True)
    return xml


def main():
    p = argparse.ArgumentParser(description=f'Build the reviewed {VERSION}/{CODE} release.')
    p.add_argument('--mobile-lean', action='store_true', help='Use a 96 MiB serial JVM and smaller tool heaps. No checks are skipped.')
    modes = p.add_mutually_exclusive_group()
    modes.add_argument('--check-manifest', action='store_true', help='Verify only staged binary XML against SDK constants; no APK or key.')
    modes.add_argument('--check-only', action='store_true', help='Check manifest, pins, component linkage and five offline suites; no APK or signing.')
    args = p.parse_args()
    if not (args.check_manifest or args.check_only):
        require(not os.path.lexists(ROOT / 'dist' / APK), f'dist/{APK} already exists')
    with tempfile.TemporaryDirectory(prefix='qfp-release-') as tmp:
        work = Path(tmp).resolve()
        check = work / 'checks'
        env = environment(work,args.mobile_lean)
        table, _ = stage_deps(check, args.check_manifest)
        with tempfile.TemporaryDirectory(prefix='manifest-', dir=work) as preview:
            manifest_bytes = check_manifest(Path(preview), check, env)
        if args.check_manifest:
            return
        sources = run_checks(check, env, table)
        if args.check_only:
            print('CHECK OK (no APK)')
            return
    # Start with a fresh tree after all suites exit. No executable, verifier, or jar from the test tree is reused.
    with tempfile.TemporaryDirectory(prefix='qfp-release-sign-') as tmp:
        work = Path(tmp).resolve()
        build, out = work / 'builder', work / 'signed'
        env = environment(work,args.mobile_lean)
        stage_tools(build)
        _, signing = stage_deps(build, False)
        put(work, 'ReleaseVerify.java', VERIFY_JAVA.encode('utf-8'))
        for n in ('Entry.java', 'DoneProvider.java', *ASSETS):
            put(build, n, sources['release/' + n])
        key = ROOT / 'pc-build' / signing
        require(key.is_file() and key.resolve() == key, 'original signing file missing or redirected')
        # Only Sign reads the original key, in place. Suppress original command echoes and compiler diagnostics.
        print('BUILD build-pc.py (private staging)', flush=True)
        subprocess.run([sys.executable, '-I', '-B', 'build-pc.py', '--out-dir', out], cwd=build,
                       env={**env, 'SIGN_KEY': str(key)}, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=1200)
        signed = out / APK
        blob = read_at(out, APK)
        verify_zip(signed, sources, manifest_bytes)
        independent_verify(work, build, env, 'apk', signed)
        require(read_at(out, APK) == blob, 'candidate changed during independent verification')
        publish(blob, sources)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError, zipfile.BadZipFile, subprocess.SubprocessError) as e:
        sys.exit(f'RELEASE FAILED: {e}')
