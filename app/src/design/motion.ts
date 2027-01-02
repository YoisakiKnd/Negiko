import { signal, type ViewStyle } from 'nsh';

// Fluid native curves & critically damped GPU spring physics
export const EASE_FLUID = 'cubic-bezier(0.16, 1, 0.3, 1)' as const;
export const EASE_OUT_QUINT = EASE_FLUID;
export const SPRING_SILKY = 'spring(280, 32)' as const;
export const SPRING_TACTILE = 'spring(380, 34)' as const;
export const SPRING_SNAPPY = SPRING_TACTILE;

export const MOTION_FAST = 180;
export const MOTION_NORMAL = 240;
export const MOTION_SLOW = 300;

export const PRESS_SCALE: ViewStyle = {
  opacity: 0.84,
  transform: [{ scale: 0.975 }],
};

export const PULSE_ANIMATION = {
  animationName: 'pulse' as const,
  animationDuration: '1.5s' as const,
  animationIterationCount: 'infinite' as const,
  animationFrameRate: 24,
};

export const CARET_PULSE = {
  animationName: 'pulse' as const,
  animationDuration: '1s' as const,
  animationIterationCount: 'infinite' as const,
  animationFrameRate: 20,
};

/**
 * Triggers a silky entrance animation on the microtask right after mount so
 * initial layout & testID hit-testing remain 100% immediate.
 */
export function useEntered() {
  const entered = signal(false);
  queueMicrotask(() => entered.set(true));
  return entered;
}

/**
 * Returns a view style transition for smooth fluid page/view swaps.
 */
export function fluidEnterStyle(entered: boolean, offsetY = 4, scale = 1): ViewStyle {
  return {
    opacity: entered ? 1 : 0.01,
    transform:
      scale !== 1
        ? [{ translateY: entered ? 0 : offsetY }, { scale: entered ? 1 : scale }]
        : [{ translateY: entered ? 0 : offsetY }],
    transitionProperty: 'opacity, transform',
    transitionTimingFunction: SPRING_SILKY,
  };
}
