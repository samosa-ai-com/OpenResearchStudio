import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  timeout: 60000,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:18795",
    headless: true,
    viewport: { width: 1440, height: 900 },
  },
});
