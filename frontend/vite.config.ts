import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const apiBaseUrl = env['VITE_API_BASE_URL'] ?? '/api';

  return {
    plugins: [react(), tailwindcss()],
    define: {
      __ENCORE_API_BASE_URL__: JSON.stringify(apiBaseUrl),
    },
    server: {
      port: 5173,
      proxy: {
        '/health': 'https://encore-amber-eta.vercel.app/',
        '/api': 'https://encore-amber-eta.vercel.app/',
      },
    },
  };
});
