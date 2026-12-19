import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022' },
  define: { __VERCEL__: JSON.stringify(!!process.env.VERCEL) },
});
