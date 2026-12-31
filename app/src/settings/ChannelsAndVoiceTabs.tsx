import { AudioPlayer, cleanup, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import {
  uuid,
  type ImChannelKind,
  type ImChannelProfile,
  type VoiceConfig,
  type VoiceDoctorReport,
  type VoiceSttDriver,
  type VoiceTtsDriver,
} from '../types';
import type { Workspace } from '../workspace';
import {
  Action,
  Field,
  Flag,
  PillSwitch,
  SectionBlock,
  Segments,
  StyledSlider,
  label,
  row,
  wrap,
} from '../components/kit';
import { Icon } from '../components/icons';

function safeId(raw: string): string {
  return raw.replace(/:/g, '-');
}

const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  stt_enabled: true,
  tts_enabled: true,
  auto_read_replies: false,
  stt_driver: 'local_whisper',
  tts_driver: 'system_native',
  stt_model: 'whisper-1',
  stt_language: 'zh',
  tts_model: 'tts-1',
  tts_voice: 'Tingting',
  tts_rate: 1.0,
};

// ═════════════════════════════════════════════════════════════════════════════
// CHANNELS TAB (External IM Channels: Telegram / Discord / Feishu / Webhook)
// Strictly flat P3 de-carded layout (zero nested box-inside-box cards)
// ═════════════════════════════════════════════════════════════════════════════

export function ChannelsTab(props: { w: Workspace }) {
  const { w } = props;
  const channels = signal<ImChannelProfile[]>([]);
  const editingId = signal<string | null>(null);
  const editorOpen = signal(false);

  const name = signal('');
  const kind = signal<ImChannelKind>('telegram');
  const enabled = signal(true);
  const tokenSecret = signal('TELEGRAM_BOT_TOKEN');
  const webhookUrl = signal('');
  const allowedSenders = signal('');
  const defaultChatId = signal('');
  const notifyCron = signal(true);
  const notifyApprovals = signal(false);

  const saving = signal(false);
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; detail: string; latencyMs: number } | null>(null);
  const errorMsg = signal('');

  const load = () => {
    void w
      .requestLocal({ op: 'channels.list' })
      .then((r) => {
        if (r.op === 'channels.entries') channels.set(r.channels);
      })
      .catch(() => {});
  };
  queueMicrotask(load);

  const openNew = () => {
    editingId.set(null);
    name.set('');
    kind.set('telegram');
    enabled.set(true);
    tokenSecret.set('TELEGRAM_BOT_TOKEN');
    webhookUrl.set('');
    allowedSenders.set('');
    defaultChatId.set('');
    notifyCron.set(true);
    notifyApprovals.set(false);
    testResult.set(null);
    errorMsg.set('');
    editorOpen.set(true);
  };

  const openEdit = (ch: ImChannelProfile) => {
    editingId.set(ch.id);
    name.set(ch.name);
    kind.set(ch.kind);
    enabled.set(ch.enabled);
    tokenSecret.set(ch.token_secret || '');
    webhookUrl.set(ch.webhook_url ?? '');
    allowedSenders.set(ch.allowed_senders.join(', '));
    defaultChatId.set(ch.default_chat_id ?? '');
    notifyCron.set(ch.notify_cron);
    notifyApprovals.set(ch.notify_approvals);
    testResult.set(null);
    errorMsg.set('');
    editorOpen.set(true);
  };

  const buildProfile = (): ImChannelProfile => ({
    target_kind: 'bot',
    connected: false,
    messages_handled: 0,
    ...channels().find((c) => c.id === editingId()),
    id: editingId() ?? uuid(),
    name: name().trim() || `${kind().toUpperCase()} Channel`,
    kind: kind(),
    enabled: enabled(),
    token_secret: tokenSecret().trim() || null,
    webhook_url: webhookUrl().trim() || null,
    allowed_senders: allowedSenders()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    default_chat_id: defaultChatId().trim() || null,
    notify_cron: notifyCron(),
    notify_approvals: notifyApprovals(),
  });

  const saveChannel = () => {
    if (saving()) return;
    saving.set(true);
    errorMsg.set('');
    const profile = buildProfile();
    void w
      .requestLocal({ op: 'channels.upsert', channel: profile })
      .then((r) => {
        if (r.op === 'channels.entries') {
          channels.set(r.channels);
        } else {
          channels.update((list) => {
            const idx = list.findIndex((c) => c.id === profile.id);
            return idx >= 0 ? list.map((c) => (c.id === profile.id ? profile : c)) : [...list, profile];
          });
        }
        editingId.set(profile.id);
      })
      .catch((e) => errorMsg.set(e instanceof Error ? e.message : String(e)))
      .finally(() => saving.set(false));
  };

  const toggleEnabled = (ch: ImChannelProfile, nextEnabled: boolean) => {
    const updated: ImChannelProfile = { ...ch, enabled: nextEnabled };
    void w
      .requestLocal({ op: 'channels.upsert', channel: updated })
      .then((r) => {
        if (r.op === 'channels.entries') channels.set(r.channels);
        else channels.update((list) => list.map((c) => (c.id === ch.id ? updated : c)));
      })
      .catch(() => {});
  };

  const deleteChannel = (id: string) => {
    void w
      .requestLocal({ op: 'channels.delete', channel_id: id })
      .then((r) => {
        if (r.op === 'channels.entries') channels.set(r.channels);
        else channels.update((list) => list.filter((c) => c.id !== id));
        if (editingId() === id) {
          editingId.set(null);
          editorOpen.set(false);
        }
      })
      .catch((e) => errorMsg.set(e instanceof Error ? e.message : String(e)));
  };

  const sendTestMessage = () => {
    const id = editingId() ?? channels()[0]?.id;
    if (!id || testing()) return;
    testing.set(true);
    testResult.set(null);
    errorMsg.set('');
    void w
      .requestLocal({ op: 'channels.test_send', channel_id: id, text: 'Negiko · ' + t('channels.testSend') })
      .then((r) => {
        if (r.op === 'channels.test_result') {
          testResult.set({ ok: r.ok, detail: r.detail, latencyMs: r.latency_ms });
        }
      })
      .catch((e) => {
        testResult.set({
          ok: false,
          detail: e instanceof Error ? e.message : String(e),
          latencyMs: 0,
        });
      })
      .finally(() => testing.set(false));
  };

  return (
    <View testID="settings-page-channels" style={{ gap: 12 }}>
      {/* Flat Summary & Add Toolbar */}
      <View style={{ ...row, gap: 8 }}>
        <Text style={{ ...label, fontWeight: 600, flex: 1 }}>
          {`${t('channels.title')} (${channels().length})`}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          icon="plus"
          id="channel-add-btn"
          text={t('channels.addBtn')}
          on={openNew}
        />
      </View>

      {/* Hairline-Divided Channels List */}
      <If
        when={channels().length > 0}
        else={
          <Text style={{ fontSize: 12, color: colors().muted, paddingVertical: 8 }}>
            {t('channels.empty')}
          </Text>
        }
      >
        <View>
          <Each of={channels()} key={(ch) => ch.id}>
            {(ch) => (
              <View
                testID={'channel-row-' + safeId(ch().id)}
                style={{
                  ...row,
                  paddingVertical: 8,
                  borderTopWidth: 1,
                  borderColor: colors().line,
                  gap: 8,
                }}
              >
                <View
                  role="button"
                  onPress={() => openEdit(ch())}
                  style={{ flex: 1, minWidth: 0, cursor: 'pointer', gap: 2 }}
                >
                  <View style={{ ...row, gap: 6 }}>
                    <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                      {ch().name}
                    </Text>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().jade,
                        backgroundColor: colors().soft,
                        paddingHorizontal: 5,
                        paddingVertical: 1,
                        borderRadius: 4,
                      }}
                    >
                      {ch().kind.toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                    {`${ch().token_secret || '—'}${ch().default_chat_id ? ' · chat ' + ch().default_chat_id : ''}`}
                  </Text>
                </View>
                <PillSwitch
                  id={'channel-enable-' + safeId(ch().id)}
                  label={ch().name}
                  checked={ch().enabled}
                  set={(v) => toggleEnabled(ch(), v)}
                />
                <Action
                  size="xs"
                  variant="ghost"
                  icon="edit"
                  compact
                  id={'channel-edit-' + safeId(ch().id)}
                  text={t('common.edit')}
                  on={() => openEdit(ch())}
                />
                <Action
                  size="xs"
                  danger
                  icon="trash"
                  compact
                  id={'channel-delete-' + safeId(ch().id)}
                  text={t('common.delete')}
                  on={() => deleteChannel(ch().id)}
                />
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline Flat Channel Editor */}
      <If when={editorOpen()}>
        <SectionBlock title={editingId() ? t('common.edit') : t('channels.addBtn')} id="channel-editor">
          <View style={{ gap: 8 }}>
            <View style={{ ...wrap, gap: 8 }}>
              <Text style={label}>{t('channels.kind')}</Text>
              <Segments
                size="xs"
                items={['telegram', 'discord', 'feishu', 'webhook']}
                testIDs={{
                  telegram: 'channel-kind-telegram',
                  discord: 'channel-kind-discord',
                  feishu: 'channel-kind-feishu',
                  webhook: 'channel-kind-webhook',
                }}
                labels={{
                  telegram: 'Telegram',
                  discord: 'Discord',
                  feishu: '飞书 (Feishu)',
                  webhook: 'Webhook',
                }}
                value={kind()}
                set={(v) => {
                  const next = v as ImChannelKind;
                  kind.set(next);
                  if (!editingId()) {
                    tokenSecret.set(
                      next === 'telegram'
                        ? 'TELEGRAM_BOT_TOKEN'
                        : next === 'discord'
                          ? 'DISCORD_BOT_TOKEN'
                          : next === 'feishu'
                            ? 'FEISHU_APP_SECRET'
                            : 'WEBHOOK_SIGNING_SECRET',
                    );
                  }
                }}
              />
            </View>

            <View style={{ ...row, gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field
                  id="channel-name-input"
                  title={t('channels.name')}
                  value={name}
                  placeholder="Ops Telegram Bot"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Field
                  id="channel-token-secret-input"
                  title={t('channels.tokenSecret')}
                  value={tokenSecret}
                  placeholder="TELEGRAM_BOT_TOKEN"
                />
              </View>
            </View>

            <If when={kind() === 'feishu' || kind() === 'webhook'}>
              <Field
                id="channel-webhook-url-input"
                title={t('channels.webhookUrl')}
                value={webhookUrl}
                placeholder="${SECRET:WEBHOOK_URL}"
              />
            </If>

            <View style={{ ...row, gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field
                  id="channel-allowed-senders-input"
                  title={t('channels.allowedSenders')}
                  value={allowedSenders}
                  placeholder="@alice, 123456789"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Field
                  id="channel-default-chat-input"
                  title={t('channels.defaultChatId')}
                  value={defaultChatId}
                  placeholder="-1001234567890"
                />
              </View>
            </View>

            <Flag
              id="channel-notify-cron"
              divider
              text={t('channels.notifyCron')}
              checked={notifyCron()}
              set={(v) => notifyCron.set(v)}
            />
            <Flag
              id="channel-notify-approvals"
              divider
              text={t('channels.notifyApprovals')}
              checked={notifyApprovals()}
              set={(v) => notifyApprovals.set(v)}
            />

            <If when={errorMsg()}>
              <Text style={{ fontSize: 11.5, color: colors().danger }}>{errorMsg()}</Text>
            </If>

            <View style={{ ...wrap, gap: 8, paddingTop: 4 }}>
              <Action
                size="xs"
                primary
                id="channel-save-btn"
                text={t('channels.saveChannel')}
                disabled={saving()}
                on={saveChannel}
              />
              <Action
                size="xs"
                variant="subtle"
                id="channel-test-send-btn"
                text={t('channels.testSend')}
                disabled={testing() || (!editingId() && channels().length === 0)}
                on={sendTestMessage}
              />
              <Action
                size="xs"
                variant="ghost"
                id="channel-cancel-btn"
                text={t('common.cancel')}
                on={() => editorOpen.set(false)}
              />
            </View>

            {/* Inline Test Result (never a bottom-right toast covering buttons!) */}
            <If when={testResult()}>
              {(res) => (
                <View
                  testID="channel-test-result"
                  style={{
                    ...row,
                    gap: 8,
                    paddingTop: 6,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <Icon
                    name={res().ok ? 'check' : 'close'}
                    size={13}
                    color={res().ok ? colors().jade : colors().danger}
                  />
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 12,
                      fontWeight: 500,
                      color: res().ok ? colors().jade : colors().danger,
                    }}
                  >
                    {`${res().detail}${res().latencyMs > 0 ? ` (${res().latencyMs}ms)` : ''}`}
                  </Text>
                </View>
              )}
            </If>
          </View>
        </SectionBlock>
      </If>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// VOICE TAB (Local Whisper STT & Native / OpenAI TTS)
// Strictly flat P3 de-carded layout
// ═════════════════════════════════════════════════════════════════════════════

export function VoiceTab(props: { w: Workspace }) {
  const { w } = props;
  const cfg = signal<VoiceConfig>(
    w.voiceConfig() ?? (JSON.parse(JSON.stringify(DEFAULT_VOICE_CONFIG)) as VoiceConfig),
  );
  const doctor = signal<VoiceDoctorReport | null>(null);
  const previewBusy = signal(false);
  const previewStatus = signal('');
  let activePlayer: AudioPlayer | null = null;

  const stopPlayer = () => {
    try {
      activePlayer?.dispose();
    } catch {
      /* ignore */
    }
    activePlayer = null;
  };
  cleanup(stopPlayer);

  const load = () => {
    void w
      .requestLocal({ op: 'voice.config_get' })
      .then((r) => {
        if (r.op === 'voice.state') {
          cfg.set(r.config);
          w.voiceConfig.set(r.config);
          doctor.set(r.doctor);
        }
      })
      .catch(() => {});
  };
  queueMicrotask(load);

  const updateConfig = (patch: Partial<VoiceConfig>) => {
    const next: VoiceConfig = { ...cfg(), ...patch };
    cfg.set(next);
    w.voiceConfig.set(next);
    void w
      .requestLocal({ op: 'voice.config_set', config: next })
      .then((r) => {
        if (r.op === 'voice.state') {
          cfg.set(r.config);
          w.voiceConfig.set(r.config);
          doctor.set(r.doctor);
        }
      })
      .catch(() => {});
  };

  const previewTts = () => {
    if (previewBusy()) return;
    previewBusy.set(true);
    previewStatus.set('');
    stopPlayer();
    void w
      .requestLocal({
        op: 'voice.synthesize',
        text: t('voice.previewSample'),
        voice: cfg().tts_voice,
        rate: cfg().tts_rate,
      })
      .then(async (r) => {
        if (r.op === 'voice.synthesized') {
          const src =
            r.file_url ||
            (r.audio_base64 ? `data:${r.mime_type || 'audio/wav'};base64,${r.audio_base64}` : '');
          if (src && await AudioPlayer.available().catch(() => false)) {
            try {
              const player = new AudioPlayer(src);
              activePlayer = player;
              player.on('end', () => stopPlayer());
              await player.play();
              previewStatus.set(t('voice.previewPlaying', { ms: r.duration_ms }));
              return;
            } catch {
              stopPlayer();
            }
          }
          previewStatus.set(t('voice.previewOnly', { ms: r.duration_ms }));
        }
      })
      .catch((e) => previewStatus.set(e instanceof Error ? e.message : String(e)))
      .finally(() => previewBusy.set(false));
  };

  const voicePresets = () =>
    cfg().tts_driver === 'openai_compatible'
      ? ['alloy', 'nova', 'shimmer', 'echo']
      : ['Tingting', 'Samantha', 'Daniel', 'Kyoko'];

  return (
    <View testID="settings-page-voice" style={{ gap: 12 }}>
      {/* Top Switches */}
      <SectionBlock first>
        <Flag
          id="voice-stt-enable"
          text={t('voice.sttEnable')}
          desc={t('voice.sttEnableDesc')}
          checked={cfg().stt_enabled}
          set={(v) => updateConfig({ stt_enabled: v })}
        />
        <Flag
          id="voice-tts-enable"
          divider
          text={t('voice.ttsEnable')}
          desc={t('voice.ttsEnableDesc')}
          checked={cfg().tts_enabled}
          set={(v) => updateConfig({ tts_enabled: v })}
        />
        <Flag
          id="voice-auto-read"
          divider
          text={t('voice.autoRead')}
          desc={t('voice.autoReadDesc')}
          checked={cfg().auto_read_replies}
          set={(v) => updateConfig({ auto_read_replies: v })}
        />
      </SectionBlock>

      {/* STT & TTS Drivers */}
      <SectionBlock title={t('voice.sttDriver')}>
        <View style={{ ...wrap, gap: 8 }}>
          <Segments
            size="xs"
            items={['local_whisper', 'openai_compatible']}
            testIDs={{
              local_whisper: 'voice-stt-local',
              openai_compatible: 'voice-stt-openai',
            }}
            labels={{
              local_whisper: t('voice.sttLocal'),
              openai_compatible: t('voice.sttOpenai'),
            }}
            value={cfg().stt_driver}
            set={(v) => updateConfig({ stt_driver: v as VoiceSttDriver })}
          />
        </View>
      </SectionBlock>

      <SectionBlock title={t('voice.ttsDriver')}>
        <View style={{ gap: 10 }}>
          <View style={{ ...wrap, gap: 8 }}>
            <Segments
              size="xs"
              items={['system_native', 'openai_compatible']}
              testIDs={{
                system_native: 'voice-tts-native',
                openai_compatible: 'voice-tts-openai',
              }}
              labels={{
                system_native: t('voice.ttsNative'),
                openai_compatible: t('voice.ttsOpenai'),
              }}
              value={cfg().tts_driver}
              set={(v) => {
                const nextDriver = v as VoiceTtsDriver;
                updateConfig({
                  tts_driver: nextDriver,
                  tts_voice: nextDriver === 'openai_compatible' ? 'alloy' : 'Tingting',
                });
              }}
            />
          </View>

          {/* Voice Selector */}
          <View style={{ ...wrap, gap: 8 }}>
            <Text style={label}>{t('voice.voiceSelect')}</Text>
            <Segments
              size="xs"
              items={voicePresets()}
              value={voicePresets().includes(cfg().tts_voice) ? cfg().tts_voice : voicePresets()[0]}
              set={(v) => updateConfig({ tts_voice: v })}
            />
          </View>

          {/* Speech Rate Slider (0.5x .. 2.0x) */}
          <View style={{ gap: 4 }}>
            <View style={row}>
              <Text style={{ ...label, flex: 1 }}>{t('voice.speechRate')}</Text>
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: 12,
                  fontWeight: 600,
                  color: colors().jade,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {`${cfg().tts_rate.toFixed(1)}x`}
              </Text>
            </View>
            <StyledSlider
              testID="voice-rate-slider"
              accessibilityLabel={t('voice.speechRate')}
              min={0.5}
              max={2.0}
              step={0.1}
              value={cfg().tts_rate}
              onChange={(e) => {
                const raw = Array.isArray(e.value) ? e.value[0] : e.value;
                updateConfig({ tts_rate: Number(raw.toFixed(1)) });
              }}
            />
          </View>

          {/* Preview TTS Action */}
          <View style={{ ...wrap, gap: 8 }}>
            <Action
              size="xs"
              primary
              id="voice-preview-tts-btn"
              text={t('voice.previewTts')}
              disabled={previewBusy()}
              on={previewTts}
            />
            <If when={previewStatus()}>
              <Text testID="voice-preview-result" style={{ fontSize: 12, fontWeight: 500, color: colors().jade }}>
                {previewStatus()}
              </Text>
            </If>
          </View>
        </View>
      </SectionBlock>

      {/* Doctor Status */}
      <If when={doctor()}>
        {(doc) => (
          <SectionBlock title={t('voice.doctorSection')} id="voice-doctor-status">
            <View style={{ gap: 6 }}>
              <View style={{ ...row, gap: 10 }}>
                <Text style={{ fontSize: 12, color: colors().secondary, flex: 1 }}>
                  {`${t('voice.sttStatus')}: ${doc().local_whisper_path || 'Whisper'}`}
                </Text>
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: doc().local_whisper_available ? colors().jade : colors().amber,
                  }}
                >
                  {doc().local_whisper_available ? t('voice.ready') : t('voice.unavailable')}
                </Text>
              </View>
              <View style={{ ...row, gap: 10 }}>
                <Text style={{ fontSize: 12, color: colors().secondary, flex: 1 }}>
                  {`${t('voice.ttsStatus')}: ${doc().system_tts_engine}`}
                </Text>
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: doc().system_tts_available ? colors().jade : colors().amber,
                  }}
                >
                  {doc().system_tts_available ? t('voice.ready') : t('voice.unavailable')}
                </Text>
              </View>
              <Text style={{ fontSize: 11.5, color: colors().muted }}>
                {t('voice.dictateBtn')}: {doc().recorder_available ? doc().recorder_engine : t('voice.unavailable')}
              </Text>
            </View>
          </SectionBlock>
        )}
      </If>
    </View>
  );
}
