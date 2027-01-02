import { Scroll, Text, View, type Signal } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { NativeAgentCatalogEntry } from '../types';
import { BoxCheck, Segments, row } from '../components/kit';
import { Icon, SessionIcon } from '../components/icons';
import { monoFont } from '../design/tokens';
import { friendlyAgentLabel, safeTestId, type MachineOption } from './types';

export function HarnessColumn(p: {
  compact: boolean;
  hasAnchor: boolean;
  selectedMachine: () => MachineOption | null;
  selectedPath: Signal<string>;
  harness: Signal<string>;
  modeOverrides: Signal<Record<string, 'native_pty' | 'structured'>>;
  isolateWorktree: Signal<boolean>;
  worktreeName: Signal<string>;
  initialPrompt: Signal<string>;
  shellOverride: Signal<string>;
  promptFocused: Signal<boolean>;
  catalog: () => NativeAgentCatalogEntry[];
  nativeEntryForAgent: (agentId: string) => NativeAgentCatalogEntry | null;
  agentModeFor: (agentId: string) => 'native_pty' | 'structured';
  isSelectedGitRepo: () => boolean;
  onSubmit: () => void;
}) {
  const selectedAgentId = () => (p.harness().startsWith('agent:') ? p.harness().slice(6) : null);

  return (
    <View
      testID="launcher-col-launch"
      style={{ width: p.compact ? 240 : 308, flexShrink: 0, minHeight: 0 }}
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
        <Text style={{ fontSize: 10.5, fontWeight: 700, color: colors().muted }}>03</Text>
        <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>
          {t('launcher.stepLaunch')}
        </Text>
      </View>

      <Scroll
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
      >
        <View
          role="button"
          testID="launcher-item-term"
          accessibilityLabel={t('launcher.itemTerm')}
          onPress={() => p.harness.set('term')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            minHeight: 34,
            paddingHorizontal: 9,
            paddingVertical: 4,
            gap: 9,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: p.harness() === 'term' ? colors().activeRow : 'transparent',
            cursor: 'pointer',
          }}
        >
          <View style={{ width: 20, alignItems: 'center' }}>
            <Icon name="terminal" size={16} color={p.harness() === 'term' ? colors().ink : colors().secondary} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ fontSize: 12.5, fontWeight: 600, color: p.harness() === 'term' ? colors().ink : colors().secondary }}>
              {t('launcher.itemTerm')}
            </Text>
            <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
              {t('launcher.itemTermSub')}
            </Text>
          </View>
        </View>

        <Each of={p.selectedMachine()?.node.agents ?? []} key={(a) => a}>
          {(agentId) => {
            const key = () => 'agent:' + agentId();
            const active = () => p.harness() === key();
            const labelText = () => friendlyAgentLabel(agentId(), p.catalog());
            const native = () => p.nativeEntryForAgent(agentId());
            const subText = () =>
              native()
                ? native()!.default_mode === 'native_pty'
                  ? t('launcher.agentDefaultNative')
                  : t('launcher.agentDefaultChat')
                : t('launcher.agentDefaultChat');
            return (
              <View
                role="button"
                testID={'launcher-item-agent-' + safeTestId(agentId())}
                accessibilityLabel={labelText()}
                onPress={() => p.harness.set(key())}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  minHeight: 34,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  gap: 9,
                  borderRadius: 7,
                  borderCurve: 'continuous',
                  backgroundColor: active() ? colors().activeRow : 'transparent',
                  cursor: 'pointer',
                }}
              >
                <SessionIcon kind="acp" name={agentId()} size={15} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: 600, color: active() ? colors().ink : colors().secondary, numberOfLines: 1 }}>
                    {labelText()}
                  </Text>
                  <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                    {subText()}
                  </Text>
                </View>
              </View>
            );
          }}
        </Each>

        <If when={!p.hasAnchor}>
          <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 6 }} />
          <View
            role="button"
            testID="launcher-item-pin"
            accessibilityLabel={t('launcher.itemPin')}
            onPress={() => p.harness.set('pin')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              minHeight: 34,
              paddingHorizontal: 9,
              paddingVertical: 4,
              gap: 9,
              borderRadius: 7,
              borderCurve: 'continuous',
              backgroundColor: p.harness() === 'pin' ? colors().activeRow : 'transparent',
              cursor: 'pointer',
            }}
          >
            <View style={{ width: 20, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="pin" size={14} color={p.harness() === 'pin' ? colors().ink : colors().secondary} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ fontSize: 12.5, fontWeight: 600, color: p.harness() === 'pin' ? colors().ink : colors().secondary }}>
                {t('launcher.itemPin')}
              </Text>
              <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                {t('launcher.itemPinSub')}
              </Text>
            </View>
          </View>
        </If>
      </Scroll>

      <View style={{ padding: 12, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
        <If when={selectedAgentId()}>
          {(aid) => {
            const native = () => p.nativeEntryForAgent(aid());
            const curMode = () => p.agentModeFor(aid());
            const agentLabel = () => friendlyAgentLabel(aid(), p.catalog());
            return (
              <View style={{ gap: 8 }}>
                <If when={native()}>
                  <Segments
                    size="xs"
                    items={['native_pty', 'structured']}
                    labels={{ native_pty: t('launcher.modeNative'), structured: t('launcher.modeStructured') }}
                    testIDs={{ native_pty: 'launcher-mode-native', structured: 'launcher-mode-structured' }}
                    value={curMode()}
                    set={(val) =>
                      p.modeOverrides.update((prev) => ({
                        ...prev,
                        [aid()]: val as 'native_pty' | 'structured',
                      }))
                    }
                  />
                </If>
                <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
                  {curMode() === 'native_pty'
                    ? t('launcher.modeNativeDesc', { name: agentLabel() })
                    : t('launcher.modeStructuredDesc')}
                </Text>
                <If when={!p.selectedMachine()?.sshHost}>
                  <View
                    role="button"
                    testID="launcher-worktree-flag"
                    onPress={() => { if (p.isSelectedGitRepo()) p.isolateWorktree.update((v) => !v); }}
                    style={{ ...row, gap: 8, opacity: p.isSelectedGitRepo() ? 1 : 0.45, cursor: p.isSelectedGitRepo() ? 'pointer' : 'not-allowed' }}
                  >
                    <BoxCheck
                      testID="launcher-worktree-check"
                      accessibilityLabel={t('launcher.worktreeToggle')}
                      checked={p.isolateWorktree() && p.isSelectedGitRepo()}
                      onChange={(e) => { if (p.isSelectedGitRepo()) p.isolateWorktree.set(e.checked); }}
                    />
                    <Text style={{ flex: 1, fontSize: 11.5, color: colors().secondary }}>
                      {p.isSelectedGitRepo() ? t('launcher.worktreeToggle') : t('launcher.worktreeNotGit')}
                    </Text>
                  </View>
                  <If when={p.isolateWorktree() && p.isSelectedGitRepo()}>
                    <Input
                      testID="launcher-worktree-name"
                      value={p.worktreeName()}
                      placeholder={t('launcher.worktreeNamePlaceholder')}
                      onChange={(e) => p.worktreeName.set(e.value)}
                      onFocus={() => p.promptFocused.set(true)}
                      onBlur={() => p.promptFocused.set(false)}
                      style={{
                        height: 30,
                        fontSize: 11.5,
                        paddingHorizontal: 8,
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        backgroundColor: colors().subtle,
                        color: colors().ink,
                        placeholderColor: colors().muted,
                      }}
                    />
                  </If>
                </If>
                <Input
                  testID="launcher-initial-prompt"
                  multiline
                  value={p.initialPrompt()}
                  placeholder={t('launcher.initialPromptPlaceholder', { name: agentLabel() })}
                  onChange={(e) => p.initialPrompt.set(e.value)}
                  onFocus={() => p.promptFocused.set(true)}
                  onBlur={() => p.promptFocused.set(false)}
                  style={{
                    height: 54,
                    fontSize: 12,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                    backgroundColor: colors().subtle,
                    color: colors().ink,
                    placeholderColor: colors().muted,
                  }}
                />
              </View>
            );
          }}
        </If>

        <If when={p.harness() === 'term'}>
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
              {t('launcher.termDesc', { path: p.selectedPath() || '~' })}
            </Text>
            <If when={!p.selectedMachine()?.sshHost}>
              <Input
                testID="shell"
                value={p.shellOverride()}
                placeholder={t('studio.shellPath')}
                autoCorrect={false}
                autoCapitalize="none"
                onChange={(e) => p.shellOverride.set(e.value)}
                onFocus={() => p.promptFocused.set(true)}
                onBlur={() => p.promptFocused.set(false)}
                onSubmit={p.onSubmit}
                style={{
                  height: 30,
                  fontSize: 11.5,
                  fontFamily: monoFont(),
                  paddingHorizontal: 8,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  backgroundColor: colors().subtle,
                  color: colors().ink,
                  placeholderColor: colors().muted,
                }}
              />
            </If>
          </View>
        </If>

        <If when={p.harness() === 'pin'}>
          <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
            {t('launcher.pinDesc')}
          </Text>
        </If>
      </View>
    </View>
  );
}
