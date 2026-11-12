import { NextResponse, type NextRequest } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { isAuthed } from "@/lib/admin-auth";
import { registerMedia, UPLOAD_DIR, type MediaEntry } from "@/lib/media";

// Uploads live in the data directory, outside `public/`, because `next start`
// won't serve files added after boot. The original is kept (and streamed by
// /api/uploads/[name]); what visitors actually download are the resized
// variants generated below.
const MAX_BYTES = 8 * 1024 * 1024; // 8 MB of upload

// Phone cameras happily produce 4000px, 6 MB photos. Nothing on the site is
// rendered wider than ~1200 device px, so the stored original is baked down to
// a 1600px WebP on the way in.
const MAX_WIDTH = 1600;
const WEBP_QUALITY = 80;

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

// Vectors need no resizing, and GIFs may be animated — both are stored as-is
// and shown without pre-generated variants.
const PASS_THROUGH = new Set(["svg", "gif"]);

export async function POST(request: NextRequest) {
  if (!(await isAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart form data." },
      { status: 400 },
    );
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided." }, { status: 400 });
  }

  const ext = EXT_BY_TYPE[file.type];
  if (!ext) {
    return NextResponse.json(
      { error: `Unsupported image type: ${file.type || "unknown"}.` },
      { status: 400 },
    );
  }

  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: "Image is too large (max 8 MB)." },
      { status: 400 },
    );
  }

  // Build a safe, unique ASCII filename derived from the optional slug field.
  const slugRaw = form.get("slug");
  const base =
    (typeof slugRaw === "string" ? slugRaw : "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "image";
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const original = Buffer.from(await file.arrayBuffer());
  let bytes: Buffer = original;
  let outExt = ext;
  const resizable = !PASS_THROUGH.has(ext);

  if (resizable) {
    try {
      bytes = await sharp(original)
        .rotate() // honour the EXIF orientation before it gets stripped
        .resize({ width: MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer();
      outExt = "webp";
    } catch {
      return NextResponse.json(
        { error: "That file could not be read as an image." },
        { status: 400 },
      );
    }
  }

  const filename = `${base}-${unique}.${outExt}`;
  const publicPath = `/api/uploads/${filename}`;

  try {
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(path.join(UPLOAD_DIR, filename), bytes);
  } catch (err) {
    console.error("[admin/upload] could not store the upload:", err);
    return NextResponse.json(
      { error: "Failed to save the uploaded image." },
      { status: 500 },
    );
  }

  // Generate the sizes the public pages link to. If this fails the upload is
  // still usable — the page falls back to the stored original — so report the
  // upload as successful and leave the details in the server log.
  let media: MediaEntry | null = null;
  if (resizable) {
    try {
      media = await registerMedia(publicPath, bytes);
    } catch (err) {
      console.error("[admin/upload] could not generate variants:", err);
    }
  }

  return NextResponse.json({ path: publicPath, media });
}
