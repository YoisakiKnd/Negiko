import { Text, View, type Signal } from 'nsh';
import { Editor, Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { leaf } from '../sessions';
import { Icon } from '../components/icons';
import { Action, row } from '../components/kit';
import { compactInputStyle, fileExt, parentPathOf } from './helpers';

export function FileEditorPane(p: {
  selectedPath: Signal<string>;
  selectedBinary: Signal<boolean>;
  editorText: Signal<string>;
  dirty: Signal<boolean>;
  saving: Signal<boolean>;
  statusMsg: Signal<string>;
  renamingTarget: Signal<{ path: string; parentDir: string } | null>;
  renameTo: Signal<string>;
  onSave: () => void;
  onStartRename: (path: string, parentDir: string) => void;
  onDoRename: () => void;
}) {
  return (
    <View testID="inspector-file-viewer" style={{ flex: 1, minHeight: 0, gap: 6 }}>
      <View
        style={{
          ...row,
          height: 30,
          gap: 4,
          paddingBottom: 4,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Action
          size="xs"
          variant="ghost"
          icon="arrowLeft"
          id="back-to-file-tree"
          text={t('inspector.backToTree')}
          on={() => {
            p.selectedPath.set('');
            p.selectedBinary.set(false);
            p.renamingTarget.set(null);
            p.statusMsg.set('');
          }}
        />
        <Text
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: colors().ink,
            flex: 1,
            numberOfLines: 1,
          }}
        >
          {leaf(p.selectedPath()) +
            (p.dirty() ? ' •' : '') +
            (p.statusMsg() ? ' · ' + p.statusMsg() : '')}
        </Text>
        <Action
          size="xs"
          variant="ghost"
          compact
          icon="edit"
          id="Rename file"
          text={t('inspector.renameFile')}
          on={() => {
            if (p.renamingTarget()?.path === p.selectedPath()) {
              p.renamingTarget.set(null);
            } else {
              p.onStartRename(p.selectedPath(), parentPathOf(p.selectedPath()));
            }
          }}
        />
        <If when={!p.selectedBinary()}>
          <Action
            size="xs"
            primary
            id="Save file"
            text={p.saving() ? t('inspector.saving') : t('inspector.saveFile')}
            disabled={p.saving()}
            on={p.onSave}
          />
        </If>
      </View>

      <If when={p.renamingTarget()?.path === p.selectedPath()}>
        <View style={{ ...row, gap: 4 }}>
          <Input
            testID="inspector-rename-input"
            autoFocus
            value={p.renameTo()}
            onChange={(e) => p.renameTo.set(e.value)}
            onSubmit={p.onDoRename}
            style={compactInputStyle()}
          />
          <Action
            size="xs"
            primary
            id="Apply rename"
            text={t('inspector.applyRename')}
            on={p.onDoRename}
          />
        </View>
      </If>

      <If
        when={p.selectedBinary()}
        else={
          <Editor
            testID="inspector-editor"
            value={p.editorText()}
            language={fileExt(p.selectedPath()) || 'txt'}
            lineNumbers
            highlighting
            softWrap
            onChange={(e) => {
              p.editorText.set(e.value);
              p.dirty.set(true);
              p.statusMsg.set('');
            }}
            style={{
              flex: 1,
              minHeight: 160,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().codeBg,
            }}
          />
        }
      >
        <View
          testID="binary-file-notice"
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: 20,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().card,
          }}
        >
          <Icon name="archive" size={24} color={colors().muted} />
          <Text
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: colors().secondary,
              textAlign: 'center',
            }}
          >
            {t('inspector.binaryUnsupported')}
          </Text>
          <Text style={{ fontSize: 11, color: colors().muted, textAlign: 'center' }}>
            {leaf(p.selectedPath())}
          </Text>
        </View>
      </If>
    </View>
  );
}
