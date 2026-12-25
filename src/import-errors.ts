import { SsrfBlockedError } from "./utils/safe-fetch.js";

export interface UserFriendlyError {
  message: string;
  /** "byok" makes the app offer the settings page; any other text is shown as is. */
  hint?: string;
}

const TEXT_OR_PHOTO_HINT =
  "Kopiere den Rezepttext und füge ihn als Freitext ein, oder importiere einen Screenshot als Foto.";
const REPORT_HINT = "Das liegt nicht an deinem Link. Bitte gib uns über „Problem melden“ Bescheid.";

/** An error whose message is already written for the user (German). */
export class ImportError extends Error {
  constructor(message: string, readonly hint?: string) {
    super(message);
    this.name = "ImportError";
  }
}

/** Platforms answer the same way for login-only and deleted posts, so name both. */
export function loginRequiredError(platform: string): ImportError {
  return new ImportError(
    `${platform} zeigt diesen Beitrag nur nach Anmeldung, oder er wurde gelöscht. Wir können nur öffentliche Beiträge importieren.`,
    "Kannst du den Beitrag selbst sehen? Dann mach Screenshots von Zutaten und Zubereitung (bis zu 5) " +
      "und importiere sie als Foto, oder kopiere den Text und füge ihn als Freitext ein.",
  );
}

/** A failed Groq call. Keeps status and code, so nobody has to guess from text. */
export class AiServiceError extends Error {
  readonly status?: number;
  readonly code?: string;
  constructor(cause: unknown, readonly usesOwnKey: boolean) {
    super(extractErrorMessage(cause) || "AI request failed", { cause });
    this.name = "AiServiceError";
    const { status, code } = (cause ?? {}) as { status?: unknown; code?: unknown };
    if (typeof status === "number") this.status = status;
    if (typeof code === "string") this.code = code;
  }
}

const RECIPE_IN_COMMENTS =
  /(rezept|zutaten|recipe)[^.!?\n]{0,60}(kommentar|comments?\b)|(kommentar|comments?\b)[^.!?\n]{0,60}(rezept|zutaten|recipe)/i;

export function noRecipeError(sourceText = ""): ImportError {
  if (RECIPE_IN_COMMENTS.test(sourceText)) {
    return new ImportError(
      "Das Rezept steht anscheinend in den Kommentaren. Die können wir hier nicht auslesen.",
      "Kopiere den Kommentar mit dem Rezept und füge ihn als Freitext ein.",
    );
  }
  return new ImportError("Kein Rezept gefunden: Wir konnten weder Zutaten noch Zubereitung erkennen.", TEXT_OR_PHOTO_HINT);
}

/** The model answers content without a recipe with an empty one. Never save that. */
export function assertRecipeFound(
  recipe: { ingredients?: unknown[]; steps?: unknown[] },
  sourceText?: string,
): void {
  if (!recipe.ingredients?.length && !recipe.steps?.length) throw noRecipeError(sourceText);
}

/**
 * Pulls a human-readable string out of an unknown thrown value. SDK/HTTP clients
 * often throw plain objects; `String(error)` would yield "[object Object]".
 */
export function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const obj = error as Record<string, any>;
    const candidates: unknown[] = [
      obj.message,
      obj.error?.message,
      obj.error,
      obj.response?.data?.error?.message,
      obj.response?.data?.message,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim()) return c;
    }
  }
  return "";
}

function describeAiError({ status, code, usesOwnKey, message }: AiServiceError): UserFriendlyError {
  if (status === 401 || status === 403) {
    return usesOwnKey
      ? { message: "Dein Groq API-Key wird nicht akzeptiert. Bitte prüfe ihn in den Einstellungen.", hint: "byok" }
      : { message: "Die Rezepterkennung ist gerade nicht verfügbar.", hint: REPORT_HINT };
  }
  if (status === 404 || code === "model_not_found") {
    return { message: "Die Rezepterkennung ist gerade nicht verfügbar.", hint: REPORT_HINT };
  }
  if (status === 413) {
    return { message: "Der Inhalt ist zu groß für die Rezepterkennung.", hint: TEXT_OR_PHOTO_HINT };
  }
  if (status === 429) {
    return {
      message: "Das Limit der Rezepterkennung ist gerade erreicht. Bitte warte einen Moment" +
        (usesOwnKey ? "." : " oder hinterlege einen eigenen API-Key."),
      hint: usesOwnKey ? undefined : "byok",
    };
  }
  if (status === 400 && !/json/i.test(`${code} ${message}`)) {
    return { message: "Die Rezepterkennung konnte diesen Inhalt nicht verarbeiten.", hint: TEXT_OR_PHOTO_HINT };
  }
  if (status === 400) {
    return { message: "Die Rezepterkennung hat keine brauchbare Antwort geliefert. Bitte versuche es noch einmal." };
  }
  return { message: "Die Rezepterkennung antwortet gerade nicht. Bitte versuche es in ein paar Minuten noch einmal." };
}

function describeYtDlpError(error: unknown): UserFriendlyError | null {
  const e = (error ?? {}) as { cmd?: string; path?: string; code?: unknown; killed?: boolean; stderr?: string };
  const message = extractErrorMessage(error);
  if (!/yt-dlp/.test(`${e.cmd ?? ""} ${e.path ?? ""} ${message}`)) return null;

  if (e.code === "ENOENT") {
    return { message: "Videos können gerade nicht abgerufen werden.", hint: REPORT_HINT };
  }

  const output = e.stderr || message;
  const platform = output.match(/ERROR: \[(TikTok|Instagram|Facebook|YouTube)/i)?.[1]
    ?? message.match(/(tiktok|instagram|facebook|youtube)\.com/i)?.[1];
  const name = { tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", youtube: "YouTube" }[
    platform?.toLowerCase() ?? ""
  ] ?? "Die Plattform";

  if (e.killed) {
    return { message: `${name} hat zu lange gebraucht. Bitte versuche es noch einmal.` };
  }

  // Only the error lines, without URLs and IDs: a video ID may contain "429".
  const reason = output
    .split("\n")
    .filter((line) => /error:/i.test(line))
    .join("\n")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\d{5,}/g, "")
    .replace(/;? ?please report this issue.*/gi, "");

  if (/no such option|usage:/i.test(reason)) {
    return { message: "Videos können gerade nicht abgerufen werden.", hint: REPORT_HINT };
  }
  if (/not a bot|ip address is blocked|HTTP Error 403|unexpected response/i.test(reason)) {
    return {
      message: `${name} blockiert den Abruf gerade. Versuche es später noch einmal.`,
      hint: TEXT_OR_PHOTO_HINT,
    };
  }
  if (/HTTP Error 429|too many requests/i.test(reason)) {
    return { message: `${name} begrenzt gerade die Abrufe. Bitte versuche es in ein paar Minuten noch einmal.` };
  }
  if (/\bprivate\b/i.test(reason)) {
    return { message: "Dieser Beitrag ist privat und kann nicht abgerufen werden.", hint: TEXT_OR_PHOTO_HINT };
  }
  // Facebook redirects login-only posts to /login.php, which yt-dlp cannot read.
  if (/Unsupported URL: \S*\/login/i.test(output) || /log.?in|sign in|cookies|registered users|empty media response/i.test(reason)) {
    const { message, hint } = loginRequiredError(name);
    return { message, hint };
  }
  if (/your (country|region|location)|geo/i.test(reason)) {
    return { message: "Dieses Video ist in unserer Region gesperrt.", hint: TEXT_OR_PHOTO_HINT };
  }
  if (/no video formats|no video in this post/i.test(reason)) {
    return {
      message: "In diesem Beitrag ist kein abrufbares Video. Beiträge nur mit Bildern können wir noch nicht auslesen.",
      hint: "Mach einen Screenshot vom Rezept und importiere ihn als Foto.",
    };
  }
  if (/unavailable|not available|no longer|removed|deleted|does not exist|HTTP Error 404/i.test(reason)) {
    return { message: "Dieser Beitrag wurde gelöscht oder ist nicht mehr verfügbar." };
  }
  return { message: `${name} konnte gerade nicht abgerufen werden.`, hint: TEXT_OR_PHOTO_HINT };
}

/** Turns anything thrown during an import into a German message for the user. */
export function toUserFriendlyError(error: unknown): UserFriendlyError {
  // SSRF guard: neutral message, never the target address or block reason.
  if (error instanceof SsrfBlockedError) return { message: "Diese Adresse kann nicht importiert werden." };
  if (error instanceof ImportError) return { message: error.message, hint: error.hint };
  if (error instanceof AiServiceError) return describeAiError(error);

  const ytDlp = describeYtDlpError(error);
  if (ytDlp) return ytDlp;

  const raw = extractErrorMessage(error).replace(/https?:\/\/\S+/g, "").trim();

  if (error instanceof Error && error.name === "ZodError") {
    return { message: "Das Rezept konnte nicht vollständig erkannt werden. Bitte versuche es noch einmal.", hint: TEXT_OR_PHOTO_HINT };
  }
  if (/^Ungültige URL/i.test(raw)) {
    return { message: "Das ist kein gültiger Link. Bitte kopiere die vollständige Adresse." };
  }
  if (/Pinterest liefert ohne Anmeldung/i.test(raw)) {
    return {
      message: "Pinterest gibt zu diesem Pin keine Daten heraus.",
      hint: "Öffne den Pin im Browser und importiere stattdessen die verlinkte Rezeptseite.",
    };
  }
  if (/^Cookidoo login|^CF scraper/i.test(raw)) {
    return {
      message: "Die Anmeldung bei Cookidoo hat nicht geklappt.",
      hint: "Prüfe deine Cookidoo-Zugangsdaten in den Einstellungen oder importiere das Rezept als Foto.",
    };
  }

  // Web pages. Checked before the generic AI texts: these are the site's codes.
  const http = Number(raw.match(/HTTP (\d{3})/)?.[1]);
  if (http === 404 || http === 410) {
    return { message: "Seite nicht gefunden (404). Bitte prüfe, ob der Link noch stimmt." };
  }
  if (http === 401 || http === 403 || /access denied|bot.?schutz|cloudflare/i.test(raw)) {
    return { message: "Diese Website erlaubt kein automatisches Abrufen.", hint: TEXT_OR_PHOTO_HINT };
  }
  if (http === 429) {
    return { message: "Diese Website begrenzt gerade die Abrufe. Bitte versuche es später noch einmal." };
  }
  if (http >= 500) {
    return { message: "Die Website hat gerade eine Störung. Bitte versuche es später noch einmal." };
  }

  // AI errors that arrive without a type (plain objects, strings).
  if (/\b429\b|rate.?limit|quota.?exceeded/i.test(raw)) {
    return { message: "Das Limit der Rezepterkennung ist gerade erreicht. Bitte warte einen Moment oder hinterlege einen eigenen API-Key.", hint: "byok" };
  }
  if (/\b401\b|unauthorized|invalid.?api.?key/i.test(raw)) {
    return { message: "Der Groq API-Key wird nicht akzeptiert. Bitte prüfe ihn in den Einstellungen.", hint: "byok" };
  }

  if (/timeout|timed out|aborted/i.test(raw)) {
    return { message: "Die Seite antwortet zu langsam. Bitte versuche es noch einmal." };
  }
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|network/i.test(raw)) {
    return { message: "Verbindungsfehler: Die Seite ist nicht erreichbar. Bitte prüfe den Link und versuche es noch einmal." };
  }

  // Never show raw technical text (commands, paths, English SDK messages).
  return {
    message: "Beim Import ist ein unerwarteter Fehler aufgetreten. Bitte versuche es noch einmal.",
    hint: TEXT_OR_PHOTO_HINT,
  };
}
