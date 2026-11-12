import { redirect } from "next/navigation";
import { isAuthed } from "@/lib/admin-auth";
import { getMenuData } from "@/lib/menu-store";
import { getMediaManifest } from "@/lib/media";
import { allBadges } from "@/lib/menu";
import { locales } from "@/lib/i18n.client";
import { AdminDashboard } from "./AdminDashboard";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!(await isAuthed())) redirect("/admin/login");

  const [data, media] = await Promise.all([getMenuData(), getMediaManifest()]);

  // The dashboard only needs enough to build a thumbnail URL per photo — not
  // the inline previews, which would double the size of the page's payload.
  const thumbs = Object.fromEntries(
    Object.entries(media).map(([key, m]) => [key, { id: m.id, widths: m.widths }]),
  );

  return (
    <AdminDashboard
      initialData={data}
      initialThumbs={thumbs}
      badges={allBadges}
      locales={locales as unknown as string[]}
    />
  );
}
