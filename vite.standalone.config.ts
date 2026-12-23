import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Fold scripts and styles into one HTML file that opens from disk without a server. */
function singleFile(): Plugin {
  return {
    name: 'single-file',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset') throw new Error('index.html missing');
      let html = String(page.source);
      let script = '';
      let style = '';
      for (const [name, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') script += item.code;
        else if (name.endsWith('.css')) style += String(item.source);
        if (name !== 'index.html') delete bundle[name];
      }
      html = html.replace(/<script type="module"[^>]*><\/script>/, '').replace(/<link rel="stylesheet"[^>]*>/, '');
      // Function replacers keep "$" sequences in the code intact.
      html = html.replace('</head>', () => `<style>${style}</style></head>`);
      // Optional private head model. The result must not be published.
      const rig = process.env.HEAD_RIG && readFileSync(process.env.HEAD_RIG, 'utf8').replace(/</g, '\\u003c');
      if (rig) html = html.replace('</body>', () => `<script type="application/json" id="embedded-rig">${rig}</script></body>`);
      html = html.replace('</body>', () => `<script type="module">${script.replace(/<\/script/gi, '<\\/script')}</script></body>`);
      page.source = html;
    },
  };
}

/** Swap modules that need a server for versions that carry their data inline. */
function inlineModules(): Plugin {
  return {
    name: 'inline-modules',
    enforce: 'pre',
    resolveId(source, importer) {
      if (/\/(create-worker|asset-url)$/.test(source)) return this.resolve(`${source}.standalone`, importer);
      return null;
    },
  };
}

export default defineConfig({
  root: 'web',
  base: './',
  publicDir: false,
  plugins: [inlineModules(), react(), singleFile()],
  assetsInclude: ['**/*.glb'],
  build: {
    outDir: '../dist-standalone', emptyOutDir: true, target: 'es2022',
    assetsInlineLimit: 10_000_000, cssCodeSplit: false, modulePreload: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  worker: { format: 'iife', rolldownOptions: { output: { codeSplitting: false } } },
});
