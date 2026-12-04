'use strict';

const { sendJson } = require('../lib/donidcr-client');
const { dispatchApiRequest, resolveRequestPathname } = require('../lib/api-router');

module.exports = async function handler(req, res) {
  const pathname = resolveRequestPathname(req);
  const handled = await dispatchApiRequest(req, res, pathname);
  if (!handled && !res.headersSent) {
    sendJson(res, 404, { ok: false, error: `API route not found: ${pathname}` });
  }
};

