import { NextResponse, type NextRequest } from "next/server";
import { isAuthed } from "@/lib/admin-auth";
import { errorResponse, readJson, unauthorized } from "@/lib/admin-api";
import {
  discardDraft,
  getAdminState,
  isMenuShaped,
  saveDraft,
} from "@/lib/menu-publish";

/**
 * The admin's draft menu. Nothing written here reaches the public site — that
 * takes a publish (`./publish`).
 */

export async function GET() {
  if (!(await isAuthed())) return unauthorized();
  return NextResponse.json(await getAdminState());
}

/** Save the draft. Body: `{ rev, data }`, where `rev` is the draft it replaces. */
export async function PUT(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const parsed = await readJson(request);
  if ("response" in parsed) return parsed.response;
  const { rev, data } = (parsed.body ?? {}) as { rev?: unknown; data?: unknown };

  if (typeof rev !== "string") {
    // A dashboard loaded before drafts existed sends the bare menu here.
    return NextResponse.json(
      { error: "The admin panel has been updated. Reload the page to continue.", conflict: true },
      { status: 409 },
    );
  }
  if (!isMenuShaped(data)) {
    return NextResponse.json({ error: "Invalid menu data." }, { status: 400 });
  }

  try {
    return NextResponse.json(await saveDraft(data, rev));
  } catch (err) {
    return errorResponse(err, "save the draft");
  }
}

/** Discard the draft. Query: `?rev=` of the draft being discarded. */
export async function DELETE(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const rev = request.nextUrl.searchParams.get("rev") ?? "";
  try {
    return NextResponse.json(await discardDraft(rev));
  } catch (err) {
    return errorResponse(err, "discard the draft");
  }
}
