'use strict';

const {
  applyCors,
  resolveSessionJar,
  attachSessionCookie,
  upstreamFetch,
  sendJson,
  extractFormMetadataFromHtml,
  formatCookieHeader,
} = require('../../lib/donidcr-client');
const { requireAppLogin } = require('../../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let { jar } = await resolveSessionJar(req);
  if (!Object.keys(jar).length) {
    return sendJson(res, 401, {
      ok: false,
      error: 'No active portal session found. Please verify OTP first.',
    });
  }

  try {
    const formInitBody = new URLSearchParams({ requestNumber: 'newEnrollment' }).toString();
    const formRes = await upstreamFetch(
      '/form',
      {
        method: 'POST',
        refererPath: '/dashBoard',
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
        body: formInitBody,
        redirect: 'manual',
      },
      jar
    );
    jar = formRes.jar;

    if (
      formRes.status >= 300 &&
      formRes.status < 400 &&
      /enterMobileNumber|enterUserId|login|^\/?PreEnrollment\/?$/i.test(formRes.location || '')
    ) {
      attachSessionCookie(res, jar, req);
      return sendJson(res, 401, {
        ok: false,
        error: 'Portal session expired. Please verify OTP again.',
      });
    }

    let formHtml = formRes.text || '';
    if (formRes.status >= 300 && formRes.status < 400 && formRes.location) {
      const followRes = await upstreamFetch(
        formRes.location,
        { method: 'GET', refererPath: '/dashBoard' },
        jar
      );
      jar = followRes.jar;
      formHtml = followRes.text || '';
    }

    if (/enterMobileNumber|enterUserId|class=["']mobilefield/i.test(formHtml)) {
      attachSessionCookie(res, jar, req);
      return sendJson(res, 401, {
        ok: false,
        error: 'Portal session expired. Please verify OTP again.',
      });
    }

    const meta = extractFormMetadataFromHtml(formHtml);
    if (!meta.requestNumber) {
      attachSessionCookie(res, jar, req);
      return sendJson(res, 502, {
        ok: false,
        error: 'Portal did not issue a new reference number. Please verify OTP again.',
      });
    }

    const token = attachSessionCookie(res, jar, req);
    return sendJson(res, 200, {
      ok: true,
      requestNumber: meta.requestNumber,
      holidays: meta.holidays,
      locations: meta.locations,
      sessionToken: token,
      cookieString: formatCookieHeader(jar),
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed to initialize new enrollment form: ${err.message}`,
    });
  }
};
