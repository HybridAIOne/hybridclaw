/**
 * OpenTelemetry SDK initialization for HybridClaw gateway.
 *
 * Activates only when OTEL_ENABLED=true or OTEL_EXPORTER_OTLP_ENDPOINT is set.
 * When inactive, all tracing calls are no-ops via the default @opentelemetry/api.
 */

import { parseBooleanWithDefault } from '@hybridclaw/shared/boolean-utils';
import {
  type Context,
  context,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { captureSentryException } from './sentry.js';

let sdkInstance: { shutdown(): Promise<void> } | null = null;

function isOtelRequested(): boolean {
  return (
    parseBooleanWithDefault(process.env.OTEL_ENABLED, false) ||
    Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
  );
}

/**
 * Initialize the OpenTelemetry SDK. Call this early in gateway startup,
 * before any traced code executes. Safe to call when OTel is not configured
 * — returns immediately as a no-op.
 */
export async function initOtel(): Promise<void> {
  if (!isOtelRequested() || sdkInstance) return;

  // Dynamic imports so the SDK packages are only loaded when OTel is active.
  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { resourceFromAttributes } = await import('@opentelemetry/resources');

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '';
  const protocol = (
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL || 'grpc'
  ).toLowerCase();

  let traceExporter: ConstructorParameters<typeof NodeSDK>[0] extends
    | { traceExporter?: infer T }
    | undefined
    ? T
    : never;

  if (protocol === 'http/protobuf' || protocol === 'http') {
    const { OTLPTraceExporter } = await import(
      '@opentelemetry/exporter-trace-otlp-http'
    );
    traceExporter = new OTLPTraceExporter({
      url: endpoint || undefined,
    });
  } else {
    const { OTLPTraceExporter } = await import(
      '@opentelemetry/exporter-trace-otlp-grpc'
    );
    traceExporter = new OTLPTraceExporter({
      url: endpoint || undefined,
    });
  }

  const serviceName = process.env.OTEL_SERVICE_NAME || 'hybridclaw-gateway';

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': serviceName,
    }),
    traceExporter,
  });

  try {
    sdk.start();
  } catch (err) {
    // Log a warning but do not crash the gateway — tracing is optional.
    // eslint-disable-next-line no-console
    console.warn('Failed to start OpenTelemetry SDK:', err);
    return;
  }
  sdkInstance = sdk;
}

/**
 * Gracefully shut down the OTel SDK, flushing any pending spans.
 * Safe to call when OTel was never initialized.
 */
export async function shutdownOtel(): Promise<void> {
  const sdk = sdkInstance;
  if (!sdk) return;
  sdkInstance = null;
  await sdk.shutdown();
}

const TRACER_NAME = 'hybridclaw';
const SENTRY_SPAN_TAG_ATTRIBUTES = {
  agent_id: 'hybridclaw.agent_id',
  channel_id: 'hybridclaw.channel_id',
  session_id: 'hybridclaw.session_id',
} as const;

function getTracer() {
  return trace.getTracer(TRACER_NAME);
}

function buildSentrySpanTags(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
): Record<string, string> {
  const tags: Record<string, string> = { span: name };
  for (const [tagName, attributeName] of Object.entries(
    SENTRY_SPAN_TAG_ATTRIBUTES,
  )) {
    const rawValue = attributes[attributeName];
    if (rawValue === undefined || rawValue === '') continue;
    tags[tagName] = String(rawValue);
  }
  return tags;
}

/**
 * Run an async function inside a new span. The span is automatically ended
 * and its status set based on whether the function throws.
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const tracer = getTracer();
  return tracer.startActiveSpan(
    name,
    { attributes: cleanAttributes(attributes) },
    async (span) => {
      try {
        const result = await fn();
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (err) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        span.recordException(
          err instanceof Error ? err : new Error(String(err)),
        );
        captureSentryException(err, {
          mechanism: 'otel.span',
          tags: buildSentrySpanTags(name, attributes),
          extra: { attributes },
        });
        throw err;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * Run a synchronous function inside a new span. The span is automatically
 * ended and its status set based on whether the function throws.
 */
export function withSpanSync<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  fn: () => T,
): T {
  const tracer = getTracer();
  return tracer.startActiveSpan(
    name,
    { attributes: cleanAttributes(attributes) },
    (span) => {
      try {
        const result = fn();
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (err) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        span.recordException(
          err instanceof Error ? err : new Error(String(err)),
        );
        captureSentryException(err, {
          mechanism: 'otel.span',
          tags: buildSentrySpanTags(name, attributes),
          extra: { attributes },
        });
        throw err;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * Capture the active trace context so work reported back asynchronously
 * (e.g. tool progress relayed over IPC from the agent process, which does not
 * inherit the turn's async context) can still be parented to the turn span.
 */
export function captureActiveContext(): Context {
  return context.active();
}

/**
 * Record a span for work that already finished elsewhere and reported its
 * duration — a tool call executed inside the agent process, for example. The
 * span is parented to `parent` (default: the active context) so it nests under
 * the gateway turn span. A no-op when OTel is inactive.
 */
export function recordCompletedSpan(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  timing: { startTime: number; endTime: number },
  parent: Context = context.active(),
): void {
  const span = getTracer().startSpan(
    name,
    { attributes: cleanAttributes(attributes), startTime: timing.startTime },
    parent,
  );
  span.setStatus({ code: SpanStatusCode.OK });
  span.end(timing.endTime);
}

/**
 * Return the current active traceId and spanId (if any) for log correlation.
 * Returns empty strings when OTel is not active.
 */
export function getTraceContext(): { traceId: string; spanId: string } {
  const span = trace.getSpan(context.active());
  if (!span) return { traceId: '', spanId: '' };
  const ctx = span.spanContext();
  return { traceId: ctx.traceId, spanId: ctx.spanId };
}

function cleanAttributes(
  attrs: Record<string, string | number | boolean | undefined>,
): Record<string, string | number | boolean> {
  const cleaned: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) cleaned[key] = value;
  }
  return cleaned;
}
