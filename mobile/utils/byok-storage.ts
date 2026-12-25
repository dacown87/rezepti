import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

/** SecureStore key of the user's own Groq API key (BYOK). */
export const SECURE_KEY_GROQ = 'groq_key';

// expo-secure-store has no web implementation. In the browser the key sits in
// localStorage, like the sign-in session.
const WEB_KEY = `recipedeck-byok:${SECURE_KEY_GROQ}`;

export async function getGroqKey(): Promise<string | null> {
  try {
    if (Platform.OS === 'web') return await AsyncStorage.getItem(WEB_KEY);
    const SecureStore = await import('expo-secure-store');
    return await SecureStore.getItemAsync(SECURE_KEY_GROQ);
  } catch {
    return null;
  }
}

export async function saveGroqKey(key: string): Promise<void> {
  if (Platform.OS === 'web') return AsyncStorage.setItem(WEB_KEY, key);
  const SecureStore = await import('expo-secure-store');
  await SecureStore.setItemAsync(SECURE_KEY_GROQ, key);
}

export async function removeGroqKey(): Promise<void> {
  if (Platform.OS === 'web') return AsyncStorage.removeItem(WEB_KEY);
  const SecureStore = await import('expo-secure-store');
  await SecureStore.deleteItemAsync(SECURE_KEY_GROQ);
}
