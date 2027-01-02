import { Overlay, View, type JSX } from 'nsh';
import { colors } from '../theme';
import { useTitleBar } from '../components/Chrome';
import { radiusTokens } from './tokens';
import { EASE_FLUID, MOTION_NORMAL, SPRING_SILKY, useEntered } from './motion';

export type ModalVariant = 'modal' | 'sheet' | 'hud';
type SizeValue = number | `${number}%`;

/**
 * Unified frosted-glass floating overlay container used across Command HUD,
 * Launcher, Settings, dialogs, and sheets, with smooth native entrance motion.
 */
export function ModalSurface(p: {
  variant?: ModalVariant;
  testID?: string;
  maxWidth?: number;
  maxHeight?: SizeValue;
  width?: SizeValue;
  height?: SizeValue;
  borderColor?: string;
  padding?: number;
  gap?: number;
  onClose: () => void;
  children?: JSX.Element;
}) {
  const tb = useTitleBar();
  const entered = useEntered();
  const variant = p.variant ?? 'modal';
  const isHud = variant === 'hud';
  const defaultMaxWidth = isHud ? 620 : variant === 'sheet' ? 720 : 500;

  return (
    <Overlay
      onCancel={p.onClose}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: isHud ? '#00000066' : '#0000007A',
        backdropFilter: isHud ? 'blur(10px)' : 'blur(8px)',
        padding: 20,
        paddingTop: isHud ? 76 : Math.max(20, (tb().height || 0) + 6),
        alignItems: 'center',
        justifyContent: isHud ? 'flex-start' : 'center',
        opacity: entered() ? 1 : 0,
        transitionProperty: 'opacity',
        transitionDuration: MOTION_NORMAL,
        transitionTimingFunction: EASE_FLUID,
      }}
    >
      <View
        onPress={p.onClose}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID={p.testID}
        style={{
          width: p.width ?? '100%',
          maxWidth: p.maxWidth ?? defaultMaxWidth,
          height: p.height,
          maxHeight: p.maxHeight ?? (isHud ? '74%' : '92%'),
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: p.borderColor ?? colors().lineStrong,
          borderRadius: radiusTokens().modal,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
          padding: p.padding ?? 0,
          gap: p.gap ?? 0,
          opacity: entered() ? 1 : 0,
          transform: [
            { scale: entered() ? 1 : 0.965 },
            { translateY: entered() ? 0 : isHud ? -8 : 8 },
          ],
          transitionProperty: 'opacity, transform',
          transitionTimingFunction: SPRING_SILKY,
        }}
      >
        {p.children}
      </View>
    </Overlay>
  );
}
