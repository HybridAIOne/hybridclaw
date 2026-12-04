---
title: Cryptographic Inventory
---

# Cryptographic Inventory

This inventory records the cryptography HybridClaw selects and the interfaces
where a deployment or external provider chooses it. For each installation,
record the active key or certificate identifier, its custodian, where it is
stored, covered data, renewal or revocation mechanism, and any allowed classical
fallback. Keep secret values, private keys, and recovery material out of the
inventory.

## Application and protocol inventory

| Boundary | Algorithm or source | Material and lifecycle | Permitted purpose |
| --- | --- | --- | --- |
| Browser and external client → gateway | Deployment TLS termination or SSH tunnel | The deployment operator owns the ingress certificate and upstream transport. Rotate at the terminator and track each network hop. | Confidentiality and peer authentication in transit. |
| Gateway and worker → providers, connectors and A2A peers | Node TLS or the transport/runtime supplied by the connector | Platform trust store, operator-managed private CA or pinned certificate. External providers manage their server certificates. | Outbound service authentication and confidentiality. Review proxies and connectors independently. |
| Gateway ↔ A2A peer, message confidentiality | X25519, `ECDH-ES`, `A256GCM` compact JWE | Gateway-managed static recipient key. Pairing pins the peer fingerprint. After compromise, rotate the key and re-pair. | End-to-end encryption of A2A message envelopes. |
| Gateway ↔ A2A peer, identity and delegation | Separate Ed25519 keys, `EdDSA` delegation JWTs, SHA-256 fingerprints | A2A operator owns instance identity and delegation key material. Peers pin identity and may revoke trust. Delegation has separate expiration and revocation. | Peer identity and narrowly scoped delegation. |
| A2A webhook authentication | HMAC-SHA-256 | Peer-configured shared secret. Rotate with the peer operator and restrict it to the paired webhook. | Webhook request authentication. |
| Console and device enrollment | HMAC-SHA-256 for hosted credentials, with a separate random process key for local web sessions | Hosted shared secret is supplied by the operator or launch issuer. Local web-session keys live in gateway process memory. Rotate hosted secret material with the issuer. | Signed hosted and local sessions and device handoff credentials. |
| API bearer and derived runtime tokens | Random API token secrets with scrypt verifiers. HMAC-SHA-256 derives scoped runtime tokens. | Gateway stores verifier records and scope metadata. Revoke issued tokens on the gateway, and rotate the master token through operator configuration. | API access, with separate grants for workers and scoped clients. |
| Gateway → worker IPC | HMAC-SHA-256 under a random 256-bit per-worker key | Gateway creates a new key at worker start and sends it via stdin. The key expires with the worker. | Authenticate gateway input and controller receipts. |
| Stored runtime secrets | AES-256-GCM, with scrypt for passphrase-derived master keys | The operator can supply a random key through an environment variable or mounted secret. The local fallback stores a generated key under the runtime home. Keep the key and backup copies under separate access controls in managed deployments. | Authenticated encryption of runtime credential entries. |
| Audit records | SHA-256 local hash chain | No signing key. Retain the chain with the audit files, and control access to log exports and their retention separately. | Detect broken chain integrity on verification. |
| Google service accounts and optional Vonage integration | RSA-SHA-256 (`RS256`) | Operator-provisioned keys in the provider and runtime credential stores. Rotate in collaboration with the provider. | Sign provider-specific assertions. |
| Browser push | VAPID signing and Web Push encryption through the `web-push` library | HybridClaw provisions a VAPID key pair in runtime secrets. Rotate with a subscription re-enrollment plan. | Authorize push delivery and encrypt notification payloads. |
| OAuth/OIDC, channel and plugin dependencies, SSH, package and desktop signing | Protocol and implementation owned by the relevant provider, client, or release pipeline | Record active public-key algorithms, owners, issuance and rotation procedures in the deployment or release inventory. | Provider-specific identity, transport, or artifact integrity. |

Implementation references include [A2A encryption](../../../src/a2a/e2ee.ts),
[A2A identity](../../../src/a2a/trust-ledger.ts),
[delegation tokens](../../../src/a2a/delegation-token.ts),
[session credentials](../../../src/gateway/auth-token.ts),
[API tokens](../../../src/security/api-tokens.ts),
[worker authentication](../../../packages/shared/src/ipc-input-auth.ts),
[runtime secrets](../../../src/security/runtime-secrets.ts), and
[audit records](../../../src/audit/audit-trail.ts).

## Inventory upkeep

- Maintainers update this inventory in changes that add or replace a primitive,
  key store, protocol, trust root, or public-key dependency. Expand the deployment
  inventory before enabling a new edge, transport, or optional integration.
- Operators track active versions, expiration and rollover dates, data sensitivity
  and confidentiality lifetime, which peers share each trust relationship, and
  where recovery material can be found. Review the inventory after upgrades,
  exposure changes, key rotation, or incidents.
- Review key custody separately from algorithm strength. Include SQLite, WAL,
  transcripts, exported logs, and backups in the deployment protection inventory.
  Encryption of the runtime credential store covers its credential entries.

## Migration priorities

1. Prioritize key establishment where retained traffic could remain sensitive.
   Verify the negotiated TLS group for browser ingress, every network hop behind
   the edge, federated peers, and sensitive provider connections.
2. Define a per-connection policy for hybrid TLS availability and classical
   fallback. Validate the policy with the deployed peer and monitor changes to
   TLS termination, trust stores, and runtime versions.
3. Version A2A peer trust, key establishment, and signatures. Keep encryption
   and signing key lifecycles independent. Require a reviewed interoperable
   profile and explicit downgrade policy before advertising PQC capability.
4. Identify upgrade dates with identity, push, SSH, connector and release-signing
   providers. Prioritize long-lived verification keys and automate key rollover
   where the ecosystem supports it.
5. Track production verification per deployment. Node support, a configured
   allowlist, and a captured negotiated group are distinct pieces of evidence.

See the [HybridClaw threat model](../../../SECURITY.md),
[NIST IR 8547](https://www.nist.gov/publications/transition-post-quantum-cryptography-standards),
[NIST FIPS 203, 204, and 205](https://csrc.nist.gov/News/2024/postquantum-cryptography-fips-approved/),
and [IETF RFC 10024](https://datatracker.ietf.org/doc/html/rfc10024).
