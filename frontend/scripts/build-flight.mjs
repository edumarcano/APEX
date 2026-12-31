// Standalone, offline review entry. Never publish fixtures with the desktop bundle.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

const target = process.argv[2] ?? '../.local-plans/flight-preview'
const result = await build({
  configFile: false,
  plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: { entry: 'src/test/flight.tsx', name: 'ApexFlight', formats: ['iife'] } },
})
const files = [result].flat().flatMap((r) => r.output)
const js = files.find((f) => f.type === 'chunk' && f.isEntry).code
let css = files.find((f) => f.fileName.endsWith('.css')).source
for (const [path] of css.matchAll(/\/fonts\/[\w-]+\.woff/g)) {
  const bytes = await readFile('public' + path)
  css = css.replaceAll(path, 'data:font/woff;base64,' + bytes.toString('base64'))
}
const license = await readFile('public/fonts/OFL.txt', 'utf8')
await mkdir(target, { recursive: true })
await writeFile(
  target + '/first-flight.html',
  `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>APEX · First flight · Temporary notes</title>
<!-- ${license} -->
<style>${css}</style><div id="root"></div><script>${js.replaceAll('</script', '<\\/script')}</script></html>`,
)
