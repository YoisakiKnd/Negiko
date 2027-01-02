import { CommandHud } from '../overlays/CommandHud';
import type { Workspace } from '../workspace';

export function CommandPalette(props: { w: Workspace; close: () => void }) {
  return <CommandHud w={props.w} mode="commands" close={props.close} />;
}
