import { classifyURL } from "./classifier.js";
import { assertRecipeFound, noRecipeError, toUserFriendlyError } from "./import-errors.js";
import { fetchWeb } from "./fetchers/web.js";
import { fetchYouTube } from "./fetchers/youtube.js";
import { fetchInstagram } from "./fetchers/instagram.js";
import { fetchTikTok } from "./fetchers/tiktok.js";
import { fetchCookidoo } from "./fetchers/cookidoo.js";
import { fetchPinterest } from "./fetchers/pinterest.js";
import { fetchFacebook } from "./fetchers/facebook.js";
import { fetchChefkoch } from "./fetchers/chefkoch.js";
import { schemaToRecipeData, finalizeRecipe } from "./processors/schema-org.js";
import {
  extractRecipeFromText,
  extractRecipeFromImage,
  extractRecipeFromImages,
  refineRecipe,
  estimateNutrition,
} from "./processors/llm.js";
import { transcribeAudio } from "./processors/whisper.js";
import { saveRecipeToReactDb } from "./db-react.js";
import { createTempDir, cleanupTempDir } from "./temp.js";
import type {
  ContentBundle,
  PipelineEvent,
  PipelineResult,
  RecipeData,
} from "./types.js";

export { toUserFriendlyError };

type EventCallback = (event: PipelineEvent) => void | Promise<void>;

interface PipelineOptions {
  apiKey?: string;
  userId?: string;
  activeHouseholdId?: string | null;
}

export function buildQualityWarnings(recipe: Partial<RecipeData>, sourceUrl?: string): string[] {
  const warnings: string[] = [];
  if (!recipe.ingredients || recipe.ingredients.length === 0)
    warnings.push("Keine Zutaten erkannt — bitte manuell ergänzen.");
  if (!recipe.steps || recipe.steps.length === 0)
    warnings.push("Keine Zubereitungsschritte erkannt — bitte manuell ergänzen.");
  if (!recipe.name || recipe.name === sourceUrl || /^https?:\/\//i.test(recipe.name))
    warnings.push("Kein Rezeptname erkannt — bitte manuell eintragen.");
  return warnings;
}

async function emit(cb: EventCallback, event: PipelineEvent) {
  await cb(event);
}

export async function processURL(
  rawUrl: string,
  onEvent: EventCallback,
  options: PipelineOptions = {}
): Promise<PipelineResult> {
  const tempDir = createTempDir();

  try {
    // Step 1: Classify URL
    await emit(onEvent, { stage: "classifying", message: "URL wird analysiert..." });
    const classified = classifyURL(rawUrl);
    await emit(onEvent, {
      stage: "classifying",
      message: `Erkannt als: ${classified.type}`,
    });

    // Step 2: Fetch content
    await emit(onEvent, {
      stage: "fetching",
      message: `Inhalte werden abgerufen (${classified.type})...`,
    });
    let bundle: ContentBundle;

    switch (classified.type) {
      case "youtube":
        bundle = await fetchYouTube(classified.url, tempDir);
        break;
      case "instagram":
        bundle = await fetchInstagram(classified.url, tempDir);
        break;
      case "tiktok":
        bundle = await fetchTikTok(classified.url, tempDir, { apiKey: options.apiKey });
        break;
      case "cookidoo":
        bundle = await fetchCookidoo(classified.url, options.userId ? {
          userId: options.userId,
          memberships: [],
          activeHouseholdId: options.activeHouseholdId ?? null,
        } : undefined);
        break;
      case "chefkoch":
        bundle = await fetchChefkoch(classified.url);
        break;
      case "pinterest":
        bundle = await fetchPinterest(classified.url, tempDir);
        break;
      case "facebook":
        bundle = await fetchFacebook(classified.url, tempDir);
        break;
      case "web":
      default:
        bundle = await fetchWeb(classified.url);
        break;
    }

    await emit(onEvent, { stage: "fetching", message: "Inhalte abgerufen." });

    // Step 3: Extract recipe
    let recipe: RecipeData;
    let transcript: string | undefined;

    if (bundle.schemaRecipe) {
      await emit(onEvent, {
        stage: "extracting",
        message: "Schema.org-Rezept gefunden, wird verarbeitet...",
      });
      const partial = schemaToRecipeData(bundle.schemaRecipe);
      const hasRequiredFields = !!(
        partial?.name &&
        partial.ingredients?.length &&
        partial.steps?.length &&
        partial.duration
      );
      if (partial && hasRequiredFields) {
        // All required fields present — no LLM needed
        recipe = finalizeRecipe(partial);
      } else if (partial && partial.ingredients && partial.ingredients.length > 0) {
        // Partial data — let LLM fill in missing fields (name, steps, etc.)
        await emit(onEvent, {
          stage: "extracting",
          message: "Rezept wird übersetzt und konvertiert...",
        });
        recipe = await refineRecipe(partial, { apiKey: options.apiKey });
      } else {
        const result = await extractFromBundle(bundle, tempDir, onEvent, options);
        recipe = result.recipe;
        transcript = result.transcript;
      }
    } else {
      const result = await extractFromBundle(bundle, tempDir, onEvent, options);
      recipe = result.recipe;
      transcript = result.transcript;
    }

    assertRecipeFound(recipe, [bundle.textContent, bundle.description].filter(Boolean).join("\n"));

    // Inject equipment from bundle (HTML-scraped, not LLM-generated)
    if (bundle.equipment && bundle.equipment.length > 0 && !recipe.equipment?.length) {
      recipe = { ...recipe, equipment: bundle.equipment };
    }
    // Inject ingredient groups from bundle (Cookidoo HTML-scraped)
    if (bundle.ingredientGroups && bundle.ingredientGroups.length >= 2 && !recipe.ingredientGroups?.length) {
      recipe = { ...recipe, ingredientGroups: bundle.ingredientGroups };
    }

    await emit(onEvent, {
      stage: "extracting",
      message: `Rezept extrahiert: ${recipe.name}`,
      data: recipe,
    });

    // Step 3b: Estimate nutrition if calories are missing
    let nutritionEstimated = false;
    if (!recipe.calories && recipe.ingredients && recipe.ingredients.length > 0) {
      await emit(onEvent, { stage: "extracting", message: "Nährwerte werden geschätzt..." });
      const nutrition = await estimateNutrition(recipe.ingredients, recipe.servings, { apiKey: options.apiKey }).catch(() => null);
      if (nutrition) {
        recipe = { ...recipe, calories: nutrition.calories };
        nutritionEstimated = true;
      }
    }

    // Step 4: Save to DB
    await emit(onEvent, {
      stage: "exporting",
      message: "Rezept wird in Datenbank gespeichert...",
    });

    if (!options.userId) {
      throw new Error("Authenticated user is required to save a recipe");
    }

    const recipeId = await saveRecipeToReactDb(recipe, classified.url, transcript, {
      owner: { type: "user", userId: options.userId },
      createdBy: options.userId,
    });
    
    await emit(onEvent, {
      stage: "exporting",
      message: `Rezept gespeichert (ID: ${recipeId}).`,
      data: { recipe, recipeId },
    });

    await emit(onEvent, {
      stage: "done",
      message: "Fertig!",
      data: { recipe, recipeId },
    });

    const qualityWarnings = buildQualityWarnings(recipe, classified.url);
    if (bundle.hasVideoText) {
      qualityWarnings.push("Teile des Rezepts wurden aus dem Videobild abgelesen — bitte die Mengen prüfen.");
    }

    return {
      success: true,
      recipe,
      recipeId,
      qualityWarnings: qualityWarnings.length ? qualityWarnings : undefined,
      nutritionEstimated: nutritionEstimated || undefined,
    };
  } catch (error) {
    // The user only sees the translated message, so keep the cause in the log.
    console.error("[pipeline] import failed:", error);
    const { message, hint } = toUserFriendlyError(error);
    await emit(onEvent, { stage: "error", message });
    return { success: false, error: message, hint };
  } finally {
    cleanupTempDir(tempDir);
  }
}

interface ExtractionResult {
  recipe: RecipeData;
  transcript?: string;
}

const hasRecipe = (recipe: RecipeData) => recipe.ingredients.length > 0 || recipe.steps.length > 0;

/**
 * Looks for the recipe in the text, then in the audio, then in the images, and
 * moves on whenever a place turns out to hold none.
 */
async function extractFromBundle(
  bundle: ContentBundle,
  tempDir: string,
  onEvent: EventCallback,
  options: PipelineOptions = {}
): Promise<ExtractionResult> {
  const llmOptions = { apiKey: options.apiKey };
  const caption = bundle.textContent || bundle.description || "";
  const text = [caption, bundle.subtitles].filter(Boolean).join("\n\n");
  // Explains a missing recipe better than "nothing found".
  let failure: unknown = bundle.analysisError;

  if (text.length > 50) {
    await emit(onEvent, { stage: "extracting", message: "Rezept wird aus Text extrahiert..." });
    const recipe = await extractRecipeFromText(text, bundle.imageUrls[0], llmOptions);
    if (hasRecipe(recipe)) return { recipe, transcript: bundle.subtitles };
  }

  if (bundle.audioPath) {
    await emit(onEvent, { stage: "transcribing", message: "Audio wird transkribiert (Whisper)..." });
    let transcript = "";
    try {
      transcript = await transcribeAudio(bundle.audioPath, tempDir, llmOptions);
    } catch (error) {
      failure ??= error;
    }
    if (transcript.length > 50) {
      await emit(onEvent, { stage: "extracting", message: "Rezept wird aus Transkription extrahiert..." });
      const spoken = [caption, transcript].filter(Boolean).join("\n\n");
      const recipe = await extractRecipeFromText(spoken, bundle.imageUrls[0], llmOptions);
      if (hasRecipe(recipe)) return { recipe, transcript };
    }
  }

  // The images of a video are only its cover: a photo of the dish, not a recipe.
  const isVideo = Boolean(bundle.audioPath || bundle.subtitles) || bundle.type === "youtube";
  if (bundle.imageUrls.length > 0 && !isVideo) {
    const isCarousel = bundle.isCarousel && bundle.imageUrls.length > 1;
    await emit(onEvent, {
      stage: "analyzing_image",
      message: isCarousel
        ? `${bundle.imageUrls.length} Carousel-Bilder werden mit Vision-Modell analysiert...`
        : "Bild wird mit Vision-Modell analysiert...",
    });
    const recipe = isCarousel
      ? await extractRecipeFromImages(bundle.imageUrls, caption, llmOptions)
      : await extractRecipeFromImage(bundle.imageUrls[0], caption, llmOptions);
    if (hasRecipe(recipe)) return { recipe };
  }

  throw failure ?? noRecipeError(text);
}
