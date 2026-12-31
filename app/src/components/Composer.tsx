import { platform, Clipboard, Picker, Scroll, View, Text, Image, signal } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { Action, label, row, wrap, card } from './kit';
import { Icon, type Glyph } from './icons';
import { colors } from '../theme';
import { t } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { Tune } from './BotEditor';
import type { Resident } from '../resident';
import type { Block, FileEntry } from '../types';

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
    preview = signal('');
  const workspace = session?.pane.cwd ?? bot!.spec().workspace_dir;
  const sshHostId = session?.pane.sshHostId ?? bot?.spec().ssh_host_id ?? null;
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

export function Composer(props: { bot: Resident }) {
  const { bot } = props;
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
        <If when={!bot.running()}>
          <Pop bot={bot} kind="sliders" id="Generation tuning" title={t('composer.tuning')} />
        </If>
        <View style={{ flex: 1 }} />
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
