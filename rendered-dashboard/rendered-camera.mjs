import { constants } from 'node:fs';
import { lstat, realpath, open } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

const MAX_JPEG = 256 * 1024;
const MAX_ENVELOPE = Math.ceil(MAX_JPEG * 4 / 3) + 1024;
const MAX_AGE_MS = 11_000;
const MAX_HEARTBEAT_AGE_MS = 7_000;

export function decodeCameraEnvelope(text, now) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_ENVELOPE) return null;
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || value.inWorld !== true || !Number.isSafeInteger(value.sampledAt) || !Number.isSafeInteger(value.heartbeatAt) ||
      now - value.sampledAt < 0 || now - value.sampledAt > MAX_AGE_MS ||
      now - value.heartbeatAt < 0 || now - value.heartbeatAt > MAX_HEARTBEAT_AGE_MS ||
      value.sampledAt < value.heartbeatAt || value.sampledAt - value.heartbeatAt > MAX_HEARTBEAT_AGE_MS ||
      typeof value.jpeg !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.jpeg)) return null;
  const bytes = Buffer.from(value.jpeg, 'base64');
  if (bytes.length < 5 || bytes.length > MAX_JPEG || bytes.toString('base64') !== value.jpeg ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  const balance=typeof value.sidebarBalance==='string' && value.sidebarBalance.length<=28 && /^\$(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?[KMBT]?$/.test(value.sidebarBalance)?value.sidebarBalance:null;
  return { bytes, sampledAt: value.sampledAt, balance };
}

export async function readOwnerCamera(dir, now = Date.now()) {
  if (typeof dir !== 'string' || !isAbsolute(dir) || normalize(dir) !== dir) return null;
  let file;
  try {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) || await realpath(dir) !== dir) return null;
    file = await open(join(dir, 'latest.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const status = await file.stat();
    if (!status.isFile() || status.uid !== info.uid || (status.mode & 0o077) || status.size > MAX_ENVELOPE) return null;
    const data = Buffer.alloc(status.size);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== data.length || (await file.stat()).size !== status.size) return null;
    return decodeCameraEnvelope(data.toString('utf8'), now);
  } catch { return null; }
  finally { if (file) await file.close().catch(() => {}); }
}
