import { Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Action } from '../components/kit';
import { Icon } from '../components/icons';
import { FluidReveal } from '../design/Primitives';
import { hapticSelection } from './haptics';

/**
 * Clean onboarding card shown on Inbox / Bots / Studio when a fresh mobile install
 * has neither signed into a Cloud Hub nor paired with any computer yet.
 */
export function MobileConnectGuideCard(props: { w: Workspace }) {
  const { w } = props;
  return (
    <FluidReveal
      testID="mobile-connect-guide-card"
      offsetY={6}
      style={{
        marginVertical: 20,
        paddingHorizontal: 18,
        paddingVertical: 24,
        borderRadius: 16,
        borderCurve: 'continuous',
        backgroundColor: colors().card,
        borderWidth: 1,
        borderColor: colors().line,
        alignItems: 'center',
        gap: 10,
      }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 12,
          borderCurve: 'continuous',
          backgroundColor: colors().subtle,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name="cloud" size={20} color={colors().ink} />
      </View>
      <Text
        style={{
          fontSize: 15,
          fontWeight: 600,
          color: colors().ink,
          textAlign: 'center',
        }}
      >
        {t('mobile.connectGuideTitle')}
      </Text>
      <Text
        style={{
          fontSize: 12.5,
          color: colors().muted,
          textAlign: 'center',
          lineHeight: 18,
        }}
      >
        {t('mobile.connectGuideDesc')}
      </Text>
      <View style={{ paddingTop: 4 }}>
        <Action
          primary
          size="sm"
          icon="users"
          id="mobile-go-connect-btn"
          text={t('mobile.connectGuideBtn')}
          on={() => {
            hapticSelection();
            w.mobileTab.set('nodes');
          }}
        />
      </View>
    </FluidReveal>
  );
}
