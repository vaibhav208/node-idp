// Smallest IDP test app (M0.4b). No dependencies. The IDP runs it with PM2
// behind Nginx at http://<alb-dns>/<app>/ (D23); Nginx strips the /<app>
// prefix and sends it as X-Forwarded-Prefix.
'use strict';

const http = require('node:http');
const path = require('node:path');

const port = Number(process.env.PORT ?? 3000);
// The release folder is the artifact id: /var/www/idp/<app>/releases/<sha>
const release = path.basename(__dirname);
const message = process.env.HELLO_MESSAGE ?? 'Hello from the IDP';

const server = http.createServer((req, res) => {
  const body = {
    message,
    release,
    version: '1',
    path: req.url,
    prefix: req.headers['x-forwarded-prefix'] ?? null,
    env: process.env.IDP_ENV ?? null,
    node: process.version,
  };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(`${JSON.stringify(body)}\n`);
});

server.listen(port, '127.0.0.1');

const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
