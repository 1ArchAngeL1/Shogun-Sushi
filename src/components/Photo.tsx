import { preload } from "react-dom";
import { nearestWidth, srcSetFor, variantUrl, type MediaEntry } from "@/lib/media/key.mjs";

/**
 * A menu photo that fills its (relatively positioned) parent.
 *
 * Loading happens in two steps, cheapest first:
 *
 *  1. A ~200-byte preview travels inside the HTML itself and is painted as the
 *     element's background, so the dish's shape and colours are on screen with
 *     the page's first paint — no request needed.
 *  2. The browser then picks the smallest pre-generated WebP that is sharp at
 *     this screen's size and density (`srcset`/`sizes`) and draws it over the
 *     preview as it arrives.
 *
 * Step 2 is a plain static file — see `lib/media/core.mjs` for why nothing is
 * resized on request. `PhotoPreviewCleanup` clears the preview afterwards.
 *
 * Deliberately a plain <img> with no client-side JavaScript of its own: photos
 * start loading from the HTML alone, before any script has been downloaded.
 */
export function Photo({
  src,
  media,
  alt,
  sizes,
  className = "",
  priority = false,
  eager = false,
}: {
  /** The image path stored on the menu item; used as-is when `media` is null. */
  src: string;
  /** Pre-generated variants for `src`, from `mediaFor()`. */
  media: MediaEntry | null;
  alt: string;
  /** How wide the photo is displayed, in `sizes` syntax. */
  sizes: string;
  className?: string;
  /** The page's main image: preload it and fetch it ahead of everything else. */
  priority?: boolean;
  /** Above the fold: don't wait for the lazy-load threshold. */
  eager?: boolean;
}) {
  const classes = `absolute inset-0 h-full w-full text-transparent ${className}`;

  // No variants (an SVG/GIF upload, or one added since the last media build):
  // fall back to the original file rather than showing nothing.
  if (!media) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={alt}
        loading={priority || eager ? "eager" : "lazy"}
        decoding="async"
        className={classes}
      />
    );
  }

  const fallback = variantUrl(media.id, nearestWidth(media, 640));
  const srcSet = srcSetFor(media);

  if (priority) {
    preload(fallback, {
      as: "image",
      imageSrcSet: srcSet,
      imageSizes: sizes,
      fetchPriority: "high",
    });
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={fallback}
      srcSet={srcSet}
      sizes={sizes}
      width={media.w}
      height={media.h}
      alt={alt}
      loading={priority || eager ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority ? "high" : undefined}
      data-preview=""
      style={{ backgroundImage: `url("${media.blur}")` }}
      className={`photo-preview ${classes}`}
    />
  );
}
