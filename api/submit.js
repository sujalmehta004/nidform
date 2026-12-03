'use strict';

const {
  applyCors,
  resolveSessionJar,
  attachSessionCookie,
  upstreamFetch,
  readJsonBody,
  sendJson,
  buildAppointmentFormParams,
  prepareSelfContainedReceiptHtml,
  extractPortalErrorFromHtml,
} = require('../lib/donidcr-client');
const { requireAppLogin } = require('../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (await requireAppLogin(req, res)) return;
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  let { jar } = await resolveSessionJar(req);
  if (!Object.keys(jar).length) {
    return sendJson(res, 401, {
      ok: false,
      error: 'Portal session not verified. Please verify OTP before submitting.',
    });
  }

  try {
    // Build URL-encoded body matching upstream keys (secondaryPhone is omitted)
    const formParams = buildAppointmentFormParams(payload);
    const submitRes = await upstreamFetch(
      '/appointment',
      {
        method: 'POST',
        refererPath: '/form',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Cache-Control': 'max-age=0',
          'Upgrade-Insecure-Requests': '1',
        },
        body: formParams.toString(),
        redirect: 'manual',
      },
      jar
    );
    jar = submitRes.jar;

    // Session expired redirect
    if (
      submitRes.status >= 300 &&
      submitRes.status < 400 &&
      /enterMobileNumber|enterOtp|login|^\/?PreEnrollment\/?$/i.test(submitRes.location || '')
    ) {
      attachSessionCookie(res, jar, req);
      return sendJson(res, 401, {
        ok: false,
        error: 'Portal session expired. Please verify OTP again and re-submit.',
      });
    }

    let receiptRawHtml = '';
    if (
      submitRes.status >= 300 &&
      submitRes.status < 400 &&
      /generateReceipt/i.test(submitRes.location || '')
    ) {
      const receiptPath = submitRes.location || '/generateReceipt';
      const receiptRes = await upstreamFetch(
        receiptPath,
        {
          method: 'GET',
          refererPath: '/form',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          redirect: 'follow',
        },
        jar
      );
      jar = receiptRes.jar;
      receiptRawHtml = receiptRes.text || '';
    } else if (/receiptData/i.test(submitRes.text || '')) {
      receiptRawHtml = submitRes.text || '';
    } else {
      attachSessionCookie(res, jar, req);
      const portalErr = extractPortalErrorFromHtml(submitRes.text || '');
      const detail = portalErr.message || 'Check required fields or slot availability and try again.';
      const isHoliday = /holiday|बिदा/i.test(detail) || /holiday|बिदा/i.test(portalErr.action);
      return sendJson(res, 422, {
        ok: false,
        error: portalErr.message
          ? `Portal rejected submission: ${portalErr.message}`
          : 'Portal did not redirect to receipt generation. Check required fields or slot availability and try again.',
        portalAction: portalErr.action || undefined,
        isHoliday,
        upstreamStatus: submitRes.status,
      });
    }

    attachSessionCookie(res, jar, req);
    const { receiptData, receiptHtml } = prepareSelfContainedReceiptHtml(receiptRawHtml, payload);
    const finalRequestNumber =
      (receiptData && typeof receiptData === 'object' && receiptData.requestNumber) ||
      payload.requestNumber ||
      '';

    return sendJson(res, 200, {
      ok: true,
      requestNumber: finalRequestNumber,
      receiptData,
      receiptHtml,
    });
  } catch (err) {
    return sendJson(res, 502, {
      ok: false,
      error: `Failed submitting enrollment to NID portal: ${err.message}`,
    });
  }
};
