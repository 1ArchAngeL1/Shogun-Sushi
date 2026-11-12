import { NextResponse, type NextRequest } from "next/server";
import {
  createSession,
  isAuthConfigured,
  verifyCredentials,
} from "@/lib/admin-auth";

// Brute-force brake: after MAX_FAILURES wrong attempts from one address, that
// address is locked out until the window ends. Held in memory — a restart
// clears it, which is fine for a single-process site with one operator.
const MAX_FAILURES = 8;
const WINDOW_MS = 10 * 60 * 1000;
const failures = new Map<string, { count: number; resetAt: number }>();

function clientAddress(request: NextRequest): string {
  // nginx sets both; without a proxy (local dev) everyone shares one bucket.
  return (
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    "direct"
  );
}

export async function POST(request: NextRequest) {
  if (!isAuthConfigured()) {
    console.error(
      "[admin/login] ADMIN_PASSWORD_HASH / ADMIN_SESSION_SECRET are not set — run `npm run admin:password`.",
    );
    return NextResponse.json(
      { error: "Admin login is not set up on this server." },
      { status: 503 },
    );
  }

  const now = Date.now();
  const address = clientAddress(request);
  const record = failures.get(address);
  if (record && record.resetAt <= now) failures.delete(address);

  const active = failures.get(address);
  if (active && active.count >= MAX_FAILURES) {
    const retryAfter = Math.ceil((active.resetAt - now) / 1000);
    return NextResponse.json(
      { error: "Too many attempts. Try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }

  let body: { username?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!(await verifyCredentials(username, password))) {
    // Keep the map from growing without bound under a spray of addresses.
    if (failures.size > 5000) failures.clear();
    failures.set(address, {
      count: (active?.count ?? 0) + 1,
      resetAt: active?.resetAt ?? now + WINDOW_MS,
    });
    return NextResponse.json(
      { error: "Incorrect username or password." },
      { status: 401 },
    );
  }

  failures.delete(address);
  await createSession();
  return NextResponse.json({ ok: true });
}
