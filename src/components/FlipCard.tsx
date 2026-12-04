import logoSrc from "@/assets/brand/logo-480.webp";
import type { MenuItem } from "@/lib/menu";
import type { MediaEntry } from "@/lib/media/key.mjs";
import { Photo } from "./Photo";
import { PriceTag } from "./PriceTag";
import { ItemBadges, badgesOf, type BadgeKind } from "./ItemBadges";

/**
 * How wide a card's photo is drawn: one card per row on phones, two from `sm`,
 * three inside the 1152px container from `lg`.
 *
 * The first rule is a deliberate under-statement for 3x phone screens. Taken
 * literally they would fetch a ~1080px file for a 360px-wide card; telling the
 * browser 66vw lands them on the 800px variant instead — still over 2x, which
 * is past the point where a food photo looks any sharper, at half the bytes.
 */
const CARD_SIZES =
  "(max-width: 640px) and (-webkit-min-device-pixel-ratio: 2.5) 66vw, " +
  "(max-width: 640px) 92vw, (max-width: 1024px) 46vw, 352px";

/** Small inline clock glyph used on time-restricted items. */
function ClockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
      <path
        d="M12 7.5V12l3 2"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FlipCard({
  item,
  media,
  index,
  name,
  ingredients,
  unavailable = false,
  unavailableLabel,
  availableLabel,
  badgeLabels,
  eager = false,
  priority = false,
}: {
  item: MenuItem;
  /** Pre-generated variants of `item.image`, from `mediaFor()`. */
  media: MediaEntry | null;
  index: number;
  name: string;
  ingredients: string[];
  /** True when the item is outside its time-of-day window right now. */
  unavailable?: boolean;
  /** Localized "Currently unavailable" caption. */
  unavailableLabel?: string;
  /** Localized "Available" word, rendered as e.g. "Available 11:00–22:00". */
  availableLabel?: string;
  /** Localized badge names (the dictionary's `badges`); without them no badges show. */
  badgeLabels?: Record<BadgeKind, string>;
  /** Set on the handful of cards above the fold so they skip lazy-loading. */
  eager?: boolean;
  /** Set on the very first card: its photo is what the visitor is waiting for. */
  priority?: boolean;
}) {
  const photo = item.image ?? null;
  const win = item.availability;
  const windowText =
    win && win.timed ? `${win.from}–${win.to}` : null;

  return (
    <article
      className={`float-up flex flex-col rounded-2xl bg-shogun-black overflow-hidden ring-1 ring-shogun-black/40 shadow-[0_22px_44px_-22px_rgba(13,13,14,0.55)] transition-shadow duration-300 ${
        unavailable
          ? "ring-shogun-cream/10"
          : "hover:shadow-[0_28px_56px_-22px_rgba(165,33,38,0.45)]"
      }`}
      style={{ animationDelay: `${index * 60}ms` }}
      aria-disabled={unavailable || undefined}
    >
      {/* Image panel — rendered normally. Unavailable items just get a small
          "disabled" badge; the serving hours show in the info section below. */}
      <div className="relative aspect-[4/3] overflow-hidden bg-shogun-cream">
        {photo ? (
          <Photo
            src={photo}
            media={media}
            alt={name}
            sizes={CARD_SIZES}
            eager={eager}
            priority={priority}
            className="object-contain p-2"
          />
        ) : (
          <div className="absolute inset-0 grid place-items-center px-6 py-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={logoSrc.src}
              width={logoSrc.width}
              height={logoSrc.height}
              alt=""
              aria-hidden
              loading="lazy"
              decoding="async"
              className="h-20 sm:h-24 w-auto select-none object-contain"
            />
          </div>
        )}

        {/* Corner labels: "unavailable" (marks the item without hiding the
            dish), then the item's colourful badges (sale, new, popular…). */}
        {(unavailable || badgesOf(item).length > 0) && (
          <div className="absolute left-3 right-3 top-3 flex flex-wrap items-start gap-1.5">
            {unavailable && (
              <span className="rounded-full bg-shogun-black/85 px-3 py-1 font-display tracking-[0.16em] text-shogun-cream text-[10px] sm:text-xs">
                {unavailableLabel}
              </span>
            )}
            {badgeLabels && <ItemBadges item={item} labels={badgeLabels} />}
          </div>
        )}
      </div>

      {/* Info section */}
      <div className="relative flex flex-col gap-3 bg-shogun-black px-5 pt-5 pb-5 flex-1">
        <span
          aria-hidden
          className="absolute left-5 right-5 top-0 h-px bg-shogun-red/70"
        />

        <h3 className="font-display text-xl sm:text-2xl tracking-[0.16em] leading-tight text-shogun-cream">
          {name.toUpperCase()}
        </h3>

        {ingredients.length > 0 ? (
          <p className="text-[12px] leading-relaxed text-shogun-cream/75">
            {ingredients.join(" · ")}
          </p>
        ) : null}

        {/* Serving window, also shown in the info area so it reads without the image */}
        {unavailable && windowText && (
          <p className="inline-flex items-center gap-1.5 text-shogun-orange/90 text-[11px] font-display tracking-[0.12em]">
            <ClockIcon className="h-3 w-3" />
            <span>
              {availableLabel} {windowText}
            </span>
          </p>
        )}

        <div className="mt-auto pt-3 flex items-baseline justify-between border-t border-shogun-cream/10">
          <PriceTag
            price={item.price}
            salePrice={item.salePrice}
            className="font-display text-3xl leading-none text-shogun-orange"
            oldClassName="font-display text-3xl text-shogun-red"
          />
        </div>
      </div>
    </article>
  );
}
