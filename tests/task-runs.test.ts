import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_DISABLE_CONFIG_WATCHER =
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;

const makeTempHome = useTempDir('hybridclaw-task-runs-');

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

useCleanMocks({
  restoreAllMocks: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
  cleanup: () => {
    vi.useRealTimers();
    restoreEnvVar('HOME', ORIGINAL_HOME);
    restoreEnvVar(
      'HYBRIDCLAW_DISABLE_CONFIG_WATCHER',
      ORIGINAL_DISABLE_CONFIG_WATCHER,
    );
  },
  resetModules: true,
});

// SQLite stamps a task's changes with the real clock, so the fake one starts a
// day ahead of it, on the hour.
const HOUR = 3_600_000;
const BASE = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
const at = (hours: number) => new Date(BASE + hours * HOUR).toISOString();

async function setup() {
  process.env.HOME = makeTempHome();
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  vi.resetModules();
  const { initDatabase } = await import('../src/memory/db.ts');
  const { getRecentMessages } = await import('../src/memory/messages.ts');
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const jobs = await import('../src/memory/jobs.ts');
  const scheduler = await import('../src/scheduler/scheduler.ts');
  const runs = await import('../src/scheduler/task-runs.ts');
  const { handleScheduleCommand } = await import(
    '../src/gateway/schedule-command.ts'
  );
  initDatabase({ quiet: true });
  jobs.replaceJobs([]);
  const session = memoryService.getOrCreateSession('web-chat', null, 'web');
  const command = (args: string[], chat = session) =>
    JSON.parse(
      handleScheduleCommand(
        { sessionId: chat.id, guildId: null, channelId: 'web', args },
        chat,
      ).text,
    );
  const notices = () =>
    getRecentMessages(session.id, 50).filter((message) =>
      message.source?.startsWith('schedule-notice'),
    );
  return { jobs, scheduler, runs, session, command, notices, memoryService };
}

test('due times the scheduler never ran are recorded as missed and told once', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  const { jobs, scheduler, session, command, notices } = await setup();
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '0 * * * *',
    prompt: '[Inbox] Summarize my inbox\nKeep it short.',
  });

  // The runtime was down from the first half minute until 3:10 hours later.
  vi.setSystemTime(new Date(BASE + 3 * HOUR + 10 * 60_000));
  const runner = vi.fn(async () => {});
  scheduler.startScheduler(runner);
  await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
  scheduler.stopScheduler();

  // Catch-up still runs once, for the latest due time.
  expect(runner).toHaveBeenCalledTimes(1);
  expect(runner.mock.calls[0]?.[0]).toMatchObject({
    taskId,
    taskRunId: expect.any(Number),
  });

  const answer = command(['schedule', 'runs', String(taskId), '--json']);
  expect(
    answer.runs.map((run: { due_at: string; outcome: string }) => [
      run.due_at,
      run.outcome,
    ]),
  ).toEqual([
    [at(3), 'done'],
    [at(2), 'missed'],
    [at(1), 'missed'],
  ]);
  expect(answer.runs[0]).toMatchObject({
    started_at: new Date(BASE + 3 * HOUR + 15 * 60_000).toISOString(),
    duration_ms: expect.any(Number),
    error: null,
  });

  const listed = command(['schedule', 'list', '--json']);
  expect(listed.tasks[0].runs).toEqual({
    last: 'done',
    last_due_at: at(3),
    failed_24h: 0,
    missed_24h: 2,
  });

  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toMatchObject({
    role: 'assistant',
    source: `schedule-notice:${taskId}`,
  });
  expect(notices()[0]?.content).toContain(
    'Your routine missed 2 runs',
  );
});

test('a task in an app data chat skips its runs while nobody reads them', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  const { jobs, scheduler, session, command, memoryService } = await setup();
  const ideas = memoryService.getOrCreateSession('ideas-1', null, 'web');
  const task = (sessionId: string, alert?: string) =>
    jobs.createJob({
      kind: 'scheduled_task',
      sessionId,
      channelId: 'web',
      cronExpr: '0 * * * *',
      prompt: 'Write ideas',
      ...(alert ? { alert } : {}),
    });
  const unread = task(ideas.id);
  const alerting = task(ideas.id, 'reminder');
  const chat = task(session.id);
  command(['schedule', 'results', String(unread), '--json'], ideas);

  // Eight days later nobody has opened the app since.
  vi.setSystemTime(new Date(BASE + 8 * 24 * HOUR + 10 * 60_000));
  const runner = vi.fn(async (_request: { taskId?: number }) => {});
  scheduler.startScheduler(runner);
  await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
  const ran = () => runner.mock.calls.map(([request]) => request.taskId);
  expect(ran().sort()).toEqual([alerting, chat].sort());

  // The app opens: its read shows the skipped run, and the next one runs.
  const answer = command(['schedule', 'runs', String(unread), '--json'], ideas);
  expect(answer.runs[0].outcome).toBe('skipped');
  await vi.advanceTimersByTimeAsync(HOUR);
  scheduler.stopScheduler();
  expect(ran()).toContain(unread);
});

test('a mail watch skips a look only when the platform says no mail arrived since the last one', async () => {
  vi.stubEnv('HYBRIDAI_API_KEY', 'synthetic-key');
  const { jobs, runs, session } = await setup();
  const { fireDbTask } = await import('../src/scheduler/db-task-runner.ts');
  const asked: string[] = [];
  let answer = () => Response.json({ new_mail: false });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(init.headers).toEqual({ Authorization: 'Bearer synthetic-key' });
      const { pathname, searchParams } = new URL(url);
      expect(pathname).toBe('/api/v1/connectors/mail/new');
      asked.push(`${searchParams.get('folder')} ${searchParams.get('since')}`);
      return answer();
    }),
  );
  const watch = (prompt: string) =>
    jobs.createJob({
      kind: 'scheduled_task',
      sessionId: session.id,
      channelId: 'web',
      cronExpr: '0 * * * *',
      tz: 'Asia/Kolkata',
      prompt,
    });
  vi.useFakeTimers({ toFake: ['Date'] });
  let time = 0;
  /** How the look at `clock` UTC ended, and whether the agent ran for it. */
  const look = async (id: number, clock: string, runner = async () => {}) => {
    time = Date.parse(`2030-03-${clock}:00Z`);
    vi.setSystemTime(time);
    const task = jobs.getJob(id, { kind: 'scheduled_task' });
    if (!task) throw new Error('task missing');
    const agent = vi.fn(runner);
    // SQLite stamps with the real clock: say the task is up to date.
    const updated_at = new Date(time).toISOString();
    fireDbTask({ ...task, updated_at }, time, 'Cron', {}, agent);
    await vi.waitFor(() =>
      expect(runs.listTaskRuns(id, 1)[0]?.ended_at).toBeTruthy(),
    );
    // The next look may start only once this one is off the active list.
    await new Promise((resolve) => setImmediate(resolve));
    return [runs.listTaskRuns(id, 1)[0]?.outcome, agent.mock.calls.length];
  };

  const packages = watch('[Hy app: Packages] [notice-evidence] Look.');
  expect(await look(packages, '04T03:00')).toEqual(['done', 1]);
  expect(asked).toEqual([]);
  expect(await look(packages, '04T06:00')).toEqual(['skipped', 0]);
  expect(await look(packages, '04T09:00')).toEqual(['skipped', 0]);
  expect(asked).toEqual([
    'inbox 2030-03-04T02:50:00.000Z',
    'inbox 2030-03-04T02:50:00.000Z',
  ]);

  // Any answer but a plain no runs the look.
  for (const reply of [
    () => Response.json({ new_mail: true }),
    () => Response.json({ new_mail: null }),
    () => new Response('Not found', { status: 404 }),
    () => {
      throw new Error('offline');
    },
  ]) {
    answer = reply;
    expect(await look(packages, '04T12:00')).toEqual(['done', 1]);
  }
  answer = () => Response.json({ new_mail: false });

  // The user's next day starts at 18:30 UTC; its first look runs unasked.
  asked.length = 0;
  expect(await look(packages, '04T19:00')).toEqual(['done', 1]);

  // So does a look after one that failed or that a restart interrupted.
  answer = () => Response.json({ new_mail: true });
  const failed = await look(packages, '04T20:00', async () => {
    throw new Error('no connector');
  });
  expect(failed).toEqual(['failed', 1]);
  answer = () => Response.json({ new_mail: false });
  expect(await look(packages, '04T21:00')).toEqual(['done', 1]);
  const task = jobs.getJob(packages, { kind: 'scheduled_task' });
  if (!task) throw new Error('task missing');
  runs.startTaskRun(
    { ...task, updated_at: new Date(time).toISOString() },
    time,
  );
  runs.interruptTaskRuns();
  expect(
    jobs.getJob(packages, { kind: 'scheduled_task' })?.last_status,
  ).toBe('success');
  expect(await look(packages, '04T22:00')).toEqual(['done', 1]);
  expect(asked).toHaveLength(1);

  // The sent folder is asked for sent mail; other tasks never ask.
  asked.length = 0;
  for (const [prompt, outcome] of [
    ['[Hy app: Sent mail] Look.', 'skipped'],
    ['[Hy app: Deadlines] Look.', 'done'],
    ['Summarize [Hy app: Packages] news', 'done'],
  ]) {
    const id = watch(prompt);
    await look(id, '05T03:00');
    expect((await look(id, '05T06:00'))[0]).toBe(outcome);
  }
  expect(asked).toEqual(['sent 2030-03-05T02:50:00.000Z']);

  // The general check reads more than mail: it looks every three hours, and in
  // between only for new mail, even when no mailbox can be asked.
  const general = watch('[HybridClaw app: For your attention] Look.');
  // 06:30 and 07:00 UTC are 12:00 and 12:30 in the task's zone.
  expect(await look(general, '06T06:30')).toEqual(['done', 1]);
  for (const new_mail of [false, null]) {
    answer = () => Response.json({ new_mail });
    expect(await look(general, '06T07:00')).toEqual(['skipped', 0]);
  }
  answer = () => Response.json({ new_mail: true });
  expect(await look(general, '06T07:30')).toEqual(['done', 1]);
  answer = () => new Response('Not found', { status: 404 });
  expect(await look(general, '06T08:00')).toEqual(['done', 1]);
  answer = () => Response.json({ new_mail: null });
  asked.length = 0;
  expect(await look(general, '06T08:30')).toEqual(['skipped', 0]);
  // Once the mailbox answers again, the time nobody could ask about counts.
  answer = () => Response.json({ new_mail: false });
  expect(await look(general, '06T09:00')).toEqual(['skipped', 0]);
  expect(asked).toEqual([
    'inbox 2030-03-06T07:50:00.000Z',
    'inbox 2030-03-06T07:50:00.000Z',
  ]);
  // 15:00 there: the next three hours begin.
  expect(await look(general, '06T09:30')).toEqual(['done', 1]);
});

test('due times while a task was paused do not count as missed', async () => {
  const { jobs, runs } = await setup();
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: 'web-chat',
    channelId: 'web',
    cronExpr: '0 * * * *',
    prompt: 'Summarize my inbox',
  });
  const task = jobs.getJob(taskId, { kind: 'scheduled_task' });
  if (!task) throw new Error('task missing');
  // Last run at the start, resumed 3.5 hours later; due again at 5 hours.
  const resumed = { ...task, last_run: at(0), updated_at: at(3.5) };

  expect(runs.missedDueTimes(resumed, BASE + 5 * HOUR)).toEqual([
    BASE + 4 * HOUR,
  ]);
  expect(
    runs.missedDueTimes({ ...resumed, updated_at: at(0) }, BASE + 5 * HOUR),
  ).toEqual([1, 2, 3, 4].map((hours) => BASE + hours * HOUR));
});

test('failed runs keep their error and the chat hears of it once a day', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  const { jobs, scheduler, runs, command, notices, session } = await setup();
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '*/30 * * * *',
    title: 'Morning briefing',
    prompt: 'Write my briefing',
  });

  const diagnostic = 'Provider API error 504: Service unavailable.\n' + 'x'.repeat(600);
  const runner = vi.fn(async () => {
    throw new Error(diagnostic);
  });
  scheduler.startScheduler(runner);
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  scheduler.stopScheduler();
  expect(runner).toHaveBeenCalledTimes(1);

  const stored = jobs.getJob(taskId, { kind: 'scheduled_task' });
  if (!stored) throw new Error('task missing');
  // As the scheduler would see it: last run on the fake clock.
  const task = { ...stored, last_run: at(0.5), updated_at: at(0.5) };
  const second = runs.startTaskRun(task, BASE + HOUR);
  runs.finishTaskRun(task, second, {
    error: new Error(diagnostic),
  });
  await vi.advanceTimersByTimeAsync(0);

  const answer = command(['schedule', 'runs', String(taskId), '--json']);
  expect(
    answer.runs.map((run: { outcome: string; error: string }) => [
      run.outcome,
      run.error,
    ]),
  ).toEqual([
    ['failed', diagnostic],
    ['failed', diagnostic],
  ]);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]?.content).toMatch(
    /^Your routine “Morning briefing” scheduled for .+ couldn’t finish because a service was temporarily unavailable\.$/,
  );

  const { getSessionAssistantMessage, getConversationHistoryPage } = await import(
    '../src/memory/messages.ts'
  );
  const [notice] = notices();
  const device = getSessionAssistantMessage(session.id, notice.id);
  const history = getConversationHistoryPage(session.id).history;
  expect(device?.errorDetails).toContain(diagnostic);
  expect(history.find((message) => message.id === notice.id)?.errorDetails).toBe(
    device?.errorDetails,
  );

  // A routine paused after repeated failures is told at once.
  const third = runs.startTaskRun(
    { ...task, last_run: at(1), updated_at: at(1) },
    BASE + 1.5 * HOUR,
  );
  runs.finishTaskRun(task, third, {
    error: 'Model quota exceeded',
    pausedAfter: 5,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(notices()).toHaveLength(2);
  expect(notices()[1]?.content).toContain('I paused it after 5 failed runs');
});

test('a run that already ended keeps its outcome and is not announced again', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  const { jobs, runs, command, notices, session } = await setup();
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '*/30 * * * *',
    title: 'Morning briefing',
    prompt: 'Write my briefing',
  });
  const stored = jobs.getJob(taskId, { kind: 'scheduled_task' });
  if (!stored) throw new Error('task missing');
  const task = { ...stored, last_run: at(0.5), updated_at: at(0.5) };

  const done = runs.startTaskRun(task, BASE + HOUR);
  runs.finishTaskRun(task, done);
  runs.finishTaskRun(task, done, { error: new Error('late failure') });
  const failed = runs.startTaskRun(
    { ...task, last_run: at(1), updated_at: at(1) },
    BASE + 1.5 * HOUR,
  );
  runs.interruptTaskRuns();
  runs.interruptTaskRuns();
  runs.finishTaskRun(task, failed, { error: new Error('second failure') });
  await vi.advanceTimersByTimeAsync(0);

  const answer = command(['schedule', 'runs', String(taskId), '--json']);
  expect(
    answer.runs.map((run: { outcome: string; error: string | null }) => [
      run.outcome,
      run.error,
    ]),
  ).toEqual([
    ['failed', 'The runtime stopped during the run.'],
    ['done', null],
  ]);
  expect(notices()).toHaveLength(1);
});

test('a failed run reaches its chat once, as the routine notice', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  vi.doMock('../src/gateway/gateway-scheduled-task-service.ts', () => ({
    runGatewayScheduledTask: async (
      ...args: [string, string, string, number, unknown, (e: unknown) => void]
    ) => args[5](new Error('Provider API error 504: Service unavailable.')),
  }));
  const { jobs, session } = await setup();
  const { getRecentMessages } = await import('../src/memory/messages.ts');
  const { fireDbTask } = await import('../src/scheduler/db-task-runner.ts');
  const { runScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-dispatch.ts'
  );
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '*/30 * * * *',
    title: 'Morning briefing',
    prompt: 'Write my briefing',
  });
  const stored = jobs.getJob(taskId, { kind: 'scheduled_task' });
  if (!stored) throw new Error('task missing');
  const deps = {
    deliverProactiveMessage: vi.fn(),
    deliverWebhookMessage: vi.fn(),
    resolveLastUsedDeliverableChannelId: vi.fn(() => null),
  };
  fireDbTask(
    { ...stored, last_run: at(0.5), updated_at: at(0.5) },
    BASE + HOUR / 2,
    'Cron',
    {},
    (request) => runScheduledTask(request, deps),
  );
  await vi.advanceTimersByTimeAsync(0);

  const told = getRecentMessages(session.id, 50).filter(
    (message) => message.user_id === 'scheduler',
  );
  expect(told.map((message) => message.content)).toEqual([
    expect.stringMatching(
      /^Your routine “Morning briefing” scheduled for .+ couldn’t finish because a service was temporarily unavailable\.$/,
    ),
  ]);
});

test('runs refused for lack of credit neither pause the routine nor add a routine notice', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE + 30_000));
  const { jobs, notices, session } = await setup();
  const { fireDbTask } = await import('../src/scheduler/db-task-runner.ts');
  const taskId = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '*/30 * * * *',
    prompt: 'Write my briefing',
  });
  const runner = vi.fn(async () => {
    throw new Error(
      'Provider API error 429: Free usage limit reached; add credits or try again after 2026-11-28 05:00 UTC.',
    );
  });
  for (let run = 1; run <= 6; run += 1) {
    const stored = jobs.getJob(taskId, { kind: 'scheduled_task' });
    if (!stored?.enabled) break;
    // As the scheduler would see it: last run on the fake clock.
    const task = { ...stored, last_run: at(run / 2), updated_at: at(run / 2) };
    fireDbTask(task, BASE + (run / 2) * HOUR, 'Cron', {}, runner);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(runner).toHaveBeenCalledTimes(6);
  expect(jobs.getJob(taskId, { kind: 'scheduled_task' })?.enabled).toBeTruthy();
  expect(notices()).toHaveLength(0);
});

test('apps find the run history by its subcommand in the command list', async () => {
  const { buildTuiSlashMenuEntries, rankTuiSlashMenuEntries } = await import(
    '../src/tui-slash-menu.ts'
  );
  const ranked = rankTuiSlashMenuEntries(
    buildTuiSlashMenuEntries([], 'web'),
    'schedule runs',
  ).slice(0, 12);
  expect(ranked).toContainEqual(
    expect.objectContaining({ id: 'schedule.runs', depth: 2 }),
  );
});
