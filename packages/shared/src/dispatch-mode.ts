/**
 * Only an explicit off permits writes. Workers see the same atomic replacement
 * as the gateway through a read-only directory. This reader cannot set mode.
 */
import fs from 'node:fs';
import path from 'node:path';

export const modePath = (dir: string) => path.join(dir, 'read-only');

export function readOnlyEnabled(dir: string): boolean {
  try {
    const file = modePath(dir);
    const stat = fs.lstatSync(file);
    return (
      !stat.isFile() ||
      stat.size !== 'off'.length ||
      fs.readFileSync(file, 'utf8') !== 'off'
    );
  } catch {
    return true;
  }
}
