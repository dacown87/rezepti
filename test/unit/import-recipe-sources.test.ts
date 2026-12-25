/**
 * Import contract: WHERE a recipe can live in a post, and what must come out.
 *
 * Real code under test: classifier, fetchers, pipeline and LLM module.
 * Faked: only the outside world (yt-dlp, ffmpeg, Groq, web pages, DB). The
 * fakes reproduce behaviour measured against real posts on 2026-12-25:
 *  - yt-dlp exits with an error on options it does not know
 *  - `-o name` without `%(ext)s` writes a single-format video as `name`,
 *    without a file extension
 *  - comments are delivered for Instagram and YouTube, never for TikTok and
 *    Facebook
 *  - image-only Instagram posts fail unless --ignore-no-formats-error is set
 *  - Groq rejects more than three images per request
 *  - the model answers a caption without a recipe with an EMPTY recipe
 *
 * `knownBug` marks expectations the code does not meet yet (`it.fails`). Once
 * the bug is fixed the test turns red: replace `knownBug` with `it`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import type { RecipeData } from "../../src/types.js";

const knownBug = it.fails;

const RECIPE = ["250 g Haselnüsse", "180 g Zucker", "3 EL Kakao"];
const RECIPE_TEXT = `Zutaten: ${RECIPE.join(", ")}. Alles verrühren und 30 Minuten backen.`;
// Longer than the pipeline's 50-character threshold, but not a recipe.
const HASHTAGS = "So lecker, müsst ihr probieren! #backen #kuchen #foodtok #rezeptideen #dessert";
const SONG = "I started to cry but then remembered I can buy myself flowers, write my name in the sand";

interface Post {
  description?: string;
  comments?: { text: string; author: string; author_is_uploader?: boolean }[];
  subtitles?: string;
  /** What Whisper hears in the video. */
  spoken?: string;
  /** Text shown in the video, by second. */
  overlays?: { at: number; text: string }[];
  duration?: number;
  /** Text that is part of the images; a post with images has no video. */
  images?: string[];
  /** HTML served for the public web page. */
  html?: string;
}

const world = vi.hoisted(() => ({
  post: {} as any,
  images: new Map<string, string>(),
  save: undefined as any,
  visionError: undefined as Error | undefined,
}));

// --- yt-dlp / ffmpeg ---------------------------------------------------------

// Checked against `yt-dlp --help` (2026.07.04). Verify there before extending.
const YTDLP_FLAGS = new Set([
  "--write-info-json", "--write-thumbnail", "--write-comments", "--write-description",
  "--restrict-filenames", "--no-playlist", "--yes-playlist", "--dump-json", "--no-download",
  "--write-subs", "--write-auto-subs", "--skip-download", "-x", "--ignore-no-formats-error",
  "--no-update", "--dump-single-json",
]);
const YTDLP_WITH_VALUE = new Set([
  "-o", "-f", "--format", "--geo-bypass-country", "--proxy", "--cookies", "--sub-lang", "--sub-langs",
  "--sub-format", "--audio-format", "--extractor-args", "--impersonate", "--merge-output-format",
]);

function fakeYtDlp(args: string[]): string {
  const post = world.post as Post;
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    if (YTDLP_WITH_VALUE.has(args[i])) values[args[i]] = args[++i];
    else if (YTDLP_FLAGS.has(args[i])) flags.add(args[i]);
    else throw new Error(`yt-dlp: error: no such option: ${args[i]}`);
  }
  const url = args[i + 1];
  if (post.images && !flags.has("--ignore-no-formats-error")) {
    throw new Error("ERROR: [Instagram] No video formats found!");
  }

  const imageUrls = (post.images ?? []).map((_, n) => `https://cdn.example/slide-${n}.jpg`);
  const givesComments = /instagram|youtube/.test(url) && flags.has("--write-comments");
  const info: Record<string, unknown> = {
    title: "Video by testkueche",
    channel: "testkueche",
    description: post.description ?? "",
    duration: post.duration ?? 30,
    ...(imageUrls.length
      ? { _type: "playlist", entries: imageUrls.map((thumbnail) => ({ thumbnail })) }
      : { thumbnail: "https://cdn.example/cover.jpg" }),
    ...(givesComments ? { comments: post.comments ?? [] } : {}),
  };
  if (flags.has("--dump-json") || flags.has("--dump-single-json")) return JSON.stringify(info);

  const template = values["-o"];
  const fileFor = (ext: string) =>
    template.includes("%(ext)s") ? template.replace("%(ext)s", ext) : `${template}.${ext}`;
  if (flags.has("--write-info-json")) writeFileSync(fileFor("info.json"), JSON.stringify(info));
  if (flags.has("--write-subs") && post.subtitles) {
    writeFileSync(fileFor("de.vtt"), `WEBVTT\n\n00:00:01.000 --> 00:00:09.000\n${post.subtitles}\n`);
  }
  if (!flags.has("--skip-download") && !flags.has("--no-download") && !post.images) {
    writeFileSync(template.replace("%(ext)s", flags.has("-x") ? "m4a" : "mp4"), JSON.stringify(post));
  }
  return "";
}

/** Supports `fps=N`, `fps=N/M` and `tile=CxR`, plus `-frames:v`. */
function fakeFfmpeg(args: string[]): string {
  if (args.includes("-version")) return "ffmpeg version test";
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  const video = JSON.parse(readFileSync(after("-i"), "utf-8")) as Post;
  if (args.includes("-vn")) {
    writeFileSync(args[args.length - 1], JSON.stringify(video));
    return "";
  }
  const [, num, den = "1"] = after("-vf").match(/fps=([\d.]+)(?:\/([\d.]+))?/)!;
  const secondsPerFrame = Number(den) / Number(num);
  const limit = args.includes("-frames:v") ? Number(after("-frames:v")) : Infinity;
  const [, columns = "1", rows = "1"] = after("-vf").match(/tile=(\d+)x(\d+)/) ?? [];
  const perFile = Number(columns) * Number(rows);
  for (let n = 0; n < limit && n * perFile * secondsPerFrame < (video.duration ?? 30); n++) {
    const times = Array.from({ length: perFile }, (_, k) => (n * perFile + k) * secondsPerFrame);
    // Every overlay stays on screen for two seconds.
    const visible = (video.overlays ?? []).filter((o) => times.some((t) => t >= o.at && t < o.at + 2));
    const file = args[args.length - 1].replace(/%0(\d)d/, (_, width) => String(n + 1).padStart(Number(width), "0"));
    writeFileSync(file, visible.map((o) => o.text).join("\n"));
  }
  return "";
}

vi.mock("node:child_process", () => ({
  execFile: (command: string, args: string[], _options: unknown, callback: Function) => {
    try {
      const stdout = command === "ffmpeg" ? fakeFfmpeg(args) : fakeYtDlp(args);
      callback(null, { stdout, stderr: "" });
    } catch (error) {
      const stderr = (error as Error).message;
      callback(Object.assign(new Error(`Command failed: ${command}\n${stderr}`), { stderr }));
    }
  },
}));

// --- web pages ---------------------------------------------------------------

vi.mock("../../src/utils/safe-fetch.js", async (importActual) => ({
  ...(await importActual<object>()),
  safeFetch: async () =>
    world.post.html
      ? new Response(world.post.html, { status: 200 })
      : new Response("", { status: 404 }),
}));

// --- Groq --------------------------------------------------------------------

function readImage(url: string): string {
  if (url.startsWith("data:")) return Buffer.from(url.split(",")[1], "base64").toString("utf-8");
  if (/^https?:/.test(url)) return world.images.get(url) ?? "";
  throw new Error(`400 invalid image url: ${url}`);
}

vi.mock("openai", () => ({
  default: class {
    audio = {
      transcriptions: {
        create: async ({ file }: { file: AsyncIterable<Buffer> }) => {
          const chunks: Buffer[] = [];
          for await (const chunk of file) chunks.push(chunk);
          return { text: (JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Post).spoken ?? "" };
        },
      },
    };
    chat = {
      completions: {
        create: async (request: any) => {
          const parts = request.messages
            .filter((m: any) => m.role === "user")
            .flatMap((m: any) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content));
          const images = parts.filter((p: any) => p.type === "image_url");
          if (images.length && world.visionError) throw world.visionError;
          if (images.length > 3) {
            throw new Error(`400 too many images: ${images.length}`);
          }
          const seen = [
            ...parts.filter((p: any) => p.type === "text").map((p: any) => p.text),
            ...images.map((p: any) => readImage(p.image_url.url)),
          ].join("\n");
          if (!request.response_format) {
            const ocr = images.map((p: any) => readImage(p.image_url.url)).filter(Boolean).join("\n");
            return { choices: [{ message: { content: ocr } }] };
          }
          const ingredients = [...new Set(seen.match(/\d+ (?:g|ml|EL) [A-ZÄÖÜ][a-zäöüß]+/g) ?? [])];
          const recipe = {
            name: ingredients.length ? "Nusskuchen" : "Unbekanntes Rezept",
            duration: "mittel", tags: [], emoji: "🍰", calories: 400, servings: "4 Portionen",
            ingredients, steps: ingredients.length ? ["Alles verrühren und backen."] : [],
          };
          return { choices: [{ message: { content: JSON.stringify(recipe) } }] };
        },
      },
    };
  },
}));

world.save = vi.fn(async () => 1);
vi.mock("../../src/db-react.js", () => ({
  saveRecipeToReactDb: (...args: unknown[]) => world.save(...args),
}));

const { processURL } = await import("../../src/pipeline.js");

// --- helpers -----------------------------------------------------------------

const URLS = {
  tiktok: "https://www.tiktok.com/@testkueche/video/7000000000000000001",
  instagram: "https://www.instagram.com/reel/TESTreel001/",
  instagramPost: "https://www.instagram.com/p/TESTpost001/",
  facebook: "https://www.facebook.com/testkueche/videos/1000000000000001/",
  facebookPost: "https://www.facebook.com/testkueche/posts/1000000000000002",
  youtube: "https://www.youtube.com/watch?v=TESTvideo01",
  chefkoch: "https://www.chefkoch.de/rezepte/1000000000001/Nusskuchen.html",
  web: "https://rezepte.example/nusskuchen",
} as const;

async function importPost(source: keyof typeof URLS, post: Post) {
  world.post = post;
  post.images?.forEach((text, n) => world.images.set(`https://cdn.example/slide-${n}.jpg`, text));
  const result = await processURL(URLS[source], () => {}, { userId: "00000000-0000-0000-0000-000000000001" });
  const saved = world.save.mock.calls[0]?.[0] as RecipeData | undefined;
  return { result, saved };
}

function expectRecipe({ result, saved }: Awaited<ReturnType<typeof importPost>>) {
  expect(result.error).toBeUndefined();
  expect([...(saved?.ingredients ?? [])].sort()).toEqual([...RECIPE].sort());
  expect(saved?.steps.length).toBeGreaterThan(0);
}

function expectClearFailure({ result, saved }: Awaited<ReturnType<typeof importPost>>) {
  expect(saved).toBeUndefined();
  expect(result.success).toBe(false);
  expect(result.error).toMatch(/kein rezept|in den kommentaren/i);
}

const page = (description: string, image = "") =>
  `<html><head><meta property="og:description" content="${description}">` +
  `<meta property="og:image" content="${image}"></head><body></body></html>`;

beforeEach(() => {
  world.save.mockClear();
  world.images.clear();
  world.visionError = undefined;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// --- expectations ------------------------------------------------------------

describe("recipe in the description", () => {
  it("Instagram", async () => {
    expectRecipe(await importPost("instagram", { description: RECIPE_TEXT, spoken: SONG }));
  });
  it("Facebook", async () => {
    expectRecipe(await importPost("facebook", { description: RECIPE_TEXT, spoken: SONG }));
  });
  it("YouTube without subtitles", async () => {
    expectRecipe(await importPost("youtube", { description: RECIPE_TEXT, spoken: SONG }));
  });
  it("TikTok", async () => {
    expectRecipe(await importPost("tiktok", { description: RECIPE_TEXT, spoken: SONG }));
  });
  it("YouTube with subtitles that only contain small talk", async () => {
    expectRecipe(await importPost("youtube", {
      description: RECIPE_TEXT,
      subtitles: "Hallo und willkommen zurück in meiner Küche, die Mengen stehen wie immer unten.",
    }));
  });
});

describe("recipe in a comment", () => {
  const post: Post = {
    description: "Das Rezept findet ihr wie immer in den Kommentaren! #einfachkochen #backen",
    comments: [
      { text: "Wo ist das Rezept??", author: "fan" },
      { text: RECIPE_TEXT, author: "testkueche", author_is_uploader: true },
    ],
    spoken: SONG,
  };
  it("Instagram", async () => expectRecipe(await importPost("instagram", post)));
  it("YouTube", async () => expectRecipe(await importPost("youtube", post)));
  it("ignores comments by other people", async () => {
    const comments = [{ text: `Ich nehme lieber ${RECIPE_TEXT}`, author: "fan" }];
    expectClearFailure(await importPost("instagram", { ...post, comments }));
  });
  // yt-dlp cannot read comments here: say so instead of saving an empty recipe.
  it("Facebook: clear message, nothing saved", async () => {
    expectClearFailure(await importPost("facebook", post));
  });
  it("TikTok: clear message, nothing saved", async () => {
    expectClearFailure(await importPost("tiktok", post));
  });
});

describe("recipe spoken in the video", () => {
  const post: Post = { description: HASHTAGS, spoken: RECIPE_TEXT };
  it("YouTube via subtitles", async () => {
    expectRecipe(await importPost("youtube", { description: HASHTAGS, subtitles: RECIPE_TEXT }));
  });
  it("TikTok", async () => expectRecipe(await importPost("tiktok", post)));
  it("Instagram", async () => expectRecipe(await importPost("instagram", post)));
  it("Facebook", async () => expectRecipe(await importPost("facebook", post)));
  it("YouTube without subtitles", async () => expectRecipe(await importPost("youtube", post)));
});

describe("recipe shown as text in the video, audio is only music", () => {
  // Modelled on a real 33 s TikTok whose last overlay appears near second 27.
  const post: Post = {
    description: HASHTAGS,
    spoken: SONG,
    duration: 33,
    overlays: [{ at: 7, text: RECIPE[0] }, { at: 15, text: RECIPE[1] }, { at: 26, text: RECIPE[2] }],
  };
  it("TikTok, with a reminder to check the amounts", async () => {
    const imported = await importPost("tiktok", post);
    expectRecipe(imported);
    expect(imported.result.qualityWarnings?.join()).toMatch(/Mengen prüfen/);
  });
  it("TikTok: reports the limit instead of claiming there is no recipe", async () => {
    world.visionError = Object.assign(new Error("429 Rate limit reached"), { status: 429 });
    const { result, saved } = await importPost("tiktok", post);
    expect(saved).toBeUndefined();
    expect(result.error).toMatch(/limit/i);
  });
  knownBug("Instagram", async () => expectRecipe(await importPost("instagram", post)));
  knownBug("Facebook", async () => expectRecipe(await importPost("facebook", post)));
});

describe("recipe in an image", () => {
  const slides = ["Nusskuchen", `${RECIPE[0]}\n${RECIPE[1]}`, RECIPE[2]];
  it("Facebook photo without a caption", async () => {
    world.images.set("https://cdn.example/card.jpg", RECIPE_TEXT);
    expectRecipe(await importPost("facebookPost", { html: page("", "https://cdn.example/card.jpg") }));
  });
  it("Facebook photo with a hashtag caption", async () => {
    world.images.set("https://cdn.example/card.jpg", RECIPE_TEXT);
    expectRecipe(await importPost("facebookPost", { html: page(HASHTAGS, "https://cdn.example/card.jpg") }));
  });
  // Image posts end up in the web fallback, which only knows the first image.
  knownBug("Instagram carousel: all slides are read", async () => {
    expectRecipe(await importPost("instagramPost", {
      description: HASHTAGS, images: slides, html: page(HASHTAGS, "https://cdn.example/slide-0.jpg"),
    }));
  }, 15_000);
});

describe("recipe website with structured data", () => {
  // Chefkoch sends the servings as a number, which used to abort the import.
  it.each([
    ["chefkoch", 4, "4"], ["web", 4, "4"], ["web", ["6", "6 Portionen"], "6"], ["web", "8 Stück", "8 Stück"],
  ] as const)("%s with recipeYield %j", async (source, recipeYield, servings) => {
    const recipe = {
      "@context": "https://schema.org", "@type": "Recipe", name: "Nusskuchen", totalTime: "PT30M", recipeYield,
      recipeIngredient: RECIPE, recipeInstructions: ["Alles verrühren und 30 Minuten backen."],
      nutrition: { calories: "400 kcal" },
    };
    const imported = await importPost(source, {
      html: `<html><head><script type="application/ld+json">${JSON.stringify(recipe)}</script></head></html>`,
    });
    expectRecipe(imported);
    expect(imported.saved?.servings).toBe(servings);
  });
});

describe("post is only visible after login", () => {
  it("Facebook: says so when the page is an empty shell", async () => {
    const { result, saved } = await importPost("facebookPost", { html: "<title>Facebook</title>" });
    expect(saved).toBeUndefined();
    expect(result.error).toMatch(/Facebook zeigt .* nur nach Anmeldung/);
  });
});

describe("no recipe anywhere", () => {
  it.each(["instagram", "facebook", "youtube"] as const)("%s: clear message, nothing saved", async (source) => {
    expectClearFailure(await importPost(source, { description: HASHTAGS, spoken: SONG }));
  });
});

describe("Groq default models", () => {
  // https://console.groq.com/docs/deprecations
  const SHUT_DOWN = ["llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct"];
  afterEach(() => vi.unstubAllEnvs());
  it.each(["textModel", "visionModel"] as const)("%s has not been shut down", async (key) => {
    vi.stubEnv("GROQ_TEXT_MODEL", "");
    vi.stubEnv("GROQ_VISION_MODEL", "");
    vi.resetModules();
    const { config } = await import("../../src/config.js");
    expect(SHUT_DOWN).not.toContain(config.groq[key]);
  });
});
