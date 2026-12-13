'use strict';

const crypto = require('crypto');

function getVoterlistSecretKey() {
  const secretSource =
    process.env.VOTERLIST_TOKEN_SECRET ||
    process.env.NID_ADMIN_SETTINGS_PASSWORD ||
    process.env.NID_APP_LOGIN_PASSWORD ||
    process.env.MONGODB_URI ||
    'nid-prevoterlist-default-dev-key';
  return crypto.createHash('sha256').update(String(secretSource)).digest();
}

function createPreVoterId() {
  return crypto.randomBytes(8).toString('hex');
}

function encryptVoterId(recordId) {
  const idStr = String(recordId || '').trim();
  if (!idStr) throw new Error('Record ID is required for token encryption.');
  const key = getVoterlistSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(idStr, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

function decryptVoterToken(token) {
  const raw = String(token || '').trim();
  if (!raw) return null;
  try {
    const buf = Buffer.from(raw, 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const key = getVoterlistSecretKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain || null;
  } catch {
    return null;
  }
}

const DEFAULT_PUBLIC_ORIGIN = 'https://nidform.sujalmehta.com.np';

function formatNinDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 10);
  if (!digits) return '';
  return digits.replace(/(\d{3})(?=\d)/g, '$1-');
}

function buildPublicOrigin(req) {
  const configured = String(process.env.VOTERLIST_PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN).trim().replace(/\/+$/, '');
  if (configured) return configured;
  const protoHeader = req && req.headers && req.headers['x-forwarded-proto'];
  const proto = String(protoHeader || 'http').split(',')[0].trim() || 'http';
  const hostHeader = (req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'nidform.sujalmehta.com.np';
  const host = String(hostHeader).split(',')[0].trim();
  return `${proto}://${host}`;
}

function buildPreVoterDocument(payload = {}, existing = null) {
  const nowIso = new Date().toISOString();
  const id = existing && existing._id ? String(existing._id) : createPreVoterId();
  const token = existing && existing.token ? existing.token : encryptVoterId(id);

  const applicantNameEn = String(
    payload.applicantNameEn ||
    [payload.firstName, payload.middleName, payload.lastName].filter(Boolean).join(' ') ||
    (existing && existing.applicantNameEn) ||
    ''
  ).trim().toUpperCase();

  const applicantNameNp = String(
    payload.applicantNameNp ||
    [payload.firstNameLoc, payload.middleNameLoc, payload.lastNameLoc].filter(Boolean).join(' ') ||
    (existing && existing.applicantNameNp) ||
    ''
  ).trim();

  const requestNumber = String(payload.requestNumber || (existing && existing.requestNumber) || '').trim();
  const dob = String(payload.dob || (existing && existing.dob) || '').trim();
  const dobLoc = String(payload.dobLoc || (existing && existing.dobLoc) || '').trim();
  const mobilePhone = String(payload.mobilePhone || (existing && existing.mobilePhone) || '').trim();
  const citizenshipNo = String(payload.citizenshipNo || payload.ccNumberLoc || (existing && existing.citizenshipNo) || '').trim();

  const updates = existing && Array.isArray(existing.updates)
    ? existing.updates.slice()
    : [
        {
          at: nowIso,
          action: 'Registered Pre-Voterlist',
          changedFields: [
            ['Reference number', requestNumber],
            ['Full name (English)', applicantNameEn],
            ['पूरा नाम (नेपाली)', applicantNameNp],
            ['Date of birth (AD)', dob],
            ['Date of birth (BS)', dobLoc],
            ['Mobile number', mobilePhone],
            ['Citizenship number', citizenshipNo]
          ].filter(([, value]) => value).map(([label, value]) => `${label}: — → ${value}`),
        },
      ];

  return {
    _id: id,
    token,
    requestNumber,
    applicantNameEn,
    applicantNameNp,
    dob,
    dobLoc,
    mobilePhone,
    citizenshipNo,
    ninNumber: existing && existing.ninNumber ? String(existing.ninNumber).trim() : '',
    VoterlistServerRegisteredStatus:
      String(existing && existing.VoterlistServerRegisteredStatus || '').trim().toLowerCase() === 'done'
        ? 'Done'
        : 'Not Done',
    qrRedirectUrl: existing && existing.qrRedirectUrl && String(existing.qrRedirectUrl).trim()
      ? String(existing.qrRedirectUrl).trim()
      : '-',
    status: existing && existing.ninNumber ? existing.status : 'pending_nin',
    updates,
    formData: payload.formData && typeof payload.formData === 'object'
      ? payload.formData
      : (existing && existing.formData) || null,
    createdAt: (existing && existing.createdAt) || nowIso,
    updatedAt: nowIso,
  };
}

const TRACKED_PREVOTER_FIELDS = [
  ['applicantNameEn', 'Full Name (EN)'],
  ['applicantNameNp', 'Full Name (NP)'],
  ['dob', 'Date of Birth (AD)'],
  ['dobLoc', 'Date of Birth (BS)'],
  ['mobilePhone', 'Mobile Number'],
  ['citizenshipNo', 'Citizenship No.'],
  ['ninNumber', 'NID / NIN'],
  ['qrRedirectUrl', 'QR Redirect Link'],
];

function computePreVoterChangedFields(prevDoc = {}, nextFields = {}) {
  const changes = [];
  TRACKED_PREVOTER_FIELDS.forEach(([key, label]) => {
    const prevVal = String((prevDoc && prevDoc[key]) || '').trim();
    const nextVal = String((nextFields && nextFields[key]) || '').trim();
    if (prevVal !== nextVal) {
      changes.push(`${label}: ${prevVal || '—'} → ${nextVal || '—'}`);
    }
  });
  return changes;
}

module.exports = {
  createPreVoterId,
  encryptVoterId,
  decryptVoterToken,
  buildPublicOrigin,
  formatNinDigits,
  buildPreVoterDocument,
  computePreVoterChangedFields,
};

