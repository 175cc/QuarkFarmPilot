#!/usr/bin/env python3
"""Portable offline builder; never installs, restarts the phone, or submits business requests.
Windows: py -3 build-pc.py --test
Linux/macOS: python3 build-pc.py --test
Keep pc-build/ and the original signing key. No replacement key is generated.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent


def run(args, timeout=180):
    print('+', ' '.join(str(a) for a in args), flush=True)
    subprocess.run([str(a) for a in args], cwd=ROOT, check=True, timeout=timeout)


def executable(name):
    if name in ('java', 'javac') and os.environ.get('JAVA_HOME'):
        candidate = Path(os.environ['JAVA_HOME']) / 'bin' / (name + ('.exe' if os.name == 'nt' else ''))
        if candidate.is_file():
            return str(candidate)
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f'{name} not found; put JDK 17+ and Node.js in PATH (or set JAVA_HOME).')
    return found


def test_all(node):
    suites = sorted(ROOT.glob('test-*.cjs'))
    if not suites:
        raise RuntimeError('No offline test suites found.')
    for suite in suites:
        run([node, suite], timeout=90)
    print(f'OFFLINE TESTS OK: {len(suites)} suites', flush=True)


def main():
    parser = argparse.ArgumentParser(description='Build QuarkFarmPilot with bundled dependencies and its original certificate.')
    parser.add_argument('--test', action='store_true', help='Run ALL test-*.cjs suites before compiling.')
    parser.add_argument('--test-only', action='store_true', help='Run all offline JS tests without building or signing.')
    parser.add_argument('--out-dir', default=str(ROOT / 'dist'), help='Signed APK output directory (default: dist).')
    options = parser.parse_args()
    node = executable('node')
    run([node, '--check', ROOT / 'farm.js'])
    run([node, '--check', ROOT / 'welfare.js'])
    run([node, '--check', ROOT / 'manure.js'])
    if options.test or options.test_only:
        test_all(node)
    if options.test_only:
        return
    java, javac = executable('java'), executable('javac')
    required_sources = ('Entry.java', 'JavascriptInterface.java', 'Sign.java', 'farm.js', 'welfare.js', 'manure.js', 'pack.py')
    for name in required_sources:
        if not (ROOT / name).is_file():
            raise RuntimeError(f'Required source missing: {name}')
    source_hashes = {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in required_sources}
    dependencies = json.loads((ROOT / 'pc-build' / 'dependencies.json').read_text(encoding='utf-8'))
    for item in dependencies['dependencies']:
        dependency = ROOT / 'pc-build' / item['file']
        if (not dependency.is_file() or dependency.stat().st_size != item['bytes'] or
                hashlib.sha256(dependency.read_bytes()).hexdigest() != item['sha256']):
            raise RuntimeError(f'Missing/changed bundled dependency: {dependency.name}')
    libdir = Path(os.environ.get('LIBS', str(ROOT / 'pc-build' / 'libs'))).resolve()
    api = Path(os.environ.get('XPOSED_API', str(libdir / 'api-102.jar'))).resolve()
    key = Path(os.environ.get('SIGN_KEY', str(ROOT / 'pc-build' / dependencies['signing']))).resolve()
    android, r8, apksig = (libdir / n for n in ('android.jar', 'r8.jar', 'apksig.jar'))
    for candidate in (android, r8, apksig, api, key):
        if not candidate.is_file():
            raise RuntimeError(f'Required file missing: {candidate}. No new signing key will be generated.')
    manifest_source = (ROOT / 'pack.py').read_text(encoding='utf-8')
    version = re.search(r'\("versionName",\s*"([^"]+)",\s*True\)', manifest_source)
    code = re.search(r'\("versionCode",\s*(\d+),\s*True\)', manifest_source)
    if not version or not code:
        raise RuntimeError('Cannot read versionCode/versionName from pack.py.')
    name = f'QuarkFarmPilot-{version.group(1)}.apk'
    output_dir = Path(options.out_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / name
    with tempfile.TemporaryDirectory(prefix='qfp-pc-build-') as temp:
        work = Path(temp)
        classes, dex, signer, stubs = (work / n for n in ('classes', 'dex', 'sign', 'stubs'))
        for directory in (classes, dex, signer, stubs):
            directory.mkdir()
        # This bundled android.jar lacks the annotation. Compile a classpath-only stub first.
        run([javac, '--release', '11', '-encoding', 'UTF-8', '-d', stubs, ROOT / 'JavascriptInterface.java'])
        classpath = os.pathsep.join(map(str, (android, api, stubs)))
        run([javac, '--release', '11', '-encoding', 'UTF-8', '-cp', classpath, '-d', classes, ROOT / 'Entry.java'])
        compiled = sorted(classes.rglob('*.class'))
        if not compiled or (classes / 'android' / 'webkit' / 'JavascriptInterface.class').exists():
            raise RuntimeError('Invalid Java output: no module classes or annotation stub would be packaged.')
        run([java, '-cp', r8, 'com.android.tools.r8.D8', '--release', '--min-api', '24',
             '--lib', android, '--classpath', api, '--output', dex, *compiled])
        unsigned, signed = work / 'unsigned.apk', work / name
        run([sys.executable, ROOT / 'pack.py', dex / 'classes.dex', unsigned])
        run([javac, '-encoding', 'UTF-8', '-cp', apksig, '-d', signer, ROOT / 'Sign.java'])
        run([java, '-cp', os.pathsep.join(map(str, (apksig, signer))), 'Sign', key, unsigned, signed])
        for source, digest in source_hashes.items():
            if hashlib.sha256((ROOT / source).read_bytes()).hexdigest() != digest:
                raise RuntimeError(f'Source changed during build: {source}; output not published.')
        with zipfile.ZipFile(signed) as apk:
            bad = apk.testzip()
            if bad:
                raise RuntimeError(f'ZIP CRC failed: {bad}')
            if apk.read('assets/farm.js') != (ROOT / 'farm.js').read_bytes():
                raise RuntimeError('Packaged JavaScript differs from source.')
            if apk.read('assets/welfare.js') != (ROOT / 'welfare.js').read_bytes():
                raise RuntimeError('Packaged welfare JavaScript differs from source.')
            if apk.read('assets/manure.js') != (ROOT / 'manure.js').read_bytes():
                raise RuntimeError('Packaged manure JavaScript differs from source.')
            if version.group(1).encode('utf-16-le') not in apk.read('AndroidManifest.xml'):
                raise RuntimeError('Manifest version mismatch.')
        # Publish only after all tests/signature/ZIP/source checks passed.
        with tempfile.NamedTemporaryFile(prefix=f'.{name}.', suffix='.tmp', dir=output_dir, delete=False) as temp_output:
            publish = Path(temp_output.name)
        try:
            shutil.copyfile(signed, publish)
            os.replace(publish, output)
        finally:
            publish.unlink(missing_ok=True)
    print(f'BUILD OK: {output}')
    print(f'versionName={version.group(1)} versionCode={code.group(1)} bytes={output.stat().st_size}')
    print('SHA256:', hashlib.sha256(output.read_bytes()).hexdigest())
    print('Original signing key used; no installation, app restart, or live business request performed.')


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        print('BUILD FAILED:', error, file=sys.stderr)
        sys.exit(1)
