import { expect, open, test } from 'nsh/test';

test('Interleaved PTY bursts publish one frame per pane without dropping bytes', async () => {
  await using app = await open('./OutputBurst.tsx');
  const expected = '1 paint: ' + 'A'.repeat(40) + ' / 1 paint: ' + 'B'.repeat(40);
  await app.waitUntil(() => app.texts().includes(expected));
  await app.wait(50);
  expect(app.texts()).toContain(expected);
});
