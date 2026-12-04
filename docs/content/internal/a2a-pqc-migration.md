---
title: A2A Post-Quantum Migration
---

# A2A Post-Quantum Migration

## Scope

The existing A2A envelope encrypts to a long-lived X25519 recipient key using
compact JWE (`ECDH-ES`, `A256GCM`). Peer identity and delegation use separate
Ed25519 keys. A future quantum-capable adversary could recover the content of
captured classical envelopes and forge classical public-key signatures. A
hybrid TLS connection can protect an individual transport hop. A2A encryption
also needs an independent upgrade for confidentiality across TLS termination
and other intermediaries.

## Protocol decisions

- Use a new versioned A2A protection profile with a separate recipient key and
  explicit suite identifier. Evaluate the IETF JOSE HPKE PQ/T profile for
  hybrid ML-KEM and X25519 once it has stable wire identifiers and a maintained
  compatible implementation. Keep the existing authenticated routing metadata
  and delegation digest checks in the new profile's contract.
- Evaluate ML-DSA signing under RFC 9964 for peer identity and delegation. Keep
  the signing keys separate. Require both the old trust relationship and an
  independent peer fingerprint confirmation when enrolling or rotating new
  identity keys. Include the instance, profile, and key use in the authenticated
  trust record.
- Persist each peer's enrolled profiles, pins, and minimum acceptable profile in
  the trust record. Carry the selected profile in authenticated wire metadata.
  Reject unknown profiles, absent required keys, changed pins and downgrade
  attempts. Leave delivery pending for an approved new pairing or operator
  intervention when an eligible profile is unavailable.
- Define how the profile handles recovery, revocation and key retirement.
  Retire obsolete keys after transition and remove revoked keys from active
  verification immediately. Separate the retention of encrypted deliveries
  from the retention of keys and decrypted inbox copies.

The JOSE HPKE PQ/T algorithm-registration document is an Internet-Draft as of
4 December 2026. Node 22.23.4 supports hybrid TLS, while its `node:crypto`
public-key API does not expose ML-KEM or ML-DSA key generation. Production
implementation requires a reviewed JOSE implementation or runtime that supports
the selected wire format and can pass cross-implementation interoperability
checks.

## Rollout and acceptance

1. Record the data classes that require post-quantum confidentiality and the
   confidentiality lifetime of A2A messages. Record all active peers and verify
   which peer owners can coordinate enrollment and rotation.
2. Test the candidate profile using published vectors and at least two
   implementations. Cover authenticated routing fields, precise encoding,
   malformed ciphertext or keys, signature verification, trust persistence,
   message size and latency, revocation, and failure during rollover.
3. Pilot the new profile with independently verified peers. A peer can continue
   to use its explicitly allowed classical profile until enrollment succeeds.
   After raising a peer's minimum profile, old envelopes and unsigned changes
   to capability advertisements must be rejected.
4. Raise the default after supported peers and recovery procedures have been
   validated. Classify already captured classical envelopes as subject to the
   original risk. Receiving gateways still need access and retention controls
   for decrypted inbox and session data.

## References

- [HybridClaw A2A security boundary](../../../SECURITY.md#42-a2a-end-to-end-transport-encryption)
- [NIST IR 8547](https://www.nist.gov/publications/transition-post-quantum-cryptography-standards)
- [RFC 9964, ML-DSA for JOSE and COSE](https://www.rfc-editor.org/rfc/rfc9964.html)
- [IETF JOSE HPKE PQ/T algorithm registrations](https://datatracker.ietf.org/doc/draft-ietf-jose-hpke-pq-pqt/)
