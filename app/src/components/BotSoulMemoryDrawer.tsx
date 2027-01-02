import { effect, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import type { Workspace } from '../workspace';
import type { Resident } from '../resident';
import type { MemoryItem } from '../types';
import { colors } from '../theme';
import { appLocale, t } from '../i18n';
import { defaultMemoryMd, defaultSoulMd, defaultUserMd } from '../botTemplates';
import { Action, row } from './kit';
import { Icon } from './icons';
import { monoFont } from '../design/tokens';
import { EASE_FLUID, MOTION_FAST, PRESS_SCALE } from '../design/motion';

type DrawerTab = 'soul' | 'user' | 'memory_md' | 'dynamic';

const TAB_FILES: Record<'soul' | 'user' | 'memory_md', string> = {
  soul: 'SOUL.md',
  user: 'USER.md',
  memory_md: 'MEMORY.md',
};

function joinWorkspaceFile(workspaceDir: string, fileName: string): string {
  const base = workspaceDir.replace(/[\\/]+$/, '');
  const sep = base.includes('\\') ? '\\' : '/';
  return base ? `${base}${sep}${fileName}` : fileName;
}

/**
 * Visual Soul & Memory Drawer for a Resident Bot.
 * Manages SOUL.md, USER.md, MEMORY.md and live SQLite FTS5 dynamic memories.
 */
export function BotSoulMemoryDrawer(props: {
  w: Workspace;
  bot: Resident;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const { w, bot } = props;
  const activeTab = signal<DrawerTab>('soul');
  const fileContent = signal('');
  const fileExists = signal(false);
  const fileLoading = signal(false);
  const fileSaving = signal(false);
  const fileDirty = signal(false);
  const fileError = signal('');

  const memItems = signal<MemoryItem[]>([]);
  const memQuery = signal('');
  const memNewText = signal('');
  const memLoading = signal(false);
  const memError = signal('');

  const templateForTab = (tab: 'soul' | 'user' | 'memory_md') => {
    const loc = appLocale();
    if (tab === 'soul') return defaultSoulMd(bot.spec(), loc);
    if (tab === 'user') return defaultUserMd(loc);
    return defaultMemoryMd(bot.spec(), loc);
  };

  let fileLoadSeq = 0;
  const loadSoulFile = async (tab: 'soul' | 'user' | 'memory_md') => {
    const seq = ++fileLoadSeq;
    const spec = bot.spec();
    const fileName = TAB_FILES[tab];
    const ws = spec.workspace_dir?.trim();
    fileLoading.set(true);
    fileError.set('');
    fileDirty.set(false);
    if (!ws) {
      fileExists.set(false);
      fileContent.set(templateForTab(tab));
      fileLoading.set(false);
      return;
    }
    const targetPath = joinWorkspaceFile(ws, fileName);
    try {
      const r = spec.ssh_host_id
        ? await w.studio.request(spec.node_id, {
            op: 'sftp.read_file',
            ssh_host_id: spec.ssh_host_id,
            path: targetPath,
            max_bytes: 65536,
          })
        : await w.studio.request(spec.node_id, {
            op: 'local.fs_read',
            path: targetPath,
            max_bytes: 65536,
          });
      if (seq !== fileLoadSeq) return;
      if (r.op === 'local.fs_content') {
        fileExists.set(true);
        fileContent.set(r.content);
      } else {
        fileExists.set(false);
        fileContent.set(templateForTab(tab));
      }
    } catch {
      if (seq !== fileLoadSeq) return;
      fileExists.set(false);
      fileContent.set(templateForTab(tab));
    } finally {
      if (seq === fileLoadSeq) fileLoading.set(false);
    }
  };

  const saveSoulFile = async () => {
    const tab = activeTab();
    if (tab === 'dynamic') return;
    const spec = bot.spec();
    const ws = spec.workspace_dir?.trim();
    if (!ws) {
      fileError.set(t('soul.noWorkspace'));
      return;
    }
    const fileName = TAB_FILES[tab];
    const targetPath = joinWorkspaceFile(ws, fileName);
    fileSaving.set(true);
    fileError.set('');
    try {
      const r = spec.ssh_host_id
        ? await w.studio.request(spec.node_id, {
            op: 'sftp.write_file',
            ssh_host_id: spec.ssh_host_id,
            path: targetPath,
            content: fileContent(),
          })
        : await w.studio.request(spec.node_id, {
            op: 'local.fs_save',
            path: targetPath,
            content: fileContent(),
            expected_sha256: null,
          });
      if (r.op === 'local.fs_saved' || r.op === 'ack') {
        fileExists.set(true);
        fileDirty.set(false);
        bot.resetSession();
        w.pushToast({ title: t('soul.savedToast', { file: fileName }), tone: 'success' });
      }
    } catch (e) {
      fileError.set(e instanceof Error ? e.message : String(e));
    } finally {
      fileSaving.set(false);
    }
  };

  const isLocalMemoryAvailable = () => {
    const id = bot.spec().node_id;
    if (id === 'cloud-server') return false;
    const targetNode = bot.node();
    if (targetNode?.is_cloud_workspace) return false;
    const effectiveLocal =
      id === 'local' || Boolean(w.host && w.info()?.paired_id && id === w.info()!.paired_id);
    return w.mode() === 'Local' && effectiveLocal;
  };

  const loadMemories = async (q = memQuery()) => {
    if (!isLocalMemoryAvailable()) {
      memItems.set([]);
      return;
    }
    memLoading.set(true);
    memError.set('');
    try {
      const r = await w.requestLocal({ op: 'memory.list', query: q.trim() || undefined });
      if (r.op === 'memory.entries') {
        memItems.set(r.items);
      }
    } catch (e) {
      memError.set(e instanceof Error ? e.message : String(e));
    } finally {
      memLoading.set(false);
    }
  };

  const addMemory = async () => {
    const text = memNewText().trim();
    if (!text || !isLocalMemoryAvailable()) return;
    memError.set('');
    try {
      const r = await w.requestLocal({
        op: 'memory.upsert',
        content: text,
        tags: [bot.spec().name],
        workspace: bot.spec().workspace_dir || null,
      });
      if (r.op === 'memory.entries') {
        memItems.set(r.items);
        memNewText.set('');
        memQuery.set('');
        w.pushToast({ title: t('soul.memoryAddedToast'), tone: 'success' });
      }
    } catch (e) {
      memError.set(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteMemory = async (id: string) => {
    if (!isLocalMemoryAvailable()) return;
    try {
      const r = await w.requestLocal({ op: 'memory.delete', id });
      if (memQuery().trim()) await loadMemories(memQuery());
      else if (r.op === 'memory.entries') memItems.set(r.items);
    } catch (e) {
      memError.set(e instanceof Error ? e.message : String(e));
    }
  };

  effect(() => {
    const tab = activeTab();
    const _botId = bot.spec().id;
    const _ws = bot.spec().workspace_dir;
    void _botId;
    void _ws;
    queueMicrotask(() => {
      if (tab === 'dynamic') void loadMemories();
      else void loadSoulFile(tab);
    });
  });

  const tabs: { id: DrawerTab; testID: string; label: string }[] = [
    { id: 'soul', testID: 'soul-tab-soul', label: 'SOUL.md' },
    { id: 'user', testID: 'soul-tab-user', label: 'USER.md' },
    { id: 'memory_md', testID: 'soul-tab-memory-md', label: 'MEMORY.md' },
    { id: 'dynamic', testID: 'soul-tab-dynamic', label: t('soul.tabDynamic') },
  ];

  const currentFileName = () => {
    const tab = activeTab();
    return tab === 'dynamic' ? '' : TAB_FILES[tab];
  };

  return (
    <View
      testID="bot-soul-memory-drawer"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: props.embedded ? 'transparent' : colors().sidebar,
        gap: 10,
        padding: props.embedded ? 0 : 12,
      }}
    >
      {/* Header */}
      <If when={!props.embedded}>
        <View style={{ ...row, gap: 8 }}>
          <Icon name="database" size={14} color={colors().ink} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: colors().ink,
                numberOfLines: 1,
              }}
            >
              {t('soul.drawerTitle')}
            </Text>
            <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
              {bot.spec().name}
            </Text>
          </View>
          <If when={props.onClose}>
            <View
              role="button"
              testID="soul-drawer-close"
              accessibilityLabel={t('common.close')}
              onPress={props.onClose}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="close" size={13} color={colors().muted} />
            </View>
          </If>
        </View>
      </If>

      {/* 4-Tab Segmented Switcher */}
      <View
        style={{
          ...row,
          padding: 3,
          borderRadius: 8,
          borderCurve: 'continuous',
          backgroundColor: colors().subtle,
          gap: 2,
        }}
      >
        <Each of={tabs} key={(item) => item.id}>
          {(tab) => {
            const active = () => activeTab() === tab().id;
            return (
              <View
                role="button"
                testID={tab().testID}
                onPress={() => activeTab.set(tab().id)}
                hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                style={{
                  flex: 1,
                  height: 25,
                  borderRadius: 6,
                  borderCurve: 'continuous',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: active() ? colors().activeRow : 'transparent',
                  cursor: 'pointer',
                  transitionProperty: 'colors',
                  transitionDuration: MOTION_FAST,
                  transitionTimingFunction: EASE_FLUID,
                }}
              >
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: active() ? 600 : 500,
                    color: active() ? colors().ink : colors().muted,
                    numberOfLines: 1,
                  }}
                >
                  {tab().label}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>

      {/* Markdown File Editor Tabs (SOUL.md / USER.md / MEMORY.md) */}
      <If when={activeTab() !== 'dynamic'}>
        <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
          <View
            style={{
              ...row,
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: colors().subtle,
              gap: 6,
            }}
          >
            <Icon
              name={fileExists() ? 'fileText' : 'filePlus'}
              size={12.5}
              color={colors().secondary}
            />
            <Text style={{ flex: 1, fontSize: 11.5, color: colors().secondary, lineHeight: 16 }}>
              {fileLoading()
                ? t('common.loading')
                : fileExists()
                  ? t('soul.fileExistsHint', { file: currentFileName() })
                  : t('soul.fileDraftHint', { file: currentFileName() })}
            </Text>
          </View>

          <If when={fileError()}>
            <Text style={{ fontSize: 11.5, color: colors().danger }}>{fileError()}</Text>
          </If>

          <Input
            testID="soul-file-editor"
            multiline
            value={fileContent()}
            onChange={(e) => {
              fileContent.set(e.value);
              fileDirty.set(true);
            }}
            style={{
              flex: 1,
              minHeight: props.embedded ? 220 : 180,
              padding: 10,
              borderRadius: 9,
              borderCurve: 'continuous',
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().canvas,
              color: colors().ink,
              fontFamily: monoFont(),
              fontSize: 12,
              lineHeight: 18,
            }}
          />

          <View style={{ ...row, gap: 8 }}>
            <Action
              size="xs"
              variant="ghost"
              icon="refresh"
              id="soul-file-reload-btn"
              text={t('common.refresh')}
              disabled={fileLoading() || fileSaving()}
              on={() => {
                const tab = activeTab();
                if (tab !== 'dynamic') void loadSoulFile(tab);
              }}
            />
            <View style={{ flex: 1 }} />
            <Action
              size="xs"
              primary
              icon="check"
              id="soul-file-save-btn"
              disabled={fileLoading() || fileSaving() || !bot.spec().workspace_dir?.trim()}
              text={
                fileExists()
                  ? t('soul.saveFileBtn', { file: currentFileName() })
                  : t('soul.createFileBtn', { file: currentFileName() })
              }
              on={() => void saveSoulFile()}
            />
          </View>
        </View>
      </If>

      {/* Dynamic SQLite FTS5 Memory Tab */}
      <If when={activeTab() === 'dynamic'}>
        <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
          <If
            when={isLocalMemoryAvailable()}
            else={
              <View
                style={{
                  padding: 14,
                  borderRadius: 9,
                  backgroundColor: colors().subtle,
                  gap: 6,
                }}
              >
                <Text style={{ fontSize: 12, color: colors().secondary, lineHeight: 18 }}>
                  {t('soul.localMemoryOnly')}
                </Text>
              </View>
            }
          >
            {/* Search Box */}
            <View
              focusWithinStyle={{ backgroundColor: colors().activeRow }}
              style={{
                ...row,
                height: 30,
                paddingHorizontal: 8,
                gap: 6,
                borderRadius: 8,
                backgroundColor: colors().subtle,
              }}
            >
              <Icon name="search" size={12.5} color={colors().muted} />
              <Input
                testID="soul-memory-search"
                placeholder={t('memory.searchPlaceholder')}
                value={memQuery()}
                onChange={(e) => {
                  memQuery.set(e.value);
                  void loadMemories(e.value);
                }}
                style={{
                  flex: 1,
                  height: 26,
                  fontSize: 12,
                  color: colors().ink,
                  placeholderColor: colors().muted,
                }}
              />
            </View>

            {/* Quick Add Row */}
            <View style={{ ...row, gap: 6 }}>
              <Input
                testID="soul-memory-add-input"
                placeholder={t('soul.addMemoryPlaceholder')}
                value={memNewText()}
                onChange={(e) => memNewText.set(e.value)}
                onSubmit={() => void addMemory()}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 30,
                  paddingHorizontal: 9,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  backgroundColor: colors().canvas,
                  color: colors().ink,
                  placeholderColor: colors().muted,
                  fontSize: 12,
                }}
              />
              <Action
                size="xs"
                primary
                icon="plus"
                id="soul-memory-add-btn"
                text={t('memory.addBtn')}
                on={() => void addMemory()}
              />
            </View>

            <If when={memError()}>
              <Text style={{ fontSize: 11.5, color: colors().danger }}>{memError()}</Text>
            </If>

            {/* Memory Entries List */}
            <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6, paddingBottom: 8 }}>
              <If
                when={memItems().length > 0}
                else={
                  <Text
                    style={{
                      fontSize: 12,
                      color: colors().muted,
                      textAlign: 'center',
                      paddingVertical: 28,
                    }}
                  >
                    {memLoading() ? t('common.loading') : t('memory.empty')}
                  </Text>
                }
              >
                <Each of={memItems()} key={(item) => item.id}>
                  {(item) => (
                    <View
                      testID={'soul-memory-item-' + item().id}
                      style={{
                        padding: 10,
                        borderRadius: 9,
                        borderCurve: 'continuous',
                        backgroundColor: colors().card,
                        borderWidth: 1,
                        borderColor: colors().line,
                        gap: 6,
                      }}
                    >
                      <Text style={{ fontSize: 12, color: colors().ink, lineHeight: 17 }}>
                        {item().content}
                      </Text>
                      <View style={{ ...row, gap: 6 }}>
                        <If when={item().workspace}>
                          <Text
                            style={{
                              flex: 1,
                              fontFamily: monoFont(),
                              fontSize: 10.5,
                              color: colors().muted,
                              numberOfLines: 1,
                            }}
                          >
                            {item().workspace!}
                          </Text>
                        </If>
                        <If when={!item().workspace}>
                          <View style={{ flex: 1 }} />
                        </If>
                        <Action
                          size="xs"
                          compact
                          danger
                          icon="trash"
                          id={'soul-memory-del-' + item().id}
                          text={t('common.delete')}
                          on={() => void deleteMemory(item().id)}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </If>
            </Scroll>
          </If>
        </View>
      </If>
    </View>
  );
}
