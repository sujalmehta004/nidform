'use strict';

const { applyCors, readJsonBody, sendJson } = require('../lib/donidcr-client');
const { requireAppLogin } = require('../lib/admin-auth');
const {
  getPreVoterRecordById,
  getPreVoterRecordByRequestNumber,
  upsertPreVoterRecordToDb,
  updatePreVoterRecordFields,
  listPreVoterRecordsFromDb,
  deletePreVoterRecordFromDb,
} = require('../lib/mongo');
const {
  decryptVoterToken,
  buildPublicOrigin,
  formatNinDigits,
  buildPreVoterDocument,
  computePreVoterChangedFields,
} = require('../lib/voterlist');
const { generateQrSvg } = require('../lib/qr');

function isValidHttpUrl(str) {
  if (!str) return false;
  try {
    const parsed = new URL(str);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizePreVoterIdentifier(value) {
  const devanagariDigits = '०१२३४५६७८९';
  return String(value || '')
    .normalize('NFKC')
    .replace(/[०-९]/g, (digit) => String(devanagariDigits.indexOf(digit)))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function findCitizenshipDuplicate(records, citizenshipNo, excludedId = '') {
  const normalizedCitizenshipNo = normalizePreVoterIdentifier(citizenshipNo);
  if (!normalizedCitizenshipNo) return null;
  return records.find((record) =>
    String(record._id || record.id || '') !== String(excludedId) &&
    normalizePreVoterIdentifier(record.citizenshipNo) === normalizedCitizenshipNo
  ) || null;
}

function enrichPreVoterRecord(rec, origin) {
  if (!rec) return null;
  const qrPath = `/v/${rec.token}`;
  const qrUrl = `${origin}${qrPath}`;
  return {
    ...rec,
    id: String(rec._id || rec.id || ''),
    qrPath,
    qrUrl,
  };
}

async function handlePreVoterlist(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;

  const origin = buildPublicOrigin(req);

  if (req.method === 'GET') {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const requestNumber = (reqUrl.searchParams.get('requestNumber') || '').trim();
    const token = (reqUrl.searchParams.get('token') || '').trim();
    const idParam = (reqUrl.searchParams.get('id') || '').trim();
    try {
      if (token || requestNumber || idParam) {
        let record = null;
        if (idParam) {
          record = await getPreVoterRecordById(idParam);
        } else if (token) {
          const id = decryptVoterToken(token);
          if (id) record = await getPreVoterRecordById(id);
        } else if (requestNumber) {
          record = await getPreVoterRecordByRequestNumber(requestNumber);
        }
        if (!record) {
          return sendJson(res, 404, { ok: false, error: 'Pre-voterlist record not found.' });
        }
        const enriched = enrichPreVoterRecord(record, origin);
        return sendJson(res, 200, {
          ok: true,
          record: enriched,
          qrPath: enriched.qrPath,
          qrUrl: enriched.qrUrl,
          qrSvg: generateQrSvg(enriched.qrUrl, { size: 220 }),
        });
      }

      const docs = await listPreVoterRecordsFromDb();
      const records = docs.map((doc) => enrichPreVoterRecord(doc, origin));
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
    const payload = body && body.record ? body.record : body || {};
    const reqNo = String(payload.requestNumber || '').trim();
    if (!reqNo) {
      return sendJson(res, 400, { ok: false, error: 'Reference number (requestNumber) is required.' });
    }

    try {
      const records = await listPreVoterRecordsFromDb();
      const normalizedRequestNumber = normalizePreVoterIdentifier(reqNo);
      const existing = (normalizedRequestNumber && records.find((record) =>
        normalizePreVoterIdentifier(record.requestNumber) === normalizedRequestNumber
      )) || await getPreVoterRecordByRequestNumber(reqNo);
      const citizenshipNo = payload.citizenshipNo || payload.ccNumberLoc || '';
      if (findCitizenshipDuplicate(records, citizenshipNo, existing && (existing._id || existing.id))) {
        return sendJson(res, 409, {
          ok: false,
          error: 'This citizenship number is already registered in another Pre-Voterlist record.'
        });
      }
      const doc = buildPreVoterDocument(payload, existing);
      if (existing) {
        const changed = computePreVoterChangedFields(existing, doc);
        doc.updates = Array.isArray(existing.updates) ? existing.updates.slice() : [];
        doc.updates.unshift({
          at: doc.updatedAt,
          action: changed.length ? 'Updated & Re-registered Voterlist' : 'Printed Voterlist Slip',
          changedFields: changed.length ? changed : ['Re-printed Voterlist Form Record'],
        });
      }
      const saved = await upsertPreVoterRecordToDb(doc);
      const enriched = enrichPreVoterRecord(saved, origin);
      const qrSvg = generateQrSvg(enriched.qrUrl, { size: 220, darkColor: '#0b2c30', quietZone: 3 });

      return sendJson(res, 200, {
        ok: true,
        id: enriched.id,
        token: enriched.token,
        qrPath: enriched.qrPath,
        qrUrl: enriched.qrUrl,
        qrSvg,
        record: enriched,
      });
    } catch (err) {
      return sendJson(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'PUT' || req.method === 'PATCH') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    const id = String((body && (body.id || body._id)) || '').trim();
    if (!id) {
      return sendJson(res, 400, { ok: false, error: 'Pre-voterlist record id is required.' });
    }

    const rawQrRedirect = body.qrRedirectUrl !== undefined ? String(body.qrRedirectUrl).trim() : undefined;
    const normalizedQrRedirect = rawQrRedirect === '' ? '-' : rawQrRedirect;
    if (normalizedQrRedirect && normalizedQrRedirect !== '-' && !isValidHttpUrl(normalizedQrRedirect)) {
      return sendJson(res, 400, { ok: false, error: 'QR redirect URL must start with http:// or https://.' });
    }

    let requestedNin;
    if (body.ninNumber !== undefined) {
      const rawNin = String(body.ninNumber || '').trim();
      if (!rawNin) {
        requestedNin = '';
      } else {
        const ninDigits = rawNin.replace(/\D/g, '');
        if (ninDigits.length !== 10) {
          return sendJson(res, 400, { ok: false, error: 'NID / NIN number must be exactly 10 digits (e.g. 199-018-866-8).' });
        }
        requestedNin = formatNinDigits(ninDigits);
      }
    }

    try {
      const existingRecord = await getPreVoterRecordById(id);
      if (!existingRecord) {
        return sendJson(res, 404, { ok: false, error: 'Pre-voterlist record not found.' });
      }
      const normalizedNin = requestedNin !== undefined
        ? requestedNin
        : (existingRecord.ninNumber ? String(existingRecord.ninNumber).trim() : '');

      const nextFields = {
        applicantNameEn: body.applicantNameEn !== undefined
          ? String(body.applicantNameEn).trim().toUpperCase()
          : (existingRecord.applicantNameEn || ''),
        applicantNameNp: body.applicantNameNp !== undefined
          ? String(body.applicantNameNp).trim()
          : (existingRecord.applicantNameNp || ''),
        dob: body.dob !== undefined ? String(body.dob).trim() : (existingRecord.dob || ''),
        dobLoc: body.dobLoc !== undefined ? String(body.dobLoc).trim() : (existingRecord.dobLoc || ''),
        mobilePhone: body.mobilePhone !== undefined ? String(body.mobilePhone).trim() : (existingRecord.mobilePhone || ''),
        citizenshipNo: body.citizenshipNo !== undefined ? String(body.citizenshipNo).trim() : (existingRecord.citizenshipNo || ''),
        ninNumber: normalizedNin,
        qrRedirectUrl: normalizedQrRedirect !== undefined
          ? normalizedQrRedirect
          : ((existingRecord.qrRedirectUrl && String(existingRecord.qrRedirectUrl).trim()) || '-'),
      };

      const records = await listPreVoterRecordsFromDb();
      if (findCitizenshipDuplicate(records, nextFields.citizenshipNo, id)) {
        return sendJson(res, 409, {
          ok: false,
          error: 'This citizenship number is already registered in another Pre-Voterlist record.'
        });
      }

      const changedFields = computePreVoterChangedFields(existingRecord, nextFields);
      const note = String(body.note || '').trim();
      if (note) changedFields.push(`Note: ${note}`);

      const nowIso = new Date().toISOString();
      const prevUpdates = Array.isArray(existingRecord.updates) ? existingRecord.updates.slice() : [];
      const ninJustEntered = !existingRecord.ninNumber && Boolean(nextFields.ninNumber);
      prevUpdates.unshift({
        at: nowIso,
        action: ninJustEntered ? 'Entered NID / NIN' : 'Edited Pre-Voterlist Record',
        changedFields: changedFields.length ? changedFields : ['Saved without field changes'],
      });

      const updated = await updatePreVoterRecordFields(id, {
        ...nextFields,
        status: nextFields.ninNumber ? 'nin_updated' : 'pending_nin',
        updates: prevUpdates,
      });

      const enriched = enrichPreVoterRecord(updated, origin);
      return sendJson(res, 200, {
        ok: true,
        record: enriched,
        qrPath: enriched.qrPath,
        qrUrl: enriched.qrUrl,
        qrSvg: generateQrSvg(enriched.qrUrl, { size: 220, darkColor: '#0b2c30', quietZone: 3 }),
      });
    } catch (err) {
      return sendJson(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'DELETE') {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    let id = (reqUrl.searchParams.get('id') || '').trim();
    if (!id) {
      try {
        const body = await readJsonBody(req);
        id = String((body && (body.id || body._id)) || '').trim();
      } catch {
        id = '';
      }
    }
    if (!id) {
      return sendJson(res, 400, { ok: false, error: 'Pre-voterlist record id is required.' });
    }
    try {
      await deletePreVoterRecordFromDb(id);
      return sendJson(res, 200, { ok: true, id });
    } catch (err) {
      return sendJson(res, 503, { ok: false, error: err.message });
    }
  }

  return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
}

async function handlePreVoterlistUpdate(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const token = String((body && body.token) || '').trim();
  const id = decryptVoterToken(token);
  if (!id) {
    return sendJson(res, 400, { ok: false, error: 'Invalid or corrupted voterlist QR link.' });
  }

  const confirmText = String((body && body.confirmText) || '').trim();
  if (confirmText !== 'UPDATE') {
    return sendJson(res, 400, { ok: false, error: 'Type UPDATE in capital letters to confirm.' });
  }

  const rawNinNumber = String((body && body.ninNumber) || '').trim();
  const ninDigits = rawNinNumber.replace(/\D/g, '');
  if (ninDigits.length !== 10) {
    return sendJson(res, 400, { ok: false, error: 'NID / NIN number must be exactly 10 digits (e.g. 199-018-866-8).' });
  }
  const ninNumber = formatNinDigits(ninDigits);

  const rawRedirect = body && body.qrRedirectUrl !== undefined ? String(body.qrRedirectUrl).trim() : undefined;
  const normalizedRedirect = rawRedirect === '' ? '-' : rawRedirect;
  if (normalizedRedirect && normalizedRedirect !== '-' && !isValidHttpUrl(normalizedRedirect)) {
    return sendJson(res, 400, { ok: false, error: 'QR redirect URL must start with http:// or https://.' });
  }

  try {
    const existing = await getPreVoterRecordById(id);
    if (!existing) {
      return sendJson(res, 404, { ok: false, error: 'Voterlist record not found.' });
    }

    const nextFields = {
      ...existing,
      ninNumber,
      qrRedirectUrl: isValidHttpUrl(normalizedRedirect)
        ? normalizedRedirect
        : ((existing.qrRedirectUrl && String(existing.qrRedirectUrl).trim()) || '-'),
    };
    const changedFields = computePreVoterChangedFields(existing, nextFields);
    const prevUpdates = Array.isArray(existing.updates) ? existing.updates.slice() : [];
    prevUpdates.unshift({
      at: new Date().toISOString(),
      action: 'Updated via QR Scan',
      changedFields: changedFields.length ? changedFields : [`NID / NIN: ${ninNumber}`],
    });

    const updates = {
      ninNumber,
      status: 'nin_updated',
      qrRedirectUrl: nextFields.qrRedirectUrl,
      updates: prevUpdates,
    };

    const updated = await updatePreVoterRecordFields(id, updates);
    return sendJson(res, 200, {
      ok: true,
      ninNumber: updated.ninNumber,
      qrRedirectUrl: updated.qrRedirectUrl || '',
      redirectUrl: isValidHttpUrl(updated.qrRedirectUrl) ? updated.qrRedirectUrl : '',
    });
  } catch (err) {
    return sendJson(res, 503, { ok: false, error: err.message });
  }
}

module.exports = handlePreVoterlist;
module.exports.handlePreVoterlist = handlePreVoterlist;
module.exports.handlePreVoterlistUpdate = handlePreVoterlistUpdate;
