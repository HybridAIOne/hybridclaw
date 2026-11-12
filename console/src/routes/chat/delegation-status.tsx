/**
 * Live progress of the delegate jobs started from the open conversation.
 *
 * Shown only while a job runs: it comes from the notification stream, is never
 * stored with the messages, and disappears when the job's reply arrives as an
 * ordinary assistant message. Unlike the trace block it follows a job that
 * outlives the turn which started it.
 */
import type {
  DelegationStatusEntry,
  WebDelegationJob,
} from '@hybridclaw/shared/delegation-status';
import { useEffect, useState } from 'react';
import { cx } from '../../lib/cx';
import css from './chat-page.module.css';
import { formatDuration } from './trace-block';

function isActive(entry: DelegationStatusEntry): boolean {
  return entry.status === 'queued' || entry.status === 'running';
}

function entryStats(entry: DelegationStatusEntry): string {
  const parts = [entry.model];
  if (entry.status !== 'running') parts.push(entry.status);
  parts.push(`${entry.toolUses} tool call${entry.toolUses === 1 ? '' : 's'}`);
  if (entry.tokenCount && entry.tokenCount > 0) {
    parts.push(`${(entry.tokenCount / 1000).toFixed(1)}k tokens`);
  }
  return parts.join(' · ');
}

function jobSummary(job: WebDelegationJob, now: number): string {
  const active = job.entries.filter(isActive);
  const elapsed = formatDuration(Math.max(0, now - job.startedAt));
  if (active.length === 0)
    return `Delegate finished, writing the reply… · ${elapsed}`;
  const running = active.find((entry) => entry.currentTool);
  const label =
    job.entries.length === 1
      ? `Delegate: ${job.entries[0].title}`
      : `${active.length} of ${job.entries.length} delegates running`;
  return [label, running ? `${running.currentTool}…` : null, elapsed]
    .filter(Boolean)
    .join(' · ');
}

function ToolRow(props: { tool: string; detail?: string; running?: boolean }) {
  return (
    <div className={css.traceStep}>
      <span className={css.traceStepMarker} aria-hidden="true">
        <span
          className={cx(css.traceDot, props.running && css.traceDotRunning)}
        />
      </span>
      <div className={css.traceToolLine}>
        <span className={css.traceToolName}>{props.tool}</span>
        {props.detail ? (
          <span className={css.traceToolPreview} title={props.detail}>
            {props.detail}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function DelegationJob(props: { job: WebDelegationJob }) {
  const { job } = props;
  const [expanded, setExpanded] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className={css.traceBlock}>
      <button
        type="button"
        className={css.traceHeader}
        aria-expanded={expanded}
        aria-label={
          expanded ? 'Collapse delegate progress' : 'Expand delegate progress'
        }
        onClick={() => setExpanded(!expanded)}
      >
        <span
          className={cx(css.traceChevron, expanded && css.traceChevronOpen)}
          aria-hidden="true"
        >
          ›
        </span>
        <span className={cx(css.traceSummary, css.traceSummaryLive)}>
          {jobSummary(job, now)}
        </span>
      </button>
      {expanded ? (
        <div className={css.traceSteps}>
          {job.entries.map((entry, index) => (
            // Entries keep their order for the life of a job.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-order list
            <div key={index}>
              <div className={css.traceToolLine}>
                <span className={css.traceToolName}>{entry.title}</span>
                <span className={css.traceToolDuration}>
                  {entryStats(entry)}
                </span>
              </div>
              {(entry.recentTools ?? []).map((use, useIndex) => (
                <ToolRow
                  // biome-ignore lint/suspicious/noArrayIndexKey: rolling window without ids
                  key={useIndex}
                  tool={use.tool}
                  detail={use.detail}
                />
              ))}
              {entry.status === 'queued' ? (
                <ToolRow tool="Waiting to start" />
              ) : entry.status === 'running' ? (
                <ToolRow
                  tool={entry.currentTool ?? 'Thinking…'}
                  detail={entry.currentToolDetail}
                  running
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function DelegationStatus(props: {
  jobs: WebDelegationJob[];
  sessionId: string;
}) {
  const jobs = props.jobs.filter((job) => job.sessionId === props.sessionId);
  if (jobs.length === 0) return null;
  return (
    <div className={css.traceSequence} role="status">
      {jobs.map((job) => (
        <DelegationJob key={job.jobId} job={job} />
      ))}
    </div>
  );
}
