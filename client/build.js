/**
 * Bundles client/src into public/app.js.
 * Only needed if you change the React code:  npm run build:ui
 */
const path = require('path');
const esbuild = require('esbuild');

esbuild
  .build({
    entryPoints: [path.join(__dirname, 'src', 'main.jsx')],
    outfile: path.join(__dirname, '..', 'public', 'app.js'),
    bundle: true,
    minify: true,
    sourcemap: false,
    target: ['es2019'],
    jsx: 'automatic',
    loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'info',
  })
  .catch(() => process.exit(1));
