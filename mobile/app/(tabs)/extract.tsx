import { useState, useEffect, useRef, useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Platform,
} from 'react-native';
import { FullScreenModal } from '@/components/FullScreenModal';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Globe, Camera, ImagePlus, CheckCircle, AlertCircle, X, UtensilsCrossed, Copy, Type } from '@/components/icons';
import { ImagePickerModal } from '@/components/ImagePickerModal';
import { compressIfNeeded } from '@/utils/image-compress';
import { getGroqKey } from '@/utils/byok-storage';
import { takeShare } from '@/sw/share-target';

import { getServerUrl } from '@/utils/server-url';
import { apiFetch, assertApiOk } from '@/utils/api';
import { openBugReportModal } from '@/utils/bug-reporting';

// ─── Constants ───────────────────────────────────────────────────────────────

const PHOTO_NOTICE_KEY = 'photo_privacy_notice_ack';
const MAX_PHOTOS = 5;

type Mode = 'url' | 'text' | 'photo';

const STAGES: Record<string, number> = {
  classifying: 20,
  fetching: 35,
  transcribing: 50,
  analyzing_image: 65,
  extracting: 80,
  exporting: 92,
  done: 100,
};

const STAGE_LABELS: Record<string, string> = {
  classifying: 'URL wird analysiert',
  fetching: 'Inhalte werden abgerufen',
  transcribing: 'Audio wird transkribiert',
  analyzing_image: 'Bild wird analysiert',
  extracting: 'Rezept wird extrahiert',
  exporting: 'Wird gespeichert',
  done: 'Fertig!',
};

// 900 Versuche à 1000 ms ≈ 15 Minuten. Bewusst deutlich über der längsten
// Import-Schätzung (TikTok ~5 Min.), damit kein echter Import abgeschnitten wird.
const MAX_POLL_ATTEMPTS = 900;
const POLL_INTERVAL_MS = 1000;

// ─── Types ────────────────────────────────────────────────────────────────────

interface JobStatus {
  status: 'pending' | 'running' | 'completed' | 'failed';
  currentStage?: string;
  progress?: number;
  message?: string;
  hint?: string;
  error?: string;
  result?: {
    success?: boolean;
    recipe?: RecipePayload;
    recipeId?: number;
    error?: string;
    imageSuggestions?: string[];
    qualityWarnings?: string[];
    nutritionEstimated?: boolean;
  };
}

function detectUrlType(url: string): { label: string; estimate: string } | null {
  const u = url.toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return { label: 'YouTube', estimate: '~30–60 Sek.' };
  if (u.includes('tiktok.com') || u.includes('vm.tiktok')) return { label: 'TikTok', estimate: '2–5 Min.' };
  if (u.includes('instagram.com')) return { label: 'Instagram', estimate: '1–3 Min.' };
  if (u.includes('chefkoch.de') || u.includes('bbcgoodfood.com') || u.includes('allrecipes.com')) return { label: 'Rezeptseite', estimate: '~10 Sek.' };
  if (u.startsWith('http')) return { label: 'Webseite', estimate: '~20 Sek.' };
  return null;
}

interface RecipePayload {
  name: string;
  emoji?: string;
  imageUrl?: string;
  ingredients: string[];
  steps: string[];
  tags?: string[];
  servings?: string;
  duration?: string;
  calories?: number;
  transcript?: string;
  equipment?: string[];
  nutritionInfo?: { carbs?: string; fat?: string; protein?: string };
}

interface LastFailureSnapshot {
  mode: Mode;
  submittedUrl?: string;
  textHint?: string;
  photoHint?: string;
  jobId: string | null;
  jobStatus: string;
  currentStage: string | null;
  errorMessage: string;
  errorHint: string | null;
  qualityWarnings: string[];
  timestamp: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function appendPhoto(formData: FormData, uri: string) {
  const compressedUri = await compressIfNeeded(uri);
  const filename = (compressedUri.split('/').pop() ?? 'photo.jpg').replace(/[?#].*$/, '') || 'photo.jpg';
  const extensionType = filename.endsWith('.png') ? 'image/png' : 'image/jpeg';

  if (Platform.OS === 'web') {
    // On web, URIs are blob/data URLs without a file name, so the blob knows the type
    const blob = await (await fetch(compressedUri)).blob();
    formData.append('file', new File([blob], filename, { type: blob.type || extensionType }));
  } else {
    formData.append('file', { uri: compressedUri, name: filename, type: extensionType } as unknown as Blob);
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ExtractScreen() {
  const [mode, setMode] = useState<Mode>('url');
  const [url, setUrl] = useState('');
  const [textInput, setTextInput] = useState('');
  const [photoUris, setPhotoUris] = useState<string[]>([]);
  // Picker that opens once the photo notice is confirmed (once per device).
  const [pendingPicker, setPendingPicker] = useState<'camera' | 'gallery' | 'submit' | null>(null);
  const [photoNoticeAcknowledged, setPhotoNoticeAcknowledged] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(PHOTO_NOTICE_KEY)
      .then((value) => {
        if (value === 'true') setPhotoNoticeAcknowledged(true);
      })
      .catch(() => {});
  }, []);
  const [isLoading, setIsLoading] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorHint, setErrorHint] = useState<string | null>(null);
  const [errorCopied, setErrorCopied] = useState(false);
  const [imageSuggestions, setImageSuggestions] = useState<string[]>([]);
  const [qualityWarnings, setQualityWarnings] = useState<string[]>([]);
  const [nutritionEstimated, setNutritionEstimated] = useState(false);
  const [estimatedCalories, setEstimatedCalories] = useState<number | null>(null);
  const [recipeIdForImage, setRecipeIdForImage] = useState<number | null>(null);
  const [recipeNameForImage, setRecipeNameForImage] = useState<string | undefined>(undefined);
  const [recipeImageUrl, setRecipeImageUrl] = useState<string | null>(null);
  const [showImagePickerModal, setShowImagePickerModal] = useState(false);
  const [imageCount, setImageCount] = useState(4);
  const [lastFailureSnapshot, setLastFailureSnapshot] = useState<LastFailureSnapshot | null>(null);
  const navRecipeIdRef = useRef<number | null>(null);

  const handledRef = useRef(false);
  const pollAttemptsRef = useRef(0);
  const everRespondedRef = useRef(false);
  const pollJobIdRef = useRef<string | null>(null);
  const submittedUrlRef = useRef<string | undefined>(undefined);
  const submittedModeRef = useRef<Mode>('url');

  const captureFailureSnapshot = useCallback((input: {
    mode: Mode;
    jobId?: string | null;
    jobStatus: string;
    currentStage?: string | null;
    errorMessage: string;
    errorHint?: string | null;
    qualityWarnings?: string[];
  }) => {
    setLastFailureSnapshot({
      mode: input.mode,
      submittedUrl: input.mode === 'url' ? submittedUrlRef.current : undefined,
      textHint: input.mode === 'text' ? `chars:${textInput.trim().length}` : undefined,
      photoHint: input.mode === 'photo' ? `photos:${photoUris.length}` : undefined,
      jobId: input.jobId ?? null,
      jobStatus: input.jobStatus,
      currentStage: input.currentStage ?? stage,
      errorMessage: input.errorMessage,
      errorHint: input.errorHint ?? errorHint,
      qualityWarnings: input.qualityWarnings ?? qualityWarnings,
      timestamp: new Date().toISOString(),
    });
  }, [errorHint, photoUris, qualityWarnings, stage, textInput]);

  // ── Load image count setting (bei jedem Tab-Focus neu laden) ─────────────
  useFocusEffect(useCallback(() => {
    AsyncStorage.getItem('image_search_count').then((val) => {
      const n = parseInt(val ?? '4', 10);
      if ([4, 8, 16].includes(n)) setImageCount(n);
    }).catch(() => {});
  }, []));

  // ── Aus einer anderen App geteilt (PWA share target) ──────────────────────
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web' || typeof caches === 'undefined') return;
    takeShare(caches).then((shared) => {
      if (!shared) return;
      setError(null);
      if (shared.files.length > 0) {
        setMode('photo');
        setPhotoUris(shared.files.map((file) => URL.createObjectURL(file)));
        return;
      }
      // Apps often share a link as "look at this https://…".
      const link = shared.text.match(/https?:\/\/\S+/)?.[0];
      if (link && shared.text.length - link.length < 200) {
        setMode('url');
        setUrl(link);
      } else if (shared.text) {
        setMode('text');
        setTextInput(shared.text);
      }
    }).catch(() => {});
  }, []));

  // ── Polling ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!jobId) return;
    handledRef.current = false;

    if (pollJobIdRef.current !== jobId) {
      pollJobIdRef.current = jobId;
      pollAttemptsRef.current = 0;
      everRespondedRef.current = false;
    }

    let interval: ReturnType<typeof setInterval>;

    const finishWithFailure = (
      message: string,
      hint: string | null,
      jobStatus: string,
      currentStage: string | null,
      qualityWarnings: string[] = []
    ) => {
      handledRef.current = true;
      clearInterval(interval);
      setError(message);
      setErrorHint(hint);
      captureFailureSnapshot({
        mode: submittedModeRef.current,
        jobId,
        jobStatus,
        currentStage,
        errorMessage: message,
        errorHint: hint,
        qualityWarnings,
      });
      setIsLoading(false);
      setJobId(null);
    };

    interval = setInterval(async () => {
      if (handledRef.current) return;

      pollAttemptsRef.current += 1;
      if (pollAttemptsRef.current > MAX_POLL_ATTEMPTS) {
        finishWithFailure(
          'Zeitüberschreitung beim Import. Der Server hat zu lange nicht geantwortet. Bitte erneut versuchen.',
          null,
          'failed',
          stage
        );
        return;
      }

      try {
        const res = await apiFetch(`/api/v1/extract/react/${jobId}`);
        if (!res.ok) {
          if (res.status === 404 && everRespondedRef.current) {
            finishWithFailure(
              'Import unterbrochen (vermutlich Serverneustart). Bitte erneut versuchen.',
              null,
              'failed',
              stage
            );
            return;
          }
          return; // transient error, keep polling
        }
        everRespondedRef.current = true;

        const status: JobStatus = await res.json();
        const p = status.progress ?? STAGES[status.currentStage ?? ''] ?? 0;
        setProgress(p);
        if (status.currentStage) setStage(status.currentStage);

        if (status.status === 'completed') {
          handledRef.current = true;
          clearInterval(interval);

          setProgress(100);
          setStage('done');
          setIsLoading(false);
          setJobId(null);

          const suggestions = status.result?.imageSuggestions ?? [];
          const recipeId = status.result?.recipeId ?? null;
          setQualityWarnings(status.result?.qualityWarnings ?? []);
          if (status.result?.nutritionEstimated && status.result?.recipe?.calories) {
            setNutritionEstimated(true);
            setEstimatedCalories(status.result.recipe.calories);
          }
          // Server-ID als Nav-Target
          if (recipeId) navRecipeIdRef.current = recipeId;

          if (recipeId) {
            setImageSuggestions(suggestions);
            setRecipeIdForImage(recipeId);
            setRecipeNameForImage(status.result?.recipe?.name);
            try {
              const recipeRes = await apiFetch(`/api/v1/recipes/${recipeId}`);
              if (recipeRes.ok) {
                const recipeData = await recipeRes.json();
                setRecipeImageUrl(recipeData.image_url ?? null);
              }
            } catch { /* ignore */ }
          } else {
            setSuccess(true);
          }
        } else if (status.status === 'failed') {
          const failureMessage = status.error || status.result?.error || status.message || 'Extraktion fehlgeschlagen';
          finishWithFailure(
            failureMessage,
            status.hint ?? null,
            status.status,
            status.currentStage ?? stage,
            status.result?.qualityWarnings ?? []
          );
        }
      } catch {
        // keep polling on transient network errors
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [captureFailureSnapshot, jobId, stage]);

  // ── Reset ──────────────────────────────────────────────────────────────────
  const reset = useCallback(() => {
    setUrl('');
    setTextInput('');
    setPhotoUris([]);
    setIsLoading(false);
    setJobId(null);
    setProgress(0);
    setStage(null);
    setSuccess(false);
    setError(null);
    setErrorHint(null);
    setImageSuggestions([]);
    setQualityWarnings([]);
    setNutritionEstimated(false);
    setEstimatedCalories(null);
    setRecipeIdForImage(null);
    setRecipeNameForImage(undefined);
    setRecipeImageUrl(null);
    setShowImagePickerModal(false);
    setLastFailureSnapshot(null);
    submittedUrlRef.current = undefined;
    submittedModeRef.current = 'url';
    navRecipeIdRef.current = null;
  }, []);

  // ── URL submit ─────────────────────────────────────────────────────────────
  const handleUrlSubmit = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;

    submittedUrlRef.current = trimmed;
    submittedModeRef.current = 'url';
    setIsLoading(true);
    setError(null);
    setSuccess(false);
    setProgress(5);
    setStage('classifying');

    try {
      const groqKey = await getGroqKey();

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (groqKey) headers['x-groq-key'] = groqKey;

      const res = await apiFetch('/api/v1/extract/react', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: trimmed }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Server-Fehler ${res.status}`);
      }

      const data = await res.json();
      setJobId(data.jobId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Fehler beim Starten der Extraktion';
      setError(msg);
      captureFailureSnapshot({
        mode: 'url',
        jobStatus: 'failed',
        currentStage: null,
        errorMessage: msg,
      });
      setIsLoading(false);
      setProgress(0);
      setStage(null);
    }
  };

  // ── Text submit ───────────────────────────────────────────────────────────
  const handleTextSubmit = async () => {
    const trimmed = textInput.trim();
    if (trimmed.length < 50) return;

    submittedModeRef.current = 'text';
    setIsLoading(true);
    setError(null);
    setSuccess(false);
    setProgress(10);
    setStage('extracting');

    try {
      const groqKey = await getGroqKey();

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (groqKey) headers['x-groq-key'] = groqKey;

      const res = await apiFetch('/api/v1/extract/text', {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: trimmed }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Server-Fehler ${res.status}`);
      }

      const data = await res.json();
      setJobId(data.jobId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Fehler beim Starten der Extraktion';
      setError(msg);
      captureFailureSnapshot({
        mode: 'text',
        jobStatus: 'failed',
        currentStage: 'extracting',
        errorMessage: msg,
      });
      setIsLoading(false);
      setProgress(0);
      setStage(null);
    }
  };

  // ── Photo pick ─────────────────────────────────────────────────────────────
  const addPhotos = (uris: string[]) =>
    setPhotoUris((current) => [...current, ...uris].slice(0, MAX_PHOTOS));

  const pickFromCamera = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Kein Kamera-Zugriff', 'Bitte Kamera-Berechtigung in den Einstellungen erteilen.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.85,
      allowsEditing: false,
    });
    if (!result.canceled && result.assets[0]) {
      addPhotos([result.assets[0].uri]);
    }
  };

  const pickFromGallery = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Kein Galerie-Zugriff', 'Bitte Galerie-Berechtigung in den Einstellungen erteilen.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.85,
      allowsEditing: false,
      allowsMultipleSelection: true,
      selectionLimit: MAX_PHOTOS - photoUris.length,
    });
    if (!result.canceled) {
      addPhotos(result.assets.map((asset) => asset.uri));
    }
  };

  const openPicker = (source: 'camera' | 'gallery') =>
    void (source === 'camera' ? pickFromCamera() : pickFromGallery());

  const requestPhoto = (source: 'camera' | 'gallery') => {
    if (photoNoticeAcknowledged) openPicker(source);
    else setPendingPicker(source);
  };

  const confirmPhotoNotice = () => {
    const source = pendingPicker;
    setPendingPicker(null);
    setPhotoNoticeAcknowledged(true);
    void AsyncStorage.setItem(PHOTO_NOTICE_KEY, 'true').catch(() => {});
    if (!source) return;
    if (source === 'submit') {
      void submitPhotos();
      return;
    }
    // iOS cannot present a picker while the modal is still closing. On web the
    // picker has to open synchronously, within the click.
    if (Platform.OS === 'ios') setTimeout(() => openPicker(source), 400);
    else openPicker(source);
  };

  // ── Photo submit ───────────────────────────────────────────────────────────
  // Shared screenshots never went through a picker, so ask before the upload.
  const handlePhotoSubmit = () => {
    if (photoNoticeAcknowledged) void submitPhotos();
    else setPendingPicker('submit');
  };

  const submitPhotos = async () => {
    if (photoUris.length === 0) return;

    submittedModeRef.current = 'photo';
    setIsLoading(true);
    setError(null);
    setSuccess(false);
    setProgress(10);
    setStage('analyzing_image');

    try {
      const groqKey = await getGroqKey();

      const formData = new FormData();
      for (const uri of photoUris) await appendPhoto(formData, uri);

      const headers: Record<string, string> = {};
      if (groqKey) headers['x-groq-key'] = groqKey;

      const res = await apiFetch('/api/v1/extract/photo', {
        method: 'POST',
        headers,
        body: formData,
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Server-Fehler ${res.status}`);
      }

      const data = await res.json();
      setJobId(data.jobId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Fehler beim Hochladen des Fotos';
      setError(msg);
      captureFailureSnapshot({
        mode: 'photo',
        jobStatus: 'failed',
        currentStage: 'analyzing_image',
        errorMessage: msg,
      });
      setIsLoading(false);
      setProgress(0);
      setStage(null);
    }
  };

  // ── Mode-switch helper ─────────────────────────────────────────────────────
  const switchMode = (m: Mode) => {
    reset();
    setMode(m);
  };

  // ── Progress bar ───────────────────────────────────────────────────────────
  const ProgressSection = () => (
    <View className="mt-6">
      <View className="flex-row justify-between items-center mb-2">
        <Text className="text-sm text-warm-500 dark:text-warm-400">
          {stage ? (STAGE_LABELS[stage] ?? stage) : 'Wird gestartet…'}
          {(stage === 'transcribing' || stage === 'analyzing_image' || stage === 'extracting') ? ' — bitte warten' : ''}
        </Text>
        <Text className="text-sm font-semibold text-primary-500">{progress}%</Text>
      </View>
      <View className="h-2 bg-warm-100 dark:bg-espresso-800 rounded-full overflow-hidden">
        <View
          className="h-full bg-primary-500 rounded-full"
          style={{ width: `${progress}%` }}
        />
      </View>
    </View>
  );

  // ── Bild-Review screen (nach Import) ──────────────────────────────────────
  if (recipeIdForImage) {
    return (
      <SafeAreaView className="flex-1 bg-warm-50 dark:bg-espresso-900">
        <FullScreenModal visible={showImagePickerModal} onClose={() => setShowImagePickerModal(false)}>
          <ImagePickerModal
            images={imageSuggestions}
            initialQuery={recipeNameForImage}
            imageCount={imageCount}
            onSelect={async (selectedUrl) => {
              const res = await apiFetch(`/api/v1/recipes/${recipeIdForImage}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ imageUrl: selectedUrl }),
              }).catch(() => null);
              if (res) await assertApiOk(res, `PATCH ${res.status}`).catch(() => {});
              const id = recipeIdForImage;
              reset();
              router.push(`/recipe/${id}` as never);
            }}
            onSkip={() => setShowImagePickerModal(false)}
          />
        </FullScreenModal>
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="px-4">
          <View className="flex-1 items-center justify-center py-10" style={{ maxWidth: 520, alignSelf: 'center', width: '100%' }}>
            <CheckCircle size={40} color="#C84B31" />
            <Text className="text-2xl font-bold text-warm-900 dark:text-warm-50 mt-3 mb-1 text-center">
              Rezept gespeichert!
            </Text>
            {nutritionEstimated && estimatedCalories && (
              <Text className="text-warm-400 dark:text-warm-500 text-xs text-center mb-5">
                ~{estimatedCalories} kcal (KI-Schätzung)
              </Text>
            )}
            {!nutritionEstimated && <View className="mb-5" />}

            {/* Bild-Vorschau */}
            <View className="w-full rounded-2xl overflow-hidden mb-6 bg-warm-100 dark:bg-espresso-800" style={{ aspectRatio: 16 / 9 }}>
              {recipeImageUrl ? (
                <Image source={{ uri: recipeImageUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
              ) : (
                <View className="flex-1 items-center justify-center gap-2">
                  <UtensilsCrossed size={40} color="#9E8878" />
                  <Text className="text-warm-400 dark:text-warm-500 text-sm">Kein Bild gefunden</Text>
                </View>
              )}
            </View>

            {/* Aktionen */}
            <View className="flex-row gap-3 w-full mb-4">
              <Pressable
                onPress={() => {
                  const id = recipeIdForImage;
                  reset();
                  router.push(`/recipe/${id}` as never);
                }}
                className="flex-1 bg-primary-500 py-3.5 rounded-xl items-center"
              >
                <Text className="text-white font-semibold">Übernehmen</Text>
              </Pressable>
              <Pressable
                onPress={() => setShowImagePickerModal(true)}
                className="flex-1 border border-warm-200 dark:border-warm-700 bg-white dark:bg-espresso-800 py-3.5 rounded-xl items-center"
              >
                <Text className="text-warm-700 dark:text-warm-200 font-semibold">Bearbeiten</Text>
              </Pressable>
            </View>

            <Pressable onPress={reset}>
              <Text className="text-warm-400 dark:text-warm-500 text-sm">Weiteres Rezept hinzufügen</Text>
            </Pressable>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── Success screen (Fallback wenn keine recipeId) ──────────────────────────
  if (success) {
    return (
      <SafeAreaView className="flex-1 bg-warm-50 dark:bg-espresso-900">
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="px-4">
          <View className="flex-1 items-center justify-center py-20">
            <CheckCircle size={64} color="#C84B31" />
            <Text className="text-2xl font-bold text-warm-900 dark:text-warm-50 mt-4 text-center">
              Rezept gespeichert!
            </Text>
            {nutritionEstimated && estimatedCalories ? (
              <Text className="text-warm-400 dark:text-warm-500 text-xs text-center mt-1 mb-5">
                ~{estimatedCalories} kcal (KI-Schätzung)
              </Text>
            ) : (
              <Text className="text-warm-500 dark:text-warm-400 text-center mt-2 mb-6 leading-relaxed">
                Das Rezept wurde extrahiert und gespeichert.
              </Text>
            )}
            {qualityWarnings.length > 0 && (
              <View className="bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-xl p-4 mb-6 w-full max-w-sm">
                <View className="flex-row items-center justify-between mb-2">
                  <Text className="text-amber-800 dark:text-amber-200 font-semibold text-sm">
                    ⚠️ Extraktion unvollständig
                  </Text>
                  <Pressable onPress={() => setQualityWarnings([])}>
                    <X size={14} color="#92400e" />
                  </Pressable>
                </View>
                {qualityWarnings.map((w, i) => (
                  <Text key={i} className="text-amber-700 dark:text-amber-300 text-xs leading-relaxed">
                    • {w}
                  </Text>
                ))}
              </View>
            )}
            <View className="flex-row gap-3">
              <Pressable
                onPress={() => {
                  router.push('/(tabs)' as never);
                }}
                className="bg-primary-500 px-6 py-3 rounded-xl"
              >
                <Text className="text-white font-semibold">Zur Sammlung</Text>
              </Pressable>
              <Pressable
                onPress={reset}
                className="border border-warm-200 dark:border-warm-700 bg-white dark:bg-espresso-800 px-6 py-3 rounded-xl"
              >
                <Text className="text-warm-700 dark:text-warm-200 font-semibold">Weiteres Rezept</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── Main render ────────────────────────────────────────────────────────────
  return (
    <SafeAreaView className="flex-1 bg-warm-50 dark:bg-espresso-900">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        {/* Header */}
        <View className="mb-6">
          <Text className="text-2xl font-bold text-warm-900 dark:text-warm-50">Rezept hinzufügen</Text>
          <Text className="text-warm-500 dark:text-warm-400 mt-1 text-sm">
            {mode === 'url'
              ? 'Füge eine URL ein — RecipeDeck extrahiert das Rezept automatisch.'
              : mode === 'text'
              ? 'Rezepttext direkt einfügen — z.B. kopiert aus einer Website oder einem Buch.'
              : 'Foto eines Rezepts hochladen — KI erkennt Zutaten und Schritte.'}
          </Text>
        </View>

        {/* Mode switcher */}
        <View className="flex-row bg-white dark:bg-espresso-800 rounded-2xl p-1 mb-6 border border-warm-200 dark:border-warm-700 shadow-sm">
          <Pressable
            onPress={() => switchMode('url')}
            className={`flex-1 flex-row items-center justify-center gap-1.5 py-2.5 rounded-xl ${
              mode === 'url' ? 'bg-primary-500' : ''
            }`}
          >
            <Globe size={15} color={mode === 'url' ? '#fff' : '#9E8878'} />
            <Text className={`text-xs font-medium ${mode === 'url' ? 'text-white' : 'text-warm-500 dark:text-warm-400'}`}>
              URL
            </Text>
          </Pressable>
          <Pressable
            onPress={() => switchMode('text')}
            className={`flex-1 flex-row items-center justify-center gap-1.5 py-2.5 rounded-xl ${
              mode === 'text' ? 'bg-primary-500' : ''
            }`}
          >
            <Type size={15} color={mode === 'text' ? '#fff' : '#9E8878'} />
            <Text className={`text-xs font-medium ${mode === 'text' ? 'text-white' : 'text-warm-500 dark:text-warm-400'}`}>
              Text
            </Text>
          </Pressable>
          <Pressable
            onPress={() => switchMode('photo')}
            className={`flex-1 flex-row items-center justify-center gap-1.5 py-2.5 rounded-xl ${
              mode === 'photo' ? 'bg-primary-500' : ''
            }`}
          >
            <Camera size={15} color={mode === 'photo' ? '#fff' : '#9E8878'} />
            <Text className={`text-xs font-medium ${mode === 'photo' ? 'text-white' : 'text-warm-500 dark:text-warm-400'}`}>
              Foto
            </Text>
          </Pressable>
        </View>

        {/* ── URL mode ── */}
        {mode === 'url' && (
          <View>
            <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 shadow-sm p-4 mb-4">
              <Text className="text-xs font-medium text-warm-500 dark:text-warm-400 uppercase tracking-wider mb-3">
                Unterstützte Quellen
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {['YouTube', 'Instagram', 'TikTok', 'Webseiten'].map((p) => (
                  <View key={p} className="bg-primary-50 dark:bg-espresso-700 rounded-full px-3 py-1">
                    <Text className="text-xs text-primary-500 font-medium">{p}</Text>
                  </View>
                ))}
              </View>
            </View>

            <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 shadow-sm p-4">
              <TextInput
                className="text-base text-warm-900 dark:text-warm-50 border border-warm-200 dark:border-warm-700 rounded-xl px-4 py-3 mb-2"
                placeholder="https://youtube.com/watch?v=…"
                placeholderTextColor="#9E8878"
                value={url}
                onChangeText={setUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                editable={!isLoading}
              />

              {/* DX-2: Time estimate based on URL type */}
              {(() => {
                const info = !isLoading && url.trim() ? detectUrlType(url.trim()) : null;
                return info ? (
                  <Text className="text-xs text-warm-400 dark:text-warm-500 mb-3 ml-1">
                    {info.label} erkannt · Geschätzte Dauer: {info.estimate}
                  </Text>
                ) : <View className="mb-3" />;
              })()}

              <Pressable
                onPress={handleUrlSubmit}
                disabled={isLoading || !url.trim()}
                className={`py-3.5 rounded-xl items-center ${
                  isLoading || !url.trim() ? 'bg-primary-200' : 'bg-primary-500'
                }`}
              >
                {isLoading ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text className="text-white font-semibold text-base">Extrahieren</Text>
                )}
              </Pressable>

              {isLoading && <ProgressSection />}
            </View>
          </View>
        )}

        {/* ── Text mode ── */}
        {mode === 'text' && (
          <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 shadow-sm p-4">
            <TextInput
              className="text-base text-warm-900 dark:text-warm-50 border border-warm-200 dark:border-warm-700 rounded-xl px-4 py-3 mb-2"
              placeholder={"Zutaten:\n100g Mehl\n2 Eier\n...\n\nZubereitung:\n1. Mehl und Eier vermischen..."}
              placeholderTextColor="#9E8878"
              value={textInput}
              onChangeText={setTextInput}
              multiline
              numberOfLines={10}
              style={{ minHeight: 180, textAlignVertical: 'top' }}
              editable={!isLoading}
              autoCorrect={false}
            />
            <Text className={`text-xs mb-3 ml-1 ${
              textInput.trim().length < 50
                ? 'text-warm-400 dark:text-warm-500'
                : 'text-green-600 dark:text-green-400'
            }`}>
              {textInput.trim().length < 50
                ? `Mindestens 50 Zeichen (noch ${50 - textInput.trim().length})`
                : `${textInput.trim().length} Zeichen ✓`}
            </Text>
            <Pressable
              onPress={handleTextSubmit}
              disabled={isLoading || textInput.trim().length < 50}
              className={`py-3.5 rounded-xl items-center ${
                isLoading || textInput.trim().length < 50 ? 'bg-primary-200' : 'bg-primary-500'
              }`}
            >
              {isLoading ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text className="text-white font-semibold text-base">Extrahieren</Text>
              )}
            </Pressable>
            {isLoading && <ProgressSection />}
          </View>
        )}

        {/* ── Photo mode ── */}
        {mode === 'photo' && (
          <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 shadow-sm p-4">
            <Text className="text-xs text-warm-500 dark:text-warm-400 mb-3">
              Bitte nur Rezepte: keine Personen oder persönlichen Informationen im Bild.
            </Text>
            <Modal
              visible={pendingPicker !== null}
              transparent
              animationType="fade"
              onRequestClose={() => setPendingPicker(null)}
            >
              <View className="flex-1 items-center justify-center bg-black/50 px-6">
                <View className="w-full max-w-md rounded-2xl bg-white dark:bg-espresso-800 p-5">
                  <Text className="text-lg font-semibold text-warm-900 dark:text-warm-50 mb-2">Nur Rezepte fotografieren</Text>
                  <Text className="text-sm leading-6 text-warm-700 dark:text-warm-200 mb-5">
                    Lade nur Fotos von Rezepten hoch, auf denen keine Personen und keine persönlichen Informationen zu
                    sehen sind. Das Foto wird zur Erkennung an unseren KI-Dienstleister Groq übermittelt, auch in die
                    USA. Mehr dazu steht in der Datenschutzerklärung.
                  </Text>
                  <View className="flex-row gap-3">
                    <Pressable
                      onPress={() => setPendingPicker(null)}
                      className="flex-1 py-3 rounded-xl border border-warm-200 dark:border-warm-700 items-center"
                    >
                      <Text className="text-warm-600 dark:text-warm-300 font-medium">Abbrechen</Text>
                    </Pressable>
                    <Pressable onPress={confirmPhotoNotice} className="flex-1 py-3 rounded-xl bg-primary-500 items-center">
                      <Text className="text-white font-semibold">Verstanden</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            </Modal>
            {photoUris.length > 0 && (
              <View className="flex-row flex-wrap gap-2 mb-3">
                {photoUris.map((uri, i) => (
                  <View key={`${uri}-${i}`} className="relative rounded-xl overflow-hidden">
                    <Image source={{ uri }} style={{ width: 96, height: 128 }} resizeMode="cover" />
                    {!isLoading && (
                      <Pressable
                        accessibilityLabel={`Bild ${i + 1} entfernen`}
                        onPress={() => setPhotoUris((current) => current.filter((_, index) => index !== i))}
                        className="absolute top-1 right-1 bg-black/50 rounded-full p-1.5"
                      >
                        <X size={14} color="#fff" />
                      </Pressable>
                    )}
                  </View>
                ))}
              </View>
            )}
            {photoUris.length < MAX_PHOTOS && !isLoading && (
              <View className="gap-3">
                <Pressable
                  onPress={() => requestPhoto('camera')}
                  className="flex-row items-center gap-4 border-2 border-dashed border-warm-200 dark:border-warm-700 rounded-2xl p-6"
                >
                  <Camera size={32} color="#9E8878" />
                  <View>
                    <Text className="font-semibold text-warm-800 dark:text-warm-100">Kamera</Text>
                    <Text className="text-xs text-warm-500 dark:text-warm-400 mt-0.5">Rezept fotografieren</Text>
                  </View>
                </Pressable>
                <Pressable
                  onPress={() => requestPhoto('gallery')}
                  className="flex-row items-center gap-4 border-2 border-dashed border-warm-200 dark:border-warm-700 rounded-2xl p-6"
                >
                  <ImagePlus size={32} color="#9E8878" />
                  <View>
                    <Text className="font-semibold text-warm-800 dark:text-warm-100">Galerie</Text>
                    <Text className="text-xs text-warm-500 dark:text-warm-400 mt-0.5">
                      Bis zu {MAX_PHOTOS} Fotos oder Screenshots
                    </Text>
                  </View>
                </Pressable>
              </View>
            )}
            {photoUris.length > 0 && (
              <View className="mt-3">
                <Pressable
                  onPress={handlePhotoSubmit}
                  disabled={isLoading}
                  className={`py-3.5 rounded-xl items-center ${isLoading ? 'bg-primary-200' : 'bg-primary-500'}`}
                >
                  {isLoading ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text className="text-white font-semibold">Extrahieren</Text>
                  )}
                </Pressable>
                {isLoading && <ProgressSection />}
              </View>
            )}
          </View>
        )}

        {/* ── Ausweg, wenn ein Link nicht geht ── */}
        {error && mode === 'url' && errorHint !== 'byok' && (
          <View className="flex-row gap-3 mt-4">
            <Pressable
              onPress={() => switchMode('photo')}
              className="flex-1 py-3 rounded-xl bg-primary-500 items-center"
            >
              <Text className="text-white font-semibold">Als Screenshot importieren</Text>
            </Pressable>
            <Pressable
              onPress={() => switchMode('text')}
              className="flex-1 py-3 rounded-xl border border-warm-200 dark:border-warm-700 items-center"
            >
              <Text className="text-warm-700 dark:text-warm-200 font-semibold">Text einfügen</Text>
            </Pressable>
          </View>
        )}

        {/* ── Error ── */}
        {error && (
          <View className="mt-4 bg-red-50 border border-red-200 rounded-xl p-4">
            <View className="flex-row items-start gap-3">
              <AlertCircle size={18} color="#dc2626" />
              <View className="flex-1">
                <Text className="text-red-700 text-sm leading-relaxed">{error}</Text>
                {errorHint && errorHint !== 'byok' && (
                  <Text className="text-red-600 text-sm leading-relaxed mt-2">{errorHint}</Text>
                )}
              </View>
              <View className="flex-row gap-2">
                <Pressable
                  onPress={() => {
                    if (Platform.OS === 'web') {
                      navigator.clipboard?.writeText(error ?? '').then(() => {
                        setErrorCopied(true);
                        setTimeout(() => setErrorCopied(false), 2000);
                      }).catch(() => {});
                    }
                  }}
                >
                  <Copy size={16} color={errorCopied ? '#16a34a' : '#dc2626'} />
                </Pressable>
                <Pressable onPress={() => setError(null)}>
                  <X size={16} color="#dc2626" />
                </Pressable>
              </View>
            </View>
            <View className="mt-3 flex-row gap-2">
              <Pressable
                onPress={reset}
                className="flex-1 border border-red-200 rounded-lg py-2 items-center"
              >
                <Text className="text-red-600 text-sm font-medium">Zurücksetzen</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  openBugReportModal({
                    reportType: 'import_failure',
                    sourceArea: 'import_error',
                    route: '/(tabs)/extract',
                    metadata: {
                      importMode: submittedModeRef.current,
                      jobId,
                      jobStatus: 'failed',
                      currentStage: stage,
                      errorMessage: error,
                      errorHint,
                      qualityWarnings,
                      lastFailureSnapshot,
                    },
                  });
                }}
                className="flex-1 border border-red-200 rounded-lg py-2 items-center bg-white"
              >
                <Text className="text-red-600 text-sm font-medium">Problem melden</Text>
              </Pressable>
              {errorHint === 'byok' && (
                <Pressable
                  onPress={() => router.push('/(tabs)/settings' as never)}
                  className="flex-1 bg-primary-500 rounded-lg py-2 items-center"
                >
                  <Text className="text-white text-sm font-medium">API-Key hinzufügen</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
