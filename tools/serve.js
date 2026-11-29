// Small static server for trying the page locally: node tools/serve.js
// Serves this folder only, GET and HEAD only, never from a cache. Listens on this PC only, and always on
// http://localhost:4185/: the sign-in only comes back to that exact address, so there is no other port.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');

const ROOT = fs.realpathSync(path.join(__dirname, '..'));
const PORT = 4185;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8'
};
const HIDDEN = new Set(['private', 'node_modules']);   // not part of the page

function inside(file) { return file === ROOT || file.startsWith(ROOT + path.sep); }

function end(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function answer(req, res) {
  if (req.headers.host !== 'localhost:' + PORT) return end(res, 421, 'Open http://localhost:' + PORT + '/');
  if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405, 'Method not allowed');
  let name;
  try { name = decodeURIComponent((req.url || '/').split(/[?#]/)[0]); } catch (e) { return end(res, 400, 'Bad request'); }
  if (name.indexOf('\0') >= 0 || name.indexOf('\\') >= 0 || name.indexOf(':') >= 0) return end(res, 400, 'Bad request');
  const parts = name.split('/').filter(Boolean);
  if (parts.some(function (p) { return p === '..' || p[0] === '.' || HIDDEN.has(p.toLowerCase()); })) return end(res, 404, 'Not found');
  let file = path.join(ROOT, ...parts);
  if (!inside(file)) return end(res, 404, 'Not found');
  fs.realpath(file, function (err, real) {               // a link out of the folder is refused as well
    if (err || !inside(real)) return end(res, 404, 'Not found');
    fs.stat(real, function (e2, st) {
      if (e2) return end(res, 404, 'Not found');
      if (st.isDirectory()) {
        if (real !== ROOT) return end(res, 404, 'Not found');
        real = path.join(ROOT, 'index.html');
      }
      fs.readFile(real, function (e3, body) {
        if (e3) return end(res, 404, 'Not found');
        res.writeHead(200, {
          'Content-Type': TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream',
          'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      });
    });
  });
}

// 'localhost' can mean either address, so listen on both (a PC without IPv6 just has the first).
let up = 0;
['127.0.0.1', '::1'].forEach(function (host) {
  const server = http.createServer(answer);
  server.on('error', function (e) {
    if (host === '::1' && e.code !== 'EADDRINUSE') return;
    console.error(e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is already in use.' : 'Cannot start the server: ' + e.message);
    process.exit(1);
  });
  server.listen(PORT, host, function () { if (!up++) console.log('http://localhost:' + PORT + '/'); });
});
