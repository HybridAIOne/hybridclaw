---
title: Verify Hybrid TLS
---

# Verify Hybrid TLS

For HTTPS services that carry long-lived sensitive data, verify post-quantum
key agreement on each network hop. Hybrid TLS combines elliptic-curve key
agreement with ML-KEM at the TLS layer. Certificate authentication and the
A2A message envelope have independent cryptographic lifecycles.

## Run the probe

From the repository, use Node 22.23.4 or newer in the supported Node line.
Run the probe from the network and trust environment of the actual client.

```bash
node scripts/verify-hybrid-tls.mjs https://gateway.example.com
```

The probe offers only `X25519MLKEM768` and requires TLS 1.3 and normal
certificate verification. A successful handshake demonstrates that the
endpoint accepts this group with the selected client and trust store. The
probe exchanges TLS handshake messages only. For a private issuing CA, set
`NODE_EXTRA_CA_CERTS` to the approved CA file before starting Node.

The output identifies the tested origin, TLS version, group, and certificate
verification result. A failed handshake exits nonzero. Use the certificate
error, timeout or protocol error plus edge logs to identify which policy or
network condition caused the failure.

## Check the deployment

| Connection | Where to test |
| --- | --- |
| Browser → public edge | Run the probe against the public origin and verify the negotiated group in edge telemetry for supported browsers. |
| Edge → gateway on a different host | Probe the authenticated TLS origin from the edge network. If the origin is a loopback listener on the edge host, record that local transport boundary. |
| Gateway → federated A2A peer, model provider or connector | Probe from the gateway environment. Repeat inside the worker for worker-owned connections. Record any proxy or connector-specific TLS termination separately. |

A successful probe verifies support for the selected group. Verify the group
negotiated by real clients in staging using edge or peer telemetry, especially
when clients or intermediaries can fall back. If a data class requires hybrid
key agreement, restrict the allowed groups at the component that terminates
that hop and verify that permitted clients can connect. Keep the results with
the deployment's cryptographic inventory and repeat after TLS policy or
runtime changes.

See [IETF RFC 10024](https://datatracker.ietf.org/doc/html/rfc10024) and
[Remote Access](./remote-access.md).
