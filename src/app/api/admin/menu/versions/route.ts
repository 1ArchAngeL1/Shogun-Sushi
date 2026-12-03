import { NextResponse, type NextRequest } from "next/server";
import { isAuthed } from "@/lib/admin-auth";
import { errorResponse, readJson, unauthorized } from "@/lib/admin-api";
import { readVersion, restoreVersion } from "@/lib/menu-publish";

/** The full menu of one history entry: `?id=`. Used to preview a restore. */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const id = request.nextUrl.searchParams.get("id") ?? "";
  try {
    return NextResponse.json({ data: await readVersion(id) });
  } catch (err) {
    return errorResponse(err, "read that version");
  }
}

/** Put a history entry live again, immediately. Body: `{ id }`. */
export async function POST(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const parsed = await readJson(request);
  if ("response" in parsed) return parsed.response;
  const { id } = (parsed.body ?? {}) as { id?: unknown };
  if (typeof id !== "string") {
    return NextResponse.json({ error: "Missing version id." }, { status: 400 });
  }

  try {
    return NextResponse.json(await restoreVersion(id));
  } catch (err) {
    return errorResponse(err, "restore that version");
  }
}
