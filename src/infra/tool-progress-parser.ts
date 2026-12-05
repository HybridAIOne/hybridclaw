import { readString } from '@hybridclaw/shared/primitive-values';
import { normalizeBrowserSignInHost } from '../security/browser-sign-ins.js';
import type {
  BrowserFrame,
  SlideSamples,
  ToolProgressEvent,
} from '../types/execution.js';
import { asRecord } from '../utils/type-guards.js';

const TOOL_NAME_PATTERN = '([a-zA-Z0-9_.-]+)';
const TOOL_LABEL_PATTERN = '((?:\\s+\\[[^\\]\\r\\n]*\\])*)';
const TOOL_RESULT_RE = new RegExp(
  `^\\[tool\\]\\s+${TOOL_NAME_PATTERN}${TOOL_LABEL_PATTERN}\\s+result\\s+\\((\\d+)ms\\):\\s*(.*)$`,
);
const TOOL_START_RE = new RegExp(
  `^\\[tool\\]\\s+${TOOL_NAME_PATTERN}${TOOL_LABEL_PATTERN}:\\s*(.*)$`,
);
// Written by `formatToolCallIdLabel` in container/src/tool-progress-log.ts.
const TOOL_CALL_ID_LABEL_RE = /\[call=([^\]\s]+)\]/;
const LINE_SAFE_TOOL_PROGRESS_PREFIX = 'json:';

export type ParsedToolProgressLine = Pick<
  ToolProgressEvent,
  'toolName' | 'toolCallId' | 'phase' | 'durationMs' | 'preview'
>;

export function parseToolProgressLine(
  line: string,
): ParsedToolProgressLine | null {
  const resultMatch = line.match(TOOL_RESULT_RE);
  if (resultMatch) {
    return {
      toolName: resultMatch[1] || 'tool',
      ...parseToolCallId(resultMatch[2]),
      phase: 'finish',
      durationMs: parseInt(resultMatch[3] || '0', 10),
      preview: parseToolProgressPreview(resultMatch[4] || ''),
    };
  }

  const startMatch = line.match(TOOL_START_RE);
  if (!startMatch) return null;
  return {
    toolName: startMatch[1] || 'tool',
    ...parseToolCallId(startMatch[2]),
    phase: 'start',
    preview: parseToolProgressPreview(startMatch[3] || ''),
  };
}

function parseToolCallId(labels: string | undefined): { toolCallId?: string } {
  const toolCallId = labels?.match(TOOL_CALL_ID_LABEL_RE)?.[1];
  return toolCallId ? { toolCallId } : {};
}

function parseToolProgressPreview(raw: string): string {
  if (!raw.startsWith(LINE_SAFE_TOOL_PROGRESS_PREFIX)) return raw;
  try {
    const parsed = JSON.parse(raw.slice(LINE_SAFE_TOOL_PROGRESS_PREFIX.length));
    return typeof parsed === 'string' ? parsed : raw;
  } catch {
    return raw;
  }
}

// Written by the container's browser tools just before the tool's own result
// line (`BROWSER_FRAME_LOG_PREFIX` in container/src/browser-tools.ts).
const BROWSER_FRAME_PREFIX = '[browser-frame] ';

export function parseBrowserFrameLine(line: string): BrowserFrame | null {
  if (!line.startsWith(BROWSER_FRAME_PREFIX)) return null;
  try {
    const parsed = JSON.parse(
      line.slice(BROWSER_FRAME_PREFIX.length),
    ) as Record<string, unknown> | null;
    if (!parsed || typeof parsed.url !== 'string' || !parsed.url) return null;
    const signInHost = normalizeBrowserSignInHost(
      asRecord(parsed.signIn)?.host,
    );
    const cardHost = normalizeBrowserSignInHost(
      asRecord(parsed.paymentCard)?.host,
    );
    return {
      url: parsed.url,
      title: typeof parsed.title === 'string' ? parsed.title : '',
      ...(typeof parsed.frame === 'string' && parsed.frame
        ? { frame: parsed.frame }
        : {}),
      ...(signInHost ? { signIn: { host: signInHost } } : {}),
      ...(cardHost ? { paymentCard: { host: cardHost } } : {}),
    };
  } catch {
    return null;
  }
}

// Written by `show_slide_samples` just before its result line
// (`SLIDE_SAMPLES_LOG_PREFIX` in container/src/tools/slide-samples.ts).
const SLIDE_SAMPLES_PREFIX = '[slide-samples] ';
const SLIDE_FORMATS = new Set(['powerpoint', 'google_slides']);

function text(value: unknown): string {
  return readString(value);
}

export function parseSlideSamplesLine(line: string): SlideSamples | null {
  if (!line.startsWith(SLIDE_SAMPLES_PREFIX)) return null;
  try {
    const parsed = JSON.parse(
      line.slice(SLIDE_SAMPLES_PREFIX.length),
    ) as Record<string, unknown> | null;
    if (!parsed || !Array.isArray(parsed.looks)) return null;
    const looks: SlideSamples['looks'] = [];
    for (const raw of parsed.looks) {
      const look = (raw ?? {}) as Record<string, unknown>;
      const title = text(look.title);
      const image = text(look.image);
      if (!title || !image) return null;
      const note = text(look.note);
      looks.push({ title, ...(note ? { note } : {}), image });
    }
    if (looks.length === 0) return null;
    const formats = (Array.isArray(parsed.formats) ? parsed.formats : [])
      .map(text)
      .filter((format) => SLIDE_FORMATS.has(format));
    const question = text(parsed.question);
    return {
      ...(question ? { question } : {}),
      looks,
      formats: formats.length > 0 ? formats : ['powerpoint'],
    };
  } catch {
    return null;
  }
}
