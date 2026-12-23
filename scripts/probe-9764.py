"""Midlertidig proeve for #9764: merges aldrig. Runde 2: hvor stabilt er hvert udfald?"""
import collections, os, re, subprocess, tempfile

FIX = {'DOTNET_MultiCoreJitMinNumCpus': '7fffffff'}
NOG = {'DOTNET_MultiCoreJitNoProfileGather': '1'}
CMDS = {'kort': '[Collections.Specialized.NameValueCollection]::new().Count', 'sover': 'Start-Sleep -Seconds 1'}


def run(cache, cmd, extra):
    r = subprocess.run(['pwsh', '-NoProfile', '-NonInteractive', '-Command', cmd], env={**os.environ, 'XDG_CACHE_HOME': cache, **extra}, capture_output=True, text=True)
    return r.returncode, 'navnefejl' if 'The given assembly name was invalid' in r.stderr else (r.stderr.strip()[:60] or '-')


cache = tempfile.mkdtemp()
run(cache, CMDS['kort'], {})
f = os.path.join(cache, 'powershell', 'StartupProfileData-NonInteractive')
good = open(f, 'rb').read()
bad = re.sub(rb'(PublicKeyToken=[0-9a-f]{15})[0-9a-f]', rb'\1\0', good)
for cname, cmd in CMDS.items():
    for name, extra in [('uden', {}), ('NoGather', NOG), ('fix', FIX), ('fix+NoGather', {**FIX, **NOG})]:
        c = collections.Counter()
        for _ in range(25):
            open(f, 'wb').write(bad)
            c[run(cache, cmd, extra)] += 1
        print('C', cname, name, dict(c), flush=True)
