import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// ws: true forwards the Socket.IO upgrade on /api/socket.io.
const apiProxy = { '/api': { target: process.env.API_PROXY_TARGET ?? 'http://localhost:3000', xfwd: true, ws: true } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: apiProxy },
  preview: { port: 4173, proxy: apiProxy },
});
