import { afterEach, expect, it } from 'vitest';
import { currentMcpAppContexts, reportMcpAppContext } from './mcp-app-contexts';

const views = ['a', 'b', 'c', 'd', 'e'];
const context = (view: string, text = view) => ({
  server: 'shop',
  tool: 'show',
  resourceUri: `ui://shop/${view}.html`,
  text,
});

afterEach(() => {
  for (const view of views) reportMcpAppContext(view, null);
});

it('hands a turn the four latest reports, one per view', () => {
  for (const view of views) reportMcpAppContext(view, context(view));
  reportMcpAppContext('b', context('b', 'again'));
  reportMcpAppContext('d', null);

  expect(currentMcpAppContexts()).toEqual([
    context('a'),
    context('c'),
    context('e'),
    context('b', 'again'),
  ]);

  reportMcpAppContext('a', context('a', 'latest'));
  reportMcpAppContext('d', context('d'));

  expect(currentMcpAppContexts().map((entry) => entry.text)).toEqual([
    'e',
    'again',
    'latest',
    'd',
  ]);
});
