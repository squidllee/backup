// Launch bench: fills a scratch library through the embedded backend's RPC.
// bun tools/bench/seed.ts <bench_host exe> <library dir> [images] [notes]
import { deflateSync } from "node:zlib";

const [exe, dir, imagesArg = "300", notesArg = "700"] = process.argv.slice(2);
const images = Number(imagesArg);
const notes = Number(notesArg);

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
function png(width: number, height: number, seed: number) {
  const raw = new Uint8Array((width * 3 + 1) * height);
  let s = seed * 2654435761;
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      s = (s * 1103515245 + 12345) >>> 0;
      const noise = ((x >> 4) * 7 + (y >> 4) * 13 + seed) & 15;
      raw[row + 1 + x * 3] = ((x * 255) / width + seed * 37 + noise) & 255;
      raw[row + 2 + x * 3] = ((y * 255) / height + seed * 11) & 255;
      raw[row + 3 + x * 3] = (((x + y) * 3 + seed * 5) ^ noise) & 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", new Uint8Array()),
  ];
  return Buffer.concat(parts);
}

const host = Bun.spawn([exe, dir], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const reader = host.stdout.getReader();
let line = "";
while (!line.includes("\n")) {
  const { value, done } = await reader.read();
  if (done) throw new Error("bench_host exited before printing its address");
  line += new TextDecoder().decode(value);
}
const { rpc, token } = JSON.parse(line.trim());
const call = async (method: string, body: unknown) => {
  const res = await fetch(`${rpc}/dev.getinkling.v1.LibraryService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Inkling-Client": "desktop",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method}: ${res.status} ${await res.text()}`);
  return res.json();
};

const words = "ink paper river window garden lamp ocean stone violet copper meadow signal harbor quiet lantern atlas".split(" ");
const sentence = (i: number, n: number) =>
  Array.from({ length: n }, (_, k) => words[(i * 7 + k * 13) % words.length]).join(" ");

const total = images + notes;
let n = 0;
for (let i = 0; i < total; i++) {
  // Images spread evenly through the library, so the newest cards include some.
  if (Math.floor(((i + 1) * images) / total) > Math.floor((i * images) / total)) {
    n++;
    const width = 1100 + ((n * 97) % 900);
    const height = 700 + ((n * 61) % 600);
    await call("SaveFile", {
      fileName: `screenshot-${n}.png`,
      mimeType: "image/png",
      bytes: png(width, height, n).toString("base64"),
    });
  } else {
    await call("CreateNote", { title: sentence(i, 4), body: sentence(i, 120) });
  }
  if (i % 100 === 0) console.log(`seeded ${i}/${total}`);
}
await call("CompleteOnboarding", {});
console.log("waiting for background jobs");
await call("WaitForIdleJobs", {});
const status = await call("GetStatus", {});
console.log(JSON.stringify(status));
host.stdin.end();
await host.exited;

// SaveFile still files every file as a Note on today's main, so the saved
// pictures are marked as images here, the way a real library holds them.
const { Database } = await import("bun:sqlite");
const db = new Database(`${dir}/library.sqlite`);
const marked = db
  .query("UPDATE items SET kind = 'Image' WHERE kind = 'Note' AND local_asset_path LIKE '%.png'")
  .run();
console.log(`marked ${marked.changes} pictures as images`);
db.close();
