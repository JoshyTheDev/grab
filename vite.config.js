import { defineConfig } from 'vite';
import { insertMarks } from './scripts/marks.mjs';
import { PAGES, buildPages } from './scripts/build-pages.mjs';

await buildPages('.');

export default defineConfig({
  plugins: [{ name: 'wordmarks', transformIndexHtml: { order: 'pre', handler: insertMarks } }],
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, allowedHosts: ['.ts.net'] },
  build: { rolldownOptions: { input: ['index.html', ...PAGES.map(([name]) => name)] } },
});
