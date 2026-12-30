/**
 * Keeps a child process out of its parent's memory and environment when both
 * run as root on Linux.
 *
 * The kernel lets a process read another one's `/proc/<pid>/environ` or attach
 * to it only if it holds every capability the target holds. A child that lacks
 * one is refused, stays root, and can still install packages. A direct read is
 * all this stops: root can still change files a parent runs later.
 */
import { spawnSync } from 'node:child_process';

/**
 * One per boundary, or a grandchild could read the child between them. Agent
 * commands need neither. The shell's is the one that lets a process drop more.
 */
const DROPPED_CAPABILITY = { worker: 'mknod', shell: 'setpcap' } as const;

const supported = new Map<string, boolean>();

/** The command unchanged where the boundary does not apply or cannot be set. */
export function protectParentProcess(
  boundary: keyof typeof DROPPED_CAPABILITY,
  command: string,
  args: string[],
): { command: string; args: string[] } {
  if (process.platform !== 'linux' || process.getuid?.() !== 0) {
    return { command, args };
  }
  const drop = `-${DROPPED_CAPABILITY[boundary]}`;
  const prefix = ['--bounding-set', drop, '--inh-caps', drop, '--'];
  let works = supported.get(boundary);
  if (works === undefined) {
    works =
      spawnSync('setpriv', [...prefix, 'true'], { stdio: 'ignore' }).status ===
      0;
    supported.set(boundary, works);
  }
  return works
    ? { command: 'setpriv', args: [...prefix, command, ...args] }
    : { command, args };
}
