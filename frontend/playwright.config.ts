import fs from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const useLocalEdge = !process.env.CI && process.platform === "win32" && fs.existsSync(edgePath);

export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: "http://127.0.0.1:4179",
    trace: "on-first-retry",
    ...(useLocalEdge
      ? {
          channel: "msedge",
          launchOptions: { args: ["--headless=new"] },
        }
      : {}),
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "node ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4179",
    url: "http://127.0.0.1:4179",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
