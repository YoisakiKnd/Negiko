import { mount } from 'nsh';
import { isAvailable as desktopAvailable, Window } from 'nsh/desktop';
import { Shell } from './src/Shell';
import { QuickChatWindow } from './src/components/QuickChatModal';
import { Workspace } from './src/workspace';

mount(() => {
  const workspace = new Workspace();
  return [
    <Window
      id="main"
      title="Negiko"
      defaultSize={{ width: 1260, height: 840 }}
      minSize={{ width: 640, height: 520 }}
      restoreBounds
      titleBar={{ style: 'hidden', height: 42, controlsOffset: { x: 14, y: 13 } }}
    >
      {() => <Shell w={workspace} nativeQuickChatWindow={desktopAvailable} />}
    </Window>,
    <If when={desktopAvailable}>
      <QuickChatWindow w={workspace} />
    </If>,
  ];
});
