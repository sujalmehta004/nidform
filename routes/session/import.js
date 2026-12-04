'use strict';

const {
  applyCors,
  parseSessionInput,
  attachSessionCookie,
  clearSessionCookie,
  verifySessionAlive,
  formatCookieHeader,
  readJsonBody,
  sendJson,
} = require('../../lib/donidcr-client');
const { savePortalSessionToDb } = require('../../lib/mongo');
const { requireAppLogin } = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const rawInput = body.sessionToken || body.cookieString || body.token || '';
  const jar = parseSessionInput(rawInput);

  if (!jar.JSESSIONID && !Object.keys(jar).length) {
    return sendJson(res, 400, {
      ok: false,
      error: 'Please paste a valid Session Token or Cookie string (e.g. JSESSIONID=...; SERVERID=...).',
    });
  }

  try {
    const result = await verifySessionAlive(jar);
    if (!result.alive) {
      clearSessionCookie(res, req);
      return sendJson(res, 401, {
        ok: false,
        alive: false,
        error: 'The imported session/cookie is expired or invalid on the NID portal.',
      });
    }

    const token = attachSessionCookie(res, result.jar, req);
    const cookieString = formatCookieHeader(result.jar);
    await savePortalSessionToDb({
      verified: true,
      sessionToken: token,
      cookieString,
      cookies: result.jar,
    });
    return sendJson(res, 200, {
      ok: true,
      alive: true,
      sessionToken: token,
      cookieString,
      jsessionId: result.jar.JSESSIONID || '',
      serverId: result.jar.SERVERID || '',
      message: 'Session synced and verified live with NID portal!',
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed verifying imported session: ${err.message}`,
    });
  }
};
