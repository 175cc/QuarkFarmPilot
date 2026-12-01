#!/usr/bin/env python3
"""Read-only audit of exact Java log-cursor loop and build-pc.py's compilation command."""
from pathlib import Path
import json
import os
import subprocess
import tempfile

ROOT = Path(os.environ.get('QFP_PROJECT', str(Path(__file__).resolve().parent.parent)))
entry = (ROOT / 'Entry.java').read_text(encoding='utf-8')
start = entry.index('                            for (String line : payload.split("\\n")) {')
end = entry.index('                            if (max < 0) return;', start)
loop = entry[start:end]
source = '''public class QfpNativeLogProbe {
 static int jsLogSeq = 0;
 static String consume(String payload) {
 int max=-1; StringBuilder out=new StringBuilder();
''' + loop + '''
 if(max<0) return "";
 jsLogSeq=max; return out.toString();
 }
 public static void main(String[] args) {
 System.out.println("first_page=" + consume("100|old-page-log").trim());
 System.out.println("cursor=" + jsLogSeq);
 System.out.println("reloaded_page=" + consume("1|new-page-log").trim());
 System.out.println("new_page_99=" + consume("99|new-page-later").trim());
 System.out.println("new_page_101=" + consume("101|finally-visible").trim());
 }
}
'''
with tempfile.TemporaryDirectory(prefix='qfp-log-audit-') as temp:
    java_file = Path(temp) / 'QfpNativeLogProbe.java'
    java_file.write_text(source, encoding='utf-8')
    subprocess.run(['javac', str(java_file)], check=True, capture_output=True, text=True, timeout=30)
    run = subprocess.run(['java', '-cp', temp, 'QfpNativeLogProbe'], check=True, capture_output=True, text=True, timeout=30)
    assert 'reloaded_page=\n' in run.stdout and 'new_page_99=\n' in run.stdout
    print(run.stdout, end='')
    print(json.dumps({'id': 'NATIVE_LOG_CURSOR_STALE', 'reproduced': True}))

libs = ROOT / 'pc-build' / 'libs'
with tempfile.TemporaryDirectory(prefix='qfp-pc-audit-') as temp:
    stubs = Path(temp) / 'stubs'
    stubs.mkdir()
    pc_source = (ROOT / 'build-pc.py').read_text(encoding='utf-8')
    pc_fixed = 'ROOT / \'JavascriptInterface.java\'' in pc_source and 'stubs' in pc_source
    classpath = [str(libs / 'android.jar'), str(libs / 'api-102.jar')]
    if pc_fixed:
        subprocess.run(['javac', '--release', '11', '-encoding', 'UTF-8', '-d', str(stubs),
                        str(ROOT / 'JavascriptInterface.java')], check=True, capture_output=True, text=True, timeout=30)
        classpath.append(str(stubs))
    command = ['javac', '--release', '11', '-encoding', 'UTF-8', '-cp', os.pathsep.join(classpath),
               '-d', temp, str(ROOT / 'Entry.java')]
    run = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=60)
    print(json.dumps({'id': 'PC_BUILD_MISSING_ANNOTATION', 'fixed': pc_fixed and run.returncode == 0, 'compile_exit': run.returncode,
                      'missing_javascript_interface': 'JavascriptInterface' in run.stderr}))
    print(run.stderr[:2500])

poller = entry[entry.index('private void startHashPoller'):entry.index('private volatile int jsLogSeq')]
print(json.dumps({'id': 'POLLER_LIFETIME_STATIC_REVIEW',
                  'unconditional_reschedule': 'handler.postDelayed(this, 1500);' in poller,
                  'has_current_view_or_detach_guard': ('if (view != lastView)' in poller or 'getWindowToken()' in poller)}))
