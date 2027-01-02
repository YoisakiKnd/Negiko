import { Image, Picker, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon, type Glyph } from './icons';
import { BOT_AVATAR_ICONS, isValidHexColor } from '../botTemplates';
import { StatusDot } from '../design/Primitives';
import type { BotSpec } from '../resident';
import type { Workspace } from '../workspace';

const VALID_ICON_SET = new Set<string>(BOT_AVATAR_ICONS);
const MAX_AVATAR_DATA_URL_BYTES = 500 * 1024;
const ALLOWED_AVATAR_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export async function pickAvatarDataUrl(w?: Workspace): Promise<string | null> {
  const picks = await Picker.pickImages({ multiple: false, limit: 1, maxDimension: 512 });
  const blob = picks[0]?.file;
  if (!blob) return null;
  const mime = (blob.type || 'image/png').toLowerCase();
  if (!ALLOWED_AVATAR_MIMES.has(mime)) {
    const msg = t('editor.avatarInvalidType');
    if (w) {
      w.pushToast({ title: msg, tone: 'warning' });
      return null;
    }
    throw Error(msg);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  const dataUrl = `data:${mime};base64,${btoa(raw)}`;
  if (dataUrl.length > MAX_AVATAR_DATA_URL_BYTES) {
    const msg = t('editor.avatarTooLarge');
    if (w) {
      w.pushToast({ title: msg, tone: 'warning' });
      return null;
    }
    throw Error(msg);
  }
  return dataUrl;
}

export function BotAvatar(props: {
  spec: Pick<BotSpec, 'name' | 'badge' | 'color' | 'avatar_image' | 'avatar_icon'>;
  size?: number;
  radius?: number;
  dotTone?: 'online' | 'pending' | null;
  dotRingColor?: string;
  testID?: string;
}) {
  const size = () => props.size ?? 32;
  const radius = () => props.radius ?? Math.max(6, Math.round(size() * 0.28));
  const rawColor = () => props.spec.color?.trim() || '';
  const hasHex = () => isValidHexColor(rawColor());
  const tileBg = () => (hasHex() ? rawColor() + '24' : colors().subtle);
  const iconGlyph = (): Glyph | null => {
    const ic = props.spec.avatar_icon?.trim() || '';
    return VALID_ICON_SET.has(ic) ? (ic as Glyph) : null;
  };
  const labelText = () =>
    (props.spec.badge?.trim() || props.spec.name?.trim().slice(0, 1) || 'B')
      .toUpperCase()
      .slice(0, 2);
  const imgSrc = () => props.spec.avatar_image?.trim() || '';

  return (
    <View
      testID={props.testID}
      style={{
        position: 'relative',
        width: size(),
        height: size(),
        borderRadius: radius(),
        borderCurve: 'continuous',
        backgroundColor: tileBg(),
        borderWidth: imgSrc() ? 1 : 0,
        borderColor: colors().line,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <If
        when={imgSrc()}
        else={
          <If
            when={iconGlyph()}
            else={
              <Text
                style={{
                  fontSize: Math.max(10, Math.round(size() * 0.39)),
                  fontWeight: 600,
                  color: hasHex() ? rawColor() : colors().ink,
                  fontSmoothing: 'antialiased',
                }}
              >
                {labelText()}
              </Text>
            }
          >
            {(glyph) => (
              <Icon
                name={glyph()}
                size={Math.max(12, Math.round(size() * 0.52))}
                color={hasHex() ? rawColor() : colors().ink}
              />
            )}
          </If>
        }
      >
        {(src) => (
          <Image
            src={src()}
            style={{
              width: size(),
              height: size(),
              borderRadius: radius(),
            }}
          />
        )}
      </If>

      <If when={props.dotTone}>
        {(tone) => (
          <View
            style={{
              position: 'absolute',
              right: -1.5,
              bottom: -1.5,
              padding: 1.5,
              borderRadius: 6,
              backgroundColor: props.dotRingColor ?? colors().sidebar,
            }}
          >
            <StatusDot tone={tone()} size={size() >= 28 ? 5.5 : 4.5} />
          </View>
        )}
      </If>
    </View>
  );
}
