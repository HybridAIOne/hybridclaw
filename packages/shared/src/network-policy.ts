/**
 * Network policy: the `network` section of `policy.yaml`, read by both the
 * gateway and the container. A rule it cannot read is enforced as deny, never
 * dropped, while normalizeNetworkRule still rejects it so editors refuse the
 * file. It never throws on a bad rule: the container would fall back to the
 * built-in policy. Actions are allow and deny only; NOT the secret or skill
 * policy, which also accept `block`.
 */
import net from 'node:net';
import {
  evaluatePolicyRules,
  type PolicyPredicateRegistry,
  type PolicyRule,
} from './policy-engine.ts';
import { globToRegExp, hasGlobWildcard } from './policy-glob.ts';
import { asRecord } from './primitive-values.ts';

export type NetworkPolicyAction = 'allow' | 'deny';

export interface NetworkRule {
  action: NetworkPolicyAction;
  host: string;
  port: number | '*';
  methods: string[];
  paths: string[];
  agent: string;
  comment?: string;
}

export interface NetworkPolicyState {
  defaultAction: NetworkPolicyAction;
  rules: NetworkRule[];
  presets: string[];
}

export interface NetworkPolicyAccessInput {
  host: string;
  port: number;
  method: string;
  path: string;
  agentId?: string;
}

export interface NetworkPolicyAccessEvaluation {
  decision: NetworkPolicyAction | 'prompt';
  matchedRule?: NetworkRule;
}

interface NetworkPolicyContext {
  host: string;
  port: number;
  method: string;
  path: string;
  agent: string;
}

type RawNetworkRule = Record<string, unknown> | null | undefined;

export const DEFAULT_NETWORK_DEFAULT: NetworkPolicyAction = 'deny';

export const DEFAULT_NETWORK_RULES: NetworkRule[] = [
  {
    action: 'allow',
    host: 'hybridaione.github.io',
    port: 443,
    methods: ['*'],
    paths: ['/hybridclaw/**'],
    agent: '*',
  },
];

const IPV4_HOST_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
// IPv4-mapped (`::ffff:`) and NAT64 well-known (`64:ff9b::`) addresses dial the
// embedded IPv4 host; URL.hostname serializes them as two hex groups.
const EMBEDDED_IPV4_RE =
  /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u;
const IPV4_CIDR_RE = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/;
const COMMON_SECOND_LEVEL_TLDS = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'gov',
  'net',
  'org',
]);

// allow and deny only (owner call, 2026-09-27): `block`, a typo, and a missing
// action are unreadable, so readNetworkRule enforces the rule as deny.
function normalizeNetworkAction(raw: unknown): NetworkPolicyAction | null {
  const normalized = String(raw || '')
    .trim()
    .toLowerCase();
  return normalized === 'allow' || normalized === 'deny' ? normalized : null;
}

function normalizeCsvOrList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((entry) => String(entry || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeNetworkMethods(raw: unknown): string[] {
  const normalized = normalizeCsvOrList(raw).map((entry) =>
    entry.toUpperCase(),
  );
  if (normalized.length === 0) return ['*'];
  if (normalized.includes('*')) return ['*'];
  return [...new Set(normalized)];
}

export function normalizeNetworkPathPattern(rawPath: unknown): string {
  const trimmed = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/');
  if (!trimmed) return '/**';
  if (trimmed.startsWith('/')) return trimmed;
  return `/${trimmed.replace(/^\/+/, '')}`;
}

function normalizeNetworkPaths(raw: unknown): string[] {
  const normalized = normalizeCsvOrList(raw).map((entry) =>
    normalizeNetworkPathPattern(entry),
  );
  if (normalized.length === 0) return ['/**'];
  return [...new Set(normalized)];
}

export function normalizeNetworkAgent(raw: unknown): string {
  const normalized = String(raw || '')
    .trim()
    .toLowerCase();
  return normalized || '*';
}

export function normalizeNetworkPort(raw: unknown): number | '*' | null {
  const normalized = String(raw ?? '').trim();
  if (!normalized) return '*';
  if (normalized === '*') return '*';
  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65_535) return null;
  return Math.trunc(parsed);
}

function parseIpv4Address(value: string): number | null {
  if (!IPV4_HOST_RE.test(value)) return null;
  const octets = value.split('.').map((entry) => Number.parseInt(entry, 10));
  if (octets.some((octet) => octet < 0 || octet > 255)) return null;
  return (
    ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0
  );
}

function parseIpv4Cidr(
  value: string,
): { base: number; mask: number; prefixLength: number } | null {
  const match = IPV4_CIDR_RE.exec(value);
  if (!match) return null;
  const base = parseIpv4Address(match[1]);
  if (base == null) return null;
  const prefixLength = Number.parseInt(match[2], 10);
  if (prefixLength < 0 || prefixLength > 32) return null;
  const mask =
    prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return { base: (base & mask) >>> 0, mask, prefixLength };
}

// One spelling per connect target, so a rule matches every URL.hostname that
// dials its host (fail-closed call, 2026-12-04, invariants audit M11): trailing
// dots and whitespace go, IPv6 literals lose brackets and take URL-canonical
// form, and IPv4-mapped or NAT64 addresses become their IPv4 address. Every
// output is a fixed point, which keeps normalizeNetworkRule idempotent.
function canonicalNetworkHost(raw: unknown): string {
  const host = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[.\s]+$/u, '');
  const literal = /^\[(.*)\]$/u.exec(host)?.[1] ?? host;
  const family = net.isIP(literal);
  if (family === 0) return host;
  let canonical: string;
  try {
    canonical = new URL(
      `http://${family === 6 ? `[${literal}]` : literal}/`,
    ).hostname.replace(/^\[(.*)\]$/u, '$1');
  } catch {
    return literal; // zone ids (`fe80::1%lo0`) are not URL hosts
  }
  const embedded = EMBEDDED_IPV4_RE.exec(canonical);
  if (!embedded) return canonical;
  const high = Number.parseInt(embedded[1], 16);
  const low = Number.parseInt(embedded[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

export function normalizeNetworkHostScope(host: unknown): string {
  const normalized = canonicalNetworkHost(host);
  if (!normalized) return 'unknown-host';
  if (parseIpv4Cidr(normalized)) return normalized;
  if (IPV4_HOST_RE.test(normalized)) return normalized;
  if (normalized.includes(':')) return normalized;

  const labels = normalized.split('.').filter(Boolean);
  if (labels.length <= 2) return normalized;

  const secondLevel = labels[labels.length - 2];
  const topLevel = labels[labels.length - 1];
  if (
    topLevel.length === 2 &&
    COMMON_SECOND_LEVEL_TLDS.has(secondLevel) &&
    labels.length >= 3
  ) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}

export function doesNetworkHostPatternExpandToSubdomains(
  host: unknown,
): boolean {
  const normalized = canonicalNetworkHost(host);
  if (!normalized || hasGlobWildcard(normalized)) return false;
  if (parseIpv4Cidr(normalized)) return false;
  if (IPV4_HOST_RE.test(normalized) || normalized.includes(':')) return false;
  const labels = normalized.split('.').filter(Boolean);
  if (labels.length < 2) return false;
  return normalized === normalizeNetworkHostScope(normalized);
}

export function matchesNetworkHostPattern(
  pattern: unknown,
  candidateHost: unknown,
): boolean {
  const normalizedPattern = canonicalNetworkHost(pattern);
  const normalizedCandidate = canonicalNetworkHost(candidateHost);
  if (!normalizedPattern || !normalizedCandidate) return false;
  if (normalizedPattern === normalizedCandidate) return true;
  const cidr = parseIpv4Cidr(normalizedPattern);
  if (cidr) {
    const candidate = parseIpv4Address(normalizedCandidate);
    return candidate != null && (candidate & cidr.mask) >>> 0 === cidr.base;
  }
  if (hasGlobWildcard(normalizedPattern)) {
    return globToRegExp(normalizedPattern, 'host').test(normalizedCandidate);
  }
  if (IPV4_HOST_RE.test(normalizedPattern) || normalizedPattern.includes(':')) {
    return false;
  }
  if (doesNetworkHostPatternExpandToSubdomains(normalizedPattern)) {
    return normalizeNetworkHostScope(normalizedCandidate) === normalizedPattern;
  }
  return false;
}

export function matchesNetworkMethodPattern(
  allowedMethods: string[],
  candidateMethod: unknown,
): boolean {
  if (allowedMethods.includes('*')) return true;
  const normalizedCandidate =
    String(candidateMethod || '')
      .trim()
      .toUpperCase() || 'GET';
  return allowedMethods.includes(normalizedCandidate);
}

export function matchesNetworkPathPatterns(
  allowedPaths: string[],
  candidatePath: unknown,
): boolean {
  const normalizedCandidate = normalizeNetworkPathPattern(candidatePath || '/');
  return allowedPaths.some((pattern) =>
    globToRegExp(normalizeNetworkPathPattern(pattern), 'path').test(
      normalizedCandidate,
    ),
  );
}

export function matchesNetworkAgentPattern(
  ruleAgent: string,
  candidateAgent: unknown,
): boolean {
  if (ruleAgent === '*') return true;
  return ruleAgent === normalizeNetworkAgent(candidateAgent);
}

export function normalizeNetworkRule(raw: unknown): NetworkRule | null {
  const action = normalizeNetworkAction((raw as RawNetworkRule)?.action);
  const host = canonicalNetworkHost((raw as RawNetworkRule)?.host);
  const port = normalizeNetworkPort((raw as RawNetworkRule)?.port);
  if (!action || !host || port == null) return null;
  const comment = String((raw as RawNetworkRule)?.comment || '').trim();
  return {
    action,
    host,
    port,
    methods: normalizeNetworkMethods((raw as RawNetworkRule)?.methods),
    paths: normalizeNetworkPaths((raw as RawNetworkRule)?.paths),
    agent: normalizeNetworkAgent((raw as RawNetworkRule)?.agent),
    ...(comment ? { comment } : {}),
  };
}

// A rule normalizeNetworkRule rejects is enforced as deny over everything it
// names: a missing host covers every host and a bad port every port.
function readNetworkRule(
  raw: Record<string, unknown>,
  index: number,
): NetworkRule {
  return (
    normalizeNetworkRule(raw) ?? {
      action: 'deny',
      host: canonicalNetworkHost(raw.host) || '*',
      port: normalizeNetworkPort(raw.port) ?? '*',
      methods: normalizeNetworkMethods(raw.methods),
      paths: normalizeNetworkPaths(raw.paths),
      agent: normalizeNetworkAgent(raw.agent),
      comment: `Unreadable rule #${index + 1}, enforced as deny`,
    }
  );
}

export function normalizePresetNames(presets: unknown): string[] {
  if (!Array.isArray(presets)) return [];
  return [
    ...new Set(
      presets
        .map((preset) =>
          String(preset || '')
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean),
    ),
  ];
}

export function readNetworkPolicyState(
  document: Record<string, unknown>,
): NetworkPolicyState {
  const network = asRecord(document?.network) ?? {};
  const approval = asRecord(document?.approval) ?? {};
  const rulesDeclared = Array.isArray(network.rules);
  const networkRules = rulesDeclared
    ? (network.rules as unknown[]).map((rule, index) =>
        readNetworkRule(asRecord(rule) ?? {}, index),
      )
    : [];
  const legacyTrustedHosts =
    !rulesDeclared && Array.isArray(approval.trusted_network_hosts)
      ? (approval.trusted_network_hosts
          .map((host) =>
            normalizeNetworkRule({
              action: 'allow',
              host: String(host || ''),
              methods: ['*'],
              paths: ['/**'],
              agent: '*',
            }),
          )
          .filter(Boolean) as NetworkRule[])
      : [];

  return {
    defaultAction:
      String(network.default || '')
        .trim()
        .toLowerCase() === 'allow'
        ? 'allow'
        : DEFAULT_NETWORK_DEFAULT,
    rules:
      networkRules.length > 0 || rulesDeclared
        ? networkRules
        : legacyTrustedHosts.length > 0
          ? legacyTrustedHosts
          : DEFAULT_NETWORK_RULES.map((rule) => ({
              ...rule,
              methods: [...rule.methods],
              paths: [...rule.paths],
            })),
    presets: normalizePresetNames(network.presets),
  };
}

const NETWORK_PREDICATES: PolicyPredicateRegistry<NetworkPolicyContext> = {
  'network.host': (context, params) =>
    matchesNetworkHostPattern(params.host, context.host),
  'network.port': (context, params) =>
    params.port === '*' || params.port === context.port,
  'network.method': (context, params) =>
    matchesNetworkMethodPattern(
      (params.methods as string[] | undefined) || [],
      context.method,
    ),
  'network.path': (context, params) =>
    matchesNetworkPathPatterns(
      (params.paths as string[] | undefined) || [],
      context.path,
    ),
  'network.agent': (context, params) =>
    matchesNetworkAgentPattern(params.agent as string, context.agent),
};

function toPolicyEngineRule(
  rule: NetworkRule,
): PolicyRule<NetworkPolicyAction> {
  return {
    id: `network:${rule.host}`,
    when: {
      all: [
        { predicate: 'network.host', host: rule.host },
        { predicate: 'network.port', port: rule.port },
        { predicate: 'network.method', methods: rule.methods },
        { predicate: 'network.path', paths: rule.paths },
        { predicate: 'network.agent', agent: rule.agent },
      ],
    },
    action: rule.action,
    metadata: { networkRule: rule },
  };
}

export function evaluateNetworkPolicyAccess(params: {
  rules: NetworkRule[];
  defaultAction: NetworkPolicyAction;
  host: string;
  port: number;
  method: string;
  path: string;
  agentId?: string;
}): NetworkPolicyAccessEvaluation {
  const context = {
    host: canonicalNetworkHost(params.host),
    port: params.port,
    method:
      String(params.method || '')
        .trim()
        .toUpperCase() || 'GET',
    path: params.path || '/',
    agent: normalizeNetworkAgent(params.agentId),
  };
  const defaultDecision = params.defaultAction === 'allow' ? 'allow' : 'prompt';
  const evaluation = evaluatePolicyRules<
    NetworkPolicyContext,
    NetworkPolicyAction | 'prompt'
  >({
    rules: params.rules.map((rule) => toPolicyEngineRule(rule)),
    context,
    predicates: NETWORK_PREDICATES,
    defaultAction: defaultDecision,
  });
  return {
    decision: evaluation.action,
    matchedRule: evaluation.matchedRule?.metadata?.networkRule as
      | NetworkRule
      | undefined,
  };
}
