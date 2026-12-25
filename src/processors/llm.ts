import OpenAI from "openai";
import { config } from "../config.js";
import { AiServiceError } from "../import-errors.js";
import { RecipeDataSchema, type RecipeData } from "../types.js";

export interface LlmOptions {
  apiKey?: string;
}

function createGroqClient(apiKey?: string): OpenAI {
  return new OpenAI({
    apiKey: apiKey || config.groq.apiKey,
    baseURL: config.groq.baseUrl,
  });
}

// Groq's vision model accepts at most three images per request.
const MAX_IMAGES_PER_REQUEST = 3;

/**
 * Reasoning tokens count against max_tokens, so keep them small. Only sent to
 * models that know the parameter; overrides (e.g. Ollama) stay untouched.
 */
function reasoningParams(model: string): { reasoning_effort?: "low" | "none" } {
  if (model.startsWith("openai/gpt-oss-")) return { reasoning_effort: "low" };
  if (model.startsWith("qwen/qwen3.8-")) return { reasoning_effort: "none" };
  return {};
}

async function createCompletion(
  request: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
  options: LlmOptions,
): Promise<string> {
  try {
    const response = await createGroqClient(options.apiKey).chat.completions.create({
      ...request,
      ...reasoningParams(request.model),
    });
    return response.choices[0].message.content ?? "";
  } catch (error) {
    throw new AiServiceError(error, Boolean(options.apiKey));
  }
}

const SYSTEM_PROMPT = `Du bist ein Rezept-Extraktor. Deine Aufgabe:

1. Extrahiere das Rezept aus dem gegebenen Text/Inhalt.
2. Übersetze ALLES ins Deutsche (Rezeptname, Zutaten, Schritte).
3. Konvertiere alle Mengenangaben in metrische Einheiten:
   - cups → ml (1 cup = 240ml)
   - oz → g (1 oz = 28g)
   - lbs → g (1 lb = 454g)
   - tbsp → EL, tsp → TL
   - Fahrenheit → Celsius
   - inches → cm
4. Schätze die Kalorien pro Portion (kcal).
5. Wähle passende deutsche Tags (z.B. Pasta, Vegan, Asiatisch, Schnell, Dessert).
6. Wähle ein passendes Emoji für das Rezept.
7. Bestimme die Zubereitungsdauer: "kurz" (<20min), "mittel" (20-60min), "lang" (>60min).

8. Falls das Rezept klar erkennbare Abschnitte hat (z.B. "Für den Teig", "Für die Soße", "Für die Füllung"):
   Verwende STATTDESSEN "ingredientGroups" und lasse "ingredients" weg.
   Bei nur einer Gruppe oder unklarer Aufteilung: immer "ingredients" verwenden.

9. Erfinde nichts: Steht im Inhalt kein Rezept (z.B. nur Werbetext, Hashtags, Liedtext oder das Foto
   eines fertigen Gerichts), gib leere Listen für "ingredients" und "steps" zurück. Rate keine Mengen.

Antworte NUR mit folgendem JSON-Format, exakt diese Feldnamen:
{
  "name": "Rezeptname auf Deutsch",
  "duration": "kurz" | "mittel" | "lang",
  "tags": ["Tag1", "Tag2"],
  "emoji": "🍕",
  "calories": 450,
  "servings": "4 Portionen",
  "imageUrl": "",
  "ingredients": ["200g Mehl", "2 Eier"],
  "steps": ["Schritt 1", "Schritt 2"]
}

Bei gruppierten Zutaten stattdessen:
{
  "name": "Rezeptname",
  "duration": "mittel",
  "tags": ["Kuchen"],
  "emoji": "🎂",
  "calories": 350,
  "servings": "12 Stücke",
  "imageUrl": "",
  "ingredientGroups": [
    { "heading": "Für den Teig", "items": ["200g Mehl", "100g Butter"] },
    { "heading": "Für die Glasur", "items": ["150g Puderzucker", "2 EL Zitronensaft"] }
  ],
  "steps": ["Schritt 1", "Schritt 2"]
}`;

function normalizeGroupsToIngredients(raw: Record<string, unknown>): void {
  const groups = raw.ingredientGroups as Array<{ heading: string; items: string[] }> | undefined;
  if (groups?.length && !raw.ingredients) {
    raw.ingredients = groups.flatMap(g => g.items);
  }
}

async function chatJSON(
  messages: OpenAI.Chat.ChatCompletionMessageParam[],
  model: string,
  options: LlmOptions = {}
): Promise<unknown> {
  const content = await createCompletion({
    model,
    messages,
    response_format: { type: "json_object" },
    temperature: 0.3,
    max_tokens: 4096,
  }, options);
  try {
    return JSON.parse(content || "{}");
  } catch {
    throw new AiServiceError({ status: 400, code: "invalid_json", message: "Model returned invalid JSON" }, Boolean(options.apiKey));
  }
}

async function chatText(
  messages: OpenAI.Chat.ChatCompletionMessageParam[],
  model: string,
  options: LlmOptions = {}
): Promise<string> {
  const content = await createCompletion({
    model,
    messages,
    temperature: 0,
    max_tokens: 2048,
  }, options);
  return content.trim();
}

export async function extractVisibleTextFromImages(
  imageUrls: string[],
  options: LlmOptions = {}
): Promise<string> {
  if (imageUrls.length === 0) return "";

  if (imageUrls.length > MAX_IMAGES_PER_REQUEST) {
    const batches: string[][] = [];
    for (let i = 0; i < imageUrls.length; i += MAX_IMAGES_PER_REQUEST) {
      batches.push(imageUrls.slice(i, i + MAX_IMAGES_PER_REQUEST));
    }
    const results = await Promise.allSettled(batches.map((batch) => extractVisibleTextFromImages(batch, options)));
    const texts = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    // One lost batch is tolerable, losing all of them is an error.
    if (texts.length === 0) throw (results[0] as PromiseRejectedResult).reason;
    return texts.filter(Boolean).join("\n");
  }

  const imageParts: OpenAI.Chat.ChatCompletionContentPart[] = imageUrls.map((url) => ({
    type: "image_url" as const,
    image_url: { url },
  }));

  const prompt: OpenAI.Chat.ChatCompletionContentPart = {
    type: "text",
    text:
      "Lies den sichtbaren Text aus diesen Bildern ab. " +
      "Zeigt ein Bild mehrere Videobilder als Raster, lies sie zeilenweise von links nach rechts. " +
      "Übernimm Mengen und Einheiten genau so, wie sie dort stehen. " +
      "Gib nur den erkannten Text zurück, ohne JSON, ohne Rezeptstruktur und ohne Erklärungen. " +
      "Wenn kein lesbarer Text sichtbar ist, antworte mit einem leeren String.",
  };

  return chatText([
    {
      role: "system",
      content:
        "Du bist ein OCR-Assistent. Du extrahierst ausschließlich sichtbaren Text aus Bildern und gibst Plaintext zurück.",
    },
    { role: "user", content: [...imageParts, prompt] },
  ], config.groq.visionModel, options);
}

export async function extractRecipeFromText(
  text: string,
  existingImageUrl?: string,
  options: LlmOptions = {}
): Promise<RecipeData> {
  const raw = await chatJSON([
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `Extrahiere das Rezept aus folgendem Inhalt:\n\n${text.slice(0, 8000)}`,
    },
  ], config.groq.textModel, options) as Record<string, unknown>;

  if (!raw.imageUrl && existingImageUrl) {
    raw.imageUrl = existingImageUrl;
  }
  normalizeGroupsToIngredients(raw);
  return RecipeDataSchema.parse(raw);
}

export async function extractRecipeFromImage(
  imageUrl: string,
  additionalText?: string,
  options: LlmOptions = {}
): Promise<RecipeData> {
  const userContent: OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "image_url",
      image_url: { url: imageUrl },
    },
    {
      type: "text",
      text: additionalText
        ? `Extrahiere das Rezept aus diesem Bild. Zusätzlicher Kontext:\n${additionalText}`
        : "Extrahiere das Rezept aus diesem Bild.",
    },
  ];

  const raw = await chatJSON([
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ], config.groq.visionModel, options) as Record<string, unknown>;

  // Don't use the input photo as recipe image — it's a recipe card/screenshot, not a dish photo
  if (!raw.imageUrl && !imageUrl.startsWith("data:")) {
    raw.imageUrl = imageUrl;
  }
  normalizeGroupsToIngredients(raw);
  return RecipeDataSchema.parse(raw);
}

export async function extractRecipeFromImages(
  imageUrls: string[],
  additionalText?: string,
  options: LlmOptions = {}
): Promise<RecipeData> {
  if (imageUrls.length > MAX_IMAGES_PER_REQUEST) {
    const visibleText = await extractVisibleTextFromImages(imageUrls, options);
    return extractRecipeFromText([additionalText, visibleText].filter(Boolean).join("\n\n"), imageUrls[0], options);
  }

  const imageParts: OpenAI.Chat.ChatCompletionContentPart[] = imageUrls.map((url) => ({
    type: "image_url" as const,
    image_url: { url },
  }));

  const textPart: OpenAI.Chat.ChatCompletionContentPart = {
    type: "text",
    text: additionalText
      ? `Extrahiere das Rezept aus diesen ${imageUrls.length} Bildern. Zusätzlicher Kontext:\n${additionalText}`
      : `Extrahiere das Rezept aus diesen ${imageUrls.length} Bildern eines Instagram-Carousels.`,
  };

  const userContent = [...imageParts, textPart];

  const raw = await chatJSON([
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ], config.groq.visionModel, options) as Record<string, unknown>;

  if (!raw.imageUrl && imageUrls.length > 0) {
    raw.imageUrl = imageUrls[0];
  }
  normalizeGroupsToIngredients(raw);
  return RecipeDataSchema.parse(raw);
}

export async function refineRecipe(
  partial: Partial<RecipeData>,
  options: LlmOptions = {}
): Promise<RecipeData> {
  const raw = await chatJSON([
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `Ergänze und übersetze dieses Rezept ins Deutsche. Wichtige Regeln:
- Übernimm "ingredients" und "steps" EXAKT wie angegeben – keine Umformulierungen, keine Zusammenfassungen, keine Schritte zusammenfassen
- Behalte alle Unicode-Sonderzeichen in steps unverändert bei (z.B. ↺ ⟳ ⚙ und andere Symbole – NICHT ersetzen oder entfernen)
- Übersetze einzelne Felder nur wenn sie noch nicht auf Deutsch sind
- Konvertiere Mengenangaben in metrische Einheiten falls nötig
- Schätze Kalorien falls nicht vorhanden
- Wähle ein passendes Emoji und deutsche Tags falls nicht vorhanden

Rezept-Daten:\n${JSON.stringify(partial, null, 2)}`,
    },
  ], config.groq.textModel, options) as Record<string, unknown>;

  if (!raw.imageUrl && partial.imageUrl) {
    raw.imageUrl = partial.imageUrl;
  }
  normalizeGroupsToIngredients(raw);
  return RecipeDataSchema.parse(raw);
}

export async function estimateNutrition(
  ingredients: string[],
  servings?: string,
  options: LlmOptions = {}
): Promise<{ calories: number } | null> {
  try {
    const portionHint = servings ? ` (${servings})` : "";
    const ingredientText = ingredients.slice(0, 50).join("\n");
    const raw = await chatJSON([
      {
        role: "user",
        content: `Schätze die Kalorien pro Portion${portionHint} für dieses Rezept anhand der Zutatenliste. Antworte nur mit JSON: {"calories": <Zahl>}\n\nZutaten:\n${ingredientText}`,
      },
    ], config.groq.textModel, options) as Record<string, unknown>;

    const cal = typeof raw.calories === "number" ? Math.round(raw.calories) : null;
    return cal && cal > 0 ? { calories: cal } : null;
  } catch {
    return null;
  }
}
