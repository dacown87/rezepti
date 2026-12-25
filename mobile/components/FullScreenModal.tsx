import type { ReactNode } from 'react';
import { Modal, View, type ModalProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LegalFooter } from '@/components/LegalFooter';

// A modal that covers the whole page. It hides the screen's footer, so it
// brings its own. Use this instead of `Modal` for anything but small dialogs.
export function FullScreenModal({
  onClose,
  children,
  ...props
}: Omit<ModalProps, 'children' | 'transparent' | 'onRequestClose'> & { onClose: () => void; children: ReactNode }) {
  return (
    <Modal animationType="slide" {...props} onRequestClose={onClose}>
      <View style={{ flex: 1 }}>{children}</View>
      <SafeAreaView edges={['bottom']} className="bg-warm-50 dark:bg-espresso-900">
        <LegalFooter onNavigate={onClose} />
      </SafeAreaView>
    </Modal>
  );
}
