import band640 from "@/assets/brand/seigaiha-band-640.webp";
import band1280 from "@/assets/brand/seigaiha-band-1280.webp";
import band1920 from "@/assets/brand/seigaiha-band-1920.webp";

const SRC_SET = [band640, band1280, band1920]
  .map((b) => `${b.src} ${b.width}w`)
  .join(", ");

/**
 * Horizontal seigaiha (青海波) banner spanning the page.
 *
 * The pattern is pre-rotated and pre-cropped by `scripts/build-brand-assets.mjs`
 * and offered at three widths. On phones the band is only ~40px tall, so
 * `sizes` deliberately under-reports its width there: a 640px file is plenty
 * for a decorative strip, and it is a third the weight of the next step up.
 */
export function SeigahaBand({
  className = "",
  flipped = false,
}: {
  className?: string;
  flipped?: boolean;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      aria-hidden
      alt=""
      src={band1280.src}
      srcSet={SRC_SET}
      sizes="(max-width: 640px) 50vw, 100vw"
      width={band1920.width}
      height={band1920.height}
      // The top band sits right under the header; the flipped one is the last
      // thing on the page.
      loading={flipped ? "lazy" : "eager"}
      decoding="async"
      className={`block w-full h-auto select-none ${flipped ? "-scale-y-100" : ""} ${className}`}
    />
  );
}
