import { describe, expect, it } from 'vitest';
import {
  ActivityTraceBuilder,
  parseActivityTrace,
  serializeActivityTrace,
} from '../src/types/activity-trace.js';

describe('ActivityTraceBuilder', () => {
  it('round-trips live background tools and closes them in terminal snapshots', () => {
    const builder = new ActivityTraceBuilder();
    builder.startTool('web_search', 'example data', 'call_a');
    const live = builder.build(20, true);
    expect(live).not.toBeNull();
    expect(parseActivityTrace(serializeActivityTrace(live!))).toMatchObject({
      running: true,
      steps: [{ kind: 'tool', status: 'running' }],
    });
    const terminal = builder.build(30);
    expect(parseActivityTrace(serializeActivityTrace(terminal!))).toMatchObject(
      {
        steps: [{ kind: 'tool', status: 'done' }],
      },
    );
    expect(terminal?.running).toBeUndefined();
  });
  it('merges consecutive thinking deltas and collapses tool start/finish', () => {
    const builder = new ActivityTraceBuilder();
    builder.pushThinking('Weighing ');
    builder.pushThinking('options');
    builder.startTool('exec', 'npm test');
    builder.finishTool('exec', 420, 'ok');

    const trace = builder.build(1200);
    expect(trace).toEqual({
      steps: [
        { kind: 'thinking', text: 'Weighing options' },
        {
          kind: 'tool',
          toolName: 'exec',
          status: 'done',
          argsPreview: 'npm test',
          resultPreview: 'ok',
          durationMs: 420,
        },
      ],
      elapsedMs: 1200,
    });
  });

  it('records assistant drafts separately from thinking before tools', () => {
    const builder = new ActivityTraceBuilder();
    builder.pushThinking('Checking context.');
    builder.pushDraft('\n\nI need a location before I can continue.');
    builder.startTool('message', 'run message send');

    const trace = builder.build();
    expect(trace?.steps).toEqual([
      { kind: 'thinking', text: 'Checking context.' },
      {
        kind: 'draft',
        text: 'I need a location before I can continue.',
      },
      {
        kind: 'tool',
        toolName: 'message',
        status: 'done',
        argsPreview: 'run message send',
      },
    ]);
  });

  it('matches finish to the most recent running call of the same tool', () => {
    const builder = new ActivityTraceBuilder();
    builder.startTool('read', 'a.ts');
    builder.startTool('read', 'b.ts');
    builder.finishTool('read', 10, 'b done');

    // The finish binds to the latest running call (b.ts) — it carries the
    // result and duration. a.ts never got a finish; build() coerces its
    // leftover running state to done but leaves it without a result.
    const trace = builder.build();
    expect(trace?.steps).toEqual([
      { kind: 'tool', toolName: 'read', status: 'done', argsPreview: 'a.ts' },
      {
        kind: 'tool',
        toolName: 'read',
        status: 'done',
        argsPreview: 'b.ts',
        resultPreview: 'b done',
        durationMs: 10,
      },
    ]);
  });

  it('pairs a finish with its start by tool call id', () => {
    const builder = new ActivityTraceBuilder();
    builder.startTool('web_search', 'site:a.example', 'call_a');
    builder.startTool('web_search', 'site:b.example', 'call_b');
    builder.finishTool('web_search', 801, 'a results', 'call_a');
    builder.finishTool('web_search', 4700, 'b results', 'call_b');

    expect(builder.build()?.steps).toMatchObject([
      { argsPreview: 'site:a.example', resultPreview: 'a results' },
      { argsPreview: 'site:b.example', resultPreview: 'b results' },
    ]);
  });

  it('coerces a still-running tool to done in the terminal build', () => {
    const builder = new ActivityTraceBuilder();
    builder.startTool('exec', 'sleep');
    const trace = builder.build();
    expect(trace?.steps).toEqual([
      { kind: 'tool', toolName: 'exec', status: 'done', argsPreview: 'sleep' },
    ]);
  });

  it('returns null for an empty trace and reports isEmpty', () => {
    const builder = new ActivityTraceBuilder();
    expect(builder.isEmpty()).toBe(true);
    expect(builder.build(100)).toBeNull();
    builder.pushThinking('');
    expect(builder.isEmpty()).toBe(true);
  });

  it('omits a negative elapsed and keeps zero', () => {
    const builder = new ActivityTraceBuilder();
    builder.pushThinking('x');
    expect(builder.build(-5)).toEqual({
      steps: [{ kind: 'thinking', text: 'x' }],
    });
    expect(builder.build(0)).toEqual({
      steps: [{ kind: 'thinking', text: 'x' }],
      elapsedMs: 0,
    });
  });
});

describe('serialize/parseActivityTrace round-trip', () => {
  it('round-trips a built trace', () => {
    const builder = new ActivityTraceBuilder();
    builder.pushThinking('think');
    builder.startTool('exec', 'ls');
    builder.finishTool('exec', 5, 'files');
    const trace = builder.build(900);
    if (!trace) throw new Error('expected a trace');

    const parsed = parseActivityTrace(serializeActivityTrace(trace));
    expect(parsed).toEqual(trace);
  });

  it('keeps the site a sign-in or a card was asked for, and only a site', () => {
    const builder = new ActivityTraceBuilder();
    builder.startTool('browser_sign_in', '{}', 'call-1');
    builder.finishTool('browser_sign_in', 40, 'asked', 'call-1', {
      signIn: { host: 'shop.example' },
    });
    builder.finishTool('browser_fill_payment', 40, 'asked', 'call-2', {
      paymentCard: { host: 'shop.example' },
    });
    const trace = builder.build();
    if (!trace) throw new Error('expected a trace');
    const parsed = parseActivityTrace(serializeActivityTrace(trace));
    expect(parsed?.steps[0]).toMatchObject({
      toolName: 'browser_sign_in',
      signIn: { host: 'shop.example' },
    });
    expect(parsed?.steps[1]).toMatchObject({
      toolName: 'browser_fill_payment',
      paymentCard: { host: 'shop.example' },
    });
    expect(
      parseActivityTrace(
        JSON.stringify({
          steps: [
            { kind: 'tool', toolName: 'a', signIn: { host: 7 } },
            { kind: 'tool', toolName: 'b', signIn: 'shop.example' },
          ],
        }),
      )?.steps.map((step) => 'signIn' in step),
    ).toEqual([false, false]);
  });

  it('returns null for corrupt or non-trace JSON', () => {
    expect(parseActivityTrace(null)).toBeNull();
    expect(parseActivityTrace('')).toBeNull();
    expect(parseActivityTrace('{bad')).toBeNull();
    expect(parseActivityTrace('{"steps":"nope"}')).toBeNull();
    expect(parseActivityTrace('{"steps":[]}')).toBeNull();
  });

  it('drops malformed steps but keeps valid ones', () => {
    const parsed = parseActivityTrace(
      JSON.stringify({
        steps: [
          { kind: 'thinking', text: 'ok' },
          { kind: 'draft', text: 'draft text' },
          { kind: 'thinking' },
          { kind: 'draft' },
          { kind: 'tool' },
          { kind: 'tool', toolName: 'exec', durationMs: 'nan' },
          { kind: 'mystery' },
        ],
        elapsedMs: 7,
      }),
    );
    expect(parsed).toEqual({
      steps: [
        { kind: 'thinking', text: 'ok' },
        { kind: 'draft', text: 'draft text' },
        { kind: 'tool', toolName: 'exec', status: 'done' },
      ],
      elapsedMs: 7,
    });
  });
});
