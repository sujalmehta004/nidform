'use strict';

const {
  applyCors,
  resolveSessionJar,
  attachSessionCookie,
  clearSessionCookie,
  verifySessionAlive,
  formatCookieHeader,
  sendJson,
} = require('../../lib/donidcr-client');
const { savePortalSessionToDb } = require('../../lib/mongo');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  const { jar, dbSession } = await resolveSessionJar(req);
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
      await savePortalSessionToDb({
        verified: false,
        mobileNumber: '',
        sessionToken: '',
        cookieString: '',
        cookies: {},
        holidays: (dbSession && dbSession.holidays) || [],
      });
      return sendJson(res, 200, {
        ok: true,
        alive: false,
        upstreamStatus: result.status,
        reason: 'Stored session expired on NID portal.',
      });
    }

    const token = attachSessionCookie(res, result.jar, req);
    const cookieString = formatCookieHeader(result.jar);
    const mobileNumber = (dbSession && dbSession.mobileNumber) || '';
    const holidays = (dbSession && dbSession.holidays) || [];

    await savePortalSessionToDb({
      verified: true,
      mobileNumber,
      sessionToken: token,
      cookieString,
      cookies: result.jar,
      holidays,
    });

    return sendJson(res, 200, {
      ok: true,
      alive: true,
      mobileNumber,
      holidays,
      sessionToken: token,
      cookieString,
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
