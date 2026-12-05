'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const { listDevices, renameDevice, revokeDevice } = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  try {
    if (req.method === 'GET') {
      const result = await listDevices(req);
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (req.method === 'PATCH') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
      const payload = body && typeof body === 'object' ? body : {};
      const result = await renameDevice(
        req,
        String(payload.deviceId || ''),
        String(payload.deviceName || '')
      );
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    if (req.method === 'DELETE') {
      const body = await readJsonBody(req);
      const result = await revokeDevice(req, String(body.deviceId || ''));
      return sendJson(res, result.ok ? 200 : result.status, result);
    }
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (error) {
    const status = error.code === 'AUTH_SERVICE_UNAVAILABLE' ? 503 : 500;
    return sendJson(res, status, { ok: false, error: status === 503
      ? 'Database is unavailable. Check the server configuration and MongoDB connection.'
      : 'Device management request failed.' });
  }
};
