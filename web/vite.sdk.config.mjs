// Library build of the session SDK (src/sdk/index.mjs) into dist-sdk/: one ES module with Vue external,
// one stylesheet scoped to .neo-sdk so it cannot restyle the host page.
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import neoScope from './scripts/postcss-neo-scope.mjs'

export default defineConfig({
  plugins: [vue()],
  // Assets (the highlight worker) resolve next to neo-session.js wherever the host serves it.
  base: './',
  css: { postcss: { plugins: [neoScope({ scope: '.neo-sdk' })] } },
  build: {
    outDir: 'dist-sdk',
    emptyOutDir: true,
    cssCodeSplit: false,
    copyPublicDir: false,
    // Fonts (KaTeX) stay files next to the stylesheet instead of base64 inside it.
    assetsInlineLimit: 0,
    lib: {
      entry: fileURLToPath(new URL('./src/sdk/index.mjs', import.meta.url)),
      formats: ['es'],
      fileName: () => 'neo-session.js',
      cssFileName: 'style',
    },
    rollupOptions: {
      external: ['vue'],
      output: { assetFileNames: asset => asset.name?.endsWith('.css') ? 'style.css' : 'assets/[name]-[hash][extname]' },
    },
  },
})
