import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import OpenAI from "openai";
import { config } from "../config.js";
import { AiServiceError } from "../import-errors.js";

const execFileAsync = promisify(execFile);

export interface WhisperOptions {
  apiKey?: string;
}

function createGroqClient(apiKey?: string): OpenAI {
  return new OpenAI({
    apiKey: apiKey || config.groq.apiKey,
    baseURL: config.groq.baseUrl,
  });
}

/**
 * Reduce a video to a small mono audio track; whole videos exceed the upload
 * limit. Returns null when there is no audio track. Without ffmpeg the original
 * file is used.
 */
async function extractAudioTrack(mediaPath: string, tempDir: string): Promise<string | null> {
  const audioPath = join(tempDir, "whisper-input.mp3");
  try {
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y",
      "-i", mediaPath,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      audioPath,
    ], { timeout: 120_000 });
    return audioPath;
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return mediaPath;
    console.warn("[whisper] no usable audio track:", (error as { stderr?: string }).stderr?.slice(0, 200));
    return null;
  }
}

/**
 * Transcribe audio file using Groq Whisper API.
 * Returns the transcribed text.
 */
export async function transcribeAudio(
  audioPath: string,
  tempDir: string,
  options: WhisperOptions = {}
): Promise<string> {
  const inputPath = await extractAudioTrack(audioPath, tempDir);
  if (!inputPath) return "";

  const groq = createGroqClient(options.apiKey);
  try {
    const response = await groq.audio.transcriptions.create({
      file:  createReadStream(inputPath) as unknown as File,
      model: config.groq.whisperModel,
    });
    return response.text.trim();
  } catch (error) {
    throw new AiServiceError(error, Boolean(options.apiKey));
  }
}
