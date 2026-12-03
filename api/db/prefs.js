'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const { getUiPrefsFromDb, saveUiPrefsToDb } = require('../../lib/mongo');
const { requireAppLogin } = require('../../lib/admin-auth');

const ALLOWED_TABLE_COLUMNS = new Set([
  'reference',
  'applicant',
  'applicantNp',
  'dob',
  'citizenship',
  'phone',
  'secondaryPhone',
  'appointment',
  'created',
  'updated',
  'activity'
]);
const ALLOWED_APPOINTMENT_LOCATIONS = new Set([
  '335000A', '335000C', '334000A', '112000A', '113000A', '114000A',
  '114000B', '331000A', '332000A', '329000A', '436000A', '113116A',
  '222000A', '216000A', '216000B', '326000A', '438000A', '335000D'
]);

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;

  if (req.method === 'GET') {
    const prefs = await getUiPrefsFromDb();
    return sendJson(res, 200, {
      ok: true,
      dbConnected: prefs !== null,
      prefs: prefs || { showStats: true, tableColumns: null, defaultAppointmentLocation: null, smoothStepScroll: true },
    });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    const tableColumns = Array.isArray(body && body.tableColumns)
      ? [...new Set(body.tableColumns.filter((column) => ALLOWED_TABLE_COLUMNS.has(column)))]
      : undefined;
    if (Array.isArray(body && body.tableColumns) && tableColumns.length === 0) {
      return sendJson(res, 400, { ok: false, error: 'At least one valid table column must remain visible.' });
    }
    if (
      body && body.defaultAppointmentLocation !== undefined &&
      !ALLOWED_APPOINTMENT_LOCATIONS.has(String(body.defaultAppointmentLocation))
    ) {
      return sendJson(res, 400, { ok: false, error: 'Choose a valid default appointment location.' });
    }
    const saved = await saveUiPrefsToDb({
      ...(body && body.showStats !== undefined ? { showStats: Boolean(body.showStats) } : {}),
      ...(tableColumns ? { tableColumns } : {}),
      ...(body && body.defaultAppointmentLocation !== undefined
        ? { defaultAppointmentLocation: String(body.defaultAppointmentLocation) }
        : {}),
      ...(body && body.smoothStepScroll !== undefined
        ? { smoothStepScroll: Boolean(body.smoothStepScroll) }
        : {})
    });
    return sendJson(res, 200, { ok: true, dbSaved: saved });
  }

  return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
};
