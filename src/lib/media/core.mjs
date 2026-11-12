// Photo variant generator.
//
// Every menu photo is resized ONCE — when it is uploaded, or by
// `scripts/build-media.mjs` at build time — into a handful of fixed-width WebP
// files plus a tiny inline preview. Pages then link straight to those files, so
// serving a photo never involves image processing.
//
// (The site used to resize on request through `/_next/image`. On the production
// box that meant re-encoding multi-megabyte PNGs for every visitor, and after a
// few weeks of uptime individual images stopped responding altogether.)
//
// Plain ESM with JSDoc types so both Next (the upload route) and plain `node`
// (the scripts) can import it without a build step.

import sharp from "sharp";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { variantFile } from "./key.mjs";

/** @typedef {import("./key.mjs").MediaEntry} MediaEntry */
/** @typedef {import("./key.mjs").MediaManifest} MediaManifest */

/**
 * Widths generated for each photo. A menu card is ~360 CSS px wide on a phone
 * and 352 on desktop, so 800 is the workhorse: just over 2x for both. The
 * detail-page hero is larger (up to 552 CSS px) and uses the top two.
 */
export const VARIANT_WIDTHS = [320, 480, 640, 800, 1080, 1280];

const QUALITY = 74;
/** Width of the inline preview. ~200 bytes each; all of them ship in the HTML. */
const BLUR_WIDTH = 20;
/** Mixed into every id. Bump it to regenerate all variants after changing settings. */
const PIPELINE_VERSION = "v1";

const SHARP_INPUT = { failOn: /** @type {const} */ ("none"), limitInputPixels: 100_000_000 };

/**
 * Where runtime data lives: the menu JSON, admin uploads and photo variants.
 * `MENU_DATA_DIR` points it at a directory that survives deploys.
 * @param {string} [root] Project root; defaults to the working directory.
 */
export function resolveDataDir(root = process.cwd()) {
  return process.env.MENU_DATA_DIR?.trim() || path.join(root, "data");
}

/** @param {string} dataDir */
export function mediaDirOf(dataDir) {
  return path.join(dataDir, "media");
}

/** @param {string} dataDir */
function manifestPath(dataDir) {
  return path.join(mediaDirOf(dataDir), "manifest.json");
}

/** Stable id for a source image under the current pipeline settings. @param {Buffer} input */
export function sourceId(input) {
  return createHash("sha1").update(PIPELINE_VERSION).update(input).digest("hex").slice(0, 16);
}

/**
 * Write via a temp file + rename so a reader never sees a half-written file,
 * and so it works when the target is owned by another user but the directory
 * is writable (deploy user vs. service user on the server).
 * @param {string} file @param {string | Uint8Array} data
 */
export async function writeFileAtomic(file, data) {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

/** @param {string} dataDir @returns {Promise<MediaManifest>} */
export async function readManifest(dataDir) {
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath(dataDir), "utf8"));
    return parsed && typeof parsed.entries === "object" && parsed.entries ? parsed.entries : {};
  } catch {
    return {};
  }
}

/** @param {string} dataDir @param {MediaManifest} entries */
export async function writeManifest(dataDir, entries) {
  await fs.mkdir(mediaDirOf(dataDir), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  await writeFileAtomic(manifestPath(dataDir), JSON.stringify({ version: 1, entries: sorted }, null, 1));
}

/**
 * True when every file `entry` refers to is on disk.
 * @param {string} dataDir @param {MediaEntry} entry
 */
export async function variantsExist(dataDir, entry) {
  const dir = mediaDirOf(dataDir);
  for (const w of entry.widths) {
    try {
      await fs.access(path.join(dir, variantFile(entry.id, w)));
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Generate the WebP variants and inline preview for one image.
 *
 * Never upscales: a source narrower than the largest target is emitted at its
 * own width instead. Files are named by content hash, so they can be cached
 * forever and re-running is a no-op for anything already on disk.
 *
 * @param {Buffer} input Encoded source image (PNG, JPEG, WebP, AVIF…).
 * @param {string} dataDir
 * @returns {Promise<MediaEntry>}
 */
export async function buildVariants(input, dataDir) {
  const dir = mediaDirOf(dataDir);
  await fs.mkdir(dir, { recursive: true });

  const id = sourceId(input);
  const meta = await sharp(input, SHARP_INPUT).metadata();
  // EXIF-rotated phone photos report their sensor dimensions; use the upright ones.
  const srcW = meta.autoOrient?.width ?? meta.width;
  const srcH = meta.autoOrient?.height ?? meta.height;
  if (!srcW || !srcH) throw new Error("Could not read the image dimensions.");

  const top = Math.min(srcW, VARIANT_WIDTHS[VARIANT_WIDTHS.length - 1]);
  // Skip steps within 10% of the top one — they'd be near-duplicates.
  const widths = [...VARIANT_WIDTHS.filter((w) => w <= top * 0.9), top];

  for (const w of widths) {
    const file = path.join(dir, variantFile(id, w));
    try {
      await fs.access(file);
      continue;
    } catch {
      // Not generated yet.
    }
    const out = await sharp(input, SHARP_INPUT)
      .rotate()
      .resize({ width: w, withoutEnlargement: true })
      .webp({ quality: QUALITY, effort: 5, smartSubsample: true })
      .toBuffer();
    await writeFileAtomic(file, out);
  }

  const preview = await sharp(input, SHARP_INPUT)
    .rotate()
    .resize({ width: BLUR_WIDTH })
    // Higher quality than a 20px image seems to need: at lower settings the flat
    // background drifts off-colour and shows as a tinted box against the card
    // until the photo lands. It still comes to only ~170 bytes.
    .webp({ quality: 80, alphaQuality: 40, smartSubsample: true, effort: 6 })
    .toBuffer();

  return {
    id,
    w: top,
    h: Math.round((srcH * top) / srcW),
    widths,
    blur: `data:image/webp;base64,${preview.toString("base64")}`,
  };
}

/**
 * Keep libvips lean inside the long-running web server: no operation cache and
 * one thread, so an occasional upload can't balloon the process's memory.
 */
export function limitSharpForServer() {
  sharp.cache(false);
  sharp.concurrency(1);
}
