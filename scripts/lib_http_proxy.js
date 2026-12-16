'use strict';

/**
 * Zero-dependency HTTP/HTTPS request helper that automatically respects:
 *  1) HTTPS_PROXY / HTTP_PROXY env vars
 *  2) Windows Internet Settings registry proxy (ProxyEnable=1, ProxyServer=host:port)
 *  3) Direct native fetch() when no proxy is configured or host is localhost/127.0.0.1.
 */

const http = require('http');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

let cachedProxyUrl = undefined;

function detectProxyUrl() {
  if (cachedProxyUrl !== undefined) return cachedProxyUrl;
  const envProxy = String(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
  if (envProxy) {
    cachedProxyUrl = /^https?:\/\//i.test(envProxy) ? envProxy : 'http://' + envProxy;
    return cachedProxyUrl;
  }
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      ], { encoding: 'utf8', timeout: 2000, windowsHide: true });
      const en = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(out);
      const srv = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
      if (en && srv && srv[1]) {
        let raw = srv[1].trim();
        // Handle "http=host:port;https=host:port" format
        const mHttps = raw.match(/https=([^;\s]+)/i);
        if (mHttps) raw = mHttps[1];
        else if (raw.includes(';')) raw = raw.split(';')[0].replace(/^[^=]+=/, '');
        cachedProxyUrl = /^https?:\/\//i.test(raw) ? raw : 'http://' + raw;
        return cachedProxyUrl;
      }
    } catch (_) {}
  }
  cachedProxyUrl = '';
  return cachedProxyUrl;
}

function requestViaConnectProxy(targetUrl, opts, proxyUrl, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const p = new URL(proxyUrl);
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    const headers = Object.assign({}, (opts && opts.headers) || {});
    const bodyBuf = opts && opts.body != null
      ? (Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body), 'utf8'))
      : null;
    if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
      headers['Content-Length'] = String(bodyBuf.length);
    }

    const targetPort = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);

    if (u.protocol === 'http:') {
      const req = http.request({
        host: p.hostname,
        port: Number(p.port) || 8080,
        method,
        path: u.toString(),
        headers: Object.assign({ Host: u.host }, headers)
      }, (res) => handleResponse(res, targetUrl, opts, proxyUrl, redirectsLeft, resolve, reject));
      req.on('error', reject);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
      return;
    }

    const connectReq = http.request({
      host: p.hostname,
      port: Number(p.port) || 8080,
      method: 'CONNECT',
      path: u.hostname + ':' + targetPort,
      headers: { Host: u.hostname + ':' + targetPort }
    });
    connectReq.on('error', reject);
    connectReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        return reject(new Error('Proxy CONNECT failed: HTTP ' + connectRes.statusCode));
      }
      const tlsSocket = tls.connect({ socket, servername: u.hostname });
      tlsSocket.on('error', reject);
      const req = https.request({
        host: u.hostname,
        port: targetPort,
        path: u.pathname + u.search,
        method,
        headers: Object.assign({ Host: u.host }, headers),
        createConnection: () => tlsSocket
      }, (res) => handleResponse(res, targetUrl, opts, proxyUrl, redirectsLeft, resolve, reject));
      req.on('error', reject);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
    connectReq.end();
  });
}

function handleResponse(res, targetUrl, opts, proxyUrl, redirectsLeft, resolve, reject) {
  const status = res.statusCode || 0;
  const loc = res.headers && res.headers.location;
  if ([301, 302, 303, 307, 308].includes(status) && loc && redirectsLeft > 0) {
    res.resume();
    const nextUrl = new URL(loc, targetUrl).toString();
    const nextOpts = status === 303 ? Object.assign({}, opts, { method: 'GET', body: undefined }) : opts;
    return requestViaConnectProxy(nextUrl, nextOpts, proxyUrl, redirectsLeft - 1).then(resolve, reject);
  }
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    resolve({
      ok: status >= 200 && status < 300,
      status,
      headers: res.headers,
      text: async () => text,
      json: async () => JSON.parse(text)
    });
  });
  res.on('error', reject);
}

async function fetchSmart(targetUrl, opts) {
  const u = new URL(targetUrl);
  const isLocal = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  const proxyUrl = isLocal ? '' : detectProxyUrl();
  if (!proxyUrl) {
    return fetch(targetUrl, opts);
  }
  return requestViaConnectProxy(targetUrl, opts, proxyUrl, 5);
}

module.exports = { detectProxyUrl, fetchSmart };
