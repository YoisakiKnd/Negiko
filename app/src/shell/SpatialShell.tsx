import { View, type JSX } from 'nsh';
import { colors } from '../theme';
import type { Workspace } from '../workspace';

/**
 * Full-height dual-column native shell (Alma / Herdr style).
 * Left sidebar (#111216) and right stage (#17181D) run edge-to-edge vertically,
 * separated only by a single 1px hairline border — no window-inside-window frame.
 */
export function SpatialShell(props: { w: Workspace; children?: JSX.Element }) {
  return (
    <View
      testID="spatial-shell"
      style={{
        flex: 1,
        flexDirection: 'column',
        minWidth: 0,
        minHeight: 0,
        backgroundColor: colors().canvas,
      }}
    >
      {props.children}
    </View>
  );
}

/**
 * Frameless full-height main stage container (0px outer margin, 0px inner radius, no shadow).
 */
export function InsetCanvas(p: {
  backgroundColor?: string;
  leftGap?: number;
  testID?: string;
  children?: JSX.Element;
}) {
  return (
    <View
      testID={p.testID}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: p.backgroundColor ?? colors().canvas,
        overflow: 'hidden',
      }}
    >
      {p.children}
    </View>
  );
}
