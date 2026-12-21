import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/web/',
  plugins: [react()],
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: ['es2020', 'safari15'],
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
          hls: ['hls.js'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/auth': 'http://127.0.0.1:8155',
      '/rest': 'http://127.0.0.1:8155',
      '/storage': 'http://127.0.0.1:8155',
      '/v1': 'http://127.0.0.1:8155',
      '/empfehlungen': 'http://127.0.0.1:8155',
      '/rueckblick': 'http://127.0.0.1:8155',
      '/party': 'http://127.0.0.1:8155',
      '/realtime': {
        target: 'ws://127.0.0.1:8155',
        ws: true,
      },
    },
  },
});
