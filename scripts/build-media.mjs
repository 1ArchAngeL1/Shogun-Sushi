/**
 * Generates the photo variants the public pages link to.
 *
 *     npm run media          (also runs automatically as part of `npm run build`)
 *
 * Sources:
 *   - the product photos committed under `public/სუში გლოვოსთვის/`
 *   - everything the admin has uploaded, in `<data dir>/uploads/`
 *
 * For each one it writes fixed-width WebP files and an inline preview into
 * `<data dir>/media/` and records them in `manifest.json` there. The data dir is
 * `./data`, or `MENU_DATA_DIR` when set (production).
 *
 * Safe to re-run at any time: files are named by a hash of their source, so
 * anything already generated is skipped — a no-change run takes about a second.
 * New uploads don't need it; the upload route generates their variants itself.
 */
import { promises as fs } from "fs";
import path from "path";
import {
  buildVariants,
  readManifest,
  resolveDataDir,
  sourceId,
  variantsExist,
  writeManifest,
} from "../src/lib/media/core.mjs";
import { mediaKey } from "../src/lib/media/key.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const DATA_DIR = resolveDataDir(ROOT);

/** Public folder holding the committed product photos. */
const PHOTO_PUBLIC_DIR = "სუში გლოვოსთვის";
const RASTER_RE = /\.(png|jpe?g|webp|avif)$/i;

/** @returns {Promise<{ key: string, file: string }[]>} */
async function listSources() {
  const groups = [
    { dir: path.join(ROOT, "public", PHOTO_PUBLIC_DIR), urlPrefix: `/${PHOTO_PUBLIC_DIR}/` },
    { dir: path.join(DATA_DIR, "uploads"), urlPrefix: "/api/uploads/" },
  ];
  const sources = [];
  for (const { dir, urlPrefix } of groups) {
    let names;
    try {
      names = await fs.readdir(dir);
    } catch {
      continue; // e.g. no uploads yet
    }
    for (const name of names.filter((n) => RASTER_RE.test(n)).sort()) {
      sources.push({ key: mediaKey(urlPrefix + name), file: path.join(dir, name) });
    }
  }
  return sources;
}

const started = Date.now();
const manifest = await readManifest(DATA_DIR);
const sources = await listSources();
/** @type {import("../src/lib/media/key.mjs").MediaManifest} */
const generated = {};
let failed = 0;
let bytesIn = 0;

for (const { key, file } of sources) {
  try {
    const input = await fs.readFile(file);
    bytesIn += input.length;
    const known = manifest[key];
    if (known?.id === sourceId(input) && (await variantsExist(DATA_DIR, known))) continue;

    generated[key] = await buildVariants(input, DATA_DIR);
    console.log(`  ${path.basename(file)}  →  ${generated[key].widths.join(", ")}`);
  } catch (err) {
    // One unreadable file shouldn't block a deploy; that photo falls back to
    // its original on the page.
    failed++;
    console.warn(`  ! ${path.basename(file)}: ${err instanceof Error ? err.message : err}`);
  }
}

const built = Object.keys(generated).length;
if (built > 0) {
  // Re-read just before writing: the running site may have registered an
  // upload while this was working, and that entry must not be lost.
  await writeManifest(DATA_DIR, { ...(await readManifest(DATA_DIR)), ...generated });
}

console.log(
  `media: ${sources.length} photos (${(bytesIn / 1024 / 1024).toFixed(0)} MB of sources), ` +
    `${built} generated, ${sources.length - built - failed} already up to date` +
    (failed ? `, ${failed} FAILED` : "") +
    ` — ${((Date.now() - started) / 1000).toFixed(1)}s → ${path.join(DATA_DIR, "media")}`,
);
