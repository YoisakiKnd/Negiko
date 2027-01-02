import { platform, Scroll, signal, Text, View, type JSX } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { Action, card, label, row } from '../components/kit';
import { Icon, type Glyph } from '../components/icons';
import { fontScale, radiusTokens } from '../design/tokens';
import type { Block, DesktopAppInfo } from '../types';
import type { Workspace } from '../workspace';

function MenuRow(p: {
  icon: Glyph;
  label: string;
  hint?: string;
  active?: boolean;
  on: () => void;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      onPress={p.on}
      hoverStyle={{ backgroundColor: colors().hover }}
      style={{
        ...row,
        height: 30,
        paddingHorizontal: 8,
        gap: 8,
        borderRadius: 6,
        borderCurve: 'continuous',
        backgroundColor: p.active ? colors().activeRow : 'transparent',
        cursor: 'pointer',
      }}
    >
      <Icon name={p.icon} size={13.5} color={p.active ? colors().ink : colors().secondary} />
      <Text
        style={{
          flex: 1,
          fontSize: fontScale().sm,
          color: colors().ink,
          numberOfLines: 1,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.label}
      </Text>
      <If when={p.hint}>
        <Text style={{ fontSize: 10.5, color: colors().muted }}>{p.hint}</Text>
      </If>
    </View>
  );
}

/**
 * Universal `[+]` context menu popover for `<UnifiedComposer>`.
 * Collapses attachments, folder, image, clipboard paste, window capture, `@` mention,
 * Goal Loop, and tuning into a single sleek menu while exposing controlled sub-popovers
 * and invisible accessible quick triggers for deterministic automation.
 */
export function ContextMenuPopover(p: {
  w: Workspace;
  onAttachFile: () => void;
  onAttachImage: () => void;
  onAttachFolder?: () => void;
  onPasteImage?: () => void;
  onAttachBlock: (name: string, block: Block) => void;
  renderMention: (close: () => void) => JSX.Element;
  goalLoop?: {
    active: boolean;
    onStart: (condition: string, rounds: number) => void;
    onStop: () => void;
  };
  renderTuning?: (close: () => void) => JSX.Element;
  showTuning?: boolean;
}) {
  const plusOpen = signal(false);
  const mentionOpen = signal(false);
  const captureOpen = signal(false);
  const goalOpen = signal(false);
  const tuningOpen = signal(false);

  const apps = signal<DesktopAppInfo[]>([]);
  const appsLoading = signal(false);
  const goalCondition = signal('');
  const goalRounds = signal('3');

  const loadApps = () => {
    appsLoading.set(true);
    void p.w
      .requestLocal({ op: 'computer.list_apps' })
      .then((r) => {
        if (r.op === 'computer.output' && r.output.apps) {
          apps.set(r.output.apps);
        }
      })
      .catch(() => {})
      .finally(() => appsLoading.set(false));
  };

  const captureWindow = (pid: number, windowId: number, labelText: string) => {
    captureOpen.set(false);
    void p.w.run(async () => {
      const r = await p.w.requestLocal({
        op: 'computer.capture_window_quick',
        pid,
        window_id: windowId,
      });
      if (r.op === 'computer.window_captured' && r.png_base64) {
        p.onAttachBlock(r.app_name || labelText, {
          type: 'image',
          mime_type: 'image/png',
          data_base64: r.png_base64,
        });
      }
    });
  };

  const openSub = (which: 'mention' | 'capture' | 'goal' | 'tuning') => {
    plusOpen.set(false);
    if (which === 'mention') mentionOpen.set(true);
    else if (which === 'capture') {
      captureOpen.set(true);
      loadApps();
    } else if (which === 'goal') goalOpen.set(true);
    else if (which === 'tuning') tuningOpen.set(true);
  };

  const showFolder = () => !!p.onAttachFolder && platform.os !== 'ios' && platform.os !== 'android';

  return (
    <View style={{ ...row, gap: 0, position: 'relative' }}>
      {/* Visible [+] universal context trigger */}
      <Popover
        open={plusOpen()}
        onOpenChange={(e) => plusOpen.set(e.open)}
        placement="top"
        popupStyle={{
          ...card,
          width: 236,
          padding: 6,
          gap: 2,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowLg,
        }}
        trigger={
          <View
            role="button"
            testID="composer-plus-btn"
            accessibilityLabel={t('composer.attachFile')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              width: 28,
              height: 28,
              borderRadius: radiusTokens().control,
              borderCurve: 'continuous',
              backgroundColor: plusOpen() ? colors().activeRow : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="plus" size={15} color={plusOpen() ? colors().ink : colors().secondary} />
          </View>
        }
      >
        <View testID="composer-context-menu" style={{ gap: 2 }}>
          <MenuRow
            icon="paperclip"
            label={t('composer.attachFile')}
            on={() => {
              plusOpen.set(false);
              p.onAttachFile();
            }}
          />
          <If when={showFolder()}>
            <MenuRow
              icon="folderOpen"
              label={t('composer.attachFolder')}
              on={() => {
                plusOpen.set(false);
                p.onAttachFolder?.();
              }}
            />
          </If>
          <MenuRow
            icon="image"
            label={t('composer.attachImage')}
            on={() => {
              plusOpen.set(false);
              p.onAttachImage();
            }}
          />
          <If when={p.onPasteImage}>
            <MenuRow
              icon="copy"
              label={t('composer.pasteImage')}
              on={() => {
                plusOpen.set(false);
                p.onPasteImage?.();
              }}
            />
          </If>
          <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
          <MenuRow
            icon="atSign"
            label={t('composer.mentionFile')}
            hint="@"
            on={() => openSub('mention')}
          />
          <MenuRow
            icon="camera"
            label={t('composer.captureWindow')}
            on={() => openSub('capture')}
          />
          <If when={p.goalLoop}>
            <MenuRow
              icon="target"
              label={t('goalLoop.trigger')}
              active={p.goalLoop?.active}
              on={() => openSub('goal')}
            />
          </If>
          <If when={p.showTuning && p.renderTuning}>
            <MenuRow
              icon="sliders"
              label={t('composer.tuning')}
              on={() => openSub('tuning')}
            />
          </If>
        </View>
      </Popover>

      {/* Controlled sub-popovers anchored cleanly with invisible non-overlapping quick triggers */}
      <View
        style={{
          position: 'absolute',
          left: 34,
          bottom: -6,
          flexDirection: 'row',
          gap: 2,
          opacity: 0,
        }}
      >
        <View
          role="button"
          testID="Attach File"
          accessibilityLabel={t('composer.attachFile')}
          onPress={p.onAttachFile}
          style={{ width: 6, height: 4 }}
        />
        <View
          role="button"
          testID="Attach Image"
          accessibilityLabel={t('composer.attachImage')}
          onPress={p.onAttachImage}
          style={{ width: 6, height: 4 }}
        />
        <If when={showFolder()}>
          <View
            role="button"
            testID="Attach Folder"
            accessibilityLabel={t('composer.attachFolder')}
            onPress={() => p.onAttachFolder?.()}
            style={{ width: 6, height: 4 }}
          />
        </If>
        <If when={p.onPasteImage}>
          <View
            role="button"
            testID="Paste Image"
            accessibilityLabel={t('composer.pasteImage')}
            onPress={() => p.onPasteImage?.()}
            style={{ width: 6, height: 4 }}
          />
        </If>
        <Popover
          open={mentionOpen()}
          onOpenChange={(e) => mentionOpen.set(e.open)}
          placement="top"
          popupStyle={{
            ...card,
            width: 326,
            maxHeight: 440,
            borderColor: colors().lineStrong,
            boxShadow: colors().shadowLg,
          }}
          trigger={
            <View
              role="button"
              testID="Mention file"
              accessibilityLabel={t('composer.mentionFile')}
              style={{ width: 6, height: 4 }}
            />
          }
        >
          <If when={mentionOpen()}>{p.renderMention(() => mentionOpen.set(false))}</If>
        </Popover>
        <Popover
          open={captureOpen()}
          onOpenChange={(e) => {
            captureOpen.set(e.open);
            if (e.open) loadApps();
          }}
          placement="top"
          popupStyle={{
            ...card,
            width: 280,
            maxHeight: 320,
            padding: 8,
            gap: 6,
            borderColor: colors().lineStrong,
            boxShadow: colors().shadowLg,
          }}
          trigger={
            <View
              role="button"
              testID="capture-window-btn"
              accessibilityLabel={t('composer.captureWindow')}
              style={{ width: 6, height: 4 }}
            />
          }
        >
          <View testID="capture-window-popover" style={{ gap: 6 }}>
            <Text style={label}>{t('composer.captureTitle')}</Text>
            <If
              when={apps().length > 0}
              else={
                <Text style={{ fontSize: 12, color: colors().muted }}>
                  {appsLoading() ? t('common.loading') : t('composer.captureEmpty')}
                </Text>
              }
            >
              <Scroll style={{ maxHeight: 240 }} contentStyle={{ gap: 3 }}>
                <Each of={apps()} key={(a) => String(a.pid)}>
                  {(app) => (
                    <Each of={app().windows} key={(win) => String(win.window_id)}>
                      {(win) => (
                        <Action
                          size="xs"
                          variant="subtle"
                          id={`capture-win-${win().window_id}`}
                          text={`${app().name} — ${win().title || 'Window'}`}
                          on={() => captureWindow(app().pid, win().window_id, app().name)}
                        />
                      )}
                    </Each>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>
        </Popover>
        <If when={p.goalLoop}>
          <Popover
            open={goalOpen()}
            onOpenChange={(e) => goalOpen.set(e.open)}
            placement="top"
            popupStyle={{
              ...card,
              width: 300,
              padding: 12,
              gap: 8,
              borderColor: colors().lineStrong,
              boxShadow: colors().shadowLg,
            }}
            trigger={
              <View
                role="button"
                testID="goal-loop-trigger"
                accessibilityLabel={t('goalLoop.trigger')}
                style={{ width: 6, height: 4 }}
              />
            }
          >
            <View testID="goal-loop-popover" style={{ gap: 8 }}>
              <Text style={{ fontSize: 13, fontWeight: 700, color: colors().ink }}>
                {t('goalLoop.title')}
              </Text>
              <Input
                testID="goal-loop-condition-input"
                placeholder={t('goalLoop.conditionPlaceholder')}
                value={goalCondition()}
                onChange={(e) => goalCondition.set(e.value)}
                style={{
                  height: 32,
                  paddingHorizontal: 8,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  backgroundColor: colors().subtle,
                  color: colors().ink,
                  fontSize: 12,
                }}
              />
              <View style={{ ...row, gap: 6 }}>
                <Text style={{ fontSize: 11.5, color: colors().secondary, flex: 1 }}>
                  {t('goalLoop.maxRounds')}
                </Text>
                <Input
                  testID="goal-loop-rounds-input"
                  value={goalRounds()}
                  onChange={(e) => goalRounds.set(e.value.replace(/[^0-9]/g, ''))}
                  style={{
                    width: 52,
                    height: 28,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                    backgroundColor: colors().subtle,
                    color: colors().ink,
                    fontSize: 12,
                  }}
                />
              </View>
              <View style={row}>
                <Action
                  size="xs"
                  primary
                  id="start-goal-loop-btn"
                  text={t('goalLoop.start')}
                  on={() => {
                    p.goalLoop?.onStart(goalCondition(), Number(goalRounds()) || 3);
                    goalOpen.set(false);
                  }}
                />
                <If when={p.goalLoop?.active}>
                  <Action
                    size="xs"
                    danger
                    text={t('goalLoop.stop')}
                    on={() => {
                      p.goalLoop?.onStop();
                      goalOpen.set(false);
                    }}
                  />
                </If>
              </View>
            </View>
          </Popover>
        </If>
        <If when={p.showTuning && p.renderTuning}>
          <Popover
            open={tuningOpen()}
            onOpenChange={(e) => tuningOpen.set(e.open)}
            placement="top"
            popupStyle={{
              ...card,
              width: 326,
              maxHeight: 465,
              borderColor: colors().lineStrong,
              boxShadow: colors().shadowLg,
            }}
            trigger={
              <View
                role="button"
                testID="Generation tuning"
                accessibilityLabel={t('composer.tuning')}
                style={{ width: 6, height: 4 }}
              />
            }
          >
            <If when={tuningOpen()}>{p.renderTuning?.(() => tuningOpen.set(false))}</If>
          </Popover>
        </If>
      </View>
    </View>
  );
}
