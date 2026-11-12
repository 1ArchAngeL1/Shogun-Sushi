import { NextResponse, type NextRequest } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { UPLOAD_DIR } from "@/lib/media";

/**
 * Serves the stored originals of images uploaded through the admin panel.
 *
 * Uploaded files live in the data directory (outside `public/`) because
 * `next start` snapshots `public/` at boot and won't serve files added later.
 *
 * The public pages don't normally link here: they use the pre-generated
 * variants under /media. This is the fallback for an upload that has none
 * (SVG, GIF), and what the admin panel shows for those.
 */

const CONTENT_TYPE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

export async function GET(
  _req: NextRequest,
  ctx: RouteContext<"/api/uploads/[name]">,
) {
  const { name } = await ctx.params;

  // Reject anything that isn't a plain filename (no path traversal).
  if (!/^[a-zA-Z0-9._-]+$/.test(name) || name.includes("..")) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const ext = path.extname(name).toLowerCase();
  const type = CONTENT_TYPE[ext];
  if (!type) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const bytes = await fs.readFile(path.join(UPLOAD_DIR, name));
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": type,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
