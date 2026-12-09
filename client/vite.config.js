import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('error', (_err, _req, res) => {
            if (res && !res.headersSent && typeof res.writeHead === 'function') {
              res.writeHead(502, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  status: 'ERROR',
                  code: 'LOCAL_BACKEND_OFFLINE',
                  message:
                    'Local backend API on port 5000 is not running. Start the full stack with "npm run dev" from the project root (or "npm --prefix server start").',
                })
              );
            }
          });
        },
      },
    },
  },
});

