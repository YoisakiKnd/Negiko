import { Canvas, View } from 'nsh';
import { colors } from '../theme';

type QrRect = { x: number; y: number; w: number; h: number };

function parseQrSvg(svg: string): { viewW: number; viewH: number; rects: QrRect[] } {
  let viewW = 29;
  let viewH = 29;
  const vb = svg.match(/viewBox\s*=\s*["']\s*([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s*["']/i);
  if (vb) {
    const w = Number(vb[3]);
    const h = Number(vb[4]);
    if (w > 0 && h > 0) {
      viewW = w;
      viewH = h;
    }
  }
  const rects: QrRect[] = [];
  const rectRegex = /<rect\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = rectRegex.exec(svg)) !== null) {
    const attrs = match[1];
    const fillMatch = attrs.match(/fill\s*=\s*["']([^"']+)["']/i);
    const fill = (fillMatch?.[1] ?? '').trim().toLowerCase();
    // Skip full white background rect
    if (fill === '#fff' || fill === '#ffffff' || fill === 'white' || fill === 'none') continue;
    const x = Number(attrs.match(/\bx\s*=\s*["']([\d.-]+)["']/i)?.[1] ?? 0);
    const y = Number(attrs.match(/\by\s*=\s*["']([\d.-]+)["']/i)?.[1] ?? 0);
    const w = Number(attrs.match(/\bwidth\s*=\s*["']([\d.-]+)["']/i)?.[1] ?? 1);
    const h = Number(attrs.match(/\bheight\s*=\s*["']([\d.-]+)["']/i)?.[1] ?? 1);
    if (w > 0 && h > 0 && !(x === 0 && y === 0 && w >= viewW && h >= viewH)) {
      rects.push({ x, y, w, h });
    }
  }

  // Fallback: parse simple M x y h w v h ... path commands if generator emits a single path
  if (!rects.length) {
    const pathRegex = /<path\b[^>]*\bd\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
    while ((match = pathRegex.exec(svg)) !== null) {
      const d = match[1];
      const cellRegex = /M\s*([\d.]+)[,\s]+([\d.]+)\s*h\s*([\d.]+)\s*v\s*([\d.]+)/gi;
      let cell: RegExpExecArray | null;
      while ((cell = cellRegex.exec(d)) !== null) {
        rects.push({
          x: Number(cell[1]),
          y: Number(cell[2]),
          w: Number(cell[3]),
          h: Number(cell[4]),
        });
      }
    }
  }

  return { viewW, viewH, rects };
}

/**
 * Crisp cross-platform QR Code renderer that draws parsed SVG `<rect>`/`<path>`
 * modules directly onto NSH `<Canvas>` — works uniformly on GPUI, Web, iOS, and Android.
 */
export function QrCodeView(props: { svg: string; size?: number; testID?: string }) {
  const size = props.size ?? 168;
  return (
    <View
      testID={props.testID ?? 'mobile-qr-code'}
      style={{
        width: size,
        height: size,
        padding: 8,
        borderRadius: 10,
        borderCurve: 'continuous',
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Canvas
        style={{ width: size - 16, height: size - 16 }}
        draw={(ctx, bounds) => {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, bounds.width, bounds.height);
          const { viewW, viewH, rects } = parseQrSvg(props.svg || '');
          const scaleX = bounds.width / viewW;
          const scaleY = bounds.height / viewH;
          ctx.fillStyle = '#111318';
          for (const r of rects) {
            ctx.fillRect(
              Math.floor(r.x * scaleX),
              Math.floor(r.y * scaleY),
              Math.ceil(r.w * scaleX),
              Math.ceil(r.h * scaleY),
            );
          }
        }}
      />
    </View>
  );
}
