/**
 * Pinned-path reach of one bash command: operands that name a pinned path
 * (relative, `~`, a dotfile glob, or a glob that expands to one on disk),
 * computed writes, and recursive reads (`grep -r`, `find -exec`,
 * `find | xargs`) reaching `.env*`, `/etc`, or `~/.ssh` without naming them.
 * Static apart from glob expansion: variables and interpreter scripts escape it, and an
 * earlier call's `cd` counts only through the start directory of the parse.
 * Certified literal filter arguments retain data roles instead of path roles.
 * NOT a sandbox, NOT the grep tool's walk filter.
 */
import fs from 'node:fs';
import path from 'node:path';
import { escapeRegExp } from '@hybridclaw/shared/regex';
import {
  type Cwd,
  commandWriteTargets,
  FIND_EXEC_ACTIONS,
  findStartingPoints,
  HOME_VARIABLE_RE,
  MAX_NESTED_SCRIPT_DEPTH,
  nestedScript,
  redirectTargets,
  redirectWidth,
  resolvePath,
  type ScriptCommand,
  scriptCommands,
  xargsCommandWords,
} from './bash-commands.js';
import { expandShellGlob } from './bash-glob-expand.js';
import {
  grepOperandIsFileOnly,
  hasLiteralGrepFileOperands,
  initialGrepFileSearch,
  isGrepPackageDirectorySearch,
} from './bash-grep-files.js';
import { isReadOnlyCommand } from './bash-read-only.js';
import { sedLiteralDataArgs } from './bash-sed-data.js';
import { HARD_PINNED_PATH_PATTERNS } from './pinned-paths.js';
import { expandUserPath, WORKSPACE_ROOT } from './runtime-paths.js';

export interface BashPinnedReach {
  // Pinned paths the command names, as written or resolved against its `cd`.
  namedPaths: string[];
  // The first recursive read that can reach pinned files it does not name.
  walk: { program: string; reaches: string[]; fileSearchRetry: boolean } | null;
}

// Sample file names for each slash-free hard pattern. A walk filter that lets
// any sample through can read that pattern's files, so an exclusion counts
// only when it rejects every sample.
export const PINNED_NAME_SAMPLES: ReadonlyMap<string, readonly string[]> =
  new Map([['.env*', ['.env', '.envrc', '.env.local', '.env.production']]]);

// Programs that print only names or metadata of the files they are handed.
// They write nothing but their output; bash-fence.ts relies on that.
export const NAME_ONLY_PROGRAMS = new Set([
  'basename',
  'dirname',
  'du',
  'echo',
  'file',
  'ls',
  'printf',
  'readlink',
  'realpath',
  'stat',
  'wc',
]);
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const GLOB_CHAR_RE = /[*?[]/;
const EXCLUDE_ASSIGNMENT_RE = /^--exclude(?:-dir)?=/;
const EXCLUDE_OPTIONS = new Set(['--exclude', '--exclude-dir']);
const NEGATIONS = new Set(['!', '-not']);
const FIND_PATH_TESTS = new Set([
  '-iname',
  '-ipath',
  '-iwholename',
  '-name',
  '-path',
  '-wholename',
]);
const GREP_VALUE_FLAGS = 'ABCDdefm';
const GREP_VALUE_OPTIONS = new Set([
  '--after-context',
  '--before-context',
  '--binary-files',
  '--context',
  '--devices',
  '--directories',
  '--exclude',
  '--exclude-dir',
  '--exclude-from',
  '--file',
  '--group-separator',
  '--include',
  '--label',
  '--max-count',
  '--regexp',
]);
const RG_VALUE_FLAGS = 'ABCEMTdefgjmrt';
const RG_VALUE_OPTIONS = new Set([
  '--after-context',
  '--before-context',
  '--color',
  '--colors',
  '--context',
  '--context-separator',
  '--dfa-size-limit',
  '--encoding',
  '--engine',
  '--field-context-separator',
  '--field-match-separator',
  '--file',
  '--glob',
  '--hostname-bin',
  '--hyperlink-format',
  '--iglob',
  '--ignore-file',
  '--max-columns',
  '--max-count',
  '--max-depth',
  '--max-filesize',
  '--path-separator',
  '--pre',
  '--pre-glob',
  '--regex-size-limit',
  '--regexp',
  '--replace',
  '--sort',
  '--sortr',
  '--threads',
  '--type',
  '--type-add',
  '--type-clear',
  '--type-not',
]);

// The files a walk lets through, by base name and by where it starts.
interface Walk {
  roots: string[];
  admits(name: string): boolean;
}

interface ProgramScan {
  // Arg indexes that are not file operands: search patterns, printed text.
  nonPathArgs: number[];
  walk: Walk | null;
  // Whether the program reads the contents of the files it reaches.
  reads: boolean;
}

function splitLongOption(arg: string): [string, string | undefined] {
  const equals = arg.indexOf('=');
  return equals < 0
    ? [arg, undefined]
    : [arg.slice(0, equals), arg.slice(equals + 1)];
}

// Base-name glob as grep --include, find -name, and rg -g apply it: unlike
// bash, `*` and `?` also match a leading `.`. undefined when a bracket
// expression does not compile; callers then assume the file gets through.
function globMatchesName(
  glob: string,
  name: string,
  caseInsensitive: boolean,
): boolean | undefined {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const close = glob.indexOf(']', index + 2);
      if (close < 0) {
        source += '\\[';
        continue;
      }
      const body = glob
        .slice(index + 1, close)
        .replace(/\\/g, '\\\\')
        .replace(/^!/, '^')
        .replace(/^(\^?)\]/, '$1\\]');
      source += `[${body}]`;
      index = close;
    } else if (char === '\\' && index + 1 < glob.length) {
      index += 1;
      source += escapeRegExp(glob[index]);
    } else {
      source += escapeRegExp(char);
    }
  }
  try {
    return new RegExp(`^${source}$`, caseInsensitive ? 'i' : '').test(name);
  } catch {
    return undefined;
  }
}

// GNU grep: the last --include/--exclude matching a name decides; a name no
// filter matches is searched unless the first filter is an --include.
function grepAdmits(
  filters: Array<{ include: boolean; glob: string }>,
  name: string,
): boolean {
  let admitted: boolean | null = null;
  for (const filter of filters) {
    if (globMatchesName(filter.glob, name, false) ?? filter.include) {
      admitted = filter.include;
    }
  }
  if (admitted !== null) return admitted;
  return filters[0]?.include !== true;
}

// ripgrep: the last matching -g wins (`!` ignores), any whitelist glob hides
// unmatched files, and hidden files need --hidden. Globs with a `/` match
// paths, so they only count toward searching a name, never toward skipping it.
function rgAdmits(
  globs: Array<{ glob: string; caseInsensitive: boolean }>,
  hidden: boolean,
  name: string,
): boolean {
  let admitted: boolean | null = null;
  for (const { glob, caseInsensitive } of globs) {
    const negated = glob.startsWith('!');
    const body = glob.replace(/^!/, '').replace(/^(?:\*\*\/)+/, '');
    const lastSegment = body.slice(body.lastIndexOf('/') + 1);
    const matches = !body.includes('/')
      ? (globMatchesName(body, name, caseInsensitive) ?? !negated)
      : !negated &&
        (lastSegment === '' ||
          lastSegment === '**' ||
          (globMatchesName(lastSegment, name, caseInsensitive) ?? true));
    if (matches) admitted = !negated;
  }
  if (admitted !== null) return admitted;
  if (globs.some(({ glob }) => !glob.startsWith('!'))) return false;
  return hidden;
}

function scanGrep(args: string[]): ProgramScan {
  let recursive = false;
  let patternGiven = false;
  let optionsEnded = false;
  const filters: Array<{ include: boolean; glob: string }> = [];
  const nonPathArgs: number[] = [];
  const operands: number[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const width = redirectWidth(args, index);
    if (width > 0) {
      index += width - 1;
    } else if (optionsEnded) {
      operands.push(index);
    } else if (arg === '--') {
      optionsEnded = true;
    } else if (arg.startsWith('--')) {
      const [name, inline] = splitLongOption(arg);
      let valueAt = -1;
      if (inline === undefined && GREP_VALUE_OPTIONS.has(name)) {
        index += 1;
        valueAt = index;
      }
      const value = inline ?? args[valueAt];
      if (
        name === '--recursive' ||
        name === '--dereference-recursive' ||
        (name === '--directories' && value === 'recurse')
      ) {
        recursive = true;
      }
      if (name === '--regexp' || name === '--file') patternGiven = true;
      if (name === '--regexp') nonPathArgs.push(valueAt >= 0 ? valueAt : index);
      if ((name === '--include' || name === '--exclude') && value) {
        filters.push({ include: name === '--include', glob: value });
      }
    } else if (arg.length > 1 && arg.startsWith('-')) {
      for (let position = 1; position < arg.length; position += 1) {
        const flag = arg[position];
        if (flag === 'r' || flag === 'R') recursive = true;
        if (!GREP_VALUE_FLAGS.includes(flag)) continue;
        const attached = arg.slice(position + 1);
        let valueAt = -1;
        if (!attached) {
          index += 1;
          valueAt = index;
        }
        if (flag === 'e' || flag === 'f') patternGiven = true;
        if (flag === 'e') nonPathArgs.push(attached ? index : valueAt);
        if (flag === 'd' && (attached || args[valueAt]) === 'recurse') {
          recursive = true;
        }
        break;
      }
    } else {
      operands.push(index);
    }
  }
  if (!patternGiven && operands.length > 0) {
    nonPathArgs.push(operands.shift() as number);
  }
  return {
    nonPathArgs,
    walk: recursive
      ? {
          roots: operands.map((index) => args[index]),
          admits: (name) => grepAdmits(filters, name),
        }
      : null,
    reads: recursive,
  };
}

function scanRipgrep(args: string[]): ProgramScan {
  let hidden = false;
  let unrestricted = 0;
  let listsFiles = false;
  let patternGiven = false;
  let optionsEnded = false;
  const globs: Array<{ glob: string; caseInsensitive: boolean }> = [];
  const nonPathArgs: number[] = [];
  const operands: number[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const width = redirectWidth(args, index);
    if (width > 0) {
      index += width - 1;
    } else if (optionsEnded) {
      operands.push(index);
    } else if (arg === '--') {
      optionsEnded = true;
    } else if (arg.startsWith('--')) {
      const [name, inline] = splitLongOption(arg);
      let valueAt = -1;
      if (inline === undefined && RG_VALUE_OPTIONS.has(name)) {
        index += 1;
        valueAt = index;
      }
      const value = inline ?? args[valueAt];
      if (name === '--hidden') hidden = true;
      if (name === '--no-hidden') hidden = false;
      if (name === '--unrestricted') unrestricted += 1;
      if (name === '--files') listsFiles = true;
      if (name === '--regexp' || name === '--file') patternGiven = true;
      if (name === '--regexp' && valueAt >= 0) nonPathArgs.push(valueAt);
      if ((name === '--glob' || name === '--iglob') && value) {
        globs.push({ glob: value, caseInsensitive: name === '--iglob' });
      }
    } else if (arg.length > 1 && arg.startsWith('-')) {
      for (let position = 1; position < arg.length; position += 1) {
        const flag = arg[position];
        if (flag === '.') hidden = true;
        if (flag === 'u') unrestricted += 1;
        if (!RG_VALUE_FLAGS.includes(flag)) continue;
        const attached = arg.slice(position + 1);
        let valueAt = -1;
        if (!attached) {
          index += 1;
          valueAt = index;
        }
        const value = attached || args[valueAt];
        if (flag === 'e' || flag === 'f') patternGiven = true;
        if (flag === 'e') nonPathArgs.push(attached ? index : valueAt);
        if (flag === 'g' && value)
          globs.push({ glob: value, caseInsensitive: false });
        break;
      }
    } else {
      operands.push(index);
    }
  }
  if (!patternGiven && !listsFiles && operands.length > 0) {
    nonPathArgs.push(operands.shift() as number);
  }
  const showsHidden = hidden || unrestricted >= 2;
  return {
    nonPathArgs,
    walk: {
      roots: operands.map((index) => args[index]),
      admits: (name) => rgAdmits(globs, showsHidden, name),
    },
    reads: !listsFiles,
  };
}

// find reads file contents only through an -exec/-ok action. Without `-o`,
// every -name/-iname test must pass, so one test that rejects a name keeps
// the action off it.
function scanFind(args: string[]): ProgramScan {
  const { roots, expressionStart } = findStartingPoints(args);
  const tests: Array<{
    glob: string;
    caseInsensitive: boolean;
    negated: boolean;
  }> = [];
  let disjunction = false;
  let reads = false;
  for (let index = expressionStart; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-o' || arg === '-or' || arg === ',') {
      disjunction = true;
    } else if (FIND_EXEC_ACTIONS.has(arg)) {
      const program = path.posix.basename(args[index + 1] ?? '');
      if (!NAME_ONLY_PROGRAMS.has(program)) reads = true;
      while (index + 1 < args.length && !/^[;+]$/.test(args[index + 1])) {
        index += 1;
      }
      index += 1;
    } else if (
      (arg === '-name' || arg === '-iname') &&
      index + 1 < args.length
    ) {
      tests.push({
        glob: args[index + 1],
        caseInsensitive: arg === '-iname',
        negated: NEGATIONS.has(args[index - 1] ?? ''),
      });
      index += 1;
    }
  }
  return {
    nonPathArgs: [],
    walk: {
      roots,
      admits: (name) =>
        disjunction ||
        tests.every(
          (test) =>
            (globMatchesName(test.glob, name, test.caseInsensitive) ??
              !test.negated) !== test.negated,
        ),
    },
    reads,
  };
}

// ls only lists; its walk matters as the file list piped into xargs.
function scanLs(args: string[]): ProgramScan {
  let dotfiles = false;
  const roots: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const width = redirectWidth(args, index);
    if (width > 0) index += width - 1;
    else if (arg === '--all' || arg === '--almost-all') dotfiles = true;
    else if (/^-[^-]/.test(arg)) dotfiles ||= /[aA]/.test(arg);
    else if (!arg.startsWith('--')) roots.push(arg);
  }
  return {
    nonPathArgs: [],
    walk: { roots, admits: () => dotfiles },
    reads: false,
  };
}

function scanXargs(args: string[]): ProgramScan {
  const program = path.posix.basename(xargsCommandWords(args)[0]);
  return {
    nonPathArgs: [],
    walk: null,
    reads: !NAME_ONLY_PROGRAMS.has(program),
  };
}

function scanPrintedText(args: string[]): ProgramScan {
  const nonPathArgs: number[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const width = redirectWidth(args, index);
    if (width > 0) index += width - 1;
    else nonPathArgs.push(index);
  }
  return { nonPathArgs, walk: null, reads: false };
}

// `pipesOut`: the command's output feeds the next command, so text an echo
// prints can become a path (`echo .env | xargs cat`).
function scanProgram(
  program: string,
  args: string[],
  pipesOut: boolean,
): ProgramScan {
  const sedData = sedLiteralDataArgs(program, args);
  if (sedData) return { nonPathArgs: sedData, walk: null, reads: false };
  switch (program) {
    case 'grep':
    case 'egrep':
    case 'fgrep':
      return scanGrep(args);
    case 'rg':
      return scanRipgrep(args);
    case 'find':
      return scanFind(args);
    case 'ls':
      return scanLs(args);
    case 'xargs':
      return scanXargs(args);
    case 'echo':
    case 'printf':
      if (!pipesOut) return scanPrintedText(args);
      return { nonPathArgs: [], walk: null, reads: false };
    default:
      return { nonPathArgs: [], walk: null, reads: false };
  }
}

// A shared argument role, not a permission: patterns never become paths or
// opaque write expressions. Unknown sed grammar keeps its previous inspection.
export function shellLiteralDataArgs(
  program: string,
  args: string[],
): number[] {
  if (program === 'grep' || program === 'egrep' || program === 'fgrep') {
    return scanGrep(args).nonPathArgs;
  }
  return sedLiteralDataArgs(program, args) ?? [];
}

// Values that name files to skip: `--exclude .env`, `--exclude=.env*`, and
// find's `! -name '.env*'`.
function isExclusionValue(words: string[], index: number): boolean {
  return (
    EXCLUDE_ASSIGNMENT_RE.test(words[index]) ||
    EXCLUDE_OPTIONS.has(words[index - 1] ?? '') ||
    (FIND_PATH_TESTS.has(words[index - 1] ?? '') &&
      NEGATIONS.has(words[index - 2] ?? ''))
  );
}

// A word can carry several paths: `<.env`, `--env-file=.env`, `HEAD:.env`,
// curl's `@.env`, `{.env,x}`. A leading `!` marks an exclusion, not a read.
function candidatePaths(word: string): string[] {
  if (/^file:\/\//i.test(word)) return candidatePaths(word.slice(7));
  if (URL_RE.test(word)) return [];
  const pieces = new Set([word, ...word.split(/[<>=:@,{}]+/)]);
  // A short option can carry its value attached: `curl -T.env`.
  if (/^-[A-Za-z]./.test(word)) pieces.add(word.slice(2));
  return [...pieces]
    .filter((piece) => piece && !/^[!-]/.test(piece))
    .map((piece) => piece.replace(HOME_VARIABLE_RE, '~'));
}

// Absolute hard patterns name directories (`/etc/**`); a walk rooted at one
// of their ancestors reaches them whatever it skips by file name.
function hardPinnedDirs(): Array<{ pattern: string; dir: string }> {
  return HARD_PINNED_PATH_PATTERNS.filter((pattern) =>
    pattern.endsWith('/**'),
  ).map((pattern) => ({
    pattern,
    dir: path.posix.normalize(
      expandUserPath(pattern.slice(0, -3)).replace(/\\/g, '/'),
    ),
  }));
}

function literalPrefix(value: string): string {
  const globAt = value.search(GLOB_CHAR_RE);
  return globAt < 0 ? value : value.slice(0, globAt);
}

// Whether a bash glob segment starting with `stem` can match a name starting
// with `name`: one extends the other, and only a literal `.` matches a dotfile.
function globStemCanMatch(stem: string, name: string): boolean {
  return (
    (name.startsWith(stem) || stem.startsWith(name)) &&
    (stem.startsWith('.') || !name.startsWith('.'))
  );
}

// Bash expands globs before the command runs, so `cat .e*` reads `.env` and
// `cat ~/.s*/id_rsa` reads a key, while `cat *` reaches neither.
function globReachedPatterns(candidate: string): string[] {
  if (!GLOB_CHAR_RE.test(candidate)) return [];
  const reached: string[] = [];
  const name = candidate.slice(candidate.lastIndexOf('/') + 1);
  const nameStem = literalPrefix(name);
  if (nameStem !== name) {
    for (const pattern of PINNED_NAME_SAMPLES.keys()) {
      if (globStemCanMatch(nameStem, literalPrefix(pattern))) {
        reached.push(pattern);
      }
    }
  }
  const absolute = resolvePath(candidate, '');
  if (absolute && path.posix.isAbsolute(absolute)) {
    const prefix = literalPrefix(absolute);
    const parent = prefix.slice(0, prefix.lastIndexOf('/') + 1);
    const stem = prefix.slice(parent.length);
    for (const { pattern, dir } of hardPinnedDirs()) {
      const target = `${dir}/`;
      const nextSegment = target.slice(parent.length).split('/')[0];
      if (
        parent.startsWith(target) ||
        (target.startsWith(parent) && globStemCanMatch(stem, nextSegment))
      ) {
        reached.push(pattern);
      }
    }
  }
  return reached;
}

// Whether a path is pinned. `readOnly` drops paths pinned only as approval
// state: a glob such as `cat *` that bash expands to `approval-trust.json`
// reads it, and only writes there change what the runtime trusts.
export type NamesPinnedPath = (
  candidate: string,
  readOnly?: boolean,
) => boolean;

function pinnedMatches(
  candidate: string,
  cwd: Cwd,
  namesPinnedPath: NamesPinnedPath,
  readOnly: boolean,
): string[] {
  const forms = [candidate];
  const resolved = resolvePath(candidate, cwd);
  if (resolved && resolved !== candidate) forms.push(resolved);
  // Relative results are relative to the workspace root, so `../../etc/passwd`
  // can land on an absolute pinned path.
  if (resolved && /^\.\.(?:\/|$)/.test(resolved)) {
    forms.push(path.posix.join(WORKSPACE_ROOT.replace(/\\/g, '/'), resolved));
  }
  return forms.flatMap((form) => {
    if (namesPinnedPath(form)) return [form];
    if (!GLOB_CHAR_RE.test(form)) return [];
    // Bash expands the glob before the command runs; a glob too broad to
    // expand counts as reaching every hard-pinned path.
    const expanded = expandShellGlob(form, WORKSPACE_ROOT);
    if (expanded === null) return [...HARD_PINNED_PATH_PATTERNS];
    return [
      ...globReachedPatterns(form),
      ...expanded.filter((match) => namesPinnedPath(match, readOnly)),
    ];
  });
}

function walkReaches(walk: Walk, cwd: Cwd): string[] {
  const reaches = [...PINNED_NAME_SAMPLES]
    .filter(([, samples]) => samples.some((sample) => walk.admits(sample)))
    .map(([pattern]) => pattern);
  for (const root of walk.roots.length > 0 ? walk.roots : ['.']) {
    const resolved = resolvePath(root, cwd);
    for (const { pattern, dir } of hardPinnedDirs()) {
      if (
        resolved === null ||
        resolved === '..' ||
        resolved.startsWith('../') ||
        resolved === '/' ||
        resolved === dir ||
        dir.startsWith(`${resolved}/`) ||
        resolved.startsWith(`${dir}/`)
      ) {
        if (!reaches.includes(pattern)) reaches.push(pattern);
      }
    }
  }
  return reaches;
}

interface ScanState {
  namesPinnedPath: NamesPinnedPath;
  namedPaths: Set<string>;
  walk: BashPinnedReach['walk'];
  initialGrep: ScriptCommand | undefined;
}

// Recursive flags do not turn existing regular-file operands into directories.
// Unknown paths and symlinks remain conservative; canonical sensitive targets
// are still pinned even if the command names a harmless-looking parent alias.
function searchDirectories(
  walk: Walk,
  command: ScriptCommand,
  state: ScanState,
): Walk | null {
  if (walk.roots.length === 0) return walk;
  const roots = walk.roots.filter((root) => {
    const resolved = resolvePath(root, command.cwd);
    if (resolved === null || GLOB_CHAR_RE.test(resolved)) return true;
    const absolute = path.resolve(WORKSPACE_ROOT, resolved);
    try {
      const canonical = fs.realpathSync(absolute);
      if (state.namesPinnedPath(canonical)) state.namedPaths.add(canonical);
      return !fs.lstatSync(absolute).isFile();
    } catch {
      return true;
    }
  });
  return roots.length ? { ...walk, roots } : null;
}

function scanScript(
  state: ScanState,
  commands: ScriptCommand[],
  depth: number,
): void {
  // The file list flowing through the current pipe, for xargs.
  let listing: Walk | null = null;

  for (const command of commands) {
    const { words, start, program, args, piped, pipesOut, cwd } = command;
    const scan = scanProgram(program, args, pipesOut);
    const nonPath = new Set(scan.nonPathArgs.map((index) => index + start + 1));

    const readOnly = isReadOnlyCommand(words);
    for (let index = 0; index < words.length; index += 1) {
      if (nonPath.has(index) || isExclusionValue(words, index)) continue;
      for (const candidate of candidatePaths(words[index])) {
        for (const match of pinnedMatches(
          candidate,
          cwd,
          state.namesPinnedPath,
          readOnly,
        )) {
          state.namedPaths.add(match);
        }
      }
    }

    // A name-only program still writes through its redirects.
    for (const target of NAME_ONLY_PROGRAMS.has(program)
      ? redirectTargets(words)
      : commandWriteTargets(words)) {
      for (const match of pinnedMatches(
        target,
        cwd,
        state.namesPinnedPath,
        false,
      )) {
        state.namedPaths.add(match);
      }
    }

    if (!piped) listing = null;
    const fileOnly =
      scan.walk !== null &&
      hasLiteralGrepFileOperands(command) &&
      scan.walk.roots.every((root) =>
        grepOperandIsFileOnly(root, state.namesPinnedPath),
      );
    const reached =
      program === 'xargs'
        ? listing
        : fileOnly && command === state.initialGrep
          ? null
          : scan.walk && ['grep', 'egrep', 'fgrep', 'rg'].includes(program)
            ? searchDirectories(scan.walk, command, state)
            : scan.walk;
    if ((!state.walk || state.walk.fileSearchRetry) && scan.reads && reached) {
      const reaches = walkReaches(reached, cwd);
      if (reaches.length > 0) {
        const fileSearchRetry =
          depth === 0 &&
          !piped &&
          ((fileOnly && command !== commands[0]) ||
            isGrepPackageDirectorySearch(command, state.namesPinnedPath));
        state.walk = { program, reaches, fileSearchRetry };
      }
    }
    if (scan.walk) listing = scan.walk;
    else if (program === 'xargs') listing = null;

    const nested =
      depth < MAX_NESTED_SCRIPT_DEPTH ? nestedScript(program, args) : null;
    if (nested) scanScript(state, scriptCommands(nested, cwd), depth + 1);
  }
}

export function findBashPinnedReach(
  commands: ScriptCommand[],
  script: string,
  namesPinnedPath: NamesPinnedPath,
): BashPinnedReach {
  const state: ScanState = {
    namesPinnedPath,
    namedPaths: new Set(),
    walk: null,
    initialGrep: initialGrepFileSearch(script, commands),
  };
  scanScript(state, commands, 0);
  return { namedPaths: [...state.namedPaths], walk: state.walk };
}
