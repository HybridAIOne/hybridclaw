import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A2ADeliveryChip, MAX_POLLS } from './a2a-delivery-chip';

const fetchA2ADeliveryStatusMock = vi.fn();

vi.mock('../../api/client', () => ({
  fetchA2ADeliveryStatus: (...args: unknown[]) =>
    fetchA2ADeliveryStatusMock(...args),
}));

async function advancePolls(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
  }
}

describe('A2ADeliveryChip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchA2ADeliveryStatusMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps one poll budget across state changes and stops pulsing once it is spent', async () => {
    // The first poll moves unknown → pending; every later poll stays pending.
    fetchA2ADeliveryStatusMock.mockResolvedValue({ status: 'pending' });

    render(
      <A2ADeliveryChip
        descriptor={{
          messageId: 'msg-budget',
          threadId: 'thread-1',
          recipientAgentId: 'peer@example.com',
          status: 'unknown',
        }}
        token="test-token"
      />,
    );

    await advancePolls(MAX_POLLS + 5);

    expect(fetchA2ADeliveryStatusMock).toHaveBeenCalledTimes(MAX_POLLS);
    const chip = screen.getByRole('status');
    expect(chip.textContent).toContain('Not confirmed');
    expect(chip.querySelector('[class*="Pulse"]')).toBeNull();
  });

  it('stops polling once the send settles', async () => {
    fetchA2ADeliveryStatusMock
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValue({ status: 'failed', lastStatusCode: 502 });

    render(
      <A2ADeliveryChip
        descriptor={{
          messageId: 'msg-settles',
          threadId: 'thread-1',
          recipientAgentId: 'peer@example.com',
          status: 'pending',
        }}
        token="test-token"
      />,
    );

    await advancePolls(5);

    expect(fetchA2ADeliveryStatusMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toContain('Delivery failed');
  });
});
