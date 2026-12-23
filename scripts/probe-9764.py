"""Midlertidig proeve for #9764: merges aldrig."""
import concurrent.futures as cf, os, re, subprocess, tempfile, time

CMD = ['pwsh', '-NoProfile', '-NonInteractive', '-Command', '[Collections.Specialized.NameValueCollection]::new().Count']
FIX = {'DOTNET_MultiCoreJitMinNumCpus': '7fffffff'}
print('cpus', os.cpu_count(), subprocess.run(['pwsh', '--version'], capture_output=True, text=True).stdout.strip())
real = os.path.expanduser('~/.cache/powershell')
print('rigtig cache', os.listdir(real) if os.path.isdir(real) else None)


def run(cache, extra=None):
    r = subprocess.run(CMD, env={**os.environ, 'XDG_CACHE_HOME': cache, **(extra or {})}, capture_output=True, text=True)
    return r.returncode, r.stdout.strip()[:30], r.stderr.strip()[:260].replace('\n', ' | ')


def files(cache):
    return [os.path.join(d, f) for d, _, fs in os.walk(cache) for f in fs]


# A: hvad skrives, og hvad sker der med en oedelagt fil
c = tempfile.mkdtemp()
print('A ren', run(c))
print('A filer', [(os.path.relpath(f, c), os.path.getsize(f)) for f in files(c)])
prof = [f for f in files(c) if 'StartupProfileData' in f]
if prof:
    f = prof[0]
    good = open(f, 'rb').read()
    ms = list(re.finditer(rb'PublicKeyToken=[0-9a-f]{16}', good))
    print('A navne', len(ms))
    bad = bytearray(good)
    for m in ms:
        bad[m.end() - 1] = 0
    for name, extra in [('uden', {}), ('MinNumCpus', FIX), ('NoGather', {'DOTNET_MultiCoreJitNoProfileGather': '1'})]:
        open(f, 'wb').write(bytes(bad))
        print('A oedelagt', name, run(c, extra), 'fil uaendret', open(f, 'rb').read() == bytes(bad))
c2 = tempfile.mkdtemp()
print('A ren med fix', run(c2, FIX), 'filer', [os.path.relpath(f, c2) for f in files(c2)])


# B: mange samtidige opstarter paa en faelles cachemappe
def storm(extra, seconds):
    end, rounds, fails, starts, sample = time.time() + seconds, 0, 0, 0, None
    while time.time() < end:
        cache = tempfile.mkdtemp()
        with cf.ThreadPoolExecutor(12) as ex:
            res = list(ex.map(lambda _: run(cache, extra), range(24)))
        res.append(run(cache, extra))
        rounds += 1
        starts += len(res)
        bad = [r for r in res if r[0] != 0]
        if bad:
            fails += 1
            sample = sample or bad[0]
    return dict(runder=rounds, starter=starts, roede_runder=fails, eksempel=sample)


print('B uden', storm({}, 200))
print('B med ', storm(FIX, 120))
