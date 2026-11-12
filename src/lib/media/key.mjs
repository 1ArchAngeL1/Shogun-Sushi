// Pure helpers for the pre-generated photo variants. No Node APIs in here, so
// this file is safe to import from client components, server code and the CLI
// scripts alike. See `core.mjs` for how the variants are produced.

/**
 * One photo's pre-generated renditions.
 * @typedef {object} MediaEntry
 * @property {string} id      Content hash; part of every variant's filename.
 * @property {number} w       Width of the largest variant, in pixels.
 * @property {number} h       Height of the largest variant, in pixels.
 * @property {number[]} widths Every generated width, ascending.
 * @property {string} blur    Tiny inline preview as a `data:` URL.
 */

/** Maps a photo (see `mediaKey`) to its renditions. @typedef {Record<string, MediaEntry>} MediaManifest */

/** URL prefix the variants are served under (`src/app/media/[name]/route.ts`). */
export const MEDIA_ROUTE = "/media";

/** The only filenames the media route will serve. */
export const VARIANT_FILE_RE = /^[a-f0-9]{16}-\d{2,4}\.webp$/;

/**
 * Manifest key for an image path as stored in the menu (`item.image`).
 *
 * The extension is dropped on purpose: a menu row saved while a photo was still
 * `foo.png` keeps resolving after that file is replaced by `foo.webp`.
 * @param {string} imagePath
 * @returns {string}
 */
export function mediaKey(imagePath) {
  let p = imagePath.split(/[?#]/)[0];
  try {
    p = decodeURI(p);
  } catch {
    // Not valid percent-encoding — use the path as written.
  }
  return p.replace(/\.[a-z0-9]{2,5}$/i, "").normalize("NFC");
}

/** @param {string} id @param {number} width */
export function variantFile(id, width) {
  return `${id}-${width}.webp`;
}

/** @param {string} id @param {number} width */
export function variantUrl(id, width) {
  return `${MEDIA_ROUTE}/${variantFile(id, width)}`;
}

/** `srcset` listing every variant. @param {Pick<MediaEntry, "id" | "widths">} entry */
export function srcSetFor(entry) {
  return entry.widths.map((w) => `${variantUrl(entry.id, w)} ${w}w`).join(", ");
}

/**
 * Smallest variant at least `target` pixels wide, or the largest one there is.
 * @param {Pick<MediaEntry, "widths">} entry
 * @param {number} target
 */
export function nearestWidth(entry, target) {
  return entry.widths.find((w) => w >= target) ?? entry.widths[entry.widths.length - 1];
}
