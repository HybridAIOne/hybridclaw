import { spawn } from 'node:child_process';

const models = '/opt/meeting-toolkit/models';
const worker = {
  uid: 10001,
  gid: 10001,
  env: {
    HOME: '/home/meeting',
    PATH: process.env.PATH,
    MEETING_CAPTURE_RUNNER: '/usr/local/bin/run-meeting-poc',
    MEETING_WHISPER_MODEL: `${models}/ggml-tiny.bin`,
    MEETING_SCRATCH: '/tmp',
    ...(process.env.MEETING_CHROMIUM_PROFILE && {
      MEETING_CHROMIUM_PROFILE: process.env.MEETING_CHROMIUM_PROFILE,
    }),
  },
};

const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 5000).unref();
}

function start(command, args, options) {
  const child = spawn(command, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
    ...options,
  });
  children.push(child);
  child.once('error', (error) => {
    console.error(`Could not start ${command}: ${error.message}`);
    stop(1);
  });
  child.once('exit', (code) => stop(code ?? 1));
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));

start(
  '/usr/local/bin/llama-server',
  [
    '--model',
    `${models}/Qwen3.5-4B-Q4_K_M.gguf`,
    '--host',
    '127.0.0.1',
    '--port',
    '8080',
    '--ctx-size',
    '16384',
    '--parallel',
    '1',
    '--threads',
    '2',
    '--threads-batch',
    '2',
    '--reasoning',
    'on',
    '--reasoning-budget',
    '640',
    '--no-context-shift',
    '--no-webui',
    '--offline',
    '--log-disable',
  ],
  worker,
);
start('/usr/local/bin/meeting-toolkit', ['serve'], worker);
const noProxy = [process.env.NO_PROXY ?? process.env.no_proxy, '127.0.0.1']
  .filter(Boolean)
  .join(',');
start(
  process.execPath,
  ['/app/dist/cli.js', 'gateway', 'start', '--foreground'],
  {
    env: { ...process.env, NO_PROXY: noProxy, no_proxy: noProxy },
  },
);
