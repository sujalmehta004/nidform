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

async function getUiPrefsFromDb() {
  try {
    const col = await getNidFormCollection();
    if (!col) return null;
    const doc = await col.findOne({ _id: 'studio_ui_prefs', docType: 'ui_prefs' });
    return {
      showStats: doc && doc.showStats !== undefined ? Boolean(doc.showStats) : true,
      tableColumns: doc && Array.isArray(doc.tableColumns) ? doc.tableColumns : null,
      defaultAppointmentLocation: doc && typeof doc.defaultAppointmentLocation === 'string'
        ? doc.defaultAppointmentLocation
        : null,
      smoothStepScroll: doc && doc.smoothStepScroll !== undefined
        ? Boolean(doc.smoothStepScroll)
        : null
    };
  } catch {
    return null;
  }
}

async function saveUiPrefsToDb(prefs) {
  try {
    const col = await getNidFormCollection();
    if (!col) return false;
    const updates = { docType: 'ui_prefs', updatedAt: new Date().toISOString() };
    if (prefs && prefs.showStats !== undefined) updates.showStats = Boolean(prefs.showStats);
    if (prefs && Array.isArray(prefs.tableColumns)) updates.tableColumns = prefs.tableColumns;
    if (prefs && typeof prefs.defaultAppointmentLocation === 'string') {
      updates.defaultAppointmentLocation = prefs.defaultAppointmentLocation;
    }
    if (prefs && prefs.smoothStepScroll !== undefined) updates.smoothStepScroll = Boolean(prefs.smoothStepScroll);
    await col.updateOne(
      { _id: 'studio_ui_prefs' },
      { $set: updates },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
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

module.exports = {
  getMongoClient,
  getNidFormCollection,
  getPortalSessionFromDb,
  getPortalSessionFromDbStatus,
  savePortalSessionToDb,
  getUiPrefsFromDb,
  saveUiPrefsToDb,
  listRecordsFromDb,
  upsertRecordToDb,
  deleteRecordFromDb,
};
