import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { expandShellGlob } from '../container/src/bash-glob-expand.js';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-glob-expand-');

function workspace(): string {
  const root = makeTempDir();
  fs.mkdirSync(path.join(root, '.hybridclaw'));
  fs.writeFileSync(path.join(root, '.hybridclaw', 'policy.yaml'), '');
  fs.writeFileSync(path.join(root, 'approval-trust.json'), '');
  fs.writeFileSync(path.join(root, 'README.md'), '');
  return root;
}

test.each([
  { glob: '.hybridcl*/policy.yaml', matches: ['.hybridclaw/policy.yaml'] },
  { glob: '.h[y]bridclaw/polic?.yaml', matches: ['.hybridclaw/policy.yaml'] },
  { glob: '.[!x]ybridclaw/*', matches: ['.hybridclaw/policy.yaml'] },
  { glob: 'approval-trust.js?n', matches: ['approval-trust.json'] },
  { glob: 'APPROVAL-*.JSON', matches: ['approval-trust.json'] },
  { glob: '[[:alpha:]]*.md', matches: ['README.md'] },
  // A leading wildcard never matches a dotfile, as in bash.
  { glob: '*', matches: ['README.md', 'approval-trust.json'] },
  { glob: '?hybridclaw', matches: [] },
  { glob: 'missing*/x', matches: [] },
  { glob: 'README.md', matches: ['README.md'] },
])('$glob expands to $matches', ({ glob, matches }) => {
  const root = workspace();
  expect(expandShellGlob(glob, root)?.sort()).toEqual(matches);
  expect(expandShellGlob(path.join(root, glob), '/')?.sort()).toEqual(
    matches.map((match) => path.join(root, match)),
  );
});

test('a glob past the visit budget is reported as unexpanded', () => {
  const root = makeTempDir();
  for (let index = 0; index <= 20_000; index += 1) {
    fs.writeFileSync(path.join(root, `f${index}`), '');
  }
  expect(expandShellGlob('*/x', root)).toBeNull();
});
