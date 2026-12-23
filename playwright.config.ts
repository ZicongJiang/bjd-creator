import { defineConfig } from '@playwright/test';

// Test the production build under a project sub-path, as GitHub Pages serves it.
const base = '/bjd-e2e/';
const executablePath = process.env.CHROMIUM_PATH;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL: `http://localhost:4319${base}`,
    viewport: { width: 1360, height: 820 },
    launchOptions: { ...(executablePath ? { executablePath } : {}), args: ['--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4319 --strictPort',
    env: { BASE_PATH: base },
    url: `http://localhost:4319${base}`,
    reuseExistingServer: false,
  },
});
