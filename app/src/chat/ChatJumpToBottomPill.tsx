import { View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon } from '../components/icons';
import { EASE_OUT_QUINT, PRESS_SCALE, PULSE_ANIMATION } from '../design/motion';

/**
 * Floating centered jump-to-bottom pill rendered above the chat composer when scrolled up.
 */
export function ChatJumpToBottomPill(p: {
  visible: boolean;
  streaming?: boolean;
  onPress: () => void;
}) {
  const label = () => t('chat.jumpBottom');
  return (
    <View
      style={{
        position: 'absolute',
        bottom: 10,
        left: 0,
        right: 0,
        alignItems: 'center',
        pointerEvents: 'box-none',
        zIndex: 12,
      }}
    >
      <View
        role="button"
        testID="chat-jump-bottom-pill"
        accessibilityLabel={label()}
        onPress={p.onPress}
        hoverStyle={{ backgroundColor: colors().activeRow }}
        activeStyle={PRESS_SCALE}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          height: 28,
          paddingHorizontal: 10,
          gap: 5,
          borderRadius: 999,
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowSm,
          cursor: 'pointer',
          pointerEvents: p.visible ? 'auto' : 'none',
          opacity: p.visible ? 1 : 0,
          transform: [{ translateY: p.visible ? 0 : 8 }, { scale: p.visible ? 1 : 0.94 }],
          transitionProperty: 'opacity, transform, colors',
          transitionDuration: 170,
          transitionTimingFunction: EASE_OUT_QUINT,
        }}
      >
        <If when={p.streaming}>
          <View
            style={{
              width: 5,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: colors().agentGlow,
              ...PULSE_ANIMATION,
            }}
          />
        </If>
        <Icon name="chevronDown" size={13} color={colors().secondary} />
      </View>
    </View>
  );
}
