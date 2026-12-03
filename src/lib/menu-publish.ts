import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes } from "crypto";

import type { MenuData } from "./menu";
import { DATA_DIR } from "./media";
import { writeFileAtomic } from "./media/core.mjs";
import { getMenuData, saveMenuData } from "./menu-store";
import { validateMenuData } from "./menu-validate";
import {
  countChanges,
  describeChange,
  diffMenus,
  summarizeCounts,
} from "./menu-diff";

/**
 * Draft → publish → history for the menu.
 *
 * The public site only ever reads `menu.json` (see `menu-store.ts`). The admin
 * panel never writes it directly any more:
 *
 *   menu-draft.json          the admin's work in progress. Autosaved, survives
 *                            closing the tab, invisible to visitors.
 *   menu-versions/<id>.json  every menu that has been live, newest last.
 *   menu-versions/index.json what the history list shows about each one.
 *
 * Publishing validates the draft, records it in the history, and swaps it into
 * `menu.json` in one atomic rename — visitors see either the old menu or the
 * new one in full, never a mix. Restoring a version does the same with an old
 * entry, and is itself recorded, so a restore can be undone the same way.
 *
 * Every operation that writes runs through one in-process queue: the site is a
 * single Node process, so that is enough to stop a publish from interleaving
 * with a draft save.
 */

const DRAFT_FILE = path.join(DATA_DIR, "menu-draft.json");
const VERSIONS_DIR = path.join(DATA_DIR, "menu-versions");
const INDEX_FILE = path.join(VERSIONS_DIR, "index.json");

/** Published versions kept. Each is ~50 KB. The live one is never dropped. */
const MAX_VERSIONS = 50;
/** Change lines stored per history entry, for the history list. */
const MAX_CHANGE_LINES = 40;
const MAX_NOTE = 200;

export type VersionKind = "publish" | "restore" | "earlier";

export type VersionMeta = {
  id: string;
  /** ISO time it went live (for "earlier": when it was first recorded). */
  at: string;
  kind: VersionKind;
  note: string;
  /** For a restore: the version it brought back. */
  restoredFrom?: string;
  hash: string;
  items: number;
  categories: number;
  /** Compared with the menu that was live just before it. */
  summary: string;
  changes: string[];
  moreChanges: number;
};

export type AdminState = {
  /** What the editor shows: the saved draft, or the live menu if there is none. */
  draft: MenuData;
  hasDraft: boolean;
  draftSavedAt: string | null;
  /**
   * Identifies the draft the client is editing. Every write sends it back and
   * is refused if it has moved on — another tab saved, or someone published.
   */
  rev: string;
  /** Why the draft can't be published yet, or null if it can. */
  problem: string | null;
  live: MenuData;
  liveVersionId: string | null;
  /** Newest first. */
  versions: VersionMeta[];
};

/** The client is working from a stale draft. Maps to HTTP 409. */
export class ConflictError extends Error {}
/** The request can't be carried out as asked. Maps to HTTP 400. */
export class RequestError extends Error {}

type DraftFile = { rev: string; savedAt: string; data: MenuData };

// ── Queue ────────────────────────────────────────────────────────────────

let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

// ── Helpers ──────────────────────────────────────────────────────────────

function hashOf(data: MenuData): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 16);
}

function liveRev(live: MenuData): string {
  return `live-${hashOf(live)}`;
}

function newId(): string {
  // Sortable by time, unique within the millisecond.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

/** Just enough structure for the editor to render it; full checks run at publish. */
export function isMenuShaped(v: unknown): v is MenuData {
  if (!v || typeof v !== "object") return false;
  const d = v as Record<string, unknown>;
  return (
    Array.isArray(d.categories) &&
    Array.isArray(d.items) &&
    d.categories.every((c) => c && typeof c === "object") &&
    d.items.every((i) => i && typeof i === "object")
  );
}

async function readDraft(): Promise<DraftFile | null> {
  let raw: string;
  try {
    raw = await fs.readFile(DRAFT_FILE, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as DraftFile;
    if (typeof parsed.rev === "string" && isMenuShaped(parsed.data)) return parsed;
  } catch {
    // fall through
  }
  console.error("[menu-publish] ignoring unreadable draft file", DRAFT_FILE);
  return null;
}

async function readIndex(): Promise<VersionMeta[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(INDEX_FILE, "utf8"));
    return Array.isArray(parsed?.versions) ? parsed.versions : [];
  } catch {
    return [];
  }
}

async function writeIndex(versions: VersionMeta[]): Promise<void> {
  await fs.mkdir(VERSIONS_DIR, { recursive: true });
  await writeFileAtomic(INDEX_FILE, JSON.stringify({ versions }, null, 1));
}

function versionFile(id: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw new RequestError("Unknown version.");
  return path.join(VERSIONS_DIR, `${id}.json`);
}

/** The newest version whose content is what `menu.json` holds right now. */
function liveVersionOf(versions: VersionMeta[], liveHash: string): string | null {
  for (let i = versions.length - 1; i >= 0; i--) {
    if (versions[i].hash === liveHash) return versions[i].id;
  }
  return null;
}

/**
 * Append a version to the history. `previous` is the menu that was live before
 * it, for the change summary.
 */
async function recordVersion(
  versions: VersionMeta[],
  data: MenuData,
  previous: MenuData | null,
  meta: { kind: VersionKind; note?: string; restoredFrom?: string },
): Promise<VersionMeta> {
  const id = newId();
  await fs.mkdir(VERSIONS_DIR, { recursive: true });
  await writeFileAtomic(versionFile(id), JSON.stringify(data));

  const changes = previous ? diffMenus(previous, data) : [];
  const entry: VersionMeta = {
    id,
    at: new Date().toISOString(),
    kind: meta.kind,
    note: (meta.note ?? "").trim().slice(0, MAX_NOTE),
    ...(meta.restoredFrom ? { restoredFrom: meta.restoredFrom } : {}),
    hash: hashOf(data),
    items: data.items.length,
    categories: data.categories.length,
    summary: summarizeCounts(countChanges(changes)),
    changes: changes.slice(0, MAX_CHANGE_LINES).map(describeChange),
    moreChanges: Math.max(0, changes.length - MAX_CHANGE_LINES),
  };
  versions.push(entry);
  return entry;
}

/**
 * Make sure the menu that is live right now is in the history before it is
 * replaced, so the very first publish (or a menu restored from a nightly
 * backup by hand) can still be rolled back to.
 */
async function ensureLiveRecorded(versions: VersionMeta[], live: MenuData): Promise<void> {
  if (liveVersionOf(versions, hashOf(live))) return;
  await recordVersion(versions, live, null, {
    kind: "earlier",
    note: "The menu as it was before this change, saved automatically.",
  });
}

/** Drop the oldest versions beyond the limit, never the one that is live. */
async function prune(versions: VersionMeta[], liveHash: string): Promise<VersionMeta[]> {
  const liveId = liveVersionOf(versions, liveHash);
  const excess = versions.length - MAX_VERSIONS;
  if (excess <= 0) return versions;
  const drop = new Set(
    versions.filter((v) => v.id !== liveId).slice(0, excess).map((v) => v.id),
  );
  for (const id of drop) await fs.rm(versionFile(id), { force: true });
  return versions.filter((v) => !drop.has(v.id));
}

async function buildState(): Promise<AdminState> {
  const [live, draft, versions] = await Promise.all([
    getMenuData(),
    readDraft(),
    readIndex(),
  ]);
  return {
    draft: draft?.data ?? live,
    hasDraft: draft != null,
    draftSavedAt: draft?.savedAt ?? null,
    rev: draft?.rev ?? liveRev(live),
    problem: draft ? problemWith(draft.data) : null,
    live,
    liveVersionId: liveVersionOf(versions, hashOf(live)),
    versions: [...versions].reverse(),
  };
}

async function currentRev(): Promise<string> {
  const draft = await readDraft();
  return draft?.rev ?? liveRev(await getMenuData());
}

function problemWith(data: MenuData): string | null {
  try {
    validateMenuData(data);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "The draft is not valid.";
  }
}

// ── Public API ───────────────────────────────────────────────────────────

export function getAdminState(): Promise<AdminState> {
  return buildState();
}

/**
 * Store the editor's work in progress. Nothing here reaches the public site.
 * The draft is kept even if it wouldn't pass validation yet (an item still
 * being filled in); the returned `problem` says what blocks publishing.
 */
export function saveDraft(
  data: MenuData,
  baseRev: string,
): Promise<{ rev: string; savedAt: string; problem: string | null }> {
  return serialized(async () => {
    if ((await currentRev()) !== baseRev) {
      throw new ConflictError(
        "The draft was changed somewhere else (another tab, or it was published). Reload to continue from the latest version.",
      );
    }
    const draft: DraftFile = {
      rev: `draft-${randomBytes(6).toString("hex")}`,
      savedAt: new Date().toISOString(),
      data,
    };
    await fs.mkdir(DATA_DIR, { recursive: true });
    await writeFileAtomic(DRAFT_FILE, JSON.stringify(draft));
    return { rev: draft.rev, savedAt: draft.savedAt, problem: problemWith(data) };
  });
}

/** Throw the draft away; the editor goes back to the live menu. */
export function discardDraft(baseRev: string): Promise<AdminState> {
  return serialized(async () => {
    if ((await currentRev()) !== baseRev) {
      throw new ConflictError(
        "The draft was changed somewhere else. Reload before discarding it.",
      );
    }
    await fs.rm(DRAFT_FILE, { force: true });
    return buildState();
  });
}

/** Put the saved draft live, all at once, and record it in the history. */
export function publishDraft(baseRev: string, note: string): Promise<AdminState> {
  return serialized(async () => {
    const draft = await readDraft();
    const live = await getMenuData();
    if ((draft?.rev ?? liveRev(live)) !== baseRev) {
      throw new ConflictError(
        "The draft changed since you reviewed it. Reload and check it again before publishing.",
      );
    }
    if (!draft) throw new RequestError("There are no draft changes to publish.");

    let clean: MenuData;
    try {
      clean = validateMenuData(draft.data);
    } catch (err) {
      throw new RequestError(
        `Can't publish yet: ${err instanceof Error ? err.message : "the draft is not valid."}`,
      );
    }
    if (hashOf(clean) === hashOf(live)) {
      await fs.rm(DRAFT_FILE, { force: true });
      throw new RequestError("The draft is identical to the live menu — nothing to publish.");
    }

    const versions = await readIndex();
    await ensureLiveRecorded(versions, live);
    await recordVersion(versions, clean, live, { kind: "publish", note });
    // History first, then the swap: if the process dies in between, the new
    // version is listed but not marked live, and the site is unchanged.
    await writeIndex(versions);
    await saveMenuData(clean);
    await fs.rm(DRAFT_FILE, { force: true });
    await writeIndex(await prune(versions, hashOf(clean)));
    return buildState();
  });
}

/** The full menu of one history entry, for previewing a restore. */
export async function readVersion(id: string): Promise<MenuData> {
  try {
    const data = JSON.parse(await fs.readFile(versionFile(id), "utf8"));
    if (isMenuShaped(data)) return data;
  } catch {
    // fall through
  }
  throw new RequestError("That version is no longer available.");
}

/**
 * Put an earlier version live again, immediately. A draft in progress is left
 * alone — it is shown against the restored menu afterwards.
 */
export function restoreVersion(id: string): Promise<AdminState> {
  return serialized(async () => {
    const data = validateMenuData(await readVersion(id));
    const live = await getMenuData();
    if (hashOf(data) === hashOf(live)) {
      throw new RequestError("That version is already live.");
    }
    const versions = await readIndex();
    await ensureLiveRecorded(versions, live);
    await recordVersion(versions, data, live, { kind: "restore", restoredFrom: id });
    await writeIndex(versions);
    await saveMenuData(data);
    await writeIndex(await prune(versions, hashOf(data)));
    return buildState();
  });
}
