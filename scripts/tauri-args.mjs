import { randomUUID } from "node:crypto";

export const CLEAN_DEV_PORT = 1422;

export function buildTauriArgs(input) {
  const args = [...input];
  const commandIndex = args.findIndex((argument) => !argument.startsWith("-"));
  const clean = args[commandIndex] === "dev:clean";
  if (!clean && args[commandIndex] !== "dev") return args;

  if (clean) {
    const separator = args.indexOf("--");
    const options = separator === -1 ? args : args.slice(0, separator);
    if (options.includes("--release")) {
      throw new Error("dev:clean requires a debug build; remove --release.");
    }
    args[commandIndex] = "dev";
  }
  args.splice(commandIndex + 1, 0, "--config", "src-tauri/tauri.dev.conf.json");

  if (clean) {
    // Generate once in the wrapper so Tauri's Rust restarts keep this profile.
    const identifier = `com.devcrashflash.station.dev.clean.${randomUUID()}`;
    const separator = args.indexOf("--");
    args.splice(separator === -1 ? args.length : separator, 0,
      "--config", JSON.stringify({
        identifier,
        build: { devUrl: `http://localhost:${CLEAN_DEV_PORT}` },
      }));
  }
  return args;
}
