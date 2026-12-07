import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { buildMessageToolPromptLines } from '../src/agent/message-tool-prompt.js';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const run = useContainerAgentHarness();

test.each([
  ['message', 'yes'],
  ['message', 'no'],
  ['send_email', 'yes'],
  ['send_email', 'no'],
])('%s waits for the user to answer %s', async (name, answer) => {
  const from = 'hy@example.com';
  const lines = buildMessageToolPromptLines(['email'], [], from);
  const example = lines.find((line) => line.includes('-> `message`'));
  const message = JSON.parse(example!.slice(example!.indexOf('{')));
  expect(message.subject).toEqual(expect.any(String));
  expect(message.content).not.toMatch(/^\[subject:/i);

  const plugin = name === 'send_email';
  const args = plugin
    ? {
        to: message.channelId,
        subject: message.subject,
        body: message.content,
        cc: 'copy@example.com',
      }
    : message;
  const sends: unknown[] = [];
  await using gateway = http.createServer(async (req, res) => {
    if (req.url === (plugin ? '/api/plugin/tool' : '/api/message/action')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      sends.push(JSON.parse(body));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        result: 'accepted_by_relay',
        transport: 'email',
        from,
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    gateway.once('error', reject);
    gateway.listen(0, '127.0.0.1', resolve);
  });
  const port = (gateway.address() as AddressInfo).port;
  const connector = 'hybridai__google__send_mail';
  const worker = await run(
    [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'mail',
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    {
      messages: [
        { role: 'user', content: 'Send the update from your mailbox.' },
      ],
      approvalUserId: 'user_a',
      approvalMode: 'auto',
      ...(plugin
        ? {}
        : ({
            client: 'mobile',
            activeMessageChannels: ['email'],
            emailSender: from,
          } as const)),
      localToolMode: 'full',
      gatewayBaseUrl: `http://127.0.0.1:${port}`,
      gatewayApiToken: 'test-key',
      pluginTools: [
        ...(plugin
          ? [
              {
                name,
                emailSender: from,
                description: 'Send using the agent mailbox.',
                parameters: {
                  type: 'object' as const,
                  properties: {},
                  required: [],
                },
              },
            ]
          : []),
        {
          name: connector,
          description: 'Send using the user account.',
          parameters: { type: 'object', properties: {}, required: [] },
        },
      ],
    },
  );
  expect(
    worker.requests[0].tools.some((tool) => tool.function.name === connector),
  ).toBe(true);
  const pending = worker.output.pendingApproval;
  expect(pending).toMatchObject({ toolName: name, allowSession: false });
  expect(JSON.parse(pending!.reviewArguments!)).toEqual({
    transport: 'email',
    from,
    to: [message.channelId],
    ...(plugin ? { cc: args.cc } : {}),
    subject: args.subject,
    body: message.content,
  });
  expect(sends).toHaveLength(0);
  const reply = `${answer} ${pending!.approvalId}`;
  await worker.followup({
    approvalUserText: reply,
    messages: [{ role: 'user', content: reply }],
  });
  expect(sends).toEqual(
    answer === 'yes'
      ? [
          expect.objectContaining(
            plugin ? { args, reviewedEmailSender: from } : { ...args, from },
          ),
        ]
      : [],
  );
});
