'use strict';

// Local development server; Vercel deploys the api/ handlers independently.
const http = require('http');
const fs = require('fs');
const path = require('path');

const { applyCors } = require('./lib/donidcr-client');

const otpSendHandler = require('./api/otp/send');
const otpVerifyHandler = require('./api/otp/verify');
const otpResetHandler = require('./api/otp/reset');
const sessionCheckHandler = require('./api/session/check');
const sessionImportHandler = require('./api/session/import');
const formNewHandler = require('./api/form/new');
const slotsHandler = require('./api/appointment/slots');
const submitHandler = require('./api/submit');
const dbRecordsHandler = require('./api/db/records');
const dbPrefsHandler = require('./api/db/prefs');
const adminAuthHandler = require('./api/admin/auth');
const adminDevicesHandler = require('./api/admin/devices');
const authHandler = require('./api/auth');
const devicesHandler = require('./api/devices');

const ROOT_DIR = __dirname;

// Explicit static asset paths so serverless tracers (e.g. Vercel @vercel/nft) bundle frontend files
const STATIC_ASSETS = {
  '/': path.join(ROOT_DIR, 'index.html'),
  '/index.html': path.join(ROOT_DIR, 'index.html'),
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
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const API_ROUTES = {
  '/api/otp/send': otpSendHandler,
  '/api/otp/verify': otpVerifyHandler,
  '/api/otp/reset': otpResetHandler,
  '/api/session/check': sessionCheckHandler,
  '/api/session/import': sessionImportHandler,
  '/api/form/new': formNewHandler,
  '/api/appointment/slots': slotsHandler,
  '/api/submit': submitHandler,
  '/api/db/records': dbRecordsHandler,
  '/api/db/prefs': dbPrefsHandler,
  '/api/admin/auth': adminAuthHandler,
  '/api/admin/devices': adminDevicesHandler,
  '/api/auth': authHandler,
  '/api/devices': devicesHandler,
};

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

    fs.readFile(resolved, (err, content) => {
      if (err) {
        res.statusCode = err.code === 'ENOENT' ? 404 : 500;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(err.code === 'ENOENT' ? 'Not found' : 'Internal server error');
        return resolve();
      }
      const ext = path.extname(resolved).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      res.end(req.method === 'HEAD' ? undefined : content);
      resolve();
    });
  });
}

async function handleRequest(req, res) {
  if (applyCors(req, res)) return;
  let pathname = '/';
  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    pathname = reqUrl.pathname;
  } catch {
    pathname = '/';
  }

  const apiHandler = API_ROUTES[pathname];
  if (apiHandler) {
    try {
      await apiHandler(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: err.message || 'Server error' }));
      }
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
