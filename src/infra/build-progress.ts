/**
 * Only structured BuildKit step metadata reaches the runtime spinner. Build
 * arguments and command output stay out of progress labels. Container setup
 * owns the subprocess, failure reporting and image readiness.
 */
export function createBuildProgress() {
  const active = new Map<string, string>();
  const cached = new Set<string>();
  let pending = '';

  function readLine(line: string) {
    const record = /^#(\d{1,6}) (.*)/.exec(line.slice(0, 128));
    if (!record) return;
    const [, id, status] = record;
    const step =
      /^\[ *(?:([\w.-]{1,32}) +)?(\d{1,4}\/\d{1,4})\] (FROM|WORKDIR|COPY|ADD|RUN|USER|ENV|ARG|LABEL|CMD|ENTRYPOINT)\b/.exec(
        status,
      );
    if (step) {
      const [, stage, position, instruction] = step;
      active.set(id, [stage, position, instruction].filter(Boolean).join(' '));
    } else if (status.startsWith('exporting to image')) {
      active.set(id, 'exporting image');
    } else if (/^(DONE|CACHED|CANCELED|ERROR)\b/.test(status)) {
      if (active.delete(id) && status === 'CACHED') cached.add(id);
    }
  }

  return {
    write(chunk: string) {
      const lines = (pending + chunk).split('\n');
      // Only the header is relevant, even for an unterminated log line.
      pending = lines.pop()?.slice(0, 128) ?? '';
      for (const line of lines) readLine(line);
    },
    label() {
      const current = [...active.values()].at(-1);
      if (!current && !cached.size) return '';
      return `${current ?? 'building image'} · ${cached.size} cached`;
    },
  };
}
