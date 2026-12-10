"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { saleOf } from "@/lib/menu";
import { en } from "@/lib/dictionaries/en";
import { BadgePill, badgeOrder } from "@/components/ItemBadges";
import { mediaKey, nearestWidth, variantUrl } from "@/lib/media/key.mjs";
import {
  countChanges,
  describeChange,
  diffMenus,
  summarizeCounts,
  type MenuChange,
} from "@/lib/menu-diff";
import type { AdminState, VersionMeta } from "@/lib/menu-publish";
import type {
  Availability,
  MenuData,
  StoredCategory,
  StoredItem,
} from "@/lib/menu";

/**
 * Draft status. Edits are autosaved to the server as a draft shortly after
 * they're made; none of it reaches the public site until "Publish".
 *
 *   saved     the server has everything on screen
 *   pending   edits waiting for the autosave timer
 *   saving    a save is in flight
 *   error     the last save failed; retried automatically
 *   conflict  the draft moved on elsewhere; editing stops until a reload
 */
type DraftStatus = "saved" | "pending" | "saving" | "error" | "conflict";

const AUTOSAVE_DELAY = 700;
const RETRY_DELAY = 5000;

const LOCALE_LABEL: Record<string, string> = { en: "English", ka: "ქართული" };

/** Badge names as the English site shows them. */
const BADGE_LABELS = en.badges;

/** What the dashboard knows about a photo's pre-generated variants. */
type Thumb = { id: string; widths: number[] };
type ThumbIndex = Record<string, Thumb>;

/** How an item or category differs from the live menu, for the list markers. */
type Mark = { label: "NEW" | "EDITED"; detail: string };

/**
 * Photo variants by image path, plus a way to add the entry returned by a fresh
 * upload. Shared through context because the previews sit several components
 * below the dashboard root.
 */
const ThumbsContext = createContext<{
  thumbs: ThumbIndex;
  addThumb: (path: string, thumb: Thumb) => void;
}>({ thumbs: {}, addThumb: () => {} });

/**
 * Thumbnail URL for the admin previews. Without this the list would pull ~80
 * full-size photos into 48px boxes; the smallest pre-generated variant is a few
 * KB. Images with no variants (SVG, GIF) are shown as stored.
 */
function useThumbUrl(src: string | null | undefined): string | null {
  const { thumbs } = useContext(ThumbsContext);
  if (!src) return null;
  const thumb = thumbs[mediaKey(src)];
  return thumb ? variantUrl(thumb.id, nearestWidth(thumb, 256)) : src;
}

/** useLayoutEffect that degrades to useEffect during SSR (avoids the warning). */
const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Same output on the server and in the browser, whatever their locales. */
function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Tbilisi",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type Dialog =
  | { type: "publish" }
  | { type: "discard" }
  | { type: "restore"; version: VersionMeta };

export function AdminDashboard({
  initialState,
  initialThumbs,
  badges,
  locales,
}: {
  initialState: AdminState;
  initialThumbs: ThumbIndex;
  badges: string[];
  locales: string[];
}) {
  const router = useRouter();
  const [data, setData] = useState<MenuData>(initialState.draft);
  const [live, setLive] = useState<MenuData>(initialState.live);
  const [versions, setVersions] = useState<VersionMeta[]>(initialState.versions);
  const [liveVersionId, setLiveVersionId] = useState(initialState.liveVersionId);
  const [problem, setProblem] = useState<string | null>(initialState.problem);
  const [thumbs, setThumbs] = useState<ThumbIndex>(initialThumbs);
  const thumbsContext = useMemo(
    () => ({
      thumbs,
      addThumb: (path: string, thumb: Thumb) =>
        setThumbs((prev) => ({ ...prev, [mediaKey(path)]: thumb })),
    }),
    [thumbs],
  );
  const [tab, setTab] = useState<"items" | "categories" | "history">("items");
  const [status, setStatus] = useState<DraftStatus>("saved");
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "error" } | null>(
    null,
  );
  const [dialog, setDialog] = useState<Dialog | null>(null);

  // ── Autosave ────────────────────────────────────────────────────────────
  // The draft the server holds is identified by `rev`; each save sends the rev
  // it replaces, so two tabs can't silently overwrite each other.
  const revRef = useRef(initialState.rev);
  const dataRef = useRef(data);
  const unsentRef = useRef(false); // edits the server hasn't been sent yet
  const inFlightRef = useRef(false);
  const conflictRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  const flush = useCallback(async function flush(): Promise<void> {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (inFlightRef.current || !unsentRef.current || conflictRef.current) return;

    inFlightRef.current = true;
    unsentRef.current = false;
    setStatus("saving");
    let retry = false;
    try {
      const res = await fetch("/api/admin/menu", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rev: revRef.current, data: dataRef.current }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409) {
        conflictRef.current = true;
        setStatus("conflict");
        setMessage({ text: body.error ?? "The draft changed elsewhere.", tone: "error" });
        return;
      }
      if (!res.ok) {
        unsentRef.current = true;
        retry = true;
        setStatus("error");
        setMessage({ text: body.error ?? "Saving the draft failed.", tone: "error" });
        return;
      }
      revRef.current = body.rev;
      setProblem(body.problem ?? null);
    } catch {
      unsentRef.current = true;
      retry = true;
      setStatus("error");
      setMessage({ text: "Network error — the draft isn't saved yet. Retrying…", tone: "error" });
      return;
    } finally {
      inFlightRef.current = false;
      if (retry) timerRef.current = setTimeout(() => void flush(), RETRY_DELAY);
    }
    // Edits made while that save was in flight go out next.
    if (unsentRef.current) {
      void flush();
    } else {
      setStatus("saved");
      setMessage((m) => (m?.tone === "error" ? null : m));
    }
  }, []);

  // Don't let the tab close on edits that haven't reached the server.
  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (unsentRef.current || inFlightRef.current) e.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  /** Apply an immutable mutation to the draft, and schedule an autosave. */
  const mutate = useCallback(
    (fn: (draft: MenuData) => void) => {
      if (conflictRef.current) return;
      setData((prev) => {
        const draft: MenuData = structuredClone(prev);
        fn(draft);
        return draft;
      });
      unsentRef.current = true;
      if (!inFlightRef.current) setStatus("pending");
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => void flush(), AUTOSAVE_DELAY);
    },
    [flush],
  );

  /** Take on the state the server returned after a publish, discard or restore. */
  function applyState(state: AdminState) {
    if (timerRef.current) clearTimeout(timerRef.current);
    unsentRef.current = false;
    revRef.current = state.rev;
    setData(state.draft);
    setLive(state.live);
    setVersions(state.versions);
    setLiveVersionId(state.liveVersionId);
    setProblem(state.problem);
    setStatus("saved");
  }

  // ── Changes against the live menu ───────────────────────────────────────
  const changes = useMemo(() => diffMenus(live, data), [live, data]);

  const marks = useMemo(() => {
    const items = new Map<string, Mark>();
    const categories = new Map<string, Mark>();
    for (const ch of changes) {
      if (ch.kind === "item-added") {
        items.set(ch.slug, { label: "NEW", detail: "Not on the live site yet" });
      } else if (ch.kind === "item-changed") {
        items.set(ch.slug, { label: "EDITED", detail: describeChange(ch) });
      } else if (ch.kind === "category-added") {
        categories.set(ch.id, { label: "NEW", detail: "Not on the live site yet" });
      } else if (ch.kind === "category-renamed") {
        categories.set(ch.id, { label: "EDITED", detail: describeChange(ch) });
      }
    }
    return { items, categories };
  }, [changes]);

  const busy = status === "pending" || status === "saving";
  const locked = status === "conflict";

  async function logout() {
    await flush();
    await fetch("/api/admin/logout", { method: "POST" });
    router.replace("/admin/login");
    router.refresh();
  }

  function openPublish() {
    void flush();
    setDialog({ type: "publish" });
  }

  return (
    <div className="min-h-screen">
      {/* ── Top bar ─────────────────────────────────── */}
      <header className="sticky top-0 z-40 bg-shogun-graphite/95 backdrop-blur border-b border-white/10">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-3 flex items-center gap-4 flex-wrap">
          <div className="font-display tracking-[0.25em] text-shogun-cream">
            SHOGUN <span className="text-shogun-orange">ADMIN</span>
          </div>

          <nav className="ml-2 flex gap-1">
            {(["items", "categories", "history"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 rounded-lg text-sm font-display tracking-[0.15em] transition ${
                  tab === t
                    ? "bg-shogun-red text-shogun-cream"
                    : "text-shogun-cream/60 hover:text-shogun-cream"
                }`}
              >
                {t.toUpperCase()}
              </button>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-3">
            <DraftStatusLabel status={status} />
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="text-xs text-shogun-cream/60 hover:text-shogun-cream"
            >
              View live site ↗
            </a>
            <button
              onClick={openPublish}
              disabled={locked || changes.length === 0}
              className="rounded-lg bg-shogun-red hover:bg-shogun-orange transition-colors text-shogun-cream font-display tracking-[0.15em] text-sm px-4 py-2 disabled:opacity-50 disabled:hover:bg-shogun-red"
            >
              {changes.length === 0 ? "UP TO DATE" : `PUBLISH (${changes.length})`}
            </button>
            <button
              onClick={logout}
              className="text-xs text-shogun-cream/60 hover:text-shogun-cream"
            >
              Log out
            </button>
          </div>
        </div>

        {/* Draft banner: what's waiting, and what's blocking it. */}
        {locked ? (
          <div className="bg-red-950/80 border-t border-red-500/30">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 py-2 flex items-center gap-3 flex-wrap text-sm">
              <span className="text-red-200">{message?.text}</span>
              <button
                onClick={() => window.location.reload()}
                className="ml-auto rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-100 px-3 py-1 text-xs"
              >
                Reload
              </button>
            </div>
          </div>
        ) : changes.length > 0 ? (
          <div className="bg-shogun-orange/10 border-t border-shogun-orange/30">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 py-2 flex items-center gap-3 flex-wrap text-sm">
              <span className="text-shogun-cream/85">
                <strong className="text-shogun-orange">Draft:</strong>{" "}
                {summarizeCounts(countChanges(changes))}. Visitors still see the
                live menu until you publish.
              </span>
              {problem && (
                <span className="text-red-300">⚠ {problem}</span>
              )}
              <div className="ml-auto flex gap-2">
                <button
                  onClick={() => setDialog({ type: "discard" })}
                  className="rounded-lg text-shogun-cream/70 hover:text-shogun-cream hover:bg-white/5 px-3 py-1 text-xs"
                >
                  Discard draft
                </button>
                <button
                  onClick={openPublish}
                  className="rounded-lg bg-shogun-orange/20 hover:bg-shogun-orange/30 text-shogun-cream px-3 py-1 text-xs"
                >
                  Review &amp; publish
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {message && !locked && (
          <div
            className={`mx-auto max-w-6xl px-4 sm:px-6 pb-2 text-xs ${
              message.tone === "error" ? "text-red-400" : "text-emerald-400"
            }`}
          >
            {message.text}
          </div>
        )}
      </header>

      <main
        className={`mx-auto max-w-6xl px-4 sm:px-6 py-8 ${
          locked ? "pointer-events-none opacity-60" : ""
        }`}
      >
        {tab === "history" ? (
          <HistoryPanel
            versions={versions}
            liveVersionId={liveVersionId}
            onRestore={(version) => setDialog({ type: "restore", version })}
          />
        ) : tab === "categories" ? (
          <CategoriesPanel
            data={data}
            mutate={mutate}
            locales={locales}
            marks={marks.categories}
          />
        ) : (
          <ThumbsContext.Provider value={thumbsContext}>
            <ItemsPanel
              data={data}
              mutate={mutate}
              locales={locales}
              badges={badges}
              marks={marks.items}
            />
          </ThumbsContext.Provider>
        )}
      </main>

      {dialog?.type === "publish" && (
        <PublishDialog
          changes={changes}
          problem={problem}
          busy={busy}
          saveFailed={status === "error"}
          onCancel={() => setDialog(null)}
          onPublish={async (note) => {
            const res = await fetch("/api/admin/menu/publish", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rev: revRef.current, note }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) return body.error ?? "Publishing failed.";
            applyState(body);
            setDialog(null);
            setMessage({ text: "Published — the site now shows the new menu.", tone: "ok" });
            return null;
          }}
        />
      )}

      {dialog?.type === "discard" && (
        <ConfirmDialog
          title="DISCARD DRAFT"
          confirmLabel="DISCARD"
          danger
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            const res = await fetch(
              `/api/admin/menu?rev=${encodeURIComponent(revRef.current)}`,
              { method: "DELETE" },
            );
            const body = await res.json().catch(() => ({}));
            if (!res.ok) return body.error ?? "Discarding failed.";
            applyState(body);
            setDialog(null);
            setMessage({ text: "Draft discarded — the editor shows the live menu again.", tone: "ok" });
            return null;
          }}
        >
          <p>
            This throws away all {changes.length} unpublished change
            {changes.length === 1 ? "" : "s"} and puts the editor back to the
            menu that is live now. The live site is not affected.
          </p>
        </ConfirmDialog>
      )}

      {dialog?.type === "restore" && (
        <RestoreDialog
          version={dialog.version}
          live={live}
          hasDraftChanges={changes.length > 0}
          // Restoring reloads the editor from the server, so every edit must
          // have reached it first — including ones whose save failed.
          busy={status !== "saved"}
          onCancel={() => setDialog(null)}
          onRestore={async () => {
            const res = await fetch("/api/admin/menu/versions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: dialog.version.id }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) return body.error ?? "Restoring failed.";
            applyState(body);
            setDialog(null);
            setMessage({
              text: `Restored the menu from ${formatTime(dialog.version.at)} — it is live now.`,
              tone: "ok",
            });
            return null;
          }}
        />
      )}
    </div>
  );
}

function DraftStatusLabel({ status }: { status: DraftStatus }) {
  const [text, cls] = {
    saved: ["Draft saved", "text-shogun-cream/40"],
    pending: ["Editing…", "text-shogun-cream/50"],
    saving: ["Saving draft…", "text-shogun-cream/50"],
    error: ["Draft not saved", "text-red-400"],
    conflict: ["Out of date", "text-red-400"],
  }[status];
  return <span className={`hidden sm:inline text-xs ${cls}`}>{text}</span>;
}

function MarkBadge({ mark }: { mark: Mark | undefined }) {
  if (!mark) return null;
  return (
    <span
      title={mark.detail}
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-display tracking-[0.15em] ${
        mark.label === "NEW"
          ? "bg-emerald-500/15 text-emerald-300"
          : "bg-shogun-orange/15 text-shogun-orange"
      }`}
    >
      {mark.label}
    </span>
  );
}

// ───────────────────────────────────────────────────────────────────────
// Dialogs
// ───────────────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-shogun-graphite border border-white/10 shadow-2xl"
      >
        <h2 className="px-5 pt-5 pb-3 font-display tracking-[0.15em] text-lg text-shogun-cream">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

/**
 * Runs an async action from a dialog button: shows progress, and the error the
 * action returns (a string) if it fails.
 */
function useDialogAction() {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<string | null>) {
    setRunning(true);
    setError(null);
    try {
      setError(await action());
    } catch {
      setError("Network error — nothing was changed.");
    } finally {
      setRunning(false);
    }
  }
  return { running, error, run };
}

function DialogFooter({
  error,
  note,
  children,
}: {
  error: string | null;
  note?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="px-5 py-4 border-t border-white/10 space-y-3">
      {note && <p className="text-xs text-shogun-cream/50">{note}</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">{children}</div>
    </div>
  );
}

const cancelBtn =
  "rounded-lg px-4 py-2 text-sm text-shogun-cream/70 hover:text-shogun-cream hover:bg-white/5";
const primaryBtn =
  "rounded-lg bg-shogun-red hover:bg-shogun-orange transition-colors text-shogun-cream font-display tracking-[0.15em] text-sm px-4 py-2 disabled:opacity-50 disabled:hover:bg-shogun-red";

function ChangeList({ changes }: { changes: MenuChange[] }) {
  // Prices first: they're what most often goes out by mistake.
  const order: MenuChange["kind"][] = [
    "item-changed",
    "item-added",
    "item-removed",
    "category-added",
    "category-removed",
    "category-renamed",
    "categories-reordered",
    "items-reordered",
  ];
  const sorted = [...changes].sort((a, b) => {
    const pa = a.kind === "item-changed" && a.price ? -1 : order.indexOf(a.kind);
    const pb = b.kind === "item-changed" && b.price ? -1 : order.indexOf(b.kind);
    return pa - pb;
  });
  return (
    <ul className="space-y-1.5 text-sm">
      {sorted.map((ch, i) => (
        <li key={i} className="flex gap-2">
          <span
            className={
              ch.kind === "item-removed" || ch.kind === "category-removed"
                ? "text-red-400"
                : ch.kind === "item-added" || ch.kind === "category-added"
                  ? "text-emerald-400"
                  : "text-shogun-orange"
            }
          >
            {ch.kind === "item-removed" || ch.kind === "category-removed"
              ? "−"
              : ch.kind === "item-added" || ch.kind === "category-added"
                ? "+"
                : "~"}
          </span>
          <span className="text-shogun-cream/85">{describeChange(ch)}</span>
        </li>
      ))}
    </ul>
  );
}

function PublishDialog({
  changes,
  problem,
  busy,
  saveFailed,
  onCancel,
  onPublish,
}: {
  changes: MenuChange[];
  problem: string | null;
  busy: boolean;
  saveFailed: boolean;
  onCancel: () => void;
  onPublish: (note: string) => Promise<string | null>;
}) {
  const [note, setNote] = useState("");
  const { running, error, run } = useDialogAction();
  const blocked = busy || saveFailed || !!problem || changes.length === 0;

  return (
    <Modal title="PUBLISH CHANGES" onClose={running ? () => {} : onCancel}>
      <div className="px-5 pb-4 overflow-y-auto space-y-4">
        <p className="text-sm text-shogun-cream/70">
          {changes.length === 1
            ? "This change goes live"
            : `These ${changes.length} changes go live together,`}{" "}
          the moment you confirm. The current menu is kept in History, so you
          can roll back.
        </p>
        <div className="rounded-xl bg-shogun-ink/60 border border-white/10 p-4">
          <ChangeList changes={changes} />
        </div>
        <label className="block">
          {fieldLabel("Note (optional) — shown in History")}
          <input
            type="text"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. December prices"
            className={inputCls}
          />
        </label>
      </div>
      <DialogFooter
        error={error ?? (problem ? `Fix this before publishing: ${problem}` : null)}
        note={
          busy
            ? "Saving the latest edits to the draft…"
            : saveFailed
              ? "The draft couldn't be saved — publishing is blocked until it is."
              : null
        }
      >
        <button onClick={onCancel} disabled={running} className={cancelBtn}>
          Cancel
        </button>
        <button
          onClick={() => run(() => onPublish(note))}
          disabled={blocked || running}
          className={primaryBtn}
        >
          {running ? "PUBLISHING…" : "PUBLISH NOW"}
        </button>
      </DialogFooter>
    </Modal>
  );
}

function ConfirmDialog({
  title,
  confirmLabel,
  danger,
  busy,
  onCancel,
  onConfirm,
  children,
}: {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<string | null>;
  children: React.ReactNode;
}) {
  const { running, error, run } = useDialogAction();
  return (
    <Modal title={title} onClose={running ? () => {} : onCancel}>
      <div className="px-5 pb-4 text-sm text-shogun-cream/80 space-y-3">{children}</div>
      <DialogFooter error={error} note={busy ? "Saving the latest edits first…" : null}>
        <button onClick={onCancel} disabled={running} className={cancelBtn}>
          Cancel
        </button>
        <button
          onClick={() => run(onConfirm)}
          disabled={busy || running}
          className={
            danger
              ? "rounded-lg bg-red-600 hover:bg-red-500 text-white font-display tracking-[0.15em] text-sm px-4 py-2 disabled:opacity-50"
              : primaryBtn
          }
        >
          {running ? "…" : confirmLabel}
        </button>
      </DialogFooter>
    </Modal>
  );
}

function RestoreDialog({
  version,
  live,
  hasDraftChanges,
  busy,
  onCancel,
  onRestore,
}: {
  version: VersionMeta;
  live: MenuData;
  hasDraftChanges: boolean;
  busy: boolean;
  onCancel: () => void;
  onRestore: () => Promise<string | null>;
}) {
  const [changes, setChanges] = useState<MenuChange[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { running, error, run } = useDialogAction();

  // Show exactly what restoring would do to the live site.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/admin/menu/versions?id=${encodeURIComponent(version.id)}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setLoadError(body.error ?? "Couldn't load that version.");
        else setChanges(diffMenus(live, body.data));
      })
      .catch(() => !cancelled && setLoadError("Network error loading that version."));
    return () => {
      cancelled = true;
    };
  }, [version.id, live]);

  return (
    <Modal title="RESTORE THIS VERSION" onClose={running ? () => {} : onCancel}>
      <div className="px-5 pb-4 overflow-y-auto space-y-4 text-sm">
        <p className="text-shogun-cream/70">
          The menu from <strong className="text-shogun-cream">{formatTime(version.at)}</strong>{" "}
          goes live immediately. The menu that is live now stays in History, so
          this can be undone the same way.
        </p>
        {hasDraftChanges && (
          <p className="text-shogun-cream/60">
            Your unpublished draft is kept as it is.
          </p>
        )}
        <div className="rounded-xl bg-shogun-ink/60 border border-white/10 p-4">
          {loadError ? (
            <p className="text-red-400">{loadError}</p>
          ) : changes == null ? (
            <p className="text-shogun-cream/50">Comparing with the live menu…</p>
          ) : changes.length === 0 ? (
            <p className="text-shogun-cream/50">Identical to the live menu.</p>
          ) : (
            <>
              <p className="mb-3 text-xs tracking-[0.15em] font-display text-shogun-cream/50">
                WHAT CHANGES ON THE LIVE SITE
              </p>
              <ChangeList changes={changes} />
            </>
          )}
        </div>
      </div>
      <DialogFooter error={error} note={busy ? "Saving the latest edits to the draft first…" : null}>
        <button onClick={onCancel} disabled={running} className={cancelBtn}>
          Cancel
        </button>
        <button
          onClick={() => run(onRestore)}
          disabled={busy || running || !changes || changes.length === 0}
          className={primaryBtn}
        >
          {running ? "RESTORING…" : "RESTORE & PUBLISH"}
        </button>
      </DialogFooter>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────────────────
// History
// ───────────────────────────────────────────────────────────────────────

const KIND_LABEL: Record<VersionMeta["kind"], string> = {
  publish: "Published",
  restore: "Restored",
  earlier: "Earlier menu",
};

function HistoryPanel({
  versions,
  liveVersionId,
  onRestore,
}: {
  versions: VersionMeta[];
  liveVersionId: string | null;
  onRestore: (v: VersionMeta) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const byId = useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl tracking-[0.15em] text-shogun-cream">
          HISTORY
        </h1>
        <p className="mt-1 text-sm text-shogun-cream/50">
          Every menu that has been live, newest first. Restoring one puts it
          live straight away. The last 50 are kept.
        </p>
      </div>

      {versions.length === 0 ? (
        <p className="text-sm text-shogun-cream/50">
          Nothing published yet. The first time you publish, the menu that was
          live before it is saved here too.
        </p>
      ) : (
        <ul className="space-y-3">
          {versions.map((v) => {
            const isLive = v.id === liveVersionId;
            const from = v.restoredFrom ? byId.get(v.restoredFrom) : undefined;
            return (
              <li
                key={v.id}
                className={`rounded-xl border p-4 bg-shogun-graphite ${
                  isLive ? "border-emerald-500/50" : "border-white/10"
                }`}
              >
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-shogun-cream">{formatTime(v.at)}</span>
                  <span className="text-xs text-shogun-cream/50">
                    {KIND_LABEL[v.kind]}
                    {v.kind === "restore" &&
                      ` (from ${from ? formatTime(from.at) : "an older version"})`}
                  </span>
                  {isLive && (
                    <span className="rounded px-1.5 py-0.5 text-[10px] font-display tracking-[0.15em] bg-emerald-500/15 text-emerald-300">
                      LIVE NOW
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-2">
                    {v.changes.length > 0 && (
                      <button
                        onClick={() => setOpen((o) => (o === v.id ? null : v.id))}
                        className="text-xs text-shogun-cream/60 hover:text-shogun-cream px-2 py-1"
                      >
                        {open === v.id ? "Hide changes" : "Changes"}
                      </button>
                    )}
                    {!isLive && (
                      <button
                        onClick={() => onRestore(v)}
                        className="rounded-lg border border-white/15 hover:border-shogun-orange text-shogun-cream text-xs px-3 py-1.5"
                      >
                        Restore
                      </button>
                    )}
                  </div>
                </div>
                {v.note && (
                  <p className="mt-1 text-sm text-shogun-cream/80">{v.note}</p>
                )}
                <p className="mt-1 text-xs text-shogun-cream/40">
                  {v.items} items · {v.categories} categories
                  {v.summary && ` · ${v.summary}`}
                </p>
                {open === v.id && (
                  <ul className="mt-3 space-y-1 text-sm text-shogun-cream/75 border-t border-white/10 pt-3">
                    {v.changes.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                    {v.moreChanges > 0 && (
                      <li className="text-shogun-cream/40">…and {v.moreChanges} more</li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────
// Categories
// ───────────────────────────────────────────────────────────────────────

function CategoriesPanel({
  data,
  mutate,
  locales,
  marks,
}: {
  data: MenuData;
  mutate: (fn: (draft: MenuData) => void) => void;
  locales: string[];
  marks: Map<string, Mark>;
}) {
  const [newId, setNewId] = useState("");
  const [newLabels, setNewLabels] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const it of data.items) m[it.category] = (m[it.category] ?? 0) + 1;
    return m;
  }, [data.items]);

  function addCategory() {
    const id = newId.trim().toLowerCase();
    setErr(null);
    if (!/^[a-z0-9-]+$/.test(id)) {
      setErr("Id may only contain lowercase letters, numbers, and dashes.");
      return;
    }
    if (data.categories.some((c) => c.id === id)) {
      setErr("A category with that id already exists.");
      return;
    }
    const label: Record<string, string> = {};
    for (const loc of locales) label[loc] = (newLabels[loc] ?? "").trim();
    if (!locales.some((loc) => label[loc])) {
      setErr("Add at least one label.");
      return;
    }
    mutate((d) => {
      d.categories.push({ id, label: label as StoredCategory["label"] });
    });
    setNewId("");
    setNewLabels({});
  }

  function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= data.categories.length) return;
    mutate((d) => {
      const [c] = d.categories.splice(index, 1);
      d.categories.splice(target, 0, c);
    });
  }

  function remove(id: string) {
    if (counts[id]) return; // guarded by disabled button
    mutate((d) => {
      d.categories = d.categories.filter((c) => c.id !== id);
    });
  }

  return (
    <div className="space-y-6">
      <h1 className="font-display text-2xl tracking-[0.15em] text-shogun-cream">
        CATEGORIES
      </h1>

      <ul className="space-y-3">
        {data.categories.map((cat, i) => (
          <li
            key={cat.id}
            className="bg-shogun-graphite border border-white/10 rounded-xl p-4"
          >
            <div className="flex items-center gap-3 flex-wrap">
              <code className="text-xs text-shogun-orange bg-shogun-ink rounded px-2 py-1">
                {cat.id}
              </code>
              <MarkBadge mark={marks.get(cat.id)} />
              <span className="text-xs text-shogun-cream/50">
                {counts[cat.id] ?? 0} item(s)
              </span>
              <div className="ml-auto flex items-center gap-1">
                <button
                  onClick={() => move(i, -1)}
                  disabled={i === 0}
                  className="px-2 py-1 rounded text-shogun-cream/60 hover:text-shogun-cream disabled:opacity-30"
                  title="Move up"
                >
                  ↑
                </button>
                <button
                  onClick={() => move(i, 1)}
                  disabled={i === data.categories.length - 1}
                  className="px-2 py-1 rounded text-shogun-cream/60 hover:text-shogun-cream disabled:opacity-30"
                  title="Move down"
                >
                  ↓
                </button>
                <button
                  onClick={() => remove(cat.id)}
                  disabled={!!counts[cat.id]}
                  className="ml-1 px-2 py-1 rounded text-red-400 hover:bg-red-500/10 disabled:opacity-30"
                  title={
                    counts[cat.id]
                      ? "Move or delete its items first"
                      : "Delete category"
                  }
                >
                  Delete
                </button>
              </div>
            </div>
            <div className="mt-3 grid sm:grid-cols-2 gap-3">
              {locales.map((loc) => (
                <LabeledInput
                  key={loc}
                  label={`Label (${LOCALE_LABEL[loc] ?? loc})`}
                  value={cat.label[loc as keyof typeof cat.label] ?? ""}
                  onChange={(v) =>
                    mutate((d) => {
                      const c = d.categories.find((x) => x.id === cat.id);
                      if (c) (c.label as Record<string, string>)[loc] = v;
                    })
                  }
                />
              ))}
            </div>
          </li>
        ))}
      </ul>

      {/* Add category */}
      <div className="bg-shogun-graphite border border-dashed border-white/15 rounded-xl p-4 space-y-3">
        <h2 className="font-display tracking-[0.15em] text-shogun-cream/80 text-sm">
          ADD CATEGORY
        </h2>
        <div className="grid sm:grid-cols-3 gap-3">
          <LabeledInput
            label="Id (e.g. desserts)"
            value={newId}
            onChange={setNewId}
          />
          {locales.map((loc) => (
            <LabeledInput
              key={loc}
              label={`Label (${LOCALE_LABEL[loc] ?? loc})`}
              value={newLabels[loc] ?? ""}
              onChange={(v) =>
                setNewLabels((prev) => ({ ...prev, [loc]: v }))
              }
            />
          ))}
        </div>
        {err && <p className="text-sm text-red-400">{err}</p>}
        <button
          onClick={addCategory}
          className="rounded-lg bg-shogun-red hover:bg-shogun-orange transition-colors text-shogun-cream font-display tracking-[0.15em] text-sm px-4 py-2"
        >
          + ADD
        </button>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────
// Items
// ───────────────────────────────────────────────────────────────────────

function ItemsPanel({
  data,
  mutate,
  locales,
  badges,
  marks,
}: {
  data: MenuData;
  mutate: (fn: (draft: MenuData) => void) => void;
  locales: string[];
  badges: string[];
  marks: Map<string, Mark>;
}) {
  const [filter, setFilter] = useState<string>("all");
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [movedSlug, setMovedSlug] = useState<string | null>(null);

  // Live <li> elements keyed by slug, used for FLIP reorder animations.
  const itemEls = useRef(new Map<string, HTMLLIElement>());
  const registerEl = useCallback((slug: string, el: HTMLLIElement | null) => {
    if (el) itemEls.current.set(slug, el);
    else itemEls.current.delete(slug);
  }, []);
  // Bounding rects captured right before a reorder mutation.
  const flipBefore = useRef<Map<string, DOMRect> | null>(null);

  // After a reorder commits, slide each card from its old position to its new
  // one (FLIP). Runs every render but is a no-op unless a reorder armed it.
  useIsoLayoutEffect(() => {
    const before = flipBefore.current;
    if (!before) return;
    flipBefore.current = null;

    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduce) return;

    const moves: { el: HTMLLIElement; dx: number; dy: number }[] = [];
    itemEls.current.forEach((el, slug) => {
      const prev = before.get(slug);
      if (!prev) return;
      const now = el.getBoundingClientRect();
      const dx = prev.left - now.left;
      const dy = prev.top - now.top;
      if (dx || dy) moves.push({ el, dx, dy });
    });
    if (moves.length === 0) return;

    // Invert: jump back to the old position with no transition…
    for (const { el, dx, dy } of moves) {
      el.style.transition = "none";
      el.style.transform = `translate(${dx}px, ${dy}px)`;
    }
    void document.body.offsetHeight; // one forced reflow for the whole batch
    // …then play: animate to the natural (new) position.
    for (const { el } of moves) {
      el.style.transition = "transform 320ms cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = "";
    }
    const t = setTimeout(() => {
      for (const { el } of moves) el.style.transition = "";
    }, 360);
    return () => clearTimeout(t);
  });

  // Fade out the "just moved" highlight shortly after a move.
  useEffect(() => {
    if (!movedSlug) return;
    const t = setTimeout(() => setMovedSlug(null), 900);
    return () => clearTimeout(t);
  }, [movedSlug]);

  // Group items into per-category "islands", preserving each item's global
  // index so reordering can swap the underlying array entries. Categories are
  // listed in category order (matching the public menu); any item whose
  // category no longer exists is collected into an "uncategorised" island.
  const groups = useMemo(() => {
    const byCat = new Map<string, { it: StoredItem; idx: number }[]>();
    data.items.forEach((it, idx) => {
      const list = byCat.get(it.category) ?? [];
      list.push({ it, idx });
      byCat.set(it.category, list);
    });

    const known = new Set(data.categories.map((c) => c.id));
    const result = data.categories
      .filter((c) => filter === "all" || c.id === filter)
      .map((c) => ({
        id: c.id,
        label: (c.label[locales[0] as keyof typeof c.label] as string) ?? c.id,
        items: byCat.get(c.id) ?? [],
        orphan: false,
      }));

    if (filter === "all") {
      const orphans = data.items
        .map((it, idx) => ({ it, idx }))
        .filter(({ it }) => !known.has(it.category));
      if (orphans.length > 0) {
        result.push({
          id: "__uncategorised__",
          label: "Uncategorised",
          items: orphans,
          orphan: true,
        });
      }
    }
    return result;
  }, [data.items, data.categories, filter, locales]);

  function addItem(category: string) {
    if (!category) return;
    // Unique slug.
    let n = 1;
    let slug = "new-item";
    const used = new Set(data.items.map((i) => i.slug));
    while (used.has(slug)) slug = `new-item-${n++}`;

    const blank: StoredItem = {
      slug,
      name: blankTranslatable(locales, "") as StoredItem["name"],
      japaneseName: "",
      category,
      ingredients: blankTranslatable(
        locales,
        [] as string[],
      ) as StoredItem["ingredients"],
      description: blankTranslatable(locales, "") as StoredItem["description"],
      price: 0,
      salePrice: null,
      badges: [],
      image: null,
      availability: null,
    };
    mutate((d) => {
      // Insert at the end of this category's group rather than the very end,
      // so a new item lands inside its island.
      let insertAt = d.items.length;
      for (let i = d.items.length - 1; i >= 0; i--) {
        if (d.items[i].category === category) {
          insertAt = i + 1;
          break;
        }
      }
      d.items.splice(insertAt, 0, structuredClone(blank));
    });
    setOpenSlug(slug);
  }

  function moveItem(globalIdx: number, dir: -1 | 1) {
    const item = data.items[globalIdx];
    // Find the neighbouring item in the same category to swap with.
    let target = globalIdx + dir;
    while (target >= 0 && target < data.items.length) {
      if (data.items[target].category === item.category) break;
      target += dir;
    }
    if (target < 0 || target >= data.items.length) return;

    // Snapshot current positions so the layout effect can animate the swap.
    const snapshot = new Map<string, DOMRect>();
    itemEls.current.forEach((el, slug) =>
      snapshot.set(slug, el.getBoundingClientRect()),
    );
    flipBefore.current = snapshot;
    setMovedSlug(item.slug);

    mutate((d) => {
      const tmp = d.items[globalIdx];
      d.items[globalIdx] = d.items[target];
      d.items[target] = tmp;
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="font-display text-2xl tracking-[0.15em] text-shogun-cream">
          ITEMS
        </h1>
        <span className="text-xs text-shogun-cream/40">
          {data.items.length} total
        </span>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="rounded-lg bg-shogun-graphite border border-white/10 text-shogun-cream text-sm px-3 py-2 outline-none focus:border-shogun-orange"
          >
            <option value="all">All categories</option>
            {data.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label[locales[0] as keyof typeof c.label] ?? c.id}
              </option>
            ))}
          </select>
        </div>
      </div>

      {data.categories.length === 0 && (
        <p className="text-sm text-shogun-cream/60">
          Create a category first (Categories tab) before adding items.
        </p>
      )}

      <div className="space-y-6">
        {groups.map((group) => (
          <section
            key={group.id}
            className="rounded-2xl border border-white/10 bg-shogun-ink/40 p-4 sm:p-5 space-y-4"
          >
            <header className="flex items-center gap-3 flex-wrap">
              <h2 className="font-display tracking-[0.15em] text-shogun-cream">
                {group.label.toUpperCase()}
              </h2>
              <span className="text-xs text-shogun-cream/40">
                {group.items.length} item(s)
              </span>
              {!group.orphan && (
                <button
                  onClick={() => addItem(group.id)}
                  className="ml-auto rounded-lg bg-shogun-red hover:bg-shogun-orange transition-colors text-shogun-cream font-display tracking-[0.15em] text-xs px-3 py-1.5"
                >
                  + ADD ITEM
                </button>
              )}
            </header>

            {group.items.length === 0 ? (
              <p className="text-sm text-shogun-cream/40">
                No items yet — use “+ ADD ITEM” to add one to this group.
              </p>
            ) : (
              <ul className="space-y-3">
                {group.items.map(({ it, idx }, pos) => (
                  <ItemCard
                    key={it.slug}
                    item={it}
                    globalIndex={idx}
                    canUp={pos > 0}
                    canDown={pos < group.items.length - 1}
                    highlight={movedSlug === it.slug}
                    mark={marks.get(it.slug)}
                    registerEl={registerEl}
                    open={openSlug === it.slug}
                    onToggle={() =>
                      setOpenSlug((s) => (s === it.slug ? null : it.slug))
                    }
                    data={data}
                    mutate={mutate}
                    locales={locales}
                    badges={badges}
                    onMove={moveItem}
                  />
                ))}
              </ul>
            )}

            {group.orphan && (
              <p className="text-xs text-shogun-cream/40">
                These items reference a category that no longer exists. Open an
                item and pick a category to file it under one.
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function ItemCard({
  item,
  globalIndex,
  canUp,
  canDown,
  highlight,
  mark,
  registerEl,
  open,
  onToggle,
  data,
  mutate,
  locales,
  badges,
  onMove,
}: {
  item: StoredItem;
  globalIndex: number;
  canUp: boolean;
  canDown: boolean;
  highlight: boolean;
  mark: Mark | undefined;
  registerEl: (slug: string, el: HTMLLIElement | null) => void;
  open: boolean;
  onToggle: () => void;
  data: MenuData;
  mutate: (fn: (draft: MenuData) => void) => void;
  locales: string[];
  badges: string[];
  onMove: (globalIdx: number, dir: -1 | 1) => void;
}) {
  // All field edits locate the item by its current slug.
  const slug = item.slug;
  const thumb = useThumbUrl(item.image);
  const setField = (fn: (it: StoredItem) => void) =>
    mutate((d) => {
      const target = d.items.find((x) => x.slug === slug);
      if (target) fn(target);
    });

  function remove() {
    mutate((d) => {
      d.items = d.items.filter((x) => x.slug !== slug);
    });
  }

  return (
    <li
      ref={(el) => registerEl(slug, el)}
      className={`bg-shogun-graphite rounded-xl overflow-hidden border transition-[box-shadow,border-color] duration-300 ${
        highlight
          ? "border-shogun-orange shadow-[0_0_0_2px_var(--color-shogun-orange),0_8px_30px_-8px_rgba(0,0,0,0.6)] relative z-10"
          : "border-white/10"
      }`}
    >
      {/* Summary row */}
      <div className="flex items-center gap-3 p-3">
        <div className="h-12 w-12 shrink-0 rounded-lg bg-shogun-ink overflow-hidden grid place-items-center">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={thumb}
              alt=""
              loading="lazy"
              decoding="async"
              className="h-full w-full object-contain"
            />
          ) : (
            <span className="text-shogun-cream/30 text-xs">no img</span>
          )}
        </div>
        <button onClick={onToggle} className="text-left flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-shogun-cream truncate">
              {item.name[locales[0] as keyof typeof item.name] || item.slug}
            </span>
            <MarkBadge mark={mark} />
          </div>
          <div className="text-xs text-shogun-cream/40 truncate">
            {item.category} ·{" "}
            {saleOf(item) != null ? (
              <>
                <span className="line-through">{item.price}</span>{" "}
                <span className="text-shogun-orange">{item.salePrice} ₾</span>
              </>
            ) : (
              <>{item.price} ₾</>
            )}
            {item.availability?.timed && (
              <span className="ml-1 text-sky-400">
                · ⏱ {item.availability.from}–{item.availability.to}
              </span>
            )}
          </div>
        </button>
        <div className="flex items-center gap-1">
          <button
            onClick={() => onMove(globalIndex, -1)}
            disabled={!canUp}
            className="px-2 py-1 rounded text-shogun-cream/50 hover:text-shogun-cream disabled:opacity-30 disabled:hover:text-shogun-cream/50"
            title="Move up"
          >
            ↑
          </button>
          <button
            onClick={() => onMove(globalIndex, 1)}
            disabled={!canDown}
            className="px-2 py-1 rounded text-shogun-cream/50 hover:text-shogun-cream disabled:opacity-30 disabled:hover:text-shogun-cream/50"
            title="Move down"
          >
            ↓
          </button>
          <button
            onClick={onToggle}
            className="px-3 py-1 rounded text-shogun-cream/70 hover:text-shogun-cream text-sm"
          >
            {open ? "Close" : "Edit"}
          </button>
        </div>
      </div>

      {/* Editor */}
      {open && (
        <div className="border-t border-white/10 p-4 space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <LabeledInput
              label="Slug (URL id)"
              value={item.slug}
              onChange={(v) =>
                setField((it) => {
                  it.slug = v.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
                })
              }
            />
            <LabeledSelect
              label="Category"
              value={item.category}
              options={data.categories.map((c) => ({
                value: c.id,
                label:
                  (c.label[locales[0] as keyof typeof c.label] as string) ??
                  c.id,
              }))}
              onChange={(v) => setField((it) => (it.category = v))}
            />
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            {locales.map((loc) => (
              <LabeledInput
                key={loc}
                label={`Name (${LOCALE_LABEL[loc] ?? loc})`}
                value={item.name[loc as keyof typeof item.name] ?? ""}
                onChange={(v) =>
                  setField(
                    (it) =>
                      ((it.name as Record<string, string>)[loc] = v),
                  )
                }
              />
            ))}
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <LabeledInput
              label="Japanese name (optional)"
              value={item.japaneseName}
              onChange={(v) => setField((it) => (it.japaneseName = v))}
            />
            <LabeledNumber
              label="Price (₾)"
              value={item.price}
              onChange={(v) => setField((it) => (it.price = v))}
            />
            <LabeledNumberOptional
              label="Sale price (₾) — optional"
              value={item.salePrice ?? null}
              onChange={(v) => setField((it) => (it.salePrice = v))}
              hint={
                item.salePrice != null && item.salePrice >= item.price
                  ? "Must be lower than the price to show as a sale."
                  : "Leave empty for no sale."
              }
            />
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            {locales.map((loc) => (
              <LabeledLines
                key={loc}
                label={`Ingredients (${LOCALE_LABEL[loc] ?? loc}) — one per line`}
                value={
                  item.ingredients[loc as keyof typeof item.ingredients] ?? []
                }
                onChange={(lines) =>
                  setField(
                    (it) =>
                      ((it.ingredients as Record<string, string[]>)[loc] = lines),
                  )
                }
              />
            ))}
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            {locales.map((loc) => (
              <LabeledTextarea
                key={loc}
                label={`Description (${LOCALE_LABEL[loc] ?? loc})`}
                value={
                  item.description[loc as keyof typeof item.description] ?? ""
                }
                onChange={(v) =>
                  setField(
                    (it) =>
                      ((it.description as Record<string, string>)[loc] = v),
                  )
                }
              />
            ))}
          </div>

          {/* Badges */}
          <div>
            <div className="text-xs tracking-[0.2em] text-shogun-cream/60 font-display mb-2">
              BADGES
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {badgeOrder
                .filter((b) => badges.includes(b))
                .map((b) => {
                  const on = item.badges?.includes(b as never) ?? false;
                  const label = BADGE_LABELS[b].toUpperCase();
                  return (
                    <button
                      key={b}
                      type="button"
                      aria-pressed={on}
                      title={on ? "Click to remove" : "Click to add"}
                      onClick={() =>
                        setField((it) => {
                          const set = new Set(it.badges ?? []);
                          if (set.has(b as never)) set.delete(b as never);
                          else set.add(b as never);
                          // Keep the stored list in display order.
                          it.badges = badgeOrder.filter((x) =>
                            set.has(x as never),
                          ) as StoredItem["badges"];
                        })
                      }
                      className="rounded-full transition hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shogun-orange"
                    >
                      {on ? (
                        <BadgePill kind={b} label={label} />
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-dashed border-white/20 px-2.5 py-[5px] font-display text-[10px] leading-none tracking-[0.14em] text-shogun-cream/45 hover:border-white/40 hover:text-shogun-cream/70">
                          + {label}
                        </span>
                      )}
                    </button>
                  );
                })}
            </div>
          </div>

          {/* Availability window */}
          <AvailabilityField
            value={item.availability ?? null}
            onChange={(next) => setField((it) => (it.availability = next))}
          />

          {/* Image */}
          <ImageField
            value={item.image ?? null}
            slug={item.slug}
            onChange={(path) => setField((it) => (it.image = path))}
          />

          <div className="pt-2 border-t border-white/10">
            <button
              onClick={remove}
              className="text-sm text-red-400 hover:bg-red-500/10 rounded-lg px-3 py-1.5"
            >
              Delete this item
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Where "Download image" fetches a photo from, at the best quality kept.
 * Uploads: the stored file itself. Photos that shipped with the site: the
 * largest variant, because their original path may no longer exist (a `.png`
 * that was later replaced by `.webp`).
 */
function downloadUrl(src: string | null, thumbs: ThumbIndex): string | null {
  if (!src) return null;
  if (src.startsWith("/api/uploads/")) return src;
  const entry = thumbs[mediaKey(src)];
  return entry?.widths.length
    ? variantUrl(entry.id, Math.max(...entry.widths))
    : src;
}

/** ".webp" for "/api/uploads/x-123.webp"; "" when the path has no extension. */
function extOf(path: string): string {
  const m = /\.[a-z0-9]{2,5}$/i.exec(path.split(/[?#]/)[0]);
  return m ? m[0].toLowerCase() : "";
}

function ImageField({
  value,
  slug,
  onChange,
}: {
  value: string | null;
  slug: string;
  onChange: (path: string | null) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { thumbs, addThumb } = useContext(ThumbsContext);
  const thumb = useThumbUrl(value);
  const download = downloadUrl(value, thumbs);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;
    setErr(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("slug", slug);
      const res = await fetch("/api/admin/upload", {
        method: "POST",
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(body.error ?? "Upload failed.");
        return;
      }
      if (body.media) addThumb(body.path, body.media);
      onChange(body.path);
    } catch {
      setErr("Network error during upload.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <div className="text-xs tracking-[0.2em] text-shogun-cream/60 font-display mb-2">
        IMAGE
      </div>
      <div className="flex items-center gap-4 flex-wrap">
        <div className="h-24 w-24 rounded-lg bg-shogun-ink overflow-hidden grid place-items-center border border-white/10">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={thumb}
              alt=""
              decoding="async"
              className="h-full w-full object-contain"
            />
          ) : (
            <span className="text-shogun-cream/30 text-xs">none</span>
          )}
        </div>
        <div className="space-y-2">
          <label className="inline-block cursor-pointer rounded-lg bg-shogun-ink border border-white/15 hover:border-shogun-orange text-shogun-cream text-sm px-4 py-2">
            {uploading ? "Uploading…" : value ? "Replace image" : "Upload image"}
            <input
              type="file"
              accept="image/*"
              onChange={onFile}
              disabled={uploading}
              className="hidden"
            />
          </label>
          {download && (
            // Saved under the item's name so it's easy to find in Downloads.
            <a
              href={download}
              download={`${slug || "photo"}${extOf(download)}`}
              className="block text-xs text-shogun-cream/70 hover:text-shogun-orange hover:underline"
            >
              Download image
            </a>
          )}
          {value && (
            <button
              onClick={() => onChange(null)}
              className="block text-xs text-red-400 hover:underline"
            >
              Remove image
            </button>
          )}
          {err && <p className="text-xs text-red-400">{err}</p>}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────
// Availability window
// ───────────────────────────────────────────────────────────────────────

const DEFAULT_FROM = "11:00";
const DEFAULT_TO = "22:00";

/**
 * Toggle + from/to time inputs controlling when an item is visible on the site.
 * When the toggle is off the item is always shown; the entered times are kept so
 * turning it back on restores them. Times are the restaurant's local clock.
 */
function AvailabilityField({
  value,
  onChange,
}: {
  value: Availability | null;
  onChange: (next: Availability | null) => void;
}) {
  const timed = value?.timed ?? false;
  const from = value?.from ?? DEFAULT_FROM;
  const to = value?.to ?? DEFAULT_TO;

  // Zero-padded "HH:MM" strings compare correctly as plain strings.
  const overnight = timed && from > to;

  return (
    <div>
      <div className="text-xs tracking-[0.2em] text-shogun-cream/60 font-display mb-2">
        AVAILABILITY
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={timed}
        onClick={() => onChange({ timed: !timed, from, to })}
        className="inline-flex items-center gap-3 group"
      >
        <span
          className={`relative h-6 w-11 rounded-full transition-colors ${
            timed ? "bg-shogun-orange" : "bg-white/15"
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-shogun-cream transition-transform ${
              timed ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </span>
        <span className="text-sm text-shogun-cream/80 group-hover:text-shogun-cream">
          Only show during set hours
        </span>
      </button>

      {timed && (
        <>
          <div className="mt-3 grid sm:grid-cols-2 gap-3">
            <label className="block">
              {fieldLabel("From")}
              <input
                type="time"
                value={from}
                onChange={(e) =>
                  onChange({ timed, from: e.target.value || "00:00", to })
                }
                className={inputCls}
              />
            </label>
            <label className="block">
              {fieldLabel("To")}
              <input
                type="time"
                value={to}
                onChange={(e) =>
                  onChange({ timed, from, to: e.target.value || "23:59" })
                }
                className={inputCls}
              />
            </label>
          </div>
          <p className="mt-2 text-[11px] text-shogun-cream/40">
            {overnight
              ? `Overnight window — visible from ${from} until ${to} the next day.`
              : `Visible daily between ${from} and ${to}, restaurant local time.`}
          </p>
        </>
      )}

      {!timed && (
        <p className="mt-2 text-[11px] text-shogun-cream/40">
          Always visible. Turn on to limit this item to a daily time window.
        </p>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────
// Small reusable inputs
// ───────────────────────────────────────────────────────────────────────

function fieldLabel(label: string) {
  return (
    <span className="text-xs tracking-[0.15em] text-shogun-cream/60 font-display">
      {label}
    </span>
  );
}

const inputCls =
  "mt-1 w-full rounded-lg bg-shogun-ink border border-white/10 px-3 py-2 text-shogun-cream outline-none focus:border-shogun-orange";

function LabeledInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      {fieldLabel(label)}
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputCls}
      />
    </label>
  );
}

function LabeledNumber({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      {fieldLabel(label)}
      <input
        type="number"
        step="0.1"
        min="0"
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        className={inputCls}
      />
    </label>
  );
}

function LabeledNumberOptional({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  hint?: string;
}) {
  return (
    <label className="block">
      {fieldLabel(label)}
      <input
        type="number"
        step="0.1"
        min="0"
        value={value == null ? "" : value}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === "" ? null : parseFloat(v) || 0);
        }}
        className={inputCls}
      />
      {hint && (
        <span className="mt-1 block text-[11px] text-shogun-cream/40">
          {hint}
        </span>
      )}
    </label>
  );
}

function LabeledTextarea({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      {fieldLabel(label)}
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        className={`${inputCls} resize-y`}
      />
    </label>
  );
}

/** Non-empty, trimmed lines: how a list field is stored. */
function toLines(text: string): string[] {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/**
 * A textarea edited as text but stored as a list, one entry per line.
 *
 * The box keeps exactly what was typed — a fresh empty line after Enter, a
 * space at the end of "Soy " — and only the cleaned-up list goes to the menu.
 * Rebuilding the text from the list on every keystroke would delete those as
 * they're typed. The text is replaced only when the list changes from outside
 * (discarding the draft, restoring a version).
 */
function LabeledLines({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string[];
  onChange: (lines: string[]) => void;
}) {
  const [text, setText] = useState(() => value.join("\n"));
  // The list as this box last saw it, to tell outside changes from our own.
  const [seen, setSeen] = useState(value);
  if (!sameLines(value, seen)) {
    setSeen(value);
    if (!sameLines(value, toLines(text))) setText(value.join("\n"));
  }

  return (
    <LabeledTextarea
      label={label}
      value={text}
      onChange={(next) => {
        const lines = toLines(next);
        setText(next);
        setSeen(lines);
        onChange(lines);
      }}
    />
  );
}

function LabeledSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      {fieldLabel(label)}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputCls}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// ───────────────────────────────────────────────────────────────────────

function blankTranslatable<T>(locales: string[], value: T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const loc of locales) out[loc] = structuredClone(value);
  return out;
}
