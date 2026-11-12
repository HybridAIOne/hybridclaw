/** The progress block shows only the open conversation's running jobs. */
import type { WebDelegationJob } from '@hybridclaw/shared/delegation-status';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { DelegationStatus } from './delegation-status';

const job = (overrides: Partial<WebDelegationJob> = {}): WebDelegationJob => ({
  sessionId: 'session-a',
  jobId: 'dlg_a',
  startedAt: Date.now() - 65_000,
  entries: [
    {
      title: 'Poster',
      model: 'test-model',
      status: 'running',
      toolUses: 1,
      tokenCount: 12_300,
      currentTool: 'read',
      currentToolDetail: 'notes.md',
      recentTools: [{ tool: 'bash', detail: 'ls' }],
    },
  ],
  ...overrides,
});

test('shows the model, finished and current tool calls of a running job', () => {
  render(<DelegationStatus jobs={[job()]} sessionId="session-a" />);
  const status = screen.getByRole('status');
  expect(status.textContent).toContain('Poster');
  expect(status.textContent).toContain('test-model');
  expect(status.textContent).toContain('1 tool call');
  expect(status.textContent).toContain('12.3k tokens');
  expect(status.textContent).toContain('1m 5s');
  expect(screen.getByText('bash')).toBeTruthy();
  expect(screen.getByText('notes.md')).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(screen.queryByText('bash')).toBeNull();
});

test('renders nothing for jobs of another conversation', () => {
  const { container } = render(
    <DelegationStatus jobs={[job()]} sessionId="session-b" />,
  );
  expect(container.firstChild).toBeNull();
});

test('a job whose tasks all ended says the reply is being written', () => {
  const done = job();
  done.entries[0] = { ...done.entries[0], status: 'completed' };
  render(<DelegationStatus jobs={[done]} sessionId="session-a" />);
  expect(screen.getByRole('button').textContent).toContain('writing the reply');
});
