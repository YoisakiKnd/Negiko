import { effect, Scroll, signal, Text, View, WebView, type WebViewRef } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import type { ComputerRect, PickedElementContext } from '../types';
import { Icon } from './icons';
import { Action, row, wrap } from './kit';

const INSPECTOR_JS = `
(function() {
  if (window.__negikoInspectorInstalled) return;
  window.__negikoInspectorInstalled = true;
  var enabled = false;
  var overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #10b981;background:rgba(16,185,129,0.14);border-radius:4px;display:none;transition:all 40ms ease;';
  if (document.body) document.body.appendChild(overlay);
  function domPathOf(el) {
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 6) {
      var seg = cur.tagName.toLowerCase();
      if (cur.id) { seg += '#' + cur.id; parts.unshift(seg); break; }
      if (cur.className && typeof cur.className === 'string') {
        var cls = cur.className.trim().split(/\\s+/).slice(0, 2).join('.');
        if (cls) seg += '.' + cls;
      }
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }
  window.addEventListener('message', function(ev) {
    try {
      var msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
      if (msg && msg.type === 'negiko-inspect-mode') {
        enabled = !!msg.enabled;
        if (!enabled) overlay.style.display = 'none';
      }
    } catch (e) {}
  });
  document.addEventListener('mousemove', function(ev) {
    if (!enabled) return;
    var el = ev.target;
    if (!el || el === overlay || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect();
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
    overlay.style.display = 'block';
  }, true);
  document.addEventListener('click', function(ev) {
    if (!enabled) return;
    ev.preventDefault();
    ev.stopPropagation();
    var el = ev.target;
    if (!el || !el.tagName) return;
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
    var classes = (typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean) : []);
    var payload = {
      type: 'negiko-element-picked',
      tag: el.tagName.toLowerCase(),
      element_id: el.id || el.getAttribute('data-testid') || null,
      classes: classes,
      text: (el.innerText || el.textContent || '').trim().slice(0, 160),
      dom_path: domPathOf(el),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      data_source: el.getAttribute('data-source') || null
    };
    if (window.nsh && window.nsh.postMessage) {
      window.nsh.postMessage(JSON.stringify(payload));
    }
  }, true);
})();
`;

function originOf(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function LivePreviewPane(props: {
  w: Workspace;
  workspaceDir?: string;
  nodeId?: string;
  htmlContent?: string | null;
}) {
  const { w } = props;
  const defaultUrl = () => {
    const saved = w.livePreviewUrl().trim();
    if (saved) return saved;
    const port = w.activePorts()[0]?.port;
    return port ? `http://localhost:${port}` : 'http://localhost:5173';
  };
  const urlInput = signal(defaultUrl());
  const activeUrl = signal(defaultUrl());
  const mobileViewport = signal(false);
  const inspectMode = signal(false);
  const webViewAvailable = signal<boolean | null>(null);
  const simSelector = signal('button.checkout-btn');
  const resolving = signal(false);
  const resolved = signal<PickedElementContext | null>(null);
  const resolveError = signal('');
  const insertedNote = signal('');
  let wvRef: WebViewRef | null = null;

  queueMicrotask(() => {
    void WebView.available()
      .then((ok) => webViewAvailable.set(ok))
      .catch(() => webViewAvailable.set(false));
  });

  effect(() => {
    const external = w.livePreviewUrl().trim();
    if (external && external !== activeUrl()) {
      urlInput.set(external);
      activeUrl.set(external);
    }
  });

  effect(() => {
    const enabled = inspectMode();
    if (wvRef) {
      try {
        wvRef.postMessage(JSON.stringify({ type: 'negiko-inspect-mode', enabled }));
      } catch {
        /* ignore if not loaded yet */
      }
    }
  });

  const navigate = () => {
    let next = urlInput().trim();
    if (!next) return;
    if (!/^https?:\/\//i.test(next)) next = 'http://' + next;
    urlInput.set(next);
    activeUrl.set(next);
    w.livePreviewUrl.set(next);
  };

  const resolveElement = (picked: {
    tag: string;
    element_id?: string | null;
    classes: string[];
    text: string;
    dom_path: string;
    rect?: ComputerRect | null;
    data_source?: string | null;
  }) => {
    resolving.set(true);
    resolveError.set('');
    insertedNote.set('');
    const nid = props.nodeId || w.activeNodeId();
    const cwd = props.workspaceDir || w.studio.focused()?.cwd || w.selected()?.spec().workspace_dir || '.';
    if (nid !== 'local') {
      resolving.set(false);
      resolveError.set('Local node required');
      return;
    }
    void w
      .requestLocal({
        op: 'preview.resolve_element',
        workspace_dir: cwd,
        tag: picked.tag,
        element_id: picked.element_id ?? null,
        classes: picked.classes,
        text: picked.text,
        dom_path: picked.dom_path,
        rect: picked.rect ?? null,
        data_source: picked.data_source ?? null,
      })
      .then((r) => {
        if (r.op === 'preview.element_resolved') {
          resolved.set(r.context);
        }
      })
      .catch((e) => {
        resolveError.set(e instanceof Error ? e.message : String(e));
      })
      .finally(() => resolving.set(false));
  };

  const handleWebViewMessage = (e: { data: string }) => {
    try {
      const msg = JSON.parse(e.data) as {
        type?: string;
        tag?: string;
        element_id?: string | null;
        classes?: string[];
        text?: string;
        dom_path?: string;
        rect?: ComputerRect | null;
        data_source?: string | null;
      };
      if (inspectMode() && msg.type === 'negiko-element-picked') {
        const rect = msg.rect;
        resolveElement({
          tag: msg.tag || 'div',
          element_id: msg.element_id ?? null,
          classes: Array.isArray(msg.classes) ? msg.classes : [],
          text: msg.text || '',
          dom_path: msg.dom_path || msg.tag || 'div',
          rect: rect ? { x: rect.x, y: rect.y, w: rect.w, h: rect.h } : null,
          data_source: msg.data_source ?? null,
        });
      }
    } catch {
      /* ignore non-JSON webview messages */
    }
  };

  const triggerSimulatedPick = () => {
    const raw = simSelector().trim() || 'button.checkout-btn';
    const [head, ...restClasses] = raw.split('.');
    const [tagPart, idPart] = head.split('#');
    resolveElement({
      tag: tagPart || 'button',
      element_id: idPart || null,
      classes: restClasses.filter(Boolean),
      text: raw,
      dom_path: `main > section > ${raw}`,
      data_source: null,
    });
  };

  const insertPickedPrompt = (ctx: PickedElementContext) => {
    const ok = w.insertPromptSnippet(ctx.prompt_snippet);
    if (ok) {
      insertedNote.set(t('preview.insertedToast'));
    } else {
      resolveError.set('No active composer available');
    }
  };

  const useHtmlArtifact = () => !w.livePreviewUrl().trim() && !!props.htmlContent;

  return (
    <View testID="live-preview-pane" style={{ flex: 1, minHeight: 0, gap: 8 }}>
      {/* Flat URL & Controls Bar */}
      <View
        style={{
          ...wrap,
          gap: 4,
          paddingBottom: 6,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Action
          size="xs"
          compact
          icon="arrowLeft"
          id="live-preview-back"
          text="Back"
          on={() => wvRef?.goBack()}
        />
        <Action
          size="xs"
          compact
          icon="arrowRight"
          id="live-preview-forward"
          text="Forward"
          on={() => wvRef?.goForward()}
        />
        <Action
          size="xs"
          compact
          icon="refresh"
          id="live-preview-reload"
          text={t('common.refresh')}
          on={() => {
            if (wvRef) wvRef.reload();
            else navigate();
          }}
        />
        <Input
          testID="live-preview-url"
          value={urlInput()}
          placeholder={t('preview.urlPlaceholder')}
          onChange={(e) => urlInput.set(e.value)}
          onSubmit={navigate}
          style={{
            flex: 1,
            minWidth: 120,
            height: 26,
            paddingHorizontal: 8,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors().lineStrong,
            backgroundColor: colors().subtle,
            color: colors().ink,
            placeholderColor: colors().muted,
            fontFamily: 'monospace',
            fontSize: 11.5,
          }}
        />
        <Action
          size="xs"
          variant="subtle"
          id="live-preview-viewport-toggle"
          icon={mobileViewport() ? 'smartphone' : 'globe'}
          active={mobileViewport()}
          text={mobileViewport() ? t('preview.mobile') : t('preview.desktop')}
          on={() => mobileViewport.set(!mobileViewport())}
        />
        <Action
          size="xs"
          variant={inspectMode() ? 'solid' : 'subtle'}
          primary={inspectMode()}
          id="live-preview-inspect-toggle"
          text={inspectMode() ? t('preview.inspectOn') : t('preview.inspectOff')}
          on={() => inspectMode.set(!inspectMode())}
        />
      </View>

      {/* Active Inspect Mode Selector Bar (works in both native WebView & headless fallback) */}
      <If when={inspectMode()}>
        <View
          style={{
            ...row,
            gap: 6,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Input
            testID="live-preview-sim-selector"
            value={simSelector()}
            placeholder={t('preview.selectorPlaceholder')}
            onChange={(e) => simSelector.set(e.value)}
            onSubmit={triggerSimulatedPick}
            style={{
              flex: 1,
              height: 26,
              paddingHorizontal: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors().focusRing,
              backgroundColor: colors().subtle,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontFamily: 'monospace',
              fontSize: 11.5,
            }}
          />
          <Action
            size="xs"
            primary
            id="live-preview-pick-simulate"
            text={t('preview.simulatePick')}
            on={triggerSimulatedPick}
          />
        </View>
      </If>

      {/* Picked Element Result Banner */}
      <If when={resolving()}>
        <Text style={{ fontSize: 11.5, color: colors().jade }}>{t('preview.resolving')}</Text>
      </If>
      <If when={resolveError()}>
        <Text style={{ fontSize: 11.5, color: colors().danger }}>{resolveError()}</Text>
      </If>
      <If when={resolved()}>
        {(ctx) => (
          <View
            testID="picked-element-chip"
            style={{
              gap: 6,
              padding: 8,
              borderRadius: 8,
              backgroundColor: colors().soft,
              borderWidth: 1,
              borderColor: colors().focusRing,
            }}
          >
            <View style={{ ...row, gap: 6 }}>
              <Icon name="crosshair" size={13} color={colors().jade} />
              <Text
                style={{
                  flex: 1,
                  fontFamily: 'monospace',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                }}
              >
                {ctx().matched_files.length
                  ? ctx().matched_files.map((m) => m.path + ':' + m.line).join(' · ')
                  : ctx().dom_path}
              </Text>
              <Action
                size="xs"
                primary
                id="picked-element-send-agent"
                text={t('preview.insertPrompt')}
                on={() => insertPickedPrompt(ctx())}
              />
            </View>
            <If when={ctx().matched_files[0]?.snippet}>
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: 11,
                  color: colors().secondary,
                  numberOfLines: 2,
                }}
              >
                {ctx().matched_files[0]?.snippet}
              </Text>
            </If>
            <If when={insertedNote()}>
              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                {insertedNote()}
              </Text>
            </If>
          </View>
        )}
      </If>

      {/* Main WebView or Headless Fallback */}
      <If
        when={webViewAvailable() === true}
        else={
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 10, paddingVertical: 6 }}>
            <View
              style={{
                width: mobileViewport() ? 390 : '100%',
                maxWidth: '100%',
                alignSelf: 'center',
                padding: 12,
                gap: 10,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().subtle,
              }}
            >
              <View style={{ ...row, gap: 6 }}>
                <Icon name="globe" size={15} color={colors().jade} />
                <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: colors().ink }}>
                  {t('preview.fallbackTitle')}
                </Text>
              </View>
              <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().jade }}>
                {useHtmlArtifact() ? 'HTML Artifact Inline Preview' : activeUrl()}
              </Text>
              <Text style={{ fontSize: 11.5, color: colors().secondary, lineHeight: 17 }}>
                {t('preview.fallbackHint')}
              </Text>
              <If when={!inspectMode()}>
                <View style={{ ...row, gap: 6 }}>
                  <Input
                    testID="live-preview-sim-selector"
                    value={simSelector()}
                    placeholder={t('preview.selectorPlaceholder')}
                    onChange={(e) => simSelector.set(e.value)}
                    onSubmit={triggerSimulatedPick}
                    style={{
                      flex: 1,
                      height: 28,
                      paddingHorizontal: 8,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors().lineStrong,
                      backgroundColor: colors().canvas,
                      color: colors().ink,
                      placeholderColor: colors().muted,
                      fontFamily: 'monospace',
                      fontSize: 11.5,
                    }}
                  />
                  <Action
                    size="xs"
                    primary
                    id="live-preview-pick-simulate"
                    text={t('preview.simulatePick')}
                    on={triggerSimulatedPick}
                  />
                </View>
              </If>
            </View>
          </Scroll>
        }
      >
        <View style={{ flex: 1, minHeight: 180, alignItems: 'center' }}>
          <WebView
            ref={(r) => {
              wvRef = r;
            }}
            allowOrigin={useHtmlArtifact() ? undefined : originOf(activeUrl())}
            src={useHtmlArtifact() ? undefined : activeUrl()}
            html={useHtmlArtifact() ? props.htmlContent! : undefined}
            injectedJavaScript={INSPECTOR_JS}
            onMessage={handleWebViewMessage}
            onLoad={() => {
              if (inspectMode() && wvRef) {
                try {
                  wvRef.postMessage(JSON.stringify({ type: 'negiko-inspect-mode', enabled: true }));
                } catch {
                  /* ignore */
                }
              }
            }}
            style={{
              flex: 1,
              width: mobileViewport() ? 390 : '100%',
              maxWidth: '100%',
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors().line,
            }}
          />
        </View>
      </If>
    </View>
  );
}
