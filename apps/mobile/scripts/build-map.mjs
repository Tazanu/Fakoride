/**
 * Rebuild the map the app carries: assets/map/fako.pmtiles.
 *
 *   npm run map:build                  newest Protomaps build, whole of Fako
 *   npm run map:build -- --build 20261130
 *   npm run map:build -- --measure     only say how big it would be
 *
 * The map is OpenStreetMap as Protomaps publish it each day: one planet-sized
 * PMTiles archive, read here a tile at a time over HTTP range requests, so
 * nothing near its 140 GB is ever downloaded. The tiles that cover Fako are
 * copied into a small archive of the same kind, which ships inside the app.
 *
 * What it covers is the box OSRM routes over (osrm/Dockerfile): Idenau to
 * Muyuka, Limbe and the coast to the creeks past Tiko. Every zoom down to 14
 * over all of it, because MapLibre draws nothing where a tile is missing — a
 * town with full detail and a blank road between towns would be worse than
 * either. The mountain, the sea and the plantations are nearly empty tiles,
 * so it is the towns that cost the bytes.
 *
 * Why 14 and not 15: the camera never goes past CLOSE_ZOOM (14.5, in
 * map-frame.ts), and at 14.5 MapLibre draws zoom-14 tiles. Zoom 15 would be
 * 3.6 MB nobody sees; a finger that pinches past 14 gets the zoom-14 tiles
 * drawn larger, which vector tiles do cleanly. All of Fako at 14 is ~4 MB.
 *
 * The style (src/ui/map-style.ts) is written against Protomaps' layer schema
 * v4. The script refuses a build of any other major version, rather than
 * ship a map the style cannot draw.
 *
 * To pick up roads somebody has since mapped, run it again and commit the
 * archive. Missing roads are fixed in OpenStreetMap itself, not here.
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { FetchSource, PMTiles, zxyToTileId } from "pmtiles";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, "../assets/map/fako.pmtiles");

/** West, south, east, north. The same box as osrm/Dockerfile's FAKO_BBOX. */
const FAKO_BBOX = [8.9, 3.9, 9.55, 4.4];
const MAX_ZOOM = 14;
const SCHEMA_MAJOR = "4";
const BUILDS = "https://build-metadata.protomaps.dev/builds.json";
const PLANET = (key) => `https://build.protomaps.com/${key}`;
/** Range requests in flight at once. */
const PARALLEL = 24;

function args() {
  const a = process.argv.slice(2);
  const opt = { build: null, measure: false, out: OUT };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--build") opt.build = a[++i];
    else if (a[i] === "--measure") opt.measure = true;
    else if (a[i] === "--out") opt.out = resolve(a[++i]);
    else throw new Error(`Unknown option ${a[i]}`);
  }
  return opt;
}

// --- Which tiles -----------------------------------------------------------

function lonToX(lon, z) {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}
function latToY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

function tilesIn([w, s, e, n], maxZoom) {
  const out = [];
  for (let z = 0; z <= maxZoom; z++) {
    const [x0, x1] = [lonToX(w, z), lonToX(e, z)];
    const [y0, y1] = [latToY(n, z), latToY(s, z)];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([z, x, y]);
  }
  return out;
}

// --- Writing a PMTiles v3 archive -------------------------------------------
// The spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md

function varints(values) {
  const bytes = [];
  for (let v of values) {
    while (v >= 0x80) {
      bytes.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    bytes.push(v);
  }
  return bytes;
}

function serializeDirectory(entries) {
  const parts = [entries.length];
  let last = 0;
  for (const e of entries) {
    parts.push(e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) parts.push(e.runLength);
  for (const e of entries) parts.push(e.length);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    parts.push(i > 0 && e.offset === prev.offset + prev.length ? 0 : e.offset + 1);
  });
  return gzipSync(Buffer.from(varints(parts)));
}

/** The root directory, and leaves when the root alone will not fit in the first 16 KiB. */
function directories(entries) {
  const root = serializeDirectory(entries);
  if (127 + root.length <= 16_384) return { root, leaves: Buffer.alloc(0) };
  for (let perLeaf = 4096; ; perLeaf *= 2) {
    const rootEntries = [];
    const leafParts = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += perLeaf) {
      const leaf = serializeDirectory(entries.slice(i, i + perLeaf));
      rootEntries.push({ tileId: entries[i].tileId, offset, length: leaf.length, runLength: 0 });
      leafParts.push(leaf);
      offset += leaf.length;
    }
    const rootBytes = serializeDirectory(rootEntries);
    if (127 + rootBytes.length <= 16_384) return { root: rootBytes, leaves: Buffer.concat(leafParts) };
  }
}

function header(h) {
  const b = Buffer.alloc(127);
  b.write("PMTiles", 0, "ascii");
  b.writeUInt8(3, 7);
  const u64 = [
    h.rootOffset, h.rootLength, h.metaOffset, h.metaLength, h.leafOffset, h.leafLength,
    h.dataOffset, h.dataLength, h.addressed, h.entries, h.contents,
  ];
  u64.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 8 + i * 8));
  b.writeUInt8(1, 96); // clustered
  b.writeUInt8(2, 97); // directories gzipped
  b.writeUInt8(2, 98); // tiles gzipped
  b.writeUInt8(1, 99); // vector tiles
  b.writeUInt8(0, 100);
  b.writeUInt8(h.maxZoom, 101);
  const e7 = (d) => Math.round(d * 1e7);
  b.writeInt32LE(e7(h.bbox[0]), 102);
  b.writeInt32LE(e7(h.bbox[1]), 106);
  b.writeInt32LE(e7(h.bbox[2]), 110);
  b.writeInt32LE(e7(h.bbox[3]), 114);
  b.writeUInt8(h.centerZoom, 118);
  b.writeInt32LE(e7((h.bbox[0] + h.bbox[2]) / 2), 119);
  b.writeInt32LE(e7((h.bbox[1] + h.bbox[3]) / 2), 123);
  return b;
}

/** Tiles by id → one archive. Identical tiles (open sea, mostly) are stored once. */
function archive(tiles, metadata, bbox, maxZoom) {
  const sorted = [...tiles.entries()].sort((a, b) => a[0] - b[0]);
  const stored = new Map(); // hash → {offset, length}
  const chunks = [];
  const entries = [];
  let dataLength = 0;
  for (const [tileId, bytes] of sorted) {
    const hash = createHash("sha1").update(bytes).digest("hex");
    let at = stored.get(hash);
    if (!at) {
      at = { offset: dataLength, length: bytes.length };
      stored.set(hash, at);
      chunks.push(bytes);
      dataLength += bytes.length;
    }
    const last = entries[entries.length - 1];
    if (last && last.offset === at.offset && last.tileId + last.runLength === tileId) last.runLength++;
    else entries.push({ tileId, offset: at.offset, length: at.length, runLength: 1 });
  }

  const { root, leaves } = directories(entries);
  const meta = gzipSync(Buffer.from(JSON.stringify(metadata)));
  const rootOffset = 127;
  const metaOffset = rootOffset + root.length;
  const leafOffset = metaOffset + meta.length;
  const dataOffset = leafOffset + leaves.length;
  const head = header({
    rootOffset, rootLength: root.length,
    metaOffset, metaLength: meta.length,
    leafOffset, leafLength: leaves.length,
    dataOffset, dataLength,
    addressed: sorted.length, entries: entries.length, contents: stored.size,
    maxZoom, bbox, centerZoom: 11,
  });
  return Buffer.concat([head, root, meta, leaves, ...chunks]);
}

// --- Main ------------------------------------------------------------------

async function main() {
  const opt = args();
  const builds = await (await fetch(BUILDS)).json();
  const build = opt.build
    ? builds.find((b) => b.key === `${opt.build}.pmtiles`)
    : builds[builds.length - 1];
  if (!build) throw new Error(`No Protomaps build ${opt.build}`);
  if (!String(build.version).startsWith(`${SCHEMA_MAJOR}.`)) {
    throw new Error(`Build ${build.key} is schema ${build.version}; map-style.ts is written for v${SCHEMA_MAJOR}.`);
  }
  console.log(`Protomaps build ${build.key} (schema ${build.version})`);

  const planet = new PMTiles(new FetchSource(PLANET(build.key)));
  const metadata = await planet.getMetadata();

  const wanted = tilesIn(FAKO_BBOX, MAX_ZOOM);
  console.log(`${wanted.length} tiles to read, zoom 0–${MAX_ZOOM}`);
  const tiles = new Map();
  const byZoom = new Array(MAX_ZOOM + 1).fill(0);
  let done = 0;
  for (let i = 0; i < wanted.length; i += PARALLEL) {
    await Promise.all(
      wanted.slice(i, i + PARALLEL).map(async ([z, x, y]) => {
        for (let attempt = 1; ; attempt++) {
          try {
            const r = await planet.getZxy(z, x, y);
            if (r?.data && r.data.byteLength > 0) {
              const gz = gzipSync(Buffer.from(r.data), { level: 9 });
              tiles.set(zxyToTileId(z, x, y), gz);
              byZoom[z] += gz.length;
            }
            return;
          } catch (err) {
            if (attempt >= 4) throw err;
            await new Promise((ok) => setTimeout(ok, 500 * attempt));
          }
        }
      }),
    );
    done = Math.min(wanted.length, i + PARALLEL);
    if (done % (PARALLEL * 20) === 0 || done === wanted.length) process.stdout.write(`  ${done}/${wanted.length}\r`);
  }
  console.log();
  const mb = (n) => `${(n / 1_048_576).toFixed(2)} MB`;
  byZoom.forEach((n, z) => n > 0 && console.log(`  z${z}: ${mb(n)}`));

  const out = archive(
    tiles,
    { ...metadata, "fako:bbox": FAKO_BBOX.join(","), "fako:build": build.key },
    FAKO_BBOX,
    MAX_ZOOM,
  );
  console.log(`${tiles.size} tiles, ${mb(out.length)}`);
  if (opt.measure) return;
  mkdirSync(dirname(opt.out), { recursive: true });
  writeFileSync(opt.out, out);
  console.log(`Wrote ${opt.out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
