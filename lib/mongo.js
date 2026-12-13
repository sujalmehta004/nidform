'use strict';

const fs = require('fs');
const path = require('path');

let _MongoClient = null;
function loadMongoClientCtor() {
  if (_MongoClient) return _MongoClient;
  try {
    ({ MongoClient: _MongoClient } = require('mongodb'));
    return _MongoClient;
  } catch (err) {
    console.error('MongoDB driver failed to load:', err && err.message ? err.message : err);
    return null;
  }
}

let _envLoaded = false;
function loadDotEnv() {
  if (_envLoaded) return;
  _envLoaded = true;
  if (process.env.MONGODB_URI) return;
  try {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const rawKey = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
      const key = rawKey.match(/(?:^|\s)(MONGODB_URI|NID_APP_LOGIN_PASSWORD|NID_ADMIN_SETTINGS_PASSWORD)$/)?.[1] || rawKey;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore .env read errors
  }
}

function getMongoUri() {
  loadDotEnv();
  return process.env.MONGODB_URI || '';
}

async function getMongoClient() {
  if (process.env.DISABLE_MONGO === '1') return null;
  const uri = getMongoUri();
  if (!uri) return null;
  const MongoClient = loadMongoClientCtor();
  if (!MongoClient) return null;

  if (!global._nidMongoClientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
    });
    global._nidMongoClientPromise = client.connect().catch((err) => {
      global._nidMongoClientPromise = null;
      throw err;
    });
  }
  return global._nidMongoClientPromise;
}

async function getNidFormCollection() {
  const client = await getMongoClient();
  if (!client) return null;
  return client.db('qrcode').collection('nidform');
}

async function getPreVoterlistCollection() {
  const client = await getMongoClient();
  if (!client) return null;
  return client.db('qrcode').collection('prevoterlist');
}

async function getPortalSessionFromDb() {
  try {
    const col = await getNidFormCollection();
    if (!col) return null;
    return await col.findOne({ _id: 'portal_session_shared', docType: 'session' });
  } catch {
    return null;
  }
}

async function getPortalSessionFromDbStatus() {
  try {
    const col = await getNidFormCollection();
    if (!col) {
      return { connected: false, session: null, error: 'MongoDB is not configured or unavailable.' };
    }
    return {
      connected: true,
      session: await col.findOne({ _id: 'portal_session_shared', docType: 'session' }),
      error: ''
    };
  } catch (error) {
    return { connected: false, session: null, error: error.message || 'Could not read the portal session.' };
  }
}

async function savePortalSessionToDb(sessionData) {
  try {
    const col = await getNidFormCollection();
    if (!col) return false;
    const doc = {
      docType: 'session',
      verified: Boolean(sessionData && sessionData.verified),
      mobileNumber: (sessionData && sessionData.mobileNumber) || '',
      sessionToken: (sessionData && sessionData.sessionToken) || '',
      cookieString: (sessionData && sessionData.cookieString) || '',
      cookies: (sessionData && sessionData.cookies) || {},
      holidays: Array.isArray(sessionData && sessionData.holidays) ? sessionData.holidays : [],
      updatedAt: new Date().toISOString(),
    };
    await col.updateOne(
      { _id: 'portal_session_shared' },
      { $set: doc },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_DB_ACTION_BUTTONS = {
  records: { view: true, edit: true, updates: true, receipt: true, prevoter: true, delete: true },
  prevoterlist: { view: true, edit: true, qr: true, print: true, delete: true }
};

function normalizeDbActionButtons(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const recSrc = src.records && typeof src.records === 'object' ? src.records : {};
  const pvSrc = src.prevoterlist && typeof src.prevoterlist === 'object' ? src.prevoterlist : {};
  const records = {};
  Object.keys(DEFAULT_DB_ACTION_BUTTONS.records).forEach((k) => {
    records[k] = recSrc[k] === undefined ? DEFAULT_DB_ACTION_BUTTONS.records[k] : Boolean(recSrc[k]);
  });
  const prevoterlist = {};
  Object.keys(DEFAULT_DB_ACTION_BUTTONS.prevoterlist).forEach((k) => {
    prevoterlist[k] = pvSrc[k] === undefined ? DEFAULT_DB_ACTION_BUTTONS.prevoterlist[k] : Boolean(pvSrc[k]);
  });
  return { records, prevoterlist };
}

function normalizeDbUiPrefs(doc) {
  return {
    configVersion: doc && Number.isFinite(Number(doc.configVersion)) ? Number(doc.configVersion) : 1,
    showStats: doc && doc.showStats !== undefined ? Boolean(doc.showStats) : true,
    tableColumns: doc && Array.isArray(doc.tableColumns) ? doc.tableColumns : null,
    defaultAppointmentLocation: doc && typeof doc.defaultAppointmentLocation === 'string'
      ? doc.defaultAppointmentLocation
      : null,
    smoothStepScroll: doc && doc.smoothStepScroll !== undefined
      ? Boolean(doc.smoothStepScroll)
      : true,
    actionButtons: normalizeDbActionButtons(doc && doc.actionButtons),
    updatedAt: doc && typeof doc.updatedAt === 'string' ? doc.updatedAt : null
  };
}

async function getUiPrefsFromDb() {
  try {
    const col = await getNidFormCollection();
    if (!col) return null;
    const doc = await col.findOne({ _id: 'studio_ui_prefs', docType: 'ui_prefs' });
    return normalizeDbUiPrefs(doc);
  } catch {
    return null;
  }
}

async function saveUiPrefsToDb(prefs) {
  try {
    const col = await getNidFormCollection();
    if (!col) return null;
    const nowIso = new Date().toISOString();
    const updates = { docType: 'ui_prefs', updatedAt: nowIso };
    if (prefs && prefs.showStats !== undefined) updates.showStats = Boolean(prefs.showStats);
    if (prefs && Array.isArray(prefs.tableColumns)) updates.tableColumns = prefs.tableColumns;
    if (prefs && typeof prefs.defaultAppointmentLocation === 'string') {
      updates.defaultAppointmentLocation = prefs.defaultAppointmentLocation;
    }
    if (prefs && prefs.smoothStepScroll !== undefined) updates.smoothStepScroll = Boolean(prefs.smoothStepScroll);
    if (prefs && prefs.actionButtons && typeof prefs.actionButtons === 'object') {
      updates.actionButtons = prefs.actionButtons;
    }
    await col.updateOne(
      { _id: 'studio_ui_prefs' },
      { $set: updates, $inc: { configVersion: 1 } },
      { upsert: true }
    );
    const savedDoc = await col.findOne({ _id: 'studio_ui_prefs', docType: 'ui_prefs' });
    const canonical = normalizeDbUiPrefs(savedDoc);
    // Propagate updated config immediately into every logged-in device session in MongoDB
    await col.updateMany(
      { docType: 'studio_admin_session' },
      {
        $set: {
          workspaceConfig: canonical,
          configVersion: canonical.configVersion,
          configUpdatedAt: nowIso
        }
      }
    );
    return canonical;
  } catch {
    return null;
  }
}

async function listRecordsFromDb() {
  const col = await getNidFormCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  const docs = await col
    .find({ docType: 'record' })
    .sort({ updatedAt: -1 })
    .toArray();
  return docs.map(({ _id, docType, ...rest }) => rest);
}

async function getRecordByIdFromDb(id) {
  const col = await getNidFormCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!id) return null;
  const doc = await col.findOne({ _id: String(id), docType: 'record' });
  if (!doc) return null;
  const { _id, docType, ...record } = doc;
  return record;
}

async function upsertRecordToDb(record) {
  const col = await getNidFormCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!record || !record.id) throw new Error('A record id is required.');
  const { _id, ...clean } = record;
  await col.updateOne(
    { _id: String(record.id) },
    { $set: { ...clean, docType: 'record' } },
    { upsert: true }
  );
  return true;
}

async function deleteRecordFromDb(id) {
  const col = await getNidFormCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!id) throw new Error('A record id is required.');
  await col.deleteOne({ _id: String(id), docType: 'record' });
  return true;
}

async function getPreVoterRecordById(id) {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!id) return null;
  return col.findOne({ _id: String(id) });
}

async function getPreVoterRecordByRequestNumber(requestNumber) {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!requestNumber) return null;
  return col.findOne({ requestNumber: String(requestNumber).trim() });
}

async function upsertPreVoterRecordToDb(doc) {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!doc || !doc._id) throw new Error('A pre-voter record _id is required.');
  const { _id, ...rest } = doc;
  await col.updateOne(
    { _id: String(_id) },
    { $set: { ...rest } },
    { upsert: true }
  );
  return { _id: String(_id), ...rest };
}

async function updatePreVoterRecordFields(id, updates) {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!id) throw new Error('A pre-voter record _id is required.');
  await col.updateOne(
    { _id: String(id) },
    { $set: { ...updates, updatedAt: new Date().toISOString() } }
  );
  return col.findOne({ _id: String(id) });
}

async function deletePreVoterRecordFromDb(id) {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  if (!id) throw new Error('A pre-voter record id is required.');
  await col.deleteOne({ _id: String(id) });
  return true;
}

async function listPreVoterRecordsFromDb() {
  const col = await getPreVoterlistCollection();
  if (!col) throw new Error('Database is not configured. Set MONGODB_URI in the deployment environment.');
  await col.updateMany(
    {
      $or: [
        { VoterlistServerRegisteredStatus: { $exists: false } },
        { VoterlistServerRegisteredStatus: null },
        { VoterlistServerRegisteredStatus: '' }
      ]
    },
    { $set: { VoterlistServerRegisteredStatus: 'Not Done' } }
  );
  return col
    .find({})
    .sort({ updatedAt: -1 })
    .toArray();
}

module.exports = {
  getMongoClient,
  getNidFormCollection,
  getPreVoterlistCollection,
  getPortalSessionFromDb,
  getPortalSessionFromDbStatus,
  savePortalSessionToDb,
  getUiPrefsFromDb,
  saveUiPrefsToDb,
  listRecordsFromDb,
  getRecordByIdFromDb,
  upsertRecordToDb,
  deleteRecordFromDb,
  getPreVoterRecordById,
  getPreVoterRecordByRequestNumber,
  upsertPreVoterRecordToDb,
  updatePreVoterRecordFields,
  listPreVoterRecordsFromDb,
  deletePreVoterRecordFromDb,
};
