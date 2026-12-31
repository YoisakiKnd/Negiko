import { Clipboard, Image, Scroll, signal, Text, View } from 'nsh';
import { TextView } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { joinPath } from '../studio';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, Segments, card, row, wrap } from './kit';
import { LivePreviewPane } from './LivePreviewPane';

export type ArtifactKind = 'svg' | 'mermaid' | 'html' | 'csv' | 'markdown';

export type ExtractedArtifact = {
  id: string;
  kind: ArtifactKind;
  title: string;
  content: string;
  ext: string;
};

export function extractArtifactsFromText(text: string, prefix = 'art'): ExtractedArtifact[] {
  const results: ExtractedArtifact[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = fenceRegex.exec(text)) !== null) {
    const lang = (match[1] || '').trim().toLowerCase();
    const body = match[2].trim();
    if (!body) continue;
    idx++;
    if (lang === 'svg' || (lang === 'xml' && body.startsWith('<svg'))) {
      results.push({ id: `${prefix}-svg-${idx}`, kind: 'svg', title: `SVG Graphic #${idx}`, content: body, ext: 'svg' });
    } else if (lang === 'mermaid') {
      results.push({ id: `${prefix}-mmd-${idx}`, kind: 'mermaid', title: `Mermaid Diagram #${idx}`, content: body, ext: 'mmd' });
    } else if (lang === 'html') {
      results.push({ id: `${prefix}-html-${idx}`, kind: 'html', title: `HTML Document #${idx}`, content: body, ext: 'html' });
    } else if (lang === 'csv') {
      results.push({ id: `${prefix}-csv-${idx}`, kind: 'csv', title: `CSV Table #${idx}`, content: body, ext: 'csv' });
    } else if ((lang === 'markdown' || lang === 'md') && body.length >= 160) {
      results.push({ id: `${prefix}-md-${idx}`, kind: 'markdown', title: `Markdown Doc #${idx}`, content: body, ext: 'md' });
    }
  }
  return results;
}

function parseCsvRows(raw: string): string[][] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 40)
    .map((line) => line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, '')));
}

function parseMermaidSteps(raw: string): { type: string; edges: { from: string; to: string; label?: string }[] } {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  const header = lines[0] || 'flowchart';
  const edges: { from: string; to: string; label?: string }[] = [];
  for (const line of lines.slice(1)) {
    const m = line.match(/^([^->\n]+?)\s*(?:-->|->|->>|==>)\s*(?:\|([^|]+)\|)?\s*(.+)$/);
    if (m) {
      edges.push({ from: m[1].trim(), to: m[3].trim(), label: m[2]?.trim() });
    }
  }
  return { type: header, edges };
}

function stripHtmlPreview(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<\/(p|div|h1|h2|h3|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function svgToDataUri(svg: string): string {
  try {
    const encoded = btoa(unescape(encodeURIComponent(svg)));
    return `data:image/svg+xml;base64,${encoded}`;
  } catch {
    return '';
  }
}

function MermaidPreview(props: { content: string }) {
  const parsed = () => parseMermaidSteps(props.content);
  return (
    <View
      testID="artifact-mermaid-preview"
      style={{
        padding: 12,
        borderRadius: 9,
        backgroundColor: colors().canvas,
        borderWidth: 1,
        borderColor: colors().line,
        gap: 8,
      }}
    >
      <Text style={{ fontSize: 11, fontWeight: 700, color: colors().jade }}>
        {`Mermaid · ${parsed().type}`}
      </Text>
      <If
        when={parsed().edges.length > 0}
        else={
          <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
            {props.content}
          </Text>
        }
      >
        <Each of={parsed().edges} key="index">
          {(edge) => (
            <View style={{ ...row, gap: 6, flexWrap: 'wrap' }}>
              <View
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 7,
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().focusRing,
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink }}>
                  {edge().from}
                </Text>
              </View>
              <Text style={{ fontSize: 11, color: colors().jade }}>
                {edge().label ? `— ${edge().label} →` : '→'}
              </Text>
              <View
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 7,
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink }}>
                  {edge().to}
                </Text>
              </View>
            </View>
          )}
        </Each>
      </If>
    </View>
  );
}

export function ArtifactsPane(props: {
  w: Workspace;
  artifacts: ExtractedArtifact[];
  workspaceDir?: string;
  nodeId?: string;
}) {
  const { w } = props;
  const selectedId = signal<string | null>(w.activeArtifactId());
  const showSource = signal(false);

  const current = () => {
    const list = props.artifacts;
    if (!list.length) return null;
    const wanted = selectedId() || w.activeArtifactId();
    return list.find((a) => a.id === wanted) ?? list[list.length - 1];
  };

  const saveToWorkspace = (art: ExtractedArtifact) => {
    const cwd = props.workspaceDir || w.selected()?.spec().workspace_dir;
    const nid = props.nodeId || w.activeNodeId();
    if (!cwd || !nid) {
      void Clipboard.writeText(art.content);
      return;
    }
    const target = joinPath(cwd, `artifact-${art.id.replace(/[^a-z0-9_-]/gi, '')}.${art.ext}`);
    void w.studio
      .request(nid, { op: 'local.fs_save', path: target, content: art.content, expected_sha256: null })
      .then(() => {
        w.pushToast({ title: t('artifacts.savedToast', { path: target }), tone: 'success' });
      })
      .catch((e) => w.fail(e));
  };

  const htmlArtifact = () => {
    const cur = current();
    if (cur?.kind === 'html') return cur.content;
    return props.artifacts.find((a) => a.kind === 'html')?.content ?? null;
  };

  return (
    <View testID="artifacts-pane" style={{ flex: 1, minHeight: 0, gap: 8 }}>
      <View style={{ ...row, justifyContent: 'space-between' }}>
        <Segments
          size="xs"
          items={['artifacts', 'live']}
          testIDs={{ artifacts: 'preview-mode-artifacts', live: 'preview-mode-live' }}
          labels={{
            artifacts: t('preview.modeArtifacts'),
            live: t('preview.modeLive'),
          }}
          value={w.livePreviewMode()}
          set={(v) => w.livePreviewMode.set(v as 'artifacts' | 'live')}
        />
      </View>
      <If
        when={w.livePreviewMode() === 'artifacts'}
        else={
          <LivePreviewPane
            w={w}
            workspaceDir={props.workspaceDir}
            nodeId={props.nodeId}
            htmlContent={htmlArtifact()}
          />
        }
      >
      <If
        when={props.artifacts.length > 0}
        else={
          <View
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
              gap: 8,
            }}
          >
            <Icon name="layers" size={22} color={colors().muted} />
            <Text style={{ fontSize: 12, color: colors().muted, textAlign: 'center', lineHeight: 18 }}>
              {t('artifacts.empty')}
            </Text>
          </View>
        }
      >
        {/* Artifact Picker Pills */}
        <View style={{ ...wrap, gap: 4 }}>
          <Each of={props.artifacts} key={(a) => a.id}>
            {(art) => (
              <Action
                size="xs"
                variant="subtle"
                id={'artifact-pill-' + art().id}
                active={current()?.id === art().id}
                text={`${art().kind.toUpperCase()} · ${art().title}`}
                on={() => {
                  selectedId.set(art().id);
                  w.activeArtifactId.set(art().id);
                }}
              />
            )}
          </Each>
        </View>

        <If when={current()}>
          {(art) => (
            <View style={{ ...card, flex: 1, minHeight: 0, padding: 10, gap: 8 }}>
              <View style={{ ...row, gap: 6 }}>
                <Text style={{ flex: 1, fontSize: 12.5, fontWeight: 700, color: colors().ink, numberOfLines: 1 }}>
                  {art().title}
                </Text>
                <Action
                  size="xs"
                  variant="ghost"
                  id="artifact-toggle-source"
                  text={showSource() ? t('artifacts.renderToggle') : t('artifacts.sourceToggle')}
                  on={() => showSource.set(!showSource())}
                />
                <Action
                  size="xs"
                  variant="ghost"
                  compact
                  icon="copy"
                  id="artifact-copy"
                  text={t('common.copy')}
                  on={() => void Clipboard.writeText(art().content)}
                />
                <Action
                  size="xs"
                  variant="subtle"
                  icon="download"
                  id="artifact-save"
                  text={t('artifacts.saveWorkspace')}
                  on={() => saveToWorkspace(art())}
                />
              </View>

              <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 8, paddingBottom: 8 }}>
                <If
                  when={!showSource()}
                  else={
                    <View selectable style={{ padding: 10, borderRadius: 8, backgroundColor: colors().canvas }}>
                      <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
                        {art().content}
                      </Text>
                    </View>
                  }
                >
                  {/* SVG Visual Preview */}
                  <If when={art().kind === 'svg'}>
                    <View
                      testID="artifact-svg-preview"
                      style={{
                        padding: 12,
                        borderRadius: 9,
                        backgroundColor: colors().canvas,
                        borderWidth: 1,
                        borderColor: colors().line,
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <If when={svgToDataUri(art().content)}>
                        {(uri) => (
                          <Image
                            src={uri()}
                            style={{ width: 260, height: 180, borderRadius: 6 }}
                          />
                        )}
                      </If>
                      <Text style={{ fontSize: 11, color: colors().muted }}>SVG Vector Preview</Text>
                    </View>
                  </If>

                  {/* CSV Bordered Table */}
                  <If when={art().kind === 'csv'}>
                    <View
                      testID="artifact-csv-table"
                      style={{
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        overflow: 'hidden',
                      }}
                    >
                      <Each of={parseCsvRows(art().content)} key="index">
                        {(cells, rowIdx) => (
                          <View
                            style={{
                              flexDirection: 'row',
                              backgroundColor:
                                rowIdx() === 0 ? colors().activeRow : rowIdx() % 2 === 0 ? colors().subtle : colors().canvas,
                              borderBottomWidth: 1,
                              borderColor: colors().line,
                            }}
                          >
                            <Each of={cells()} key="index">
                              {(cell) => (
                                <View
                                  style={{
                                    flex: 1,
                                    paddingHorizontal: 8,
                                    paddingVertical: 5,
                                    borderRightWidth: 1,
                                    borderColor: colors().line,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 11.5,
                                      fontWeight: rowIdx() === 0 ? 700 : 400,
                                      color: colors().ink,
                                    }}
                                  >
                                    {cell()}
                                  </Text>
                                </View>
                              )}
                            </Each>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  {/* Mermaid Diagram Structured Render */}
                  <If when={art().kind === 'mermaid'}>
                    <MermaidPreview content={art().content} />
                  </If>

                  {/* HTML Preview */}
                  <If when={art().kind === 'html'}>
                    <View
                      testID="artifact-html-preview"
                      style={{
                        padding: 12,
                        borderRadius: 9,
                        backgroundColor: colors().canvas,
                        borderWidth: 1,
                        borderColor: colors().line,
                        gap: 6,
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                        HTML Document Preview
                      </Text>
                      <Text style={{ fontSize: 12.5, color: colors().ink, lineHeight: 19 }}>
                        {stripHtmlPreview(art().content) || art().content}
                      </Text>
                    </View>
                  </If>

                  {/* Markdown Preview */}
                  <If when={art().kind === 'markdown'}>
                    <View testID="artifact-md-preview">
                      <TextView selectable markdown={art().content} />
                    </View>
                  </If>
                </If>
              </Scroll>
            </View>
          )}
        </If>
      </If>
      </If>
    </View>
  );
}
