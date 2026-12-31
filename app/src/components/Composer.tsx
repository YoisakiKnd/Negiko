import { platform, Clipboard, Picker, Scroll, View, Text, Image, signal } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { Action, Segments, label, row, wrap, card } from './kit';
import { Icon, type Glyph } from './icons';
import { colors } from '../theme';
import { t } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { Tune } from './BotEditor';
import type { Resident } from '../resident';
import type { Block, DesktopAppInfo, FileEntry, SkillSummary } from '../types';

export const source = (b: Block) =>
  b.type === 'image' ? 'data:' + b.mime_type + ';base64,' + b.data_base64 : '';

export async function imageBlock(blob: Blob): Promise<Block> {
  if (blob.size > 4 * 1024 * 1024) throw Error('Image exceeds 4 MiB');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { type: 'image', mime_type: blob.type || 'image/png', data_base64: btoa(raw) };
}

type BrowserProps = (
  | { bot: Resident; mention: boolean }
  | { studio: Studio; pane: Pane; mention: true }
) & { close: () => void };

export function Browser(props: BrowserProps) {
  const { mention, close } = props;
  const bot = 'bot' in props ? props.bot : null;
  const session = 'pane' in props ? props : null;
  const w = session?.studio.w ?? bot!.w;
  const attachments = session?.pane.attachments ?? bot!.attachments;
  const entries = signal<FileEntry[]>([]),
    dir = signal(''),
    query = signal(''),
    preview = signal(''),
    mentionTab = signal<'file' | 'git' | 'terminal' | 'skill'>('file'),
    skillsList = signal<SkillSummary[]>([]);
  const workspace = session?.pane.cwd ?? bot!.spec().workspace_dir;
  const sshHostId = session?.pane.sshHostId ?? bot?.spec().ssh_host_id ?? null;
  const project = !sshHostId && (session?.pane.node ?? bot?.spec().node_id) === 'local' ? workspace : undefined;
  const loadSkills = () => {
    void w
      .requestLocal({ op: 'skills.list', workspace: project })
      .then((r) => {
        if (r.op === 'skills.entries')
          skillsList.set(r.skills.filter((s) => s.enabled));
      })
      .catch(() => {});
  };
  const insertGitDiff = () =>
    void w.run(async () => {
      const r = await w.requestNode({
        op: 'local.git_diff',
        cwd: workspace,
        path: null,
        staged: false,
      });
      const diff =
        r.op === 'local.git_diff_preview'
          ? r.unified_diff || '(clean working tree)'
          : '(git diff unavailable)';
      attachments.update((l) => [
        ...l,
        { name: '@git-diff', block: { type: 'text', text: '@git-diff\n' + diff } },
      ]);
      close();
    });
  const insertTerminalScreen = () => {
    const ptyPane =
      w.studio.panes().find((p) => p.kind === 'pty' && !p.closed()) ??
      w.studio.panes().find((p) => p.kind === 'pty');
    if (!ptyPane) {
      w.fail(t('mention.noTerminal'));
      return;
    }
    const raw = ptyPane.grid?.contents() || '';
    const last80 = raw.split('\n').slice(-80).join('\n').trim() || '(empty terminal buffer)';
    attachments.update((l) => [
      ...l,
      {
        name: '@terminal',
        block: { type: 'text', text: '@terminal:' + ptyPane.title() + '\n' + last80 },
      },
    ]);
    close();
  };
  const insertSkill = (skill: SkillSummary) =>
    void w.run(async () => {
      let body = skill.content || skill.description;
      try {
        const r = await w.requestLocal({ op: 'skills.read', id: skill.id, workspace: project });
        if (r.op === 'skills.content' && r.content) body = r.content;
      } catch {
        /* use summary description */
      }
      attachments.update((l) => [
        ...l,
        {
          name: '@skill:' + skill.name,
          block: { type: 'text', text: `@skill:${skill.name}\n${body}` },
        },
      ]);
      close();
    });
  const absolute = (path: string) =>
    path ? joinPath(workspace, path.replaceAll('/', workspace.includes('\\') ? '\\' : '/')) : workspace;
  const open = (path: string) =>
    w.run(async () => {
      const r = sshHostId
        ? session
          ? await session.studio.request(session.pane.node, {
              op: 'sftp.list_dir',
              ssh_host_id: sshHostId,
              path: absolute(path),
            })
          : await bot!.request({
              op: 'sftp.list_dir',
              ssh_host_id: sshHostId,
              path: absolute(path),
            })
        : session
          ? await session.studio.request(session.pane.node, {
              op: 'local.fs_tree',
              path: absolute(path),
            })
          : await bot!.request({ op: 'local.workspace_tree', workspace, path: path || '.' });
      if (r.op === 'sftp.entries' || r.op === 'local.fs_entries') {
        dir.set(path);
        query.set('');
        entries.set(r.entries);
        preview.set('');
      }
    });
  queueMicrotask(() => open(''));
  const file = (e: FileEntry) => {
    const path = (dir() ? dir() + '/' : '') + e.name;
    if (e.is_dir) return open(path);
    void w.run(async () => {
      const r = sshHostId
        ? session
          ? await session.studio.request(session.pane.node, {
              op: 'sftp.read_file',
              ssh_host_id: sshHostId,
              path: absolute(path),
              max_bytes: 65536,
            })
          : await bot!.request({
              op: 'sftp.read_file',
              ssh_host_id: sshHostId,
              path: absolute(path),
              max_bytes: 65536,
            })
        : session
          ? await session.studio.request(session.pane.node, {
              op: 'local.fs_read',
              path: absolute(path),
              max_bytes: 65536,
            })
          : await bot!.request({ op: 'local.workspace_read', workspace, path });
      if (r.op !== 'local.fs_content') return;
      const text = r.content + (r.truncated ? '\n[truncated]' : '');
      if (mention) {
        attachments.update((l) => [
          ...l,
          { name: '@' + path, block: { type: 'text', text: '@file:' + path + '\n' + text } },
        ]);
        close();
      } else preview.set(text);
    });
  };
  return (
    <View testID="mention-browser" style={{ gap: 8 }}>
      <If when={mention}>
        <Segments
          size="xs"
          items={['file', 'git', 'terminal', 'skill']}
          labels={{
            file: t('mention.tab.file'),
            git: t('mention.tab.git'),
            terminal: t('mention.tab.terminal'),
            skill: t('mention.tab.skill'),
          }}
          value={mentionTab()}
          set={(v) => {
            const next = v as 'file' | 'git' | 'terminal' | 'skill';
            mentionTab.set(next);
            if (next === 'skill') loadSkills();
          }}
        />
      </If>
      <If when={!mention || mentionTab() === 'file'}>
        <Text style={{ ...label, color: colors().ink, numberOfLines: 1 }}>{workspace + '/' + dir()}</Text>
      <If when={!mention}>
        <View style={wrap}>
          <Action
            size="xs"
            variant="subtle"
            id="Git status"
            text={t('composer.gitStatus')}
            icon="gitBranch"
            on={() =>
              w.run(async () => {
                if (sshHostId) {
                  const r = await bot!.request({
                    op: 'ssh.git_status',
                    ssh_host_id: sshHostId,
                    cwd: workspace,
                  });
                  if (r.op === 'local.git_state')
                    preview.set(
                      (r.branch ?? 'HEAD') +
                        '\n' +
                        r.changes.map((c) => `${c.index_status}${c.worktree_status} ${c.path}`).join('\n'),
                    );
                } else {
                  const r = await bot!.request({ op: 'local.workspace_git', workspace });
                  if (r.op === 'local.exec_output') preview.set(r.stdout + r.stderr);
                }
              })
            }
          />
          <If when={!sshHostId}>
            <Each of={['Cursor', 'VS Code', 'Zed', 'Finder']}>
              {(editor) => (
                <Action
                  size="xs"
                  variant="subtle"
                  text={editor()}
                  on={() =>
                    w.run(async () => {
                      await bot!.request({
                        op: 'local.open_app',
                        app: editor().toLowerCase().replace(' ', ''),
                        target: workspace,
                      });
                    })
                  }
                />
              )}
            </Each>
          </If>
        </View>
      </If>
      <Input
        testID="file-search"
        value={query()}
        onChange={(e) => query.set(e.value)}
        placeholder={t('composer.filterFiles')}
        style={{
          height: 30,
          fontSize: 12.5,
          color: colors().ink,
          placeholderColor: colors().muted,
          backgroundColor: colors().subtle,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          borderRadius: 7,
          paddingHorizontal: 9,
        }}
      />
      <Scroll style={{ maxHeight: 230 }}>
        <If when={dir()}>
          <Action size="xs" text=".." on={() => open(dir().split('/').slice(0, -1).join('/'))} />
        </If>
        <Each of={entries().filter((e) => e.name.toLowerCase().includes(query().toLowerCase()))}>
          {(e) => (
            <Action
              size="xs"
              icon={e().is_dir ? 'folder' : 'fileText'}
              text={e().name}
              on={() => file(e())}
            />
          )}
        </Each>
      </Scroll>
      <If when={preview()}>
        <View selectable>
          <Text style={{ color: colors().ink, fontFamily: 'monospace', fontSize: 12 }}>{preview()}</Text>
        </View>
      </If>
      </If>
      <If when={mention && mentionTab() === 'git'}>
        <View style={{ gap: 8, paddingVertical: 4 }}>
          <Action
            size="xs"
            primary
            icon="gitBranch"
            id="mention-insert-git-diff"
            text={t('mention.insertGitDiff')}
            on={insertGitDiff}
          />
        </View>
      </If>
      <If when={mention && mentionTab() === 'terminal'}>
        <View style={{ gap: 8, paddingVertical: 4 }}>
          <Action
            size="xs"
            primary
            icon="terminal"
            id="mention-insert-terminal"
            text={t('mention.insertTerminal')}
            on={insertTerminalScreen}
          />
        </View>
      </If>
      <If when={mention && mentionTab() === 'skill'}>
        <View style={{ gap: 6, paddingVertical: 4 }}>
          <If
            when={skillsList().length > 0}
            else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('mention.noSkills')}</Text>}
          >
            <Each of={skillsList()} key={(s) => s.id}>
              {(sk) => (
                <Action
                  size="xs"
                  variant="subtle"
                  icon="layers"
                  id={'mention-skill-' + sk().id}
                  text={`${sk().name} · ${sk().description}`}
                  on={() => insertSkill(sk())}
                />
              )}
            </Each>
          </If>
        </View>
      </If>
    </View>
  );
}

function Pop(props: { bot: Resident; kind: Glyph; id: string; title: string }) {
  const { bot, kind, id, title } = props;
  const opened = signal(false);
  const pending = signal(bot.spec());
  return (
    <Popover
      placement="top"
      open={opened()}
      onOpenChange={(e) => {
        if (e.open) pending.set(bot.spec());
        opened.set(e.open);
      }}
      trigger={
        <View
          role="button"
          testID={id}
          accessibilityLabel={title}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name={kind} size={14} color={colors().secondary} />
        </View>
      }
      popupStyle={{
        ...card,
        width: 326,
        maxHeight: 465,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
      }}
    >
      <If when={opened()}>
        <If
          when={kind === 'atSign'}
          else={
            <Scroll style={{ maxHeight: 420 }}>
              <Tune spec={pending} />
              <Action
                primary
                id="Apply tuning"
                text={t('composer.applyTuning')}
                on={() =>
                  bot.w.run(async () => {
                    await bot.w.saveBot(pending(), bot);
                    opened.set(false);
                  })
                }
              />
            </Scroll>
          }
        >
          <Browser bot={bot} mention close={() => opened.set(false)} />
        </If>
      </If>
    </Popover>
  );
}

export function WindowCaptureButton(props: {
  w: import('../workspace').Workspace;
  onAttach: (name: string, block: Block) => void;
}) {
  const open = signal(false);
  const apps = signal<DesktopAppInfo[]>([]);
  const loading = signal(false);

  const loadApps = () => {
    loading.set(true);
    void props.w
      .requestLocal({ op: 'computer.list_apps' })
      .then((r) => {
        if (r.op === 'computer.output' && r.output.apps) {
          apps.set(r.output.apps);
        }
      })
      .catch(() => {})
      .finally(() => loading.set(false));
  };

  const capture = (pid: number, windowId: number, labelText: string) => {
    open.set(false);
    void props.w.run(async () => {
      const r = await props.w.requestLocal({
        op: 'computer.capture_window_quick',
        pid,
        window_id: windowId,
      });
      if (r.op === 'computer.window_captured' && r.png_base64) {
        props.onAttach(`🪟 ${r.app_name || labelText}`, {
          type: 'image',
          mime_type: 'image/png',
          data_base64: r.png_base64,
        });
      }
    });
  };

  return (
    <Popover
      open={open()}
      onOpenChange={(e) => {
        open.set(e.open);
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
        boxShadow: colors().shadowMd,
      }}
      trigger={
        <View
          role="button"
          testID="capture-window-btn"
          accessibilityLabel={t('composer.captureWindow')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="camera" size={14} color={colors().secondary} />
        </View>
      }
    >
      <View testID="capture-window-popover" style={{ gap: 6 }}>
        <Text style={label}>{t('composer.captureTitle')}</Text>
        <If
          when={apps().length > 0}
          else={
            <Text style={{ fontSize: 12, color: colors().muted }}>
              {loading() ? t('common.loading') : t('composer.captureEmpty')}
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
                      on={() => capture(app().pid, win().window_id, app().name)}
                    />
                  )}
                </Each>
              )}
            </Each>
          </Scroll>
        </If>
      </View>
    </Popover>
  );
}

export function Composer(props: { bot: Resident }) {
  const { bot } = props;
  const goalOpen = signal(false);
  const goalCondition = signal('');
  const goalRounds = signal('3');
  const voiceRecording = signal(false);
  const triggerVoiceDictation = () => {
    if (voiceRecording()) return;
    voiceRecording.set(true);
    void bot.w
      .requestLocal({ op: 'voice.record_clip', duration_secs: 5 })
      .then((r) => {
        if (r.op === 'voice.transcribed' && r.text.trim()) {
          const prev = bot.prompt();
          bot.prompt.set(prev ? `${prev} ${r.text.trim()}` : r.text.trim());
        }
      })
      .catch((e) => bot.w.fail(e))
      .finally(() => voiceRecording.set(false));
  };
  const add = (name: string, block: Block) =>
    bot.attachments.update((l) => [...l, { name, block }]);
  const addFile = async (file: File, name = file.name) => {
    if (file.type.startsWith('image/')) return add(name, await imageBlock(file));
    if (file.size > 131072) throw Error(name + ' exceeds 128 KiB');
    const content = await file.text();
    if (content.includes('\0')) throw Error('Select a text file');
    add(name, { type: 'text', text: '@file:' + name + '\n' + content });
  };
  const attach = (kind: string) =>
    bot.w.run(async () => {
      if (kind === 'paste') {
        const pic = await Clipboard.readImage();
        if (!pic) throw Error('No image on the clipboard');
        add('Clipboard', await imageBlock(await (await fetch(pic.url)).blob()));
        return;
      }
      if (kind === 'image') {
        for (const p of await Picker.pickImages({ multiple: true, limit: 4, maxDimension: 1800 }))
          add(p.file.name, await imageBlock(p.file));
        return;
      }
      const files =
        kind === 'folder'
          ? await Picker.pickFolder({ maxSize: 131072 })
          : await Picker.pickFiles({ multiple: true, maxSize: 131072 });
      for (const f of files) {
        if (!f.file) throw Error(f.name + ' exceeds 128 KiB');
        await addFile(f.file, f.relativePath || f.name);
      }
    });
  const hasInput = () => !!bot.prompt().trim() || bot.attachments().length > 0;
  const ctxPct = () => {
    const est = bot.estimatedContextTokens();
    return Math.min(100, Math.max(0, Math.round((est / 200000) * 100)));
  };
  return (
    <View
      focusWithinStyle={{ borderColor: colors().focusRing }}
      style={{
        backgroundColor: colors().card,
        borderRadius: 15,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 8,
        gap: 6,
        width: '100%',
        maxWidth: 780,
        alignSelf: 'center',
        transitionProperty: 'colors',
        transitionDuration: 120,
      }}
    >
      {/* In-Flight Message Queue Bar */}
      <If when={bot.queuedPrompts().length > 0}>
        <View
          testID="inflight-queue-bar"
          style={{
            gap: 5,
            padding: 8,
            borderRadius: 9,
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().focusRing,
          }}
        >
          <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
            {t('inflight.title', { n: bot.queuedPrompts().length })}
          </Text>
          <Each of={bot.queuedPrompts()} key={(q) => q.id}>
            {(item) => (
              <View style={{ ...row, gap: 6 }}>
                <Text style={{ flex: 1, fontSize: 12, color: colors().ink, numberOfLines: 1 }}>
                  {item().text}
                </Text>
                <Action
                  size="xs"
                  primary
                  id={'steer-queued-' + item().id}
                  text={t('inflight.steerNow')}
                  on={() => bot.steerNow(item().id)}
                />
                <Action
                  size="xs"
                  variant="ghost"
                  id={'withdraw-queued-' + item().id}
                  text={t('inflight.withdraw')}
                  on={() => bot.removeQueued(item().id)}
                />
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Quote Chip */}
      <If when={bot.quote()}>
        {(q) => (
          <View
            testID="composer-quote-chip"
            style={{
              ...row,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
              backgroundColor: colors().subtle,
              borderLeftWidth: 3,
              borderColor: colors().jade,
              gap: 6,
            }}
          >
            <Icon name="quote" size={12} color={colors().jade} />
            <Text style={{ flex: 1, fontSize: 11.5, color: colors().secondary, numberOfLines: 2 }}>
              {`${q().author}: ${q().text}`}
            </Text>
            <Action size="xs" compact icon="close" text={t('common.close')} on={() => bot.quote.set(null)} />
          </View>
        )}
      </If>

      {/* Active Goal Loop Banner */}
      <If when={bot.goalLoop().active}>
        <View
          testID="goal-loop-active-banner"
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 8,
            backgroundColor: colors().soft,
            borderWidth: 1,
            borderColor: colors().focusRing,
            gap: 8,
          }}
        >
          <Text style={{ fontSize: 11.5, fontWeight: 700, color: colors().jade }}>
            {t('goalLoop.badge', {
              cur: bot.goalLoop().currentRound + 1,
              max: bot.goalLoop().maxRounds,
            })}
          </Text>
          <Text style={{ flex: 1, fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>
            {bot.goalLoop().condition}
          </Text>
          <Action size="xs" danger id="stop-goal-loop" text={t('goalLoop.stop')} on={() => bot.stopGoalLoop()} />
        </View>
      </If>

      <If when={bot.attachments().length}>
        <View style={{ ...wrap, gap: 4 }}>
          <Each of={bot.attachments()}>
            {(f, i) => (
              <View style={row}>
                <If when={f().block.type === 'image'}>
                  <Image src={source(f().block)} style={{ width: 34, height: 34, borderRadius: 6 }} />
                </If>
                <Action
                  size="xs"
                  variant="subtle"
                  text={f().name}
                  icon="close"
                  on={() => bot.attachments.update((l) => l.filter((_, k) => k !== i()))}
                />
              </View>
            )}
          </Each>
        </View>
      </If>
      <Input
        testID="composer"
        pasteMaxSize={4 * 1024 * 1024}
        onPaste={(e) => {
          if (e.tooLarge.length) bot.w.fail('Pasted file exceeds 4 MiB');
          if (e.files.length)
            void bot.w.run(async () => {
              for (const file of e.files) await addFile(file);
            });
        }}
        multiline
        submitBehavior="submit"
        placeholder={t('composer.placeholder', { name: bot.spec().name })}
        value={bot.prompt()}
        onSubmit={() => bot.send()}
        onChange={(e) => bot.prompt.set(e.value)}
        style={{
          height: 52,
          paddingHorizontal: 2,
          paddingVertical: 4,
          fontSize: 14.5,
          color: colors().ink,
          placeholderColor: colors().muted,
          fontSmoothing: 'antialiased',
        }}
      />
      <View style={{ ...wrap, minHeight: 28, gap: 3, alignItems: 'center' }}>
        <View
          role="button"
          testID="Attach File"
          accessibilityLabel={t('composer.attachFile')}
          onPress={() => void attach('file')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="paperclip" size={14} color={colors().secondary} />
        </View>
        <View
          role="button"
          testID="Attach Image"
          accessibilityLabel={t('composer.attachImage')}
          onPress={() => void attach('image')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="image" size={14} color={colors().secondary} />
        </View>
        <WindowCaptureButton w={bot.w} onAttach={add} />
        <View
          role="button"
          testID="Paste Image"
          accessibilityLabel={t('composer.pasteImage')}
          onPress={() => void attach('paste')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="copy" size={14} color={colors().secondary} />
        </View>
        <If when={platform.os !== 'ios' && platform.os !== 'android'}>
          <View
            role="button"
            testID="Attach Folder"
            accessibilityLabel={t('composer.attachFolder')}
            onPress={() => void attach('folder')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              width: 26,
              height: 26,
              borderRadius: 7,
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="folderOpen" size={14} color={colors().secondary} />
          </View>
        </If>
        <Pop bot={bot} kind="atSign" id="Mention file" title={t('composer.mentionFile')} />
        <View
          role="button"
          testID="composer-voice-btn"
          accessibilityLabel={t('voice.dictateBtn')}
          onPress={triggerVoiceDictation}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            backgroundColor: voiceRecording() ? colors().soft : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="mic" size={14} color={voiceRecording() ? colors().jade : colors().secondary} />
        </View>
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
            boxShadow: colors().shadowMd,
          }}
          trigger={
            <View
              role="button"
              testID="goal-loop-trigger"
              accessibilityLabel={t('goalLoop.trigger')}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                width: 26,
                height: 26,
                borderRadius: 7,
                backgroundColor: bot.goalLoop().active ? colors().soft : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="target" size={14} color={bot.goalLoop().active ? colors().jade : colors().secondary} />
            </View>
          }
        >
          <View testID="goal-loop-popover" style={{ gap: 8 }}>
            <Text style={{ fontSize: 13, fontWeight: 700, color: colors().ink }}>{t('goalLoop.title')}</Text>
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
              <Text style={{ fontSize: 11.5, color: colors().secondary, flex: 1 }}>{t('goalLoop.maxRounds')}</Text>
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
                  bot.startGoalLoop(goalCondition(), Number(goalRounds()) || 3);
                  goalOpen.set(false);
                }}
              />
              <If when={bot.goalLoop().active}>
                <Action
                  size="xs"
                  danger
                  text={t('goalLoop.stop')}
                  on={() => {
                    bot.stopGoalLoop();
                    goalOpen.set(false);
                  }}
                />
              </If>
            </View>
          </View>
        </Popover>
        <If when={!bot.running()}>
          <Pop bot={bot} kind="sliders" id="Generation tuning" title={t('composer.tuning')} />
        </If>
        <View style={{ flex: 1 }} />
        <View
          role="button"
          testID="context-gauge-pill"
          accessibilityLabel={t('telemetry.compactNow')}
          onPress={() => bot.compactContext()}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: 999,
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: ctxPct() >= bot.w.v7Settings().chat.auto_compact_pct ? colors().amber : colors().line,
            gap: 4,
            marginRight: 4,
            cursor: 'pointer',
          }}
        >
          <Text
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              fontVariant: ['tabular-nums'],
              color: ctxPct() >= bot.w.v7Settings().chat.auto_compact_pct ? colors().amber : colors().secondary,
            }}
          >
            {t('telemetry.ctxGauge', { pct: ctxPct() })}
          </Text>
        </View>
        <If when={bot.running() && bot.prompt().trim()}>
          <Action
            size="xs"
            variant="subtle"
            id="enqueue-inflight-btn"
            text={t('inflight.enqueueBtn')}
            on={() => bot.enqueuePrompt(bot.prompt(), 'follow_up')}
          />
        </If>
        <If
          when={bot.running()}
          else={
            <View
              role="button"
              testID="Send"
              accessibilityLabel={t('composer.send')}
              onPress={() => {
                if (!bot.loading()) bot.send();
              }}
              hoverStyle={bot.loading() ? undefined : { opacity: 0.9 }}
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: hasInput() ? colors().accent : colors().subtle,
                opacity: bot.loading() ? 0.45 : 1,
                cursor: bot.loading() ? 'not-allowed' : 'pointer',
                transitionProperty: 'colors, opacity',
                transitionDuration: 120,
              }}
            >
              <Icon name="arrowUp" size={14} color={hasInput() ? '#FFFFFF' : colors().muted} />
            </View>
          }
        >
          <View
            role="button"
            testID="Stop"
            accessibilityLabel={t('composer.stop')}
            onPress={() => bot.stop()}
            hoverStyle={{ opacity: 0.85 }}
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors().dangerSoft,
              borderWidth: 1,
              borderColor: colors().danger,
              cursor: 'pointer',
            }}
          >
            <Icon name="stop" size={12} color={colors().danger} />
          </View>
        </If>
      </View>
    </View>
  );
}
