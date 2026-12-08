// node scripts/benchmark-file-search.mjs [--smoke] [--baseline=2e8f870]
// CHROME_PATH overrides Chrome's location; SAMPLES defaults to five per case.
// Native IPC is mocked. Warm runs preload the first/last viewport's icons.
import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, readFile, rm, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const smoke = process.argv.includes("--smoke");
const baseline = process.argv.find(arg => arg.startsWith("--baseline="))?.slice(11) || "2e8f870";
const samples = Number(process.env.SAMPLES || 5);
if (!Number.isInteger(samples) || samples < 1) throw new Error("SAMPLES must be a positive integer.");
const chromePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(path => path && existsSync(path));
if (!chromePath) throw new Error("Set CHROME_PATH to a Chromium browser executable.");
const temp = await realpath(await mkdtemp(join(tmpdir(), "station-file-search-benchmark-")));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, chrome, socket;
try {
  await symlink(join(root, "node_modules"), join(temp, "node_modules"));
  const before = name => execFileSync("git", ["show", `${baseline}:${name}`], { cwd: root, encoding: "utf8" });
  await writeFile(join(temp, "before-visuals.js"), before("src/lib/fileSearchVisuals.js"));
  await writeFile(join(temp, "before-icons.jsx"), before("src/features/file-search/FileSearchFileIcon.jsx").replace("@/lib/fileSearchVisuals", "./before-visuals.js"));
  await writeFile(join(temp, "before-view.jsx"), before("src/views/files/FileSearchView.jsx").replace("@/features/file-search/FileSearchFileIcon", "./before-icons.jsx"));
  await writeFile(join(temp, "bench.jsx"), await readFile(join(root, "scripts/fixtures/file-search-benchmark.jsx")));
  await writeFile(join(temp, "index.html"), '<html><body style="margin:0"><div id="root"></div><script type="module" src="./bench.jsx"></script></body></html>');
  const { build, createServer } = await import(pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")));
  await build({
    root: temp, configFile: join(root, "vite.config.js"), logLevel: "error",
    resolve: { dedupe: ["react", "react-dom"], alias: {
      "@benchmark/before-view": join(temp, "before-view.jsx"),
      "@benchmark/before-visuals": join(temp, "before-visuals.js"),
    } },
    build: { outDir: join(temp, "built"), emptyOutDir: true },
  });
  server = await createServer({ root: join(temp, "built"), configFile: false, logLevel: "error", server: { port: 1437, host: "127.0.0.1", strictPort: true } });
  await server.listen();
  const profile = join(temp, "chrome");
  chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1440,900", "http://127.0.0.1:1437"], { stdio: "ignore" });
  let page;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
      page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(page => page.type === "page");
      if (page) break;
    } catch { /* Wait for the isolated browser. */ }
    await delay(100);
  }
  if (!page) throw new Error("Chrome debugger did not start.");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
  const pending = new Map();
  let nextId = 0;
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
  });
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 120000);
    pending.set(id, response => { clearTimeout(timer); response.error ? reject(new Error(JSON.stringify(response.error))) : resolve(response.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const response = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result?.value;
  };
  const raw = [];
  let run = 0;
  for (const count of smoke ? [1000] : [1000, 10000]) {
    for (const warm of smoke ? [false] : [false, true]) {
      for (let sample = 0; sample < (smoke ? 1 : samples); sample++) {
        // Alternate ordering to reduce systematic warmup effects.
        for (const version of smoke ? ["after"] : sample % 2 ? ["after", "before"] : ["before", "after"]) {
          const search = `?run=${++run}`;
          await command("Page.navigate", { url: `http://127.0.0.1:1437/${search}` });
          let ready = false;
          for (let attempt = 0; attempt < 100; attempt++) {
            if (await evaluate(`location.search === ${JSON.stringify(search)} && window.benchmarkReady === true`)) { ready = true; break; }
            await delay(50);
          }
          if (!ready) throw new Error("Benchmark fixture did not load.");
          const result = await evaluate(`window.runBenchmark(${JSON.stringify(version)}, ${count}, ${warm})`);
          raw.push({ ...result, sample });
          console.log(JSON.stringify(raw.at(-1)));
          if (smoke) {
            console.log(await evaluate("window.checkInteractions()"));
            await command("Emulation.setDeviceMetricsOverride", { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
            await delay(150);
            const anchor = await evaluate(`(() => {
              const scroller = document.querySelector('[aria-label="File search workspace"]');
              scroller.scrollTop = scroller.scrollHeight / 2;
              return true;
            })()`);
            if (!anchor) throw new Error("Missing scroller after resize");
            await delay(150);
            const resized = await evaluate(`(() => {
              const rows = [...document.querySelectorAll('[data-file-result]')];
              if (!rows.length || rows.length >= 80) throw new Error('Resize lost virtualization');
              return { width: innerWidth, mountedRows: rows.length };
            })()`);
            console.log("Narrow layout:", JSON.stringify(resized));
          }
        }
      }
    }
  }
  if (!smoke) {
    const median = values => { const sorted = values.sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
    const summary = [];
    for (const count of [1000, 10000]) for (const warm of [false, true]) for (const version of ["before", "after"]) {
      const cases = raw.filter(row => row.count === count && row.warm === warm && row.version === version);
      const metrics = Object.fromEntries(["openMs", "selectionMs", "scrollFrameP95", "initialRows", "maxRows", "initialIconRequests", "initialIconPaths"].map(key => [key, Math.round(median(cases.map(row => row[key])) * 10) / 10]));
      summary.push({ count, warm, version, ...metrics });
    }
    const output = process.env.BENCHMARK_OUTPUT || join(tmpdir(), "station-file-search-virtual-results.json");
    await writeFile(output, JSON.stringify({ baseline, samples, note: "Production Chromium; mocked native IPC. Warm cache: first and last 50 entries preloaded. Timings include three animation frames for settling.", summary, raw }, null, 2));
    console.table(summary);
    console.log(`Results saved to ${output}`);
  }
} finally {
  socket?.close();
  chrome?.kill();
  await server?.close();
  await delay(250);
  await rm(temp, { recursive: true, force: true });
}
