import { platform, Clipboard, Picker, Scroll, View, Text, Image, signal } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { Action, label, row, wrap, card } from './kit';
import { Icon, type Glyph } from './icons';
import { colors } from '../theme';
import { Tune } from './BotEditor';
import type { Resident } from '../resident';
import type { Block, FileEntry } from '../types';
export const source = (b: Block) =>
  b.type === 'image' ? 'data:' + b.mime_type + ';base64,' + b.data_base64 : '';
async function imageBlock(blob: Blob): Promise<Block> {
  if (blob.size > 4 * 1024 * 1024) throw Error('Image exceeds 4 MiB');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { type: 'image', mime_type: blob.type || 'image/png', data_base64: btoa(raw) };
}
export function Browser(props: { bot: Resident; mention: boolean; close: () => void }) {
  const { bot, mention, close } = props;
  const entries = signal<FileEntry[]>([]),
    dir = signal(''),
    query = signal(''),
    preview = signal('');
  const workspace = bot.spec().workspace_dir;
  const open = (path: string) =>
    bot.w.run(async () => {
      const r = await bot.request({ op: 'local.workspace_tree', workspace, path: path || '.' });
      if (r.op === 'local.fs_entries') {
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
    void bot.w.run(async () => {
      const r = await bot.request({ op: 'local.workspace_read', workspace, path });
      if (r.op !== 'local.fs_content') return;
      const text = r.content + (r.truncated ? '\n[truncated]' : '');
      if (mention) {
        bot.attachments.update((l) => [
          ...l,
          { name: '@' + path, block: { type: 'text', text: '@file:' + path + '\n' + text } },
        ]);
        close();
      } else preview.set(text);
    });
  };
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ ...label, color: colors().ink }}>{workspace + '/' + dir()}</Text>
      <If when={!mention}>
        <View style={wrap}>
          <Action
            text="Git status"
            icon="gitBranch"
            on={() =>
              bot.w.run(async () => {
                const r = await bot.request({ op: 'local.workspace_git', workspace });
                if (r.op === 'local.exec_output') preview.set(r.stdout + r.stderr);
              })
            }
          />
          <Each of={['Cursor', 'VS Code', 'Zed', 'Finder']}>
            {(editor) => (
              <Action
                text={editor()}
                on={() =>
                  bot.w.run(async () => {
                    await bot.request({
                      op: 'local.open_app',
                      app: editor().toLowerCase().replace(' ', ''),
                      target: workspace,
                    });
                  })
                }
              />
            )}
          </Each>
        </View>
      </If>
      <Input
        testID="file-search"
        value={query()}
        onChange={(e) => query.set(e.value)}
        placeholder="Filter files…"
        style={{ color: colors().ink, padding: 9 }}
      />
      <Scroll style={{ maxHeight: 230 }}>
        <If when={dir()}>
          <Action text=".." on={() => open(dir().split('/').slice(0, -1).join('/'))} />
        </If>
        <Each of={entries().filter((e) => e.name.toLowerCase().includes(query().toLowerCase()))}>
          {(e) => <Action icon={e().is_dir ? 'folder' : 'code'} text={e().name} on={() => file(e())} />}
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
function Pop(props: { bot: Resident; kind: Glyph; title: string }) {
  const { bot, kind, title } = props;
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
        <View role="button" testID={title} accessibilityLabel={title} style={{ padding: 8 }}>
          <Icon name={kind} />
        </View>
      }
      popupStyle={{ ...card, width: 326, maxHeight: 465 }}
    >
      <If when={opened()}>
        <If
          when={kind === 'atSign'}
          else={
            <Scroll style={{ maxHeight: 420 }}>
              <Tune spec={pending} />
              <Action
                primary
                text="Apply tuning"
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
  const add = (name: string, block: Block) => bot.attachments.update((l) => [...l, { name, block }]);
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
  return (
    <View style={{ ...card, padding: 12, gap: 6, width: '100%', maxWidth: 820, alignSelf: 'center' }}>
      <If when={bot.attachments().length}>
        <View style={wrap}>
          <Each of={bot.attachments()}>
            {(f, i) => (
              <View style={row}>
                <If when={f().block.type === 'image'}>
                  <Image src={source(f().block)} style={{ width: 42, height: 42, borderRadius: 7 }} />
                </If>
                <Action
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
        placeholder={'Message ' + bot.spec().name + '…'}
        value={bot.prompt()}
        onSubmit={() => bot.send()}
        onChange={(e) => bot.prompt.set(e.value)}
        style={{
          height: 58,
          padding: 6,
          fontSize: 16,
          color: colors().ink,
          placeholderColor: colors().secondary,
        }}
      />
      <View style={{ ...wrap, gap: 2 }}>
        <Action compact icon="paperclip" text="Attach File" on={() => attach('file')} />
        <Action compact icon="image" text="Attach Image" on={() => attach('image')} />
        <Action compact icon="copy" text="Paste Image" on={() => attach('paste')} />
        <If when={platform.os !== 'ios' && platform.os !== 'android'}>
          <Action compact icon="folderOpen" text="Attach Folder" on={() => attach('folder')} />
        </If>
        <Pop bot={bot} kind="atSign" title="Mention file" />
        <If when={!bot.running()}>
          <Pop bot={bot} kind="sliders" title="Generation tuning" />
        </If>
        <View style={{ flex: 1 }} />
        <If
          when={bot.running()}
          else={
            <Action primary icon="send" text="Send" disabled={bot.loading()} on={() => bot.send()} />
          }
        >
          <Action danger icon="stop" text="Stop" on={() => bot.stop()} />
        </If>
      </View>
    </View>
  );
}
