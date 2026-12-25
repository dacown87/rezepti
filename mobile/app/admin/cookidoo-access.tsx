import { useCallback, useEffect, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChefHat, Trash2 } from '@/components/icons';
import {
  fetchCookidooAccess,
  grantCookidooAccess,
  revokeCookidooAccess,
  type CookidooAccessGrant,
} from '@/utils/admin';
import { ApiRequestError } from '@/utils/api';
import { confirmDestructive } from '@/utils/confirm';

export default function CookidooAccessScreen() {
  const [grants, setGrants] = useState<CookidooAccessGrant[] | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (action: () => Promise<CookidooAccessGrant[]>) => {
    setBusy(true);
    setError(null);
    try {
      setGrants(await action());
      return true;
    } catch (reason) {
      if (reason instanceof ApiRequestError) {
        setError(reason.code === 'admin_required' ? 'Diese Fläche ist nur für Admins freigeschaltet.' : reason.message);
      } else {
        setError('Cookidoo-Freischaltungen sind gerade nicht verfügbar.');
      }
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run(fetchCookidooAccess);
  }, [run]);

  const handleGrant = async () => {
    if (await run(() => grantCookidooAccess(email.trim()))) setEmail('');
  };

  const handleRevoke = (grant: CookidooAccessGrant) => {
    confirmDestructive(
      'Freischaltung entziehen',
      `${grant.email ?? grant.userId} kann Cookidoo dann nicht mehr nutzen. Gespeicherte und für Haushalte freigegebene Cookidoo-Zugangsdaten dieses Kontos werden gelöscht.`,
      'Entziehen',
      () => void run(() => revokeCookidooAccess(grant.userId)),
    );
  };

  const grantDisabled = busy || !email.trim();

  return (
    <SafeAreaView className="flex-1 bg-warm-50 dark:bg-espresso-900">
      <ScrollView className="flex-1" contentContainerClassName="px-4 py-6 pb-10">
        <View className="mb-6">
          <View className="flex-row items-center mb-2">
            <ChefHat size={20} color="#8B7355" />
            <Text className="text-2xl font-bold text-warm-900 dark:text-warm-50 ml-2">Cookidoo-Freischaltung</Text>
          </View>
          <Text className="text-warm-500 dark:text-warm-400">
            Cookidoo ist für alle Konten aus. Nur die Konten in dieser Liste können es verbinden und nutzen.
          </Text>
        </View>

        {error && (
          <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-red-200 p-4 mb-4">
            <Text className="text-sm text-red-700">{error}</Text>
          </View>
        )}

        <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 p-5 mb-4">
          <Text className="text-sm font-medium text-warm-700 dark:text-warm-200 mb-2">E-Mail des Kontos</Text>
          <TextInput
            className="border border-warm-200 dark:border-warm-700 rounded-xl px-4 py-3 text-sm text-warm-900 dark:text-warm-50 mb-3"
            value={email}
            onChangeText={setEmail}
            placeholder="name@example.de"
            placeholderTextColor="#9E8878"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <TouchableOpacity
            onPress={handleGrant}
            disabled={grantDisabled}
            className={`items-center rounded-xl py-3 ${grantDisabled ? 'bg-blue-300' : 'bg-blue-600'}`}
          >
            <Text className="text-white font-semibold text-sm">Freischalten</Text>
          </TouchableOpacity>
        </View>

        <View className="bg-white dark:bg-espresso-800 rounded-2xl border border-warm-200 dark:border-warm-700 p-5">
          <Text className="text-base font-semibold text-warm-800 dark:text-warm-100 mb-3">Freigeschaltete Konten</Text>
          {busy && <ActivityIndicator size="small" color="#C84B31" />}
          {grants?.length === 0 && (
            <Text className="text-sm text-warm-500 dark:text-warm-400">Noch kein Konto freigeschaltet.</Text>
          )}
          {grants?.map((grant) => (
            <View key={grant.userId} className="flex-row items-center py-2">
              <Text className="flex-1 text-sm text-warm-800 dark:text-warm-100">{grant.email ?? grant.userId}</Text>
              <TouchableOpacity
                onPress={() => handleRevoke(grant)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`Freischaltung für ${grant.email ?? grant.userId} entziehen`}
                className="p-2"
              >
                <Trash2 size={16} color="#DC2626" />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
