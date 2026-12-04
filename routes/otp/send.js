'use strict';

const {
  applyCors,
  attachSessionCookie,
  upstreamFetch,
  readJsonBody,
  sendJson,
} = require('../../lib/donidcr-client');
const { requireAppLogin } = require('../../lib/admin-auth');

function extractActionValue(html) {
  const m = String(html || '').match(/id=["']action["'][^>]*value=["']([^"']*)["']/i);
  return m && m[1] ? m[1].trim() : '';
}

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const mobileNumber = String(body.mobileNumber || '').replace(/\D/g, '');
  if (!/^9\d{9}$/.test(mobileNumber)) {
    return sendJson(res, 400, {
      ok: false,
      error: 'Please enter a valid 10-digit mobile number starting with 9.',
    });
  }

  try {
    // Always start with an empty cookie jar so previous sessions are isolated/closed
    let jar = {};

    // 1. Hit root '/' to receive initial SERVERID + root JSESSIONID cookie
    const rootRes = await upstreamFetch(
      '/',
      {
        method: 'GET',
        useRootOrigin: true,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Upgrade-Insecure-Requests': '1',
        },
        redirect: 'manual',
      },
      jar
    );
    jar = rootRes.jar;

    // 2. Hit landing page GET /PreEnrollment/
    const landingRes = await upstreamFetch(
      '/',
      {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Upgrade-Insecure-Requests': '1',
        },
        redirect: 'manual',
      },
      jar
    );
    jar = landingRes.jar;

    // 3. Open Mobile Number form via POST /PreEnrollment/enterMobileNumber
    // (Portal returns HTTP 500 on GET; POST creates the active /PreEnrollment JSESSIONID)
    const mobilePageRes = await upstreamFetch(
      '/enterMobileNumber',
      {
        method: 'POST',
        refererPath: '/',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-User': '?1',
          'Sec-Fetch-Dest': 'document',
        },
        body: '',
        redirect: 'manual',
      },
      jar
    );
    jar = mobilePageRes.jar;

    if (mobilePageRes.status >= 400 || !jar.JSESSIONID) {
      attachSessionCookie(res, jar, req);
      return sendJson(res, 502, {
        ok: false,
        error: 'Could not initialize NID portal mobile verification session. Please try again.',
        upstreamStatus: mobilePageRes.status,
      });
    }

    // 4. Request OTP via POST /PreEnrollment/enterOtp
    const formBody = new URLSearchParams({ mobileNumber }).toString();
    const otpRes = await upstreamFetch(
      '/enterOtp',
      {
        method: 'POST',
        refererPath: '/enterMobileNumber',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
          'Cache-Control': 'max-age=0',
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-User': '?1',
          'Sec-Fetch-Dest': 'document',
          Priority: 'u=0, i',
        },
        body: formBody,
        redirect: 'manual',
      },
      jar
    );
    jar = otpRes.jar;

    let htmlText = otpRes.text || '';
    if (otpRes.status >= 300 && otpRes.status < 400 && otpRes.location) {
      const nextRes = await upstreamFetch(
        otpRes.location,
        { method: 'GET', refererPath: '/enterMobileNumber' },
        jar
      );
      jar = nextRes.jar;
      htmlText = nextRes.text || '';
    }

    const token = attachSessionCookie(res, jar, req);
    const actionVal = extractActionValue(htmlText);

    if (actionVal === 'NID-INDV-VAL') {
      return sendJson(res, 400, {
        ok: false,
        error: 'Portal rejected: Invalid mobile number (NID-INDV-VAL).',
      });
    }
    if (actionVal === 'NID-INDV-ERR') {
      return sendJson(res, 502, {
        ok: false,
        error: 'NID portal could not generate OTP (NID-INDV-ERR). Please wait a moment and try again.',
      });
    }

    // Confirm portal actually rendered the OTP entry screen (otpBox1 / validateOtp)
    const hasOtpScreen = /otpBox1|validateOtp/i.test(htmlText);
    if (otpRes.status >= 400 || !hasOtpScreen) {
      return sendJson(res, 502, {
        ok: false,
        error: 'Portal did not proceed to OTP confirmation screen. Please check number or try again.',
        upstreamStatus: otpRes.status,
        action: actionVal || undefined,
      });
    }

    return sendJson(res, 200, {
      ok: true,
      mobileNumber,
      upstreamStatus: otpRes.status,
      sessionToken: token,
      message: `OTP sent to ${mobileNumber} from NID portal.`,
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed to connect to NID portal: ${err.message}`,
    });
  }
};
