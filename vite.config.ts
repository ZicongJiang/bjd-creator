import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Project pages live under /<repo>/. The deploy workflow passes that path in.
const base = process.env.BASE_PATH ? `${process.env.BASE_PATH.replace(/\/+$/, '')}/` : '/';

export default defineConfig({
  root: 'web',
  base,
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
  worker: { format: 'es' },
  test: { root: '.', include: ['tests/**/*.test.ts'], testTimeout: 60_000 },
});
