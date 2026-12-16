'use strict';

// Standard OpenSSH ProxyCommand helper: tunnels SSH stdin/stdout through the configured Windows/env HTTP proxy.
const http = require('http');
const { detectProxyUrl } = require('./lib_http_proxy');

const targetHost = process.argv[2];
const targetPort = process.argv[3] || '22';
const proxyUrl = detectProxyUrl();

if (!targetHost || !proxyUrl) {
  process.stderr.write('Usage: node scripts/ssh_proxy.js <host> <port> (requires HTTP/Windows proxy)\n');
  process.exit(1);
}

const p = new URL(proxyUrl);
const req = http.request({
  host: p.hostname,
  port: Number(p.port) || 8080,
  method: 'CONNECT',
  path: targetHost + ':' + targetPort,
  headers: { Host: targetHost + ':' + targetPort }
});

req.on('connect', (res, socket, head) => {
  if (res.statusCode !== 200) {
    process.stderr.write('Proxy CONNECT failed: HTTP ' + res.statusCode + '\n');
    process.exit(1);
  }
  if (head && head.length) process.stdout.write(head);
  socket.pipe(process.stdout);
  process.stdin.pipe(socket);
  socket.on('close', () => process.exit(0));
  socket.on('error', () => process.exit(1));
});

req.on('error', (err) => {
  process.stderr.write('Proxy error: ' + err.message + '\n');
  process.exit(1);
});

req.end();
