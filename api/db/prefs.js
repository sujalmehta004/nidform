'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const { getUiPrefsFromDb, saveUiPrefsToDb } = require('../../lib/mongo');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;

  if (req.method === 'GET') {
    const prefs = await getUiPrefsFromDb();
    return sendJson(res, 200, {
      ok: true,
      dbConnected: prefs !== null,
      prefs: prefs || { showStats: true },
    });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    const saved = await saveUiPrefsToDb({
      showStats: body && body.showStats !== undefined ? Boolean(body.showStats) : true,
    });
    return sendJson(res, 200, { ok: true, dbSaved: saved });
  }

  return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
};

