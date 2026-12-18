import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.ts';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-response-ratings-');
const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-response-ratings-home-',
});

useCleanMocks({
  resetModules: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
  unmock: [
    '../src/audit/audit-events.js',
    '../src/skills/skills-observation.js',
  ],
});

async function setup(options?: { agentId?: string; model?: string }) {
  setupHome();
  const recordAuditEvent = vi.fn();
  const recordSkillFeedbackForObservation = vi.fn();
  vi.doMock('../src/audit/audit-events.js', () => ({
    makeAuditRunId: () => 'rating_run',
    recordAuditEvent,
  }));
  vi.doMock('../src/skills/skills-observation.js', () => ({
    recordSkillFeedbackForObservation,
  }));

  const dbModule = await import('../src/memory/db.js');
  const dbPath = path.join(makeTempDir(), 'hybridclaw.db');
  dbModule.initDatabase({ quiet: true, dbPath });
  const session = dbModule.getOrCreateSession(
    `agent:${options?.agentId ?? 'main'}:channel:web:chat:dm:peer:response-ratings`,
    null,
    'web',
    options?.agentId ?? 'main',
  );
  dbModule.updateSessionModel(session.id, options?.model ?? 'hybridai/gpt-5');
  const userMessageId = dbModule.storeMessage(
    session.id,
    'user_a',
    'User A',
    'user',
    'Hello',
  );
  dbModule.recordSkillObservation({
    skillName: 'support',
    sessionId: session.id,
    runId: 'run_1',
    agentId: options?.agentId ?? 'main',
    outcome: 'success',
  });
  const assistantMessageId = dbModule.storeMessage(
    session.id,
    'assistant',
    null,
    'assistant',
    'Hi there',
    options?.agentId ?? 'main',
  );

  const service = await import('../src/gateway/response-ratings.js');
  return {
    ...dbModule,
    ...service,
    recordAuditEvent,
    recordSkillFeedbackForObservation,
    sessionId: session.id,
    userMessageId,
    assistantMessageId,
  };
}

describe('response ratings', () => {
  test.each([
    ['operator-a', 'operator-a@local'],
    ['User_A@HybridAI', 'user_a@hybridai'],
    ['29:operator-a', '29-operator-a@local'],
    ['  ', 'web@local'],
  ])('persists the rating actor for operator %j', async (operatorUserId, actorId) => {
    const service = await setup();
    const { recordAuditEventStrict } = await vi.importActual<
      typeof import('../src/audit/audit-events.js')
    >('../src/audit/audit-events.js');
    service.recordAuditEvent.mockImplementation(recordAuditEventStrict);
    const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
    const { logger } = await import('../src/logger.js');
    const warn = vi.spyOn(logger, 'warn');

    for (const rating of ['up', 'down', null] as const) {
      service.submitResponseRating({
        sessionId: service.sessionId,
        messageId: service.assistantMessageId,
        operatorUserId,
        rating,
      });
    }

    await flushAuditTrail();
    const events = service.getStructuredAuditForSession(service.sessionId);
    expect(events).toHaveLength(3);
    expect(events.map((entry) => JSON.parse(entry.payload).rating)).toEqual([
      'up', 'down', null,
    ]);
    for (const entry of events) {
      expect(entry).toMatchObject({
        event_type: 'response.rating',
        actor_type: 'user',
        actor_id: actorId,
      });
      expect(JSON.parse(entry.payload)).toMatchObject({
        actor: { type: 'user', id: actorId },
        agentId: 'main',
        operatorUserId: operatorUserId.trim() || 'web',
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test('migrates legacy source-surface rating schema before writing', async () => {
    const dbModule = await import('../src/memory/db.js');
    const dbPath = path.join(makeTempDir(), 'legacy-response-ratings.db');
    dbModule.initDatabase({ quiet: true, dbPath });
    dbModule.withMemoryDatabase((database) => {
      database.exec(`
        DROP TABLE response_ratings;
        CREATE TABLE response_ratings (
          session_id TEXT NOT NULL,
          message_id INTEGER NOT NULL,
          operator_user_id TEXT NOT NULL,
          source_surface TEXT NOT NULL,
          rating TEXT NOT NULL CHECK (rating IN ('up', 'down')),
          agent_id TEXT,
          model TEXT,
          provider TEXT,
          skill_name TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          PRIMARY KEY (session_id, message_id, operator_user_id, source_surface)
        );
        CREATE INDEX idx_response_ratings_message
          ON response_ratings(session_id, message_id);
        CREATE INDEX idx_response_ratings_updated
          ON response_ratings(updated_at);
        INSERT INTO response_ratings (
          session_id,
          message_id,
          operator_user_id,
          source_surface,
          rating,
          created_at,
          updated_at
        )
        VALUES (
          'session-a',
          1,
          'operator-a',
          'web',
          'up',
          '2026-05-27T12:00:00.000Z',
          '2026-05-27T12:00:00.000Z'
        );
      `);
    });

    dbModule.initDatabase({ quiet: true, dbPath });
    const updated = dbModule.upsertResponseRating({
      sessionId: 'session-a',
      messageId: 1,
      operatorUserId: 'operator-a',
      rating: 'down',
    });

    expect(updated.rating).toBe('down');
    dbModule.withMemoryDatabase((database) => {
      const table = database
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'response_ratings'",
        )
        .get() as { sql: string };
      expect(table.sql).not.toContain('source_surface');
      expect(table.sql).toContain(
        'PRIMARY KEY (session_id, message_id, operator_user_id)',
      );
    });
  });

  test('persists and updates one web rating per operator and response', async () => {
    const service = await setup();

    service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'up',
    });
    const updated = service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'down',
    });

    expect(updated.rating).toBe('down');
    expect(
      service.getResponseRatingsForMessages({
        sessionId: service.sessionId,
        messageIds: [service.assistantMessageId],
        operatorUserId: 'operator-a',
      }),
    ).toEqual(new Map([[service.assistantMessageId, 'down']]));
  });

  test('emits observability and skill feedback metadata for accepted ratings', async () => {
    const service = await setup();

    service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'up',
    });

    expect(service.recordAuditEvent).toHaveBeenCalledWith({
      sessionId: service.sessionId,
      runId: 'rating_run',
      event: expect.objectContaining({
        type: 'response.rating',
        messageId: service.assistantMessageId,
        agentId: 'main',
        model: 'hybridai/gpt-5',
        provider: 'hybridai',
        skillName: 'support',
        skillRunId: 'run_1',
        skillObservationId: expect.any(Number),
        operatorUserId: 'operator-a',
        sourceSurface: 'web',
        rating: 'up',
      }),
    });
    expect(service.recordSkillFeedbackForObservation).toHaveBeenCalledWith({
      observationId: expect.any(Number),
      sessionId: service.sessionId,
      feedback: expect.stringContaining('thumbs_up'),
      sentiment: 'positive',
    });
  });

  test('persists comment and source surface and propagates them to sinks', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = await setup();

    const result = service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'down',
      comment: '  Correct answer is: 200  ',
      sourceSurface: 'msteams',
    });

    expect(result.comment).toBe('Correct answer is: 200');
    const stored = service.upsertResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'down',
      comment: 'Correct answer is: 200',
    });
    expect(stored.comment).toBe('Correct answer is: 200');
    expect(service.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          sourceSurface: 'msteams',
          rating: 'down',
          comment: 'Correct answer is: 200',
        }),
      }),
    );
    expect(service.recordSkillFeedbackForObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        feedback:
          expect.stringContaining('msteams response') &&
          expect.stringContaining('Correct answer is: 200'),
        sentiment: 'negative',
      }),
    );
    // HybridAI gets the rating only through the audit event above.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('applies reaction rating changes with matching-removal semantics', async () => {
    const service = await setup();
    const base = {
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      sourceSurface: 'msteams',
    };
    const readRating = () =>
      service.getResponseRatingsForMessages({
        sessionId: service.sessionId,
        messageIds: [service.assistantMessageId],
        operatorUserId: 'operator-a',
      });

    const added = service.applyReactionRatingChanges({
      ...base,
      addedRatings: ['up'],
      removedRatings: [],
    });
    expect(added?.rating).toBe('up');

    expect(
      service.applyReactionRatingChanges({
        ...base,
        addedRatings: [],
        removedRatings: ['down'],
      }),
    ).toBeNull();
    expect(readRating()).toEqual(new Map([[service.assistantMessageId, 'up']]));

    const flipped = service.applyReactionRatingChanges({
      ...base,
      addedRatings: ['down'],
      removedRatings: ['up'],
    });
    expect(flipped?.rating).toBe('down');

    const cleared = service.applyReactionRatingChanges({
      ...base,
      addedRatings: [],
      removedRatings: ['down'],
    });
    expect(cleared?.rating).toBeNull();
    expect(readRating()).toEqual(new Map());

    expect(
      service.applyReactionRatingChanges({
        ...base,
        addedRatings: [],
        removedRatings: ['up'],
      }),
    ).toBeNull();
  });

  test('ignores comments when clearing a rating', async () => {
    const service = await setup();

    service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'up',
    });
    const cleared = service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: null,
      comment: 'should be dropped',
    });

    expect(cleared.comment).toBeNull();
  });

  test('finds the latest assistant message id for a session', async () => {
    const service = await setup();

    expect(service.getLatestAssistantMessageId(service.sessionId)).toBe(
      service.assistantMessageId,
    );
    const laterAssistantMessageId = service.storeMessage(
      service.sessionId,
      'assistant',
      null,
      'assistant',
      'Follow-up answer',
      'main',
    );
    expect(service.getLatestAssistantMessageId(service.sessionId)).toBe(
      laterAssistantMessageId,
    );
    expect(service.getLatestAssistantMessageId('missing-session')).toBeNull();
  });

  test('rejects missing and non-assistant response identifiers', async () => {
    const service = await setup();

    expect(() =>
      service.submitResponseRating({
        sessionId: service.sessionId,
        messageId: 999_999,
        operatorUserId: 'operator-a',
        rating: 'up',
      }),
    ).toThrow('Response message was not found.');

    expect(() =>
      service.submitResponseRating({
        sessionId: service.sessionId,
        messageId: service.userMessageId,
        operatorUserId: 'operator-a',
        rating: 'up',
      }),
    ).toThrow('Only assistant responses can be rated.');
  });

  test('clears a selected rating', async () => {
    const service = await setup();

    service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: 'up',
    });
    service.recordSkillFeedbackForObservation.mockClear();
    const cleared = service.submitResponseRating({
      sessionId: service.sessionId,
      messageId: service.assistantMessageId,
      operatorUserId: 'operator-a',
      rating: null,
    });

    expect(cleared.rating).toBeNull();
    expect(
      service.getResponseRatingsForMessages({
        sessionId: service.sessionId,
        messageIds: [service.assistantMessageId],
        operatorUserId: 'operator-a',
      }),
    ).toEqual(new Map());
    expect(service.recordSkillFeedbackForObservation).not.toHaveBeenCalled();
  });

});

test.each(['health', 'contacts'])(
  'protected %s content never enters rating pipelines, even after disconnect',
  async (source) => {
    const service = await setup({ agentId: 'hy' });
    const device = await import('../src/gateway/device-data.js');
    const privacy = await import('../src/memory/device-data-privacy.js');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    device.writeDeviceSources('user_a', { [source]: 'Private sample data' });
    device.clearDeviceSources('user_a');
    expect(privacy.deviceDataExcludesImprovement('hy')).toBe(true);
    for (const sourceSurface of ['mobile', 'web', 'msteams']) {
      expect(
        service.submitResponseRating({
          sessionId: service.sessionId,
          messageId: service.assistantMessageId,
          operatorUserId: 'user_a',
          rating: 'up',
          sourceSurface,
          comment: 'Private sample derived from a connected source',
        }).rating,
      ).toBeNull();
    }
    expect(
      service.getResponseRatingsForMessages({
        sessionId: service.sessionId,
        messageIds: [service.assistantMessageId],
        operatorUserId: 'user_a',
      }).size,
    ).toBe(0);
    expect(service.recordSkillFeedbackForObservation).not.toHaveBeenCalled();
    expect(service.recordAuditEvent).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

test.each(['main', 'sales-companion', 'leap-coach'])(
  '%s keeps ratings and skill feedback when Hy has protected data',
  async (agentId) => {
    const service = await setup({ agentId });
    const device = await import('../src/gateway/device-data.js');
    device.writeDeviceSources('user_a', { health: 'Daily steps: 5000' });
    device.clearDeviceSources('user_a');
    for (const sourceSurface of ['web', 'msteams']) {
      expect(
        service.submitResponseRating({
          sessionId: service.sessionId,
          messageId: service.assistantMessageId,
          operatorUserId: 'user_a',
          rating: 'up',
          sourceSurface,
        }).rating,
      ).toBe('up');
    }
    expect(service.recordSkillFeedbackForObservation).toHaveBeenCalledTimes(2);
    expect(service.recordAuditEvent).toHaveBeenCalledTimes(2);
    expect(
      service
        .getResponseRatingsForMessages({
          sessionId: service.sessionId,
          messageIds: [service.assistantMessageId],
          operatorUserId: 'user_a',
        })
        .get(service.assistantMessageId),
    ).toBe('up');
  },
);
