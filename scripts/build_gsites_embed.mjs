import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const outDir = path.join(projectRoot, 'dist-gsites');
const outFile = path.join(outDir, 'google-sites-embed.html');

/**
 * Maps `import * as XLSX from 'xlsx'` (and default/named imports) to `window.XLSX`
 * loaded from SheetJS CDN in <head>, saving ~500 KB from the inline HTML embed.
 */
const xlsxGlobalPlugin = {
  name: 'xlsx-cdn-global',
  setup(build) {
    build.onResolve({ filter: /^xlsx$/ }, () => ({
      path: 'xlsx',
      namespace: 'xlsx-cdn-global',
    }));
    build.onLoad({ filter: /.*/, namespace: 'xlsx-cdn-global' }, () => ({
      contents: 'module.exports = window.XLSX || {};',
      loader: 'js',
    }));
  },
};

async function buildGoogleSitesEmbed() {
  const entryPoint = path.join(projectRoot, 'src', 'main.tsx');
  if (!fs.existsSync(entryPoint)) {
    throw new Error(`Entry point not found: ${entryPoint}`);
  }

  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    outdir: outDir,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [xlsxGlobalPlugin],
  });

  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js'));
  const cssFile = result.outputFiles.find((f) => f.path.endsWith('.css'));

  if (!jsFile) {
    throw new Error('esbuild produced no JavaScript output.');
  }

  // Prevent premature closing of inline <script> or <style> tags
  const rawJs = jsFile.text;
  const safeJs = rawJs.replace(/<\/(script)/gi, '<\\/$1');
  const safeCss = (cssFile ? cssFile.text : '').replace(/<\/(style)/gi, '\\3c /$1');

  // Parse with V8 vm.Script to guarantee zero JS syntax errors after escaping
  new vm.Script(safeJs, { filename: 'google-sites-inline-bundle.js' });

  // Verify no relative ./assets/ references leaked
  if (/["']\.\/assets\//.test(safeJs) || /url\(\s*["']?\.\/assets\//.test(safeCss)) {
    throw new Error('Relative ./assets/ reference detected in bundle output.');
  }

  const htmlParts = [
    '<!doctype html>',
    '<html lang="vi">',
    '<head>',
    '  <meta charset="UTF-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '  <title>Solver AI Agent — Chapters 68–71</title>',
    '  <link rel="preconnect" href="https://fonts.googleapis.com" />',
    '  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
    '  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />',
    '  <script src="https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"></script>',
    '  <style>',
    '    html, body, #root { margin: 0; padding: 0; width: 100%; min-height: 100%; }',
    safeCss,
    '  </style>',
    '</head>',
    '<body>',
    '  <div id="root"></div>',
    '  <script>',
    safeJs,
    '  </script>',
    '</body>',
    '</html>',
  ];

  const html = htmlParts.join('\n');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, html, 'utf8');

  const bytes = Buffer.byteLength(html, 'utf8');
  const kb = (bytes / 1024).toFixed(2);
  const jsKb = (Buffer.byteLength(safeJs, 'utf8') / 1024).toFixed(2);
  const cssKb = (Buffer.byteLength(safeCss, 'utf8') / 1024).toFixed(2);

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        outFile,
        totalBytes: bytes,
        totalKB: `${kb} KB`,
        jsKB: `${jsKb} KB`,
        cssKB: `${cssKb} KB`,
        vmSyntaxCheck: 'passed',
      },
      null,
      2
    )
  );
}

buildGoogleSitesEmbed().catch((err) => {
  console.error('Failed to build Google Sites embed:', err);
  process.exit(1);
});

