import { isIP } from 'node:net';

const MODES = new Set(['socks5', 'http']);

function validHost(host) {
  if (typeof host !== 'string' || !host || host.length > 253 || /[\s\0/]/.test(host)) return false;
  if (isIP(host)) return true;
  return /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(host);
}

export function validateProxy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!MODES.has(value.mode)) return null;
  if (!validHost(value.host)) return null;
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) return null;
  for (const key of ['username', 'password']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || Buffer.byteLength(value[key]) > 255)) return null;
  }
  return {
    mode: value.mode, host: value.host, port: value.port,
    ...(value.username ? { username: value.username } : {}),
    ...(value.password ? { password: value.password } : {}),
  };
}

export function parseProxyUrl(raw) {
  if (typeof raw !== 'string') throw new Error('Enter a proxy URL.');
  const text = raw.trim();
  if (!text) return null;
  if (text.length > 512 || /[\0\r\n]/.test(text)) throw new Error('Proxy URL is too long or contains invalid characters.');
  let url;
  try { url = new URL(text); } catch { throw new Error('Use a proxy URL like socks5://host:port or http://host:port.'); }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  const protocol = scheme === 'socks5h' ? 'socks5' : scheme;
  if (!MODES.has(protocol)) throw new Error('Proxy must use socks5://, socks5h:// or http://.');
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) throw new Error('Proxy URL must not include a path, query or fragment.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!validHost(host)) throw new Error('Proxy host is not valid.');
  if (!url.port) throw new Error('Proxy port is required.');
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Proxy port is not valid.');
  let username = '';
  let password = '';
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch { throw new Error('Proxy credentials are not valid URL encoding.'); }
  if (Buffer.byteLength(username) > 255 || Buffer.byteLength(password) > 255) throw new Error('Proxy username and password must each be 255 bytes or less.');
  return validateProxy({ mode: protocol, host, port, username, password });
}

function displayHost(host) {
  return host.includes(':') ? `[${host}]` : host;
}

export function proxyLabel(proxy) {
  if (!proxy) return 'Direct';
  const auth = proxy.username ? `${proxy.username}${proxy.password ? ':***' : ''}@` : '';
  return `${proxy.mode}://${auth}${displayHost(proxy.host)}:${proxy.port}`;
}

export function proxyView(proxy, { includePassword = false } = {}) {
  if (!proxy) return null;
  return {
    mode: proxy.mode, host: proxy.host, port: proxy.port,
    username: proxy.username ?? '', hasPassword: Boolean(proxy.password),
    ...(includePassword && proxy.password ? { password: proxy.password } : {}),
    label: proxyLabel(proxy),
  };
}
