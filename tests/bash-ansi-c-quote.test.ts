import { expect, test } from 'vitest';
import { readAnsiCQuoted } from '../container/src/bash-ansi-c-quote.js';
import { scriptCommands } from '../container/src/bash-commands.js';

test.each([
  { quoted: ".env'", value: '.env' },
  { quoted: "\\x2eenv'", value: '.env' },
  { quoted: "\\56env'", value: '.env' },
  { quoted: "\\u002eenv'", value: '.env' },
  { quoted: "\\U0000002eenv'", value: '.env' },
  { quoted: "it\\'s'", value: "it's" },
  { quoted: "a\\tb\\n'", value: 'a\tb\n' },
  { quoted: "\\cA\\c?'", value: '\x01\x7f' },
  { quoted: "\\q\\x'", value: '\\q\\x' },
  { quoted: "\\x2'", value: '\x02' },
  { quoted: ".env\\0abc'", value: '.env' },
  { quoted: '.env', value: '.env' },
])('$\'$quoted is $value', ({ quoted, value }) => {
  expect(readAnsiCQuoted(quoted, 0)).toEqual({
    value,
    end: quoted.endsWith("'") ? quoted.length - 1 : quoted.length,
  });
});

test.each([
  { script: "cat $'.env'", words: [['cat', '.env']] },
  { script: "cat ~/$'.ssh/id_rsa'", words: [['cat', '~/.ssh/id_rsa']] },
  { script: 'cat $".env"', words: [['cat', '.env']] },
  { script: "cat $'.e'nv", words: [['cat', '.env']] },
  { script: 'echo "$\'x\'"', words: [['echo', "$'x'"]] },
  // An escaped quote stays inside the word, so the next command is seen.
  {
    script: "echo $'a\\'b'; rm -rf data",
    words: [
      ['echo', "a'b"],
      ['rm', '-rf', 'data'],
    ],
  },
])('lexes $script like bash', ({ script, words }) => {
  expect(scriptCommands(script).map((command) => command.words)).toEqual(
    words,
  );
});
