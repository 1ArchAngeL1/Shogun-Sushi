import type { NextRequest } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { MEDIA_DIR } from "@/lib/media";
import { VARIANT_FILE_RE } from "@/lib/media/key.mjs";

/**
 * Serves the pre-generated photo variants (`<hash>-<width>.webp`).
 *
 * They live in the data directory rather than `public/` because uploads add to
 * them while the server is running. Each filename contains a hash of the source
 * image, so a URL never changes meaning and browsers may keep it forever — a
 * returning visitor re-downloads nothing.
 */
export async function GET(
  _req: NextRequest,
  ctx: RouteContext<"/media/[name]">,
) {
  const { name } = await ctx.params;

  // The pattern admits no path separators, so this can't escape MEDIA_DIR.
  if (!VARIANT_FILE_RE.test(name)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const bytes = await fs.readFile(path.join(MEDIA_DIR, name));
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
