import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:https` serves over HTTPS on your LAN. iOS only exposes the motion sensors
// (needed for gyro steering) to pages served over HTTPS.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: mode === 'https' ? [basicSsl()] : [],
  optimizeDeps: { exclude: ['jolt-physics'] },
  build: { target: 'es2020', chunkSizeWarningLimit: 4500 },
}));
