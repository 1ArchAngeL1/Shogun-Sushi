"use client";

import { useEffect } from "react";

/**
 * Removes a photo's inline preview once the real image has loaded.
 *
 * The preview is the <img>'s CSS background (see `Photo`). An opaque photo
 * simply covers it, but one with transparency would keep showing the blurry
 * preview through its see-through areas. One document-level listener handles
 * every photo on the page, including ones added later by client navigation,
 * instead of hydrating a component per image.
 */
export function PhotoPreviewCleanup() {
  useEffect(() => {
    const done = (img: HTMLImageElement) => {
      if (img.naturalWidth > 0) img.setAttribute("data-loaded", "");
    };

    // `load` doesn't bubble, so listen in the capture phase.
    const onLoad = (e: Event) => {
      const el = e.target;
      if (el instanceof HTMLImageElement && el.hasAttribute("data-preview")) done(el);
    };
    document.addEventListener("load", onLoad, true);

    // Photos that finished before this script ran never fire `load` again.
    document
      .querySelectorAll<HTMLImageElement>("img[data-preview]")
      .forEach((img) => {
        if (img.complete) done(img);
      });

    return () => document.removeEventListener("load", onLoad, true);
  }, []);

  return null;
}
