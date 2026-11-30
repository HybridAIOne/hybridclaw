import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const POLL_MS = 3000;
const START_GRACE_MS = 15000;
const HY_AGENT_ID = /^hy(?:-[a-f0-9]{12})?$/;
const MEET_URL =
  /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:\?[^\s#]*)?$/;
const MEETING_ID = /^[a-f0-9]{32}$/;

function inline(text) {
  return typeof text === 'string'
    ? text
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\\`*_{}[\]()<>|]/g, '\\$&')
    : '';
}

function recap({ notes, decisions, action_items: actions }) {
  if (![notes, decisions, actions].every(Array.isArray)) {
    throw new Error('The local toolkit returned an invalid recap.');
  }
  const lines = [
    ['Notes', notes.map((item) => inline(item?.text))],
    ['Decisions', decisions.map((item) => inline(item?.text))],
    [
      'Action items',
      actions.map((item) => {
        const task = inline(item?.task);
        const owner = inline(item?.owner);
        const due = inline(item?.due);
        return (
          task &&
          [task, owner && `Owner: ${owner}`, due && `Due: ${due}`]
            .filter(Boolean)
            .join(' · ')
        );
      }),
    ],
  ];
  return [
    '## Meeting recap',
    ...lines.map(([heading, items]) => {
      const bullets = items.filter(Boolean).map((item) => `- ${item}`);
      return `### ${heading}\n${bullets.length ? bullets.join('\n') : 'None recorded.'}`;
    }),
  ].join('\n\n');
}

function loadJob(file) {
  let job;
  try {
    job = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (
    !MEETING_ID.test(job.id) ||
    !job.sessionId ||
    !job.userId ||
    !Number.isFinite(job.startedAt) ||
    !Number.isInteger(job.port) ||
    job.port < 1 ||
    job.port > 65535
  ) {
    throw new Error('Saved meeting state is invalid.');
  }
  return job;
}

async function localRequest(port, route, init) {
  return fetch(`http://127.0.0.1:${port}${route}`, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
}

function post(body, headers = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

export default {
  id: 'meeting-toolkit',
  register(api) {
    const port = api.pluginConfig.port ?? 8787;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(
        'Meeting Toolkit port must be an integer from 1 to 65535.',
      );
    }
    if (typeof api.postToWebChat !== 'function') {
      throw new Error(
        'Meeting Toolkit requires a HybridClaw gateway with exact-chat delivery.',
      );
    }
    const dir = path.join(api.runtime.homeDir, 'meeting-toolkit');
    const file = path.join(dir, 'active.json');
    let active = loadJob(file);
    let starting = false;
    let poll = null;
    let timer = null;

    function clearJob() {
      rmSync(file, { force: true });
      active = null;
    }

    function finish(job, message) {
      if (!api.postToWebChat(job.sessionId, message, job.id)) {
        api.logger.info('Meeting chat is closed; recap delivery skipped.');
      }
      clearJob();
    }

    async function check(job) {
      const response = await localRequest(job.port, `/meetings/${job.id}`);
      if (response.status === 202) return;
      if (response.status === 200) {
        const text = await response
          .json()
          .then(recap)
          .catch(() => null);
        finish(
          job,
          text ?? 'Hy couldn’t read the recap from the local toolkit.',
        );
      } else if (response.status === 404) {
        // An interrupted start can still be in the toolkit's health check.
        if (Date.now() - job.startedAt < START_GRACE_MS) return;
        finish(
          job,
          'Hy couldn’t retrieve this meeting’s recap. The local toolkit no longer has it.',
        );
      } else {
        finish(
          job,
          'Hy couldn’t finish the recap. Check the local meeting worker log.',
        );
      }
    }

    function tick() {
      if (!active || starting) return;
      poll ??= check(active)
        .catch(() => {
          api.logger.debug('Meeting Toolkit recap check will retry.');
        })
        .finally(() => {
          poll = null;
        });
    }

    api.registerService({
      id: 'meeting-toolkit-recaps',
      async start() {
        timer = setInterval(tick, POLL_MS);
        timer.unref();
        tick();
      },
      async stop() {
        clearInterval(timer);
        await poll;
      },
    });

    api.registerPromptHook({
      id: 'meeting-toolkit-chat',
      render(context) {
        if (context.channelId !== 'web' || !HY_AGENT_ID.test(context.agentId))
          return null;
        return 'Use meeting_toolkit when the user asks Hy to attend a Google Meet. A Meet link pasted by the user on its own is a join request. Use leave when the user asks Hy to leave or stop recording. Only act on direct user intent. The recap arrives in this chat automatically.';
      },
    });

    api.registerTool({
      name: 'meeting_toolkit',
      description:
        'Join a user-approved Google Meet as Hy, leave the meeting for this chat, or check its status. Use start for a Meet link pasted on its own. Use leave for a plain-language request to leave or stop recording. The local recap is delivered automatically to this chat.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'leave', 'status'] },
          url: { type: 'string', description: 'Google Meet link for start.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      async handler(args, context) {
        const { sessionId, agentId, userId } = api.getSessionInfo(
          context.sessionId,
        );
        if (
          context.channelId !== 'web' ||
          !HY_AGENT_ID.test(agentId) ||
          !userId
        ) {
          throw new Error('Use the meeting tool from your signed-in Hy chat.');
        }
        if (args.action === 'start') {
          const code =
            typeof args.url === 'string' && MEET_URL.exec(args.url.trim())?.[1];
          if (!code) throw new Error('Provide a standard Google Meet link.');
          if (active || starting)
            throw new Error('Hy is already handling a meeting.');
          starting = true;
          try {
            const health = await localRequest(port, '/health').catch(
              () => null,
            );
            if (!health?.ok || (await health.json()).meeting_ids !== true) {
              throw new Error(
                'Start or update the local Meeting Toolkit before joining.',
              );
            }
            const job = {
              id: randomUUID().replaceAll('-', ''),
              sessionId,
              userId,
              port,
              startedAt: Date.now(),
            };
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            writeFileSync(file, JSON.stringify(job), {
              flag: 'wx',
              mode: 0o600,
            });
            active = job;
            const response = await localRequest(
              port,
              '/meetings',
              post(
                {
                  id: job.id,
                  url: `https://meet.google.com/${code}`,
                },
                { Prefer: 'respond-async' },
              ),
            ).catch(() => null);
            if (!response) {
              return {
                status: 'checking',
                message:
                  'Checking whether the local toolkit started the meeting. The result will appear here.',
              };
            }
            if (response.status !== 202) {
              clearJob();
              throw new Error(
                response.status === 409
                  ? 'The local toolkit is already handling a meeting.'
                  : 'The local toolkit could not start the meeting.',
              );
            }
            return {
              status: 'joining',
              message:
                'Hy is joining the meeting. The recap will appear in this chat.',
            };
          } finally {
            starting = false;
          }
        }
        if (args.action !== 'leave' && args.action !== 'status')
          throw new Error('Choose start, leave, or status.');
        const job = active;
        if (!job || job.sessionId !== sessionId || job.userId !== userId) {
          return {
            status: 'idle',
            message: 'There is no active meeting for this chat.',
          };
        }
        if (args.action === 'status')
          return {
            status: 'running',
            message: 'The recap will appear in this chat when ready.',
          };
        if (starting)
          throw new Error(
            'Hy is still starting the meeting. Try again in a moment.',
          );
        const response = await localRequest(
          job.port,
          `/meetings/${job.id}/leave`,
          post({}),
        );
        if (response.status === 202 || response.status === 409) {
          return {
            status: 'leaving',
            message: 'Hy will post the recap here when it’s ready.',
          };
        }
        if (response.status === 404) {
          return {
            status: 'finished',
            message: 'The local toolkit no longer has this meeting.',
          };
        }
        throw new Error(
          'The local toolkit could not process the leave request.',
        );
      },
    });
  },
};
