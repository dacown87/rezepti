import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as cheerio from "cheerio";
import type { ContentBundle } from "../types.js";
import { safeFetch } from "../utils/safe-fetch.js";
import { loginRequiredError } from "../import-errors.js";
import { fetchWithCobalt, downloadFirstCobaltMedia } from "./cobalt.js";

const execFileAsync = promisify(execFile);

const COOKIE_PATH = join(process.cwd(), "data", "facebook-cookies.txt");

function hasFacebookCookies(): boolean {
  return existsSync(COOKIE_PATH);
}

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

async function waitWithExponentialBackoff(
  retryCount: number,
  baseDelay: number = BASE_DELAY_MS
): Promise<void> {
  const delay = baseDelay * Math.pow(2, retryCount);
  await new Promise((resolve) => setTimeout(resolve, delay));
}

export function isFacebookVideoUrl(url: string): boolean {
  const videoPatterns = [
    /facebook\.com\/.*\/videos\//i,
    /facebook\.com\/video\.php/i,
    /facebook\.com\/watch\/?\?/i,
    /fb\.watch\//i,
    /facebook\.com\/reel\//i,
    /facebook\.com\/stories\//i,
    /facebook\.com\/share\/[rv]\//i, // shared reels (/share/r/) and videos (/share/v/)
  ];
  return videoPatterns.some((pattern) => pattern.test(url));
}

export function detectReel(url: string): boolean {
  return /facebook\.com\/reels?\//i.test(url);
}

export function extractHashtags(text: string): string[] {
  const hashtagRegex = /#[a-zA-Z0-9_À-ÿ]+/g;
  const matches = text.match(hashtagRegex) || [];
  return [...new Set(matches)];
}

export interface OpenGraphMetadata {
  title: string | null;
  description: string | null;
  image: string | null;
  video: string | null;
  videoSecureUrl: string | null;
  videoType: string | null;
}

export function extractOpenGraphMetadata(html: string): OpenGraphMetadata {
  const $ = cheerio.load(html);
  
  return {
    title: $('meta[property="og:title"]').first().attr("content") || null,
    description: $('meta[property="og:description"]').first().attr("content") || null,
    image: $('meta[property="og:image"]').first().attr("content") || null,
    video: $('meta[property="og:video"]').first().attr("content") || null,
    videoSecureUrl: $('meta[property="og:video:secure_url"]').first().attr("content") || null,
    videoType: $('meta[property="og:video:type"]').first().attr("content") || null,
  };
}

async function downloadWithYtDlp(
  url: string,
  tempDir: string,
  outTemplate: string,
  useCookies: boolean = false
): Promise<string[]> {
  const args = [
    "--write-info-json",
    "--write-thumbnail",
    "--write-description",
    "--restrict-filenames",
    "-o", outTemplate,
  ];

  if (useCookies && existsSync(COOKIE_PATH)) {
    args.push("--cookies", COOKIE_PATH);
  }

  args.push("--", url);

  await execFileAsync("yt-dlp", args, { timeout: 120_000 });

  return readdir(tempDir);
}

async function fetchFacebookVideo(
  url: string,
  tempDir: string
): Promise<ContentBundle> {
  const outTemplate = join(tempDir, "fb.%(ext)s");
  const useCookies = hasFacebookCookies();
  let lastError: Error | undefined;
  let imageUrls: string[] = [];
  let audioPath: string | undefined;
  let title = "";
  let description = "";

  for (let retryCount = 0; retryCount < MAX_RETRIES; retryCount++) {
    try {
      const files = await downloadWithYtDlp(url, tempDir, outTemplate, useCookies);

      const infoFile = files.find((f) => f.endsWith(".info.json"));
      if (infoFile) {
        try {
          const info = JSON.parse(
            await readFile(join(tempDir, infoFile), "utf-8")
          );
          title = info.title || info.fulltitle || "";
          description = info.description || info.title || "";

          if (info.thumbnail) {
            imageUrls.push(info.thumbnail);
          }
          if (info.thumbnails) {
            for (const t of info.thumbnails) {
              if (t.url) imageUrls.push(t.url);
            }
          }
        } catch {
          // ignore parse errors
        }
      }

      const downloadedFiles = await readdir(tempDir);
      const imageFiles = downloadedFiles.filter(
        (f) => /\.(jpg|jpeg|png|webp)$/i.test(f) && !f.includes(".info.json")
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

      break;
    } catch (error: any) {
      lastError = error;
      const errorMsg = (error.message || "") + " " + (error.stderr || "");

      // Retrying does not help here; toUserFriendlyError explains the cause.
      if (
        error.code === "ENOENT" ||
        /login.?required|private|deleted|unavailable|HTTP Error 403|No video formats found/i.test(error.stderr || "")
      ) {
        throw error;
      }

      if (errorMsg.includes("Rate limit") || errorMsg.includes("429")) {
        if (retryCount < MAX_RETRIES - 1) {
          console.log(
            `Rate limit hit, retrying in ${BASE_DELAY_MS * Math.pow(2, retryCount)}ms...`
          );
          await waitWithExponentialBackoff(retryCount);
          continue;
        }
      }

      if (retryCount < MAX_RETRIES - 1) {
        await waitWithExponentialBackoff(retryCount);
        continue;
      }
    }
  }

  if (lastError && !title && !description) {
    throw lastError;
  }

  return {
    url,
    type: "facebook",
    title,
    description,
    textContent: description,
    imageUrls: [...new Set(imageUrls)].slice(0, 5),
    audioPath,
    schemaRecipe: null,
  };
}

async function fetchFacebookOGFallback(url: string): Promise<ContentBundle> {
  const response = await safeFetch(
    url,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        // Without these Facebook answers every request with HTTP 400.
        "Accept": "text/html,application/xhtml+xml",
        "Sec-Fetch-Mode": "navigate",
      },
    },
    { maxBytes: 3 * 1024 * 1024 },
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} beim Abrufen von ${url}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const title =
    $('meta[property="og:title"]').attr("content") ||
    $("title").text().trim() ||
    "";
  const description =
    $('meta[property="og:description"]').attr("content") || "";
  const imageUrl = $('meta[property="og:image"]').attr("content") || "";

  // A login-only post comes back as an empty shell with status 200.
  const hasPreview = $('meta[property="og:title"]').length > 0 || description || imageUrl;
  if (!hasPreview) throw loginRequiredError("Facebook");

  return {
    url,
    type: "facebook",
    title,
    description,
    textContent: description,
    imageUrls: imageUrl ? [imageUrl] : [],
    audioPath: undefined,
    schemaRecipe: null,
  };
}

/**
 * Fetch Facebook content — video download via yt-dlp, or OG metadata fallback.
 */
export async function fetchFacebook(
  url: string,
  tempDir: string
): Promise<ContentBundle> {
  console.log("⚠️ Facebook ToS: Automatisiertes Scraping ist verboten. Video-Download nur für öffentliche Inhalte.");

  if (!isFacebookVideoUrl(url)) {
    return fetchFacebookOGFallback(url);
  }

  try {
    return await fetchFacebookVideo(url, tempDir);
  } catch (error) {
    console.log(`[facebook] yt-dlp failed, trying Cobalt: ${error}`);

    const cobaltResult = await fetchWithCobalt(url);
    if (cobaltResult) {
      const [cobaltAudioPath, ogResult] = await Promise.all([
        downloadFirstCobaltMedia(cobaltResult, tempDir, "cobalt-fb"),
        fetchFacebookOGFallback(url).catch(() => null),
      ]);
      if (ogResult) {
        return {
          ...ogResult,
          imageUrls: [...new Set([...cobaltResult.imageUrls, ...ogResult.imageUrls])].slice(0, 5),
          audioPath: cobaltAudioPath,
        };
      }
      return {
        url,
        type: "facebook",
        title: "",
        description: "",
        textContent: "",
        imageUrls: cobaltResult.imageUrls.slice(0, 5),
        audioPath: cobaltAudioPath,
        schemaRecipe: null,
      };
    }

    console.log("[facebook] Cobalt failed, trying OG fallback");
    try {
      return await fetchFacebookOGFallback(url);
    } catch {
      throw error;
    }
  }
}
