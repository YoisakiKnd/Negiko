import { Scroll, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon } from '../components/icons';
import { row } from '../components/kit';
import { StatusDot } from '../design/Primitives';
import { safeTestId, type MachineOption } from './types';

export function MachineColumn(p: {
  compact: boolean;
  groups: () => { id: 'cloud' | 'remote' | 'local'; label: string; items: MachineOption[] }[];
  selectedKey: () => string | undefined;
  onSelect: (m: MachineOption) => void;
}) {
  return (
    <View
      testID="launcher-col-machines"
      style={{
        width: p.compact ? 190 : 252,
        flexShrink: 0,
        minHeight: 0,
        borderRightWidth: 1,
        borderColor: colors().line,
      }}
    >
      <View
        style={{
          ...row,
          height: 36,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 8,
        }}
      >
        <Text style={{ fontSize: 10.5, fontWeight: 700, color: colors().muted }}>01</Text>
        <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>
          {t('launcher.stepMachine')}
        </Text>
      </View>
      <Scroll
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
      >
        <Each of={p.groups()} key={(g) => g.id}>
          {(grp) => (
            <View style={{ gap: 2, marginBottom: 6 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: colors().muted,
                  letterSpacing: 0.4,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                {grp().label}
              </Text>
              <Each of={grp().items} key={(m) => m.key}>
                {(item) => {
                  const active = () => p.selectedKey() === item().key;
                  const disabled = () => !item().online || item().locked;
                  const testId = () =>
                    item().sshHost
                      ? 'launcher-machine-ssh-' + safeTestId(item().sshHost!.id)
                      : 'launcher-machine-' + safeTestId(item().nodeId);
                  return (
                    <View
                      role="button"
                      testID={testId()}
                      accessibilityLabel={item().name}
                      onPress={() => p.onSelect(item())}
                      hoverStyle={disabled() ? undefined : { backgroundColor: colors().hover }}
                      style={{
                        ...row,
                        minHeight: 40,
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        gap: 9,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        opacity: disabled() ? 0.42 : 1,
                        cursor: disabled() ? 'not-allowed' : 'pointer',
                      }}
                    >
                      <View style={{ width: 18, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon
                          name={item().icon}
                          size={14}
                          color={active() ? colors().ink : colors().secondary}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <View style={{ ...row, gap: 5 }}>
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12.5,
                              fontWeight: active() ? 600 : 500,
                              color: active() ? colors().ink : colors().secondary,
                              numberOfLines: 1,
                            }}
                          >
                            {item().name}
                          </Text>
                          <StatusDot tone={item().online ? 'online' : 'idle'} size={5} />
                        </View>
                        <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                          {item().subtitle}
                        </Text>
                      </View>
                      <Icon name="chevronRight" size={12} color={colors().muted} />
                    </View>
                  );
                }}
              </Each>
            </View>
          )}
        </Each>
      </Scroll>
    </View>
  );
}
