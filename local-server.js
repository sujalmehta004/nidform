'use strict';

// Local development server & Vercel Node entrypoint; routes all /api/* via lib/api-router.
const http = require('http');
const fs = require('fs');
const path = require('path');

const { applyCors } = require('./lib/donidcr-client');
const { dispatchApiRequest, resolveRequestPathname } = require('./lib/api-router');

const ROOT_DIR = __dirname;

// Explicit static asset paths so serverless tracers (e.g. Vercel @vercel/nft) bundle frontend files
const STATIC_ASSETS = {
  '/': path.join(ROOT_DIR, 'index.html'),
  '/index.html': path.join(ROOT_DIR, 'index.html'),
  '/manifest.webmanifest': path.join(ROOT_DIR, 'manifest.webmanifest'),
  '/app-icon.svg': path.join(ROOT_DIR, 'app-icon.svg'),
  '/css/styles.css': path.join(ROOT_DIR, 'css', 'styles.css'),
  '/js/app.js': path.join(ROOT_DIR, 'js', 'app.js'),
  '/js/data.js': path.join(ROOT_DIR, 'js', 'data.js'),
  '/js/nepali-utils.js': path.join(ROOT_DIR, 'js', 'nepali-utils.js'),
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const STATIC_CACHE = new Map();

function serveStatic(req, res, pathname) {
  return new Promise((resolve) => {
    let cleanPath = pathname || '/';
    try {
      cleanPath = decodeURIComponent(cleanPath);
    } catch {
      res.statusCode = 400;
      res.end('Bad request');
      return resolve();
    }

    const mappedAsset = STATIC_ASSETS[cleanPath];
    const isPublicPath = Boolean(mappedAsset) || cleanPath.startsWith('/css/') || cleanPath.startsWith('/js/');
    if (!isPublicPath) {
      res.statusCode = 404;
      res.end('Not found');
      return resolve();
    }

    const safePath = cleanPath === '/' ? '/index.html' : cleanPath;
    const resolved = mappedAsset || path.resolve(ROOT_DIR, `.${safePath}`);
    if (!mappedAsset && !resolved.startsWith(ROOT_DIR + path.sep)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return resolve();
    }

    fs.stat(resolved, (statErr, stats) => {
      if (statErr || !stats.isFile()) {
        res.statusCode = statErr && statErr.code === 'ENOENT' ? 404 : 500;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(statErr && statErr.code === 'ENOENT' ? 'Not found' : 'Internal server error');
        return resolve();
      }

      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const cacheControl = ext === '.html'
        ? 'public, max-age=0, must-revalidate'
        : 'public, max-age=60, must-revalidate';
      const etag = `W/"${stats.size}-${Math.trunc(stats.mtimeMs)}"`;

      const sendPayload = (content) => {
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', cacheControl);
        res.setHeader('ETag', etag);
        if (req.headers['if-none-match'] === etag) {
          res.statusCode = 304;
          res.end();
          return resolve();
        }
        res.statusCode = 200;
        res.end(req.method === 'HEAD' ? undefined : content);
        resolve();
      };

      const cached = STATIC_CACHE.get(resolved);
      if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        return sendPayload(cached.content);
      }

      fs.readFile(resolved, (err, content) => {
        if (err) {
          res.statusCode = err.code === 'ENOENT' ? 404 : 500;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(err.code === 'ENOENT' ? 'Not found' : 'Internal server error');
          return resolve();
        }
        STATIC_CACHE.set(resolved, { mtimeMs: stats.mtimeMs, size: stats.size, content });
        sendPayload(content);
      });
    });
  });
}

async function handleRequest(req, res) {
  if (applyCors(req, res)) return;
  const pathname = resolveRequestPathname(req);

  if (pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/v/')) {
    const handled = await dispatchApiRequest(req, res, pathname);
    if (!handled && !res.headersSent) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: `API route not found: ${pathname}` }));
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  await serveStatic(req, res, pathname);
}

function createAppServer() {
  return http.createServer(handleRequest);
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`NID Pre-Enrollment Portal listening on http://localhost:${port}`);
  });
}

module.exports = handleRequest;
module.exports.createAppServer = createAppServer;
