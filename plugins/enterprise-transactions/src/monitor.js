/**
 * The operator CLI only reads the ledger. Gateway maintenance expires traces
 * and sends sanitized threshold crossings to the structured operator log.
 */
import { evidenceContext, expire, measure, replay } from './evidence.js';
import { openLedger } from './exceptions.js';

function alarms(metrics, limits) {
  const active = [];
  for (const name of ['exceptionRate', 'overrideRate']) {
    if (metrics[name] !== null && metrics[name] > limits[name])
      active.push(name);
  }
  if (
    metrics.autonomousSuccessRate !== null &&
    metrics.autonomousSuccessRate < limits.autonomousSuccessRate
  )
    active.push('autonomousSuccessRate');
  if (
    metrics.knownMeanMicrosUsd !== null &&
    metrics.knownMeanMicrosUsd > limits.costMicrosUsd
  )
    active.push('costMicrosUsd');
  if (metrics.missingAutonomousCost) active.push('missingAutonomousCost');
  if (metrics.pending) active.push('unconfirmedDispatch');
  return active;
}

function report(db, context) {
  const metrics = measure(db, context);
  return {
    ...metrics,
    since: context.metricCutoff,
    active: alarms(metrics, context.thresholds),
  };
}

function maintain(api) {
  const context = evidenceContext(api);
  const db = openLedger();
  try {
    expire(db, context);
    db.exec('BEGIN IMMEDIATE');
    const { tenantId, responder } = context;
    const { active } = report(db, context);
    const previous = db
      .prepare('SELECT active FROM invoice_alerts WHERE tenant_id=?')
      .get(tenantId);
    const prior = JSON.parse(previous?.active ?? '[]');
    const crossed = active.filter((name) => !prior.includes(name));
    if (crossed.length)
      api.logger.error({ responder, crossed }, 'Enterprise transaction alert');
    if (previous?.active !== JSON.stringify(active)) {
      db.prepare('INSERT OR REPLACE INTO invoice_alerts VALUES (?,?)').run(
        tenantId,
        JSON.stringify(active),
      );
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function registerMonitor(api) {
  let timer;
  function tick() {
    try {
      maintain(api);
    } catch {
      api.logger.error(
        'Enterprise transaction monitor unavailable. Check policy, key and ledger integrity.',
      );
    }
  }
  api.registerService({
    id: 'transaction-monitor',
    async start() {
      tick();
      // One-minute local sampling (implementation choice, 2026-12-13).
      // External notification routing belongs to the operator.
      timer = setInterval(tick, 60000);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
    },
  });

  api.registerCliCommand({
    name: 'transaction-evidence',
    run(args) {
      const [action, id] = args;
      const metrics = action === 'metrics' && args.length === 1;
      if (
        !metrics &&
        !(action === 'replay' && args.length === 2 && /^[a-f0-9]{64}$/.test(id))
      ) {
        throw new Error(
          'Usage: transaction-evidence metrics | replay <case-id or invoice key>',
        );
      }
      let db;
      try {
        const context = evidenceContext(api);
        db = openLedger(true);
        db.exec('BEGIN');
        const result = metrics ? report(db, context) : replay(db, context, id);
        if (!result) throw new Error();
        console.log(JSON.stringify(result, null, 2));
      } catch {
        throw new Error(
          'Evidence missing, expired or unverifiable. Check the key and restore a verified snapshot.',
        );
      } finally {
        db?.close();
      }
    },
  });
}
