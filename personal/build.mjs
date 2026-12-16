import { build } from 'esbuild'
import { copyFileSync } from 'node:fs'
await build({
  entryPoints: ['personal/server.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: { js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" },
  outfile: 'dist/server.mjs',
})
await build({ entryPoints: ['personal/web/main.tsx'], bundle: true, minify: true, outfile: 'dist/app.js' })
for (const name of ['index.html', 'sw.js', 'manifest.webmanifest', 'icon.svg'])
  copyFileSync('personal/web/' + name, 'dist/' + name)
