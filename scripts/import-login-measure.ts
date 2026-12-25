/**
 * Local measurement only: which posts can be read with login cookies but not without?
 *
 * Run:  npx tsx scripts/import-login-measure.ts --env /pfad/zur/.env <Link> [<Link> ...]
 *
 * Reads INSTAGRAM_SESSIONID, FACEBOOK_C_USER, FACEBOOK_XS and TIKTOK_SESSIONID from the
 * env file. They reach yt-dlp only through a temporary 0600 cookie file, never as an
 * argument, and are cut out of everything this script prints. Use a secondary account
 * and few links: every run is a real request that the platform can see.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, parseEnv, promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PLATFORMS = {
  instagram: { hosts: ["instagram.com"], domain: ".instagram.com", cookies: { sessionid: "INSTAGRAM_SESSIONID" } },
  facebook: { hosts: ["facebook.com", "fb.watch"], domain: ".facebook.com", cookies: { c_user: "FACEBOOK_C_USER", xs: "FACEBOOK_XS" } },
  tiktok: { hosts: ["tiktok.com"], domain: ".tiktok.com", cookies: { sessionid: "TIKTOK_SESSIONID" } },
} as const;

type Platform = (typeof PLATFORMS)[keyof typeof PLATFORMS];

const { values, positionals: links } = parseArgs({
  allowPositionals: true,
  options: { env: { type: "string", default: ".env" } },
});
const env = parseEnv(readFileSync(values.env!, "utf-8"));
const secrets = Object.values(PLATFORMS)
  .flatMap((p) => Object.values(p.cookies))
  .map((key) => env[key])
  .filter((v): v is string => Boolean(v));

function redact(text: string): string {
  return secrets.reduce((out, s) => out.split(s).join("***").split(decodeURIComponent(s)).join("***"), text);
}

function platformOf(link: string): Platform | undefined {
  const host = new URL(link).hostname;
  return Object.values(PLATFORMS).find((p) => p.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

function cookieFile(platform: Platform): string | null {
  const lines = ["# Netscape HTTP Cookie File"];
  for (const [name, key] of Object.entries(platform.cookies)) {
    const value = env[key];
    if (!value || /[\t\r\n;]/.test(value)) return null;
    lines.push([platform.domain, "TRUE", "/", "TRUE", "2147483647", name, value].join("\t"));
  }
  return lines.join("\n") + "\n";
}

async function probe(link: string, cookies: string | null): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "login-measure-"));
  try {
    const args = ["--ignore-config", "--no-cache-dir", "--no-playlist", "--simulate",
      "--ignore-no-formats-error", "--write-comments", "--dump-single-json"];
    if (cookies) {
      const path = join(dir, "cookies.txt");
      writeFileSync(path, cookies, { mode: 0o600 });
      args.push("--cookies", path);
    }
    const { stdout } = await execFileAsync("yt-dlp", [...args, "--", link], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    const info = JSON.parse(stdout);
    const entries: any[] = info.entries ?? [info];
    return `OK  Titel ${String(info.title ?? "").length} Zeichen, Beschreibung ${String(info.description ?? "").length} Zeichen, ` +
      `Kommentare ${info.comments?.length ?? 0}, Videoformate ${entries.reduce((n, e) => n + (e?.formats?.length ?? 0), 0)}, ` +
      `Bilder ${entries.reduce((n, e) => n + (e?.thumbnails?.length ?? 0), 0)}`;
  } catch (error) {
    const stderr = String((error as { stderr?: string }).stderr || (error as Error).message);
    const reason = stderr.split("\n").filter((l) => l.startsWith("ERROR")).pop() ?? "kein ERROR in der Ausgabe";
    return `FEHLER  ${redact(reason).slice(0, 300)}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (links.length === 0) {
  console.error("Aufruf: npx tsx scripts/import-login-measure.ts [--env Datei] <Link> [<Link> ...]");
  process.exit(1);
}

for (const link of links) {
  const platform = platformOf(link);
  console.log(`\n${link}`);
  if (!platform) {
    console.log("  übersprungen: nur Instagram, Facebook und TikTok");
    continue;
  }
  console.log(`  ohne Cookies: ${await probe(link, null)}`);
  await sleep(5000);
  const cookies = cookieFile(platform);
  console.log(`  mit Cookies:  ${cookies ? await probe(link, cookies) : `nicht geprüft, ${Object.values(platform.cookies).join("/")} fehlt`}`);
  await sleep(5000);
}
