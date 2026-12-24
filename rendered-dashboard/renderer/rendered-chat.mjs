import { createConnection } from 'node:net';
import { lstat, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function talkToChat(path, request) {
  try {
    const parent = await lstat(dirname(path));
    const socket = await lstat(path);
    if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077) ||
        await realpath(dirname(path)) !== dirname(path) || !socket.isSocket() ||
        socket.uid !== process.getuid() || (socket.mode & 0o077)) return null;
  } catch { return null; }
  return new Promise((resolve, reject) => {
    const connection = createConnection({ path });
    const chunks = [];
    let size = 0;
    const fail = error => { reject(error); connection.destroy(); };
    const timeout = setTimeout(() => fail(new Error('Chat status uncertain.')), 1800);
    connection.on('close', () => { clearTimeout(timeout); if (!connection.readableEnded) reject(new Error('Chat status uncertain.')); });
    connection.once('error', fail);
    connection.once('connect', () => connection.end(JSON.stringify(request)));
    connection.on('data', chunk => {
      size += chunk.length;
      if (size > 73000) return fail(new Error('Chat reply too large.'));
      chunks.push(chunk);
    });
    connection.once('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { fail(new Error('Chat status uncertain.')); }
    });
  });
}
