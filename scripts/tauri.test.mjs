import assert from "node:assert/strict";
import test from "node:test";
import { buildTauriArgs } from "./tauri-args.mjs";

test("normal dev keeps its config and forwards options and app arguments", () => {
  const input = ["dev", "--no-watch", "--", "--", "--background"];
  assert.deepEqual(buildTauriArgs(input), [
    "dev", "--config", "src-tauri/tauri.dev.conf.json", ...input.slice(1),
  ]);
  assert.equal(input[0], "dev");
});

test("clean invocations get unique profiles and keep forwarded arguments intact", () => {
  const input = ["-v", "dev:clean", "--config", "custom.json", "--", "--", "--background"];
  const first = buildTauriArgs(input);
  const second = buildTauriArgs(input);
  assert.deepEqual(first.slice(0, 6), [
    "-v", "dev", "--config", "src-tauri/tauri.dev.conf.json", "--config", "custom.json",
  ]);
  assert.equal(first[6], "--config");
  const { identifier } = JSON.parse(first[7]);
  assert.equal(JSON.parse(first[7]).build.devUrl, "http://localhost:1422");
  assert.match(identifier, /^com\.devcrashflash\.station\.dev\.clean\.[a-f0-9-]+$/);
  assert.notEqual(identifier, JSON.parse(second[7]).identifier);
  assert.deepEqual(first.slice(8), ["--", "--", "--background"]);
  assert.equal(input[1], "dev:clean");
});

test("other Tauri commands pass through unchanged", () => {
  for (const input of [[], ["--help"], ["build", "--release"], ["info"]]) {
    assert.deepEqual(buildTauriArgs(input), input);
  }
});

test("clean mode rejects release builds but permits a release application argument", () => {
  assert.throws(() => buildTauriArgs(["dev:clean", "--release"]), /requires a debug build/);
  assert.doesNotThrow(() => buildTauriArgs(["dev:clean", "--", "--", "--release"]));
});
