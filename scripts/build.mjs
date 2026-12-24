// Builds the website into dist/.
import { build } from 'esbuild';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

await rm('dist', { recursive: true, force: true });

const result = await build({
  entryPoints: ['web/src/main.tsx'],
  outdir: 'dist/assets',
  entryNames: '[name]-[hash]',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  metafile: true,
  logLevel: 'info',
});

const outputs = Object.keys(result.metafile.outputs);
const asset = (extension) => {
  const file = outputs.find((name) => name.endsWith(extension));
  if (!file) throw new Error(`Build produced no ${extension} file`);
  return `/assets/${basename(file)}`;
};

const html = await readFile('web/index.html', 'utf8');
await writeFile('dist/index.html', html.replace('%JS%', asset('.js')).replace('%CSS%', asset('.css')));
await cp('web/public', 'dist', { recursive: true });
