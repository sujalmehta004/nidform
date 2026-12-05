'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const {
  getLoginStatus,
  login,
  verifyLoginPassword,
  getAuthContext,
  unlockSettings,
  changeLoginPassword,
  changeSettingsPassword,
  clearSession
} = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method === 'GET') {
    try {
      return sendJson(res, 200, { ok: true, ...(await getLoginStatus(req)) });
    } catch (error) {
      return sendJson(res, 503, { ok: false, error: 'Authentication service unavailable.' });
    }
  }
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: error.message });
  }

  const action = String(body && body.action || '');
  try {
    if (action === 'login') {
      const result = await login(req, res, String(body.password || ''));
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (action === 'verify-login-password') {
      if (!(await getAuthContext(req))) {
        return sendJson(res, 401, { ok: false, error: 'Your workspace session has expired. Sign in again.' });
      }
      const result = await verifyLoginPassword(String(body.password || ''));
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (action === 'logout') {
      let revokeError;
      try {
        const context = await getAuthContext(req);
        if (context) await context.collection.deleteOne({ _id: context.session._id });
      } catch (error) {
        revokeError = error;
      } finally {
        clearSession(req, res);
      }
      if (revokeError) {
        return sendJson(res, 503, { ok: false, error: 'Could not revoke the server session; the browser cookie was cleared.' });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'unlock-settings') {
      const result = await unlockSettings(req, String(body.password || ''));
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (action === 'change-password') {
      const result = await changeLoginPassword(req, res, {
        currentPassword: String(body.currentPassword || ''),
        newPassword: String(body.newPassword || '')
      });
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (action === 'change-settings-password') {
      const result = await changeSettingsPassword(req, {
        currentPassword: String(body.currentPassword || ''),
        newPassword: String(body.newPassword || '')
      });
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    return sendJson(res, 400, { ok: false, error: 'Unsupported authentication action.' });
  } catch (error) {
    const status = ['AUTH_NOT_CONFIGURED', 'AUTH_SERVICE_UNAVAILABLE'].includes(error.code) ? 503 : 500;
    const message = ['AUTH_NOT_CONFIGURED', 'AUTH_SERVICE_UNAVAILABLE'].includes(error.code)
      ? error.message
      : 'Authentication request failed. Check the server configuration and database connection.';
    return sendJson(res, status, { ok: false, error: message });
  }
};
