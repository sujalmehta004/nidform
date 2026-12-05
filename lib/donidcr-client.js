'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { getPortalSessionFromDb } = require('./mongo');

const DEFAULT_BASE_URL = 'https://enrollment.donidcr.gov.np/PreEnrollment';
const SESSION_COOKIE_NAME = 'nid_upstream_session';
const SESSION_SECRET = process.env.NID_SESSION_SECRET || 'nid-studio-stateless-session-key-v1';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

function applyCors(req, res) {
  const origin = req && req.headers && req.headers.origin ? req.headers.origin : '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-nid-session, X-Requested-With');
  if (req && req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

function getBaseUrl() {
  return (process.env.DONIDCR_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function getBaseOrigin() {
  const url = new URL(getBaseUrl());
  return url.origin;
}

function signPayload(encoded) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
}

function encodeSessionJar(jar) {
  const clean = {};
  for (const [k, v] of Object.entries(jar || {})) {
    if (k && typeof v === 'string' && v.length > 0) {
      clean[k] = v;
    }
  }
  const encoded = Buffer.from(JSON.stringify(clean), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

function decodeSessionJar(token) {
  if (!token || typeof token !== 'string') return {};
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return {};
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (signPayload(encoded) !== sig) return {};
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseRequestCookies(req) {
  const header = req && req.headers ? req.headers.cookie || '' : '';
  const map = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) map[key] = decodeURIComponent(val);
  }
  return map;
}

function parseSessionInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return {};

  // 1. Try signed base64url token ("payload.sig")
  const decodedToken = decodeSessionJar(raw);
  if (Object.keys(decodedToken).length > 0) {
    return decodedToken;
  }

  // 2. Try JSON object {"JSESSIONID": "...", "SERVERID": "..."}
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        const clean = {};
        for (const [k, v] of Object.entries(obj)) {
          if (k && typeof v === 'string' && v.trim()) clean[k.trim()] = v.trim();
        }
        if (Object.keys(clean).length > 0) return clean;
      }
    } catch {
      // fall through
    }
  }

  // 3. Parse raw Cookie string ("JSESSIONID=...; SERVERID=...")
  const jar = {};
  for (const part of raw.replace(/^Cookie:\s*/i, '').split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key && val) jar[key] = val;
  }
  return jar;
}

async function verifySessionAlive(jar) {
  if (!jar || !Object.keys(jar).length) {
    return { alive: false, jar: jar || {}, status: 0 };
  }
  const dashRes = await upstreamFetch(
    '/dashBoard',
    {
      method: 'GET',
      refererPath: '/enterOtp',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'manual',
    },
    jar
  );
  const nextJar = dashRes.jar;
  const html = dashRes.text || '';
  const redirectedToLogin =
    dashRes.status >= 300 &&
    dashRes.status < 400 &&
    /enterMobileNumber|enterUserId|login|^\/?PreEnrollment\/?$/i.test(dashRes.location || '');
  const looksLikeLoginPage = /enterMobileNumber|enterUserId|class=["']mobilefield/i.test(html);
  const alive = dashRes.status === 200 && !redirectedToLogin && !looksLikeLoginPage;
  return { alive, jar: nextJar, status: dashRes.status };
}

function getSessionJarFromReq(req) {
  const cookies = parseRequestCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return decodeSessionJar(cookies[SESSION_COOKIE_NAME]);
  }
  const headerToken = req && req.headers ? req.headers['x-nid-session'] : '';
  if (typeof headerToken === 'string' && headerToken) {
    return decodeSessionJar(headerToken);
  }
  return {};
}

async function resolveSessionJar(req) {
  const reqJar = getSessionJarFromReq(req);
  if (Object.keys(reqJar).length > 0) {
    return { jar: reqJar, dbSession: null };
  }
  const dbSession = await getPortalSessionFromDb();
  if (dbSession && dbSession.verified) {
    const dbJar =
      dbSession.cookies && Object.keys(dbSession.cookies).length > 0
        ? dbSession.cookies
        : parseSessionInput(dbSession.sessionToken || dbSession.cookieString || '');
    if (Object.keys(dbJar).length > 0) {
      return { jar: dbJar, dbSession };
    }
  }
  return { jar: {}, dbSession };
}

function attachSessionCookie(res, jar, req) {
  const token = encodeSessionJar(jar);
  const isHttps =
    (req && req.headers && req.headers['x-forwarded-proto'] === 'https') ||
    Boolean(req && req.socket && req.socket.encrypted);

  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=7200',
  ];
  if (isHttps) attrs.push('Secure');

  res.setHeader('Set-Cookie', attrs.join('; '));
  return token;
}

function clearSessionCookie(res, req) {
  const isHttps =
    (req && req.headers && req.headers['x-forwarded-proto'] === 'https') ||
    Boolean(req && req.socket && req.socket.encrypted);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function extractSetCookies(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  if (!single) return [];
  // Split combined Set-Cookie headers safely (avoid splitting Expires=Mon, 01 Jan ...)
  return single.split(/,(?=\s*[A-Za-z0-9_.-]+=)/g);
}

function mergeSetCookies(jar, response) {
  const next = { ...jar };
  const rawList = extractSetCookies(response.headers);
  for (const raw of rawList) {
    const firstPart = String(raw).split(';')[0] || '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (name) {
      next[name] = val;
    }
  }
  return next;
}

function formatCookieHeader(jar) {
  return Object.entries(jar || {})
    .filter(([, v]) => typeof v === 'string' && v.length > 0)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function upstreamFetch(path, options = {}, jar = {}) {
  const baseUrl = getBaseUrl();
  const origin = getBaseOrigin();
  let url;
  if (path.startsWith('http')) {
    url = path;
  } else if (options.useRootOrigin) {
    url = `${origin}${path.startsWith('/') ? path : `/${path}`}`;
  } else {
    url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  const headers = {
    'User-Agent': BROWSER_USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Ch-Ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'Sec-Ch-Ua-Mobile': '?0',
    'Sec-Ch-Ua-Platform': '"macOS"',
    ...(options.headers || {}),
  };

  if (options.refererUrl) {
    headers.Referer = options.refererUrl;
  } else if (options.refererPath) {
    headers.Referer = `${baseUrl}${options.refererPath.startsWith('/') ? options.refererPath : `/${options.refererPath}`}`;
  }
  if (options.method && options.method.toUpperCase() === 'POST') {
    headers.Origin = origin;
  }

  const cookieStr = formatCookieHeader(jar);
  if (cookieStr) {
    headers.Cookie = cookieStr;
  }

  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body,
    redirect: options.redirect || 'manual',
  });

  const updatedJar = mergeSetCookies(jar, response);
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    location: response.headers.get('location') || '',
    text,
    jar: updatedJar,
  };
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return req.body ? JSON.parse(req.body) : {};
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function extractRequestNumberFromFormHtml(html) {
  if (!html) return '';
  const patterns = [
    /name=["']requestNumber["'][^>]*value=["']([^"']+)["']/i,
    /value=["']([^"']+)["'][^>]*name=["']requestNumber["']/i,
    /id=["']requestNumber["'][^>]*value=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match && match[1] && match[1] !== 'newEnrollment') {
      return match[1].trim();
    }
  }
  return '';
}

function toAsciiDigits(str) {
  const dev = '०१२३४५६७८९';
  return String(str == null ? '' : str).replace(/[०-९]/g, (ch) => String(dev.indexOf(ch)));
}

function toDevanagariDigits(str) {
  const dev = '०१२३४५६७८९';
  return String(str == null ? '' : str).replace(/[0-9]/g, (d) => dev[Number(d)]);
}

function formatWardDevanagari(val) {
  const ascii = toAsciiDigits(val).replace(/\D/g, '');
  if (!ascii) return '';
  const padded = ascii.length === 1 ? `0${ascii}` : ascii;
  return toDevanagariDigits(padded);
}

function extractFormMetadataFromHtml(html) {
  const requestNumber = extractRequestNumberFromFormHtml(html);
  const holidays = new Set();
  const locations = [];
  if (!html) return { requestNumber, holidays: [], locations, holidayEndpoint: '' };

  // Check hidden inputs or JS snippets mentioning holiday / disabledDates
  const hiddenMatches = html.matchAll(/<input[^>]+(?:id|name)=["'][^"']*holiday[^"']*["'][^>]*value=["']([^"']*)["']/gi);
  for (const m of hiddenMatches) {
    for (const dt of String(m[1]).matchAll(/\d{4}-\d{2}-\d{2}|[०-९]{4}-[०-९]{2}-[०-९]{2}/g)) {
      holidays.add(toAsciiDigits(dt[0]));
    }
  }

  // Scan script blocks mentioning holiday / disableDate / offDays
  const scriptMatches = html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi);
  let holidayEndpoint = '';
  for (const sm of scriptMatches) {
    const script = sm[1] || '';
    if (/holiday|disableDate|disabledDates|publicHoliday/i.test(script)) {
      for (const dt of script.matchAll(/\b\d{4}-\d{2}-\d{2}\b|[०-९]{4}-[०-९]{2}-[०-९]{2}/g)) {
        holidays.add(toAsciiDigits(dt[0]));
      }
      const epMatch = script.match(/["']([A-Za-z0-9_./-]*(?:holiday|Holiday)[A-Za-z0-9_./-]*)["']/);
      if (epMatch && epMatch[1] && !epMatch[1].endsWith('.js')) {
        holidayEndpoint = epMatch[1];
      }
    }
  }

  // Extract live appointmentLocation options if present
  const apSelectMatch = html.match(/<select[^>]+id=["']appointmentLocation["'][^>]*>([\s\S]*?)<\/select>/i);
  if (apSelectMatch) {
    for (const om of apSelectMatch[1].matchAll(/<option[^>]*value=["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi)) {
      const val = om[1].trim();
      const label = decodeHtmlEntities(om[2].replace(/<[^>]+>/g, '').trim());
      if (val) locations.push([val, label]);
    }
  }

  return {
    requestNumber,
    holidays: Array.from(holidays),
    locations,
    holidayEndpoint,
  };
}

function extractPortalErrorFromHtml(html) {
  if (!html) return { action: '', message: '' };
  const actionMatch = html.match(/id=["']action["'][^>]*value=["']([^"']*)["']/i);
  const action = actionMatch && actionMatch[1] ? actionMatch[1].trim() : '';

  const swalTextMatch = html.match(/swal\s*\(\s*\{[\s\S]*?text\s*:\s*["']([^"']+)["']/i);
  const swalTitleMatch = html.match(/swal\s*\(\s*\{[\s\S]*?title\s*:\s*["']([^"']+)["']/i);
  const swalSimpleMatch = html.match(/swal\s*\(\s*["']([^"']+)["']\s*(?:,\s*["']([^"']+)["'])?/i);

  let message = '';
  if (swalTextMatch && swalTextMatch[1]) {
    message = swalTitleMatch && swalTitleMatch[1] ? `${swalTitleMatch[1]}: ${swalTextMatch[1]}` : swalTextMatch[1];
  } else if (swalSimpleMatch && swalSimpleMatch[1]) {
    message = swalSimpleMatch[2] ? `${swalSimpleMatch[1]}: ${swalSimpleMatch[2]}` : swalSimpleMatch[1];
  }

  if (!message) {
    const alertMatch = html.match(/class=["'][^"']*(?:alert-danger|error-msg|text-danger|error)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|p|span|li)>/i);
    if (alertMatch && alertMatch[1]) {
      message = decodeHtmlEntities(alertMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }
  }

  if (!message && action && action !== 'null') {
    message = `Portal action code: ${action}`;
  }

  return { action, message };
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractReceiptData(html) {
  if (!html) return null;
  const patterns = [
    /id=["']receiptData["'][^>]*value='([^']*)'/i,
    /id=["']receiptData["'][^>]*value="([^"]*)"/i,
    /value='([^']*)'[^>]*id=["']receiptData["']/i,
    /value="([^"]*)"[^>]*id=["']receiptData["']/i,
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match && match[1]) {
      const rawJson = decodeHtmlEntities(match[1].trim());
      try {
        return JSON.parse(rawJson);
      } catch {
        return rawJson;
      }
    }
  }
  return null;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let _cachedLookupTables = null;
function getLookupTables() {
  if (_cachedLookupTables) return _cachedLookupTables;
  const tables = {
    states: new Map(),
    districts: new Map(),
    muns: new Map(),
    locations: new Map(),
  };
  try {
    const dataPath = path.join(__dirname, '..', 'js', 'data.js');
    const code = fs.readFileSync(dataPath, 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(code, sandbox);
    const D = sandbox.window.NID_DATA || {};
    (D.states || []).forEach((s) => tables.states.set(String(s.value), s.label));
    (D.districts || []).forEach((d) => tables.districts.set(String(d.value), d.label));
    Object.values(D.localLevelsByDistrict || {}).forEach((arr) => {
      (arr || []).forEach((item) => {
        if (Array.isArray(item)) tables.muns.set(String(item[0]), item[1]);
      });
    });
    (D.appointmentLocations || []).forEach(([k, v]) => tables.locations.set(String(k), v));
  } catch {
    // fallback empty maps
  }
  _cachedLookupTables = tables;
  return tables;
}

function extractNepaliPart(label) {
  const s = String(label || '').trim();
  if (!s) return '';
  const idx = s.indexOf('/');
  return idx >= 0 ? s.slice(idx + 1).trim() : s;
}

function resolveReceiptDisplayMap(receiptData, fallback = {}) {
  const d = Object.assign({}, fallback || {}, receiptData && typeof receiptData === 'object' ? receiptData : {});
  const t = getLookupTables();

  const GENDER_MAP = { M: 'Male', F: 'Female', O: 'Other' };
  const MARITAL_MAP = {
    '1': 'विवाहित',
    '2': 'अविवाहित',
    '3': 'बिदुर/बिदुवा',
    '4': 'सम्बन्ध विच्छेद',
    '5': 'छुट्टिएको',
  };
  const CC_TYPE_MAP = {
    '1': 'वंशज',
    '2': 'अङ्गिकृत',
    '3': 'वैवाहिक अङ्गिकृत',
    '4': 'जन्मको आधारमा',
    '5': 'सम्मानार्थ',
  };

  const stateLabel = (v) => extractNepaliPart(t.states.get(String(v || '')) || '');
  const distLabel = (v) => extractNepaliPart(t.districts.get(String(v || '')) || '');
  const munLabel = (v) => extractNepaliPart(t.muns.get(String(v || '')) || '');
  const fullName = (p) =>
    [d[`${p}FirstNameLoc`], d[`${p}MiddleNameLoc`], d[`${p}LastNameLoc`]].filter(Boolean).join(' ').trim();

  const apLocRaw = d.appointmentLocationCode || d.appointmentLocation || '';
  const apLocResolved = t.locations.has(String(apLocRaw))
    ? extractNepaliPart(t.locations.get(String(apLocRaw)))
    : apLocRaw;

  const map = {
    requestNumber: d.requestNumber || '',
    firstNameLoc: d.firstNameLoc || '',
    middleNameLoc: d.middleNameLoc || '',
    lastNameLoc: d.lastNameLoc || '',
    firstName: d.firstName || '',
    middleName: d.middleName || '',
    lastName: d.lastName || '',
    dobLoc: d.dobLoc || '',
    dob: d.dob || '',
    gender: GENDER_MAP[String(d.gender || '')] || d.gender || '',
    mobilePhone: d.mobilePhone || '',
    maritalStatus: MARITAL_MAP[String(d.maritalStatus || '')] || d.maritalStatus || '',
    ccNumberLoc: d.ccNumberLoc || '',
    ccIssuingDateLoc: d.ccIssuingDateLoc || '',
    ccIssuingDistrict: distLabel(d.ccIssuingDistrict),
    ccType: CC_TYPE_MAP[String(d.ccType || '')] || d.ccType || '',
    permState: stateLabel(d.permState),
    permDistrict: distLabel(d.permDistrict),
    permRurMun: munLabel(d.permRurMun),
    permWardLoc: d.permWardLoc || '',
    permVillageTolLoc: d.permVillageTolLoc || '',
    tempState: stateLabel(d.tempState),
    tempDistrict: distLabel(d.tempDistrict),
    tempRurMun: munLabel(d.tempRurMun),
    tempWardLoc: d.tempWardLoc || '',
    tempVillageTolLoc: d.tempVillageTolLoc || '',
    fatherName: d.fatherStatus === '1' || !d.fatherStatus ? fullName('father') : '',
    motherName: d.fatherStatus === '1' || !d.fatherStatus ? fullName('mother') : '',
    spouseName: ['1', '3', '5'].includes(String(d.maritalStatus || '')) ? fullName('spouse') : '',
    guardianName: d.fatherStatus === '2' ? fullName('guardian') : '',
    fatherCCNumberLoc: d.fatherCCNumberLoc || '',
    motherCCNumberLoc: d.motherCCNumberLoc || '',
    spouseCCNumberLoc: d.spouseCCNumberLoc || '',
    fatherNinLoc: d.fatherNinLoc || '',
    motherNinLoc: d.motherNinLoc || '',
    spouseNinLoc: d.spouseNinLoc || '',
    fatherState: stateLabel(d.fatherState),
    motherState: stateLabel(d.motherState),
    spouseState: stateLabel(d.spouseState),
    fatherDistrict: distLabel(d.fatherDistrict),
    motherDistrict: distLabel(d.motherDistrict),
    spouseDistrict: distLabel(d.spouseDistrict),
    fatherRurMun: munLabel(d.fatherRurMun),
    motherRurMun: munLabel(d.motherRurMun),
    spouseRurMun: munLabel(d.spouseRurMun),
    fatherWardLoc: d.fatherWardLoc || '',
    motherWardLoc: d.motherWardLoc || '',
    spouseWardLoc: d.spouseWardLoc || '',
    fatherForeignAddressLoc: d.fatherForeignAddressLoc || '',
    motherForeignAddressLoc: d.motherForeignAddressLoc || '',
    spouseForeignAddressLoc: d.spouseForeignAddressLoc || '',
    appointmentLocation: apLocResolved,
    appointmentDate: d.appointmentDate || '',
    appointmentTime: d.appointmentTime || d.appointmentTimeSlot || '',
  };

  return { resolved: map, raw: d };
}

function prepareSelfContainedReceiptHtml(rawHtml, fallback = {}) {
  const baseUrl = getBaseUrl();
  const receiptData = extractReceiptData(rawHtml);
  const { resolved } = resolveReceiptDisplayMap(receiptData, fallback);

  // If upstream returned full HTML with receipt markup, strip CORS-blocked receipt.js AJAX lookups
  // and hydrate every field (gender, citizenship type, districts, municipalities, etc.) synchronously.
  if (rawHtml && /<html[\s>]/i.test(rawHtml)) {
    let html = rawHtml;
    if (!/<base\s/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n  <base href="${baseUrl}/">`);
    }

    // Remove remote js/receipt.js so it does not fail CORS $.getJSON or overwrite pre-hydrated text
    html = html.replace(/<script[^>]*src=["'][^"']*receipt\.js["'][^>]*>\s*<\/script>/gi, '');

    const toolbar = `
<style>
  @media print {
    .nid-download-toolbar, .close_button, .print_button { display: none !important; }
    * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  }
  .nid-download-toolbar {
    position: sticky; top: 0; z-index: 9999;
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 18px; background: #0f2544; color: #fff;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px; box-shadow: 0 2px 8px rgba(0,0,0,0.18);
  }
  .nid-download-toolbar button {
    background: #2563eb; color: #fff; border: 0; border-radius: 6px;
    padding: 7px 14px; font-weight: 600; cursor: pointer; font-size: 13px;
  }
  .nid-download-toolbar button:hover { background: #1d4ed8; }
</style>
<div class="nid-download-toolbar">
  <span><strong>NID Pre-Enrollment Receipt</strong> — Reference: ${escapeHtml(resolved.requestNumber || '')}</span>
  <button type="button" onclick="window.print()">Print / Save as PDF</button>
</div>`;
    if (/<body[^>]*>/i.test(html)) {
      html = html.replace(/<body([^>]*)>/i, `<body$1>${toolbar}`);
    }

    const hydrationScript = `
<script>
(function () {
  var map = ${JSON.stringify(resolved).replace(/</g, '\\u003c')};
  Object.keys(map).forEach(function (id) {
    var el = document.getElementById(id);
    if (el && map[id] !== undefined && map[id] !== null && String(map[id]) !== '') {
      el.textContent = String(map[id]);
    }
  });
  var act = document.getElementById('action');
  if (act) {
    var rd = document.getElementById('receiptData');
    if (rd) rd.remove();
  }
  window.printContent = function () { window.print(); };
  window.closeReceipt = function () { window.close(); return false; };
})();
</script>`;
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${hydrationScript}\n</body>`);
    } else {
      html += hydrationScript;
    }

    return { receiptData, receiptHtml: html };
  }

  // Fallback self-contained printable receipt HTML with all dropdown labels resolved
  const d = resolved;
  const fullNameNp = [d.firstNameLoc, d.middleNameLoc, d.lastNameLoc].filter(Boolean).join(' ');
  const fullNameEn = [d.firstName, d.middleName, d.lastName].filter(Boolean).join(' ');

  const fallbackHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NID Pre-Enrollment Receipt - ${escapeHtml(d.requestNumber || '')}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f3f6fb; margin: 0; padding: 24px; color: #1e293b; }
    .receipt-sheet { max-width: 860px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 28px; box-shadow: 0 4px 16px rgba(15,37,68,0.08); }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f2544; padding-bottom: 14px; margin-bottom: 18px; }
    .hdr h1 { margin: 0; font-size: 19px; color: #0f2544; }
    .hdr p { margin: 4px 0 0; font-size: 13px; color: #475569; }
    .req-box { background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 10px 14px; text-align: right; }
    .req-box .lbl { font-size: 11px; color: #1d4ed8; font-weight: 700; text-transform: uppercase; }
    .req-box .val { font-size: 18px; font-weight: 800; color: #0f2544; font-family: monospace; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13.5px; }
    th, td { border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
    th { background: #f8fafc; width: 32%; color: #334155; font-weight: 600; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-bottom: 14px; }
    .btn { background: #0f2544; color: #fff; border: 0; border-radius: 6px; padding: 8px 16px; cursor: pointer; font-weight: 600; }
    @media print { body { background: #fff; padding: 0; } .actions { display: none; } .receipt-sheet { box-shadow: none; border: none; } }
  </style>
</head>
<body>
  <div class="actions">
    <button class="btn" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <div class="receipt-sheet">
    <div class="hdr">
      <div>
        <h1>National Identity Card (NID) Pre-Enrollment Receipt</h1>
        <p>Department of National ID and Civil Registration (DoNIDCR)</p>
      </div>
      <div class="req-box">
        <div class="lbl">Reference Number</div>
        <div class="val">${escapeHtml(d.requestNumber || 'N/A')}</div>
      </div>
    </div>
    <table>
      <tr><th>Applicant Name (Nepali)</th><td>${escapeHtml(fullNameNp || '-')}</td></tr>
      <tr><th>Applicant Name (English)</th><td>${escapeHtml(fullNameEn || '-')}</td></tr>
      <tr><th>Gender / Marital Status</th><td>${escapeHtml([d.gender, d.maritalStatus].filter(Boolean).join(' · ') || '-')}</td></tr>
      <tr><th>Citizenship Type / No.</th><td>${escapeHtml([d.ccType, d.ccNumberLoc].filter(Boolean).join(' · ') || '-')}</td></tr>
      <tr><th>Issuing District / Date</th><td>${escapeHtml([d.ccIssuingDistrict, d.ccIssuingDateLoc].filter(Boolean).join(' · ') || '-')}</td></tr>
      <tr><th>Permanent Address</th><td>${escapeHtml([d.permVillageTolLoc, d.permWardLoc ? `वडा ${d.permWardLoc}` : '', d.permRurMun, d.permDistrict, d.permState].filter(Boolean).join(', ') || '-')}</td></tr>
      <tr><th>Mobile No.</th><td>${escapeHtml(d.mobilePhone || '-')}</td></tr>
      <tr><th>Appointment Location</th><td>${escapeHtml(d.appointmentLocation || '-')}</td></tr>
      <tr><th>Appointment Date (BS)</th><td>${escapeHtml(d.appointmentDate || '-')}</td></tr>
      <tr><th>Time Slot</th><td>${escapeHtml(d.appointmentTime || '-')}</td></tr>
    </table>
  </div>
</body>
</html>`;

  return { receiptData, receiptHtml: fallbackHtml };
}

/**
 * Builds URLSearchParams for POST /PreEnrollment/appointment.
 * Strictly ignores `secondaryPhone` per requirement (never sent upstream).
 */
function buildAppointmentFormParams(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const params = new URLSearchParams();

  const isOtherBirthPlace = String(data.birthDistrictPlace || '') === '78';
  const includeGuardian =
    String(data.fatherStatus || '') === '2' ||
    Boolean(data.guardianFirstName || data.guardianFirstNameLoc || data.guardianLastName);

  const UPSTREAM_FIELDS = [
    'requestNumber',
    // Step 1: Applicant & Citizenship
    'firstNameLoc',
    'firstName',
    'middleNameLoc',
    'middleName',
    'lastNameLoc',
    'lastName',
    'dobLoc',
    'dob',
    'birthDistrictPlace',
    ...(isOtherBirthPlace ? ['birthDistrictPlaceOthers'] : []),
    'ccType',
    'ccNumberLoc',
    'ccIssuingDistrict',
    'ccIssuingDateLoc',
    'gender',
    'maritalStatus',
    'fatherStatus',
    'ccPrevNatCountry',
    'ccPrevNatRevocationDate',
    'educationLevel',
    'profession',
    'caste',
    'religion',
    // Step 2: Contact & Permanent / Temporary Address
    // Note: secondaryPhone is intentionally excluded from upstream submission.
    'telephone',
    'mobilePhone',
    'permState',
    'permDistrict',
    'permRurMun',
    'permWardLoc',
    'permVillageTolLoc',
    'permVillageTol',
    'tempState',
    'tempDistrict',
    'tempRurMun',
    'tempWardLoc',
    'tempVillageTolLoc',
    'tempVillageTol',
    // Step 3: Family
    'fatherFirstNameLoc',
    'fatherFirstName',
    'fatherMiddleNameLoc',
    'fatherMiddleName',
    'fatherLastNameLoc',
    'fatherLastName',
    'fatherCCNumberLoc',
    'fatherNinLoc',
    'fatherNationalityLoc',
    'fatherNationality',
    'fatherState',
    'fatherDistrict',
    'fatherRurMun',
    'fatherWardLoc',
    'fatherVillageTolLoc',
    'fatherForeignAddressLoc',
    'motherFirstNameLoc',
    'motherFirstName',
    'motherMiddleNameLoc',
    'motherMiddleName',
    'motherLastNameLoc',
    'motherLastName',
    'motherCCNumberLoc',
    'motherNinLoc',
    'motherNationalityLoc',
    'motherNationality',
    'motherState',
    'motherDistrict',
    'motherRurMun',
    'motherWardLoc',
    'motherVillageTolLoc',
    'motherForeignAddressLoc',
    'grandFatherFirstNameLoc',
    'grandFatherFirstName',
    'grandFatherMiddleNameLoc',
    'grandFatherMiddleName',
    'grandFatherLastNameLoc',
    'grandFatherLastName',
    'grandFatherNinLoc',
    'grandMotherFirstNameLoc',
    'grandMotherFirstName',
    'grandMotherMiddleNameLoc',
    'grandMotherMiddleName',
    'grandMotherLastNameLoc',
    'grandMotherLastName',
    'grandMotherNinLoc',
    'spouseFirstNameLoc',
    'spouseFirstName',
    'spouseMiddleNameLoc',
    'spouseMiddleName',
    'spouseLastNameLoc',
    'spouseLastName',
    'spouseCCNumberLoc',
    'spouseNinLoc',
    'spouseNationalityLoc',
    'spouseNationality',
    'spouseState',
    'spouseDistrict',
    'spouseRurMun',
    'spouseWardLoc',
    'spouseVillageTolLoc',
    'spouseForeignAddressLoc',
    ...(includeGuardian
      ? [
          'guardianFirstNameLoc',
          'guardianFirstName',
          'guardianMiddleNameLoc',
          'guardianMiddleName',
          'guardianLastNameLoc',
          'guardianLastName',
          'guardianNinLoc',
          'guardianCCNumberLoc',
          'guardianNationality',
          'guardianNationalityLoc',
          'guardianState',
          'guardianDistrict',
          'guardianRurMun',
          'guardianWardLoc',
          'guardianVillageTolLoc',
        ]
      : []),
    // Step 4: Appointment
    'appointmentLocation',
    'appointmentDate',
    'appointmentTimeSlot',
  ];

  const WARD_FIELDS = new Set([
    'permWardLoc',
    'tempWardLoc',
    'fatherWardLoc',
    'motherWardLoc',
    'spouseWardLoc',
    'guardianWardLoc',
  ]);

  for (const field of UPSTREAM_FIELDS) {
    if (field === 'secondaryPhone') continue;
    if (field === 'telephone') {
      params.set('telephone', '');
      continue;
    }
    const raw = data[field];
    let val = raw == null ? '' : String(raw).trim();
    if (WARD_FIELDS.has(field) && val) {
      val = formatWardDevanagari(val);
    }
    params.set(field, val);
  }

  if (data.copyPermAddress === true || data.copyPermAddress === 'on') {
    params.set('copyPermAddress', 'on');
  }

  params.set('dtBasicExample_length', String(data.dtBasicExample_length || '10'));
  params.set('tabName', String(data.tabName || 'Appointment'));

  return params;
}

module.exports = {
  SESSION_COOKIE_NAME,
  applyCors,
  getBaseUrl,
  getBaseOrigin,
  encodeSessionJar,
  decodeSessionJar,
  parseSessionInput,
  verifySessionAlive,
  formatCookieHeader,
  getSessionJarFromReq,
  resolveSessionJar,
  attachSessionCookie,
  clearSessionCookie,
  upstreamFetch,
  readJsonBody,
  sendJson,
  extractRequestNumberFromFormHtml,
  extractFormMetadataFromHtml,
  extractPortalErrorFromHtml,
  toAsciiDigits,
  toDevanagariDigits,
  formatWardDevanagari,
  extractReceiptData,
  prepareSelfContainedReceiptHtml,
  buildAppointmentFormParams,
};
