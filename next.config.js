// Use a plain JS (CommonJS) config so it loads on every Next.js version,
// including older ones that don't support a TypeScript `next.config.ts`.
/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    // Nothing on this site is resized on request. Menu photos are generated at
    // fixed widths ahead of time (src/lib/media/core.mjs) and brand art is
    // pre-sized (scripts/build-brand-assets.mjs); pages link to those files
    // directly. This switches `/_next/image` off, so a request can never queue
    // behind — or hang on — an image being re-encoded.
    unoptimized: true,
  },

  // Don't advertise the framework in every response.
  poweredByHeader: false,
};

module.exports = nextConfig;
