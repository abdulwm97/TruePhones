import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  use: {
    baseURL: 'http://localhost:5174',
    channel: 'chrome',
    headless: true,
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required']
    }
  },
  webServer: {
    command: 'npm.cmd run dev:vite',
    url: 'http://localhost:5174',
    reuseExistingServer: !process.env.CI,
    timeout: 30000
  }
});
