import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';

const LINKS = [
  { label: 'Impressum', href: '/impressum' },
  { label: 'Datenschutz', href: '/datenschutz' },
  { label: 'Nutzungsbedingungen', href: '/nutzungsbedingungen' },
] as const;

// Fixed footer: the legal pages must be directly reachable from every page.
// `onNavigate` runs first, so a full-screen modal can close itself.
export function LegalFooter({ onNavigate }: { onNavigate?: () => void } = {}) {
  return (
    <View className="flex-row flex-wrap justify-center gap-x-5 border-t border-warm-200 bg-warm-50 px-3 dark:border-warm-700 dark:bg-espresso-900">
      {LINKS.map(({ label, href }) => (
        <Pressable
          key={href}
          onPress={() => {
            onNavigate?.();
            router.push(href);
          }}
          accessibilityRole="link"
          className="py-2"
        >
          <Text className="text-xs text-warm-600 underline dark:text-warm-300">{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// `screenLayout` for the tab navigator: the footer sits above the tab bar.
export function tabScreenLayout({ children }: { children: ReactElement }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>{children}</View>
      <LegalFooter />
    </View>
  );
}

// `screenLayout` for the root stack. The tab group renders its own footer.
export function stackScreenLayout({ route, children }: { route: { name: string }; children: ReactElement }) {
  if (route.name === '(tabs)') return children;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>{children}</View>
      <SafeAreaView edges={['bottom']} className="bg-warm-50 dark:bg-espresso-900">
        <LegalFooter />
      </SafeAreaView>
    </View>
  );
}
