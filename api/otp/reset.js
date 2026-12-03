'use strict';

const {
  applyCors,
  getSessionJarFromReq,
  clearSessionCookie,
  upstreamFetch,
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

  // Best-effort upstream logout if an old session exists, then clear local cookie
  const jar = getSessionJarFromReq(req);
  if (Object.keys(jar).length > 0) {
    try {
      await upstreamFetch('/logout', { method: 'GET', redirect: 'manual' }, jar);
    } catch {
      // Ignore upstream errors while closing old session
    }
  }

  clearSessionCookie(res, req);
  await savePortalSessionToDb({ verified: false, mobileNumber: '', sessionToken: '', cookieString: '', cookies: {} });
  return sendJson(res, 200, {
    ok: true,
    cleared: true,
    message: 'Previous session closed.',
  });
};
