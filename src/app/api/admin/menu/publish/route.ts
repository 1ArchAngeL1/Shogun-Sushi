import { NextResponse, type NextRequest } from "next/server";
import { isAuthed } from "@/lib/admin-auth";
import { errorResponse, readJson, unauthorized } from "@/lib/admin-api";
import { publishDraft } from "@/lib/menu-publish";

/**
 * Put the saved draft live. Body: `{ rev, note? }` — `rev` must be the draft
 * the admin reviewed, so nothing they haven't seen goes out.
 */
export async function POST(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const parsed = await readJson(request);
  if ("response" in parsed) return parsed.response;
  const { rev, note } = (parsed.body ?? {}) as { rev?: unknown; note?: unknown };
  if (typeof rev !== "string") {
    return NextResponse.json({ error: "Missing draft revision." }, { status: 400 });
  }

  try {
    return NextResponse.json(
      await publishDraft(rev, typeof note === "string" ? note : ""),
    );
  } catch (err) {
    return errorResponse(err, "publish the menu");
  }
}
