#!/usr/bin/env python3
"""Wait up to an hour for an idle device, then run the audited builder once. No network or installation."""
from pathlib import Path
import fcntl, os, re, signal, subprocess as sp, sys, tempfile, time
ROOT = Path(__file__).resolve().parents[1]

def read(p): return Path(p).read_text().strip()
def psi(k): return float(re.search(r'some avg10=([0-9.]+)', read('/proc/pressure/'+k))[1])
def mem(): return int(re.search(r'^MemAvailable:\s*(\d+)', read('/proc/meminfo'), re.M)[1])//1024
def bat():
    base='/sys/class/power_supply/battery/'
    return int(read(base+'capacity')), int(read(base+'temp')) / 10, read(base+'status') in ('Charging','Full')
def ticks():
    values=list(map(int,read('/proc/stat').splitlines()[0].split()[1:9]));return sum(values),values[3]
def cap(cpu):
    try: return int(read(f'/sys/devices/system/cpu/cpu{cpu}/cpu_capacity'))
    except (OSError, ValueError): return 1024

def main():
    os.chdir(ROOT)
    with open('/tmp/eta-quarkfarm-release-173.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if os.path.lexists(ROOT/'dist/QuarkFarmPilot-0.1.172.apk'): raise RuntimeError('already published; not rebuilding')
        os.setpriority(os.PRIO_PROCESS,0,19)
        cpu=min(os.sched_getaffinity(0),key=lambda c:(cap(c),abs(c-2),c));os.sched_setaffinity(0,{cpu})
        if hasattr(os,'SCHED_IDLE'):
            try: os.sched_setscheduler(0,os.SCHED_IDLE,os.sched_param(0))
            except PermissionError: pass  # single LITTLE core and nice 19 still apply
        sp.run(['ionice','-c','3','-p',str(os.getpid())],stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        lean = '--mobile-lean' in sys.argv[1:]
        heap = 96 if lean else 192
        print(f'QUEUED: CPU {cpu}, nice 19, {heap} MiB Java heap; no wakelock, no app control.',flush=True)
        quick = '--start' in sys.argv[1:]
        deadline=time.monotonic()+(180 if quick else 3600); streak=0; previous=ticks(); nextlog=0
        while time.monotonic()<deadline:
            time.sleep(2 if quick else 15); now=ticks(); idle=(now[1]-previous[1])/max(1,now[0]-previous[0]);previous=now
            free=mem();level,heat,charging=bat();load=os.getloadavg()[0]
            if level<=12 and not charging: raise RuntimeError('battery too low; no compiler started')
            quiet=(free>=1850 and heat<=38.8 and (level>=18 or charging) and idle>=0.43 and psi('io')<10 and psi('memory')<3 and (psi('cpu')<27 or idle>=.68) and (load<=12 or idle>=.58))
            if lean:
                # 96 MiB smaller VM reservation, idle class, stricter thermal/pressure limits and a higher emergency floor.
                quiet = free >= (1850-96) and heat <= 37.8 and (level>=22 or charging) and idle>=.45 and psi('io')<3 and psi('memory')<1 and psi('cpu')<22
            streak=streak+1 if quiet else 0
            if time.monotonic()>=nextlog or streak==2:
                print(f'Gate: idle={idle:.0%} available={free}MiB battery={level}% temp={heat:.1f}C stable={streak}',flush=True);nextlog=time.monotonic()+120
            if streak==2: break
        else: raise RuntimeError('phone remained busy for the waiting window; original app retained')
        with tempfile.TemporaryDirectory(prefix='qfp-phone-idle-') as temp:
            child=sp.Popen([sys.executable,'-I','-B','-u','release/build-release.py']+(['--mobile-lean'] if lean else []),env={**os.environ,'TMPDIR':temp},start_new_session=True)
            start=time.monotonic(); strikes=0
            try:
                while child.poll() is None:
                    time.sleep(4);level,heat,charging=bat();strikes=strikes+1 if psi('memory')>=10 or psi('io')>=35 else 0
                    if mem()<(1490 if lean else 1350) or heat>=(39.5 if lean else 40.3) or (level<=15 and not charging) or strikes>=2 or time.monotonic()-start>640:
                        raise RuntimeError(f'device guard stopped this build; free={mem()}MiB temp={heat:.1f}C battery={level}%, PSI(mem/io)={psi("memory")}/{psi("io")}; no installation')
                if child.returncode: raise RuntimeError(f'builder exit {child.returncode}; no installation')
                print('GUARD_OK: verified build finished',flush=True)
            finally:
                if child.poll() is None:
                    try: os.killpg(child.pid,signal.SIGTERM)
                    except ProcessLookupError: pass
                    try: child.wait(timeout=4)
                    except sp.TimeoutExpired:
                        try: os.killpg(child.pid,signal.SIGKILL)
                        except ProcessLookupError: pass
                        child.wait(timeout=4)

if __name__=='__main__':
    try: main()
    except (OSError,RuntimeError,ValueError) as e:
        print('GUARD_STOP:',e,flush=True);sys.exit(1)
