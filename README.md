# Shogun Sushi

The restaurant's menu site: a bilingual (Georgian / English) [Next.js](https://nextjs.org)
app with a small admin panel for editing the menu. Live at <https://shogunsushi.ge>.

- **Public pages** — `/[lang]` (landing + full menu), `/[lang]/menu`,
  `/[lang]/menu/[slug]`, `/[lang]/qr` (printable table QR codes).
- **Admin panel** — `/admin`: categories, items, prices, sale prices, badges,
  serving hours and photos. Edits are a draft until published — see below.
- **No database.** The menu is one JSON file, seeded from `src/lib/menu.ts` on
  first run. It, the uploaded photos and the generated photo sizes live in the
  **data directory**: `./data` by default, or `MENU_DATA_DIR`.

> Next.js 16 differs from older versions in places — see `AGENTS.md` and the docs
> bundled in `node_modules/next/dist/docs/` before changing framework-level code.

## Running locally

```bash
npm install
npm run admin:password      # once: choose the admin login (writes .env.local)
npm run dev                 # http://localhost:3000
```

`npm run build && npm start` runs the production build.

## Admin login

There is no built-in account. The login is configured by three environment
variables, and until they are set nobody can sign in:

| Variable               | Meaning                                         |
| ---------------------- | ----------------------------------------------- |
| `ADMIN_USERNAME`       | Login name (defaults to `admin`)                |
| `ADMIN_PASSWORD_HASH`  | scrypt hash of the password — never the password |
| `ADMIN_SESSION_SECRET` | Random key that signs the session cookie        |

`npm run admin:password` writes all three (add `-- --generate` to have it invent
a strong password). To change the password on the server:

```bash
cd ~/deploy/shogun-sushi/current
node scripts/set-admin-password.mjs --file ../../shared/env
sudo systemctl restart shogunsushi
```

Sessions last 7 days. Add `--rotate-secret` to sign everyone out immediately.
Eight wrong passwords from one address lock that address out for ten minutes.

## Editing, publishing and rolling back the menu

Nothing the admin changes reaches the site until they press **Publish**.

1. **Edit.** Every change in the admin panel is saved to a draft a moment after
   it is made (`menu-draft.json`). The draft survives closing the browser.
   Changed items are marked *NEW* / *EDITED*, and a bar at the top counts what
   is waiting.
2. **Publish.** A dialog lists every change ("Salmon Nigiri: 9.9 ₾ → 11.5 ₾",
   "Removed …"). Confirming checks the draft and replaces the live menu in one
   atomic file swap, so visitors see either the old menu or the new one in
   full, never a mix. A draft that wouldn't pass the checks (say, two items with
   the same slug) is kept, but can't be published until it's fixed.
3. **Roll back.** The *History* tab lists the last 50 menus that were live,
   with what changed in each. *Restore* shows what it would change, then puts
   that version live immediately. A restore is recorded too, so it can be
   undone the same way. A draft in progress is left alone.

*Discard draft* throws the draft away and reloads the live menu into the editor.
If two browser tabs edit at once, the second to save is told to reload rather
than silently overwriting the first.

The pieces: `src/lib/menu-publish.ts` (draft, publish, history),
`src/lib/menu-diff.ts` (the change lists), `src/app/api/admin/menu/`.

## How photos are served

Nothing is resized while a visitor waits. Every photo is turned into a set of
fixed-width WebP files **once** — when it is uploaded, or during `npm run build`
— and pages link straight to those files (`/media/<hash>-<width>.webp`).

A page load goes like this:

1. The HTML carries a ~170-byte preview of every photo, and the header logo
   itself, inline. They are on screen with the first paint, before any image
   request has been made.
2. The browser picks the smallest file that is sharp on its screen (`srcset`)
   and draws it over the preview. Photos further down load as they are scrolled
   near.
3. Files are named by a hash of their content and served as immutable, so a
   returning visitor downloads no photos at all.

The pieces: `src/lib/media/core.mjs` (generator), `src/lib/media.ts` (lookup),
`src/components/Photo.tsx` (markup), `src/app/media/[name]/route.ts` (serving).

`next/image`'s on-request optimizer is switched off (`images.unoptimized`). It
previously re-encoded multi-megabyte originals for every visitor, and after
weeks of uptime individual images stopped responding altogether.

### Adding photos

- **Through the admin panel** — just upload. The sizes are generated on the spot.
- **To the repository** — drop the originals into `assets-src/product-photos/`
  (git-ignored), run `npm run optimize:images`, and commit the `.webp` files it
  writes to `public/სუში გლოვოსთვის/`. The next build generates their sizes.
- **Logo or seigaiha pattern changed** — `npm run brand:build`, commit the result.

`npm run media` regenerates any missing photo sizes by hand; it is safe to run
at any time and skips whatever already exists.

## Deployment

The site runs on the Urbancare VM behind nginx, as the `shogunsushi` systemd
service, from `/home/urbancare/deploy/shogun-sushi`:

```
releases/<timestamp>-<sha>/   one self-contained build per deploy
current  -> releases/…        what the service runs
previous -> releases/…        the one before
shared/data/                  menu.json, menu-draft.json, menu-versions/,
                              uploads/, media/              ← the only state
shared/env                    admin login variables
```

To deploy what is on `main`:

```bash
ssh urbancare '~/deploy/shogun-sushi/current/deploy/deploy.sh'
```

It builds a new release in its own directory, smoke-tests it on a side port
against the real data, flips `current`, restarts the service (a second or two of
downtime) and rolls back by itself if the new release doesn't answer. Pass a
branch, tag or commit to deploy something other than `main`.

To roll back by hand: point `current` at another directory under `releases/`
and `sudo systemctl restart shogunsushi`.

`deploy/root-setup.sh` is the one-time, root-only part (systemd unit, restart
permission, data ownership). `deploy/backup.sh` runs nightly from cron and keeps
14 daily snapshots of the menu (live, draft and history) and uploads in
`~/backups/shogun-sushi/` — on the same disk, so it guards against a bad edit,
not against losing the server. For undoing a bad publish, use the admin
panel's *History* tab first.

## Other settings

| Variable        | Default        | Meaning                                         |
| --------------- | -------------- | ----------------------------------------------- |
| `MENU_DATA_DIR` | `./data`       | Where the menu, uploads and photo sizes live    |
| `RESTAURANT_TZ` | `Asia/Tbilisi` | Clock used for items with limited serving hours |
