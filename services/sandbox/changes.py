"""Bounded review output generated inside the offline container."""
from pathlib import Path
import difflib

def capture():
    result = {}
    size = 0
    for path in Path('.').rglob('*'):
        if path.is_symlink() or not path.is_file() or path.name == '.console' or path.parts[0].startswith('.'):
            continue
        size += path.stat().st_size
        if size > 40 * 1024**2 or len(result) >= 2000:
            raise ValueError('Project too large')
        result[str(path)] = path.read_bytes()
    return result

def changes(before, after):
    report = []
    for name in sorted(before.keys() | after.keys()):
        if before.get(name) == after.get(name):
            continue
        a, b = before.get(name, b''), after.get(name, b'')
        if max(len(a), len(b)) > 64000 or b'\0' in a+b or (not a and not b):
            report.append('Changed file: ' + name + '\n')
        else:
            report.extend(difflib.unified_diff(
                a.decode(errors='replace').splitlines(True), b.decode(errors='replace').splitlines(True),
                'a/' + name if name in before else '/dev/null',
                'b/' + name if name in after else '/dev/null'))
        if sum(map(len, report)) > 64000:
            return ''.join(report)[:64000] + '\n[Diff truncated]'
    return ''.join(report) or 'No changes'
