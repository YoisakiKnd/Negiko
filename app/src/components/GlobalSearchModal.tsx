import { CommandHud } from '../overlays/CommandHud';
import type { Workspace } from '../workspace';

export function GlobalSearchModal(props: { w: Workspace; close: () => void }) {
  return <CommandHud w={props.w} mode="search" close={props.close} />;
}
