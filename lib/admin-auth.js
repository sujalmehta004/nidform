'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const { getNidFormCollection, getUiPrefsFromDb } = require('./mongo');

const scrypt = promisify(crypto.scrypt);
const COOKIE_NAME = 'nid_workspace_session';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365 * 10;
const AUTH_CONFIG_ID = 'studio_admin_auth';
const SESSION_DOC_TYPE = 'studio_admin_session';
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function getCookieValue(req, name) {
  const raw = req && req.headers && req.headers.cookie ? req.headers.cookie : '';
  const entry = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : '';
}

function makePasswordHash(password) {
  const salt = crypto.randomBytes(16);
  return scrypt(password, salt, 64, SCRYPT_OPTIONS).then((derived) => ({
    salt: salt.toString('hex'),
    hash: derived.toString('hex')
  }));
}

async function passwordMatches(password, savedHash) {
  if (!password || !savedHash || !savedHash.salt || !savedHash.hash) return false;
  const expected = Buffer.from(savedHash.hash, 'hex');
  const actual = await scrypt(password, Buffer.from(savedHash.salt, 'hex'), expected.length, SCRYPT_OPTIONS);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function hasBootstrapPasswords() {
  return Boolean(process.env.NID_APP_LOGIN_PASSWORD && process.env.NID_ADMIN_SETTINGS_PASSWORD);
}

async function getCollection() {
  const collection = await getNidFormCollection();
  if (!collection) {
    const error = new Error('Database is unavailable. Check MONGODB_URI and the MongoDB connection.');
    error.code = 'AUTH_SERVICE_UNAVAILABLE';
    throw error;
  }
  return collection;
}

async function getOrCreateAuthConfig(collection) {
  let config = await collection.findOne({ _id: AUTH_CONFIG_ID, docType: 'studio_admin_auth' });
  if (config) return config;
  if (!hasBootstrapPasswords()) {
    const error = new Error('Workspace passwords are not configured on the server.');
    error.code = 'AUTH_NOT_CONFIGURED';
    throw error;
  }
  if (process.env.NID_APP_LOGIN_PASSWORD.length < 12 || process.env.NID_ADMIN_SETTINGS_PASSWORD.length < 12) {
    const error = new Error('Configure both server passwords with at least 12 characters.');
    error.code = 'AUTH_NOT_CONFIGURED';
    throw error;
  }

  const [loginPasswordHash, settingsPasswordHash] = await Promise.all([
    makePasswordHash(process.env.NID_APP_LOGIN_PASSWORD),
    makePasswordHash(process.env.NID_ADMIN_SETTINGS_PASSWORD)
  ]);
  const initialConfig = {
    _id: AUTH_CONFIG_ID,
    docType: 'studio_admin_auth',
    loginPasswordHash,
    settingsPasswordHash,
    credentialVersion: 1,
    updatedAt: new Date().toISOString()
  };
  try {
    await collection.insertOne(initialConfig);
    config = initialConfig;
  } catch (error) {
    if (error.code !== 11000) throw error;
    config = await collection.findOne({ _id: AUTH_CONFIG_ID, docType: 'studio_admin_auth' });
  }
  if (!config) throw new Error('Could not initialize workspace authentication.');
  return config;
}

function appendCookie(res, value, req, maxAge = COOKIE_MAX_AGE_SECONDS) {
  const secure = process.env.NODE_ENV === 'production' || Boolean(req && req.headers && req.headers['x-forwarded-proto'] === 'https');
  const parts = [`${COOKIE_NAME}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (secure) parts.push('Secure');
  if (maxAge > 0) parts.push(`Max-Age=${maxAge}`);
  else parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getSessionId(token) {
  return `studio_admin_session_${crypto.createHash('sha256').update(token).digest('hex')}`;
}

function getDeviceDisplayName(session) {
  return String((session && session.deviceName) || '').trim() ||
    String((session && session.userAgent) || 'Unknown device').slice(0, 180);
}

async function createSession(req, res, collection, config) {
  const token = crypto.randomBytes(32).toString('base64url');
  const userAgent = String(req.headers['user-agent'] || 'Unknown device').slice(0, 180);
  const workspaceConfig = await getUiPrefsFromDb();
  const session = {
    _id: getSessionId(token),
    docType: SESSION_DOC_TYPE,
    deviceId: crypto.randomUUID(),
    deviceName: '',
    userAgent,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    credentialVersion: config.credentialVersion,
    settingsUnlocked: false,
    ...(workspaceConfig ? {
      workspaceConfig,
      configVersion: workspaceConfig.configVersion || 1,
      configUpdatedAt: workspaceConfig.updatedAt || new Date().toISOString()
    } : {})
  };
  await collection.insertOne(session);
  appendCookie(res, token, req);
  return session;
}

async function getAuthContext(req, { requireAdmin = false } = {}) {
  const token = getCookieValue(req, COOKIE_NAME);
  if (!token) return null;
  const collection = await getCollection();
  const config = await collection.findOne({ _id: AUTH_CONFIG_ID, docType: 'studio_admin_auth' });
  if (!config) return null;
  const session = await collection.findOne({ _id: getSessionId(token), docType: SESSION_DOC_TYPE });
  if (!session || session.credentialVersion !== config.credentialVersion) return null;
  if (requireAdmin && !session.settingsUnlocked) return null;
  return { collection, config, session };
}

async function requireAppLogin(req, res) {
  try {
    const context = await getAuthContext(req);
    if (context) {
      const lastSeen = Date.parse(context.session.lastSeenAt || '');
      if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 5 * 60 * 1000) {
        await context.collection.updateOne(
          { _id: context.session._id, credentialVersion: context.config.credentialVersion },
          { $set: { lastSeenAt: new Date().toISOString() } }
        );
        appendCookie(res, getCookieValue(req, COOKIE_NAME), req);
      }
      return false;
    }
    const secure = process.env.NODE_ENV === 'production' || Boolean(req.headers && req.headers['x-forwarded-proto'] === 'https');
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, authRequired: true, error: 'Sign in to continue.' }));
    return true;
  } catch {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      ok: false,
      authRequired: true,
      error: 'Authentication service unavailable. Check MONGODB_URI and MongoDB connectivity.'
    }));
    return true;
  }
}

async function getLoginStatus(req) {
  let configured = false;
  try {
    const collection = await getCollection();
    const config = await collection.findOne({ _id: AUTH_CONFIG_ID, docType: 'studio_admin_auth' });
    configured = Boolean(config || hasBootstrapPasswords());
    const context = await getAuthContext(req);
    if (!context) return { configured, authenticated: false, settingsUnlocked: false };
    await collection.updateOne(
      { _id: context.session._id },
      {
        $set: { lastSeenAt: new Date().toISOString(), settingsUnlocked: false },
        $unset: { settingsUnlockedAt: '' }
      }
    );
    const workspaceConfig = (await getUiPrefsFromDb()) || context.session.workspaceConfig || null;
    if (workspaceConfig && workspaceConfig.configVersion !== context.session.configVersion) {
      await collection.updateOne(
        { _id: context.session._id },
        {
          $set: {
            workspaceConfig,
            configVersion: workspaceConfig.configVersion || 1,
            configUpdatedAt: workspaceConfig.updatedAt || new Date().toISOString()
          }
        }
      );
    }
    return {
      configured,
      authenticated: true,
      settingsUnlocked: false,
      deviceId: context.session.deviceId,
      deviceName: getDeviceDisplayName(context.session),
      userAgent: context.session.userAgent || '',
      workspaceConfig
    };
  } catch (error) {
    return {
      configured,
      authenticated: false,
      settingsUnlocked: false,
      error: error.code === 'AUTH_NOT_CONFIGURED' || error.code === 'AUTH_SERVICE_UNAVAILABLE'
        ? error.message
        : 'Workspace authentication is unavailable.'
    };
  }
}

async function login(req, res, password) {
  if (typeof password !== 'string' || password.length > 1024) {
    return { ok: false, status: 400, error: 'Enter a valid workspace password.' };
  }
  const collection = await getCollection();
  const config = await getOrCreateAuthConfig(collection);
  if (!(await passwordMatches(password, config.loginPasswordHash))) {
    return { ok: false, status: 401, error: 'That password did not match. Please try again.' };
  }
  const session = await createSession(req, res, collection, config);
  return {
    ok: true,
    deviceId: session.deviceId,
    deviceName: getDeviceDisplayName(session),
    userAgent: session.userAgent || ''
  };
}

async function verifyLoginPassword(password) {
  if (typeof password !== 'string' || password.length > 1024) {
    return { ok: false, status: 400, error: 'Enter your workspace password to confirm deletion.' };
  }
  const collection = await getCollection();
  const config = await getOrCreateAuthConfig(collection);
  if (!(await passwordMatches(password, config.loginPasswordHash))) {
    return { ok: false, status: 401, error: 'That password did not match. No records were deleted.' };
  }
  return { ok: true };
}

async function unlockSettings(req, password) {
  if (typeof password !== 'string' || password.length > 1024) {
    return { ok: false, status: 400, error: 'Enter a valid administrator password.' };
  }
  const context = await getAuthContext(req);
  if (!context) return { ok: false, status: 401, error: 'Your workspace session has expired. Sign in again.' };
  if (!(await passwordMatches(password, context.config.settingsPasswordHash))) {
    return { ok: false, status: 401, error: 'That administrator password did not match.' };
  }
  await context.collection.updateOne(
    { _id: context.session._id, docType: SESSION_DOC_TYPE },
    { $set: { settingsUnlocked: true, settingsUnlockedAt: new Date().toISOString() } }
  );
  return { ok: true };
}

async function changeLoginPassword(req, res, { currentPassword, newPassword }) {
  const context = await getAuthContext(req, { requireAdmin: true });
  if (!context) return { ok: false, status: 401, error: 'Unlock administrator controls and sign in again.' };
  if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 1024) {
    return { ok: false, status: 400, error: 'Use a new password between 12 and 1024 characters.' };
  }
  if (!(await passwordMatches(currentPassword, context.config.loginPasswordHash))) {
    return { ok: false, status: 401, error: 'The current workspace password did not match.' };
  }
  const loginPasswordHash = await makePasswordHash(newPassword);
  const updated = await context.collection.updateOne(
    { _id: AUTH_CONFIG_ID, credentialVersion: context.config.credentialVersion },
    { $set: { loginPasswordHash, updatedAt: new Date().toISOString() }, $inc: { credentialVersion: 1 } }
  );
  if (updated.matchedCount !== 1) {
    return { ok: false, status: 409, error: 'Workspace credentials changed in another session. Refresh and try again.' };
  }
  await context.collection.deleteMany({ docType: SESSION_DOC_TYPE });
  appendCookie(res, '', req, 0);
  return { ok: true };
}

async function changeSettingsPassword(req, { currentPassword, newPassword }) {
  const context = await getAuthContext(req, { requireAdmin: true });
  if (!context) return { ok: false, status: 401, error: 'Unlock administrator controls and sign in again.' };
  if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 1024) {
    return { ok: false, status: 400, error: 'Use a new password between 12 and 1024 characters.' };
  }
  if (!(await passwordMatches(currentPassword, context.config.settingsPasswordHash))) {
    return { ok: false, status: 401, error: 'The current administrator password did not match.' };
  }
  const settingsPasswordHash = await makePasswordHash(newPassword);
  const updated = await context.collection.updateOne(
    { _id: AUTH_CONFIG_ID, credentialVersion: context.config.credentialVersion },
    { $set: { settingsPasswordHash, updatedAt: new Date().toISOString() } }
  );
  if (updated.matchedCount !== 1) {
    return { ok: false, status: 409, error: 'Workspace credentials changed in another session. Refresh and try again.' };
  }
  await context.collection.updateMany(
    { docType: SESSION_DOC_TYPE, credentialVersion: context.config.credentialVersion },
    { $set: { settingsUnlocked: false }, $unset: { settingsUnlockedAt: '' } }
  );
  return { ok: true };
}

async function listDevices(req) {
  const context = await getAuthContext(req, { requireAdmin: true });
  if (!context) return { ok: false, status: 401, error: 'Administrator controls are locked.' };
  const devices = await context.collection.find(
    { docType: SESSION_DOC_TYPE, credentialVersion: context.config.credentialVersion },
    { projection: { _id: 0, deviceId: 1, deviceName: 1, userAgent: 1, createdAt: 1, lastSeenAt: 1, settingsUnlocked: 1 } }
  ).sort({ lastSeenAt: -1 }).toArray();
  return { ok: true, devices, currentDeviceId: context.session.deviceId };
}

async function renameDevice(req, deviceId, deviceName) {
  const context = await getAuthContext(req, { requireAdmin: true });
  if (!context) return { ok: false, status: 401, error: 'Administrator controls are locked.' };
  const name = String(deviceName || '').trim();
  if (!deviceId) return { ok: false, status: 400, error: 'Choose a device to rename.' };
  if (!name || [...name].length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    return { ok: false, status: 400, error: 'Enter a device name between 1 and 60 characters.' };
  }
  const result = await context.collection.updateOne(
    { docType: SESSION_DOC_TYPE, credentialVersion: context.config.credentialVersion, deviceId },
    { $set: { deviceName: name } }
  );
  if (result.matchedCount !== 1) {
    return { ok: false, status: 404, error: 'That signed-in device is no longer active.' };
  }
  return { ok: true, deviceId, deviceName: name, currentDevice: deviceId === context.session.deviceId };
}

async function getCurrentDeviceInfo(req) {
  const context = await getAuthContext(req);
  if (!context) return null;
  return {
    deviceId: context.session.deviceId,
    deviceName: getDeviceDisplayName(context.session),
    userAgent: String(context.session.userAgent || '')
  };
}

async function revokeDevice(req, deviceId) {
  const context = await getAuthContext(req, { requireAdmin: true });
  if (!context) return { ok: false, status: 401, error: 'Administrator controls are locked.' };
  if (!deviceId) return { ok: false, status: 400, error: 'Choose a device to revoke.' };
  const result = await context.collection.deleteOne({ docType: SESSION_DOC_TYPE, deviceId });
  return { ok: true, revoked: result.deletedCount > 0, currentDevice: deviceId === context.session.deviceId };
}

function clearSession(req, res) {
  appendCookie(res, '', req, 0);
}

module.exports = {
  COOKIE_NAME,
  requireAppLogin,
  getLoginStatus,
  login,
  verifyLoginPassword,
  getAuthContext,
  unlockSettings,
  changeLoginPassword,
  changeSettingsPassword,
  listDevices,
  renameDevice,
  getCurrentDeviceInfo,
  revokeDevice,
  clearSession
};
