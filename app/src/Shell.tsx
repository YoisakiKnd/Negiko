import { cleanup, Scroll, View, Text } from 'nsh';
import { BotView } from './views/BotView';
import { SettingsModal } from './components/SettingsModal';
import { Action, card, danger, ink, jade, label, paper, wrap } from './components/kit';
import { policies } from './types';
import type { Workspace } from './workspace';

export function Shell(props: { w: Workspace }) {
  const { w } = props;
  cleanup(() => w.close());
  queueMicrotask(() => void w.run(() => w.init()));
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: paper,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      <View style={{ ...wrap, padding: 12, borderBottomWidth: 1, borderColor: '#DBE4DF' }}>
        <Text style={{ fontSize: 21, fontWeight: 700, color: ink, paddingHorizontal: 6 }}>Negiko</Text>
        <Action text="Bot" active={w.view() === 'Bot'} on={() => w.view.set('Bot')} />
        <Action text="Studio" active={w.view() === 'Studio'} on={() => w.view.set('Studio')} />
        <View style={{ flex: 1 }} />
        <If when={w.host}>
          <Action
            text="Local"
            active={w.mode() === 'Local'}
            on={() => {
              if (w.mode() !== 'Local') void w.run(() => w.switchMode('Local'));
            }}
          />
        </If>
        <Action
          text="Cloud"
          active={w.mode() === 'Cloud'}
          on={() => {
            if (!w.account()) w.settings.set('Account');
            else if (w.mode() !== 'Cloud') void w.run(() => w.switchMode('Cloud'));
          }}
        />
        <Text style={{ ...label, color: w.link.status() === 'Online' ? jade : ink }}>
          {w.link.status()}
        </Text>
        <If when={w.info()}>
          {(info) => (
            <View style={wrap}>
              <Action text={policies[info().node.security_mode]} on={() => w.settings.set('Nodes')} />
              <If when={info().paired_id && info().node.security_mode !== 'local_only'}>
                <Action
                  danger
                  text="Disconnect remote"
                  on={() => void w.policy('local_only').catch((e) => w.fail(e))}
                />
              </If>
            </View>
          )}
        </If>
        <Action
          text="Settings"
          on={() => w.settings.set(w.host && !w.account() ? 'Providers' : 'Account')}
        />
      </View>
      <If when={w.notice() && !w.settings()}>
        <View style={{ ...wrap, padding: 8 }}>
          <Text style={{ flex: 1, color: danger }}>{w.notice()}</Text>
          <Action text="Dismiss" on={() => w.notice.set('')} />
        </View>
      </If>
      <If
        when={w.view() === 'Bot'}
        else={
          <Scroll style={{ flex: 1 }} contentStyle={{ padding: 24, gap: 20 }}>
            <Text style={{ fontSize: 27, fontWeight: 700, color: ink }}>Studio</Text>
            <If
              when={w.dispatch()}
              else={<Text style={label}>Dispatch a Bot reply to prepare a workspace task.</Text>}
            >
              {(task) => (
                <View style={card}>
                  <Text style={label}>WORKSPACE BRIEF · NOT EXECUTED</Text>
                  <Text style={{ color: jade }}>{task().agent + ' · ' + task().nodeId}</Text>
                  <Text style={label}>{task().cwd}</Text>
                  <View selectable>
                    <Text style={{ fontSize: 15, lineHeight: 23, color: ink }}>{task().brief}</Text>
                  </View>
                </View>
              )}
            </If>
          </Scroll>
        }
      >
        <BotView w={w} />
      </If>
      <If when={w.settings()}>
        <SettingsModal w={w} />
      </If>
    </View>
  );
}
