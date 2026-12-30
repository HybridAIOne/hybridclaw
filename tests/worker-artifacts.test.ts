import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import {
  type BrowserFrameSink,
  remapOutputArtifacts,
  stashBrowserFrameLine,
  stashSlideSamplesLine,
  takeBrowserFrame,
  takeSlideSamples,
} from '../src/infra/worker-artifacts.js';
import type { ContainerOutput } from '../src/types/container.js';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-worker-artifacts-');

function makeWorkspace(...files: string[]): string {
  const workspace = makeTempDir();
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true });
    fs.writeFileSync(path.join(workspace, file), 'file');
  }
  return workspace;
}

function outputWith(artifactPath: string): ContainerOutput {
  return {
    status: 'success',
    result: 'ok',
    toolsUsed: [],
    artifacts: [
      {
        path: artifactPath,
        filename: 'output.pdf',
        mimeType: 'application/pdf',
      },
    ],
  };
}

test.each([
  ['/workspace/output.pdf', undefined],
  // A display root of its own, and one below the default root.
  ['/app/output.pdf', '/app'],
  ['/workspace/sub/output.pdf', '/workspace/sub'],
])(
  'maps the artifact path %s with display root %s',
  (reported, displayRoot) => {
    const workspace = makeWorkspace('output.pdf');
    const output = outputWith(reported);

    remapOutputArtifacts(output, workspace, displayRoot);

    expect(output.artifacts).toEqual([
      {
        path: path.join(workspace, 'output.pdf'),
        filename: 'output.pdf',
        mimeType: 'application/pdf',
      },
    ]);
  },
);

test('keeps an artifact path that already is a host path', () => {
  // The display root is a parent of the workspace, as on a host whose data
  // directory lies under /workspace.
  const parent = makeWorkspace('data/agents/main/output.pdf');
  const hostPath = path.join(parent, 'data/agents/main/output.pdf');
  const output = outputWith(hostPath);

  remapOutputArtifacts(output, path.dirname(hostPath), parent);

  expect(output.artifacts).toMatchObject([{ path: hostPath }]);
});

test.each([
  ['a file link', 'report.pdf', 'output.pdf'],
  ['a folder link', 'linked/output.pdf', '.'],
])(
  'drops an artifact behind %s that leaves the workspace',
  (_name, reported, target) => {
    const outside = makeWorkspace('output.pdf');
    const workspace = makeWorkspace();
    fs.symlinkSync(
      path.join(outside, target),
      path.join(workspace, reported.split('/')[0]),
    );
    const output = outputWith(`/workspace/${reported}`);

    remapOutputArtifacts(output, workspace);

    expect(output.artifacts).toBeUndefined();
  },
);

test('attaches a browser frame, with its host path, to the next browser result', () => {
  const frame = '.browser-artifacts/frames/frame-1.jpg';
  const workspace = makeWorkspace(frame);
  const entry: BrowserFrameSink = {
    browserFrameWorkspace: { path: workspace },
  };
  expect(stashBrowserFrameLine(entry, '[tool] browser_click: {}')).toBe(false);
  expect(
    stashBrowserFrameLine(
      entry,
      `[browser-frame] {"url":"https://shop.example/checkout","title":"Checkout","frame":"${frame}"}`,
    ),
  ).toBe(true);

  expect(takeBrowserFrame(entry, 'browser_click', 'start')).toBeUndefined();
  expect(takeBrowserFrame(entry, 'web_fetch', 'finish')).toBeUndefined();
  expect(takeBrowserFrame(entry, 'browser_click', 'finish')).toEqual({
    url: 'https://shop.example/checkout',
    title: 'Checkout',
    frame: path.join(workspace, frame),
  });
  expect(takeBrowserFrame(entry, 'browser_click', 'finish')).toBeUndefined();
});

test("carries a sign-in ask to the sign-in tool's finish event", () => {
  const entry: BrowserFrameSink = {};
  expect(
    stashBrowserFrameLine(
      entry,
      '[browser-frame] {"url":"https://hybridai.one/login","title":"Login","signIn":{"host":"hybridai.one"}}',
    ),
  ).toBe(true);

  expect(takeBrowserFrame(entry, 'browser_sign_in', 'finish')).toEqual({
    url: 'https://hybridai.one/login',
    title: 'Login',
    signIn: { host: 'hybridai.one' },
  });
});

test('drops a browser frame path that leaves the workspace', () => {
  const entry: BrowserFrameSink = {
    browserFrameWorkspace: { path: '/srv/agents/main/workspace' },
  };
  stashBrowserFrameLine(
    entry,
    '[browser-frame] {"url":"https://shop.example/","title":"Shop","frame":"../../secrets.jpg"}',
  );
  expect(takeBrowserFrame(entry, 'browser_navigate', 'finish')).toEqual({
    url: 'https://shop.example/',
    title: 'Shop',
  });
});

test('attaches sample slides, with host paths, to the slide samples result', () => {
  const looks = ['.slide-samples/1/look-1.png', '.slide-samples/1/look-2.png'];
  const workspace = makeWorkspace(...looks);
  const entry: BrowserFrameSink = {
    browserFrameWorkspace: { path: workspace },
  };
  expect(
    stashSlideSamplesLine(
      entry,
      '[slide-samples] {"question":"Which look?","looks":[{"title":"Calm","note":"Light","image":".slide-samples/1/look-1.png"},{"title":"Bold","image":".slide-samples/1/look-2.png"}],"formats":["powerpoint","google_slides"]}',
    ),
  ).toBe(true);

  expect(takeSlideSamples(entry, 'bash', 'finish')).toBeUndefined();
  expect(takeSlideSamples(entry, 'show_slide_samples', 'finish')).toEqual({
    question: 'Which look?',
    looks: [
      {
        title: 'Calm',
        note: 'Light',
        image: path.join(workspace, looks[0]),
      },
      {
        title: 'Bold',
        image: path.join(workspace, looks[1]),
      },
    ],
    formats: ['powerpoint', 'google_slides'],
  });
  expect(
    takeSlideSamples(entry, 'show_slide_samples', 'finish'),
  ).toBeUndefined();
});

test('drops sample slides when a picture leaves the workspace', () => {
  const entry: BrowserFrameSink = {
    browserFrameWorkspace: {
      path: makeWorkspace('.slide-samples/1/look-1.png'),
    },
  };
  stashSlideSamplesLine(
    entry,
    '[slide-samples] {"looks":[{"title":"Calm","image":".slide-samples/1/look-1.png"},{"title":"Bold","image":"../../secrets.png"}]}',
  );
  expect(
    takeSlideSamples(entry, 'show_slide_samples', 'finish'),
  ).toBeUndefined();
});
