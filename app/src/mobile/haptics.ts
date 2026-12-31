import { Haptics, type HapticImpact, type HapticNotification } from 'nsh/mobile';

export function hapticSelection() {
  try {
    Haptics.selection();
  } catch {
    /* ignore on platforms without haptics */
  }
}

export function hapticImpact(style: HapticImpact = 'light') {
  try {
    Haptics.impact(style);
  } catch {
    /* ignore on platforms without haptics */
  }
}

export function hapticNotify(kind: HapticNotification = 'success') {
  try {
    Haptics.notification(kind);
  } catch {
    /* ignore on platforms without haptics */
  }
}
