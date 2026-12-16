"""Single-use offline Linux worker. Never invoke this on the host."""
import base64

import io
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile

sys.path.insert(0, '/')
from changes import capture, changes

def check_limits():
    def limit(name):
        return Path('/sys/fs/cgroup', name).read_text().split()
    cpu, period = limit('cpu.max')
    if (os.getuid() != 10001 or Path.cwd() != Path('/work') or
        int(cpu) > int(period) or int(limit('memory.max')[0]) > 2**30 or
        int(limit('pids.max')[0]) > 128 or os.statvfs('/work').f_blocks * os.statvfs('/work').f_frsize > 2**30):
        raise RuntimeError('Missing isolation')

check_limits()
request = json.load(sys.stdin)
if request['project']:
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(request['project']))) as archive:
        items = archive.infolist()
        if len(items)>2000 or sum(i.file_size for i in items)>40*1024**2:
            raise ValueError('Project is too large')
        for item in items:
            path = Path(item.filename)
            if path.is_absolute() or '..' in path.parts:
                raise ValueError('Unsafe path')
        archive.extractall()
before = capture()
with open('.console', 'wb+') as out:
    command = request['script'] + '\n'
    result = subprocess.run(['/bin/bash','-e','-o','pipefail','-c',command],
                            stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                            env={'HOME':'/work','TMPDIR':'/work','PATH':'/usr/local/bin:/usr/bin:/bin'},timeout=75)
    if result.returncode == 0:
        result = subprocess.run(['/bin/bash','-e','-o','pipefail','-c',request['tests']],
                                stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                env={'HOME':'/work','TMPDIR':'/work','PATH':'/usr/local/bin:/usr/bin:/bin'},timeout=45)
    out.seek(max(0,out.tell()-28000))
    output=out.read().decode('utf-8','replace')
buf=io.BytesIO()
with zipfile.ZipFile(buf, 'w',zipfile.ZIP_DEFLATED) as archive:
    total=0
    for path in Path('.').rglob('*'):
        if path.is_symlink() or not path.is_file() or path.name=='.console' or path.parts[0].startswith('.'):
            continue
        total+=path.stat().st_size
        if total>4500000 or len(archive.filelist)>=2000:
            raise ValueError('Output too large')
        archive.write(path)
print(json.dumps(dict(diff=changes(before,capture()),exit=result.returncode,output=output,zip=base64.b64encode(buf.getvalue()).decode() if archive.filelist else '')))
