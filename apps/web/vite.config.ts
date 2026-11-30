import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.VITE_API_PROXY ?? 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/v1': { target: api, ws: true, changeOrigin: true },
      '/health': { target: api },
    },
  },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
