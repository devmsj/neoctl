// Builds sdk-example/ (a host page using dist-sdk) into dist-sdk-example/ for the SDK browser test.
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('./sdk-example/', import.meta.url)),
  base: './',
  build: { outDir: fileURLToPath(new URL('./dist-sdk-example/', import.meta.url)), emptyOutDir: true },
})
