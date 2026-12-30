import { mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from './src/Shell';
import { Workspace } from './src/workspace';

function App() {
  const workspace = new Workspace();
  return <Shell w={workspace} />;
}
mount(() => (
  <Window id="main" title="Negiko">
    {App}
  </Window>
));
