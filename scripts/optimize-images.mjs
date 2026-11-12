/**
 * Source-image compressor.
 *
 * The product photography ships as 2880×1620 PNGs (~4.5 MB each). `next/image`
 * resizes those on demand, but it still has to decode a 4.7-megapixel PNG on the
 * first request for every width/format combination — which is what made the menu
 * feel slow. This script bakes the photos down to sensibly sized WebP once, so
 * the optimizer starts from a ~40 KB file instead.
 *
 * Run it whenever photos are added or replaced:
 *
 *     npm run optimize:images
 *
 * Originals are moved to `assets-src/` (git-ignored) on the first run and read
 * from there afterwards, so re-running never re-compresses an already-compressed
 * file. The resulting `.webp` files are committed.
 *
 * These 1600px files are the *sources* for the sizes visitors actually download:
 * `scripts/build-media.mjs` (part of `npm run build`) derives the per-width
 * variants and inline previews from them.
 */
import sharp from "sharp";
import { promises as fs } from "fs";
import path from "path";

const ROOT = path.join(import.meta.dirname, "..");

/** Largest width any layout asks for; see `deviceSizes` in next.config.js. */
const MAX_WIDTH = 1600;
const QUALITY = 80;

/** Public folder the menu links to. The URL path must stay stable. */
const PHOTO_PUBLIC_DIR = "სუში გლოვოსთვის";

const ORIGINALS_DIR = path.join(ROOT, "assets-src");
const PHOTO_SRC = path.join(ORIGINALS_DIR, "product-photos");
const PHOTO_OUT = path.join(ROOT, "public", PHOTO_PUBLIC_DIR);
const BRAND_SRC = path.join(ORIGINALS_DIR, "brand");

const SOURCE_RE = /\.(png|jpe?g)$/i;

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

async function exists(p) {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * First run only: lift the heavy originals out of `public/` so they stop being
 * deployed, and keep them around as the input for future runs.
 */
async function stageOriginals(from, to, filter) {
  await fs.mkdir(to, { recursive: true });
  if (!(await exists(from))) return;
  for (const name of await fs.readdir(from)) {
    if (!filter(name)) continue;
    const target = path.join(to, name);
    if (await exists(target)) continue;
    await fs.rename(path.join(from, name), target);
    console.log(`  moved ${name} → ${path.relative(ROOT, to)}/`);
  }
}

/** True when the alpha channel is entirely opaque, i.e. it only wastes bytes. */
async function alphaIsPointless(image) {
  const { hasAlpha } = await image.metadata();
  if (!hasAlpha) return false;
  const { channels } = await image.stats();
  return channels.length > 3 && channels[3].min === 255;
}

async function compressPhotos() {
  await stageOriginals(PHOTO_OUT, PHOTO_SRC, (n) => SOURCE_RE.test(n));

  const names = (await fs.readdir(PHOTO_SRC)).filter((n) => SOURCE_RE.test(n)).sort();
  if (names.length === 0) {
    // A fresh clone has the compressed .webp files but not the originals (those
    // are git-ignored), so there is nothing to compress.
    console.log(
      `  no originals in ${path.relative(ROOT, PHOTO_SRC)} — nothing to do.\n` +
        `  Restore them from git history to re-compress at different settings.`,
    );
    return;
  }
  await fs.mkdir(PHOTO_OUT, { recursive: true });

  let before = 0;
  let after = 0;

  for (const name of names) {
    const srcPath = path.join(PHOTO_SRC, name);
    const outName = `${name.replace(SOURCE_RE, "")}.webp`;
    const input = await fs.readFile(srcPath);

    let pipeline = sharp(input).resize({ width: MAX_WIDTH, withoutEnlargement: true });
    if (await alphaIsPointless(sharp(input))) pipeline = pipeline.removeAlpha();

    const out = await pipeline.webp({ quality: QUALITY, effort: 6 }).toBuffer();
    await fs.writeFile(path.join(PHOTO_OUT, outName), out);

    before += input.length;
    after += out.length;
    console.log(`  ${name.padEnd(44)} ${kb(input.length).padStart(9)} → ${kb(out.length)}`);
  }

  console.log(
    `\n${names.length} photos: ${kb(before)} → ${kb(after)} ` +
      `(${(before / after).toFixed(0)}× smaller)`,
  );
}

/**
 * Keep a lossless WebP of the seigaiha pattern as the master copy.
 * `scripts/build-brand-assets.mjs` cuts the band the pages show from it.
 */
async function compressBrandPattern() {
  const name = "SHOGUN SHUSHI-03.png";
  await stageOriginals(path.join(ROOT, "public"), BRAND_SRC, (n) => n === name);

  const srcPath = path.join(BRAND_SRC, name);
  if (!(await exists(srcPath))) return;

  const input = await fs.readFile(srcPath);
  const out = await sharp(input).webp({ lossless: true, effort: 6 }).toBuffer();
  await fs.writeFile(path.join(ROOT, "public", name.replace(/\.png$/, ".webp")), out);
  console.log(`\n  ${name.padEnd(44)} ${kb(input.length).padStart(9)} → ${kb(out.length)} (lossless)`);
}

/**
 * The editable menu store persists image paths, so point any row that still
 * references a staged-away original at its `.webp` replacement.
 */
async function migrateMenuStore() {
  const file = path.join(process.env.MENU_DATA_DIR?.trim() || path.join(ROOT, "data"), "menu.json");
  if (!(await exists(file))) return;

  const raw = await fs.readFile(file, "utf8");
  const prefix = encodeURI(`/${PHOTO_PUBLIC_DIR}/`);
  const migrated = raw.replace(
    new RegExp(`("image":\\s*")(${prefix}[^"]+?)\\.(?:png|jpe?g)(")`, "gi"),
    "$1$2.webp$3",
  );
  if (migrated === raw) return;

  await fs.writeFile(file, migrated, "utf8");
  console.log(`\n  repointed image paths in ${path.relative(ROOT, file)}`);
}

console.log("Compressing product photos…\n");
await compressPhotos();
await compressBrandPattern();
await migrateMenuStore();
