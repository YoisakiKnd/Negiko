import { signal, Text, View } from 'nsh';
import { Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import { leaf } from '../sessions';
import { Icon, type Glyph } from '../components/icons';
import { Action, row } from '../components/kit';
import { ArtifactsPane, extractArtifactsFromText, type ExtractedArtifact } from '../components/ArtifactsPane';
import type { InspectorTab } from '../workspace';
import { FilesTreePane } from './FilesTreePane';
import { GitControlPane } from './GitControlPane';
import { MonitorPane } from './MonitorPane';
import { RecipesPane } from './RecipesPane';
import { fontScale, radiusTokens } from '../design/tokens';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';

type TabDef = {
  id: InspectorTab;
  testID: string;
  icon: Glyph;
  label: () => string;
  badge?: () => number;
};

/**
 * Frameless right slide-out inspector inside the inset canvas.
 * Replaces the overflowing 5-label Segments strip with a quiet 32px 5-icon bar
 * (with count badges + active panel title) and lazy-mounts each sub-pane.
 */
export function InspectorDrawer(props: { studio: Studio; pane: Pane; close: () => void }) {
  const { studio: s, pane: p, close } = props;
  const tab = s.w.inspectorTab;
  const externalOpenFile = signal('');
  const isSsh = () => !!p.sshHostId;

  const totalChanges = () => p.git()?.changes.length ?? 0;

  const paneArtifacts = () => {
    const out: ExtractedArtifact[] = [];
    for (const turn of p.turns()) {
      const txt = turn.data().text;
      if (txt) out.push(...extractArtifactsFromText(txt, 'acp'));
    }
    const bot = s.w.selected();
    if (!out.length && bot) {
      for (const m of bot.thread().messages) {
        if (m.role !== 'assistant') continue;
        const txt = m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
        out.push(...extractArtifactsFromText(txt, m.id));
      }
    }
    return out;
  };

  const tabs: TabDef[] = [
    {
      id: 'Files',
      testID: 'Files',
      icon: 'folder',
      label: () => (isSsh() ? t('ssh.sftpFiles') : t('inspector.tab.files')),
    },
    {
      id: 'Git & Worktrees',
      testID: 'Git & Worktrees',
      icon: 'gitBranch',
      label: () => t('inspector.tab.git'),
      badge: totalChanges,
    },
    {
      id: 'Artifacts',
      testID: 'inspector-tab-artifacts',
      icon: 'layers',
      label: () => t('inspector.tab.artifacts'),
      badge: () => paneArtifacts().length,
    },
    {
      id: 'Monitor',
      testID: 'Monitor',
      icon: 'activity',
      label: () => t('inspector.tab.monitor'),
    },
    {
      id: 'Recipes',
      testID: 'Recipes',
      icon: 'play',
      label: () => t('inspector.tab.recipes'),
      badge: () => s.w.notifications().length,
    },
  ];

  const activeTitle = () => {
    const cur = tabs.find((x) => x.id === tab()) ?? tabs[0];
    const n = cur.badge?.() ?? 0;
    return n > 0 && (cur.id === 'Git & Worktrees' || cur.id === 'Artifacts')
      ? `${cur.label()} (${n})`
      : cur.label();
  };

  return (
    <View
      testID="workspace-inspector"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: colors().sidebar,
      }}
    >
      {/* Quiet 38px Inspector Top Bar aligned with StageHeaderBar */}
      <View
        style={{
          ...row,
          height: 38,
          paddingHorizontal: 10,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Text
          style={{
            color: colors().ink,
            fontWeight: 600,
            fontSize: fontScale().sm,
            flex: 1,
            numberOfLines: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {t('inspector.title', { name: leaf(p.cwd) })}
        </Text>
        <If when={!isSsh()}>
          <Action
            size="xs"
            variant="ghost"
            compact
            icon="folder"
            id="reveal-in-finder"
            text={t('inspector.revealInFinder')}
            on={() => s.openApp(p, 'finder')}
          />
        </If>
        <Action
          size="xs"
          compact
          icon="close"
          id="Close inspector"
          text={t('inspector.close')}
          on={close}
        />
      </View>

      {/* 32px 5-Icon Quiet Tab Strip + Active Panel Title (zero narrow-pane overflow) */}
      <View
        style={{
          ...row,
          height: 34,
          paddingHorizontal: 8,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 2,
        }}
      >
        <Each of={tabs} key={(item) => item.id}>
          {(item) => {
            const active = () => tab() === item().id;
            const count = () => item().badge?.() ?? 0;
            return (
              <View
                role="button"
                testID={item().testID}
                accessibilityLabel={item().label()}
                onPress={() => tab.set(item().id)}
                hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                activeStyle={PRESS_SCALE}
                tooltip={
                  <Tooltip
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: colors().lineStrong,
                      borderRadius: radiusTokens().control,
                      boxShadow: colors().shadowSm,
                    }}
                  >
                    <Text style={{ fontSize: fontScale().xs, color: colors().ink }}>{item().label()}</Text>
                  </Tooltip>
                }
                style={{
                  ...row,
                  height: 26,
                  paddingHorizontal: 7,
                  gap: 4,
                  borderRadius: radiusTokens().control,
                  borderCurve: 'continuous',
                  backgroundColor: active() ? colors().activeRow : 'transparent',
                  cursor: 'pointer',
                  transitionProperty: 'colors, opacity, transform',
                  transitionDuration: MOTION_FAST,
                  transitionTimingFunction: EASE_OUT_QUINT,
                }}
              >
                <Icon
                  name={item().icon}
                  size={13.5}
                  color={active() ? colors().ink : colors().muted}
                />
                <If when={count() > 0}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      fontVariant: ['tabular-nums'],
                      color: active() ? colors().ink : colors().secondary,
                    }}
                  >
                    {String(count())}
                  </Text>
                </If>
              </View>
            );
          }}
        </Each>
        <View style={{ flex: 1 }} />
        <Text
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: colors().muted,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {activeTitle()}
        </Text>
      </View>

      {/* Active Sub-Pane Content (lazy-mounted; Monitor stops polling immediately on unmount) */}
      <View style={{ flex: 1, minHeight: 0, padding: 10, gap: 6 }}>
        <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
          {(isSsh() ? 'ssh://' + s.sshHostLabel(p.node, p.sshHostId) : s.machine(p.node)) +
            ' · ' +
            p.cwd}
        </Text>
        <If when={tab() === 'Files'}>
          <FilesTreePane studio={s} pane={p} externalOpenFile={externalOpenFile} />
        </If>
        <If when={tab() === 'Artifacts'}>
          <ArtifactsPane w={s.w} artifacts={paneArtifacts()} workspaceDir={p.cwd} nodeId={p.node} />
        </If>
        <If when={tab() === 'Git & Worktrees'}>
          <GitControlPane
            studio={s}
            pane={p}
            onOpenFile={(fullPath) => {
              externalOpenFile.set(fullPath);
              tab.set('Files');
            }}
          />
        </If>
        <If when={tab() === 'Monitor'}>
          <MonitorPane studio={s} pane={p} />
        </If>
        <If when={tab() === 'Recipes'}>
          <RecipesPane studio={s} pane={p} />
        </If>
      </View>
    </View>
  );
}
