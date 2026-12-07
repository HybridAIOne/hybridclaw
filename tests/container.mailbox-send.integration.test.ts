import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { buildMessageToolPromptLines } from '../src/agent/message-tool-prompt.js';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const run = useContainerAgentHarness();

test.each(['yes', 'no'])(
  'mobile agent mailbox send waits for the user to answer %s',
  async (answer) => {
    const from = 'hy@example.com';
    const lines = buildMessageToolPromptLines(['email'], [], from);
    const example = lines.find((line) => line.includes('-> `message`'));
    const args = JSON.parse(example!.slice(example!.indexOf('{')));
    expect(args.subject).toEqual(expect.any(String));
    expect(args.content).not.toMatch(/^\[subject:/i);

    const sends: unknown[] = [];
    await using gateway = http.createServer(async (req, res) => {
      if (req.url === '/api/message/action') {
        let body = '';
        for await (const chunk of req) body += chunk;
        sends.push(JSON.parse(body));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, transport: 'email', from }));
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
              function: { name: 'message', arguments: JSON.stringify(args) },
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
        client: 'mobile',
        activeMessageChannels: ['email'],
        emailSender: from,
        localToolMode: 'full',
        gatewayBaseUrl: `http://127.0.0.1:${port}`,
        gatewayApiToken: 'test-key',
        pluginTools: [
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
    expect(pending).toMatchObject({ toolName: 'message', allowSession: false });
    expect(JSON.parse(pending!.reviewArguments!)).toEqual({
      transport: 'email',
      from,
      to: [args.channelId],
      subject: args.subject,
      body: args.content,
    });
    expect(sends).toHaveLength(0);
    const reply = `${answer} ${pending!.approvalId}`;
    await worker.followup({
      approvalUserText: reply,
      messages: [{ role: 'user', content: reply }],
    });
    expect(sends).toEqual(
      answer === 'yes' ? [expect.objectContaining({ ...args, from })] : [],
    );
  },
);
