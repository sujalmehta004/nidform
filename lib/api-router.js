'use strict';

const { applyCors, sendJson } = require('./donidcr-client');

const API_ROUTES = {
  '/api/otp/send': require('../routes/otp/send'),
  '/api/otp/verify': require('../routes/otp/verify'),
  '/api/otp/reset': require('../routes/otp/reset'),
  '/api/session/check': require('../routes/session/check'),
  '/api/session/import': require('../routes/session/import'),
  '/api/form/new': require('../routes/form/new'),
  '/api/form/qr': require('../routes/form/qr'),
  '/api/appointment/slots': require('../routes/appointment/slots'),
  '/api/submit': require('../routes/submit'),
  '/api/db/records': require('../routes/db/records'),
  '/api/db/prefs': require('../routes/db/prefs'),
  '/api/prevoterlist': require('../routes/prevoterlist').handlePreVoterlist,
  '/api/prevoterlist/update': require('../routes/prevoterlist').handlePreVoterlistUpdate,
  '/api/admin/auth': require('../routes/admin/auth'),
  '/api/admin/devices': require('../routes/admin/devices'),
  '/api/auth': require('../routes/admin/auth'),
  '/api/devices': require('../routes/admin/devices'),
};

function resolveRequestPathname(req) {
  let pathname = '/';
  try {
    const reqUrl = new URL((req && req.url) || '/', 'http://localhost');
    const rewritten = reqUrl.searchParams.get('__route');
    if (rewritten) {
      reqUrl.searchParams.delete('__route');
      pathname = (rewritten.startsWith('/') ? rewritten : `/${rewritten}`).replace(/\/+$/, '') || '/';
      const qs = reqUrl.searchParams.toString();
      req.url = qs ? `${pathname}?${qs}` : pathname;
    } else {
      pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';
    }
  } catch {
    pathname = '/';
  }
  return pathname;
}

async function dispatchApiRequest(req, res, preResolvedPathname) {
  if (applyCors(req, res)) return true;
  const pathname = preResolvedPathname || resolveRequestPathname(req);
  const handler = API_ROUTES[pathname] || (pathname.startsWith('/v/') ? require('../routes/voter/scan') : null);
  if (!handler) {
    return false;
  }
  try {
    await handler(req, res);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: (err && err.message) || 'Server error' });
    }
  }
  return true;
}

module.exports = {
  API_ROUTES,
  resolveRequestPathname,
  dispatchApiRequest,
};

