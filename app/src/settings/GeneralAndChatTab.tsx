import { signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { appLocale, setAppLocale, t, type AppLocale } from '../i18n';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, Segments, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';

export function GeneralTab(props: { w: Workspace }) {
  const { w } = props;
  const s = () => w.v7Settings().general;
  const thresholds = ['80', '85', '90', '95'];
  const modelChoices = () =>
    w.choices.map((c) => `${c.provider.provider_id}:${c.model}`);
  const harnessChoices = () => {
    const names = new Set<string>(['codex', 'claude', 'pi']);
    for (const n of w.nodes) {
      for (const a of n.agents) names.add(a);
    }
    return [...names];
  };
  const customToolModel = signal(s().tool_model ?? '');
  const customVisionModel = signal(s().vision_model ?? '');

  return (
    <View testID="settings-page-general" style={{ gap: 14 }}>
      {/* Language & Startup */}
      <View style={card}>
        <Text style={label}>{t('settings.language')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <Segments
            items={['zh-CN', 'en']}
            labels={{ 'zh-CN': '简体中文', en: 'English' }}
            value={appLocale()}
            set={(v) => setAppLocale(v as AppLocale)}
          />
        </View>
        <Text style={{ ...label, paddingTop: 4 }}>{t('general.startupView')}</Text>
        <Segments
          items={['last', 'Bot', 'Studio']}
          labels={{
            last: t('general.startupLast'),
            Bot: t('nav.bot'),
            Studio: t('nav.studio'),
          }}
          value={s().startup_view}
          set={(v) =>
            void w.patchV7Settings({
              general: { startup_view: v as 'last' | 'Bot' | 'Studio' },
            })
          }
        />
      </View>

      {/* Tool Model & Vision Model */}
      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="sparkles" size={14} color={colors().jade} />
          <Text style={label}>{t('general.modelsSection')}</Text>
        </View>
        <Text style={{ fontSize: 12, color: colors().secondary }}>{t('general.toolModel')}</Text>
        <Text style={{ fontSize: 11.5, color: colors().muted }}>{t('general.toolModelHint')}</Text>
        <View style={{ ...wrap, gap: 6 }}>
          <Action
            size="xs"
            variant="subtle"
            id="tool-model-auto"
            active={!s().tool_model}
            text={t('common.auto')}
            on={() => {
              customToolModel.set('');
              void w.patchV7Settings({ general: { tool_model: null } });
            }}
          />
          <Each of={modelChoices()} key={(m) => m}>
            {(m) => (
              <Action
                size="xs"
                variant="subtle"
                id={'tool-model-' + m().replace(/:/g, '-')}
                active={s().tool_model === m()}
                text={m()}
                on={() => {
                  customToolModel.set(m());
                  void w.patchV7Settings({ general: { tool_model: m() } });
                }}
              />
            )}
          </Each>
        </View>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="general-tool-model-input"
              title="provider:model"
              value={customToolModel}
              placeholder="openai:gpt-4o-mini"
              submit={() =>
                void w.patchV7Settings({
                  general: { tool_model: customToolModel().trim() || null },
                })
              }
            />
          </View>
          <Action
            size="xs"
            primary
            id="save-tool-model"
            text={t('common.save')}
            on={() =>
              void w.patchV7Settings({
                general: { tool_model: customToolModel().trim() || null },
              })
            }
          />
        </View>

        <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 4 }} />
        <Flag
          id="general-vision-switch"
          text={t('general.visionSwitch')}
          checked={s().vision_enabled}
          set={(vision_enabled) => void w.patchV7Settings({ general: { vision_enabled } })}
        />
        <If when={s().vision_enabled}>
          <View style={{ ...row, gap: 6 }}>
            <View style={{ flex: 1 }}>
              <Field
                id="general-vision-model-input"
                title={t('general.visionModel')}
                value={customVisionModel}
                placeholder="openai:gpt-4o"
                submit={() =>
                  void w.patchV7Settings({
                    general: { vision_model: customVisionModel().trim() || null },
                  })
                }
              />
            </View>
            <Action
              size="xs"
              primary
              id="save-vision-model"
              text={t('common.save')}
              on={() =>
                void w.patchV7Settings({
                  general: { vision_model: customVisionModel().trim() || null },
                })
              }
            />
          </View>
        </If>

        <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 4 }} />
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('general.defaultHarness')}
        </Text>
        <View style={{ ...wrap, gap: 6 }}>
          <Each of={harnessChoices()} key={(h) => h}>
            {(h) => (
              <Action
                size="xs"
                variant="subtle"
                active={s().default_harness === h()}
                text={h()}
                on={() => void w.patchV7Settings({ general: { default_harness: h() } })}
              />
            )}
          </Each>
        </View>
      </View>

      {/* Keep Awake & Monitor Alerts */}
      <View style={card}>
        <Text style={label}>{t('settings.monitorSection')}</Text>
        <Flag
          id="general-keep-awake"
          text={t('general.keepAwake')}
          checked={s().keep_awake}
          set={(keep_awake) => void w.patchV7Settings({ general: { keep_awake } })}
        />
        <Text style={{ fontSize: 11.5, color: colors().muted }}>{t('general.keepAwakeHint')}</Text>
        <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
        <Flag
          id="settings-monitor-alert-toggle"
          text={t('monitor.alertToggle', { pct: w.monitorAlertThreshold() })}
          checked={w.monitorAlertsEnabled()}
          set={(v) => w.monitorAlertsEnabled.set(v)}
        />
        <View style={{ ...row, gap: 8, paddingTop: 4 }}>
          <Text style={{ fontSize: 12, color: colors().secondary }}>
            {t('settings.monitorThreshold')}
          </Text>
          <Segments
            size="xs"
            items={thresholds}
            labels={{ '80': '80%', '85': '85%', '90': '90%', '95': '95%' }}
            value={String(w.monitorAlertThreshold())}
            set={(v) => w.monitorAlertThreshold.set(Number(v))}
          />
        </View>
      </View>
    </View>
  );
}

export function ChatAndStudioTab(props: { w: Workspace }) {
  const { w } = props;
  const c = () => w.v7Settings().chat;
  const shellPath = signal(c().default_shell || '/bin/zsh');

  return (
    <View testID="settings-page-chat-studio" style={{ gap: 14 }}>
      <View style={card}>
        <Text style={label}>{t('chat.interactionSection')}</Text>
        <Text style={{ fontSize: 12, color: colors().secondary }}>{t('chat.sendKey')}</Text>
        <Segments
          items={['enter', 'mod_enter']}
          labels={{
            enter: t('chat.sendEnter'),
            mod_enter: t('chat.sendModEnter'),
          }}
          value={c().send_key}
          set={(v) =>
            void w.patchV7Settings({ chat: { send_key: v as 'enter' | 'mod_enter' } })
          }
        />
        <Flag
          id="chat-fold-thinking"
          text={t('chat.foldThinking')}
          checked={c().fold_thinking}
          set={(fold_thinking) => void w.patchV7Settings({ chat: { fold_thinking } })}
        />
        <Text style={{ fontSize: 12, color: colors().secondary }}>{t('chat.toolExpand')}</Text>
        <Segments
          items={['commands_only', 'collapsed', 'auto']}
          labels={{
            commands_only: t('chat.toolExpand.commands_only'),
            collapsed: t('chat.toolExpand.collapsed'),
            auto: t('chat.toolExpand.auto'),
          }}
          value={c().tool_expand}
          set={(v) =>
            void w.patchV7Settings({
              chat: { tool_expand: v as 'commands_only' | 'collapsed' | 'auto' },
            })
          }
        />
        <Flag
          id="chat-copy-on-select"
          text={t('chat.copyOnSelect')}
          checked={c().copy_on_select}
          set={(copy_on_select) => void w.patchV7Settings({ chat: { copy_on_select } })}
        />
      </View>

      <View style={card}>
        <Text style={label}>{t('chat.contextSection')}</Text>
        <Text style={{ fontSize: 12, color: colors().secondary }}>{t('chat.autoCompact')}</Text>
        <Segments
          items={['70', '80', '90']}
          labels={{ '70': '70%', '80': '80%', '90': '90%' }}
          value={String(c().auto_compact_pct)}
          set={(v) =>
            void w.patchV7Settings({ chat: { auto_compact_pct: Number(v) as 70 | 80 | 90 } })
          }
        />
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('chat.inflightBehavior')}
        </Text>
        <Segments
          items={['follow_up', 'steer']}
          labels={{
            follow_up: t('chat.inflightFollowUp'),
            steer: t('chat.inflightSteer'),
          }}
          value={c().inflight_behavior}
          set={(v) =>
            void w.patchV7Settings({
              chat: { inflight_behavior: v as 'follow_up' | 'steer' },
            })
          }
        />
      </View>

      <View style={card}>
        <Text style={label}>{t('chat.terminalSection')}</Text>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="chat-default-shell"
              title={t('chat.defaultShell')}
              value={shellPath}
              placeholder="/bin/zsh"
              submit={() =>
                void w.patchV7Settings({ chat: { default_shell: shellPath().trim() } })
              }
            />
          </View>
          <Action
            size="xs"
            primary
            text={t('common.save')}
            on={() => void w.patchV7Settings({ chat: { default_shell: shellPath().trim() } })}
          />
        </View>
        <Flag
          id="chat-cursor-blink"
          text={t('chat.cursorBlink')}
          checked={c().cursor_blink}
          set={(cursor_blink) => void w.patchV7Settings({ chat: { cursor_blink } })}
        />
        <Flag
          id="chat-confirm-close"
          text={t('chat.confirmClose')}
          checked={c().confirm_close_terminal}
          set={(confirm_close_terminal) =>
            void w.patchV7Settings({ chat: { confirm_close_terminal } })
          }
        />
      </View>
    </View>
  );
}
