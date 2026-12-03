import type { MenuData, StoredCategory, StoredItem } from "./menu";

/**
 * What changed between two versions of the menu, in terms an operator cares
 * about: prices, items added or removed, other edits, category changes.
 *
 * Used by the admin panel to show what a publish will do before it happens, to
 * mark edited items, and to summarise each entry in the version history. Items
 * are matched by slug, so renaming a slug shows up as one removal plus one
 * addition. Client-safe: no server imports.
 */

export type PriceInfo = { price: number; salePrice: number | null };

export type MenuChange =
  | { kind: "item-added"; slug: string; name: string }
  | { kind: "item-removed"; slug: string; name: string }
  | {
      kind: "item-changed";
      slug: string;
      name: string;
      /** Set when the price or sale price changed. */
      price?: { from: PriceInfo; to: PriceInfo };
      /** Other fields that changed, as labels ("name", "photo", …). */
      fields: string[];
    }
  | { kind: "category-added"; id: string; label: string }
  | { kind: "category-removed"; id: string; label: string }
  | { kind: "category-renamed"; id: string; from: string; to: string }
  | { kind: "categories-reordered" }
  | { kind: "items-reordered"; category: string; label: string };

export type ChangeCounts = {
  prices: number;
  added: number;
  removed: number;
  edited: number;
  categories: number;
  order: number;
};

const FIELD_LABELS: [keyof StoredItem, string][] = [
  ["name", "name"],
  ["japaneseName", "Japanese name"],
  ["category", "category"],
  ["description", "description"],
  ["ingredients", "ingredients"],
  ["badges", "badges"],
  ["image", "photo"],
  ["availability", "serving hours"],
];

function itemName(it: StoredItem): string {
  return it.name?.en || it.name?.ka || it.slug;
}

function categoryLabel(c: StoredCategory): string {
  return c.label?.en || c.label?.ka || c.id;
}

function priceOf(it: StoredItem): PriceInfo {
  return { price: Number(it.price), salePrice: it.salePrice ?? null };
}

/** Structural equality for the plain JSON values a menu is made of. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Field-by-field equality that ignores whether an empty field is absent or null/[]. */
function sameField(key: keyof StoredItem, a: StoredItem, b: StoredItem): boolean {
  const empty = (v: unknown) =>
    v == null || (Array.isArray(v) && v.length === 0) ? null : v;
  return same(empty(a[key]), empty(b[key]));
}

export function diffMenus(from: MenuData, to: MenuData): MenuChange[] {
  const changes: MenuChange[] = [];

  // ── Categories ──────────────────────────────────────────────────────────
  const oldCats = new Map(from.categories.map((c) => [c.id, c]));
  const newCats = new Map(to.categories.map((c) => [c.id, c]));
  for (const c of to.categories) {
    const prev = oldCats.get(c.id);
    if (!prev) {
      changes.push({ kind: "category-added", id: c.id, label: categoryLabel(c) });
    } else if (!same(prev.label, c.label)) {
      changes.push({
        kind: "category-renamed",
        id: c.id,
        from: categoryLabel(prev),
        to: categoryLabel(c),
      });
    }
  }
  for (const c of from.categories) {
    if (!newCats.has(c.id)) {
      changes.push({ kind: "category-removed", id: c.id, label: categoryLabel(c) });
    }
  }
  const keptOld = from.categories.filter((c) => newCats.has(c.id)).map((c) => c.id);
  const keptNew = to.categories.filter((c) => oldCats.has(c.id)).map((c) => c.id);
  if (!same(keptOld, keptNew)) changes.push({ kind: "categories-reordered" });

  // ── Items ───────────────────────────────────────────────────────────────
  const oldItems = new Map(from.items.map((it) => [it.slug, it]));
  const newItems = new Map(to.items.map((it) => [it.slug, it]));

  for (const it of to.items) {
    const prev = oldItems.get(it.slug);
    if (!prev) {
      changes.push({ kind: "item-added", slug: it.slug, name: itemName(it) });
      continue;
    }
    const fields = FIELD_LABELS.filter(([key]) => !sameField(key, prev, it)).map(
      ([, label]) => label,
    );
    const p0 = priceOf(prev);
    const p1 = priceOf(it);
    const priceChanged = !same(p0, p1);
    if (priceChanged || fields.length > 0) {
      changes.push({
        kind: "item-changed",
        slug: it.slug,
        name: itemName(it),
        ...(priceChanged ? { price: { from: p0, to: p1 } } : {}),
        fields,
      });
    }
  }
  for (const it of from.items) {
    if (!newItems.has(it.slug)) {
      changes.push({ kind: "item-removed", slug: it.slug, name: itemName(it) });
    }
  }

  // Order within a category: compare the items present in that category in
  // both versions, so additions and removals don't count as a reorder.
  for (const c of to.categories) {
    const inBoth = (items: StoredItem[], other: Map<string, StoredItem>) =>
      items
        .filter((it) => it.category === c.id && other.get(it.slug)?.category === c.id)
        .map((it) => it.slug);
    if (!same(inBoth(from.items, newItems), inBoth(to.items, oldItems))) {
      changes.push({ kind: "items-reordered", category: c.id, label: categoryLabel(c) });
    }
  }

  return changes;
}

export function countChanges(changes: MenuChange[]): ChangeCounts {
  const counts: ChangeCounts = {
    prices: 0,
    added: 0,
    removed: 0,
    edited: 0,
    categories: 0,
    order: 0,
  };
  for (const ch of changes) {
    switch (ch.kind) {
      case "item-added":
        counts.added++;
        break;
      case "item-removed":
        counts.removed++;
        break;
      case "item-changed":
        if (ch.price) counts.prices++;
        if (ch.fields.length > 0) counts.edited++;
        break;
      case "category-added":
      case "category-removed":
      case "category-renamed":
        counts.categories++;
        break;
      case "categories-reordered":
      case "items-reordered":
        counts.order++;
        break;
    }
  }
  return counts;
}

/** "3 price changes · 1 item added" — empty string when nothing changed. */
export function summarizeCounts(c: ChangeCounts): string {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) =>
    count > 0 && parts.push(`${count} ${count === 1 ? one : many}`);
  n(c.prices, "price change", "price changes");
  n(c.added, "item added", "items added");
  n(c.removed, "item removed", "items removed");
  n(c.edited, "item edited", "items edited");
  n(c.categories, "category change", "category changes");
  n(c.order, "reorder", "reorders");
  return parts.join(" · ");
}

export function formatPrice(p: PriceInfo): string {
  return p.salePrice != null && p.salePrice < p.price
    ? `${p.price} ₾ (sale ${p.salePrice} ₾)`
    : `${p.price} ₾`;
}

/** One line of plain English per change. */
export function describeChange(ch: MenuChange): string {
  switch (ch.kind) {
    case "item-added":
      return `Added “${ch.name}”`;
    case "item-removed":
      return `Removed “${ch.name}”`;
    case "item-changed": {
      const parts: string[] = [];
      if (ch.price) {
        parts.push(`${formatPrice(ch.price.from)} → ${formatPrice(ch.price.to)}`);
      }
      if (ch.fields.length > 0) parts.push(`edited ${ch.fields.join(", ")}`);
      return `“${ch.name}”: ${parts.join("; ")}`;
    }
    case "category-added":
      return `New category “${ch.label}”`;
    case "category-removed":
      return `Removed category “${ch.label}”`;
    case "category-renamed":
      return `Category renamed “${ch.from}” → “${ch.to}”`;
    case "categories-reordered":
      return "Category order changed";
    case "items-reordered":
      return `Item order changed in “${ch.label}”`;
  }
}
