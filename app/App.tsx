import { mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from './src/Shell';
import { Workspace } from './src/workspace';

mount(() => {
  const workspace = new Workspace();
  return (
    <Window
      id="main"
      title="Negiko"
      defaultSize={{ width: 1260, height: 840 }}
      minSize={{ width: 640, height: 520 }}
      restoreBounds
      titleBar={{ style: 'hidden', height: 38, controlsOffset: { x: 14, y: 12 } }}
    >
      {() => <Shell w={workspace} />}
    </Window>
  );
});
