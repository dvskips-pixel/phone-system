import { defineConfig } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendRoot = dirname(fileURLToPath(import.meta.url));

function inlineProductionAssets() {
  return {
    name: 'inline-production-assets',
    apply: 'build',
    closeBundle() {
      const dist = resolve(frontendRoot, 'dist');
      let html = readFileSync(resolve(dist, 'index.html'), 'utf8');
      html = html.replace(/<script\b[^>]*\bsrc=["']([^"']+\.js)["'][^>]*><\/script>/g, (tag, asset) => {
        const source = readFileSync(resolve(dist, asset.replace(/^\.\//, '')), 'utf8');
        return `<script type="module">\n${source}\n</script>`;
      });
      html = html.replace(/<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*>/g, tag => {
        const asset = tag.match(/\bhref=["']([^"']+\.css)["']/)?.[1];
        if (!asset) return tag;
        const source = readFileSync(resolve(dist, asset.replace(/^\.\//, '')), 'utf8');
        return `<style>\n${source}\n</style>`;
      });
      html = html.replace(/<link\b[^>]*\brel=["']modulepreload["'][^>]*>/g, '');
      writeFileSync(resolve(dist, 'index.html'), html);
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [inlineProductionAssets()],
  build: {
    assetsInlineLimit: 300_000,
    rollupOptions: {
      output: { inlineDynamicImports: true }
    }
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3000'
    }
  }
});
