import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// Served by the companion at http://127.0.0.1:7349/studio/ (same origin as the API).
// Do not use the Vite dev server: the companion rejects foreign origins by design.
export default defineConfig({
  base: '/studio/',
  plugins: [vue()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 800,
    // render-surface.html: the interface preview's sandboxed chat surface (src/render/surface.js, docs/ui-preview.md §4.3)
    rollupOptions: { input: { main: 'index.html', surface: 'render-surface.html' } }
  }
});
