/**
 * Sets the admin panel's login.
 *
 *     npm run admin:password                       # prompts for a password
 *     npm run admin:password -- --generate         # makes up a strong one and prints it once
 *     npm run admin:password -- --env-file /path/to/env --generate --password-out /path/to/file
 *
 * Writes ADMIN_USERNAME, ADMIN_PASSWORD_HASH and ADMIN_SESSION_SECRET to an env
 * file (default: `.env.local`, which Next loads and git ignores). Only a hash
 * of the password is stored. Other lines in the file are left alone, and an
 * existing session secret is kept unless `--rotate-secret` is given — rotating
 * it signs every admin out.
 *
 * Restart the server afterwards for the change to take effect.
 */
import { randomBytes } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import readline from "readline/promises";
import { hashPassword } from "../src/lib/password-hash.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const envFile = path.resolve(option("env-file") ?? ".env.local");
const username = option("username") ?? "admin";
const passwordOut = option("password-out");

let password;
if (flag("generate")) {
  // 18 random bytes → 24 URL-safe characters, ~144 bits.
  password = randomBytes(18).toString("base64url");
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  password = (await rl.question("New admin password (min 12 characters): ")).trim();
  rl.close();
  if (password.length < 12) {
    console.error("Too short — nothing was changed.");
    process.exit(1);
  }
}

let lines = [];
try {
  lines = (await fs.readFile(envFile, "utf8")).split(/\r?\n/);
} catch {
  // New file.
}
while (lines.length && lines[lines.length - 1] === "") lines.pop();

const existingSecret = lines
  .find((l) => l.startsWith("ADMIN_SESSION_SECRET="))
  ?.slice("ADMIN_SESSION_SECRET=".length)
  .trim();

const values = {
  ADMIN_USERNAME: username,
  ADMIN_PASSWORD_HASH: await hashPassword(password),
  ADMIN_SESSION_SECRET:
    existingSecret && existingSecret.length >= 32 && !flag("rotate-secret")
      ? existingSecret
      : randomBytes(32).toString("hex"),
};

for (const [key, value] of Object.entries(values)) {
  const line = `${key}=${value}`;
  const at = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
}

await fs.mkdir(path.dirname(envFile), { recursive: true });
await fs.writeFile(envFile, lines.join("\n") + "\n", { mode: 0o600 });
await fs.chmod(envFile, 0o600).catch(() => {}); // `mode` only applies to new files

console.log(`Updated ${envFile} (username: ${username}).`);
if (flag("generate")) {
  if (passwordOut) {
    await fs.writeFile(path.resolve(passwordOut), password + "\n", { mode: 0o600 });
    await fs.chmod(path.resolve(passwordOut), 0o600).catch(() => {});
    console.log(`The generated password is in ${path.resolve(passwordOut)} — store it somewhere safe, then delete that file.`);
  } else {
    console.log(`Generated password: ${password}`);
    console.log("It is not stored anywhere in readable form — save it now.");
  }
}
console.log("Restart the server to apply.");
