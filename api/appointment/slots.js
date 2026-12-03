'use strict';

const {
  applyCors,
  resolveSessionJar,
  attachSessionCookie,
  upstreamFetch,
  readJsonBody,
  sendJson,
  toAsciiDigits,
} = require('../../lib/donidcr-client');
const { requireAppLogin } = require('../../lib/admin-auth');

function isValidTimeSlotKey(key) {
  return /\d{1,2}:\d{2}/.test(String(key || ''));
}

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let locationCode = '';
  let appointmentDate = '';
  let skipEarliestLookup = false;

  if (req.method === 'GET') {
    const reqUrl = new URL(req.url, 'http://localhost');
    locationCode = (reqUrl.searchParams.get('locationCode') || '').trim();
    appointmentDate = (reqUrl.searchParams.get('appointmentDate') || '').trim();
    skipEarliestLookup = reqUrl.searchParams.get('skipEarliest') === 'true';
  } else {
    try {
      const body = await readJsonBody(req);
      locationCode = String(body.locationCode || '').trim();
      appointmentDate = String(body.appointmentDate || '').trim();
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (!locationCode) {
    return sendJson(res, 400, { ok: false, error: 'locationCode is required.' });
  }

  let { jar } = await resolveSessionJar(req);
  if (!Object.keys(jar).length) {
    return sendJson(res, 401, {
      ok: false,
      error: 'Portal session not verified. Please verify OTP first to fetch live appointment slots.',
    });
  }

  try {
    let earliestDate = '';
    let isErrFlag = false;
    if (!skipEarliestLookup) {
      const earliestRes = await upstreamFetch(
        `/earliestAvailableDate?locationCode=${encodeURIComponent(locationCode)}`,
        {
          method: 'GET',
          refererPath: '/form',
          headers: {
            Accept: '*/*',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
          },
        },
        jar
      );
      jar = earliestRes.jar;

      if (
        earliestRes.status >= 300 &&
        earliestRes.status < 400 &&
        /enterMobileNumber|login|^\/?PreEnrollment\/?$/i.test(earliestRes.location || '')
      ) {
        attachSessionCookie(res, jar, req);
        return sendJson(res, 401, {
          ok: false,
          error: 'Portal session expired. Please verify OTP again.',
        });
      }

      const earliestDateRaw = (earliestRes.text || '').trim();
      isErrFlag = earliestDateRaw === 'NID-AVL-ERR';
      earliestDate = isErrFlag || earliestDateRaw.startsWith('<') ? '' : earliestDateRaw;
    }

    // If portal specifies a concrete earliestDate and requested appointmentDate is strictly before it,
    // no real slots exist prior to earliestDate.
    if (earliestDate && appointmentDate) {
      const reqAscii = toAsciiDigits(appointmentDate);
      const earAscii = toAsciiDigits(earliestDate);
      if (/^\d{4}-\d{2}-\d{2}$/.test(reqAscii) && /^\d{4}-\d{2}-\d{2}$/.test(earAscii) && reqAscii < earAscii) {
        attachSessionCookie(res, jar, req);
        return sendJson(res, 200, {
          ok: true,
          locationCode,
          appointmentDate,
          earliestDate,
          beforeEarliest: true,
          isHoliday: false,
          slots: {},
        });
      }
    }

    // 2. Fetch getTimeSlot if appointmentDate (BS Devanagari YYYY-MM-DD) is supplied
    let slots = {};
    let isHoliday = false;
    let holidayReason = '';

    if (appointmentDate) {
      const slotRes = await upstreamFetch(
        `/getTimeSlot?locationCode=${encodeURIComponent(locationCode)}&appointmentDate=${encodeURIComponent(appointmentDate)}`,
        {
          method: 'GET',
          refererPath: '/form',
          headers: {
            Accept: '*/*',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
          },
        },
        jar
      );
      jar = slotRes.jar;

      if (
        slotRes.status >= 300 &&
        slotRes.status < 400 &&
        /enterMobileNumber|login|^\/?PreEnrollment\/?$/i.test(slotRes.location || '')
      ) {
        attachSessionCookie(res, jar, req);
        return sendJson(res, 401, {
          ok: false,
          error: 'Portal session expired. Please verify OTP again.',
        });
      }

      const rawText = (slotRes.text || '').trim();
      if (/holiday|बिदा|public holiday/i.test(rawText)) {
        isHoliday = true;
        holidayReason = rawText.replace(/<[^>]+>/g, ' ').trim() || 'Public holiday';
      } else if (rawText.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object') {
            if (parsed.holiday || parsed.isHoliday || /holiday/i.test(String(parsed.message || parsed.status || ''))) {
              isHoliday = true;
              holidayReason = String(parsed.message || parsed.status || 'Public holiday');
            } else {
              for (const [k, v] of Object.entries(parsed)) {
                const quota = Number(v);
                if (isValidTimeSlotKey(k) && Number.isFinite(quota) && quota >= 0) {
                  slots[k] = quota;
                }
              }
            }
          }
        } catch {
          slots = {};
        }
      }
    }

    attachSessionCookie(res, jar, req);
    return sendJson(res, 200, {
      ok: true,
      locationCode,
      appointmentDate,
      earliestDate,
      earliestAvailableError: isErrFlag,
      isHoliday,
      holidayReason,
      slots,
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed to load live appointment slots: ${err.message}`,
    });
  }
};
