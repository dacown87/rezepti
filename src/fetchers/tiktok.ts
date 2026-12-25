import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ContentBundle } from "../types.js";
import { config } from "../config.js";
import { fetchWithCobalt, downloadFirstCobaltMedia } from "./cobalt.js";
import { extractVisibleTextFromImages } from "../processors/llm.js";

const execFileAsync = promisify(execFile);

// Groq bills every image at a flat ~2,000 tokens and the free tier allows only
// 7,000 vision tokens per minute, so frames are tiled into contact sheets.
// Measured: 3x3 keeps amounts readable, 4x4 makes the model misread them.
const SHEET_COLUMNS = 3;
const FRAMES_PER_SHEET = SHEET_COLUMNS * SHEET_COLUMNS;

const TIKTOK_REGIONS = ["de", "us", "fr", "uk", "ca", "au"];

export function extractHashtags(text: string): string[] {
  const matches = text.match(/#[\w\u00C0-\u024F]+/g);
  return matches ? [...new Set(matches)] : [];
}

interface TikTokComment {
  text?: string;
  body?: string;
  like_count?: number;
  likes?: number;
}

export function prioritizeComments(comments: TikTokComment[]): string[] {
  const recipeKeywords = ["zutat", "rezept", "zutaten", "schritt", "tipp", "tipps", "ingredient", "recipe", "step", "tip"];
  const prioritized: { text: string; score: number }[] = [];

  for (const comment of comments) {
    const text = comment.text || comment.body || "";
    const likes = comment.like_count || comment.likes || 0;

    const hasRecipeKeyword = recipeKeywords.some(kw => text.toLowerCase().includes(kw));
    const score = hasRecipeKeyword ? likes + 1000 : likes;

    if (text.trim()) {
      prioritized.push({ text, score });
    }
  }

  prioritized.sort((a, b) => b.score - a.score);
  return prioritized.slice(0, 10).map(p => p.text);
}

async function fetchTikTokWithRegion(
  url: string,
  tempDir: string,
  region?: string,
  proxyUrl?: string
): Promise<{ files: string[]; region?: string }> {
  const outTemplate = join(tempDir, "tiktok.%(ext)s");
  const args = [
    "--write-info-json",
    "--write-thumbnail",
    "--write-comments",
    "--restrict-filenames",
    "-o", outTemplate,
  ];

  if (region) {
    args.push("--geo-bypass-country", region);
  }

  if (proxyUrl) {
    args.push("--proxy", proxyUrl);
  }

  args.push("--", url);

  await execFileAsync("yt-dlp", args, { timeout: 120_000 });

  const files = await readdir(tempDir);
  return { files, region };
}

export async function fetchTikTok(
  url: string,
  tempDir: string,
  options: { apiKey?: string } = {}
): Promise<ContentBundle> {
  let title = "";
  let description = "";
  let imageUrls: string[] = [];
  let audioPath: string | undefined;
  let comments: string[] = [];
  let durationSeconds: number | undefined;

  const proxyUrl = config.tiktok.proxyUrl || undefined;

  let lastError: Error | undefined;
  for (const region of TIKTOK_REGIONS) {
    try {
      const { files } = await fetchTikTokWithRegion(url, tempDir, region, proxyUrl);

      const infoFile = files.find((f) => f.endsWith(".info.json"));
      if (infoFile) {
        try {
          const info = JSON.parse(
            await readFile(join(tempDir, infoFile), "utf-8")
          );
          title = info.title || info.fulltitle || "";
          durationSeconds = info.duration;
          description = info.description || "";

          if (info.thumbnail) {
            imageUrls.push(info.thumbnail);
          }
          if (info.thumbnails) {
            for (const t of info.thumbnails) {
              if (t.url) imageUrls.push(t.url);
            }
          }

          if (info.comments) {
            comments = prioritizeComments(info.comments);
          }
        } catch {
          // ignore parse errors
        }
      }

      break;
    } catch (error: any) {
      lastError = error;
      // Another region does not help here; toUserFriendlyError explains the cause.
      if (error.code === "ENOENT" || /\b(private|deleted)\b|HTTP Error 403/i.test(error.stderr || "")) {
        throw error;
      }
      continue;
    }
  }

  if (!title && lastError) {
    try {
      const { files } = await fetchTikTokWithRegion(url, tempDir, undefined, proxyUrl);
      const infoFile = files.find((f) => f.endsWith(".info.json"));
      if (infoFile) {
        const info = JSON.parse(await readFile(join(tempDir, infoFile), "utf-8"));
        title = info.title || info.fulltitle || "";
        durationSeconds = info.duration;
        description = info.description || "";
        if (info.thumbnail) imageUrls.push(info.thumbnail);
        if (info.thumbnails) {
          for (const t of info.thumbnails) {
            if (t.url) imageUrls.push(t.url);
          }
        }
        if (info.comments) {
          comments = prioritizeComments(info.comments);
        }
      }
    } catch {
      // ignore
    }
  }

  // Cobalt fallback: when yt-dlp produced no usable media, try the Cobalt API
  if (!audioPath && imageUrls.length === 0) {
    console.log("[tiktok] yt-dlp produced nothing, trying Cobalt");
    const cobaltResult = await fetchWithCobalt(url);
    if (cobaltResult) {
      if (cobaltResult.mediaUrls.length > 0) {
        audioPath = await downloadFirstCobaltMedia(cobaltResult, tempDir, "cobalt-tiktok");
      }
      imageUrls = cobaltResult.imageUrls;
    }
  }

  const downloadedFiles = await readdir(tempDir);

  const imageFiles = downloadedFiles.filter((f) =>
    /\.(jpg|jpeg|png|webp)$/i.test(f) && !f.includes(".info.json")
  );
  for (const img of imageFiles) {
    imageUrls.push(join(tempDir, img));
  }

  const mediaFile = downloadedFiles.find((f) =>
    /\.(mp4|m4a|webm|mp3)$/i.test(f)
  );
  if (mediaFile) {
    audioPath = join(tempDir, mediaFile);
  }

  if (lastError && !title && !audioPath && imageUrls.length === 0) {
    throw lastError;
  }

  let videoOcrText = "";
  let analysisError: unknown;
  if (audioPath && config.tiktok.ocrEnabled) {
    videoOcrText = await extractTextFromVideoFrames(audioPath, tempDir, {
      ...options,
      durationSeconds,
      onError: (error) => { analysisError = error; },
    });
  }

  const combinedText = [
    description,
    ...comments,
    videoOcrText,
  ].filter(Boolean).join("\n\n");

  return {
    url,
    type: "tiktok",
    title,
    description: combinedText,
    textContent: combinedText,
    imageUrls: [...new Set(imageUrls)].slice(0, 10),
    audioPath,
    schemaRecipe: null,
    hasVideoText: videoOcrText.length > 0,
    analysisError,
  };
}

async function isFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export async function extractTextFromVideoFrames(
  videoPath: string,
  tempDir: string,
  options: { apiKey?: string; durationSeconds?: number; onError?: (error: unknown) => void } = {}
): Promise<string> {
  if (!config.tiktok.ocrEnabled) return "";

  if (!await isFfmpegAvailable()) {
    console.log("[tiktok-ocr] ffmpeg nicht gefunden — OCR übersprungen");
    return "";
  }

  try {
    // Spread the frames over the whole video, at most one per second. Otherwise
    // everything after the first `maxOcrFrames` seconds would be missed.
    const { maxOcrFrames } = config.tiktok;
    const seconds = Math.max(Math.ceil(options.durationSeconds ?? 0), maxOcrFrames);
    const sheetCount = Math.ceil(maxOcrFrames / FRAMES_PER_SHEET);
    const framePattern = join(tempDir, "tiktok-frame-%04d.jpg");
    await execFileAsync("ffmpeg", [
      "-i", videoPath,
      "-vf", `fps=${maxOcrFrames}/${seconds},scale=360:-2,tile=${SHEET_COLUMNS}x${SHEET_COLUMNS}`,
      "-q:v", "2",
      "-frames:v", String(sheetCount),
      framePattern,
    ], { timeout: 120_000 });

    const files = await readdir(tempDir);
    const frameFiles = files
      .filter((f) => f.startsWith("tiktok-frame-") && /\.(jpg|jpeg)$/i.test(f))
      .sort()
      .slice(0, sheetCount);

    if (frameFiles.length === 0) return "";

    const imageUrls: string[] = [];
    for (const frameFile of frameFiles) {
      const frameData = await readFile(join(tempDir, frameFile));
      imageUrls.push(`data:image/jpeg;base64,${frameData.toString("base64")}`);
    }

    try {
      return await extractVisibleTextFromImages(imageUrls, { apiKey: options.apiKey });
    } catch (error) {
      console.warn("[tiktok-ocr] LLM-Aufruf fehlgeschlagen:", error instanceof Error ? error.message : "unknown");
      options.onError?.(error);
    }

    return "";
  } catch {
    return "";
  }
}
