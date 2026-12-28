// Launch bench: starts the release app on a library again and again and times,
// from process start, when the cards painted. Each run's moments are relative
// to the spawn, in milliseconds.
// bun tools/bench/launch.ts --exe <app> --library <dir> --runs 10 [--cold "<cmd>"] [--label x] [--out file.json]
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const exe = resolve(args.get("exe")!);
const library = resolve(args.get("library")!);
const runs = Number(args.get("runs") ?? "10");
const cold = args.get("cold");
const label = args.get("label") ?? (cold ? "cold" : "warm");
const out = args.get("out");
const probe = resolve(import.meta.dir, "probe.js");
const isWindows = process.platform === "win32";

let pending: ((marks: Record<string, number>) => void) | undefined;
let latest: Record<string, number> = {};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const marks = JSON.parse(await req.text());
    if (process.env.BENCH_DEBUG) console.log("probe", JSON.stringify(marks));
    latest = { ...latest, ...marks };
    if (marks.thumbnailsLoaded) pending?.(latest);
    return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
  },
});
const report = `http://127.0.0.1:${server.port}/`;

const stop = (pid: number, proc: ReturnType<typeof Bun.spawn>) => {
  if (isWindows) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else proc.kill("SIGTERM");
};

const results: Record<string, number>[] = [];
for (let run = 1; run <= runs; run++) {
  if (cold) {
    const r = spawnSync(cold, { shell: true, stdio: "inherit" });
    if (r.status !== 0) throw new Error(`cold-cache command failed: ${cold}`);
  }
  latest = {};
  const appMarks: Record<string, number> = {};
  const done = new Promise<Record<string, number>>((res) => (pending = res));
  const t0 = performance.timeOrigin + performance.now();
  const proc = Bun.spawn([exe, "--library-directory", library], {
    env: { ...process.env, INKLING_BENCH_SCRIPT: probe, INKLING_BENCH_REPORT: report },
    stdout: "pipe",
    stderr: "ignore",
  });
  (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk);
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        const m = /^INKLING_BENCH (\w+) ([\d.]+)/.exec(line);
        if (m) appMarks[m[1]] = Number(m[2]);
      }
    }
  })();
  const timeout = new Promise<undefined>((res) => setTimeout(() => res(undefined), 90_000));
  const marks = await Promise.race([done, timeout]);
  await Bun.sleep(300);
  stop(proc.pid, proc);
  await Promise.race([proc.exited, Bun.sleep(10_000)]);
  if (!marks) {
    console.log(`${label} run ${run}: no cards within 90 s (partial: ${JSON.stringify({ ...appMarks, ...latest })})`);
    continue;
  }
  const rel = (v?: number) => (v === undefined ? undefined : Math.round(v - t0));
  const row = {
    run,
    main: rel(appMarks.main),
    backendReady: rel(appMarks.backendReady),
    windowBuilt: rel(appMarks.windowBuilt),
    navigationStart: rel(marks.navigationStart),
    domContentLoaded: rel(marks.domContentLoaded),
    firstContentfulPaint: rel(marks.firstContentfulPaint),
    cardsInDom: rel(marks.cardsInDom),
    cardsPainted: rel(marks.cardsPainted),
    thumbnailsLoaded: rel(marks.thumbnailsLoaded),
    cards: marks.cardCount,
    images: marks.images,
  } as Record<string, number>;
  results.push(row);
  console.log(`${label} run ${run}: ${JSON.stringify(row)}`);
  await Bun.sleep(1500);
}
server.stop(true);

const keys = ["main", "backendReady", "windowBuilt", "navigationStart", "domContentLoaded", "firstContentfulPaint", "cardsInDom", "cardsPainted", "thumbnailsLoaded"];
const median = (xs: number[]) => {
  const s = xs.filter((x) => x !== undefined).sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : undefined;
};
const summary = Object.fromEntries(keys.map((k) => [k, median(results.map((r) => r[k]))]));
console.log(`${label} median of ${results.length}: ${JSON.stringify(summary)}`);
if (out) await Bun.write(out, JSON.stringify({ label, platform: process.platform, runs: results, median: summary }, null, 2));
