'use strict';

const {
  applyCors,
  getSessionJarFromReq,
  attachSessionCookie,
  upstreamFetch,
  readJsonBody,
  sendJson,
  extractFormMetadataFromHtml,
  formatCookieHeader,
} = require('../../lib/donidcr-client');
const { savePortalSessionToDb } = require('../../lib/mongo');
const { requireAppLogin } = require('../../lib/admin-auth');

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

  const rawOtp = String(body.otp || '').replace(/\D/g, '');
  const otpBox1 = String(body.otpBox1 || rawOtp[0] || '').trim();
  const otpBox2 = String(body.otpBox2 || rawOtp[1] || '').trim();
  const otpBox3 = String(body.otpBox3 || rawOtp[2] || '').trim();
  const otpBox4 = String(body.otpBox4 || rawOtp[3] || '').trim();

  if (![otpBox1, otpBox2, otpBox3, otpBox4].every((d) => /^\d$/.test(d))) {
    return sendJson(res, 400, {
      ok: false,
      error: 'Please enter the complete 4-digit OTP.',
    });
  }

  let jar = getSessionJarFromReq(req);
  if (!Object.keys(jar).length) {
    return sendJson(res, 401, {
      ok: false,
      error: 'No active OTP session found. Please request an OTP first.',
    });
  }

  try {
    // 1. Validate OTP -> expects 302 Location: dashBoard
    const otpParams = new URLSearchParams({
      otpBox1,
      otpBox2,
      otpBox3,
      otpBox4,
    }).toString();

    const verifyRes = await upstreamFetch(
      '/validateOtp',
      {
        method: 'POST',
        refererPath: '/enterOtp',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Cache-Control': 'max-age=0',
          'Upgrade-Insecure-Requests': '1',
        },
        body: otpParams,
        redirect: 'manual',
      },
      jar
    );

    jar = verifyRes.jar;
    const isRedirectToDashboard =
      verifyRes.status >= 300 &&
      verifyRes.status < 400 &&
      /dashBoard/i.test(verifyRes.location || '');

    if (!isRedirectToDashboard) {
      attachSessionCookie(res, jar, req);
      const htmlLower = (verifyRes.text || '').toLowerCase();
      const msg =
        htmlLower.includes('expired')
          ? 'OTP has expired. Please request a new OTP.'
          : 'Invalid OTP or session expired. Please verify and try again.';
      return sendJson(res, 401, {
        ok: false,
        error: msg,
        upstreamStatus: verifyRes.status,
      });
    }

    // 2. Follow GET /PreEnrollment/dashBoard
    const dashTarget = verifyRes.location || '/dashBoard';
    const dashRes = await upstreamFetch(
      dashTarget,
      {
        method: 'GET',
        refererPath: '/enterOtp',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      },
      jar
    );
    jar = dashRes.jar;

    // 3. Initialize New Enrollment form session via POST /PreEnrollment/form (requestNumber=newEnrollment)
    const formInitBody = new URLSearchParams({ requestNumber: 'newEnrollment' }).toString();
    const formRes = await upstreamFetch(
      '/form',
      {
        method: 'POST',
        refererPath: '/dashBoard',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Cache-Control': 'max-age=0',
          'Upgrade-Insecure-Requests': '1',
        },
        body: formInitBody,
        redirect: 'manual',
      },
      jar
    );
    jar = formRes.jar;

    let formHtml = formRes.text || '';
    if (formRes.status >= 300 && formRes.status < 400 && formRes.location) {
      const followForm = await upstreamFetch(
        formRes.location,
        { method: 'GET', refererPath: '/dashBoard' },
        jar
      );
      jar = followForm.jar;
      formHtml = followForm.text || '';
    }

    const meta = extractFormMetadataFromHtml(formHtml);
    const token = attachSessionCookie(res, jar, req);
    const cookieString = formatCookieHeader(jar);
    const mobileNumber = String(body.mobileNumber || '').replace(/\D/g, '');

    await savePortalSessionToDb({
      verified: true,
      mobileNumber,
      sessionToken: token,
      cookieString,
      cookies: jar,
      holidays: meta.holidays,
    });

    return sendJson(res, 200, {
      ok: true,
      verified: true,
      requestNumber: meta.requestNumber || '',
      holidays: meta.holidays,
      holidayEndpoint: meta.holidayEndpoint,
      locations: meta.locations,
      sessionToken: token,
      cookieString,
      message: meta.requestNumber
        ? `Portal session active (Reference: ${meta.requestNumber}).`
        : 'Portal session active.',
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed while verifying OTP with NID portal: ${err.message}`,
    });
  }
};
