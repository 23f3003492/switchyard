// Runs the app locally against a pretend Telegram, so you can click around without an account.
import { spawn } from "node:child_process";
const next = new URL("../node_modules/next/dist/bin/next", import.meta.url);
const { fileURLToPath } = await import("node:url");
spawn(process.execPath, [fileURLToPath(next), "dev", "-p", process.env.PORT || "3210"], {
  stdio: "inherit",
  env: { ...process.env, SWITCHYARD_DEMO: "1", APP_PASSWORD: "demo-password", APP_SECRET: "local-demo-secret-not-for-deploys", KV_REST_API_URL: "", KV_REST_API_TOKEN: "" },
});
