import { BlockList, isIP } from 'node:net';

const DEFAULT_PORT = 25565;
const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4');

// Screens typed addresses only. It does not constrain what a public hostname
// later resolves to (DNS, Minecraft SRV, server transfer).
// This release supports the launcher's existing hostname and IPv4 address forms.
export function parsePublicServerAddress(value) {
  if (typeof value !== 'string' || value.length > 260 || /[^\x20-\x7e]/.test(value)) return null;
  const input = value.trim().toLowerCase();
  const match = /^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(input);
  if (!match) return null;
  const [, host, portText] = match;
  const port = portText === undefined ? DEFAULT_PORT : Number(portText);
  if (port < 1 || port > 65535 || host.length > 253) return null;
  const ip = isIP(host) === 4;
  if (ip ? blocked.check(host, 'ipv4') : (
    !host.includes('.') || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    !/^[a-z]/.test(host.split('.').at(-1)) ||
    /(?:^|\.)(?:localhost|local|lan|internal|intranet|test|example|invalid|onion|home\.arpa)$/.test(host)
  )) return null;
  return { host, port, address: `${host}:${port}` };
}
