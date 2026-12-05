'use strict';

const { decryptVoterToken } = require('../../lib/voterlist');
const { getPreVoterRecordById } = require('../../lib/mongo');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidHttpUrl(str) {
  if (!str) return false;
  try {
    const parsed = new URL(String(str).trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sendHtml(res, statusCode, html) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.end(html);
}

function renderNotFoundPage(message) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Voterlist Status · Invalid Link</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f2f7f6; color: #0f172a; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { max-width: 460px; width: 100%; background: #fff; border: 1px solid #d5e5e2; border-top: 4px solid #dc2626; border-radius: 16px; padding: 28px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08); text-align: center; }
    h1 { margin: 0 0 8px; font-size: 20px; color: #0f172a; }
    p { margin: 0; color: #475569; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Record Unavailable</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function renderScanStatusPage(record, token) {
  const hasNin = Boolean(record.ninNumber && String(record.ninNumber).trim());
  const hasRedirect = isValidHttpUrl(record.qrRedirectUrl);
  const fullName = record.applicantNameEn || record.applicantNameNp || 'Applicant';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Voterlist Record · ${escapeHtml(fullName)}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: linear-gradient(155deg, #effcf9 0%, #f4f7f8 50%, #ecfdf5 100%);
      color: #0f172a;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .shell {
      max-width: 560px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #cce3de;
      border-top: 4px solid #0d9488;
      border-radius: 18px;
      box-shadow: 0 18px 44px rgba(15, 50, 48, 0.11);
      overflow: hidden;
    }
    .head {
      padding: 20px 24px 16px;
      background: linear-gradient(95deg, #f0fdfa 0%, #ffffff 70%);
      border-bottom: 1px solid #e2eeec;
    }
    .eyebrow {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: #0f766e;
    }
    .head h1 {
      margin: 4px 0 0;
      font-size: 21px;
      font-weight: 700;
      color: #0f2942;
    }
    .head p {
      margin: 4px 0 0;
      font-size: 13px;
      color: #475569;
    }
    .body {
      padding: 20px 24px 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .status-banner {
      padding: 12px 14px;
      border-radius: 11px;
      font-size: 13.5px;
      font-weight: 550;
      line-height: 1.45;
    }
    .status-missing {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-left: 4px solid #d97706;
      color: #92400e;
    }
    .status-ok {
      background: #ecfdf5;
      border: 1px solid #a7f3d0;
      border-left: 4px solid #059669;
      color: #065f46;
    }
    .info-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .info-box {
      padding: 10px 12px;
      border: 1px solid #dce6e4;
      border-radius: 10px;
      background: #fbfefd;
    }
    .info-box span {
      display: block;
      font-size: 10.5px;
      font-weight: 650;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: #64748b;
    }
    .info-box strong {
      display: block;
      margin-top: 3px;
      font-size: 14px;
      color: #0f172a;
      word-break: break-word;
    }
    .update-form {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 16px;
      border: 1px solid #d9e7e4;
      border-radius: 13px;
      background: #f8fcfb;
    }
    .update-form h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      color: #0f5f58;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field label {
      font-size: 12px;
      font-weight: 600;
      color: #334155;
    }
    .field input {
      height: 42px;
      padding: 8px 12px;
      font: inherit;
      font-size: 15px;
      font-weight: 500;
      color: #0f172a;
      border: 1.5px solid #cbd5e1;
      border-radius: 9px;
      background: #ffffff;
      outline: none;
    }
    .field input:focus {
      border-color: #0d9488;
      box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.14);
    }
    #confirmUpdateInput {
      text-transform: uppercase;
      letter-spacing: 0.08em;
      font-weight: 700;
    }
    .submit-btn {
      height: 44px;
      border: 0;
      border-radius: 10px;
      background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%);
      color: #ffffff;
      font: inherit;
      font-size: 14.5px;
      font-weight: 650;
      cursor: pointer;
      box-shadow: 0 3px 10px rgba(15, 118, 110, 0.26);
    }
    .submit-btn:disabled {
      opacity: 0.65;
      cursor: wait;
    }
    .msg {
      padding: 10px 12px;
      border-radius: 9px;
      font-size: 13px;
      display: none;
    }
    .msg.err { display: block; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
    .msg.ok { display: block; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }
    .studio-foot {
      padding: 12px 24px;
      border-top: 1px solid #e2eeec;
      background: #f9fcfb;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11.5px;
      color: #475569;
    }
    @media (max-width: 520px) {
      .info-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <header class="head">
      <span class="eyebrow">VOTERLIST FORM RECORD</span>
      <h1>${escapeHtml(fullName)}</h1>
      ${record.applicantNameNp ? `<p>${escapeHtml(record.applicantNameNp)}</p>` : ''}
    </header>
    <section class="body">
      ${hasNin
        ? `<div class="status-banner status-ok">NID / NIN Number Entered: <strong>${escapeHtml(record.ninNumber)}</strong>${hasRedirect ? ` · <a href="${escapeHtml(record.qrRedirectUrl)}" style="color:#065f46;font-weight:700;">Open Portal Link →</a>` : ''}</div>`
        : `<div class="status-banner status-missing">NID / NIN number is not entered yet for this record. Enter the NID / NIN number below to update the record.</div>`}

      <div class="info-grid">
        <div class="info-box"><span>Reference No. (NID Ref)</span><strong>${escapeHtml(record.requestNumber || '—')}</strong></div>
        <div class="info-box"><span>Mobile Number</span><strong>${escapeHtml(record.mobilePhone || '—')}</strong></div>
        <div class="info-box"><span>Date of Birth (AD)</span><strong>${escapeHtml(record.dob || '—')}</strong></div>
        <div class="info-box"><span>Date of Birth (BS)</span><strong>${escapeHtml(record.dobLoc || '—')}</strong></div>
      </div>

      <form class="update-form" id="ninUpdateForm">
        <h2>${hasNin ? 'Update NID / NIN Number' : 'Enter NID / NIN Number'}</h2>
        <div class="field">
          <label for="ninNumberInput">NID / NIN Number *</label>
          <input type="text" id="ninNumberInput" required inputmode="numeric" autocomplete="off" value="${escapeHtml(record.ninNumber || '')}" placeholder="e.g. 199-018-866-8" />
        </div>
        <div class="field">
          <label for="confirmUpdateInput">Type <strong>UPDATE</strong> to confirm *</label>
          <input type="text" id="confirmUpdateInput" required autocomplete="off" maxlength="10" placeholder="UPDATE" />
        </div>
        <div id="updateMsg" class="msg"></div>
        <button type="submit" class="submit-btn" id="updateSubmitBtn">Save &amp; Update Record</button>
      </form>
    </section>
    <footer class="studio-foot">
      <strong>INTERNATIONAL DIGITAL PHOTO STUDIO</strong>
      <span>9804090881 · 9842101229</span>
    </footer>
  </main>
  <script>
    (function () {
      var form = document.getElementById('ninUpdateForm');
      var confirmEl = document.getElementById('confirmUpdateInput');
      var ninEl = document.getElementById('ninNumberInput');
      var msgEl = document.getElementById('updateMsg');
      var btn = document.getElementById('updateSubmitBtn');

      confirmEl.addEventListener('input', function () {
        confirmEl.value = confirmEl.value.toUpperCase();
      });

      function formatNinInput(raw) {
        var digits = String(raw || '').replace(/\D/g, '').slice(0, 10);
        if (!digits) return '';
        return digits.replace(/(\d{3})(?=\d)/g, '$1-');
      }

      if (ninEl.value) {
        ninEl.value = formatNinInput(ninEl.value);
      }
      ninEl.addEventListener('input', function () {
        ninEl.value = formatNinInput(ninEl.value);
      });

      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        confirmEl.value = confirmEl.value.toUpperCase().trim();
        var ninDigits = String(ninEl.value || '').replace(/\D/g, '');
        ninEl.value = formatNinInput(ninDigits);
        msgEl.className = 'msg';
        msgEl.textContent = '';

        if (ninDigits.length !== 10) {
          msgEl.className = 'msg err';
          msgEl.textContent = 'NID / NIN number must be exactly 10 digits (e.g. 199-018-866-8).';
          ninEl.focus();
          return;
        }

        if (confirmEl.value !== 'UPDATE') {
          msgEl.className = 'msg err';
          msgEl.textContent = 'Please type UPDATE in capital letters to submit.';
          confirmEl.focus();
          return;
        }

        btn.disabled = true;
        btn.textContent = 'Updating...';
        try {
          var resp = await fetch('/api/prevoterlist/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: ${JSON.stringify(token)},
              ninNumber: ninEl.value.trim(),
              confirmText: confirmEl.value
            })
          });
          var data = await resp.json();
          if (!resp.ok || !data.ok) {
            msgEl.className = 'msg err';
            msgEl.textContent = data.error || 'Could not update record.';
            return;
          }
          if (data.redirectUrl) {
            window.location.href = data.redirectUrl;
            return;
          }
          msgEl.className = 'msg ok';
          msgEl.textContent = 'NID / NIN saved successfully. Reloading...';
          setTimeout(function () { window.location.reload(); }, 700);
        } catch (err) {
          msgEl.className = 'msg err';
          msgEl.textContent = 'Network error: ' + err.message;
        } finally {
          btn.disabled = false;
          btn.textContent = 'Save & Update Record';
        }
      });
    })();
  </script>
</body>
</html>`;
}

module.exports = async function handleVoterScan(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const reqUrl = new URL(req.url || '/', 'http://localhost');
  const pathname = reqUrl.pathname || '/';
  const match = pathname.match(/^\/v\/([^/?#]+)$/);
  const token = match ? decodeURIComponent(match[1]) : '';
  const id = decryptVoterToken(token);

  if (!id) {
    return sendHtml(res, 404, renderNotFoundPage('This QR code link is invalid or encrypted signature verification failed.'));
  }

  try {
    const record = await getPreVoterRecordById(id);
    if (!record) {
      return sendHtml(res, 404, renderNotFoundPage('This Pre-Voterlist record could not be found in the database.'));
    }

    const hasNin = Boolean(record.ninNumber && String(record.ninNumber).trim());
    const targetUrl = String(record.qrRedirectUrl || '').trim();
    if (hasNin && isValidHttpUrl(targetUrl)) {
      res.statusCode = 302;
      res.setHeader('Location', targetUrl);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.end();
      return;
    }

    return sendHtml(res, 200, renderScanStatusPage(record, token));
  } catch (err) {
    return sendHtml(res, 503, renderNotFoundPage(`Database unavailable: ${err.message}`));
  }
};

