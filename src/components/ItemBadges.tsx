import type { ReactNode } from "react";
import { allBadges, type Badge } from "@/lib/menu";

/**
 * The colourful badges on a menu item: the ones ticked in the admin panel.
 * A sale shows only as the struck-through price (PriceTag), with no badge.
 *
 * Server- and client-safe (no hooks): the public pages and the admin panel
 * both draw badges with it, so the admin shows exactly what visitors will see.
 */

/** Every badge, in the order they are shown. */
export const badgeOrder: Badge[] = [
  "new",
  "popular",
  "signature",
  "spicy",
  "veggie",
  "gluten-free",
];

const STYLE: Record<Badge, string> = {
  new: "bg-linear-to-r from-emerald-400 to-teal-500 text-emerald-950 shadow-emerald-900/40",
  popular: "bg-linear-to-r from-amber-300 to-yellow-400 text-amber-950 shadow-amber-900/40",
  signature: "bg-linear-to-r from-violet-600 to-fuchsia-500 text-white shadow-violet-900/40",
  spicy: "bg-linear-to-r from-orange-500 to-red-600 text-white shadow-orange-900/40",
  veggie: "bg-linear-to-r from-lime-400 to-green-500 text-green-950 shadow-green-900/40",
  "gluten-free": "bg-linear-to-r from-sky-400 to-cyan-500 text-sky-950 shadow-sky-900/40",
};

const ICON: Record<Badge, ReactNode> = {
  new: (
    <path
      d="M12 2.5 14.3 9.7 21.5 12l-7.2 2.3L12 21.5l-2.3-7.2L2.5 12l7.2-2.3z"
      fill="currentColor"
    />
  ),
  popular: (
    <path
      d="m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z"
      fill="currentColor"
    />
  ),
  signature: (
    <path d="M3 7.5 7.5 11 12 4l4.5 7L21 7.5 19.2 18H4.8z" fill="currentColor" />
  ),
  spicy: (
    <>
      <path
        d="M6.5 21c6.6 0 12.5-5.3 12.5-12 0-1.4-.9-2.4-2.2-2.4-1.5 0-2.3 1.2-2.8 3.1-1.2 4.6-4.3 7.5-8.8 8.4-1.8.4-1.6 2.9 1.3 2.9z"
        fill="currentColor"
      />
      <path d="M17 6.6c0-2 .9-3.4 2.6-4.1" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </>
  ),
  veggie: (
    <>
      <path d="M5 19C5 10.5 10.8 4.5 20 4.5 20 13.6 14 19.5 5 19z" fill="currentColor" />
      <path d="M5 19c3-4.5 6-7.4 9.5-9.5" stroke="white" strokeOpacity=".7" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  "gluten-free": (
    <>
      <path
        d="M12 21V9m0 0c-2.2 0-3.4-1.6-3.4-3.8 2.2 0 3.4 1.6 3.4 3.8zm0 0c2.2 0 3.4-1.6 3.4-3.8-2.2 0-3.4 1.6-3.4 3.8zm0 5.5c-2.2 0-3.4-1.6-3.4-3.8 2.2 0 3.4 1.6 3.4 3.8zm0 0c2.2 0 3.4-1.6 3.4-3.8-2.2 0-3.4 1.6-3.4 3.8z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </>
  ),
};

const SIZE = {
  sm: { pill: "gap-1 px-2.5 py-[5px] text-[10px] sm:text-[11px] tracking-[0.14em]", icon: "h-3 w-3" },
  md: { pill: "gap-1.5 px-3.5 py-1.5 text-xs tracking-[0.16em]", icon: "h-3.5 w-3.5" },
} as const;

/** One badge pill. `label` is the already-localized text. */
export function BadgePill({
  kind,
  label,
  size = "sm",
  className = "",
}: {
  kind: Badge;
  label: string;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  const s = SIZE[size];
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full font-display leading-none shadow-md ring-1 ring-white/25 ${s.pill} ${STYLE[kind]} ${className}`}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden className={`shrink-0 ${s.icon}`}>
        {ICON[kind]}
      </svg>
      <span className="pt-px">{label}</span>
    </span>
  );
}

/** The badges an item shows, in display order. */
export function badgesOf(item: { badges?: Badge[] }): Badge[] {
  const set = new Set<Badge>((item.badges ?? []).filter((b) => allBadges.includes(b)));
  return badgeOrder.filter((b) => set.has(b));
}

/**
 * All of an item's badges in a wrapping row. `labels` is the dictionary's
 * `badges` section.
 */
export function ItemBadges({
  item,
  labels,
  size = "sm",
  className = "",
}: {
  item: { badges?: Badge[] };
  labels: Record<Badge, string>;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  const kinds = badgesOf(item);
  if (kinds.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {kinds.map((k) => (
        <BadgePill
          key={k}
          kind={k}
          size={size}
          label={labels[k].toUpperCase()}
        />
      ))}
    </div>
  );
}
