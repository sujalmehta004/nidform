'use strict';

const {
  applyCors,
  resolveSessionJar,
  parseSessionInput,
  attachSessionCookie,
  clearSessionCookie,
  verifySessionAlive,
  formatCookieHeader,
  sendJson,
} = require('../../lib/donidcr-client');
const { getPortalSessionFromDbStatus, savePortalSessionToDb } = require('../../lib/mongo');
const { requireAppLogin } = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  try {
    const searchParams = new URL(req.url || '/', 'http://localhost').searchParams;
    const preferDatabase = searchParams.get('source') === 'database';
    let jar;
    let dbSession;
    if (preferDatabase) {
      const database = await getPortalSessionFromDbStatus();
      if (!database.connected) {
        return sendJson(res, 503, {
          ok: false,
          alive: false,
          databaseConnected: false,
          error: database.error || 'Could not synchronize the shared portal session.'
        });
      }
      dbSession = database.session;
      jar = dbSession
        ? (dbSession.cookies && Object.keys(dbSession.cookies).length
          ? dbSession.cookies
          : parseSessionInput(dbSession.sessionToken || dbSession.cookieString || ''))
        : {};
    } else {
      ({ jar, dbSession } = await resolveSessionJar(req));
    }
    const sessionSyncAt = new Date().toISOString();
    if (!Object.keys(jar).length) {
      return sendJson(res, 200, {
        ok: true,
        alive: false,
        databaseConnected: preferDatabase,
        databaseHasSession: Boolean(dbSession && dbSession.verified),
        holidays: (dbSession && dbSession.holidays) || [],
        sessionSyncAt,
        reason: 'No stored session found.',
      });
    }

    const result = await verifySessionAlive(jar);
    if (!result.alive) {
      clearSessionCookie(res, req);
      const sessionSaved = await savePortalSessionToDb({
        verified: false,
        mobileNumber: '',
        sessionToken: '',
        cookieString: '',
        cookies: {},
        holidays: (dbSession && dbSession.holidays) || [],
      });
      if (!sessionSaved && preferDatabase) {
        return sendJson(res, 503, {
          ok: false,
          alive: false,
          databaseConnected: false,
          error: 'The expired portal session could not be synchronized to MongoDB.'
        });
      }
      return sendJson(res, 200, {
        ok: true,
        alive: false,
        databaseConnected: Boolean(sessionSaved),
        databaseHasSession: false,
        holidays: (dbSession && dbSession.holidays) || [],
        sessionSyncAt,
        upstreamStatus: result.status,
        reason: 'Stored session expired on NID portal.',
      });
    }

    const token = attachSessionCookie(res, result.jar, req);
    const cookieString = formatCookieHeader(result.jar);
    const mobileNumber = (dbSession && dbSession.mobileNumber) || '';
    const holidays = (dbSession && dbSession.holidays) || [];

    const sessionSaved = await savePortalSessionToDb({
      verified: true,
      mobileNumber,
      sessionToken: token,
      cookieString,
      cookies: result.jar,
      holidays,
    });
    if (!sessionSaved && preferDatabase) {
      return sendJson(res, 503, {
        ok: false,
        alive: false,
        databaseConnected: false,
        error: 'The live portal session could not be synchronized to MongoDB.'
      });
    }

    return sendJson(res, 200, {
      ok: true,
      alive: true,
      databaseConnected: Boolean(sessionSaved),
      databaseHasSession: Boolean(sessionSaved),
      sessionSyncAt,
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
