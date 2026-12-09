import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * UXP 打包适配插件：
 * 1. 复制 manifest.json 与 icons 到 dist/，使 dist/ 可直接被 UXP Developer Tool 加载或打包为 .ccx
 * 2. 将 HTML 中的 type="module" crossorigin 转为经典 defer 脚本，确保在 UXP WebView 稳定运行
 */
function uxpBundlePlugin(): Plugin {
  return {
    name: 'uxp-bundle-plugin',
    transformIndexHtml(html) {
      return html
        .replace(/type="module"\s+crossorigin/g, 'defer')
        .replace(/crossorigin\s+href/g, 'href');
    },
    closeBundle() {
      const rootDir = __dirname;
      const distDir = path.resolve(rootDir, 'dist');
      const manifestSrc = path.resolve(rootDir, 'manifest.json');
      const manifestDst = path.resolve(distDir, 'manifest.json');
      if (fs.existsSync(manifestSrc)) {
        fs.copyFileSync(manifestSrc, manifestDst);
      }

      const iconsSrc = path.resolve(rootDir, 'public', 'icons');
      const iconsDst = path.resolve(distDir, 'icons');
      if (fs.existsSync(iconsSrc)) {
        fs.mkdirSync(iconsDst, { recursive: true });
        for (const file of fs.readdirSync(iconsSrc)) {
          fs.copyFileSync(path.join(iconsSrc, file), path.join(iconsDst, file));
        }
      }
    },
  };
}

export default defineConfig({
  root: 'src',
  base: './',
  plugins: [react(), uxpBundlePlugin()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/index.html'),
      external: ['photoshop', 'uxp', 'os'],
      output: {
        format: 'iife',
        entryFileNames: 'bundle.js',
        assetFileNames: 'assets/[name][extname]',
        inlineDynamicImports: true,
      },
    },
  },
});
