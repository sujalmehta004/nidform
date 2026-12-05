'use strict';

const QRCode = require('qrcode');
const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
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
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: error.message });
  }

  const text = body && typeof body.text === 'string' ? body.text : '';
  if (!text) {
    return sendJson(res, 400, { ok: false, error: 'QR text is required.' });
  }

  try {
    const svg = await QRCode.toString(text, {
      type: 'svg',
      errorCorrectionLevel: 'L',
      margin: 1,
      width: 220
    });
    return sendJson(res, 200, { ok: true, svg });
  } catch (error) {
    return sendJson(res, 400, {
      ok: false,
      error: 'The entered details are too long to fit in one QR code.'
    });
  }
};
