'use strict';

const {
  applyCors,
  getSessionJarFromReq,
  attachSessionCookie,
  clearSessionCookie,
  verifySessionAlive,
  formatCookieHeader,
  sendJson,
} = require('../../lib/donidcr-client');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  const jar = getSessionJarFromReq(req);
  if (!Object.keys(jar).length) {
    return sendJson(res, 200, {
      ok: true,
      alive: false,
      reason: 'No stored session found.',
    });
  }

  try {
    const result = await verifySessionAlive(jar);
    if (!result.alive) {
      clearSessionCookie(res, req);
      return sendJson(res, 200, {
        ok: true,
        alive: false,
        upstreamStatus: result.status,
        reason: 'Stored session expired on NID portal.',
      });
    }

    const token = attachSessionCookie(res, result.jar, req);
    return sendJson(res, 200, {
      ok: true,
      alive: true,
      sessionToken: token,
      cookieString: formatCookieHeader(result.jar),
      jsessionId: result.jar.JSESSIONID || '',
      serverId: result.jar.SERVERID || '',
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      alive: false,
      error: `Failed to verify live session: ${err.message}`,
    });
  }
};

