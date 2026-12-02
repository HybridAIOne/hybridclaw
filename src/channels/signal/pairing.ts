import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import qrcode from 'qrcode-terminal';
import { renderQrSvg } from '../../gateway/qr-svg.js';
import {
  getSignalPairingState,
  type SignalPairingState,
  setSignalPairingComplete,
  setSignalPairingError,
  setSignalPairingQr,
  setSignalPairingStarting,
} from './pairing-state.js';

const DEFAULT_SIGNAL_CLI_PATH = 'signal-cli';
const DEFAULT_SIGNAL_LINK_DEVICE_NAME = 'HybridClaw';
const SIGNAL_LINK_TIMEOUT_MS = 180_000;
const SIGNAL_LINK_URI_RE = /sgnl:\/\/linkdevice\?[^\s"'<>]+/i;
const SIGNAL_LINK_URI_GLOBAL_RE = /sgnl:\/\/linkdevice\?[^\s"'<>]+/gi;
const OUTPUT_LIMIT = 8_000;

// One `signal-cli link` run. Its child's handlers write pairing state only
// while it is still the active flow, so a killed or replaced child that
// closes late cannot overwrite a newer flow's QR or status.
interface SignalLinkFlow {
  child: ChildProcess;
  output: string;
  timeout: NodeJS.Timeout | null;
}

let activeFlow: SignalLinkFlow | null = null;

function normalizeSignalCliPath(value: unknown): string {
  const normalized = String(value || '').trim();
  if (!normalized) return DEFAULT_SIGNAL_CLI_PATH;
  if (normalized.includes('\0')) {
    throw new Error('Invalid signal-cli path.');
  }
  return normalized;
}

function normalizeDeviceName(value: unknown): string {
  const normalized = String(value || '').trim();
  if (!normalized) return DEFAULT_SIGNAL_LINK_DEVICE_NAME;
  if (normalized.includes('\0')) {
    throw new Error('Invalid Signal device name.');
  }
  return normalized.slice(0, 80);
}

function renderPairingQrText(uri: string): string {
  let pairingQrText = '';
  qrcode.generate(uri, { small: true }, (rendered) => {
    pairingQrText = rendered.trimEnd();
  });
  return pairingQrText;
}

function appendOutput(flow: SignalLinkFlow, chunk: Buffer | string): void {
  if (activeFlow !== flow) return;
  flow.output = `${flow.output}${String(chunk)}`.slice(-OUTPUT_LIMIT);
  const match = SIGNAL_LINK_URI_RE.exec(flow.output);
  if (!match) return;

  const pairingUri = match[0];
  setSignalPairingQr({
    pairingUri,
    pairingQrText: renderPairingQrText(pairingUri),
    pairingQrSvg: renderQrSvg(pairingUri, 'Signal linked-device QR'),
  });
}

function redactPairingUris(value: string): string {
  return value.replace(
    SIGNAL_LINK_URI_GLOBAL_RE,
    '[Signal linked-device URI redacted]',
  );
}

/** Ends `flow` if it is still active; returns whether it was. */
function endFlow(flow: SignalLinkFlow): boolean {
  if (activeFlow !== flow) return false;
  activeFlow = null;
  if (flow.timeout) clearTimeout(flow.timeout);
  return true;
}

export function getSignalLinkState(): SignalPairingState {
  return getSignalPairingState();
}

export interface SignalCliAvailability {
  available: boolean;
  path: string;
  version: string | null;
  error: string | null;
}

export function getSignalCliAvailability(
  cliPath?: string,
): SignalCliAvailability {
  const resolvedPath = normalizeSignalCliPath(cliPath);
  const result = spawnSync(resolvedPath, ['--version'], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (result.error) {
    return {
      available: false,
      path: resolvedPath,
      version: null,
      error: result.error.message,
    };
  }
  if (result.status !== 0) {
    return {
      available: false,
      path: resolvedPath,
      version: null,
      error: output || `signal-cli exited with code ${result.status}`,
    };
  }
  return {
    available: true,
    path: resolvedPath,
    version: output || null,
    error: null,
  };
}

export function startSignalLink(params?: {
  cliPath?: string;
  deviceName?: string;
}): SignalPairingState {
  if (activeFlow) {
    return getSignalPairingState();
  }

  const cliPath = normalizeSignalCliPath(params?.cliPath);
  const availability = getSignalCliAvailability(cliPath);
  if (!availability.available) {
    throw new Error(availability.error || 'signal-cli is not available.');
  }

  const deviceName = normalizeDeviceName(params?.deviceName);
  setSignalPairingStarting();

  const child = spawn(cliPath, ['link', '-n', deviceName], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const flow: SignalLinkFlow = { child, output: '', timeout: null };
  activeFlow = flow;

  child.stdout?.on('data', (chunk) => appendOutput(flow, chunk));
  child.stderr?.on('data', (chunk) => appendOutput(flow, chunk));
  child.on('error', (error) => {
    if (!endFlow(flow)) return;
    setSignalPairingError(error.message);
  });
  child.on('close', (code) => {
    if (!endFlow(flow)) return;
    if (code === 0) {
      setSignalPairingComplete();
      return;
    }
    setSignalPairingError(
      redactPairingUris(flow.output).trim() ||
        `signal-cli link exited with code ${code ?? 'unknown'}.`,
    );
  });

  flow.timeout = setTimeout(() => {
    if (!endFlow(flow)) return;
    child.kill('SIGTERM');
    setSignalPairingError('Signal linked-device QR expired. Start a new link.');
  }, SIGNAL_LINK_TIMEOUT_MS);
  flow.timeout.unref();

  return getSignalPairingState();
}
