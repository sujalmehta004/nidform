'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const { getUiPrefsFromDb, saveUiPrefsToDb } = require('../../lib/mongo');
const { requireAppLogin, getAuthContext } = require('../../lib/admin-auth');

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

const ALLOWED_RECORD_ACTION_BUTTONS = ['view', 'edit', 'updates', 'receipt', 'prevoter', 'delete'];
const ALLOWED_PREVOTER_ACTION_BUTTONS = ['edit', 'qr', 'print', 'delete'];

function sanitizeActionButtons(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const recRaw = raw.records && typeof raw.records === 'object' ? raw.records : {};
  const pvRaw = raw.prevoterlist && typeof raw.prevoterlist === 'object' ? raw.prevoterlist : {};
  const records = {};
  ALLOWED_RECORD_ACTION_BUTTONS.forEach((key) => {
    records[key] = recRaw[key] === undefined ? true : Boolean(recRaw[key]);
  });
  const prevoterlist = {};
  ALLOWED_PREVOTER_ACTION_BUTTONS.forEach((key) => {
    prevoterlist[key] = pvRaw[key] === undefined ? true : Boolean(pvRaw[key]);
  });
  return { records, prevoterlist };
}

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;

  if (req.method === 'GET') {
    const reqUrl = new URL((req && req.url) || '/', 'http://localhost');
    const clientVersionRaw = reqUrl.searchParams.get('version');
    const context = await getAuthContext(req);
    const dbPrefs = await getUiPrefsFromDb();
    const prefs = dbPrefs || (context && context.session && context.session.workspaceConfig) || null;
    const currentVersion = prefs && prefs.configVersion !== undefined ? Number(prefs.configVersion) : 1;

    if (clientVersionRaw !== null && Number(clientVersionRaw) === currentVersion && prefs) {
      return sendJson(res, 200, {
        ok: true,
        dbConnected: true,
        unchanged: true,
        configVersion: currentVersion
      });
    }

    return sendJson(res, 200, {
      ok: true,
      dbConnected: prefs !== null,
      prefs: prefs || {
        configVersion: 1,
        showStats: true,
        tableColumns: null,
        defaultAppointmentLocation: null,
        smoothStepScroll: true,
        actionButtons: null
      },
    });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    if (body && body.actionButtons !== undefined) {
      const adminCtx = await getAuthContext(req, { requireAdmin: true });
      if (!adminCtx) {
        return sendJson(res, 403, {
          ok: false,
          adminLockRequired: true,
          error: 'Administrator session is locked. Unlock administrator controls and try again so changes sync to all PCs.'
        });
      }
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
    const actionButtons = sanitizeActionButtons(body && body.actionButtons);
    const savedConfig = await saveUiPrefsToDb({
      ...(body && body.showStats !== undefined ? { showStats: Boolean(body.showStats) } : {}),
      ...(tableColumns ? { tableColumns } : {}),
      ...(body && body.defaultAppointmentLocation !== undefined
        ? { defaultAppointmentLocation: String(body.defaultAppointmentLocation) }
        : {}),
      ...(body && body.smoothStepScroll !== undefined
        ? { smoothStepScroll: Boolean(body.smoothStepScroll) }
        : {}),
      ...(actionButtons ? { actionButtons } : {})
    });
    return sendJson(res, 200, {
      ok: true,
      dbSaved: Boolean(savedConfig),
      prefs: savedConfig || null,
      configVersion: savedConfig ? savedConfig.configVersion : null
    });
  }

  return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
};
