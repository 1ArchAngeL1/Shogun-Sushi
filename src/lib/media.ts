import "server-only";
import { promises as fs } from "fs";
import path from "path";
import {
  buildVariants,
  limitSharpForServer,
  mediaDirOf,
  readManifest,
  resolveDataDir,
  writeManifest,
} from "./media/core.mjs";
import { mediaKey, type MediaEntry, type MediaManifest } from "./media/key.mjs";

export type { MediaEntry, MediaManifest } from "./media/key.mjs";

/**
 * Server-side access to the pre-generated photo variants (see `media/core.mjs`).
 *
 * The manifest maps an image path, as stored on a menu item, to the files that
 * were generated for it. It is written by `scripts/build-media.mjs` at build
 * time and extended here whenever the admin uploads a photo.
 */

export const DATA_DIR = resolveDataDir();
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
export const MEDIA_DIR = mediaDirOf(DATA_DIR);

let cached: { mtimeMs: number; entries: MediaManifest } | null = null;

/**
 * The current manifest. Re-read only when the file changes on disk, so page
 * renders don't re-parse it and an upload or a re-run of the build script is
 * still picked up without a restart.
 */
export async function getMediaManifest(): Promise<MediaManifest> {
  let mtimeMs: number;
  try {
    mtimeMs = (await fs.stat(path.join(MEDIA_DIR, "manifest.json"))).mtimeMs;
  } catch {
    return {};
  }
  if (cached?.mtimeMs !== mtimeMs) {
    cached = { mtimeMs, entries: await readManifest(DATA_DIR) };
  }
  return cached.entries;
}

/** Variants for a menu item's image, or null when none were generated for it. */
export function mediaFor(
  manifest: MediaManifest,
  image: string | null | undefined,
): MediaEntry | null {
  return (image && manifest[mediaKey(image)]) || null;
}

// Uploads are rare and come from a single operator, but two in flight at once
// would otherwise race on the read-modify-write of the manifest.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Generate variants for a freshly uploaded image and record them under
 * `imagePath` (the path the menu item will store).
 */
export function registerMedia(imagePath: string, input: Buffer): Promise<MediaEntry> {
  const run = async () => {
    limitSharpForServer();
    const entry = await buildVariants(input, DATA_DIR);
    const entries = await readManifest(DATA_DIR);
    entries[mediaKey(imagePath)] = entry;
    await writeManifest(DATA_DIR, entries);
    return entry;
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
