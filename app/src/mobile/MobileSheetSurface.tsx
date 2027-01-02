import { Overlay, Text, View, type JSX } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { Action, row } from '../components/kit';
import { Icon, type Glyph } from '../components/icons';
import { EASE_OUT_QUINT, MOTION_FAST, MOTION_NORMAL, useEntered } from '../design/motion';

/**
 * Shared mobile bottom sheet surface for M-A1 Frosted Titanium:
 * 20px continuous top corners, 36x4 drag handle, blurred scrim, and smooth entrance motion.
 */
export function MobileSheetSurface(props: {
  testID: string;
  title: string;
  icon?: Glyph;
  closeId?: string;
  maxHeight?: `${number}%`;
  headerRight?: JSX.Element;
  close: () => void;
  children?: JSX.Element;
}) {
  const entered = useEntered();
  return (
    <Overlay
      onCancel={props.close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#0000007A',
        backdropFilter: 'blur(10px)',
        justifyContent: 'flex-end',
        opacity: entered() ? 1 : 0,
        transitionProperty: 'opacity',
        transitionDuration: MOTION_FAST,
        transitionTimingFunction: EASE_OUT_QUINT,
      }}
    >
      <View
        onPress={props.close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID={props.testID}
        style={{
          width: '100%',
          maxHeight: props.maxHeight ?? '84%',
          backgroundColor: colors().card,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          borderCurve: 'continuous',
          borderTopWidth: 1,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowLg,
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: 22,
          gap: 12,
          opacity: entered() ? 1 : 0,
          transform: [{ translateY: entered() ? 0 : 18 }],
          transitionProperty: 'opacity, transform',
          transitionDuration: MOTION_NORMAL,
          transitionTimingFunction: EASE_OUT_QUINT,
        }}
      >
        <View style={{ alignItems: 'center', paddingBottom: 2 }}>
          <View
            style={{
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors().lineStrong,
            }}
          />
        </View>
        <View style={{ ...row, gap: 8, paddingBottom: 2 }}>
          <If when={props.icon}>
            {(ic) => <Icon name={ic()} size={15} color={colors().secondary} />}
          </If>
          <Text
            style={{
              flex: 1,
              fontSize: 15,
              fontWeight: 700,
              color: colors().ink,
              letterSpacing: -0.2,
              numberOfLines: 1,
            }}
          >
            {props.title}
          </Text>
          {props.headerRight}
          <Action
            size="xs"
            compact
            variant="ghost"
            icon="close"
            id={props.closeId}
            text={t('common.close')}
            on={props.close}
          />
        </View>
        {props.children}
      </View>
    </Overlay>
  );
}
