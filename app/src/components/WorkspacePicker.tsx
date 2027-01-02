import { Text, View, type Signal } from 'nsh';
import { label } from './kit';
import { MillerColumnExplorer } from './MillerColumnExplorer';
import type { Studio } from '../studio';
import { t } from '../i18n';

// Choosing a directory does not launch anything. The same selection drives
// pinning, normal launches and the destination of a Bot handoff.
export function WorkspacePicker(props: {
  s: Studio;
  node: Signal<string>;
  cwd: Signal<string>;
  sshHostId?: () => string | null;
}) {
  const { s, node, cwd } = props;
  return (
    <View testID="workspace-picker" style={{ gap: 6 }}>
      <Text style={label}>{t('picker.title')}</Text>
      <MillerColumnExplorer
        w={s.w}
        nodeId={node}
        sshHostId={props.sshHostId}
        cwd={cwd}
        height={236}
        refreshBtnId="Browse subfolders"
        refreshBtnText={t('picker.browseSubfolders')}
        newFolderInputId="folder-name"
        newFolderConfirmId="Create subfolder"
        chooseLocalBtnId="Choose local folder…"
      />
      <If when={node() === 'local' && !props.sshHostId?.() && !!s.w.host}>
        <Text style={label}>{t('picker.grantHint')}</Text>
      </If>
    </View>
  );
}
