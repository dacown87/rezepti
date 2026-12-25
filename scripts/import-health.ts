/**
 * Checks the outside world the import depends on, with real requests. Unit tests
 * cannot notice a retired AI model or a changed website.
 * Run: npm run import:health   What to do on failure: docs/import-wartung-runbook.md
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.js";
import { fetchChefkoch } from "../src/fetchers/chefkoch.js";
import { fetchFacebook } from "../src/fetchers/facebook.js";
import { fetchInstagram } from "../src/fetchers/instagram.js";
import { fetchTikTok } from "../src/fetchers/tiktok.js";
import { fetchWeb } from "../src/fetchers/web.js";
import type { ContentBundle } from "../src/types.js";

type Result = { level: "ok" | "warn" | "fail"; text: string };

async function checkModels(): Promise<Result[]> {
  const { apiKey, baseUrl, textModel, visionModel, whisperModel } = config.groq;
  if (!apiKey) return [{ level: "warn", text: "KI-Modelle: nicht geprüft, GROQ_API_KEY fehlt" }];
  const response = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [{ level: "fail", text: `KI-Modelle: Groq antwortet mit HTTP ${response.status}` }];
  const available = new Set(((await response.json()) as { data: { id: string }[] }).data.map((m) => m.id));
  return [textModel, visionModel, whisperModel].map((model) =>
    available.has(model)
      ? { level: "ok", text: `KI-Modell ${model}` }
      : { level: "fail", text: `KI-Modell ${model} gibt es bei Groq nicht mehr` },
  );
}

/**
 * `required` pages must work from everywhere. Platforms may block a data centre
 * address or delete the post, so they only warn.
 */
async function checkPost(
  name: string,
  required: boolean,
  expected: RegExp,
  load: (tempDir: string) => Promise<ContentBundle>,
): Promise<Result> {
  const tempDir = mkdtempSync(join(tmpdir(), "import-health-"));
  try {
    const bundle = await load(tempDir);
    const found = expected.test(JSON.stringify([bundle.schemaRecipe, bundle.textContent]));
    return found
      ? { level: "ok", text: name }
      : { level: required ? "fail" : "warn", text: `${name}: erreichbar, aber das Rezept fehlt` };
  } catch (error) {
    const reason = String((error as Error).message).split("\n").filter(Boolean).pop()?.slice(0, 160);
    return { level: required ? "fail" : "warn", text: `${name}: ${reason}` };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

// Reading text off video frames costs AI quota and is not what is checked here.
(config.tiktok as { ocrEnabled: boolean }).ocrEnabled = false;
console.log = () => {};

const results = (
  await Promise.all([
    checkModels().catch((error): Result[] => [{ level: "fail", text: `KI-Modelle: ${error.message}` }]),
    checkPost("Chefkoch", true, /recipeIngredient":\["/, () =>
      fetchChefkoch("https://www.chefkoch.de/rezepte/745721177147257/Lasagne.html")),
    checkPost("Webseite (eatsmarter.de)", true, /recipeIngredient":\["/, () =>
      fetchWeb("https://www.eatsmarter.de/rezepte/kuerbissuppe")),
    checkPost("TikTok, Beschreibung", false, /200g Mehl/, (dir) =>
      fetchTikTok("https://www.tiktok.com/@juliuscroonen/video/7265990521036868897", dir)),
    checkPost("Instagram, Kommentar", false, /Gewürzgurken/, (dir) =>
      fetchInstagram("https://www.instagram.com/reel/DhLho3ehVRM/", dir)),
    checkPost("Facebook, Beschreibung", false, /Mehl: 750 g/, (dir) =>
      fetchFacebook("https://www.facebook.com/Cookrat.Deutschland/videos/1840844726784532/", dir)),
  ])
).flat();

const MARK = { ok: "✅", warn: "⚠️ ", fail: "❌" };
for (const { level, text } of results) console.info(`${MARK[level]} ${text}`);
const failed = results.some((r) => r.level === "fail");
console.info(failed ? "\nImport ist gestört, siehe docs/import-wartung-runbook.md" : "\nKeine Störung gefunden");
process.exit(failed ? 1 : 0);
