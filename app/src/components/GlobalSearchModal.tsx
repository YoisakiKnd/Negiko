import { cleanup, keymap, Overlay, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { textOf } from '../resident';
import type { SearchHit } from '../types';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { row } from './kit';

export function GlobalSearchModal(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const query = signal('');
  const remoteHits = signal<SearchHit[]>([]);
  const loading = signal(false);

  const runSearch = (q: string) => {
    const clean = q.trim();
    if (!clean) {
      remoteHits.set([]);
      return;
    }
    loading.set(true);
    void w
      .requestLocal({ op: 'search.global', query: clean, limit: 25 })
      .then((r) => {
        if (r.op === 'search.results') remoteHits.set(r.hits);
      })
      .catch(() => {})
      .finally(() => loading.set(false));
  };

  const localBotHits = (): SearchHit[] => {
    const q = query().trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const bot of w.bots()) {
      for (const m of bot.thread().messages) {
        const txt = textOf(m);
        if (txt.toLowerCase().includes(q) || bot.spec().name.toLowerCase().includes(q)) {
          hits.push({
            id: `local-bot-${bot.spec().id}-${m.id}`,
            kind: 'bot',
            title: `${bot.spec().name} · ${bot.thread().title || t('bot.newThread')}`,
            snippet: txt.slice(0, 140),
            target_id: bot.spec().id,
            updated_at_ms: m.created_at_ms,
            workspace: bot.spec().workspace_dir,
          });
          break;
        }
      }
    }
    return hits;
  };

  const combinedHits = () => {
    const seen = new Set<string>();
    const out: SearchHit[] = [];
    for (const h of [...localBotHits(), ...remoteHits()]) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      out.push(h);
    }
    return out;
  };

  const jumpTo = (hit: SearchHit) => {
    close();
    if (hit.kind === 'bot') {
      w.view.set('Bot');
      w.activeRoom.set(null);
      const b = w.bots().find((x) => x.spec().id === hit.target_id);
      if (b) void w.select(b);
    } else if (hit.kind === 'studio' || hit.kind === 'studio_session' || hit.kind === 'terminal') {
      w.view.set('Studio');
      const pane = w.studio.panes().find((p) => p.id === (hit.target_id ?? hit.id));
      if (pane) w.studio.focus(pane);
    } else if (hit.kind === 'skill') {
      w.openSettings('Prompts & Skills');
    } else if (hit.kind === 'memory') {
      w.openSettings('Memory');
    }
  };

  cleanup(keymap.bind('escape', close));

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#0000007A',
        backdropFilter: 'blur(6px)',
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingTop: 72,
        paddingHorizontal: 20,
      }}
    >
      <View
        onPress={close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID="global-search-modal"
        style={{
          width: 620,
          maxWidth: '100%',
          maxHeight: '72%',
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          borderRadius: 13,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            ...row,
            height: 46,
            paddingHorizontal: 14,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Icon name="search" size={15} color={colors().jade} />
          <Input
            testID="global-search-input"
            autoFocus
            placeholder={t('globalSearch.placeholder')}
            value={query()}
            onChange={(e) => {
              query.set(e.value);
              runSearch(e.value);
            }}
            onSubmit={() => {
              const first = combinedHits()[0];
              if (first) jumpTo(first);
            }}
            style={{
              flex: 1,
              height: 36,
              fontSize: 13.5,
              color: colors().ink,
              placeholderColor: colors().muted,
            }}
          />
          <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
            ⌘⇧F
          </Text>
        </View>

        <Scroll style={{ maxHeight: 400 }} contentStyle={{ padding: 8, gap: 4 }}>
          <If
            when={combinedHits().length > 0}
            else={
              <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                <Text style={{ fontSize: 12.5, color: colors().muted }}>
                  {loading() ? t('common.loading') : t('globalSearch.empty')}
                </Text>
              </View>
            }
          >
            <Each of={combinedHits()} key={(h) => h.id}>
              {(hit) => (
                <View
                  role="button"
                  testID={'search-hit-' + hit().id}
                  onPress={() => jumpTo(hit())}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 8,
                    gap: 3,
                    cursor: 'pointer',
                  }}
                >
                  <View style={{ ...row, gap: 6 }}>
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: colors().jade,
                        backgroundColor: colors().soft,
                        paddingHorizontal: 5,
                        paddingVertical: 1,
                        borderRadius: 4,
                      }}
                    >
                      {hit().kind.toUpperCase()}
                    </Text>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13,
                        fontWeight: 600,
                        color: colors().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {hit().title}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 12, color: colors().secondary, numberOfLines: 2 }}>
                    {hit().snippet}
                  </Text>
                </View>
              )}
            </Each>
          </If>
        </Scroll>
      </View>
    </Overlay>
  );
}
