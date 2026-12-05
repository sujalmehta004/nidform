'use strict';

const { applyCors, readJsonBody, sendJson } = require('../../lib/donidcr-client');
const {
  listRecordsFromDb,
  getRecordByIdFromDb,
  upsertRecordToDb,
  deleteRecordFromDb,
} = require('../../lib/mongo');
const { getCurrentDeviceInfo, requireAppLogin } = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;

  if (req.method === 'GET') {
    try {
      const records = await listRecordsFromDb();
      return sendJson(res, 200, { ok: true, dbConnected: true, records });
    } catch (err) {
      return sendJson(res, 503, { ok: false, dbConnected: false, error: err.message });
    }
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }

    const record = body && body.record ? body.record : body;
    if (!record || !record.id) {
      return sendJson(res, 400, { ok: false, error: 'Invalid record payload (missing id).' });
    }

    try {
      const [existingRecord, device] = await Promise.all([
        getRecordByIdFromDb(record.id),
        getCurrentDeviceInfo(req)
      ]);
      const updates = Array.isArray(record.updates) ? record.updates.slice() : [];
      const actor = device
        ? {
            deviceId: device.deviceId,
            deviceName: device.deviceName,
            userAgent: device.userAgent
          }
        : null;
      if (actor) {
        const latestUpdate = updates[0];
        if (latestUpdate && String(latestUpdate.at || '') === String(record.updatedAt || '')) {
          updates[0] = {
            ...latestUpdate,
            actorDeviceId: actor.deviceId,
            actorDeviceName: actor.deviceName,
            actorUserAgent: actor.userAgent
          };
        } else {
          updates.unshift({
            at: record.updatedAt || new Date().toISOString(),
            action: existingRecord ? 'Record updated' : 'Form filled',
            changedFields: ['Record saved from the workspace.'],
            actorDeviceId: actor.deviceId,
            actorDeviceName: actor.deviceName,
            actorUserAgent: actor.userAgent
          });
        }
      }
      const createdByDevice = existingRecord && existingRecord.createdByDevice
        ? existingRecord.createdByDevice
        : record.createdByDevice || (!existingRecord ? actor : null);
      const auditedRecord = {
        ...record,
        updates,
        ...(createdByDevice ? { createdByDevice } : {}),
        ...(actor ? { lastUpdatedByDevice: actor } : {})
      };
      const saved = await upsertRecordToDb(auditedRecord);
      return sendJson(res, 200, { ok: true, dbSaved: saved, id: record.id });
    } catch (err) {
      return sendJson(res, 503, { ok: false, dbSaved: false, error: err.message });
    }
  }

  if (req.method === 'DELETE') {
    const reqUrl = new URL(req.url, 'http://localhost');
    let id = (reqUrl.searchParams.get('id') || '').trim();
    if (!id) {
      try {
        const body = await readJsonBody(req);
        id = String((body && body.id) || '').trim();
      } catch {
        id = '';
      }
    }
    if (!id) {
      return sendJson(res, 400, { ok: false, error: 'Record id is required.' });
    }
    try {
      const deleted = await deleteRecordFromDb(id);
      return sendJson(res, 200, { ok: true, dbDeleted: deleted, id });
    } catch (err) {
      return sendJson(res, 503, { ok: false, dbDeleted: false, error: err.message });
    }
  }

  return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
};
