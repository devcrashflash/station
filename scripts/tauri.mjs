import { spawn } from "node:child_process";
import { buildTauriArgs, CLEAN_DEV_PORT } from "./tauri-args.mjs";

const input = process.argv.slice(2);
const args = buildTauriArgs(input);

const child = spawn("tauri", args, {
  stdio: "inherit",
  env: input.includes("dev:clean")
    ? { ...process.env, STATION_DEV_PORT: String(CLEAN_DEV_PORT) }
    : process.env,
});

child.on("error", (error) => {
  console.error(`Failed to start Tauri: ${error.message}`);
  process.exitCode = 1;
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exitCode = code ?? 1;
});
