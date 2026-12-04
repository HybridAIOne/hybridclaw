import { once } from 'node:events';
import { isIP } from 'node:net';
import { connect } from 'node:tls';

const GROUP = 'X25519MLKEM768';
const TIMEOUT_MS = 10_000;

async function verify(endpoint) {
  const host = endpoint.hostname.replace(/^\[|\]$/g, '');
  const socket = connect({
    host,
    port: endpoint.port ? Number(endpoint.port) : 443,
    servername: isIP(host) ? undefined : host,
    minVersion: 'TLSv1.3',
    ecdhCurve: GROUP,
    rejectUnauthorized: true,
  });
  socket.setTimeout(TIMEOUT_MS, () => {
    socket.destroy(new Error('TLS handshake timed out'));
  });
  try {
    await once(socket, 'secureConnect');
    console.log(
      JSON.stringify({
        endpoint: endpoint.origin,
        protocol: socket.getProtocol(),
        group: GROUP,
        certificateVerified: socket.authorized,
      }),
    );
  } finally {
    socket.destroy();
  }
}

const url = URL.canParse(process.argv[2]) ? new URL(process.argv[2]) : null;
if (
  process.argv.length !== 3 ||
  url?.protocol !== 'https:' ||
  url.username ||
  url.password ||
  url.pathname !== '/' ||
  url.search ||
  url.hash
) {
  console.error(
    'Usage: node scripts/verify-hybrid-tls.mjs https://host[:port]',
  );
  process.exitCode = 2;
} else {
  try {
    await verify(url);
  } catch (error) {
    console.error(
      `Hybrid TLS verification failed for ${url.origin}: ${error.message}`,
    );
    process.exitCode = 1;
  }
}
