import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api/payments': { target: 'http://localhost:4001', rewrite: (path) => path.replace(/^\/api\/payments/, '') },
      '/api/allocation': { target: 'http://localhost:4002', rewrite: (path) => path.replace(/^\/api\/allocation/, '') },
      '/api/scoring': { target: 'http://localhost:4003', rewrite: (path) => path.replace(/^\/api\/scoring/, '') },
      '/api/notifications': { target: 'http://localhost:4004', rewrite: (path) => path.replace(/^\/api\/notifications/, '') },
      '/api/read': { target: 'http://localhost:4005', rewrite: (path) => path.replace(/^\/api\/read/, '') },
      '/api/hub': { target: 'http://localhost:4013', rewrite: (path) => path.replace(/^\/api\/hub/, '') },
    },
  },
});
