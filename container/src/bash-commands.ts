/**
 * Static shell effects preserve literal/redirect roles and working directories.
 * Nested commands expose writes and deletion targets; variables and unsupported
 * prefix or substitution boundaries stay unknown. Unlike approval policy and
 * pinned-path inspection, this grants no permission.
 */
import path from 'node:path';
import {
  type CommandProgram,
  commandProgram,
  redirectWidth,
} from './bash-command-prefix.js';
import { installWriteTargets } from './bash-install-targets.js';
import { sedWriteTargets } from './bash-sed-targets.js';
import { TAR_PROGRAMS, tarWriteTargets } from './bash-tar-targets.js';
import {
  concatShellWords,
  isShellRedirect,
  recordShellRedirects,
  sliceShellWords,
} from './bash-word-roles.js';
import { expandUserPath } from './runtime-paths.js';

export {
  commandProgram,
  isCommandLookup,
  PYTHON_PROGRAM_RE,
  redirectWidth,
} from './bash-command-prefix.js';

const XARGS_VALUE_FLAGS = new Set([
  '-E',
  '-I',
  '-L',
  '-P',
  '-a',
  '-d',
  '-n',
  '-s',
]);
export const SHELL_PROGRAMS = new Set(['bash', 'dash', 'ksh', 'sh', 'zsh']);
export const FIND_EXEC_ACTIONS = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
]);
export const MAX_NESTED_SCRIPT_DEPTH = 3;
// Text fallback beside deletesFiles(): catches `rm -…` inside another
// command's arguments, such as `docker exec box rm -rf /data`. `git rm` is left
// to deletesFiles(), since `git rm --cached` keeps the files.
export const DELETE_RE =
  /(?<!\bgit\s+)\brm\s+-[^\n;|&]*\b|\bfind\b[^\n]*\s-delete\b/i;
const GIT_VALUE_OPTION_RE =
  /^(?:-[Cc]|--(?:attr-source|config-env|git-dir|namespace|super-prefix|work-tree))$/;
// git also takes short options in one word (`-uf`) and shortened long ones
// (`--del`). `git send-pack --stdin` reads the refs, `+ref` too, from a pipe. A
// lone `:` pushes matching branches without force.
const GIT_PUSH_OVERWRITE_RE =
  /^(?:--(?:force|de|m|pru|stdin)|-[46nquv]*[df]|\+|:.)/;
// `git -c remote.origin.push=+main push` forces without a flag.
const GIT_PUSH_CONFIG_RE =
  /^(?:--config-env=)?remote\..+\.(?:mirror(?:=|$)|push=)/i;
const RG_PROGRAM_OPTION_RE = /^--(?:pre|hostname-bin)(?:=|$)/;
const FIND_WRITE_ACTIONS = new Set(['-fls', '-fprint', '-fprint0', '-fprintf']);
const OPERAND_DELETERS = new Set(['rm', 'unlink']);
// Programs that mutate every path operand they are given. Deletions count as
// writes so a redirected log cannot hide the removed file from the fence.
export const OPERAND_WRITERS = new Set([
  ...OPERAND_DELETERS,
  'chmod',
  'chown',
  'mkdir',
  'tee',
  'touch',
]);
// Programs whose `-o` names no file: grep and rg print only the match, find's
// `-o` is OR, ls's a long listing, ps's picks columns, `set -o` sets a shell
// option, ssh, scp, and sftp take a config option, and xargs reopens the tty
// (the command it runs is checked on its own); tar's controls ownership/format.
// Every other program's
// `-o`/`--out` value counts as a write (owner call, 2026-09-29): an allow list
// of programs that write through `-o` was rejected, since a program it lacks
// writes unchecked while a false positive shows up as a prompt.
const NON_OUTPUT_O_PROGRAMS = new Set([
  ...TAR_PROGRAMS,
  'egrep',
  'fgrep',
  'find',
  'grep',
  'ls',
  'ps',
  'rg',
  'scp',
  'set',
  'sftp',
  'ssh',
  'xargs',
]);

interface ShellCommand {
  words: string[];
  // Reads the previous command's output through `|`.
  piped: boolean;
}

interface SubstitutionFrame {
  words: string[];
  redirects: Set<number>;
  word: string;
  wordRedirect: boolean;
  quote: '"' | null;
  closer: ')' | '`';
  depth: number;
  piped: boolean;
}

// Splits a command into simple commands the way bash reads it: quotes group,
// an unquoted `\x` is `x`, `$(...)` and backticks are commands of their own,
// and `;`, `|`, `&`, `(`, `)`, and newlines separate (`2>&1` keeps its `&`).
export function splitShellCommands(input: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  const frames: SubstitutionFrame[] = [];
  let words: string[] = [];
  let redirects = new Set<number>();
  let word = '';
  let wordRedirect = false;
  let wordLiteral = false;
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let depth = 0;
  let piped = false;

  const endWord = () => {
    if (inWord) {
      if (wordRedirect) redirects.add(words.length);
      words.push(word);
    }
    word = '';
    wordRedirect = false;
    wordLiteral = false;
    inWord = false;
  };
  const endCommand = (pipeNext = false) => {
    endWord();
    if (words.length > 0) {
      recordShellRedirects(words, redirects);
      commands.push({ words, piped });
      piped = pipeNext;
    } else if (pipeNext) {
      piped = true;
    }
    words = [];
    redirects = new Set();
  };
  const openSubstitution = (closer: ')' | '`', outerQuote: '"' | null) => {
    frames.push({
      words,
      redirects,
      word,
      wordRedirect,
      quote: outerQuote,
      closer,
      depth,
      piped,
    });
    words = [];
    redirects = new Set();
    word = '';
    wordRedirect = false;
    wordLiteral = false;
    inWord = false;
    quote = null;
    depth = 0;
    piped = false;
  };
  const closeSubstitution = () => {
    endCommand();
    const frame = frames.pop() as SubstitutionFrame;
    words = frame.words;
    redirects = frame.redirects;
    word = `${frame.word}$()`;
    wordRedirect = frame.wordRedirect;
    wordLiteral = true;
    inWord = true;
    quote = frame.quote;
    depth = frame.depth;
    piped = frame.piped;
  };

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (char === '`' && frames.at(-1)?.closer === '`') {
      closeSubstitution();
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (
        char === '\\' &&
        next !== undefined &&
        '$`"\\'.includes(next)
      ) {
        word += next;
        index += 1;
      } else if (char === '$' && next === '(') {
        openSubstitution(')', '"');
        index += 1;
      } else if (char === '`') {
        openSubstitution('`', '"');
      } else {
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      wordLiteral = true;
    } else if (char === '\\') {
      if (next !== undefined && next !== '\n') {
        word += next;
        inWord = true;
        wordLiteral = true;
      }
      index += 1;
    } else if (char === '#' && !inWord) {
      while (index + 1 < input.length && input[index + 1] !== '\n') index += 1;
    } else if (char === '$' && next === '(') {
      openSubstitution(')', null);
      index += 1;
    } else if (char === '`') {
      openSubstitution('`', null);
    } else if (char === ')' && depth === 0 && frames.at(-1)?.closer === ')') {
      closeSubstitution();
    } else if (char === '(' || char === ')') {
      depth = Math.max(0, depth + (char === '(' ? 1 : -1));
      endCommand();
    } else if (char === '|' && wordRedirect && /^\d*>$/.test(word)) {
      // `>|` writes like `>`, overriding noclobber; it is not a pipe.
    } else if (char === '|') {
      if (next === '|') index += 1;
      else if (next === '&') index += 1;
      endCommand(next !== '|');
    } else if (char === '&' && next === '>') {
      endWord();
      word = '&';
      inWord = true;
      wordRedirect = true;
    } else if (
      char === ';' ||
      char === '\n' ||
      (char === '&' && !(wordRedirect && /[<>]$/.test(word)) && next !== '>')
    ) {
      if (char === '&' && next === '&') index += 1;
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      // `<` and `>` end a word unless it is a descriptor prefix (`2>`, `&>`)
      // or more operator (`>>`), so `echo x>out` redirects like bash does.
      if (
        (char === '<' || char === '>') &&
        inWord &&
        (wordLiteral || !/^(?:\d+|&)?[<>&]*$/.test(word))
      ) {
        endWord();
      }
      if (char === '<' || char === '>') wordRedirect = true;
      word += char;
      inWord = true;
    }
  }
  while (frames.length > 0) closeSubstitution();
  endCommand();
  return commands;
}

// find's starting points: the words before its first expression token, past
// the -H/-L/-P/-O/-D options. None means the current directory.
export function findStartingPoints(args: string[]): {
  roots: string[];
  expressionStart: number;
} {
  let index = 0;
  while (index < args.length && /^-(?:[HLP]|O\d*|D)$/.test(args[index])) {
    index += args[index] === '-D' ? 2 : 1;
  }
  const roots: string[] = [];
  for (; index < args.length && !/^[-(!),]/.test(args[index]); index += 1) {
    const width = redirectWidth(args, index);
    if (width > 0) index += width - 1;
    else roots.push(args[index]);
  }
  return { roots, expressionStart: index };
}

// The command xargs runs on each batch of input lines; `echo` when none.
export function xargsCommandWords(args: string[]): string[] {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    index += XARGS_VALUE_FLAGS.has(args[index]) ? 2 : 1;
  }
  return index < args.length ? sliceShellWords(args, index) : ['echo'];
}

// Shell code a command runs itself: `bash -c '...'` or `eval ...`.
export function nestedScript(program: string, args: string[]): string | null {
  if (program === 'eval') return args.join(' ');
  if (!SHELL_PROGRAMS.has(program)) return null;
  const flagAt = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
  return flagAt >= 0 ? (args[flagAt + 1] ?? null) : null;
}

// The commands find's -exec, -execdir, -ok, and -okdir actions run, each up
// to its `;` or `+`.
function findExecCommands(args: string[]): string[][] {
  const commands: string[][] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (!FIND_EXEC_ACTIONS.has(args[index])) continue;
    let end = index + 1;
    while (end < args.length && !/^[;+]$/.test(args[end])) end += 1;
    commands.push(sliceShellWords(args, index + 1, end));
    index = end;
  }
  return commands;
}

function commandsRun(words: string[], depth: number): string[][] {
  const { start, program, args } = commandProgram(words);
  if (program === 'xargs') {
    return commandsRun(
      concatShellWords(
        sliceShellWords(words, 0, start),
        xargsCommandWords(args),
      ),
      depth,
    );
  }
  const commands = [words];
  if (program === 'find') {
    for (const exec of findExecCommands(args)) {
      commands.push(...commandsRun(exec, depth));
    }
  }
  const nested =
    depth < MAX_NESTED_SCRIPT_DEPTH ? nestedScript(program, args) : null;
  if (nested) {
    commands.push(...shellCommandsRun(scriptCommands(nested), depth + 1));
  }
  return commands;
}

// Every command a script runs, as words: each simple command, with xargs
// replaced by the command it runs (wrappers stay), plus what `find -exec`,
// `sh -c`, and `eval` run.
export function shellCommandsRun(
  commands: ScriptCommand[],
  depth = 0,
): string[][] {
  return commands.flatMap(({ words }) => commandsRun(words, depth));
}

// '' is the workspace root and a relative path is relative to it; null is
// unknown (after `cd -`).
export type Cwd = string | null;

// `$HOME/x` and `${HOME}/x` name the same path as `~/x`.
export const HOME_VARIABLE_RE = /^\$(?:HOME|\{HOME\})(?=\/|$)/;

// null when the path is unknown: after `cd -`, or through another variable or
// a command substitution the classifier cannot expand. Relative results stay
// relative to the workspace root.
export function resolvePath(value: string, cwd: Cwd): string | null {
  const withHome = value.replace(HOME_VARIABLE_RE, '~');
  if (withHome.includes('$')) return null;
  const expanded = expandUserPath(withHome).replace(/\\/g, '/');
  if (path.posix.isAbsolute(expanded)) return path.posix.normalize(expanded);
  if (cwd === null) return null;
  return path.posix.normalize(path.posix.join(cwd, expanded));
}

// The directory a command leaves the script in: `cd`/`pushd` move it (bare
// `cd` goes home), `cd -` and `popd` make it unknown.
export function directoryAfter(cwd: Cwd, program: string, args: string[]): Cwd {
  if (program === 'popd') return null;
  if (program !== 'cd' && program !== 'pushd') return cwd;
  const target = args.find((arg) => arg === '-' || !arg.startsWith('-'));
  return target === '-' ? null : resolvePath(target ?? '~', cwd);
}

export interface ScriptCommand extends CommandProgram {
  words: string[];
  // Reads the previous command's output through `|`.
  piped: boolean;
  // Its output feeds the next command.
  pipesOut: boolean;
  // The directory it runs in.
  cwd: Cwd;
}

// A script parsed once for every check: each simple command with its program
// and the directory it runs in, starting from `startCwd`, where the shell is
// before the script runs. `script` should have heredoc bodies removed.
export function scriptCommands(
  script: string,
  startCwd: Cwd = '',
): ScriptCommand[] {
  const commands = splitShellCommands(script);
  let cwd = startCwd;
  return commands.map(({ words, piped }, position) => {
    const parsed = commandProgram(words);
    const { program, args } = parsed;
    const pipesOut = commands[position + 1]?.piped === true;
    const command = { words, ...parsed, piped, pipesOut, cwd };
    cwd = directoryAfter(cwd, program, args);
    return command;
  });
}

// Shell redirects are not part of the program's argument list.
export function commandArguments(args: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const width = redirectWidth(args, index);
    if (width > 0) index += width - 1;
    else result.push(arg);
  }
  recordShellRedirects(result, []);
  return result;
}

// Keep operands after `--`, including names that look like options.
function commandOperands(args: string[]): string[] {
  const operands: string[] = [];
  let optionsEnded = false;
  for (const arg of commandArguments(args)) {
    if (!optionsEnded && arg === '--') optionsEnded = true;
    else if (optionsEnded || !arg.startsWith('-')) operands.push(arg);
  }
  return operands;
}

// git's global options come before the subcommand; some take a value.
function gitSubcommandIndex(args: string[]): number {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    index += GIT_VALUE_OPTION_RE.test(args[index]) ? 2 : 1;
  }
  return index;
}

// A `git push` that can drop commits or branches the remote has: --force and
// --force-with-lease, --mirror, --prune, --delete, `+ref` and `:ref`. git may
// stand anywhere in the words, so a wrapper (`docker exec box git push -f`)
// hides nothing.
export function overwritesRemote(words: string[]): boolean {
  const argv = commandArguments(words);
  const flags = argv.map((word) => GIT_PUSH_OVERWRITE_RE.test(word));
  const lastFlag = flags.lastIndexOf(true);
  return argv.some((word, index) => {
    const program = path.posix
      .basename(word)
      .toLowerCase()
      .replace(/\.exe$/, '');
    if (/^git-(?:push|send-pack)$/.test(program)) return index < lastFlag;
    if (program !== 'git') return false;
    const args = argv.slice(index + 1);
    const start = gitSubcommandIndex(args);
    if (!/^(?:push|send-pack)$/.test(args[start] ?? '')) return false;
    return (
      index + 1 + start < lastFlag ||
      args.slice(0, start).some((arg) => GIT_PUSH_CONFIG_RE.test(arg))
    );
  });
}

// Text fallback beside overwritesRemote(): a force push in a script the parser
// does not open, such as `ssh host 'git push -f'`, a heredoc, or `python3 -c`.
export function mentionsRemoteOverwrite(command: string): boolean {
  return command
    .replace(/\$\((?:(?!push)[^()])*\)|`(?:(?!push)[^`])*`/g, '_') // $(date +%Y)
    .replace(/[\\,([]\s*\n/g, ' ') // an argument list over several lines
    .replace(/(?<=[\w)}]['"]?):/g, '_') // `a:b` and `${A}:${B}` are no `:ref`
    .split(/[\n;|&]+/)
    .some((part) => overwritesRemote(part.split(/[\s'"`,()[\]{}\\]+/)));
}

// rm and unlink delete their operands, `find -delete` what it matches, and
// `git rm` its paths unless --cached keeps them on disk. rmdir stays out: it
// only removes empty directories.
export function deletesFiles(words: string[]): boolean {
  const { program, args } = commandProgram(words);
  if (OPERAND_DELETERS.has(program)) return true;
  if (program === 'find') return args.includes('-delete');
  return (
    program === 'git' &&
    args[gitSubcommandIndex(args)] === 'rm' &&
    !args.includes('--cached')
  );
}

// Paths resolved against `cwd`; `{}` stands for each file find reaches under
// its starting points. null when a variable or an unknown `cd` hides one.
function resolveTargets(targets: string[], cwd: Cwd): string[] | null {
  const resolved: string[] = [];
  for (const target of targets) {
    if (target === '{}') continue;
    const resolvedTarget = resolvePath(target, cwd);
    if (resolvedTarget === null) return null;
    resolved.push(resolvedTarget);
  }
  return resolved;
}

// What one command deletes, resolved against the directory it runs in:
// rm/unlink/`git rm` operands, and the starting points of `find -delete` or
// of a `find -exec` that deletes. null when the targets are unknown: `xargs
// rm` reads them from stdin, a variable or unknown `cd` hides them, and the
// DELETE_RE fallback only sees `rm -…` somewhere in the text.
function commandDeletionTargets(
  words: string[],
  cwd: Cwd,
  depth: number,
): string[] | null {
  const { program, args } = commandProgram(words);
  if (OPERAND_DELETERS.has(program)) {
    const operands = commandOperands(args);
    return operands.length > 0 ? resolveTargets(operands, cwd) : null;
  }
  if (program === 'git' && deletesFiles(words)) {
    if (args.some((arg) => arg.startsWith('--pathspec-from-file'))) {
      return null;
    }
    const pathspecs = commandOperands(
      sliceShellWords(args, gitSubcommandIndex(args) + 1),
    );
    return pathspecs.length > 0 ? resolveTargets(pathspecs, cwd) : null;
  }
  if (program === 'find') {
    const targets: string[] = [];
    let deletes = args.includes('-delete');
    for (const exec of findExecCommands(args)) {
      const execTargets = commandDeletionTargets(exec, cwd, depth);
      if (execTargets === null) return null;
      if (execTargets.length > 0 || deletesFiles(exec)) deletes = true;
      targets.push(...execTargets);
    }
    if (!deletes) return targets;
    const { roots } = findStartingPoints(args);
    const resolvedRoots = resolveTargets(roots.length > 0 ? roots : ['.'], cwd);
    return resolvedRoots === null ? null : [...targets, ...resolvedRoots];
  }
  if (program === 'xargs') {
    const inner = xargsCommandWords(args);
    const innerTargets = commandDeletionTargets(inner, cwd, depth);
    const deletes =
      innerTargets === null || innerTargets.length > 0 || deletesFiles(inner);
    return deletes ? null : [];
  }
  const nested =
    depth < MAX_NESTED_SCRIPT_DEPTH ? nestedScript(program, args) : null;
  if (nested !== null) {
    return deletionTargets(scriptCommands(nested, cwd), depth + 1);
  }
  return DELETE_RE.test(words.join(' ')) ? null : [];
}

export function deletionTargets(
  commands: ScriptCommand[],
  depth = 0,
): string[] | null {
  const targets: string[] = [];
  for (const { words, cwd } of commands) {
    const found = commandDeletionTargets(words, cwd, depth);
    if (found === null) return null;
    targets.push(...found);
  }
  return targets;
}

// ripgrep runs `--pre` and `--hostname-bin` values as programs: `rg --pre
// python3 KEY` executes python3 on every file it searches.
export function runsProgramOption(words: string[]): boolean {
  const { program, args } = commandProgram(words);
  if (program !== 'rg') return false;
  const optionsEnd = args.indexOf('--');
  return args
    .slice(0, optionsEnd < 0 ? args.length : optionsEnd)
    .some((arg) => RG_PROGRAM_OPTION_RE.test(arg));
}

// The name a download takes from its URL: the last path segment, or
// index.html (wget's choice) when there is none.
function remoteFileName(url: string): string {
  const urlPath = url
    .replace(/^[a-z]+:\/\/[^/?#]*/i, '')
    .replace(/[?#].*$/, '');
  return urlPath && !urlPath.endsWith('/')
    ? path.posix.basename(urlPath)
    : 'index.html';
}

// Files curl or wget save: curl's `-o`/`--output` (also as the last letter of
// `-fsSLo`), `-O` naming the file after the URL, and `--output-dir`; wget's
// `-O`/`--output-document`, else the URL's name under `-P`. `-` is stdout.
function fetchWriteTargets(program: string, args: string[]): string[] {
  const named: string[] = [];
  let remoteName = program === 'wget';
  let directory = '';
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const long = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    let option: 'save' | 'directory' | 'remote-name' | null = null;
    let value: string | undefined;
    if (long) {
      if (long[1] === 'output' || long[1] === 'output-document') {
        option = 'save';
      } else if (long[1] === 'output-dir' || long[1] === 'directory-prefix') {
        option = 'directory';
      } else if (/^remote-name(?:-all)?$/.test(long[1])) {
        option = 'remote-name';
      }
      value = long[2];
    } else if (/^-[a-zA-Z]/.test(arg)) {
      // A value-taking letter ends a cluster; its value is the rest or the
      // next word.
      const letters = arg.slice(1);
      const at = letters.search(program === 'curl' ? /[oO]/ : /[OP]/);
      if (at >= 0) {
        option =
          letters[at] === 'P'
            ? 'directory'
            : letters[at] === (program === 'curl' ? 'o' : 'O')
              ? 'save'
              : 'remote-name';
        value = letters.slice(at + 1) || undefined;
      }
    }
    if (option === 'remote-name') {
      remoteName = true;
    } else if (option) {
      if (value === undefined) {
        index += 1;
        value = args[index] ?? '';
      }
      if (option === 'save') named.push(value);
      else directory = value;
    }
  }
  const urls = args.filter((arg) => /^(?:https?|ftps?):\/\//i.test(arg));
  const saved =
    named.length > 0 ? named : remoteName ? urls.map(remoteFileName) : [];
  return saved
    .filter((file) => file && file !== '-')
    .map((file) => (directory ? path.posix.join(directory, file) : file));
}

// Files a command writes through an option instead of a redirect: git's
// `--output FILE`, find's -fprint/-fprint0/-fprintf/-fls actions, and what
// curl and wget save, install/archive destinations, and sed edits/backups.
function optionWriteTargets(words: string[]): string[] {
  const { program, args } = commandProgram(words);
  if (program === 'curl' || program === 'wget') {
    return fetchWriteTargets(program, args);
  }
  if (TAR_PROGRAMS.has(program))
    return tarWriteTargets(commandArguments(args)).targets;
  if (program !== 'git' && program !== 'find') {
    const argv = commandArguments(args);
    return [
      ...installWriteTargets(program, argv),
      ...sedWriteTargets(program, argv),
    ];
  }
  const targets: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (program === 'git') {
      if (arg === '--') break;
      if (arg.startsWith('--output=')) {
        targets.push(arg.slice('--output='.length));
      } else if (arg === '--output') {
        targets.push(args[index + 1] ?? '');
        index += 1;
      }
    } else if (FIND_EXEC_ACTIONS.has(arg)) {
      while (index + 1 < args.length && !/^[;+]$/.test(args[index + 1])) {
        index += 1;
      }
    } else if (FIND_WRITE_ACTIONS.has(arg)) {
      targets.push(args[index + 1] ?? '');
      index += 1;
    }
  }
  return targets;
}

// Files an output redirection writes: `>f`, `>> f`, `2>f`, `&>f`, `>& f`.
// `>&2` and `2>&1` duplicate a descriptor instead.
function redirectTargets(words: string[]): string[] {
  const targets: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    if (isShellRedirect(words, index) === false) continue;
    const match = /^(?:\d+|&)?>(>|&)?(.*)$/.exec(words[index]);
    if (!match) continue;
    let target = match[2];
    if (!target) {
      index += 1;
      target = words[index] ?? '';
    }
    if (match[1] === '&' && /^(?:\d+|-)$/.test(target)) continue;
    targets.push(target);
  }
  return targets;
}

// cp and mv write into `-t DIR` when given, else into their last operand.
function copyDestination(args: string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-t' || arg === '--target-directory') return args[index + 1];
    if (arg.startsWith('--target-directory=')) {
      return arg.slice('--target-directory='.length);
    }
    if (/^-t./.test(arg)) return arg.slice(2);
  }
  return commandOperands(args).at(-1);
}

// What one command writes, as written: redirect targets, `-o`/`--out` values
// unless the program's `-o` names no file, option writes, the operands of
// operand writers (including deletions), cp/mv destinations, and what xargs or
// `find -exec` runs. /dev/null is never one (owner call, 2026-09-29): output
// sent there is discarded, so `rm -f /opt/x 2>/dev/null` writes what
// `rm -f /opt/x` writes.
export function commandWriteTargets(words: string[]): string[] {
  const { program, args } = commandProgram(words);
  const targets = [...redirectTargets(words), ...optionWriteTargets(words)];
  if (!NON_OUTPUT_O_PROGRAMS.has(program)) {
    for (let index = 0; index < args.length; index += 1) {
      const value = args[index + 1];
      if (/^(?:-o|--out)$/.test(args[index]) && !value?.startsWith('-')) {
        targets.push(value ?? '');
      }
    }
  }
  if (OPERAND_WRITERS.has(program)) targets.push(...commandOperands(args));
  if (program === 'cp' || program === 'mv') {
    targets.push(copyDestination(args) ?? '');
  }
  if (program === 'xargs') {
    targets.push(...commandWriteTargets(xargsCommandWords(args)));
  }
  if (program === 'find') {
    for (const exec of findExecCommands(args)) {
      targets.push(...commandWriteTargets(exec));
    }
  }
  return [
    ...new Set(targets.filter((target) => target && target !== '/dev/null')),
  ];
}

// Every path a script writes, resolved against the directory each command
// runs in. Relative results stay relative to the workspace root, so
// `../out.txt` run there climbs out; targets behind a variable or an unknown
// directory are left out.
export function writeTargets(commands: ScriptCommand[], depth = 0): string[] {
  const targets: string[] = [];
  for (const { words, program, args, cwd } of commands) {
    for (const target of commandWriteTargets(words)) {
      const resolved = resolvePath(target, cwd);
      if (resolved !== null) targets.push(resolved);
    }
    const nested =
      depth < MAX_NESTED_SCRIPT_DEPTH ? nestedScript(program, args) : null;
    if (nested !== null) {
      targets.push(...writeTargets(scriptCommands(nested, cwd), depth + 1));
    }
  }
  return targets;
}
