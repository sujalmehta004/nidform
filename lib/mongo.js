'use strict';

const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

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
      const key = trimmed.slice(0, eq).trim();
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

  if (!global._nidMongoClientPromise) {
    const client = new MongoClient(uri, {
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
    return doc ? { showStats: doc.showStats !== undefined ? Boolean(doc.showStats) : true } : null;
  } catch {
    return null;
  }
}

async function saveUiPrefsToDb(prefs) {
  try {
    const col = await getNidFormCollection();
    if (!col) return false;
    await col.updateOne(
      { _id: 'studio_ui_prefs' },
      {
        $set: {
          docType: 'ui_prefs',
          showStats: Boolean(prefs && prefs.showStats),
          updatedAt: new Date().toISOString(),
        },
      },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
  }
}

async function listRecordsFromDb() {
  try {
    const col = await getNidFormCollection();
    if (!col) return null;
    const docs = await col
      .find({ docType: 'record' })
      .sort({ updatedAt: -1 })
      .limit(200)
      .toArray();
    return docs.map(({ _id, docType, ...rest }) => rest);
  } catch {
    return null;
  }
}

async function upsertRecordToDb(record) {
  try {
    const col = await getNidFormCollection();
    if (!col || !record || !record.id) return false;
    const { _id, ...clean } = record;
    await col.updateOne(
      { _id: String(record.id) },
      { $set: { ...clean, docType: 'record' } },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
  }
}

async function deleteRecordFromDb(id) {
  try {
    const col = await getNidFormCollection();
    if (!col || !id) return false;
    await col.deleteOne({ _id: String(id), docType: 'record' });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  getMongoClient,
  getNidFormCollection,
  getPortalSessionFromDb,
  savePortalSessionToDb,
  getUiPrefsFromDb,
  saveUiPrefsToDb,
  listRecordsFromDb,
  upsertRecordToDb,
  deleteRecordFromDb,
};

