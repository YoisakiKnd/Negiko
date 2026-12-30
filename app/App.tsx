import { mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from './src/Shell';
import { Workspace } from './src/workspace';

function App() {
  const workspace = new Workspace();
  return <Shell w={workspace} />;
}

mount(() => (
  <Window
    id="main"
    title="Negiko"
    defaultSize={{ width: 1260, height: 840 }}
    minSize={{ width: 640, height: 520 }}
    restoreBounds
    titleBar={{ style: 'hidden', height: 42, controlsOffset: { x: 14, y: 13 } }}
  >
    {App}
  </Window>
));
