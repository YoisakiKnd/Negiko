import { View, type JSX } from 'nsh';
import { colors } from '../theme';
import { useTitleBar } from '../components/Chrome';

/**
 * 40px minimal contextual canvas header inside the inset rounded canvas.
 * Holds only controls relevant to the active domain — zero redundant global nav.
 */
export function CanvasHeader(p: {
  height?: number;
  backgroundColor?: string;
  borderBottom?: boolean;
  left?: JSX.Element;
  right?: JSX.Element;
  children?: JSX.Element;
}) {
  const tb = useTitleBar();
  const h = p.height ?? 40;
  return (
    <View
      desktop={{ windowDrag: true }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        height: h,
        flexShrink: 0,
        paddingLeft: 14,
        paddingRight: Math.max(12, (tb().right ?? 0) + 8),
        gap: 8,
        backgroundColor: p.backgroundColor ?? colors().canvas,
        borderBottomWidth: p.borderBottom === false ? 0 : 1,
        borderColor: colors().line,
      }}
    >
      {p.left}
      {p.children}
      {p.right}
    </View>
  );
}
