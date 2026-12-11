import { globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

const plugins = globSync('plugins/*/hybridclaw.plugin.yaml').map((file) => {
  const manifest = parse(readFileSync(file, 'utf8'));
  return join(dirname(file), manifest.entrypoint) + '!';
});

export default {
  workspaces: {
    '.': {
      entry: ['src/cli-entry.ts!', 'src/plugin-sdk.ts!', ...plugins],
      project: ['src/**/*.ts!', 'plugins/**/*.{ts,js,mjs}!'],
    },
    container: { entry: ['src/index.ts!'], project: ['src/**/*.ts!'] },
    console: {
      entry: ['src/main.tsx!'],
      project: ['src/**/*.{ts,tsx}!', '!src/**/*.test.*'],
    },
    desktop: {
      entry: ['src/main.ts!'],
      project: ['src/**/*.ts!', '!src/**/*.test.ts'],
    },
  },
};
