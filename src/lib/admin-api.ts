import "server-only";
import { NextResponse } from "next/server";
import { ConflictError, RequestError } from "./menu-publish";

/** Largest menu document the admin API accepts (the real one is ~80 KB). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/** Parse a JSON request body, or return the error response to send instead. */
export async function readJson(
  request: Request,
): Promise<{ body: unknown } | { response: NextResponse }> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { response: NextResponse.json({ error: "Unreadable request body." }, { status: 400 }) };
  }
  if (text.length > MAX_BODY_BYTES) {
    return { response: NextResponse.json({ error: "Request is too large." }, { status: 413 }) };
  }
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { response: NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }) };
  }
}

/** Turn an error from the menu store into a response the dashboard can show. */
export function errorResponse(err: unknown, context: string) {
  if (err instanceof ConflictError) {
    return NextResponse.json({ error: err.message, conflict: true }, { status: 409 });
  }
  if (err instanceof RequestError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }

  console.error(`[admin/menu] ${context} failed:`, err);
  const code = (err as NodeJS.ErrnoException)?.code;
  const detail = err instanceof Error ? `${code ? code + ": " : ""}${err.message}` : "";
  const hint =
    code === "EACCES"
      ? " The app's user can't write to the data directory — fix its ownership/permissions or set MENU_DATA_DIR to a writable path."
      : code === "EROFS"
        ? " The server's filesystem is read-only, so menu edits can't be persisted here. Set MENU_DATA_DIR to a writable volume."
        : code === "ENOSPC"
          ? " The disk is full."
          : "";
  return NextResponse.json(
    { error: `Failed to ${context}.${detail ? " " + detail : ""}${hint}` },
    { status: 500 },
  );
}
