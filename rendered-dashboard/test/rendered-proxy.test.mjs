import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProxyUrl, proxyLabel, proxyView, validateProxy } from '../renderer/rendered-proxy.mjs';

test('proxy URLs parse, normalize and redact credentials', () => {
  const socks = parseProxyUrl('socks5://alice:s3cret@proxy.example:1080');
  assert.deepEqual(socks, { mode: 'socks5', host: 'proxy.example', port: 1080, username: 'alice', password: 's3cret' });
  assert.equal(proxyLabel(socks), 'socks5://alice:***@proxy.example:1080');
  const view = proxyView(socks);
  assert.equal('password' in view, false);
  assert.equal(view.hasPassword, true);
  assert.equal(JSON.stringify(view).includes('s3cret'), false);

  assert.deepEqual(parseProxyUrl('http://127.0.0.1:8080'), { mode: 'http', host: '127.0.0.1', port: 8080 });
  assert.deepEqual(parseProxyUrl('socks5://[::1]:1080'), { mode: 'socks5', host: '::1', port: 1080 });
  assert.deepEqual(parseProxyUrl('socks5h://176.241.182.72:1080'), { mode: 'socks5', host: '176.241.182.72', port: 1080 });
  assert.equal(parseProxyUrl(''), null);
});

test('proxy config rejects unsupported schemes, paths and malformed credentials', () => {
  for (const bad of ['ftp://host:21', 'socks5://host', 'socks5://host:99999', 'http://host:80/path', 'http://user:pass@:80', 'socks5://host:1080?x=1', 'socks5://host:1080#x']) {
    assert.throws(() => parseProxyUrl(bad), /Proxy|proxy/);
  }
  assert.deepEqual(validateProxy({ mode: 'socks5', host: '::1', port: 1080 }), { mode: 'socks5', host: '::1', port: 1080 });
  assert.equal(validateProxy({ mode: 'ftp', host: 'host', port: 21 }), null);
  assert.equal(validateProxy({ mode: 'socks5', host: 'bad host', port: 1080 }), null);
  assert.equal(validateProxy({ mode: 'socks5', host: 'host', port: 1080, password: 'x'.repeat(256) }), null);
});
