// This fixed inspection command runs only through the offline sandbox.
// Never load modules from the project or follow links to collect model context.
export const inspectProject = String.raw`python3 -I - <<'RAJ_INSPECT'
from pathlib import Path
import re
remaining = 14000
for path in sorted(Path('.').rglob('*')):
    if remaining <= 0:
        break
    if path.is_symlink() or not path.is_file() or any(p.startswith('.') or p in ('node_modules','dist','build','venv') for p in path.parts):
        continue
    if path.suffix not in ('.py','.js','.ts','.tsx','.jsx','.mjs','.css','.html') and path.name not in ('package.json','pyproject.toml','README.md'):
        continue
    if re.search(r'(?i)secret|credential|private|token|password',str(path)):
        continue
    with path.open('rb') as stream:
        source = stream.read(3000).decode(errors='replace')
    if re.search(r'(?i)api[_-]?key|password|bearer |sk-[a-z0-9_-]{12,}|BEGIN .*PRIVATE KEY',source):
        continue
    excerpt = (str(path) + '\n' + source)[:remaining]
    print(excerpt)
    remaining -= len(excerpt)
RAJ_INSPECT`
