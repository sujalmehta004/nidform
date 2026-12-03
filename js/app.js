// NID Pre-Enrollment UI & Application Logic

(function () {
  const STORAGE_KEY = 'nid_pre_enrollment_draft_v1';
  const RECORDS_KEY = 'nid_studio_records_v1';
  const PORTAL_SESSION_KEY = 'nid_portal_session_v1';
  const PORTAL_SESSION_SYNC_KEY = 'nid_portal_session_sync_at_v1';
  const UI_PREFS_KEY = 'nid_studio_ui_prefs_v1';
  const EDITING_CONTEXT_KEY = 'nid_studio_edit_context_v1';
  const DEFAULT_APPOINTMENT_LOCATION = '114000A'; // DAO Sunsari
  const DATA = window.NID_DATA;
  const NU = window.NepaliUtils;
  const TABLE_COLUMNS = [
    { key: 'reference', label: 'Reference No.', defaultVisible: true },
    { key: 'applicant', label: 'Applicant', defaultVisible: true },
    { key: 'applicantNp', label: 'Applicant (Nepali)', defaultVisible: false },
    { key: 'dob', label: 'Date of Birth (BS)', defaultVisible: false },
    { key: 'citizenship', label: 'Citizenship No.', defaultVisible: false },
    { key: 'phone', label: 'Primary Phone', defaultVisible: true },
    { key: 'secondaryPhone', label: 'Secondary Phone', defaultVisible: false },
    { key: 'appointment', label: 'Appointment', defaultVisible: true },
    { key: 'created', label: 'Registered Date', defaultVisible: true },
    { key: 'updated', label: 'Updated Date', defaultVisible: true },
    { key: 'activity', label: 'Status', defaultVisible: false }
  ];
  const DEFAULT_TABLE_COLUMNS = TABLE_COLUMNS.filter((column) => column.defaultVisible).map((column) => column.key);

  let currentStep = 0;
  let maxVisitedStep = 0;
  let previewMode = false;
  let programmaticStepTarget = null;
  let stepScrollTimer = null;
  let stepScrollEndHandler = null;
  let lastReceiptHtml = '';
  let lastReceiptFilename = 'NID-Receipt.html';
  let pendingAfterOtpCallback = null;
  let autoOtpInFlight = false;
  let requireOtpEntryLock = false;
  let dashStatusFilter = 'draft';
  let editingContext = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(EDITING_CONTEXT_KEY) || 'null');
      return saved && saved.sourceId ? saved : null;
    } catch {
      return null;
    }
  })();
  let currentWorkspaceTab = 'form';
  let formStarted = Boolean(editingContext);
  let appDialogResolve = null;
  let appDialogRequiredText = '';
  let activeRecordDetails = null;
  let triggerAppointmentAutoSearch = null;
  let triggerAppointmentDateSearch = null;
  let bulkSelectMode = false;
  const selectedRecordIds = new Set();
  let appAuthenticated = false;
  const pendingRecordWrites = new Map();

  // Database-ready persistence adapter (backed by localStorage; swap methods to API calls when DB is added)
  const StudioStorageAdapter = {
    loadSession() {
      try {
        const raw = localStorage.getItem(PORTAL_SESSION_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            verified: Boolean(parsed.verified),
            mobileNumber: parsed.mobileNumber || '',
            sessionToken: parsed.sessionToken || '',
            cookieString: parsed.cookieString || '',
            otpVerifiedAt: parsed.otpVerifiedAt || '',
            holidays: new Set(Array.isArray(parsed.holidays) ? parsed.holidays : [])
          };
        }
      } catch {
        // ignore
      }
      return {
        verified: sessionStorage.getItem('nid_portal_verified') === '1',
        mobileNumber: sessionStorage.getItem('nid_portal_mobile') || '',
        sessionToken: sessionStorage.getItem('nid_session_token') || '',
        cookieString: '',
        otpVerifiedAt: '',
        holidays: new Set(JSON.parse(sessionStorage.getItem('nid_portal_holidays') || '[]'))
      };
    },
    saveSession(sessionObj) {
      const payload = {
        verified: Boolean(sessionObj.verified),
        mobileNumber: sessionObj.mobileNumber || '',
        sessionToken: sessionObj.sessionToken || '',
        cookieString: sessionObj.cookieString || '',
        otpVerifiedAt: sessionObj.otpVerifiedAt || '',
        holidays: Array.from(sessionObj.holidays || []),
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem(PORTAL_SESSION_KEY, JSON.stringify(payload));
      if (payload.verified) sessionStorage.setItem('nid_portal_verified', '1');
      else sessionStorage.removeItem('nid_portal_verified');
      if (payload.mobileNumber) sessionStorage.setItem('nid_portal_mobile', payload.mobileNumber);
      else sessionStorage.removeItem('nid_portal_mobile');
      if (payload.sessionToken) sessionStorage.setItem('nid_session_token', payload.sessionToken);
      else sessionStorage.removeItem('nid_session_token');
      sessionStorage.setItem('nid_portal_holidays', JSON.stringify(payload.holidays));
    },
    loadRecords() {
      try {
        const raw = localStorage.getItem(RECORDS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    saveRecords(list) {
      try {
        localStorage.setItem(RECORDS_KEY, JSON.stringify(list.slice(0, 100)));
      } catch {
        const trimmed = list.slice(0, 60).map((r, idx) => (idx > 15 ? { ...r, receiptHtml: '' } : r));
        localStorage.setItem(RECORDS_KEY, JSON.stringify(trimmed));
      }
    },
    loadUiPrefs() {
      try {
        const raw = localStorage.getItem(UI_PREFS_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return {
          showStats: parsed.showStats !== undefined ? Boolean(parsed.showStats) : true,
          tableColumns: normalizeTableColumns(parsed.tableColumns),
          defaultAppointmentLocation: normalizeAppointmentLocation(parsed.defaultAppointmentLocation),
          smoothStepScroll: parsed.smoothStepScroll !== undefined ? Boolean(parsed.smoothStepScroll) : true
        };
      } catch {
        return {
          showStats: true,
          tableColumns: [...DEFAULT_TABLE_COLUMNS],
          defaultAppointmentLocation: DEFAULT_APPOINTMENT_LOCATION,
          smoothStepScroll: true
        };
      }
    },
    saveUiPrefs(prefs) {
      const next = {
        showStats: Boolean(prefs && prefs.showStats),
        tableColumns: normalizeTableColumns(prefs && prefs.tableColumns),
        defaultAppointmentLocation: normalizeAppointmentLocation(prefs && prefs.defaultAppointmentLocation),
        smoothStepScroll: prefs && prefs.smoothStepScroll !== undefined ? Boolean(prefs.smoothStepScroll) : true,
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify(next));
    },
    async syncRecordToDb(record, { keepalive = false } = {}) {
      if (!record || !record.id) return false;
      const id = String(record.id);
      const previousWrite = pendingRecordWrites.get(id) || Promise.resolve();
      const write = previousWrite.catch(() => {}).then(async () => {
        const resp = await fetch('/api/db/records', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ record }),
          keepalive
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok || !data.dbSaved) {
          throw new Error(data.error || 'Database did not save this record.');
        }
        return true;
      });
      pendingRecordWrites.set(id, write);
      try {
        return await write;
      } finally {
        if (pendingRecordWrites.get(id) === write) pendingRecordWrites.delete(id);
      }
    },
    async deleteRecordFromDb(id) {
      if (!id) return false;
      const pendingWrite = pendingRecordWrites.get(String(id));
      if (pendingWrite) await pendingWrite.catch(() => {});
      const resp = await fetch(`/api/db/records?id=${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.dbDeleted) {
        throw new Error(data.error || 'Database did not remove this record.');
      }
      return true;
    },
    async syncUiPrefsToDb(prefs) {
      try {
        const resp = await fetch('/api/db/prefs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            showStats: Boolean(prefs && prefs.showStats),
            tableColumns: normalizeTableColumns(prefs && prefs.tableColumns),
            defaultAppointmentLocation: normalizeAppointmentLocation(prefs && prefs.defaultAppointmentLocation),
            smoothStepScroll: prefs && prefs.smoothStepScroll !== undefined ? Boolean(prefs.smoothStepScroll) : true
          })
        });
        const data = await resp.json();
        return Boolean(resp.ok && data.ok && data.dbSaved);
      } catch {
        return false;
      }
    },
    async syncFromDb() {
      setRecordsSyncStatus('Connecting to database…', 'pending');
      try {
        const recResp = await fetch('/api/db/records', { cache: 'no-store' });
        const recData = await recResp.json();
        if (!recResp.ok || !recData.ok || !recData.dbConnected || !Array.isArray(recData.records)) {
          throw new Error(recData.error || 'Could not load records from the database.');
        }

        this.saveRecords(recData.records);
        renderDashboard();
        setRecordsSyncStatus(`Synced ${recData.records.length} records`, 'success');

        try {
          const prefsResp = await fetch('/api/db/prefs', { cache: 'no-store' });
          if (!prefsResp.ok) return true;
          const prefsData = await prefsResp.json();
          if (prefsData.ok && prefsData.dbConnected && prefsData.prefs) {
            uiPrefs.showStats = Boolean(prefsData.prefs.showStats);
            uiPrefs.tableColumns = normalizeTableColumns(prefsData.prefs.tableColumns);
            uiPrefs.defaultAppointmentLocation = normalizeAppointmentLocation(
              prefsData.prefs.defaultAppointmentLocation
            );
            uiPrefs.smoothStepScroll = prefsData.prefs.smoothStepScroll !== undefined
              ? Boolean(prefsData.prefs.smoothStepScroll)
              : true;
            this.saveUiPrefs(uiPrefs);
            applyDashboardStatsVisibility();
            renderTableColumnSettings();
            renderDefaultAppointmentLocation();
            renderDashboard();
            if ($('settingsSaveStatus')) $('settingsSaveStatus').textContent = 'Preferences synchronized from database';
          }
        } catch {
          // Record loading is authoritative; UI preferences can use their local copy.
        }
        return true;
      } catch (error) {
        setRecordsSyncStatus('Database unavailable', 'error', error.message);
        renderDashboard();
        return false;
      }
    }
  };

  let uiPrefs = StudioStorageAdapter.loadUiPrefs();

  const portalSession = StudioStorageAdapter.loadSession();

  function persistPortalSession() {
    StudioStorageAdapter.saveSession(portalSession);
  }

  function addPortalHolidays(list) {
    if (!Array.isArray(list)) return;
    list.forEach((d) => {
      if (d) portalSession.holidays.add(NU.toAsciiDigits(String(d).trim()));
    });
    persistPortalSession();
  }

  function isPortalHoliday(adYmd, bsAscii) {
    if (adYmd && portalSession.holidays.has(adYmd)) return true;
    if (bsAscii && portalSession.holidays.has(NU.toAsciiDigits(bsAscii))) return true;
    return false;
  }

  const tabs = Array.from(document.querySelectorAll('.tab:not(#preview)'));
  const stepNavs = Array.from(document.querySelectorAll('.step-item'));

  async function apiFetch(url, options = {}) {
    const headers = {
      ...(options.headers || {})
    };
    if (portalSession.sessionToken) {
      headers['x-nid-session'] = portalSession.sessionToken;
    }
    return fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers
    });
  }

  function updatePortalBadge(statusOverrideText = '') {
    const btn = $('portalAuthBtn');
    const lbl = $('portalAuthLabel');
    if (btn && lbl) {
      btn.classList.toggle('verified', portalSession.verified);
      lbl.textContent = statusOverrideText || (portalSession.verified ? 'Live ✓' : 'OTP');
    }
    if ($('sessionTokenDisplay')) {
      $('sessionTokenDisplay').value = portalSession.verified ? portalSession.sessionToken || portalSession.cookieString || '' : '';
    }
    const phoneLabel = $('portalSessionPhone');
    if (phoneLabel) phoneLabel.textContent = portalSession.mobileNumber ? `· ${portalSession.mobileNumber}` : '';
  }

  function updatePortalSessionSyncTime(timestamp = '') {
    const timeLabel = $('portalSessionSyncTime');
    if (timestamp) localStorage.setItem(PORTAL_SESSION_SYNC_KEY, timestamp);
    const savedAt = timestamp || localStorage.getItem(PORTAL_SESSION_SYNC_KEY) || '';
    const date = savedAt ? new Date(savedAt) : null;
    const formatted = date && !Number.isNaN(date.getTime())
      ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : '';
    const text = formatted ? `Session synced ${formatted}` : 'Session not synced';
    if (timeLabel) timeLabel.textContent = text;
    updateLastOtpVerifiedTime();
    const phoneLabel = $('portalSessionPhone');
    if (phoneLabel) phoneLabel.textContent = portalSession.mobileNumber ? `· ${portalSession.mobileNumber}` : '';
  }

  function updateLastOtpVerifiedTime() {
    const timeLabel = $('portalOtpVerifiedTime');
    if (!timeLabel) return;
    const date = portalSession.otpVerifiedAt ? new Date(portalSession.otpVerifiedAt) : null;
    const formatted = date && !Number.isNaN(date.getTime())
      ? date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : '';
    timeLabel.textContent = formatted ? `Last OTP entered ${formatted}` : 'OTP not yet entered';
  }

  function updateFooterAppointmentSummary() {
    const summary = $('footerAppointmentSummary');
    if (!summary) return;
    const selected = DATA.appointmentLocations.find(([code]) => code === $('appointmentLocation')?.value);
    const locationName = selected ? selected[1].split(' / ')[0] : 'Choose location';
    const date = $('appointmentDateBs')?.value?.trim();
    summary.textContent = date ? `${locationName} · ${date}` : `${locationName} · Choose date`;
  }

  function setPortalVerified(verified, extra = {}) {
    portalSession.verified = Boolean(verified);
    if (extra.mobileNumber !== undefined) portalSession.mobileNumber = extra.mobileNumber;
    if (extra.sessionToken !== undefined) portalSession.sessionToken = extra.sessionToken;
    if (extra.cookieString !== undefined) portalSession.cookieString = extra.cookieString;
    if (extra.otpVerifiedAt !== undefined) portalSession.otpVerifiedAt = extra.otpVerifiedAt;
    persistPortalSession();
    updatePortalBadge();
    updateLastOtpVerifiedTime();
  }

  async function closePreviousPortalSession() {
    const hadSession = portalSession.verified || Boolean(portalSession.sessionToken);
    setPortalVerified(false, { mobileNumber: '', sessionToken: '', cookieString: '' });

    if ($('otpMobileInput')) $('otpMobileInput').value = '';
    ['otpBox1', 'otpBox2', 'otpBox3', 'otpBox4'].forEach((id) => {
      if ($(id)) $(id).value = '';
    });

    try {
      await apiFetch('/api/otp/reset', { method: 'POST' });
    } catch {
      // Client state is already cleared even if network is offline
    }
    return hadSession;
  }

  // ==================== HELPERS ====================
  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    const toast = $('toast');
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 3000);
  }

  function normalizeTableColumns(columns) {
    if (!Array.isArray(columns)) return [...DEFAULT_TABLE_COLUMNS];
    const validKeys = new Set(TABLE_COLUMNS.map((column) => column.key));
    const normalized = [...new Set(columns.filter((key) => validKeys.has(key)))];
    return normalized.length ? normalized : [...DEFAULT_TABLE_COLUMNS];
  }

  function normalizeAppointmentLocation(location) {
    const value = String(location || '');
    return DATA.appointmentLocations.some(([code]) => code === value)
      ? value
      : DEFAULT_APPOINTMENT_LOCATION;
  }

  function showAppDialog({
    title = 'Notice',
    message = '',
    confirmLabel = 'OK',
    cancelLabel = '',
    tone = 'info',
    requireText = ''
  } = {}) {
    const modal = $('appDialog');
    const confirmButton = $('appDialogConfirm');
    const cancelButton = $('appDialogCancel');
    $('appDialogTitle').textContent = title;
    $('appDialogMessage').textContent = message;
    confirmButton.textContent = confirmLabel;
    confirmButton.classList.toggle('btn-danger', tone === 'danger');
    cancelButton.textContent = cancelLabel || 'Cancel';
    cancelButton.classList.toggle('hidden', !cancelLabel);
    appDialogRequiredText = String(requireText || '').toUpperCase();
    const verification = $('appDialogVerification');
    const verificationInput = $('appDialogVerificationInput');
    if (verification && verificationInput) {
      verification.classList.toggle('hidden', !appDialogRequiredText);
      verificationInput.value = '';
      verificationInput.placeholder = appDialogRequiredText;
      confirmButton.disabled = Boolean(appDialogRequiredText);
      if (appDialogRequiredText) {
        verificationInput.oninput = () => {
          const cursor = verificationInput.selectionStart;
          verificationInput.value = verificationInput.value.toUpperCase();
          verificationInput.setSelectionRange(cursor, cursor);
          confirmButton.disabled = verificationInput.value !== appDialogRequiredText;
        };
      } else {
        verificationInput.oninput = null;
      }
    } else {
      confirmButton.disabled = false;
    }
    modal.classList.remove('hidden');

    return new Promise((resolve) => {
      appDialogResolve = resolve;
      (appDialogRequiredText ? verificationInput : confirmButton).focus();
    });
  }

  function closeAppDialog(confirmed) {
    if (confirmed && appDialogRequiredText && $('appDialogVerificationInput').value !== appDialogRequiredText) {
      return;
    }
    $('appDialog').classList.add('hidden');
    appDialogRequiredText = '';
    const resolve = appDialogResolve;
    appDialogResolve = null;
    if (resolve) resolve(confirmed);
  }

  function populateSelect(selectEl, items, placeholder, extraTop = []) {
    if (!selectEl) return;
    const prev = selectEl.value;
    selectEl.innerHTML = '';

    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = placeholder;
    selectEl.appendChild(defOpt);

    extraTop.forEach(([value, label]) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      selectEl.appendChild(opt);
    });

    items.forEach((item) => {
      const opt = document.createElement('option');
      if (Array.isArray(item)) {
        opt.value = item[0];
        opt.textContent = item[1];
      } else {
        opt.value = item.value;
        opt.textContent = item.label;
      }
      selectEl.appendChild(opt);
    });

    if (prev) selectEl.value = prev;
    syncSearchSelect(selectEl);
  }

  // ==================== SEARCHABLE COMBOBOX ====================
  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightMatch(text, query) {
    if (!query) return escapeHtml(text);
    const regex = new RegExp(`(${escapeRegExp(query)})`, 'ig');
    return escapeHtml(text).replace(regex, '<mark>$1</mark>');
  }

  function syncSearchSelect(selectEl) {
    if (!selectEl || !selectEl._searchInput) return;
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    const hasVal = Boolean(selectEl.value && selectedOpt);
    selectEl._searchInput.value = hasVal ? selectedOpt.textContent : '';
    const firstOpt = selectEl.options[0];
    const basePlaceholder = firstOpt && firstOpt.value === '' ? firstOpt.textContent : 'Select an option';
    selectEl._searchInput.placeholder = `${basePlaceholder} (type to search)`;
    if (selectEl._searchClear) {
      selectEl._searchClear.classList.toggle('hidden', !hasVal);
    }
    selectEl._searchInput.classList.toggle('is-invalid', selectEl.classList.contains('is-invalid'));
  }

  function syncAllSearchSelects() {
    document.querySelectorAll('select.searchable-select').forEach(syncSearchSelect);
  }

  function initSearchableSelects() {
    document.querySelectorAll('select.searchable-select').forEach((selectEl) => {
      if (selectEl._searchInput) return;

      const wrap = document.createElement('div');
      wrap.className = 'search-select-wrap';
      selectEl.parentNode.insertBefore(wrap, selectEl);
      wrap.appendChild(selectEl);

      selectEl.classList.add('sr-only-select');
      selectEl.tabIndex = -1;
      selectEl.setAttribute('aria-hidden', 'true');

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'form-control search-select-input';
      input.autocomplete = 'off';
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-expanded', 'false');

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'search-select-clear hidden';
      clearBtn.tabIndex = -1;
      clearBtn.setAttribute('aria-label', 'Clear selection');
      clearBtn.textContent = '✕';

      const arrow = document.createElement('span');
      arrow.className = 'search-select-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '▾';

      const menu = document.createElement('ul');
      menu.className = 'search-select-menu hidden';
      menu.setAttribute('role', 'listbox');

      wrap.appendChild(input);
      wrap.appendChild(clearBtn);
      wrap.appendChild(arrow);
      wrap.appendChild(menu);

      selectEl._searchInput = input;
      selectEl._searchMenu = menu;
      selectEl._searchClear = clearBtn;

      let highlightIdx = -1;
      let filteredOptions = [];

      function closeMenu(restoreText = true) {
        menu.classList.add('hidden');
        input.setAttribute('aria-expanded', 'false');
        highlightIdx = -1;
        if (restoreText) {
          syncSearchSelect(selectEl);
        }
      }

      function selectValue(val) {
        selectEl.value = val;
        clearFieldError(selectEl);
        closeMenu(true);
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }

      function updateHighlight(nextIdx) {
        const items = menu.querySelectorAll('.search-select-option');
        if (!items.length) return;
        highlightIdx = (nextIdx + items.length) % items.length;
        items.forEach((li, i) => li.classList.toggle('highlighted', i === highlightIdx));
        items[highlightIdx].scrollIntoView({ block: 'nearest' });
      }

      function renderMenu(queryText) {
        const q = queryText.trim().toLowerCase();
        const allOpts = Array.from(selectEl.options).filter((opt) => opt.value !== '');

        if (!q) {
          filteredOptions = allOpts;
        } else {
          filteredOptions = allOpts
            .filter((opt) => opt.textContent.toLowerCase().includes(q))
            .sort((a, b) => {
              const al = a.textContent.toLowerCase();
              const bl = b.textContent.toLowerCase();
              const aStarts = al.startsWith(q) ? 0 : 1;
              const bStarts = bl.startsWith(q) ? 0 : 1;
              if (aStarts !== bStarts) return aStarts - bStarts;
              return al.indexOf(q) - bl.indexOf(q);
            });
        }

        menu.innerHTML = '';
        highlightIdx = -1;

        if (!filteredOptions.length) {
          const emptyLi = document.createElement('li');
          emptyLi.className = 'search-select-empty';
          emptyLi.textContent = 'No matching options found';
          menu.appendChild(emptyLi);
        } else {
          filteredOptions.forEach((opt, idx) => {
            const li = document.createElement('li');
            li.className = 'search-select-option';
            if (opt.value === selectEl.value) li.classList.add('selected');
            li.setAttribute('role', 'option');
            li.dataset.value = opt.value;
            li.innerHTML = highlightMatch(opt.textContent, queryText.trim());
            li.addEventListener('mousedown', (e) => {
              e.preventDefault(); // prevent input blur before selection
              selectValue(opt.value);
            });
            menu.appendChild(li);
            if (q && idx === 0) {
              highlightIdx = 0;
              li.classList.add('highlighted');
            }
          });
        }

        menu.classList.remove('hidden');
        input.setAttribute('aria-expanded', 'true');
      }

      // Forward native label-for focus to visible input
      selectEl.addEventListener('focus', () => input.focus());

      input.addEventListener('focus', () => {
        input.select();
        renderMenu('');
      });

      input.addEventListener('input', () => {
        clearBtn.classList.toggle('hidden', !input.value && !selectEl.value);
        renderMenu(input.value);
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (menu.classList.contains('hidden')) renderMenu(input.value);
          updateHighlight(highlightIdx + 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (menu.classList.contains('hidden')) renderMenu(input.value);
          updateHighlight(highlightIdx - 1);
        } else if (e.key === 'Enter') {
          if (!menu.classList.contains('hidden')) {
            e.preventDefault();
            e.stopPropagation();
            e._handledByCombobox = true;
            if (highlightIdx >= 0 && filteredOptions[highlightIdx]) {
              selectValue(filteredOptions[highlightIdx].value);
            } else if (filteredOptions.length === 1) {
              selectValue(filteredOptions[0].value);
            }
          }
        } else if (e.key === 'Escape') {
          closeMenu(true);
        } else if (e.key === 'Tab') {
          closeMenu(true);
        }
      });

      input.addEventListener('blur', () => {
        setTimeout(() => {
          if (!wrap.contains(document.activeElement)) {
            if (!input.value.trim() && selectEl.value) {
              selectValue('');
            } else {
              closeMenu(true);
            }
          }
        }, 120);
      });

      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        selectValue('');
        input.focus();
      });

      selectEl.addEventListener('change', () => syncSearchSelect(selectEl));
      syncSearchSelect(selectEl);
    });
  }

  function getLocalLevelsForDistrict(districtId) {
    if (!districtId) return [];
    const list = DATA.localLevelsByDistrict[String(districtId)];
    if (Array.isArray(list)) {
      return list.map((item, idx) => {
        if (Array.isArray(item)) {
          return { value: String(item[0]), label: item[1] };
        }
        return { value: `${districtId}-${idx + 1}`, label: item };
      });
    }
    return [];
  }

  function generateRequestNumber() {
    let digits = '5';
    for (let i = 0; i < 12; i++) {
      digits += Math.floor(Math.random() * 10);
    }
    return digits;
  }

  function formatDateAscii(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // ==================== INITIALIZE DROPDOWNS ====================
  function initSelects() {
    populateSelect($('birthDistrictPlace'), DATA.districts, 'SELECT BIRTH PLACE', [['78', 'Other / अन्य']]);
    populateSelect($('ccIssuingDistrict'), DATA.districts, 'SELECT DISTRICT');
    populateSelect($('ccPrevNatCountry'), DATA.countries, 'SELECT COUNTRY (If applicable)');
    populateSelect($('educationLevel'), DATA.educationLevels, 'SELECT EDUCATION');
    populateSelect($('profession'), DATA.professions, 'SELECT PROFESSION');
    populateSelect($('caste'), DATA.castes, 'SELECT CASTE');
    populateSelect($('religion'), DATA.religions, 'SELECT RELIGION');
    populateSelect($('appointmentLocation'), DATA.appointmentLocations, 'SELECT APPOINTMENT LOCATION');
    if (!$('appointmentLocation').value) {
      $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    }
    setupFooterAppointmentPicker();

    document.querySelectorAll('.address-state').forEach((el) => {
      populateSelect(el, DATA.states, 'SELECT STATE');
    });
  }

  // ==================== CASCADING ADDRESSES ====================
  function updateDistrictOptions(prefix, stateId, selectedDistrict = '') {
    const distSelect = $(`${prefix}District`);
    const munSelect = $(`${prefix}RurMun`);
    const filtered = stateId ? DATA.districts.filter((d) => d.stateId === String(stateId)) : [];
    populateSelect(distSelect, filtered, 'SELECT DISTRICT');
    if (selectedDistrict) distSelect.value = selectedDistrict;
    updateMunOptions(prefix, distSelect.value);
  }

  function updateMunOptions(prefix, districtId, selectedMun = '') {
    const munSelect = $(`${prefix}RurMun`);
    const items = getLocalLevelsForDistrict(districtId);
    populateSelect(munSelect, items, 'SELECT LOCAL-LEVEL');
    if (selectedMun) munSelect.value = selectedMun;
  }

  function setupCascadingAddresses() {
    document.querySelectorAll('.address-state').forEach((stateEl) => {
      stateEl.addEventListener('change', () => {
        const prefix = stateEl.dataset.prefix;
        updateDistrictOptions(prefix, stateEl.value);
      });
    });

    document.querySelectorAll('.address-district').forEach((distEl) => {
      distEl.addEventListener('change', () => {
        const prefix = distEl.dataset.prefix;
        updateMunOptions(prefix, distEl.value);
      });
    });

    document.querySelectorAll('.copycheck').forEach((checkbox) => {
      checkbox.addEventListener('change', () => {
        const target = checkbox.dataset.target;
        if (!checkbox.checked) return;

        const permState = $('permState').value;
        const permDist = $('permDistrict').value;
        const permMun = $('permRurMun').value;
        const permWard = $('permWardLoc').value;
        const permTolLoc = $('permVillageTolLoc').value;
        const permTol = $('permVillageTol').value;

        if (!permState && !permDist && !permTolLoc) {
          showToast('Please fill Applicant Permanent Address first.');
          checkbox.checked = false;
          return;
        }

        $(`${target}State`).value = permState;
        syncSearchSelect($(`${target}State`));
        updateDistrictOptions(target, permState, permDist);
        updateMunOptions(target, permDist, permMun);
        if ($(`${target}WardLoc`)) $(`${target}WardLoc`).value = permWard;
        if ($(`${target}VillageTolLoc`)) $(`${target}VillageTolLoc`).value = permTolLoc;
        if ($(`${target}VillageTol`)) $(`${target}VillageTol`).value = permTol;

        showToast(`Copied Permanent Address to ${target.charAt(0).toUpperCase() + target.slice(1)} Address.`);
      });
    });
  }

  // ==================== CONDITIONAL SECTIONS ====================
  function syncBirthPlaceOther() {
    const isOther = $('birthDistrictPlace').value === '78';
    const wrap = $('birthDistrictPlaceOthersWrap');
    const input = $('birthDistrictPlaceOtherInput');
    wrap.classList.toggle('hidden', !isOther);
    input.required = isOther;
    if (!isOther) {
      input.value = '';
      clearFieldError(input);
    }
  }

  const NAME_FIELD_GROUPS = [
    { prefix: '', hintPrefix: 'applicant' },
    { prefix: 'father', hintPrefix: 'father' },
    { prefix: 'mother', hintPrefix: 'mother' },
    { prefix: 'grandFather', hintPrefix: 'grandFather' },
    { prefix: 'grandMother', hintPrefix: 'grandMother' },
    { prefix: 'spouse', hintPrefix: 'spouse' },
    { prefix: 'guardian', hintPrefix: 'guardian' }
  ];

  function getHiddenNameIds(prefix, lang) {
    const suffix = lang === 'np' ? 'Loc' : '';
    if (!prefix) {
      return {
        fullId: `applicantFullName${suffix}`,
        hintId: `applicantName${suffix}SplitHint`,
        firstId: `firstName${suffix}`,
        middleId: `middleName${suffix}`,
        lastId: `lastName${suffix}`
      };
    }
    return {
      fullId: `${prefix}FullName${suffix}`,
      hintId: `${prefix}Name${suffix}SplitHint`,
      firstId: `${prefix}FirstName${suffix}`,
      middleId: `${prefix}MiddleName${suffix}`,
      lastId: `${prefix}LastName${suffix}`
    };
  }

  function splitFullNameParts(rawValue) {
    const clean = String(rawValue || '').trim().replace(/\s+/g, ' ');
    if (!clean) return { first: '', middle: '', last: '' };
    const words = clean.split(' ').filter(Boolean);
    if (words.length === 1) {
      return { first: words[0], middle: '', last: '' };
    }
    if (words.length === 2) {
      return { first: words[0], middle: '', last: words[1] };
    }
    return {
      first: words[0],
      middle: words[1],
      last: words.slice(2).join(' ')
    };
  }

  function updateNameSplitHint(hintId, parts, lang) {
    const hint = $(hintId);
    if (!hint) return;
    if (!parts.first && !parts.middle && !parts.last) {
      hint.textContent = '';
      return;
    }
    if (lang === 'np') {
      hint.textContent = `पहिलो: ${parts.first || '—'} · बीचको: ${parts.middle || '—'} · थर: ${parts.last || '—'}`;
    } else {
      hint.textContent = `First: ${parts.first || '—'} · Middle: ${parts.middle || '—'} · Last: ${parts.last || '—'}`;
    }
  }

  function syncFullNameGroup(prefix, lang) {
    const ids = getHiddenNameIds(prefix, lang);
    const fullEl = $(ids.fullId);
    if (!fullEl) return;
    const parts = splitFullNameParts(fullEl.value);
    if ($(ids.firstId)) $(ids.firstId).value = parts.first;
    if ($(ids.middleId)) $(ids.middleId).value = parts.middle;
    if ($(ids.lastId)) $(ids.lastId).value = parts.last;
    updateNameSplitHint(ids.hintId, parts, lang);
  }

  function hydrateFullNameInputsFromHidden() {
    NAME_FIELD_GROUPS.forEach(({ prefix }) => {
      ['en', 'np'].forEach((lang) => {
        const ids = getHiddenNameIds(prefix, lang);
        const fullEl = $(ids.fullId);
        if (!fullEl) return;
        const f = $(ids.firstId) ? $(ids.firstId).value.trim() : '';
        const m = $(ids.middleId) ? $(ids.middleId).value.trim() : '';
        const l = $(ids.lastId) ? $(ids.lastId).value.trim() : '';
        const joined = [f, m, l].filter(Boolean).join(' ');
        if (joined || !fullEl.value) {
          fullEl.value = lang === 'en' ? joined.toUpperCase() : joined;
        }
        syncFullNameGroup(prefix, lang);
      });
    });
  }

  function syncFatherVisibility() {
    const unknown = $('fatherStatus').value === '2';
    const card = $('fatherCard');
    const reqFields = ['fatherFullNameLoc', 'fatherFullName'];
    card.classList.toggle('hidden', unknown);
    reqFields.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.required = !unknown;
      el.classList.toggle('validation', !unknown);
      if (unknown) clearFieldError(el);
    });
  }

  function syncSpouseState() {
    const status = $('maritalStatus').value;
    const ccType = $('ccType').value;
    const isMarriageNaturalized = ccType === '3';
    const hideSpouse = !isMarriageNaturalized && (status === '' || status === '2' || status === '4');
    const isMarried = status === '1' || isMarriageNaturalized;
    const card = $('spouseCard');
    const badge = $('spouseBadge');
    const spouseCCGroup = $('spouseCCGroup');
    const spouseCCInput = $('spouseCCNumberLoc');
    const reqFields = ['spouseFullNameLoc', 'spouseFullName'];

    card.classList.toggle('hidden', hideSpouse);
    if (!hideSpouse) {
      setCollapsibleState('spouseBody', true);
    }

    if (isMarried) {
      badge.textContent = 'Required';
      badge.className = 'badge-required';
    } else {
      badge.textContent = 'Optional';
      badge.className = 'badge-optional';
    }

    reqFields.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.required = isMarried;
      el.classList.toggle('validation', isMarried);
      if (!isMarried) clearFieldError(el);
    });

    if (spouseCCGroup && spouseCCInput) {
      spouseCCGroup.classList.toggle('hidden', !isMarriageNaturalized);
      spouseCCInput.required = isMarriageNaturalized;
      spouseCCInput.classList.toggle('validation', isMarriageNaturalized);
      if (!isMarriageNaturalized) clearFieldError(spouseCCInput);
    }
  }

  function syncCitizenshipRules() {
    const ccType = $('ccType').value;
    const isNaturalized = ccType === '2';

    const fatherSub = $('fatherAddressSubcard');
    const motherSub = $('motherAddressSubcard');
    const fatherForeign = $('fatherForeignAddressLoc');
    const motherForeign = $('motherForeignAddressLoc');

    if (fatherSub && fatherForeign) {
      fatherSub.classList.toggle('hidden', !isNaturalized);
      fatherForeign.required = isNaturalized && $('fatherStatus').value !== '2';
      fatherForeign.classList.toggle('validation', fatherForeign.required);
      if (isNaturalized) {
        setCollapsibleState('fatherAddressBody', true);
      } else {
        setCollapsibleState('fatherAddressBody', false);
        clearFieldError(fatherForeign);
      }
    }

    if (motherSub && motherForeign) {
      motherSub.classList.toggle('hidden', !isNaturalized);
      motherForeign.required = isNaturalized;
      motherForeign.classList.toggle('validation', isNaturalized);
      if (isNaturalized) {
        setCollapsibleState('motherAddressBody', true);
      } else {
        setCollapsibleState('motherAddressBody', false);
        clearFieldError(motherForeign);
      }
    }

    syncSpouseState();
  }

  function syncGuardianVisibility() {
    const enabled = $('enableGuardianToggle').checked;
    const body = $('guardianBody');
    const reqFields = ['guardianFullNameLoc', 'guardianFullName'];
    body.classList.toggle('hidden', !enabled);
    reqFields.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.required = enabled;
      el.classList.toggle('validation', enabled);
      if (!enabled) clearFieldError(el);
    });
  }

  function setCollapsibleState(targetId, isOpen) {
    const target = $(targetId);
    if (!target) return;
    target.classList.toggle('hidden', !isOpen);

    document.querySelectorAll(`[data-minimize-target="${targetId}"]`).forEach((btn) => {
      btn.textContent = isOpen ? '−' : '+';
    });

    const subHead = target.previousElementSibling;
    if (subHead && subHead.classList.contains('subcard-head')) {
      subHead.classList.toggle('is-open', isOpen);
      const hint = subHead.querySelector('.hover-hint-pill');
      if (hint) hint.textContent = isOpen ? 'Open' : 'Click to open';
    }
    if (subHead && subHead.classList.contains('card-header')) {
      subHead.classList.toggle('is-collapsed', !isOpen);
    }
  }

  function setupConditionalControls() {
    $('birthDistrictPlace').addEventListener('change', syncBirthPlaceOther);
    $('fatherStatus').addEventListener('change', () => {
      syncFatherVisibility();
      syncCitizenshipRules();
    });
    $('maritalStatus').addEventListener('change', syncSpouseState);
    $('ccType').addEventListener('change', syncCitizenshipRules);
    $('enableGuardianToggle').addEventListener('change', syncGuardianVisibility);

    document.querySelectorAll('[data-minimize-target]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const targetId = btn.dataset.minimizeTarget;
        const target = $(targetId);
        if (!target) return;
        setCollapsibleState(targetId, target.classList.contains('hidden'));
      });
    });

    document.querySelectorAll('[data-address-toggle]').forEach((headerEl) => {
      headerEl.addEventListener('click', (e) => {
        if (e.target.closest('.copy-pill') || e.target.closest('[data-minimize-target]')) return;
        const targetId = headerEl.dataset.addressToggle;
        const target = $(targetId);
        if (!target) return;
        setCollapsibleState(targetId, target.classList.contains('hidden'));
      });
    });

    // Prevent clicking Copy checkbox from collapsing/toggling the hover header
    document.querySelectorAll('.copy-pill').forEach((pill) => {
      pill.addEventListener('click', (e) => e.stopPropagation());
    });

    syncBirthPlaceOther();
    syncFatherVisibility();
    syncGuardianVisibility();
    ['tempAddressFields', 'fatherAddressBody', 'motherAddressBody', 'spouseAddressBody'].forEach((id) => {
      setCollapsibleState(id, false);
    });
    syncCitizenshipRules();
  }

  // ==================== BS <-> AD DATE SYNC ====================
  function formatYmdDigits(raw) {
    const digits = NU.toAsciiDigits(raw).replace(/\D/g, '').slice(0, 8);
    if (digits.length <= 4) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
  }

  function isValidAdDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const [y, m, d] = dateStr.split('-').map(Number);
    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function getAgeFromAdDate(dateStr) {
    if (!isValidAdDate(dateStr)) return null;
    const [year, month, day] = dateStr.split('-').map(Number);
    const today = new Date();
    let age = today.getFullYear() - year;
    if (
      today.getMonth() + 1 < month ||
      (today.getMonth() + 1 === month && today.getDate() < day)
    ) {
      age -= 1;
    }
    return age;
  }

  function updateApplicantAgeValidation(adDate) {
    const dobBs = $('dobLoc');
    const age = getAgeFromAdDate(adDate);
    if (age === null) return;
    if (age < 16) {
      setFieldError(dobBs, 'Applicants must be at least 16 years old.');
    } else {
      const error = dobBs.closest('.field-group')?.querySelector('.field-error');
      if (error?.textContent === 'Applicants must be at least 16 years old.') {
        clearFieldError(dobBs);
      }
    }
  }

  function formatYmdDigitsNepali(raw) {
    return NU.toDevanagariDigits(formatYmdDigits(raw));
  }

  function applyAutoHyphenMask(input) {
    const formatted = input.classList.contains('nepaliDate')
      ? formatYmdDigitsNepali(input.value)
      : formatYmdDigits(input.value);
    if (input.value !== formatted) {
      input.value = formatted;
    }
  }

  function setupDateConverters() {
    const dobAd = $('dob');
    const dobPicker = $('dobPicker');
    const dobBs = $('dobLoc');
    const apDate = $('appointmentDate');

    // Auto-insert "-" for all YYYY-MM-DD text date inputs
    document.querySelectorAll('.auto-date').forEach((input) => {
      let composing = false;
      input.addEventListener('compositionstart', () => {
        composing = true;
      });
      input.addEventListener('compositionend', () => {
        composing = false;
        applyAutoHyphenMask(input);
      });
      input.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        applyAutoHyphenMask(input);
      });
    });

    function convertBsToAdLive() {
      const val = NU.toAsciiDigits(dobBs.value.trim());
      if (val.length < 10) return;
      const converted = NU.bsToAd(val);
      if (converted) {
        dobAd.value = converted;
        if (dobPicker) dobPicker.value = converted;
        clearFieldError(dobAd);
        clearFieldError(dobBs);
        updateApplicantAgeValidation(converted);
      } else {
        setFieldError(dobBs, 'Invalid BS date. Use YYYY-MM-DD (2000–2090 BS).');
      }
    }

    function convertAdToBsLive() {
      const val = dobAd.value.trim();
      if (val.length < 10) return;
      if (!isValidAdDate(val)) {
        setFieldError(dobAd, 'Invalid AD date. Use YYYY-MM-DD.');
        return;
      }
      if (dobPicker) dobPicker.value = val;
      const converted = NU.adToBs(val);
      if (converted) {
        dobBs.value = NU.toDevanagariDigits(converted);
        clearFieldError(dobBs);
        clearFieldError(dobAd);
        updateApplicantAgeValidation(val);
      }
    }

    dobBs.addEventListener('input', (e) => {
      if (!e.isComposing) convertBsToAdLive();
    });
    dobBs.addEventListener('blur', convertBsToAdLive);

    dobAd.addEventListener('input', convertAdToBsLive);
    dobAd.addEventListener('blur', convertAdToBsLive);

    if (dobPicker) {
      dobPicker.addEventListener('change', () => {
        if (!dobPicker.value) return;
        dobAd.value = dobPicker.value; // already YYYY-MM-DD
        const converted = NU.adToBs(dobPicker.value);
        if (converted) {
          dobBs.value = NU.toDevanagariDigits(converted);
          clearFieldError(dobBs);
          updateApplicantAgeValidation(dobPicker.value);
        }
        clearFieldError(dobAd);
      });
    }

    // Default appointment date to tomorrow (or Sunday if Saturday) synced to Nepali BS input + popup
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (tomorrow.getDay() === 6) tomorrow.setDate(tomorrow.getDate() + 1);
    syncAppointmentDateFromAd(formatDateAscii(tomorrow));

    setupAppointmentBsCalendar();
  }

  function syncAppointmentDateFromAd(adYmd) {
    const apAd = $('appointmentDate');
    const apBs = $('appointmentDateBs');
    if (!apAd) return;
    apAd.value = adYmd || '';
    if (apBs) {
      const bs = adYmd ? NU.adToBs(adYmd) : '';
      apBs.value = bs ? NU.toDevanagariDigits(bs) : '';
    }
    updateAppointmentBsHint();
    updateFooterAppointmentSummary();
  }

  function setupAppointmentBsCalendar() {
    const apBs = $('appointmentDateBs');
    const apAd = $('appointmentDate');
    const toggleBtn = $('appointmentCalToggleBtn');
    const popup = $('bsCalendarPopup');
    if (!apBs || !apAd || !popup) return;

    setupBsDatePicker({
      bsInput: apBs,
      adInput: apAd,
      popup,
      toggleBtn,
      onDateSelected: (adDate) => {
        syncAppointmentDateFromAd(adDate);
        clearFieldError(apBs);
      }
    });
  }

  function setupBsDatePicker({ bsInput, adInput, popup, toggleBtn, onDateSelected }) {
    let calendarState = null;
    const getTodayBsParts = () => (NU.adToBs(formatDateAscii(new Date())) || '2083-08-16').split('-').map(Number);
    const close = () => popup.classList.add('hidden');

    const render = () => {
      if (!calendarState) return;
      const { year, month } = calendarState;
      const daysInMonth = NU.getBsMonthDays(year, month);
      const firstDayAd = NU.bsToAd(`${year}-${String(month).padStart(2, '0')}-01`);
      const startWeekday = firstDayAd ? new Date(`${firstDayAd}T00:00:00`).getDay() : 0;
      const todayAd = formatDateAscii(new Date());
      const todayBs = NU.adToBs(todayAd);
      const selectedBs = NU.toAsciiDigits(bsInput.value.trim());
      const monthName = (NU.BS_MONTH_NAMES_NP && NU.BS_MONTH_NAMES_NP[month - 1]) || String(month);
      let daysHtml = '<span></span>'.repeat(startWeekday);

      for (let day = 1; day <= daysInMonth; day++) {
        const bsDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const adDate = NU.bsToAd(bsDate);
        const weekday = adDate ? new Date(`${adDate}T00:00:00`).getDay() : (startWeekday + day - 1) % 7;
        const classes = ['bs-cal-day'];
        if (weekday === 6) classes.push('saturday');
        if (isPortalHoliday(adDate, bsDate)) classes.push('holiday');
        if (bsDate === todayBs) classes.push('today');
        if (bsDate === selectedBs) classes.push('selected');
        const disabled = weekday === 6 || (adDate && adDate < todayAd) || isPortalHoliday(adDate, bsDate);
        daysHtml += `<button type="button" class="${classes.join(' ')}" data-bs="${bsDate}" data-ad="${adDate || ''}" ${disabled ? 'disabled' : ''}>${NU.toDevanagariDigits(day)}</button>`;
      }

      popup.innerHTML = `
        <div class="bs-cal-header">
          <button type="button" class="bs-cal-nav" data-cal-nav="-1" title="Previous BS Month">‹</button>
          <span class="bs-cal-title">${NU.toDevanagariDigits(year)} ${monthName} (${year})</span>
          <button type="button" class="bs-cal-nav" data-cal-nav="1" title="Next BS Month">›</button>
        </div>
        <div class="bs-cal-weekdays"><span>आइत</span><span>सोम</span><span>मंगल</span><span>बुध</span><span>बिही</span><span>शुक्र</span><span>शनि</span></div>
        <div class="bs-cal-days">${daysHtml}</div>
        <div class="bs-cal-footer"><span>रातो: शनिबार / बिदा</span><button type="button" class="btn-chip" data-cal-today="1" style="padding:2px 8px; font-size:11.5px;">आज (Today)</button></div>`;

      popup.querySelectorAll('[data-cal-nav]').forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          calendarState.month += Number(button.dataset.calNav);
          if (calendarState.month < 1) {
            calendarState.month = 12;
            calendarState.year--;
          } else if (calendarState.month > 12) {
            calendarState.month = 1;
            calendarState.year++;
          }
          render();
        });
      });
      popup.querySelector('[data-cal-today]')?.addEventListener('click', (event) => {
        event.stopPropagation();
        const [yearNow, monthNow] = getTodayBsParts();
        calendarState = { year: yearNow, month: monthNow };
        render();
      });
      popup.querySelectorAll('.bs-cal-day:not(:disabled)').forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const adDate = button.dataset.ad;
          if (!adDate) return;
          adInput.value = adDate;
          bsInput.value = NU.toDevanagariDigits(button.dataset.bs);
          onDateSelected(adDate);
          close();
        });
      });
    };

    const open = () => {
      const currentBs = NU.toAsciiDigits(bsInput.value.trim()) ||
        NU.adToBs(adInput.value) ||
        NU.adToBs(formatDateAscii(new Date())) ||
        '2083-08-16';
      const [year, month] = currentBs.split('-').map(Number);
      calendarState = { year: year || 2083, month: month || 8 };
      render();
      popup.classList.remove('hidden');
    };

    toggleBtn?.addEventListener('click', (event) => {
      event.stopPropagation();
      popup.classList.contains('hidden') ? open() : close();
    });
    bsInput.addEventListener('focus', open);
    bsInput.addEventListener('input', (event) => {
      if (event.isComposing) return;
      const digits = NU.toAsciiDigits(bsInput.value).replace(/\D/g, '').slice(0, 8);
      let masked = digits;
      if (digits.length > 4 && digits.length <= 6) masked = `${digits.slice(0, 4)}-${digits.slice(4)}`;
      else if (digits.length > 6) masked = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
      bsInput.value = NU.toDevanagariDigits(masked);
      if (masked.length !== 10) return;
      const adDate = NU.bsToAd(masked);
      if (!adDate) {
        setFieldError(bsInput, 'Invalid BS date.');
        return;
      }
      adInput.value = adDate;
      onDateSelected(adDate);
      if (!popup.classList.contains('hidden')) {
        const [year, month] = masked.split('-').map(Number);
        calendarState = { year, month };
        render();
      }
    });
    document.addEventListener('click', (event) => {
      if (!popup.contains(event.target) && event.target !== bsInput && event.target !== toggleBtn) close();
    });
  }

  function updateAppointmentBsHint() {
    const val = $('appointmentDate').value;
    const hint = $('appointmentDateBsHint');
    if (!hint) return;
    if (!val) {
      hint.textContent = 'Select a working day in BS (Sun–Fri).';
      return;
    }
    const bs = NU.adToBs(val);
    const bsNp = bs ? NU.toDevanagariDigits(bs) : '';
    const day = new Date(val + 'T00:00:00').getDay();
    if (day === 6) {
      hint.textContent = `BS: ${bsNp || 'N/A'} (AD ${val}) — Offices are closed on Saturdays.`;
    } else if (isPortalHoliday(val, bs)) {
      hint.textContent = `BS: ${bsNp || 'N/A'} (AD ${val}) — Public Holiday.`;
    } else {
      hint.textContent = bsNp ? `BS: ${bsNp} · AD: ${val}` : 'Select a working day in BS (Sun–Fri).';
    }
  }

  // ==================== ROMANIZED NEPALI HELPER & NEPALI-ONLY GUARD ====================
  function stripAsciiLettersPreserveCursor(input) {
    const raw = input.value;
    if (!/[A-Za-z]/.test(raw)) return false;
    const start = input.selectionStart || 0;
    const before = raw.slice(0, start).replace(/[A-Za-z]+/g, '');
    input.value = raw.replace(/[A-Za-z]+/g, '');
    if (document.activeElement === input && typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(before.length, before.length);
    }
    return true;
  }

  function convertDigitsToNepaliPreserveCursor(input) {
    const raw = input.value;
    if (!/[0-9]/.test(raw)) return;
    const start = input.selectionStart || 0;
    input.value = NU.toDevanagariDigits(raw);
    if (document.activeElement === input && typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(start, start);
    }
  }

  function transformValuePreserveCursor(input, fn) {
    const raw = input.value;
    const next = fn(raw);
    if (next === raw) return false;
    const start = input.selectionStart || 0;
    const prefix = fn(raw.slice(0, start));
    input.value = next;
    if (document.activeElement === input && typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(prefix.length, prefix.length);
    }
    return true;
  }

  function stripDevanagariPreserveCursor(input) {
    const val = input.value;
    const cleaned = val.replace(/[\u0900-\u097F]+/g, '');
    if (cleaned === val) return false;
    const start = input.selectionStart;
    input.value = cleaned;
    if (typeof start === 'number') {
      const diff = val.length - cleaned.length;
      const nextPos = Math.max(0, start - diff);
      input.setSelectionRange(nextPos, nextPos);
    }
    return true;
  }

  function setupTextFormattingRules() {
    // English-only name inputs: disallow Devanagari font/characters cleanly
    document.querySelectorAll('.english-name-only').forEach((input) => {
      let composing = false;
      input.addEventListener('compositionstart', () => {
        composing = true;
      });
      input.addEventListener('compositionend', () => {
        composing = false;
        if (stripDevanagariPreserveCursor(input)) {
          setFieldError(input, 'English name must use English letters only (no Nepali font).');
        }
      });
      input.addEventListener('keydown', (e) => {
        if (composing || e.isComposing) return;
        if (/[\u0900-\u097F]/.test(e.key)) {
          e.preventDefault();
          setFieldError(input, 'English name must use English letters only (no Nepali font).');
        }
      });
      input.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        if (stripDevanagariPreserveCursor(input)) {
          setFieldError(input, 'English name must use English letters only (no Nepali font).');
        }
      });
      input.addEventListener('blur', () => {
        if (input.value) {
          input.value = input.value.replace(/[\u0900-\u097F]+/g, '').trim().replace(/\s{2,}/g, ' ');
        }
      });
    });

    // English fields: CAPITAL LETTERS ONLY
    document.querySelectorAll('.english-caps').forEach((input) => {
      let composing = false;
      input.addEventListener('compositionstart', () => {
        composing = true;
      });
      input.addEventListener('compositionend', () => {
        composing = false;
        transformValuePreserveCursor(input, (v) => v.toUpperCase());
      });
      input.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        transformValuePreserveCursor(input, (v) => v.toUpperCase());
      });
      input.addEventListener('blur', () => {
        if (input.value) input.value = input.value.toUpperCase();
      });
    });

    // Split full names consistently: one word is first; with two, the second is last;
    // with three or more, the second is middle and the rest form the last name.
    document.querySelectorAll('.full-name-input').forEach((input) => {
      const prefix = input.dataset.namePrefix || '';
      const lang = input.dataset.nameLang === 'np' ? 'np' : 'en';
      const syncHandler = () => {
        syncFullNameGroup(prefix, lang);
      };
      input.addEventListener('input', syncHandler);
      input.addEventListener('compositionend', syncHandler);
      input.addEventListener('blur', () => {
        if (input.value) {
          input.value = input.value.trim().replace(/\s{2,}/g, ' ');
        }
        syncHandler();
      });
    });

    // First & Middle Names: ONLY ONE WORD (no spaces)
    document.querySelectorAll('.single-word').forEach((input) => {
      let composing = false;
      input.addEventListener('compositionstart', () => {
        composing = true;
      });
      input.addEventListener('compositionend', () => {
        composing = false;
        transformValuePreserveCursor(input, (v) => v.replace(/\s+/g, ''));
      });
      input.addEventListener('keydown', (e) => {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === ' ') {
          e.preventDefault();
        }
      });
      input.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        transformValuePreserveCursor(input, (v) => v.replace(/\s+/g, ''));
      });
      input.addEventListener('blur', () => {
        if (input.value) input.value = input.value.replace(/\s+/g, '');
      });
    });

    // Last Name / Surname: multiple words allowed, no leading/double/trailing space
    document.querySelectorAll('.surname-field').forEach((input) => {
      let composing = false;
      input.addEventListener('compositionstart', () => {
        composing = true;
      });
      input.addEventListener('compositionend', () => {
        composing = false;
        transformValuePreserveCursor(input, (v) => v.replace(/^\s+/, '').replace(/\s{2,}/g, ' '));
      });
      input.addEventListener('keydown', (e) => {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === ' ') {
          const pos = input.selectionStart || 0;
          const prevChar = input.value.charAt(pos - 1);
          if (pos === 0 || prevChar === ' ') {
            e.preventDefault();
          }
        }
      });
      input.addEventListener('input', (e) => {
        if (composing || e.isComposing) return;
        transformValuePreserveCursor(input, (v) => v.replace(/^\s+/, '').replace(/\s{2,}/g, ' '));
      });
      input.addEventListener('blur', () => {
        if (input.value) {
          input.value = input.value.trim().replace(/\s{2,}/g, ' ');
        }
      });
    });
  }

  function setupRomanizedNepali() {
    const toggle = $('romanizedToggle');
    document.querySelectorAll('.nepalify').forEach((input) => {
      let isComposing = false;

      input.addEventListener('compositionstart', () => {
        isComposing = true;
      });

      input.addEventListener('compositionend', () => {
        isComposing = false;
        // Do not alter IME-committed Devanagari text (prevents Google/OS IME duplication)
        if (!toggle.checked && stripAsciiLettersPreserveCursor(input)) {
          setFieldError(input, 'English letters are not allowed in Nepali fields.');
        }
        if (input.classList.contains('nepali-digits')) {
          convertDigitsToNepaliPreserveCursor(input);
        }
      });

      input.addEventListener('input', (e) => {
        if (isComposing || e.isComposing) return;
        if (!toggle.checked && stripAsciiLettersPreserveCursor(input)) {
          setFieldError(input, 'English letters are not allowed in Nepali fields.');
        }
        if (input.classList.contains('nepali-digits')) {
          convertDigitsToNepaliPreserveCursor(input);
        }
      });

      input.addEventListener('keydown', (e) => {
        if (isComposing || e.isComposing || e.keyCode === 229) return;
        if (!toggle.checked) {
          if (/^[A-Za-z]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            setFieldError(input, 'English letters are not allowed in Nepali fields.');
          }
          return;
        }
        if ((e.key === ' ' || e.key === 'Enter') && /[A-Za-z0-9]/.test(input.value)) {
          const converted = NU.romanToNepali(input.value);
          if (converted !== input.value) {
            input.value = converted;
          }
        }
      });

      input.addEventListener('blur', () => {
        if (isComposing || !input.value) return;
        if (toggle.checked && /[A-Za-z0-9]/.test(input.value)) {
          const converted = NU.romanToNepali(input.value);
          if (converted !== input.value) {
            input.value = converted;
          }
        }
        if (/[A-Za-z]/.test(input.value)) {
          input.value = input.value.replace(/[A-Za-z]+/g, '').trim();
        }
        if (input.classList.contains('nepali-digits')) {
          convertDigitsToNepaliPreserveCursor(input);
        }
      });
    });
  }

  // ==================== APPOINTMENT SLOTS ====================
  function setupAppointment() {
    const locSelect = $('appointmentLocation');
    const searchBtn = $('appointmentbtn');
    const othersNotice = $('othersLocationNotice');
    const slotsPanel = $('dashboard_show_hide');
    const tbody = $('dynamicTable');
    let activeSlotSearchId = 0;
    let activeSlotSearchPromise = null;

    function getTodayWorkingYmd() {
      const dt = new Date();
      if (dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
      return formatDateAscii(dt);
    }

    function getNextWorkingYmd(ymd) {
      const dt = new Date(ymd + 'T00:00:00');
      dt.setDate(dt.getDate() + 1);
      if (dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
      return formatDateAscii(dt);
    }

    let lastAutoSlotSearchKey = '';

    function applySelectedSlot(slotTime, locText, dateVal, bsDateNp, focusSubmitBtn = false) {
      $('appointmentTimeSlot').value = slotTime;
      $('selectedSlotLabel').textContent = `${locText.split(' / ')[0]} — ${dateVal}${bsDateNp ? ` (${bsDateNp} BS)` : ''} · ${slotTime}`;
      $('selectedSlotSummary').classList.remove('hidden');
      $('validationBanner').classList.add('hidden');
      showToast(`Selected ${slotTime}${bsDateNp ? ` (${bsDateNp} BS)` : ''}`);
      if (focusSubmitBtn && $('submitBtn')) {
        setTimeout(() => {
          $('submitBtn').focus();
        }, 40);
      }
    }

    function renderSlotsTable(slots, locText, dateVal, bsDateNp, autoSelectFirst = false) {
      tbody.innerHTML = '';
      let autoSelected = false;
      const currentSlot = $('appointmentTimeSlot').value;

      slots.forEach((slot, idx) => {
        const tr = document.createElement('tr');
        const shouldAutoSelect = autoSelectFirst && !autoSelected && slot.quota > 0;
        const isSelected = shouldAutoSelect || (!autoSelectFirst && currentSlot === slot.time);
        if (shouldAutoSelect) autoSelected = true;
        if (isSelected) tr.classList.add('selected-row');

        let quotaClass = 'quota-high';
        if (slot.quota === 0) quotaClass = 'quota-full';
        else if (slot.quota <= 5) quotaClass = 'quota-low';

        tr.innerHTML = `
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(slot.time)}</strong></td>
          <td><span class="quota-pill ${quotaClass}">${slot.quota === 0 ? 'Full' : `${slot.quota} seats`}</span></td>
          <td>
            <button type="button" class="${isSelected ? 'btn-success' : 'btn-primary'} btn-sm select-slot-btn" ${slot.quota === 0 ? 'disabled' : ''}>
              ${isSelected ? 'Selected ✓' : 'Select Slot'}
            </button>
          </td>
        `;

        const btn = tr.querySelector('.select-slot-btn');
        btn.addEventListener('click', () => {
          tbody.querySelectorAll('tr').forEach((r) => r.classList.remove('selected-row'));
          tbody.querySelectorAll('.select-slot-btn').forEach((b) => {
            b.textContent = 'Select Slot';
            b.className = 'btn-primary btn-sm select-slot-btn';
          });
          tr.classList.add('selected-row');
          btn.textContent = 'Selected ✓';
          btn.className = 'btn-success btn-sm select-slot-btn';
          applySelectedSlot(slot.time, locText, dateVal, bsDateNp, true);
        });

        tbody.appendChild(tr);

        if (shouldAutoSelect) {
          applySelectedSlot(slot.time, locText, dateVal, bsDateNp, true);
        }
      });

      slotsPanel.classList.remove('hidden');
      return autoSelected;
    }

    locSelect.addEventListener('change', () => {
      const isOthers = locSelect.value === '335000D';
      othersNotice.classList.toggle('hidden', !isOthers);
      activeSlotSearchId++;
      clearFieldError(locSelect);

      if (!locSelect.value) {
        $('appointmentTimeSlot').value = '';
        $('selectedSlotSummary').classList.add('hidden');
        slotsPanel.classList.add('hidden');
        return;
      }

      if (isOthers) {
        slotsPanel.classList.add('hidden');
        $('appointmentTimeSlot').value = 'Contact Nearest DAO/AAO';
        $('selectedSlotSummary').classList.add('hidden');
        if ($('submitBtn')) $('submitBtn').focus();
        return;
      }

      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      startSlotSearch({ startDate: getTodayWorkingYmd(), autoAdvance: true });
    });

    searchBtn.addEventListener('click', () => {
      startSlotSearch({ startDate: $('appointmentDate').value || getTodayWorkingYmd(), autoAdvance: false });
    });

    triggerAppointmentAutoSearch = () => {
      const startDate = $('appointmentDate').value || getTodayWorkingYmd();
      const key = `${locSelect.value}:${startDate}`;
      if (key === lastAutoSlotSearchKey && activeSlotSearchPromise) return activeSlotSearchPromise;
      lastAutoSlotSearchKey = key;
      return startSlotSearch({ startDate, autoAdvance: true });
    };
    triggerAppointmentDateSearch = () => {
      const startDate = $('appointmentDate').value || getTodayWorkingYmd();
      lastAutoSlotSearchKey = `${locSelect.value}:${startDate}`;
      return startSlotSearch({ startDate, autoAdvance: false });
    };

    $('clearSlotBtn').addEventListener('click', () => {
      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      slotsPanel.classList.remove('hidden');
    });

    function startSlotSearch(options) {
      const promise = searchSlots(options);
      activeSlotSearchPromise = promise;
      const clearActiveSearch = () => {
        if (activeSlotSearchPromise === promise) activeSlotSearchPromise = null;
      };
      promise.then(clearActiveSearch, clearActiveSearch);
      return promise;
    }

    async function searchSlots({ startDate = '', autoAdvance = false } = {}) {
      const loc = locSelect.value;
      const mySearchId = ++activeSlotSearchId;

      if (!loc) {
        setFieldError(locSelect, 'Please select an enrollment location first.');
        locSelect.focus();
        return;
      }

      if (loc === '335000D') {
        othersNotice.classList.remove('hidden');
        showToast('For "Others/अन्य", please visit your nearest DAO/AAO.');
        return;
      }

      let cursorDate = startDate || $('appointmentDate').value || getTodayWorkingYmd();
      if (!cursorDate) {
        showToast('Please select an appointment date.');
        $('appointmentDate').focus();
        return;
      }

      const initialDay = new Date(cursorDate + 'T00:00:00').getDay();
      if (initialDay === 6) {
        if (!autoAdvance) {
          showToast('Saturday is a public holiday. Please choose Sun–Fri.');
          return;
        }
        cursorDate = getNextWorkingYmd(cursorDate);
      }

      const locText = locSelect.options[locSelect.selectedIndex].textContent;
      const prevBtnHtml = searchBtn.innerHTML;
      searchBtn.disabled = true;
      searchBtn.textContent = autoAdvance ? 'Auto Searching...' : 'Checking Slots...';

      const maxDaysToScan = autoAdvance ? 45 : 1;
      let lastEarliestDate = '';
      let earliestLookupDone = false;

      try {
        for (let stepIdx = 0; stepIdx < maxDaysToScan; stepIdx++) {
          if (mySearchId !== activeSlotSearchId) return;

          const bsPrecheck = NU.adToBs(cursorDate);
          if (autoAdvance && isPortalHoliday(cursorDate, bsPrecheck)) {
            cursorDate = getNextWorkingYmd(cursorDate);
            continue;
          }

          syncAppointmentDateFromAd(cursorDate);

          const bsDateAscii = bsPrecheck;
          const bsDateNp = bsDateAscii ? NU.toDevanagariDigits(bsDateAscii) : '';
          $('slotsMeta').textContent = `${locText.split(' / ')[0]} · Checking ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}...`;
          if (autoAdvance && $('appointmentDateBsHint')) {
            $('appointmentDateBsHint').textContent = `Searching slots on ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}...`;
          }

          const qs = new URLSearchParams({
            locationCode: loc,
            appointmentDate: bsDateNp || cursorDate,
            skipEarliest: String(earliestLookupDone)
          });
          const resp = await apiFetch(`/api/appointment/slots?${qs.toString()}`);
          const data = await resp.json();

          if (mySearchId !== activeSlotSearchId) return;

          if (resp.status === 401) {
            triggerAutoOtpOnExpiry(
              data.error || 'Session expired — OTP is being sent automatically to continue slot search.',
              () => searchSlots({ startDate: cursorDate, autoAdvance })
            );
            return;
          }

          if (!resp.ok || !data.ok) {
            showToast(data.error || 'Failed to retrieve slots from portal.');
            return;
          }

          if (data.earliestDate) {
            lastEarliestDate = data.earliestDate;
          }
          earliestLookupDone = true;

          if (data.beforeEarliest && data.earliestDate && autoAdvance) {
            const earliestAd = NU.bsToAd(data.earliestDate);
            if (earliestAd && earliestAd > cursorDate) {
              const dtEarliest = new Date(earliestAd + 'T00:00:00');
              cursorDate = dtEarliest.getDay() === 6 ? getNextWorkingYmd(earliestAd) : earliestAd;
              continue;
            }
          }

          if (data.isHoliday) {
            addPortalHolidays([cursorDate, bsDateAscii]);
            if (!autoAdvance) {
              $('slotsMeta').textContent = `${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`;
              tbody.innerHTML = `
                <tr>
                  <td colspan="4" style="text-align:center; padding:16px; color:#b45309;">
                    ${escapeHtml(bsDateNp || cursorDate)} is a Public Holiday (${escapeHtml(data.holidayReason || 'Holiday')}). No slots available.
                  </td>
                </tr>`;
              slotsPanel.classList.remove('hidden');
              return;
            }
            cursorDate = getNextWorkingYmd(cursorDate);
            continue;
          }

          const rawSlots = data.slots && typeof data.slots === 'object' ? data.slots : {};
          const slots = Object.entries(rawSlots).map(([time, quota]) => ({
            time,
            quota: Number(quota) || 0
          }));

          const hasCapacity = slots.some((s) => s.quota > 0);
          if (hasCapacity) {
            $('slotsMeta').textContent = `${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`;
            if ($('appointmentDateBsHint')) {
              $('appointmentDateBsHint').textContent = `${bsDateNp ? `BS ${bsDateNp}` : cursorDate}${lastEarliestDate ? ` · Earliest BS: ${lastEarliestDate}` : ''}`;
            }
            renderSlotsTable(slots, locText, cursorDate, bsDateNp, true);
            return;
          }

          if (!autoAdvance) {
            $('slotsMeta').textContent = `${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`;
            tbody.innerHTML = `
              <tr>
                <td colspan="4" style="text-align:center; padding:16px; color:#64748b;">
                  No slots with capacity on ${bsDateNp || cursorDate}.${lastEarliestDate ? ` Earliest available BS date: <strong>${escapeHtml(lastEarliestDate)}</strong>` : ''}
                </td>
              </tr>`;
            slotsPanel.classList.remove('hidden');
            return;
          }

          cursorDate = getNextWorkingYmd(cursorDate);
        }

        // Scanned all days without finding any open slot
        tbody.innerHTML = `
          <tr>
            <td colspan="4" style="text-align:center; padding:16px; color:#64748b;">
              No open slots found over the next ${maxDaysToScan} working days.${lastEarliestDate ? ` Portal earliest available BS: <strong>${escapeHtml(lastEarliestDate)}</strong>` : ''}
            </td>
          </tr>`;
        slotsPanel.classList.remove('hidden');
      } catch (err) {
        if (mySearchId === activeSlotSearchId) {
          showToast(`Network error while checking slots: ${err.message}`);
        }
      } finally {
        if (mySearchId === activeSlotSearchId) {
          searchBtn.disabled = false;
          searchBtn.innerHTML = prevBtnHtml;
        }
      }
    }
  }

  // ==================== VALIDATION ====================
  function clearFieldError(el) {
    el.classList.remove('is-invalid');
    if (el._searchInput) el._searchInput.classList.remove('is-invalid');
    const group = el.closest('.field-group');
    if (group) {
      const err = group.querySelector('.field-error');
      if (err) err.textContent = '';
    }
  }

  function setFieldError(el, message) {
    el.classList.add('is-invalid');
    if (el._searchInput) el._searchInput.classList.add('is-invalid');
    const group = el.closest('.field-group');
    if (group) {
      const err = group.querySelector('.field-error');
      if (err) err.textContent = message;
    }
  }

  function validateStep(stepIdx) {
    const tab = tabs[stepIdx];
    const banner = $('validationBanner');
    banner.classList.add('hidden');

    let firstInvalid = null;
    const fields = Array.from(tab.querySelectorAll('input:not([type="hidden"]):not(.search-select-input):not(.native-date-proxy), select, textarea'));

    fields.forEach((el) => {
      clearFieldError(el);
      // Skip hidden or disabled controls
      if (el.disabled || el.closest('.hidden') !== null || !el.closest('.tab.active')) return;

      if (el.classList.contains('english-name-only') && el.value) {
        el.value = el.value.replace(/[\u0900-\u097F]+/g, '');
      }
      if (el.classList.contains('english-caps') && el.value) {
        el.value = el.value.toUpperCase();
      }
      if (el.classList.contains('surname-field') && el.value) {
        el.value = el.value.trim().replace(/\s{2,}/g, ' ');
      }
      if (el.classList.contains('full-name-input')) {
        syncFullNameGroup(el.dataset.namePrefix || '', el.dataset.nameLang === 'np' ? 'np' : 'en');
      }

      const isRequired = el.required || el.classList.contains('validation');
      const val = el.value.trim();

      if (isRequired && !val) {
        setFieldError(el, 'This field is required.');
        if (!firstInvalid) firstInvalid = el;
        return;
      }

      if (val && el.classList.contains('full-name-input') && isRequired) {
        const parts = splitFullNameParts(val);
        if (!parts.first || !parts.last) {
          setFieldError(el, 'Enter full name (at least First & Last name).');
          if (!firstInvalid) firstInvalid = el;
        }
      }

      if (val && el.classList.contains('english-name-only') && /[\u0900-\u097F]/.test(val)) {
        setFieldError(el, 'English name must use English letters only (no Nepali font).');
        if (!firstInvalid) firstInvalid = el;
      }

      if (val && el.classList.contains('single-word') && /\s/.test(val)) {
        setFieldError(el, 'Only one word is allowed (no spaces).');
        if (!firstInvalid) firstInvalid = el;
      }

      if (val && el.classList.contains('nepaliDate')) {
        const clean = NU.toAsciiDigits(val);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !NU.bsToAd(clean)) {
          setFieldError(el, 'Enter a valid BS date in YYYY-MM-DD format.');
          if (!firstInvalid) firstInvalid = el;
        }
      }

      if (val && el.classList.contains('adDate') && !isValidAdDate(val)) {
        setFieldError(el, 'Enter a valid AD date in YYYY-MM-DD format.');
        if (!firstInvalid) firstInvalid = el;
      }

      if (val && el.classList.contains('nepalify') && /[A-Za-z]/.test(val)) {
        setFieldError(el, 'English letters are not allowed in Nepali fields.');
        if (!firstInvalid) firstInvalid = el;
      }

      if (el.id === 'mobilePhone' && val && !/^\d{10}$/.test(NU.toAsciiDigits(val))) {
        setFieldError(el, 'Mobile number should be 10 digits.');
        if (!firstInvalid) firstInvalid = el;
      }

    });

    let ageBlocked = false;
    if (stepIdx === 0) {
      const dobBs = NU.toAsciiDigits($('dobLoc').value.trim());
      const convertedDob = /^\d{4}-\d{2}-\d{2}$/.test(dobBs) ? NU.bsToAd(dobBs) : '';
      if (convertedDob && convertedDob === $('dob').value && getAgeFromAdDate(convertedDob) < 16) {
        setFieldError($('dobLoc'), 'Applicants must be at least 16 years old.');
        firstInvalid = firstInvalid || $('dobLoc');
        ageBlocked = true;
      }
    }

    // Step 4 Appointment slot validation
    if (stepIdx === 3) {
      const loc = $('appointmentLocation').value;
      const slot = $('appointmentTimeSlot').value;
      if (loc && loc !== '335000D' && !slot) {
        banner.classList.remove('hidden');
        $('validationBannerText').textContent = 'Please search and select an available biometric time slot (or choose "Others / अन्य").';
        return false;
      }
    }

    if (firstInvalid) {
      banner.classList.remove('hidden');
      $('validationBannerText').textContent = ageBlocked
        ? 'Applicants must be at least 16 years old to continue.'
        : 'Please complete all highlighted mandatory fields before continuing.';
      const focusTarget = firstInvalid._searchInput || firstInvalid;
      focusTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
      focusTarget.focus({ preventScroll: true });
      return false;
    }

    return true;
  }

  // ==================== PREVIEW BUILDER ====================
  function getLabelText(id) {
    const el = $(id);
    if (!el) return '';
    if (el.tagName === 'SELECT') {
      if (!el.value) return '';
      return el.options[el.selectedIndex]?.textContent || el.value;
    }
    return el.value.trim();
  }

  function renderPreviewCard(title, stepIndex, rows) {
    const itemsHtml = rows
      .map(([label, val]) => {
        const display = val ? escapeHtml(val) : '—';
        const cls = val ? 'preview-value' : 'preview-value empty';
        return `
          <div class="preview-item">
            <span class="preview-label">${escapeHtml(label)}</span>
            <span class="${cls}">${display}</span>
          </div>
        `;
      })
      .join('');

    return `
      <div class="preview-card">
        <div class="preview-card-head">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="btn-chip preview-edit-btn" data-jump-step="${stepIndex}">Edit</button>
        </div>
        <div class="preview-grid">${itemsHtml}</div>
      </div>
    `;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildPreview() {
    const container = $('previewContent');
    const sections = [];

    sections.push(
      renderPreviewCard('Appointment & Request Summary', 3, [
        ['Request No.', getLabelText('requestNumber')],
        ['Enrollment Location', getLabelText('appointmentLocation')],
        ['Appointment Date (AD)', getLabelText('appointmentDate')],
        ['Time Slot', getLabelText('appointmentTimeSlot')]
      ])
    );

    const birthPlace =
      $('birthDistrictPlace').value === '78'
        ? `Other: ${getLabelText('birthDistrictPlaceOtherInput')}`
        : getLabelText('birthDistrictPlace');

    sections.push(
      renderPreviewCard('Main Applicant & Citizenship Data', 0, [
        ['पहिलो नाम (Nepali)', getLabelText('firstNameLoc')],
        ['First Name (English)', getLabelText('firstName')],
        ['बीचको नाम (Nepali)', getLabelText('middleNameLoc')],
        ['Middle Name (English)', getLabelText('middleName')],
        ['थर (Nepali)', getLabelText('lastNameLoc')],
        ['Last Name (English)', getLabelText('lastName')],
        ['Date of Birth (BS)', getLabelText('dobLoc')],
        ['Date of Birth (AD)', getLabelText('dob')],
        ['Birth Place', birthPlace],
        ['Citizenship Type', getLabelText('ccType')],
        ['Citizenship No.', getLabelText('ccNumberLoc')],
        ['Issuing District', getLabelText('ccIssuingDistrict')],
        ['Issuing Date (BS)', getLabelText('ccIssuingDateLoc')]
      ])
    );

    sections.push(
      renderPreviewCard('Additional Information', 0, [
        ['Gender', getLabelText('gender')],
        ['Marital Status', getLabelText('maritalStatus')],
        ['Father Status', getLabelText('fatherStatus')]
      ])
    );

    sections.push(
      renderPreviewCard('Contact & Permanent Address', 1, [
        ['Mobile No. (Own Number)', getLabelText('mobilePhone')],
        ['Secondary Phone No. (For Call)', getLabelText('secondaryPhone')],
        ['Province', getLabelText('permState')],
        ['District', getLabelText('permDistrict')],
        ['Rural / Municipality', getLabelText('permRurMun')],
        ['Ward No.', getLabelText('permWardLoc')],
        ['गाउं/ टोल (Nepali)', getLabelText('permVillageTolLoc')],
        ['Village/Tole (English)', getLabelText('permVillageTol')]
      ])
    );

    sections.push(
      renderPreviewCard('Temporary Address', 1, [
        ['Province', getLabelText('tempState')],
        ['District', getLabelText('tempDistrict')],
        ['Rural / Municipality', getLabelText('tempRurMun')],
        ['Ward No.', getLabelText('tempWardLoc')],
        ['गाउं/ टोल (Nepali)', getLabelText('tempVillageTolLoc')],
        ['Village/Tole (English)', getLabelText('tempVillageTol')]
      ])
    );

    if ($('fatherStatus').value !== '2') {
      sections.push(
        renderPreviewCard("Father's Details", 2, [
          ['Full Name (English)', [getLabelText('fatherFirstName'), getLabelText('fatherMiddleName'), getLabelText('fatherLastName')].filter(Boolean).join(' ')],
          ['Full Name (Nepali)', [getLabelText('fatherFirstNameLoc'), getLabelText('fatherMiddleNameLoc'), getLabelText('fatherLastNameLoc')].filter(Boolean).join(' ')],
          ['Address', [getLabelText('fatherVillageTolLoc'), getLabelText('fatherWardLoc') ? `Ward ${getLabelText('fatherWardLoc')}` : '', getLabelText('fatherRurMun'), getLabelText('fatherDistrict'), getLabelText('fatherForeignAddressLoc')].filter(Boolean).join(', ')]
        ])
      );
    }

    sections.push(
      renderPreviewCard("Mother's Details", 2, [
        ['Full Name (English)', [getLabelText('motherFirstName'), getLabelText('motherMiddleName'), getLabelText('motherLastName')].filter(Boolean).join(' ')],
        ['Full Name (Nepali)', [getLabelText('motherFirstNameLoc'), getLabelText('motherMiddleNameLoc'), getLabelText('motherLastNameLoc')].filter(Boolean).join(' ')],
        ['Address', [getLabelText('motherVillageTolLoc'), getLabelText('motherWardLoc') ? `Ward ${getLabelText('motherWardLoc')}` : '', getLabelText('motherRurMun'), getLabelText('motherDistrict'), getLabelText('motherForeignAddressLoc')].filter(Boolean).join(', ')]
      ])
    );

    sections.push(
      renderPreviewCard('Grandparents Details', 2, [
        ['GrandFather (English)', [getLabelText('grandFatherFirstName'), getLabelText('grandFatherMiddleName'), getLabelText('grandFatherLastName')].filter(Boolean).join(' ')],
        ['GrandFather (Nepali)', [getLabelText('grandFatherFirstNameLoc'), getLabelText('grandFatherMiddleNameLoc'), getLabelText('grandFatherLastNameLoc')].filter(Boolean).join(' ')],
        ['GrandMother (English)', [getLabelText('grandMotherFirstName'), getLabelText('grandMotherMiddleName'), getLabelText('grandMotherLastName')].filter(Boolean).join(' ')],
        ['GrandMother (Nepali)', [getLabelText('grandMotherFirstNameLoc'), getLabelText('grandMotherMiddleNameLoc'), getLabelText('grandMotherLastNameLoc')].filter(Boolean).join(' ')]
      ])
    );

    if (!$('spouseCard').classList.contains('hidden') && (getLabelText('spouseFirstName') || getLabelText('spouseFirstNameLoc'))) {
      const spouseRows = [
        ['Full Name (English)', [getLabelText('spouseFirstName'), getLabelText('spouseMiddleName'), getLabelText('spouseLastName')].filter(Boolean).join(' ')],
        ['Full Name (Nepali)', [getLabelText('spouseFirstNameLoc'), getLabelText('spouseMiddleNameLoc'), getLabelText('spouseLastNameLoc')].filter(Boolean).join(' ')]
      ];
      if ($('ccType').value === '3' || getLabelText('spouseCCNumberLoc')) {
        spouseRows.push(['Spouse Citizenship No.', getLabelText('spouseCCNumberLoc')]);
      }
      sections.push(renderPreviewCard("Spouse's Details", 2, spouseRows));
    }

    if ($('enableGuardianToggle').checked) {
      sections.push(
        renderPreviewCard("Guardian's Details", 2, [
          ['Full Name (Nepali)', [getLabelText('guardianFirstNameLoc'), getLabelText('guardianMiddleNameLoc'), getLabelText('guardianLastNameLoc')].filter(Boolean).join(' ')],
          ['Full Name (English)', [getLabelText('guardianFirstName'), getLabelText('guardianMiddleName'), getLabelText('guardianLastName')].filter(Boolean).join(' ')],
          ['Citizenship No.', getLabelText('guardianCCNumberLoc')],
          ['NIN', getLabelText('guardianNinLoc')],
          ['Address', [getLabelText('guardianVillageTolLoc'), getLabelText('guardianRurMun'), getLabelText('guardianDistrict')].filter(Boolean).join(', ')]
        ])
      );
    }

    container.innerHTML = sections.join('');
    container.querySelectorAll('.preview-edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        goToStep(Number(btn.dataset.jumpStep));
      });
    });
  }

  // ==================== STEPPER & NAVIGATION ====================
  function goToStep(targetIdx) {
    if (targetIdx < 0 || targetIdx >= tabs.length) return;
    if (targetIdx === 3) {
      void openPreviewAfterFamily();
      return;
    }
    previewMode = false;
    $('regForm').classList.remove('is-preview-mode');
    $('preview').classList.remove('active');
    $('preview').hidden = true;
    currentStep = targetIdx;
    if (targetIdx > maxVisitedStep) maxVisitedStep = targetIdx;
    tabs.forEach((t, idx) => t.classList.toggle('active', idx === currentStep));

    stepNavs.forEach((nav) => {
      const stepIndex = Number(nav.dataset.step);
      nav.classList.toggle('active', stepIndex === currentStep);
      nav.classList.toggle('done', stepIndex < currentStep);
      const badge = nav.querySelector('.step-badge');
      badge.textContent = stepIndex < currentStep ? '✓' : String(stepIndex + 1);
    });
    document.querySelectorAll('.step-connector').forEach((connector, idx) => {
      connector.classList.toggle('done', idx < currentStep);
    });

    $('prevBtn').style.visibility = currentStep === 0 ? 'hidden' : 'visible';
    $('nextBtn').classList.toggle('hidden', currentStep === tabs.length - 1);
    $('submitBtn').classList.toggle('hidden', currentStep !== tabs.length - 1);
    $('nextBtn').querySelector('span').textContent = currentStep === 2 ? 'Review & Submit' : 'Continue';
    $('validationBanner').classList.add('hidden');

    const destination = tabs[currentStep];
    if (destination) {
      const behavior = uiPrefs.smoothStepScroll ? 'smooth' : 'auto';
      const needsScroll = Math.abs(destination.getBoundingClientRect().top - 85) > 4;
      if (stepScrollTimer) clearTimeout(stepScrollTimer);
      if (stepScrollEndHandler) window.removeEventListener('scrollend', stepScrollEndHandler);
      stepScrollEndHandler = null;
      programmaticStepTarget = needsScroll ? targetIdx : null;
      destination.scrollIntoView({
        behavior,
        block: 'start'
      });
      if (needsScroll) {
        const finishStepScroll = () => {
          if (stepScrollTimer) clearTimeout(stepScrollTimer);
          window.removeEventListener('scrollend', finishStepScroll);
          programmaticStepTarget = null;
          stepScrollTimer = null;
          stepScrollEndHandler = null;
        };
        stepScrollEndHandler = finishStepScroll;
        window.addEventListener('scrollend', stepScrollEndHandler, { once: true });
        stepScrollTimer = setTimeout(finishStepScroll, behavior === 'smooth' ? 1500 : 100);
      }
    }

    // Keep focus within the visible form section.
    setTimeout(() => {
      const activeTab = tabs[currentStep];
      if (!activeTab) return;
      const firstField = Array.from(
        activeTab.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not(.sr-only-select):not(.native-date-proxy), textarea')
      ).find((el) => !el.disabled && el.closest('.hidden') === null && el.tabIndex !== -1);
      if (firstField) {
        firstField.focus({ preventScroll: true });
      }
    }, 40);
  }

  async function openPreviewAfterFamily() {
    if (!validateStep(2)) return false;

    const location = $('appointmentLocation');
    if (!location.value) {
      location.value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
      syncSearchSelect(location);
    }
    if (!$('appointmentDate').value) {
      const defaultDate = new Date();
      defaultDate.setDate(defaultDate.getDate() + 1);
      if (defaultDate.getDay() === 6) defaultDate.setDate(defaultDate.getDate() + 1);
      syncAppointmentDateFromAd(formatDateAscii(defaultDate));
    }

    const isOtherLocation = location.value === '335000D';
    if (!isOtherLocation && !hasAppointmentSelection()) {
      $('validationBanner').classList.add('hidden');
      if (typeof triggerAppointmentAutoSearch === 'function') {
        await triggerAppointmentAutoSearch();
      }
    } else if (isOtherLocation && !hasAppointmentSelection()) {
      $('appointmentTimeSlot').value = 'Contact Nearest DAO/AAO';
    }

    if (!hasAppointmentSelection()) {
      $('validationBannerText').textContent =
        'An appointment slot could not be selected automatically. Choose another date or location from the appointment control in the footer, then review again.';
      $('validationBanner').classList.remove('hidden');
      showToast('No available appointment slot was selected. Choose another date or location in the footer.');
      return false;
    }

    buildPreview();
    previewMode = true;
    maxVisitedStep = Math.max(maxVisitedStep, 3);
    $('regForm').classList.add('is-preview-mode');
    $('preview').hidden = false;
    $('preview').classList.add('active');
    $('prevBtn').style.visibility = 'visible';
    $('nextBtn').classList.add('hidden');
    $('submitBtn').classList.remove('hidden');
    $('stepNav3').classList.add('active');
    $('stepNav3').classList.remove('done');
    $('stepNav3').querySelector('.step-badge').textContent = '4';
    stepNavs.slice(0, 3).forEach((nav) => {
      nav.classList.remove('active');
      nav.classList.add('done');
      nav.querySelector('.step-badge').textContent = '✓';
    });
    document.querySelectorAll('.step-connector').forEach((connector) => connector.classList.add('done'));
    $('preview').scrollIntoView({
      behavior: uiPrefs.smoothStepScroll ? 'smooth' : 'auto',
      block: 'start'
    });
    setTimeout(() => $('submitBtn').focus({ preventScroll: true }), 40);
    return true;
  }

  function setupNavigation() {
    $('nextBtn').addEventListener('click', () => {
      if (!validateStep(currentStep)) return;
      if (currentStep === 2) {
        void openPreviewAfterFamily();
      } else {
        goToStep(currentStep + 1);
      }
    });

    $('prevBtn').addEventListener('click', () => {
      goToStep(previewMode ? 2 : currentStep - 1);
    });

    stepNavs.forEach((nav) => {
      nav.addEventListener('click', () => {
        const target = Number(nav.dataset.step);
        if (target === currentStep) return;
        if (target > currentStep) {
          if (!validateStep(currentStep)) return;
          // Allow stepping forward to visited steps or one step ahead
          if (target > maxVisitedStep + 1) {
            showToast('Please complete the current step first.');
            return;
          }
        }
        goToStep(target);
      });
    });

    $('regForm').addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !(event.target instanceof HTMLElement)) return;
      const currentName = event.target.closest('.full-name-input[data-name-prefix]');
      if (!currentName) return;
      const isAvailable = (element) =>
        element &&
        !element.disabled &&
        element.tabIndex >= 0 &&
        !element.closest('.hidden') &&
        element.getClientRects().length > 0;
      const language = currentName.dataset.nameLang === 'np' ? 'np' : 'en';
      const tabOrder = Array.from(
        document.querySelectorAll(`#step3 .full-name-input[data-name-prefix][data-name-lang="${language}"]`)
      ).filter(isAvailable);
      const currentIndex = tabOrder.indexOf(event.target);
      if (currentIndex < 0) return;

      const nextIndex = currentIndex + (event.shiftKey ? -1 : 1);
      if (nextIndex < 0 || nextIndex >= tabOrder.length) return;
      event.preventDefault();
      tabOrder[nextIndex].focus({ preventScroll: true });
    });

    if ('IntersectionObserver' in window) {
      const sectionObserver = new IntersectionObserver((entries) => {
        const visibleSections = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        const activeSection = visibleSections[0]?.target;
        if (!activeSection) return;
        const stepIndex = Number(activeSection.dataset.stepIndex);
        if (programmaticStepTarget !== null) return;
        if (stepIndex < 0 || stepIndex > 2 || stepIndex === currentStep) return;
        currentStep = stepIndex;
        maxVisitedStep = Math.max(maxVisitedStep, stepIndex);
        stepNavs.forEach((nav) => {
          const index = Number(nav.dataset.step);
          nav.classList.toggle('active', index === stepIndex);
          nav.classList.toggle('done', index < stepIndex);
          const badge = nav.querySelector('.step-badge');
          badge.textContent = index < stepIndex ? '✓' : String(index + 1);
        });
      }, { threshold: [0.2, 0.4, 0.65], rootMargin: '-15% 0px -45% 0px' });
      tabs.slice(0, 3).forEach((section) => sectionObserver.observe(section));
    }

    $('submitBtn').addEventListener('click', handleSubmit);
    $('printSlipBtn').addEventListener('click', () => window.print());

    // Pressing Enter advances through the form, then submits from the review.
    $('regForm').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.isComposing || e.keyCode === 229 || e._handledByCombobox) return;
      const tag = e.target.tagName;
      if (tag === 'TEXTAREA' || tag === 'BUTTON') return;
      if (document.querySelector('.search-select-menu:not(.hidden)')) return;

      e.preventDefault();
      if (previewMode) {
        $('submitBtn').click();
      } else if (currentStep < tabs.length - 1) {
        $('nextBtn').click();
      } else {
        $('submitBtn').click();
      }
    });
  }

  function triggerReceiptDownload(html, filename) {
    if (!html) return;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'NID-Receipt.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function openReceiptInNewWindow(html) {
    if (!html) return false;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (win) {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return true;
    }
    return false;
  }

  function collectSubmissionPayload() {
    const form = $('regForm');
    const payload = {
      requestNumber: $('requestNumber').value
    };

    Array.from(form.elements).forEach((el) => {
      if (!el.name) return;
      // Ignore secondaryPhone completely for upstream NID submission
      if (el.name === 'secondaryPhone' || el.id === 'secondaryPhone') return;
      if (el.type === 'checkbox') {
        if (el.checked) payload[el.name] = 'on';
      } else {
        payload[el.name] = (el.value || '').trim();
      }
    });

    // Convert appointmentDate AD -> BS Devanagari for upstream portal
    const apAd = $('appointmentDate').value;
    if (apAd && /^\d{4}-\d{2}-\d{2}$/.test(apAd)) {
      const bsAscii = NU.adToBs(apAd);
      if (bsAscii) {
        payload.appointmentDate = NU.toDevanagariDigits(bsAscii);
      }
    }

    // Ensure ward digits are Devanagari for upstream portal
    ['permWardLoc', 'tempWardLoc', 'fatherWardLoc', 'motherWardLoc', 'spouseWardLoc', 'guardianWardLoc'].forEach((id) => {
      if (payload[id]) {
        payload[id] = NU.toDevanagariDigits(payload[id]);
      }
    });

    delete payload.secondaryPhone;
    return payload;
  }

  function requiresFreshReference(error) {
    const normalized = String(error || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return (
      normalized.includes('portal did not redirect to receipt generation') ||
      /reference (number )?(already used|already exists)/.test(normalized)
    );
  }

  function hasAppointmentSelection() {
    const location = $('appointmentLocation').value;
    const slot = $('appointmentTimeSlot').value;
    if (location === '335000D') return slot === 'Contact Nearest DAO/AAO';
    return Boolean(location && $('appointmentDate').value && slot);
  }

  async function handleSubmit(referenceRetryUsed = false) {
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    if (!validateStep(currentStep)) return;
    if (!hasAppointmentSelection()) {
      $('validationBannerText').textContent =
        'Select an appointment slot from the footer appointment control before submitting.';
      $('validationBanner').classList.remove('hidden');
      showToast('Choose an appointment slot before submitting.');
      return;
    }

    const submitBtn = $('submitBtn');
    const prevText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting to Portal...';

    try {
      const payload = collectSubmissionPayload();
      let data;
      let retriedWithNewReference = referenceRetryUsed;

      while (true) {
        const resp = await apiFetch('/api/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        data = await resp.json();

        if (resp.status === 401) {
          triggerAutoOtpOnExpiry(
            data.error || 'Session expired — OTP is being sent automatically before submission.',
            () => handleSubmit(retriedWithNewReference)
          );
          return;
        }

        if (resp.ok && data.ok) break;

        if (!retriedWithNewReference && requiresFreshReference(data.error)) {
          showToast('Requesting a fresh reference number; keeping your form details unchanged...');
          const referenceResult = await requestNewEnrollmentReference();

          if (referenceResult.status === 401) {
            triggerAutoOtpOnExpiry(
              referenceResult.data.error || 'Session expired — verify OTP to request a fresh reference.',
              () => handleSubmit(retriedWithNewReference)
            );
            return;
          }

          if (!referenceResult.ok || !referenceResult.data.ok || !referenceResult.data.requestNumber) {
            data = {
              error: referenceResult.data.error || 'Could not obtain a new reference number. Your form details are still available.'
            };
            break;
          }

          payload.requestNumber = referenceResult.data.requestNumber;
          applyFreshReferenceResponse(referenceResult.data);
          retriedWithNewReference = true;
          submitBtn.textContent = 'Retrying with New Reference...';
          showToast(`Retrying submission with new reference ${referenceResult.data.requestNumber}...`);
          continue;
        }

        break;
      }

      if (!data.ok) {
        if (data.isHoliday) {
          addPortalHolidays([$('appointmentDate').value, payload.appointmentDate]);
        }
        const errMsg = data.error || 'Portal submission failed. Please review your details.';
        $('validationBannerText').textContent = errMsg;
        $('validationBanner').classList.remove('hidden');
        showToast(errMsg);
        return;
      }

      const reqNo = data.requestNumber || $('requestNumber').value;
      if (reqNo) {
        $('requestNumber').value = reqNo;
        updateWorkspaceTopbarSize();
      }

      lastReceiptHtml = data.receiptHtml || '';
      lastReceiptFilename = `NID-Receipt-${reqNo || 'enrollment'}.html`;

      const databaseSaved = await upsertStudioRecord('submitted', {
        receiptData: data.receiptData || null,
        receiptHtml: lastReceiptHtml
      });
      if (databaseSaved) {
        localStorage.removeItem(STORAGE_KEY);
        editingContext = null;
        persistEditingContext();
        formStarted = false;
      } else {
        showToast('Submitted successfully, but the database did not confirm the record save. Keep this page open and check the database connection.');
      }

      openReceiptPrintModal(lastReceiptHtml, reqNo);
      if (databaseSaved) showToast(`Submitted (${reqNo}). Receipt is ready to print.`);
    } catch (err) {
      showToast(`Submission network error: ${err.message}`);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  }

  // ==================== DRAFT SAVE / LOAD ====================
  function saveDraft() {
    if (!formStarted) return Promise.resolve(true);
    const form = $('regForm');
    const data = {};
    Array.from(form.elements).forEach((el) => {
      if (!el.id) return;
      if (el.type === 'checkbox') {
        data[el.id] = el.checked;
      } else {
        data[el.id] = el.value;
      }
    });
    data._requestNumber = $('requestNumber').value;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    if (editingContext && editingContext.sourceStatus === 'submitted') {
      showToast('Submitted-record edits are saved when you submit and print; draft saving is disabled.');
      return Promise.resolve(true);
    }

    return upsertStudioRecord('draft', { formData: data, explicitSave: true }).then((saved) => {
      showToast(
        saved
          ? `Saved as Draft (In Progress) · Ref ${$('requestNumber').value}`
          : 'Draft is stored in this browser, but the database save failed.'
      );
      return saved;
    });
  }

  function applyFormDataObject(data) {
    if (!data || typeof data !== 'object') return;
    if (data._requestNumber || data.requestNumber) {
      $('requestNumber').value = data._requestNumber || data.requestNumber;
      updateWorkspaceTopbarSize();
    }

    // Restore states first so cascading districts/local-levels populate properly
    ['perm', 'temp', 'father', 'mother', 'spouse', 'guardian'].forEach((prefix) => {
      const sVal = data[`${prefix}State`];
      const dVal = data[`${prefix}District`];
      let mVal = data[`${prefix}RurMun`];
      if (dVal && typeof mVal === 'string' && /^\d+-\d+$/.test(mVal)) {
        const idx = Number(mVal.split('-')[1]) - 1;
        const realList = DATA.localLevelsByDistrict[String(dVal)];
        if (Array.isArray(realList) && Array.isArray(realList[idx])) {
          mVal = String(realList[idx][0]);
        }
      }
      if (sVal) {
        $(`${prefix}State`).value = sVal;
        updateDistrictOptions(prefix, sVal, dVal || '');
        if (dVal) updateMunOptions(prefix, dVal, mVal || '');
      } else {
        updateDistrictOptions(prefix, '');
      }
    });

    Object.entries(data).forEach(([id, val]) => {
      if (id.startsWith('_')) return;
      const el = $(id);
      if (!el) return;
      if (el.type === 'checkbox') {
        el.checked = Boolean(val);
      } else if (!el.classList.contains('address-district') && !el.classList.contains('address-mun')) {
        el.value = val;
      }
    });

    if (!$('appointmentLocation').value) {
      $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    }
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    syncBirthPlaceOther();
    syncFatherVisibility();
    syncGuardianVisibility();
    syncCitizenshipRules();
    hydrateFullNameInputsFromHidden();
    if ($('appointmentDate').value) {
      syncAppointmentDateFromAd($('appointmentDate').value);
    }
    syncAllSearchSelects();
    if ($('dob').value && $('dobPicker')) {
      $('dobPicker').value = $('dob').value;
    }
  }

  function loadDraft() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      applyFormDataObject(data);

      if ($('appointmentTimeSlot').value && $('appointmentLocation').value !== '335000D') {
        const locText = getLabelText('appointmentLocation').split(' / ')[0];
        const bsAp = $('appointmentDateBs') ? $('appointmentDateBs').value : '';
        $('selectedSlotLabel').textContent = `${locText} — ${bsAp || $('appointmentDate').value} · ${$('appointmentTimeSlot').value}`;
        $('selectedSlotSummary').classList.remove('hidden');
      }
    } catch {
      // Ignore malformed draft
    }
  }

  function getDefaultWorkingDate() {
    const dt = new Date();
    dt.setDate(dt.getDate() + 1);
    if (dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
    return formatDateAscii(dt);
  }

  function clearAllFormFields(keepRequestNumber = false, showMessage = true) {
    localStorage.removeItem(STORAGE_KEY);
    if (keepRequestNumber !== true) {
      editingContext = null;
      persistEditingContext();
    }
    const preservedReq = keepRequestNumber === true ? $('requestNumber').value : '';
    $('regForm').reset();
    NAME_FIELD_GROUPS.forEach(({ prefix }) => {
      ['en', 'np'].forEach((lang) => {
        const ids = getHiddenNameIds(prefix, lang);
        [ids.fullId, ids.firstId, ids.middleId, ids.lastId].forEach((id) => {
          if ($(id)) $(id).value = '';
        });
      });
    });
    $('requestNumber').value = preservedReq || generateRequestNumber();
    updateWorkspaceTopbarSize();
    $('fatherStatus').value = '1';
    $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    syncAppointmentDateFromAd(getDefaultWorkingDate());
    $('appointmentTimeSlot').value = '';
    $('othersLocationNotice').classList.add('hidden');
    $('selectedSlotSummary').classList.add('hidden');
    $('dashboard_show_hide').classList.add('hidden');
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    ['perm', 'temp', 'father', 'mother', 'spouse', 'guardian'].forEach((prefix) => {
      updateDistrictOptions(prefix, '');
    });

    document.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    document.querySelectorAll('.field-error').forEach((el) => {
      el.textContent = '';
    });

    ['tempAddressFields', 'fatherAddressBody', 'motherAddressBody', 'spouseAddressBody'].forEach((id) => {
      setCollapsibleState(id, false);
    });
    ['mainApplicantBody', 'additionalInfoBody', 'permAddressBody', 'fatherBody', 'motherBody', 'grandFatherBody', 'grandMotherBody', 'appointmentBody'].forEach((id) => {
      setCollapsibleState(id, true);
    });

    syncBirthPlaceOther();
    syncFatherVisibility();
    syncGuardianVisibility();
    syncCitizenshipRules();
    updateAppointmentBsHint();
    hydrateFullNameInputsFromHidden();
    syncAllSearchSelects();
    maxVisitedStep = 0;
    goToStep(0);
    if (showMessage) showToast('Form cleared.');
  }

  function fillDummyData() {
    const values = {
      firstName: 'SUJAL',
      middleName: 'KUMAR',
      lastName: 'MEHTA',
      firstNameLoc: 'सुजल',
      middleNameLoc: 'कुमार',
      lastNameLoc: 'मेहता',
      dobLoc: '२०५७-०८-१५',
      birthDistrictPlace: '35',
      ccType: '1',
      ccNumberLoc: '२७-०१-७६-०४५१२',
      ccIssuingDistrict: '35',
      ccIssuingDateLoc: '२०७६-०४-२२',
      gender: 'M',
      maritalStatus: '2',
      fatherStatus: '1',

      mobilePhone: '9841234567',
      secondaryPhone: '9801122334',
      permWardLoc: '10',
      permVillageTol: 'NEW BANESHWOR',
      permVillageTolLoc: 'नयाँ बानेश्वर',

      fatherFirstName: 'RAMESH',
      fatherMiddleName: 'PRASAD',
      fatherLastName: 'MEHTA',
      fatherFirstNameLoc: 'रमेश',
      fatherMiddleNameLoc: 'प्रसाद',
      fatherLastNameLoc: 'मेहता',

      motherFirstName: 'SITA',
      motherMiddleName: 'DEVI',
      motherLastName: 'MEHTA',
      motherFirstNameLoc: 'सिता',
      motherMiddleNameLoc: 'देवी',
      motherLastNameLoc: 'मेहता',

      grandFatherFirstName: 'HARI',
      grandFatherMiddleName: 'NARAYAN',
      grandFatherLastName: 'MEHTA',
      grandFatherFirstNameLoc: 'हरि',
      grandFatherMiddleNameLoc: 'नारायण',
      grandFatherLastNameLoc: 'मेहता',

      grandMotherFirstName: 'GITA',
      grandMotherMiddleName: 'MAYA',
      grandMotherLastName: 'MEHTA',
      grandMotherFirstNameLoc: 'गिता',
      grandMotherMiddleNameLoc: 'माया',
      grandMotherLastNameLoc: 'मेहता'
    };

    Object.entries(values).forEach(([id, val]) => {
      const el = $(id);
      if (el) el.value = val;
    });

    // Convert BS DOB -> AD (YYYY-MM-DD) & sync picker
    const convertedAd = NU.bsToAd($('dobLoc').value);
    if (convertedAd) {
      $('dob').value = convertedAd;
      if ($('dobPicker')) $('dobPicker').value = convertedAd;
    }

    // Populate Applicant Permanent Address (keep Temporary & Family addresses unticked & hidden)
    $('permState').value = '3';
    updateDistrictOptions('perm', '3', '35');
    updateMunOptions('perm', '35', '382');
    $('permWardLoc').value = '10';
    $('permVillageTol').value = 'NEW BANESHWOR';
    $('permVillageTolLoc').value = 'नयाँ बानेश्वर';

    $('tempAddressCopy').checked = false;
    $('fatherAddressCopy').checked = false;
    $('motherAddressCopy').checked = false;
    $('spouseAddressCopy').checked = false;

    // Appointment details (default Sunsari 114000A; clear stale slot so choosing/verifying searches live slots)
    const apDateVal = getDefaultWorkingDate();
    $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    syncAppointmentDateFromAd(apDateVal);
    $('appointmentTimeSlot').value = '';
    $('othersLocationNotice').classList.add('hidden');
    $('selectedSlotSummary').classList.add('hidden');
    $('dashboard_show_hide').classList.add('hidden');
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    document.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    document.querySelectorAll('.field-error').forEach((el) => {
      el.textContent = '';
    });

    syncBirthPlaceOther();
    syncFatherVisibility();
    syncGuardianVisibility();
    syncCitizenshipRules();
    updateAppointmentBsHint();
    hydrateFullNameInputsFromHidden();
    syncAllSearchSelects();

    maxVisitedStep = tabs.length - 1;
    showToast('Dummy data filled across all steps.');
  }

  function setOtpStatus(msg, type = '') {
    const box = $('otpStatusBox');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
      box.className = 'otp-status-box hidden';
      return;
    }
    box.textContent = msg;
    box.className = `otp-status-box${type ? ` ${type}` : ''}`;
  }

  async function requestOtpForMobile(mob, customPendingMsg = '') {
    const sendBtn = $('sendOtpBtn');
    const otpBoxes = ['otpBox1', 'otpBox2', 'otpBox3', 'otpBox4'].map((id) => $(id));
    if (autoOtpInFlight) return false;
    if (!/^9\d{9}$/.test(mob)) {
      setOtpStatus('Enter a valid 10-digit mobile number starting with 9.', 'error');
      if ($('otpMobileInput')) $('otpMobileInput').focus();
      return false;
    }

    autoOtpInFlight = true;
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = 'Sending...';
    }
    setOtpStatus(customPendingMsg || `Requesting OTP for ${mob} from NID portal...`);
    try {
      const resp = await apiFetch('/api/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobileNumber: mob })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setOtpStatus(data.error || 'Could not send OTP.', 'error');
        return false;
      }
      if (data.sessionToken) {
        portalSession.sessionToken = data.sessionToken;
        sessionStorage.setItem('nid_session_token', data.sessionToken);
      }
      if (!$('mobilePhone').value) {
        $('mobilePhone').value = mob;
      }
      setOtpStatus(`OTP sent to ${mob}. Please enter the 4-digit OTP below.`, 'success');
      otpBoxes.forEach((b) => {
        if (b) b.value = '';
      });
      if (otpBoxes[0]) otpBoxes[0].focus();
      return true;
    } catch (err) {
      setOtpStatus(`Network error: ${err.message}`, 'error');
      return false;
    } finally {
      autoOtpInFlight = false;
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = 'Send OTP';
      }
    }
  }

  async function triggerAutoOtpOnExpiry(reasonMessage = '', afterVerifyCallback = null) {
    pendingAfterOtpCallback = typeof afterVerifyCallback === 'function' ? afterVerifyCallback : null;
    requireOtpEntryLock = true;
    setPortalVerified(false, { sessionToken: '' });

    const candidateMob = ($('mobilePhone').value || portalSession.mobileNumber || $('otpMobileInput').value || '')
      .replace(/\D/g, '')
      .slice(0, 10);

    if ($('otpMobileInput') && candidateMob) {
      $('otpMobileInput').value = candidateMob;
    }
    ['otpBox1', 'otpBox2', 'otpBox3', 'otpBox4'].forEach((id) => {
      if ($(id)) $(id).value = '';
    });

    openModal('otpModal');

    if (/^9\d{9}$/.test(candidateMob)) {
      await requestOtpForMobile(
        candidateMob,
        reasonMessage || `Session expired — automatically sending OTP to ${candidateMob}...`
      );
    } else {
      setOtpStatus(reasonMessage || 'Session expired. Enter mobile number to send OTP.', 'error');
      setTimeout(() => {
        if ($('otpMobileInput')) $('otpMobileInput').focus();
      }, 30);
    }
  }

  function openOtpModalWithNotice(message = '') {
    const mobileEl = $('otpMobileInput');
    if (mobileEl && !mobileEl.value) {
      mobileEl.value = ($('mobilePhone').value || portalSession.mobileNumber || '').replace(/\D/g, '').slice(0, 10);
    }
    setOtpStatus(message, message ? 'error' : '');
    openModal('otpModal');
    setTimeout(() => {
      if (mobileEl && !mobileEl.value) mobileEl.focus();
      else if ($('otpBox1')) $('otpBox1').focus();
    }, 30);
  }

  function setupOtpModal() {
    updatePortalBadge();

    const authBtn = $('portalAuthBtn');
    const sendBtn = $('sendOtpBtn');
    const verifyBtn = $('verifyOtpBtn');
    const mobileInput = $('otpMobileInput');
    const otpBoxes = ['otpBox1', 'otpBox2', 'otpBox3', 'otpBox4'].map((id) => $(id));

    if (authBtn) {
      authBtn.addEventListener('click', async () => {
        pendingAfterOtpCallback = null;
        requireOtpEntryLock = false;
        const hadSession = await closePreviousPortalSession();
        setOtpStatus(
          hadSession ? 'Previous session closed. Enter mobile number to start a new session.' : '',
          hadSession ? 'success' : ''
        );
        openModal('otpModal');
        setTimeout(() => {
          if (mobileInput) mobileInput.focus();
        }, 30);
      });
    }

    otpBoxes.forEach((box, idx) => {
      if (!box) return;
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(0, 1);
        if (box.value && idx < otpBoxes.length - 1) {
          otpBoxes[idx + 1].focus();
        } else if (box.value && idx === otpBoxes.length - 1) {
          if (otpBoxes.every((b) => b && /^\d$/.test(b.value))) {
            verifyBtn.click();
          }
        }
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && idx > 0) {
          otpBoxes[idx - 1].focus();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          verifyBtn.click();
        }
      });
      box.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
        if (text.length >= 4) {
          e.preventDefault();
          otpBoxes.forEach((b, i) => {
            if (b) b.value = text[i] || '';
          });
          otpBoxes[3].focus();
          verifyBtn.click();
        }
      });
    });

    if (mobileInput && sendBtn) {
      mobileInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          sendBtn.click();
        }
      });
    }

    if (sendBtn) {
      sendBtn.addEventListener('click', async () => {
        const mob = (mobileInput.value || '').replace(/\D/g, '');
        await requestOtpForMobile(mob);
      });
    }

    if (verifyBtn) {
      verifyBtn.addEventListener('click', async () => {
        const digits = otpBoxes.map((b) => (b ? b.value.trim() : ''));
        if (digits.some((d) => !/^\d$/.test(d))) {
          setOtpStatus('Please enter all 4 OTP digits.', 'error');
          const firstEmpty = otpBoxes.find((b) => !b || !/^\d$/.test(b.value));
          if (firstEmpty) firstEmpty.focus();
          return;
        }
        verifyBtn.disabled = true;
        verifyBtn.textContent = 'Verifying...';
        setOtpStatus('Verifying OTP & initializing new enrollment session...');
        try {
          const mob = (mobileInput.value || '').replace(/\D/g, '');
          const resp = await apiFetch('/api/otp/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              otpBox1: digits[0],
              otpBox2: digits[1],
              otpBox3: digits[2],
              otpBox4: digits[3],
              mobileNumber: mob
            })
          });
          const data = await resp.json();
          if (!resp.ok || !data.ok) {
            setOtpStatus(data.error || 'OTP verification failed. Please enter OTP again.', 'error');
            otpBoxes.forEach((b) => {
              if (b) b.value = '';
            });
            if (otpBoxes[0]) otpBoxes[0].focus();
            return;
          }
          setPortalVerified(true, {
            mobileNumber: mob || data.mobileNumber || '',
            sessionToken: data.sessionToken || portalSession.sessionToken,
            cookieString: data.cookieString || portalSession.cookieString,
            otpVerifiedAt: new Date().toISOString()
          });
          if (data.requestNumber) {
            $('requestNumber').value = data.requestNumber;
            updateWorkspaceTopbarSize();
          }
          if (Array.isArray(data.holidays) && data.holidays.length) {
            addPortalHolidays(data.holidays);
          }
          if (mob && !$('mobilePhone').value) {
            $('mobilePhone').value = mob;
          }
          requireOtpEntryLock = false;
          setOtpStatus(data.message || 'Portal session started!', 'success');
          showToast(data.message || 'Portal session verified!');
          const resumeCb = pendingAfterOtpCallback;
          pendingAfterOtpCallback = null;
          setTimeout(() => {
            closeModal('otpModal');
            if (typeof resumeCb === 'function') {
              resumeCb();
            }
          }, 450);
        } catch (err) {
          setOtpStatus(`Network error: ${err.message}`, 'error');
        } finally {
          verifyBtn.disabled = false;
          verifyBtn.textContent = 'Verify & Start Session';
        }
      });
    }

    if ($('downloadReceiptBtn')) {
      $('downloadReceiptBtn').addEventListener('click', () => {
        if (lastReceiptHtml) triggerReceiptDownload(lastReceiptHtml, lastReceiptFilename);
      });
    }
    if ($('openReceiptBtn')) {
      $('openReceiptBtn').addEventListener('click', () => {
        if (lastReceiptHtml) openReceiptInNewWindow(lastReceiptHtml);
      });
    }
    if ($('successToDashboardBtn')) {
      $('successToDashboardBtn').addEventListener('click', () => {
        closeModal('successModal');
        showDashboardView(true);
      });
    }
  }

  // ==================== STUDIO RECORDS & DASHBOARD ====================
  const TRACKED_FIELD_LABELS = {
    firstName: 'First Name',
    middleName: 'Middle Name',
    lastName: 'Last Name',
    firstNameLoc: 'पहिलो नाम',
    lastNameLoc: 'थर',
    dobLoc: 'DOB (BS)',
    ccType: 'Citizenship Type',
    ccNumberLoc: 'Citizenship No.',
    ccIssuingDistrict: 'Issuing District',
    ccIssuingDateLoc: 'Issue Date',
    gender: 'Gender',
    maritalStatus: 'Marital Status',
    fatherStatus: 'Father Status',
    mobilePhone: 'Mobile No.',
    secondaryPhone: 'Secondary Call No.',
    permState: 'Perm Province',
    permDistrict: 'Perm District',
    permRurMun: 'Perm Local Level',
    permWardLoc: 'Perm Ward',
    permVillageTolLoc: 'Perm Tole',
    fatherFirstName: 'Father Name',
    motherFirstName: 'Mother Name',
    spouseFirstName: 'Spouse Name',
    appointmentLocation: 'Appointment Center',
    appointmentDate: 'Appointment Date',
    appointmentTimeSlot: 'Time Slot'
  };

  function computeChangedFieldLabels(oldData, newData) {
    if (!oldData || !newData) return [];
    const changed = [];
    for (const [key, label] of Object.entries(TRACKED_FIELD_LABELS)) {
      const a = String(oldData[key] == null ? '' : oldData[key]).trim();
      const b = String(newData[key] == null ? '' : newData[key]).trim();
      if (a !== b) changed.push(label);
    }
    return changed;
  }

  function loadStudioRecords() {
    return StudioStorageAdapter.loadRecords();
  }

  function saveStudioRecords(list) {
    StudioStorageAdapter.saveRecords(list);
  }

  function setRecordsSyncStatus(message, state = 'pending', detail = '') {
    const status = $('recordsSyncStatus');
    if (status) {
      status.textContent = message;
      status.dataset.state = state;
      status.title = detail || message;
    }

    const indicator = $('workspaceSyncIndicator');
    const label = $('workspaceSyncLabel');
    if (indicator && label) {
      label.textContent = state === 'pending' ? 'Syncing…' : state === 'error' ? 'Sync issue' : 'Synced';
      indicator.classList.toggle('is-syncing', state === 'pending');
      indicator.classList.toggle('has-sync-error', state === 'error');
      indicator.title = detail || message;
    }
  }

  function updateWorkspaceTopbarSize() {
    const topbar = document.querySelector('.workspace-topbar');
    const referenceWrap = $('navReferenceWrap');
    const referenceNumber = $('requestNumber')?.value.trim() || '';
    if (topbar) {
      topbar.classList.toggle(
        'has-reference',
        Boolean(referenceWrap && !referenceWrap.classList.contains('hidden') && /^\d{12,13}$/.test(referenceNumber))
      );
    }
  }

    function setLoginGateVisible(visible, message = '') {
      const gate = $('appLoginGate');
      if (!gate) return;
      gate.classList.toggle('hidden', !visible);
      const note = $('appLoginSetupNote');
      if (note) {
        note.textContent = message;
        note.classList.toggle('hidden', !message);
      }
      if (visible) {
        $('appLoginPassword').value = '';
        $('appLoginPassword').focus();
      }
    }

    function applyFormScrollPreference() {
      const toggle = $('smoothStepScrollToggle');
      if (toggle) toggle.checked = Boolean(uiPrefs.smoothStepScroll);
      document.documentElement.classList.toggle('disable-smooth-scroll', !uiPrefs.smoothStepScroll);
    }

    async function saveSmoothStepScrollPreference(enabled) {
      uiPrefs.smoothStepScroll = Boolean(enabled);
      StudioStorageAdapter.saveUiPrefs(uiPrefs);
      applyFormScrollPreference();
      const status = $('settingsSaveStatus');
      if (status) status.textContent = 'Saving preferences…';
      const saved = await StudioStorageAdapter.syncUiPrefsToDb(uiPrefs);
      if (status) {
        status.textContent = saved
          ? 'Form scroll preference saved to database'
          : 'Preference saved locally · database unavailable';
      }
      if (!saved) showToast('Form scroll preference saved locally; database sync failed.');
    }

    async function requestJsonApi(url, options = {}, endpointName = 'API') {
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
      const text = await response.text();
      let result;
      try {
        result = JSON.parse(text);
      } catch {
        throw new Error(
          `${endpointName} returned a non-JSON response (HTTP ${response.status}). Verify that this API route is deployed.`
        );
      }
      if (!response.ok || !result.ok) {
        throw new Error(result.error || `${endpointName} request failed (HTTP ${response.status}).`);
      }
      return result;
    }

    function requestAuthApi(action, body = {}) {
      const options = action
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, ...body })
          }
        : {};
      return requestJsonApi('/api/auth', options, 'Workspace authentication');
    }

    async function initializeAuthenticatedWorkspace(status = {}) {
      if (appAuthenticated) return;
      appAuthenticated = true;
      setLoginGateVisible(false);
      $('adminUnlockStatus').textContent = status.settingsUnlocked ? 'Unlocked' : 'Locked';
      $('adminControls').classList.toggle('hidden', !status.settingsUnlocked);
      $('adminUnlockForm').classList.toggle('hidden', Boolean(status.settingsUnlocked));
      await StudioStorageAdapter.syncFromDb();
      updatePortalSessionSyncTime();
      await checkPortalSessionAlive({ openDashboardIfAlive: false, preferDatabase: true });
      if (status.settingsUnlocked) await loadAdminDevices();
    }

    async function setupAppAuthentication() {
      const loginForm = $('appLoginForm');
      const errorBox = $('appLoginError');
      if (!loginForm) return;

      loginForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = $('appLoginSubmitBtn');
        button.disabled = true;
        button.textContent = 'Signing in…';
        errorBox.classList.add('hidden');
        try {
          await requestAuthApi('login', { password: $('appLoginPassword').value });
          $('appLoginPassword').value = '';
          await initializeAuthenticatedWorkspace();
        } catch (error) {
          errorBox.textContent = error.message || 'Sign in failed. Try again.';
          errorBox.classList.remove('hidden');
        } finally {
          button.disabled = false;
          button.textContent = 'Sign in';
        }
      });

      $('settingsSignOutBtn').addEventListener('click', async () => {
        try {
          await requestAuthApi('logout');
        } catch (error) {
          showToast(`Could not confirm sign out: ${error.message}`);
          return;
        }
        appAuthenticated = false;
        setLoginGateVisible(true, 'Sign in again to continue.');
      });

      $('unlockAdminControlsBtn').addEventListener('click', async () => {
        const button = $('unlockAdminControlsBtn');
        button.disabled = true;
        try {
          await requestAuthApi('unlock-settings', { password: $('adminSettingsPassword').value });
          $('adminSettingsPassword').value = '';
          $('adminUnlockStatus').textContent = 'Unlocked';
          $('adminUnlockForm').classList.add('hidden');
          $('adminControls').classList.remove('hidden');
          await loadAdminDevices();
          showToast('Administrator controls unlocked for this device.');
        } catch (error) {
          showToast(error.message || 'Could not unlock administrator controls.');
        } finally {
          button.disabled = false;
        }
      });

      $('refreshAdminDevicesBtn').addEventListener('click', () => loadAdminDevices());
      $('changeAppPasswordBtn').addEventListener('click', async () => {
        const currentPassword = $('currentAppPassword').value;
        const newPassword = $('newAppPassword').value;
        if (newPassword.length < 12) return showToast('Use a new password with at least 12 characters.');
        if (newPassword !== $('confirmAppPassword').value) return showToast('The new passwords do not match.');
        const confirmed = await showAppDialog({
          title: 'Change workspace password?',
          message: 'This will sign out every device. You will need to sign in again with the new password.',
          confirmLabel: 'Change password',
          cancelLabel: 'Keep current password',
          tone: 'danger'
        });
        if (!confirmed) return;
        const button = $('changeAppPasswordBtn');
        button.disabled = true;
        try {
          await requestAuthApi('change-password', { currentPassword, newPassword });
          $('currentAppPassword').value = '';
          $('newAppPassword').value = '';
          $('confirmAppPassword').value = '';
          appAuthenticated = false;
          $('adminControls').classList.add('hidden');
          $('adminUnlockForm').classList.remove('hidden');
          $('adminUnlockStatus').textContent = 'Locked';
          setLoginGateVisible(true, 'Password changed. Sign in with the new workspace password.');
        } catch (error) {
          showToast(error.message || 'Could not change workspace password.');
        } finally {
          button.disabled = false;
        }
      });

      $('changeSettingsPasswordBtn').addEventListener('click', async () => {
        const currentPassword = $('currentSettingsPassword').value;
        const newPassword = $('newSettingsPassword').value;
        if (newPassword.length < 12) return showToast('Use a new administrator password with at least 12 characters.');
        if (newPassword !== $('confirmSettingsPassword').value) return showToast('The new administrator passwords do not match.');
        const confirmed = await showAppDialog({
          title: 'Change administrator password?',
          message: 'Administrator controls will be locked on every device. Workspace sign-ins will remain active.',
          confirmLabel: 'Change administrator password',
          cancelLabel: 'Keep current password',
          tone: 'danger'
        });
        if (!confirmed) return;
        const button = $('changeSettingsPasswordBtn');
        button.disabled = true;
        try {
          await requestAuthApi('change-settings-password', { currentPassword, newPassword });
          $('currentSettingsPassword').value = '';
          $('newSettingsPassword').value = '';
          $('confirmSettingsPassword').value = '';
          $('adminControls').classList.add('hidden');
          $('adminUnlockForm').classList.remove('hidden');
          $('adminUnlockStatus').textContent = 'Locked';
          showToast('Administrator password changed; unlock controls with the new password.');
        } catch (error) {
          showToast(error.message || 'Could not change administrator password.');
        } finally {
          button.disabled = false;
        }
      });

      try {
        const status = await requestAuthApi();
        if (status.authenticated) {
          await initializeAuthenticatedWorkspace(status);
        } else {
          const message = status.configured
            ? ''
            : status.error || 'Authentication is not configured. Set MONGODB_URI, NID_APP_LOGIN_PASSWORD, and NID_ADMIN_SETTINGS_PASSWORD in the server environment.';
          setLoginGateVisible(true, message);
        }
      } catch (error) {
        setLoginGateVisible(true, `Authentication service unavailable: ${error.message}`);
      }
    }

    async function loadAdminDevices() {
      const list = $('adminDevicesList');
      if (!list) return;
      list.textContent = 'Loading devices…';
      try {
        const result = await requestJsonApi('/api/devices', {}, 'Device management');
        if (!Array.isArray(result.devices)) throw new Error('Device management returned an invalid device list.');
        list.replaceChildren();
        if (!result.devices.length) {
          list.textContent = 'No active devices.';
          return;
        }
        result.devices.forEach((device) => {
          const row = document.createElement('div');
          row.className = 'admin-device-row';
          const details = document.createElement('div');
          const title = document.createElement('strong');
          title.textContent = device.userAgent || 'Unknown device';
          const lastSeen = document.createElement('small');
          lastSeen.textContent = `Last active ${formatRecordDate(device.lastSeenAt)}`;
          details.append(title, lastSeen);
          const revokeButton = document.createElement('button');
          revokeButton.type = 'button';
          revokeButton.className = 'btn-outline btn-sm';
          revokeButton.textContent = 'Revoke';
          revokeButton.addEventListener('click', async () => {
            const confirmed = await showAppDialog({
              title: 'Revoke this device?',
              message: 'This device will need to sign in again before it can access the workspace.',
              confirmLabel: 'Revoke device',
              cancelLabel: 'Keep access',
              tone: 'danger'
            });
            if (!confirmed) return;
            try {
              const revokeResult = await requestJsonApi('/api/devices', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ deviceId: device.deviceId })
              }, 'Device management');
              if (revokeResult.currentDevice) {
                appAuthenticated = false;
                setLoginGateVisible(true, 'This device was revoked. Sign in again to continue.');
              } else {
                await loadAdminDevices();
                showToast('Device access revoked.');
              }
            } catch (error) {
              showToast(error.message || 'Could not revoke device.');
            }
          });
          row.append(details, revokeButton);
          list.appendChild(row);
        });
      } catch (error) {
        list.textContent = error.message || 'Could not load signed-in devices.';
      }
    }
  function persistEditingContext() {
    if (editingContext && editingContext.sourceId) {
      localStorage.setItem(EDITING_CONTEXT_KEY, JSON.stringify(editingContext));
    } else {
      localStorage.removeItem(EDITING_CONTEXT_KEY);
    }
  }

  function snapshotCurrentFormValues() {
    const form = $('regForm');
    const data = {};
    if (!form) return data;
    Array.from(form.elements).forEach((el) => {
      if (!el.id) return;
      if (el.type === 'checkbox') data[el.id] = el.checked;
      else data[el.id] = el.value;
    });
    data._requestNumber = $('requestNumber') ? $('requestNumber').value : '';
    return data;
  }

  function hasMeaningfulFormData(d) {
    return Boolean(
      (d.firstName && d.firstName.trim()) ||
        (d.firstNameLoc && d.firstNameLoc.trim()) ||
        (d.mobilePhone && d.mobilePhone.trim()) ||
        (d.ccNumberLoc && d.ccNumberLoc.trim())
    );
  }

  function upsertStudioRecord(status, extra = {}) {
    const formData = extra.formData || snapshotCurrentFormValues();
    const reqNo = String(formData._requestNumber || ($('requestNumber') && $('requestNumber').value) || '').trim();
    if (!reqNo) return;
    if (status === 'draft' && !hasMeaningfulFormData(formData)) {
      renderDashboard();
      return;
    }

    const records = loadStudioRecords();
    const nowIso = new Date().toISOString();
    const nowBs = NU.adToBs(nowIso.slice(0, 10)) || '';

    // Match either by editingContext.sourceId (when editing an existing row with a new reference no.)
    // or by matching requestNumber
    let existingIdx = -1;
    if (editingContext && editingContext.sourceId) {
      existingIdx = records.findIndex((r) => r.id === editingContext.sourceId);
    }
    if (existingIdx < 0) {
      existingIdx = records.findIndex((r) => r.requestNumber === reqNo);
    }

    const existing = existingIdx >= 0 ? records[existingIdx] : null;
    const prevUpdates = existing && Array.isArray(existing.updates) ? existing.updates.slice() : [];
    const baseline =
      editingContext && editingContext.baselineFormData
        ? editingContext.baselineFormData
        : existing
        ? existing.formData
        : null;
    const changedFields = baseline ? computeChangedFieldLabels(baseline, formData) : [];

    const actionLabel =
      status === 'submitted'
        ? existing
          ? changedFields.length
            ? 'Edited & Submitted'
            : 'Re-submitted'
          : 'Submitted'
        : existing
        ? changedFields.length
          ? 'Updated Draft'
          : 'Saved Draft'
        : 'Saved Draft';

    const recordHistory = extra.recordHistory !== false && (status === 'submitted' || !existing || extra.explicitSave);
    if (recordHistory) {
      prevUpdates.unshift({
        at: nowIso,
        bsDate: nowBs,
        action: actionLabel,
        referenceNumber: reqNo,
        previousReferenceNumber:
          existing && existing.requestNumber && existing.requestNumber !== reqNo ? existing.requestNumber : '',
        changedFields,
        formData: { ...formData }
      });
    }

    const locObj = DATA.appointmentLocations.find(([c]) => c === formData.appointmentLocation);
    const apLocLabel = locObj ? locObj[1].split(' / ')[0] : formData.appointmentLocation || '';

    const record = {
      id: existing ? existing.id : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      requestNumber: reqNo,
      status,
      createdAt: existing
        ? existing.createdAt || existing.registeredAt ||
          (existing.updates && existing.updates[existing.updates.length - 1]?.at) || nowIso
        : nowIso,
      applicantNameEn: [formData.firstName, formData.middleName, formData.lastName].filter(Boolean).join(' '),
      applicantNameNp: [formData.firstNameLoc, formData.middleNameLoc, formData.lastNameLoc].filter(Boolean).join(' '),
      dobLoc: formData.dobLoc || '',
      dob: formData.dob || '',
      citizenshipNo: formData.ccNumberLoc || '',
      mobilePhone: formData.mobilePhone || '',
      secondaryPhone: formData.secondaryPhone || '',
      appointmentLocationLabel: apLocLabel,
      appointmentDateBs: formData.appointmentDateBs || (formData.appointmentDate ? NU.toDevanagariDigits(NU.adToBs(formData.appointmentDate)) : ''),
      appointmentTimeSlot: formData.appointmentTimeSlot || '',
      updatedAt: nowIso,
      updatedBsDate: nowBs,
      submittedAt: status === 'submitted' ? nowIso : existing ? existing.submittedAt : '',
      updates: prevUpdates,
      formData,
      receiptData: extra.receiptData !== undefined ? extra.receiptData : existing ? existing.receiptData : null,
      receiptHtml: extra.receiptHtml !== undefined ? extra.receiptHtml : existing ? existing.receiptHtml : ''
    };

    if (existingIdx >= 0) {
      records.splice(existingIdx, 1);
    }
    records.unshift(record);
    saveStudioRecords(records);
    const contextAtSave = editingContext;
    const persistence = StudioStorageAdapter.syncRecordToDb(record, { keepalive: Boolean(extra.keepalive) })
      .then(() => {
        setRecordsSyncStatus('Changes saved to database', 'success');
        if (status === 'submitted' && contextAtSave && editingContext === contextAtSave) {
          editingContext = null;
          persistEditingContext();
        }
        return true;
      })
      .catch((error) => {
        setRecordsSyncStatus('Database save failed', 'error', error.message);
        return false;
      });
    if (status !== 'submitted' && editingContext) {
      editingContext.sourceId = record.id;
      editingContext.baselineFormData = { ...formData };
      persistEditingContext();
    }
    renderDashboard();
    return persistence;
  }

  function formatRecordDate(iso) {
    if (!iso) return '-';
    try {
      const dt = new Date(iso);
      return dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  function formatRecordDateOnly(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? '—'
      : date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function getRecordCreatedAt(record) {
    return record.createdAt ||
      record.registeredAt ||
      (record.updates && record.updates[record.updates.length - 1]?.at) ||
      record.submittedAt ||
      record.updatedAt;
  }

  function applyDashboardStatsVisibility() {
    const grid = $('dashStatsGrid');
    if (!grid) return;
    grid.classList.toggle('hidden', !uiPrefs.showStats);
  }

  function toggleDashboardStats() {
    uiPrefs.showStats = !uiPrefs.showStats;
    StudioStorageAdapter.saveUiPrefs(uiPrefs);
    applyDashboardStatsVisibility();
    StudioStorageAdapter.syncUiPrefsToDb(uiPrefs).then((saved) => {
      if (!saved) showToast('Counts updated locally; database preference sync failed.');
    });
    showToast(uiPrefs.showStats ? 'Dashboard counts shown (Ctrl+H)' : 'Dashboard counts hidden (Ctrl+H)');
  }

  function renderTableColumnSettings() {
    const container = $('tableColumnSettings');
    if (!container) return;
    container.innerHTML = '';
    const visibleColumns = normalizeTableColumns(uiPrefs.tableColumns);
    TABLE_COLUMNS.forEach((column) => {
      const label = document.createElement('label');
      label.className = 'settings-column-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = column.key;
      checkbox.checked = visibleColumns.includes(column.key);
      checkbox.addEventListener('change', async () => {
        const nextColumns = Array.from(container.querySelectorAll('input:checked')).map((input) => input.value);
        if (!nextColumns.length) {
          checkbox.checked = true;
          await showAppDialog({
            title: 'Keep one column visible',
            message: 'Select at least one column for the records table.'
          });
          return;
        }
        uiPrefs.tableColumns = normalizeTableColumns(nextColumns);
        StudioStorageAdapter.saveUiPrefs(uiPrefs);
        renderDashboard();
        const saveStatus = $('settingsSaveStatus');
        if (saveStatus) saveStatus.textContent = 'Saving preferences…';
        const saved = await StudioStorageAdapter.syncUiPrefsToDb(uiPrefs);
        if (saveStatus) saveStatus.textContent = saved ? 'Preferences saved to database' : 'Saved locally · database unavailable';
        if (!saved) showToast('Column choices are saved on this device; database sync failed.');
      });
      const text = document.createElement('span');
      text.textContent = column.label;
      const indicator = document.createElement('span');
      indicator.className = 'settings-column-check';
      indicator.setAttribute('aria-hidden', 'true');
      label.append(checkbox, text, indicator);
      container.appendChild(label);
    });
  }

  function renderDefaultAppointmentLocation() {
    const defaultLocation = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    [
      [$('defaultAppointmentLocation'), defaultLocation],
      [$('footerAppointmentLocation'), normalizeAppointmentLocation($('appointmentLocation')?.value || defaultLocation)]
    ].forEach(([target, selectedValue]) => {
      if (!target) return;
      target.replaceChildren(new Option('Select an enrollment location', ''));
      DATA.appointmentLocations.forEach(([code, label]) => {
        target.add(new Option(label, code));
      });
      target.value = selectedValue;
    });
    updateFooterAppointmentSummary();
  }

  function setupFooterAppointmentPicker() {
    const modal = $('appointmentPickerModal');
    if (!modal) return;
    renderDefaultAppointmentLocation();

    const dateInput = $('footerAppointmentDate');
    const bsInput = $('footerAppointmentDateBs');
    const calendarPopup = $('footerAppointmentBsCalendar');
    const bsPreview = $('footerAppointmentBsDate');
    const updateBsPreview = () => {
      const bsDate = dateInput.value ? NU.adToBs(dateInput.value) : '';
      bsPreview.textContent = bsDate ? `Nepali date: ${NU.toDevanagariDigits(bsDate)} BS` : '';
    };
    const close = () => modal.classList.add('hidden');
    setupBsDatePicker({
      bsInput,
      adInput: dateInput,
      popup: calendarPopup,
      toggleBtn: $('footerAppointmentCalToggleBtn'),
      onDateSelected: updateBsPreview
    });

    $('footerAppointmentBtn').addEventListener('click', () => {
      $('footerAppointmentLocation').value = $('appointmentLocation').value ||
        normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
      dateInput.value = $('appointmentDate').value || '';
      bsInput.value = dateInput.value
        ? NU.toDevanagariDigits(NU.adToBs(dateInput.value) || '')
        : '';
      updateBsPreview();
      modal.classList.remove('hidden');
      $('footerAppointmentLocation').focus();
    });
    $('appointmentLocation').addEventListener('change', updateFooterAppointmentSummary);
    $('appointmentDateBs').addEventListener('input', updateFooterAppointmentSummary);
    $('closeAppointmentPicker').addEventListener('click', close);
    $('cancelAppointmentPicker').addEventListener('click', close);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close();
    });
    $('saveAppointmentPicker').addEventListener('click', () => {
      const location = $('footerAppointmentLocation').value;
      if (!location) {
        showToast('Choose an enrollment location first.');
        return;
      }
      if (!dateInput.value) {
        showToast('Choose an appointment date using the Nepali calendar.');
        return;
      }
      const appointmentChanged = location !== $('appointmentLocation').value ||
        dateInput.value !== $('appointmentDate').value;
      $('appointmentLocation').value = location;
      syncSearchSelect($('appointmentLocation'));
      syncAppointmentDateFromAd(dateInput.value);
      if (appointmentChanged) {
        $('appointmentTimeSlot').value = '';
        $('selectedSlotSummary').classList.add('hidden');
      }
      updateFooterAppointmentSummary();
      close();
      if (formStarted) {
        if (location === '335000D') {
          $('appointmentTimeSlot').value = 'Contact Nearest DAO/AAO';
          if (previewMode) buildPreview();
        } else if (typeof triggerAppointmentDateSearch === 'function') {
          const search = triggerAppointmentDateSearch();
          if (previewMode && search) {
            void search.then(() => {
              if (previewMode) buildPreview();
            });
          }
        }
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.classList.contains('hidden')) close();
    });
  }

  function getRecordColumnValue(record, key) {
    const values = {
      reference: `<span class="ref-code-badge">${escapeHtml(record.requestNumber || '—')}</span>`,
      applicant: escapeHtml(record.applicantNameEn || '(Unnamed)'),
      applicantNp: escapeHtml(record.applicantNameNp || '—'),
      dob: escapeHtml(record.dobLoc || (record.dob ? NU.adToBs(record.dob) : '') || '—'),
      citizenship: escapeHtml(record.citizenshipNo || '—'),
      phone: escapeHtml(record.mobilePhone || '—'),
      secondaryPhone: escapeHtml(record.secondaryPhone || '—'),
      appointment: `<div class="table-primary-value">${escapeHtml(record.appointmentLocationLabel || 'Office not selected')}</div><div class="table-secondary-value">${escapeHtml([record.appointmentDateBs, record.appointmentTimeSlot].filter(Boolean).join(' · ') || 'No appointment selected')}</div>`,
      created: escapeHtml(formatRecordDateOnly(getRecordCreatedAt(record))),
      updated: escapeHtml(formatRecordDateOnly(record.updatedAt)),
      activity: `<span class="activity-pill">${escapeHtml(record.status === 'submitted' ? 'Submitted' : 'Draft saved')}</span>`
    };
    return values[key] || '—';
  }

  function renderRecordDetails(record) {
    renderRecordDetailsView(record, 'overview');
  }

  function getFormFieldValue(formData, key) {
    const value = formData[key];
    if (value === undefined || value === null || value === '') return '';
    const field = $(key);
    if (field && field.tagName === 'SELECT') {
      const option = Array.from(field.options).find((item) => item.value === String(value));
      if (option && option.textContent.trim()) return option.textContent.trim();
    }
    return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
  }

  function formName(formData, prefix, language = '') {
    const suffix = language === 'np' ? 'Loc' : '';
    const keys = ['firstName', 'middleName', 'lastName'].map((part) =>
      `${prefix}${part[0].toUpperCase()}${part.slice(1)}${suffix}`
    );
    const name = keys.map((key) => getFormFieldValue(formData, key)).filter(Boolean).join(' ');
    if (name) return name;
    const fullNameKey = `${prefix ? `${prefix}FullName` : 'applicantFullName'}${language === 'np' ? 'Loc' : ''}`;
    if (getFormFieldValue(formData, fullNameKey)) return getFormFieldValue(formData, fullNameKey);
    if (!prefix && language === 'en') return getFormFieldValue(formData, 'applicantNameEn');
    if (!prefix && language === 'np') return getFormFieldValue(formData, 'applicantNameNp');
    return '';
  }

  function recordInfoTable(rows) {
    const populated = rows.filter(([, value]) => value && value !== '—');
    if (!populated.length) return '<p class="record-details-empty">No saved information.</p>';
    return `<table class="record-info-table"><tbody>${populated.map(([label, value]) =>
      `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
    ).join('')}</tbody></table>`;
  }

  function renderRecordDetailsView(record, view = 'overview') {
    activeRecordDetails = record;
    const title = record.applicantNameEn || record.applicantNameNp || 'Unnamed application';
    $('recordDetailsTitle').textContent = title;
    $('recordDetailsSubtitle').textContent = `${record.status === 'submitted' ? 'Submitted' : 'In progress'} · Reference ${record.requestNumber || '—'}`;
    const content = $('recordDetailsContent');
    const formData = record.formData && typeof record.formData === 'object' ? record.formData : {};
    document.querySelectorAll('[data-record-view]').forEach((button) => {
      button.classList.toggle('active', button.dataset.recordView === view);
    });

    if (view === 'updates') {
      const updates = Array.isArray(record.updates) ? record.updates : [];
      const historyHtml = updates.length
        ? `<ol class="record-history-timeline">${updates.map((update, index) => {
          const changedFields = Array.isArray(update.changedFields) ? update.changedFields : [];
          const changedHtml = changedFields.length
            ? `<div class="record-history-changes">${changedFields.map((field) => `<span>${escapeHtml(field)}</span>`).join('')}</div>`
            : '<p class="record-history-no-changes">Initial record snapshot</p>';
          return `<li class="record-history-entry">
            <span class="record-history-marker">${index === 0 ? '●' : '○'}</span>
            <article>
              <div class="record-history-meta"><strong>${escapeHtml(update.action || 'Record updated')}</strong><time>${escapeHtml(formatRecordDate(update.at))}</time></div>
              <div class="record-history-ref">Reference ${escapeHtml(update.referenceNumber || record.requestNumber || '—')}</div>
              ${update.previousReferenceNumber ? `<div class="record-history-ref">Previous reference ${escapeHtml(update.previousReferenceNumber)}</div>` : ''}
              ${changedHtml}
            </article>
          </li>`;
        }).join('')}</ol>`
        : '<p class="record-details-empty">No update history has been recorded yet.</p>';
      content.innerHTML = `
        <section class="record-detail-section record-update-section">
          <div class="record-detail-section-heading"><div><span class="settings-eyebrow">AUDIT TRAIL</span><h3>Record updates</h3><p>Changes to this enrollment, newest first.</p></div><span class="record-update-count">${updates.length} ${updates.length === 1 ? 'update' : 'updates'}</span></div>
          ${historyHtml}
        </section>`;
    } else {
      const identityRows = [
        ['Full name (English)', record.applicantNameEn || formName(formData, '')],
        ['पूरा नाम (नेपाली)', record.applicantNameNp || formName(formData, '', 'np')],
        ['Date of birth (BS)', record.dobLoc || getFormFieldValue(formData, 'dobLoc')],
        ['Date of birth (AD)', record.dob || getFormFieldValue(formData, 'dob')],
        ['Birth place', getFormFieldValue(formData, 'birthDistrictPlace')],
        ['Gender', getFormFieldValue(formData, 'gender')],
        ['Marital status', getFormFieldValue(formData, 'maritalStatus')]
      ];
      const citizenshipRows = [
        ['Citizenship type', getFormFieldValue(formData, 'ccType')],
        ['Citizenship number', record.citizenshipNo || getFormFieldValue(formData, 'ccNumberLoc')],
        ['Issuing district', getFormFieldValue(formData, 'ccIssuingDistrict')],
        ['Issue date (BS)', getFormFieldValue(formData, 'ccIssuingDateLoc')]
      ];
      const contactRows = [
        ['Primary phone', record.mobilePhone || getFormFieldValue(formData, 'mobilePhone')],
        ['Secondary phone', record.secondaryPhone || getFormFieldValue(formData, 'secondaryPhone')],
        ['Province', getFormFieldValue(formData, 'permState')],
        ['District', getFormFieldValue(formData, 'permDistrict')],
        ['Local level', getFormFieldValue(formData, 'permRurMun')],
        ['Ward', getFormFieldValue(formData, 'permWardLoc')],
        ['Village / Tole', getFormFieldValue(formData, 'permVillageTol')],
        ['गाउँ / टोल', getFormFieldValue(formData, 'permVillageTolLoc')]
      ];
      const familyMembers = [
        ['Father', 'father'],
        ['Mother', 'mother'],
        ['Spouse', 'spouse'],
        ['Guardian', 'guardian']
      ].map(([label, prefix]) => ({
        label,
        en: formName(formData, prefix),
        np: formName(formData, prefix, 'np'),
        citizenship: getFormFieldValue(formData, `${prefix}CCNumberLoc`),
        nin: getFormFieldValue(formData, `${prefix}NinLoc`)
      })).filter((member) => member.en || member.np || member.citizenship || member.nin);
      const familyHtml = familyMembers.length
        ? `<div class="record-family-table-wrap"><table class="record-info-table record-family-table"><thead><tr><th>Relationship</th><th>Name (English)</th><th>नाम (नेपाली)</th><th>Citizenship / NIN</th></tr></thead><tbody>${familyMembers.map((member) =>
          `<tr><th scope="row">${escapeHtml(member.label)}</th><td>${escapeHtml(member.en || '—')}</td><td>${escapeHtml(member.np || '—')}</td><td>${escapeHtml([member.citizenship && `CC: ${member.citizenship}`, member.nin && `NIN: ${member.nin}`].filter(Boolean).join(' · ') || '—')}</td></tr>`
        ).join('')}</tbody></table></div>`
        : '<p class="record-details-empty">No family details saved.</p>';
      const appointmentRows = [
        ['Location', record.appointmentLocationLabel || getFormFieldValue(formData, 'appointmentLocation')],
        ['Date (BS)', record.appointmentDateBs || getFormFieldValue(formData, 'appointmentDateBs')],
        ['Time slot', record.appointmentTimeSlot || getFormFieldValue(formData, 'appointmentTimeSlot')]
      ];
      const auditRows = [
        ['Status', record.status === 'submitted' ? 'Done · Submitted' : 'In progress · Draft'],
        ['Registered', formatRecordDate(getRecordCreatedAt(record))],
        ['Last updated', formatRecordDate(record.updatedAt)]
      ];
      content.innerHTML = `
        <div class="record-overview-grid">
          <section class="record-detail-section"><h3>Applicant identity</h3>${recordInfoTable(identityRows)}</section>
          <section class="record-detail-section"><h3>Citizenship document</h3>${recordInfoTable(citizenshipRows)}</section>
          <section class="record-detail-section"><h3>Contact &amp; address</h3>${recordInfoTable(contactRows)}</section>
          <section class="record-detail-section record-family-section"><h3>Family members</h3>${familyHtml}</section>
          <section class="record-detail-section"><h3>Appointment</h3>${recordInfoTable(appointmentRows)}</section>
          <section class="record-detail-section"><h3>Record history</h3>${recordInfoTable(auditRows)}</section>
        </div>`;
    }
    $('recordDetailsModal').classList.remove('hidden');
  }

  function setWorkspaceTab(tab) {
    currentWorkspaceTab = ['form', 'settings'].includes(tab) ? tab : 'records';
    const isRecords = currentWorkspaceTab === 'records';
    const isSettings = currentWorkspaceTab === 'settings';
    const showForm = currentWorkspaceTab === 'form' && formStarted;
    if (isRecords) setDashboardStatusFilter('draft');
    document.querySelectorAll('[data-workspace-tab]').forEach((button) => {
      const active = button.dataset.workspaceTab === currentWorkspaceTab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    $('dashboardView').classList.toggle('hidden', !isRecords);
    $('settingsView').classList.toggle('hidden', !isSettings);
    document.body.classList.toggle('is-records-view', isRecords);
    $('formStartChooser').classList.toggle('hidden', currentWorkspaceTab !== 'form' || showForm);
    $('regForm').classList.toggle('hidden', !showForm);
    $('regForm').classList.toggle('is-scroll-form', showForm);
    if (isRecords) $('validationBanner').classList.add('hidden');
    document.querySelector('.stepper').classList.toggle('hidden', !showForm);
    $('formActionControls').classList.toggle('hidden', !showForm);
    if ($('navReferenceWrap')) {
      $('navReferenceWrap').classList.toggle('hidden', !showForm);
    }
    updateWorkspaceTopbarSize();
    if ($('footerAppointmentBtn')) {
      $('footerAppointmentBtn').classList.toggle('hidden', !showForm);
    }
    if ($('stepProgressText')) {
      $('stepProgressText').classList.toggle('hidden', !showForm);
    }
    if ($('saveDraftBtn')) {
      $('saveDraftBtn').classList.toggle(
        'hidden',
        Boolean(editingContext && editingContext.sourceStatus === 'submitted')
      );
    }
    if ($('refreshFormBtn')) {
      $('refreshFormBtn').classList.toggle(
        'hidden',
        Boolean(editingContext && editingContext.sourceStatus === 'submitted')
      );
    }
    if ($('editModeBanner')) {
      const editingSubmitted = Boolean(editingContext && editingContext.sourceStatus === 'submitted');
      $('editModeBanner').classList.toggle('hidden', !showForm || !editingSubmitted);
    }
    if (isRecords) {
      applyDashboardStatsVisibility();
      renderDashboard();
    }
    if (isSettings) renderTableColumnSettings();
    if (isSettings) renderDefaultAppointmentLocation();
  }

  function setDashboardStatusFilter(filter) {
    dashStatusFilter = filter;
    document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((button) => {
      button.classList.toggle('active', button.dataset.statusFilter === filter);
    });
    renderDashboard();
  }

  async function handleFormResetAndSync() {
    const indicator = $('workspaceSyncIndicator');
    if (indicator) indicator.classList.add('is-syncing');
    setRecordsSyncStatus('Resetting form and syncing database…', 'pending');
    try {
      formStarted = false;
      editingContext = null;
      persistEditingContext();
      clearAllFormFields(false, false);
      setWorkspaceTab(currentWorkspaceTab);

      const synced = await StudioStorageAdapter.syncFromDb();
      if (!synced) showToast('Database sync failed. Your saved local records remain available.');
      setWorkspaceTab('form');
      if (!formStarted && $('newEnrollmentBtn')) $('newEnrollmentBtn').focus();
    } finally {
      if (indicator) indicator.classList.remove('is-syncing');
    }
  }

  function focusActiveFormEntry() {
    if (!formStarted) {
      if ($('newEnrollmentBtn')) $('newEnrollmentBtn').focus();
      return;
    }
    const activeTab = document.querySelector('#regForm .tab.active');
    const firstInput = activeTab
      ? activeTab.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), button:not(.btn-minimize):not([disabled])')
      : null;
    if (firstInput && typeof firstInput.focus === 'function') {
      firstInput.focus();
    }
  }

  function toggleBrowserFullscreenSync() {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      } else {
        const root = document.documentElement;
        if (root.requestFullscreen) {
          root.requestFullscreen().catch(() => {});
        } else if (root.webkitRequestFullscreen) {
          root.webkitRequestFullscreen();
        }
      }
    } catch {
      // Ignore fullscreen restriction if blocked
    }
  }

  function openFormAndToggleFullscreen() {
    toggleBrowserFullscreenSync();
    if (currentWorkspaceTab !== 'form') {
      setWorkspaceTab('form');
    }
    focusActiveFormEntry();
  }

  function openRecordsFast() {
    dashStatusFilter = 'all';
    setWorkspaceTab('records');
    setDashboardStatusFilter('all');
    const search = $('dashboardSearchInput');
    if (search) {
      search.focus();
      search.select();
    }
  }

  function showDashboardView(show) {
    if (show) {
      setWorkspaceTab('records');
      updatePortalBadge();
      return;
    }
    setWorkspaceTab('form');
  }

  function printReceiptDirectly(html, { returnToDashboard = true } = {}) {
    const cleanHtml = String(html || '<p style="padding:20px;">Receipt unavailable</p>').replace(
      '</head>',
      '<style>.nid-download-toolbar{display:none !important;}</style></head>'
    );

    const oldFrame = document.getElementById('directPrintFrame');
    if (oldFrame) oldFrame.remove();

    const frame = document.createElement('iframe');
    frame.id = 'directPrintFrame';
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.style.opacity = '0';
    frame.style.pointerEvents = 'none';

    let finished = false;
    const finishPrint = () => {
      if (finished) return;
      finished = true;
      setTimeout(() => {
        if (frame.parentNode) frame.remove();
      }, 400);
      if (returnToDashboard) {
        showDashboardView(true);
        showToast('Returned to Dashboard.');
      }
    };

    frame.onload = () => {
      const win = frame.contentWindow;
      if (!win) {
        finishPrint();
        return;
      }
      win.onafterprint = finishPrint;
      setTimeout(() => {
        try {
          win.focus();
          win.print();
          window.addEventListener(
            'focus',
            () => {
              setTimeout(finishPrint, 350);
            },
            { once: true }
          );
        } catch {
          finishPrint();
        }
      }, 60);
    };

    document.body.appendChild(frame);
    frame.srcdoc = cleanHtml;
  }

  function openReceiptPrintModal(html, reqNo = '') {
    const frame = $('receiptPrintFrame');
    const sub = $('receiptPrintSub');
    const printBtn = $('receiptPrintModalBtn');
    if (sub) sub.textContent = `Reference: ${reqNo || ($('requestNumber') && $('requestNumber').value) || '—'} · Ready to Print`;

    if (frame) {
      // Hide extra sticky download bar when rendered inside the popup iframe
      const cleanHtml = String(html || '<p style="padding:20px;">Receipt unavailable</p>').replace(
        '</head>',
        '<style>.nid-download-toolbar{display:none !important;}</style></head>'
      );
      frame.srcdoc = cleanHtml;
    }

    openModal('receiptPrintModal');
    setTimeout(() => {
      if (printBtn) printBtn.focus();
    }, 50);
  }

  function setupReceiptPrintModal() {
    const printBtn = $('receiptPrintModalBtn');
    const closeBtn = $('receiptCloseModalBtn');
    const topCloseBtn = $('receiptCloseTopBtn');
    const frame = $('receiptPrintFrame');

    function closeReceiptModal() {
      closeModal('receiptPrintModal');
      showDashboardView(true);
    }

    if (closeBtn) closeBtn.addEventListener('click', closeReceiptModal);
    if (topCloseBtn) topCloseBtn.addEventListener('click', closeReceiptModal);

    if (printBtn && frame) {
      printBtn.addEventListener('click', () => {
        const win = frame.contentWindow;
        if (!win) return;

        let returned = false;
        const finishAfterPrint = () => {
          if (returned) return;
          returned = true;
          closeModal('receiptPrintModal');
          showDashboardView(true);
          showToast('Receipt printed — returned to Dashboard.');
        };

        win.onafterprint = finishAfterPrint;
        window.addEventListener(
          'focus',
          () => {
            setTimeout(() => {
              if (!returned && !$('receiptPrintModal').classList.contains('hidden')) {
                finishAfterPrint();
              }
            }, 350);
          },
          { once: true }
        );

        win.focus();
        win.print();
      });
    }
  }

  function getRecordSortableBsDate(rec) {
    const ap = NU.toAsciiDigits(rec.appointmentDateBs || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(ap)) return ap;
    if (rec.updatedBsDate) return NU.toAsciiDigits(rec.updatedBsDate);
    const iso = (rec.submittedAt || rec.updatedAt || '').slice(0, 10);
    return iso ? NU.adToBs(iso) || iso : '';
  }

  function renderDashboard() {
    const records = loadStudioRecords();
    const query = ($('dashboardSearchInput') ? $('dashboardSearchInput').value : '').trim().toLowerCase();
    const dateFilterAscii = NU.toAsciiDigits($('dashDateFilterBs') ? $('dashDateFilterBs').value : '').trim();
    const sortMode = $('dashSortSelect') ? $('dashSortSelect').value : 'recent';

    const filtered = records.filter((r) => {
      if (dashStatusFilter === 'draft' && r.status === 'submitted') return false;
      if (dashStatusFilter === 'submitted' && r.status !== 'submitted') return false;

      if (query) {
        const qAscii = NU.toAsciiDigits(query);
        const hay = [
          r.requestNumber,
          r.applicantNameEn,
          r.applicantNameNp,
          r.dobLoc,
          NU.toAsciiDigits(r.dobLoc || ''),
          r.dob,
          r.citizenshipNo,
          NU.toAsciiDigits(r.citizenshipNo || ''),
          r.mobilePhone,
          r.secondaryPhone,
          r.appointmentLocationLabel,
          r.appointmentDateBs,
          NU.toAsciiDigits(r.appointmentDateBs || ''),
          r.appointmentTimeSlot
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(query) && !hay.includes(qAscii)) return false;
      }

      if (dateFilterAscii.length >= 4) {
        const candidates = [
          NU.toAsciiDigits(r.appointmentDateBs || ''),
          NU.toAsciiDigits(r.updatedBsDate || ''),
          NU.toAsciiDigits(r.dobLoc || ''),
          r.submittedAt ? NU.adToBs(r.submittedAt.slice(0, 10)) : '',
          r.updatedAt ? NU.adToBs(r.updatedAt.slice(0, 10)) : ''
        ];
        if (!candidates.some((d) => d && d.includes(dateFilterAscii))) {
          return false;
        }
      }

      return true;
    });

    // Order unified table: In Progress (drafts) at top, Done (submitted) below
    filtered.sort((a, b) => {
      const aDone = a.status === 'submitted' ? 1 : 0;
      const bDone = b.status === 'submitted' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      if (sortMode === 'dateDesc') {
        return getRecordSortableBsDate(b).localeCompare(getRecordSortableBsDate(a));
      }
      if (sortMode === 'dateAsc') {
        return getRecordSortableBsDate(a).localeCompare(getRecordSortableBsDate(b));
      }
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });

    const allDraftCount = records.filter((r) => r.status === 'draft').length;
    const allSubmittedCount = records.filter((r) => r.status === 'submitted').length;

    if ($('dashboardBadge')) $('dashboardBadge').textContent = String(records.length);
    if ($('dashTotalCount')) $('dashTotalCount').textContent = String(records.length);
    if ($('dashTabAllCount')) $('dashTabAllCount').textContent = String(records.length);
    if ($('dashDraftCount')) $('dashDraftCount').textContent = String(allDraftCount);
    if ($('dashSubmittedCount')) $('dashSubmittedCount').textContent = String(allSubmittedCount);
    if ($('draftBadgeCount')) $('draftBadgeCount').textContent = String(allDraftCount);
    if ($('submittedBadgeCount')) $('submittedBadgeCount').textContent = String(allSubmittedCount);

    const tbody = $('unifiedRecordsBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    const visibleColumns = normalizeTableColumns(uiPrefs.tableColumns);
    const tableHead = $('unifiedRecordsHead');
    if (tableHead) {
      tableHead.innerHTML = `<tr>${bulkSelectMode ? '<th scope="col" class="bulk-select-cell"><input type="checkbox" id="selectVisibleRecords" aria-label="Select visible records" /></th>' : ''}${visibleColumns.map((key) => {
        const column = TABLE_COLUMNS.find((item) => item.key === key);
        return `<th scope="col" data-column="${key}">${escapeHtml(column ? column.label : key)}</th>`;
      }).join('')}<th scope="col" data-column="actions">Actions</th></tr>`;
    }

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="${visibleColumns.length + 1 + Number(bulkSelectMode)}" class="dash-empty-row">No records match these filters. Start a new enrollment from the Form tab.</td></tr>`;
      updateBulkSelectionUi();
      return;
    }

    filtered.forEach((rec) => {
      const isDone = rec.status === 'submitted';
      const tr = document.createElement('tr');
      const fullName = rec.applicantNameEn || rec.applicantNameNp || '(Unnamed)';
      tr.className = `record-row ${isDone ? 'status-row-done' : 'status-row-draft'}`;
      tr.dataset.recordStatus = isDone ? 'done' : 'in-progress';
      tr.tabIndex = 0;
      tr.setAttribute(
        'aria-label',
        `View ${fullName}, ${isDone ? 'done' : 'in progress'}, reference ${rec.requestNumber || 'unknown'}`
      );
      tr.innerHTML = `${bulkSelectMode ? `<td class="bulk-select-cell"><input type="checkbox" class="record-select-checkbox" data-record-id="${escapeHtml(rec.id)}" aria-label="Select ${escapeHtml(fullName)}" ${selectedRecordIds.has(String(rec.id)) ? 'checked' : ''} /></td>` : ''}${visibleColumns.map((key) => `<td data-column="${key}">${getRecordColumnValue(rec, key)}</td>`).join('')}
        <td data-column="actions" class="record-actions-cell">
          <button type="button" class="btn-primary btn-sm dash-edit-btn">Edit</button>
          <button type="button" class="btn-secondary btn-sm dash-updates-btn">Updates</button>
          ${isDone ? '<button type="button" class="btn-secondary btn-sm dash-receipt-btn">Print</button>' : ''}
          <button type="button" class="btn-outline btn-sm dash-delete-btn" title="Delete record">Delete</button>
        </td>`;
      const openDetails = (event) => {
        if (event.target.closest('button, a, input, select')) return;
        renderRecordDetails(rec);
      };
      tr.addEventListener('click', openDetails);
      tr.addEventListener('keydown', (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && !event.target.closest('button')) {
          event.preventDefault();
          renderRecordDetails(rec);
        }
      });

      tr.querySelector('.dash-edit-btn').addEventListener('click', () => editRecordWithNewReference(rec));
      tr.querySelector('.dash-updates-btn').addEventListener('click', () => renderRecordDetailsView(rec, 'updates'));
      tr.querySelector('.record-select-checkbox')?.addEventListener('change', (event) => {
        const id = String(rec.id);
        if (event.currentTarget.checked) selectedRecordIds.add(id);
        else selectedRecordIds.delete(id);
        updateBulkSelectionUi();
      });

      const recBtn = tr.querySelector('.dash-receipt-btn');
      if (recBtn) {
        recBtn.addEventListener('click', () => {
          lastReceiptHtml = rec.receiptHtml;
          lastReceiptFilename = `NID-Receipt-${rec.requestNumber}.html`;
          printReceiptDirectly(rec.receiptHtml, { returnToDashboard: false });
        });
      }

      tr.querySelector('.dash-delete-btn').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const confirmed = await showAppDialog({
          title: 'Delete this record?',
          message: `Permanently remove ${fullName} (${rec.requestNumber})? This cannot be undone.`,
          confirmLabel: 'Delete permanently',
          cancelLabel: 'Keep record',
          tone: 'danger',
          requireText: 'DELETE'
        });
        if (!confirmed) return;
        button.disabled = true;
        try {
          await StudioStorageAdapter.deleteRecordFromDb(rec.id);
          const next = loadStudioRecords().filter((record) => record.id !== rec.id);
          saveStudioRecords(next);
          if (editingContext && editingContext.sourceId === rec.id) {
            editingContext = null;
            persistEditingContext();
            localStorage.removeItem(STORAGE_KEY);
            formStarted = false;
          }
          renderDashboard();
          setRecordsSyncStatus('Record removed from database', 'success');
          showToast('Record permanently removed.');
        } catch (error) {
          button.disabled = false;
          setRecordsSyncStatus('Database delete failed', 'error', error.message);
          showToast(`Could not remove record: ${error.message}`);
        }
      });

      tbody.appendChild(tr);
    });
    updateBulkSelectionUi();
  }

  function updateBulkSelectionUi() {
    const toolbar = $('bulkRecordToolbar');
    if (!toolbar) return;
    toolbar.classList.toggle('is-bulk-selecting', bulkSelectMode);
    $('toggleBulkSelectBtn').textContent = bulkSelectMode ? 'Done selecting' : 'Select records';
    const count = selectedRecordIds.size;
    $('bulkSelectedCount').textContent = `${count} selected`;
    $('deleteSelectedRecordsBtn').disabled = count === 0;
    const visibleCheckboxes = Array.from(document.querySelectorAll('.record-select-checkbox'));
    const visibleIds = visibleCheckboxes.map((checkbox) => checkbox.dataset.recordId);
    const visibleSelected = visibleCheckboxes.filter((checkbox) => checkbox.checked).length;
    const selectVisible = $('selectVisibleRecords');
    if (selectVisible) {
      selectVisible.checked = visibleCheckboxes.length > 0 && visibleSelected === visibleCheckboxes.length;
      selectVisible.indeterminate = visibleSelected > 0 && visibleSelected < visibleCheckboxes.length;
      selectVisible.addEventListener('change', () => {
        visibleIds.forEach((id) => {
          if (selectVisible.checked) selectedRecordIds.add(String(id));
          else selectedRecordIds.delete(String(id));
        });
        renderDashboard();
      }, { once: true });
    }
  }

  function selectRecordsByStatus(status) {
    const records = loadStudioRecords();
    const selected = status === 'all'
      ? records
      : records.filter((record) => status === 'draft' ? record.status !== 'submitted' : record.status === 'submitted');
    bulkSelectMode = true;
    selectedRecordIds.clear();
    selected.forEach((record) => selectedRecordIds.add(String(record.id)));
    setDashboardStatusFilter(status === 'all' ? 'all' : status);
    renderDashboard();
  }

  async function deleteSelectedRecords() {
    const records = loadStudioRecords();
    const targets = records.filter((record) => selectedRecordIds.has(String(record.id)));
    if (!targets.length) return;
    const confirmed = await showAppDialog({
      title: `Delete ${targets.length} selected records?`,
      message: 'These records will be permanently removed from the database and this device.',
      confirmLabel: `Delete ${targets.length} records`,
      cancelLabel: 'Keep records',
      tone: 'danger',
      requireText: 'DELETE'
    });
    if (!confirmed) return;

    const failedIds = new Set();
    const deletedIds = new Set();
    let deletedCount = 0;
    for (const record of targets) {
      try {
        await StudioStorageAdapter.deleteRecordFromDb(record.id);
        selectedRecordIds.delete(String(record.id));
        deletedIds.add(String(record.id));
        deletedCount++;
      } catch (error) {
        failedIds.add(String(record.id));
        showToast(`Could not delete ${record.requestNumber}: ${error.message}`);
      }
    }
    saveStudioRecords(loadStudioRecords().filter((record) => !deletedIds.has(String(record.id))));
    renderDashboard();
    if (failedIds.size) {
      setRecordsSyncStatus(`${deletedCount} deleted · ${failedIds.size} failed`, 'error');
    } else {
      showToast(`${deletedCount} records permanently deleted.`);
    }
  }

  async function requestNewEnrollmentReference() {
    const resp = await apiFetch('/api/form/new', { method: 'POST' });
    const data = await resp.json();
    return { status: resp.status, ok: resp.ok, data };
  }

  function applyFreshReferenceResponse(data) {
    if (Array.isArray(data.holidays)) addPortalHolidays(data.holidays);
    if (data.sessionToken || data.cookieString) {
      setPortalVerified(true, {
        sessionToken: data.sessionToken || portalSession.sessionToken,
        cookieString: data.cookieString || portalSession.cookieString
      });
    }
    $('requestNumber').value = data.requestNumber;
    updateWorkspaceTopbarSize();
    if (previewMode) buildPreview();
  }

  async function refreshCurrentReference() {
    const button = $('refreshRequestBtn');
    if (!formStarted || !button || button.disabled) return;
    button.disabled = true;
    button.classList.add('is-refreshing');
    try {
      const { status, ok, data } = await requestNewEnrollmentReference();
      if (status === 401) {
        triggerAutoOtpOnExpiry(
          data.error || 'Portal session expired. Verify OTP to request a new reference.',
          () => refreshCurrentReference()
        );
        return;
      }
      if (!ok || !data.ok || !data.requestNumber) {
        showToast(data.error || 'Could not get a new reference number. Your form details are unchanged.');
        return;
      }
      applyFreshReferenceResponse(data);
      showToast(`New reference number: ${data.requestNumber}. Form details are unchanged.`);
    } catch (error) {
      showToast(`Could not get a new reference number: ${error.message}. Your form details are unchanged.`);
    } finally {
      button.disabled = false;
      button.classList.remove('is-refreshing');
    }
  }

  async function editRecordWithNewReference(record) {
    if (!record) return;
    try {
      let requestNumber = record.requestNumber;
      if (record.status === 'submitted') {
        showToast('Requesting a fresh reference number for this submitted record...');
        const { status, ok, data } = await requestNewEnrollmentReference();
        if (status === 401) {
          triggerAutoOtpOnExpiry(
            data.error || 'Session expired — verifying OTP to edit this submitted record.',
            () => editRecordWithNewReference(record)
          );
          return;
        }

        if (!ok || !data.ok || !data.requestNumber) {
          showToast(data.error || 'Could not obtain new reference number from portal.');
          return;
        }

        requestNumber = data.requestNumber;
        if (Array.isArray(data.holidays)) addPortalHolidays(data.holidays);
        if (data.sessionToken || data.cookieString) {
          setPortalVerified(true, {
            sessionToken: data.sessionToken || portalSession.sessionToken,
            cookieString: data.cookieString || portalSession.cookieString
          });
        }
      }

      const cloned = { ...(record.formData || {}) };
      cloned._requestNumber = requestNumber;
      if (!cloned.appointmentLocation) {
        cloned.appointmentLocation = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
      }

      editingContext = {
        sourceId: record.id,
        sourceRequestNumber: record.requestNumber,
        sourceStatus: record.status,
        baselineFormData: { ...(record.formData || {}) }
      };
      persistEditingContext();
      formStarted = true;

      applyFormDataObject(cloned);
      $('requestNumber').value = requestNumber;
      updateWorkspaceTopbarSize();
      if ($('appointmentTimeSlot').value) {
        const locText = getLabelText('appointmentLocation').split(' / ')[0];
        const bsAp = $('appointmentDateBs') ? $('appointmentDateBs').value : '';
        $('selectedSlotLabel').textContent = `${locText} — ${bsAp || $('appointmentDate').value} · ${$('appointmentTimeSlot').value}`;
        $('selectedSlotSummary').classList.remove('hidden');
      } else {
        $('selectedSlotSummary').classList.add('hidden');
      }
      $('dashboard_show_hide').classList.add('hidden');

      showDashboardView(false);
      maxVisitedStep = tabs.length - 1;
      goToStep(0);
      showToast(
        record.status === 'submitted'
          ? `Editing submitted record with new reference ${requestNumber}. Submit to update and print.`
          : `Draft ${requestNumber} opened for editing.`
      );
    } catch (err) {
      showToast(`Could not open record for editing: ${err.message}`);
    }
  }

  async function startFreshNewEnrollment() {
    editingContext = null;
    persistEditingContext();
    clearAllFormFields(false);
    formStarted = true;
    $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    syncSearchSelect($('appointmentLocation'));
    const appointmentDate = new Date();
    appointmentDate.setDate(appointmentDate.getDate() + 1);
    if (appointmentDate.getDay() === 6) appointmentDate.setDate(appointmentDate.getDate() + 1);
    syncAppointmentDateFromAd(formatDateAscii(appointmentDate));
    showDashboardView(false);
    if (portalSession.verified) {
      try {
        const { status, ok, data } = await requestNewEnrollmentReference();
        if (status === 401) {
          triggerAutoOtpOnExpiry('Session expired — enter OTP to start a new enrollment.', () => startFreshNewEnrollment());
          return;
        }
        if (ok && data.ok && data.requestNumber) {
          if (Array.isArray(data.holidays)) addPortalHolidays(data.holidays);
          $('requestNumber').value = data.requestNumber;
          updateWorkspaceTopbarSize();
          if (typeof triggerAppointmentAutoSearch === 'function') triggerAppointmentAutoSearch();
          showToast(`New Enrollment ready · Reference No. ${data.requestNumber}`);
          return;
        }
      } catch {
        showToast('Portal reference could not be fetched. Starting a local draft; verify the portal session before submitting.');
      }
    }
  }

  async function checkPortalSessionAlive({ openDashboardIfAlive = false, preferDatabase = false } = {}) {
    updatePortalBadge('Checking...');
    const previousSession = {
      verified: portalSession.verified,
      mobileNumber: portalSession.mobileNumber,
      sessionToken: portalSession.sessionToken,
      holidays: Array.from(portalSession.holidays)
    };
    try {
      const url = preferDatabase ? '/api/session/check?source=database' : '/api/session/check';
      const resp = await apiFetch(url, { cache: 'no-store' });
      const data = await resp.json();
      if (preferDatabase && (!resp.ok || !data.databaseConnected)) {
        updatePortalSessionSyncTime();
        const timeLabel = $('portalSessionSyncTime');
        if (timeLabel) timeLabel.textContent = 'Session sync unavailable';
        updatePortalBadge();
        return false;
      }
      if (data.databaseConnected) {
        updatePortalSessionSyncTime(data.sessionSyncAt || new Date().toISOString());
      }
      if (preferDatabase) {
        portalSession.holidays = new Set(Array.isArray(data.holidays) ? data.holidays : []);
      }
      if (resp.ok && data.ok && data.alive) {
        if (Array.isArray(data.holidays) && data.holidays.length) {
          addPortalHolidays(data.holidays);
        }
        const changed = preferDatabase && (
          !previousSession.verified ||
          previousSession.sessionToken !== data.sessionToken ||
          previousSession.mobileNumber !== data.mobileNumber ||
          JSON.stringify(previousSession.holidays) !== JSON.stringify(data.holidays || [])
        );
        setPortalVerified(true, {
          mobileNumber: data.mobileNumber !== undefined ? data.mobileNumber : portalSession.mobileNumber,
          sessionToken: data.sessionToken || portalSession.sessionToken,
          cookieString: data.cookieString || portalSession.cookieString
        });
        if (changed) showToast('Portal session synchronized from the shared database.');
        if (openDashboardIfAlive) {
          showDashboardView(true);
        } else {
          renderDashboard();
        }
        return true;
      }
      if (preferDatabase && data.databaseConnected) {
        const hadSession = previousSession.verified || Boolean(previousSession.sessionToken);
        if (hadSession) showToast('The shared database has no active portal session; local session cleared.');
      }
      setPortalVerified(false, {
        mobileNumber: preferDatabase ? '' : portalSession.mobileNumber,
        sessionToken: '',
        cookieString: ''
      });
      if (preferDatabase) persistPortalSession();
      renderDashboard();
      return false;
    } catch {
      if (preferDatabase) {
        const timeLabel = $('portalSessionSyncTime');
        if (timeLabel) timeLabel.textContent = 'Session sync failed';
      }
      updatePortalBadge();
      renderDashboard();
      return false;
    }
  }

  function setupDashBsDateFilter() {
    const input = $('dashDateFilterBs');
    const calBtn = $('dashDateFilterCalBtn');
    const clearBtn = $('dashDateFilterClearBtn');
    const popup = $('dashBsCalendarPopup');
    if (!input || !popup) return;

    let dashCalState = null;

    function renderDashCal() {
      if (!dashCalState) return;
      const { year, month } = dashCalState;
      const daysInMonth = NU.getBsMonthDays(year, month);
      const firstDayAd = NU.bsToAd(`${year}-${String(month).padStart(2, '0')}-01`);
      const startWeekday = firstDayAd ? new Date(firstDayAd + 'T00:00:00').getDay() : 0;
      const todayBsAscii = NU.adToBs(formatDateAscii(new Date()));
      const selectedBsAscii = NU.toAsciiDigits(input.value.trim());
      const monthName = (NU.BS_MONTH_NAMES_NP && NU.BS_MONTH_NAMES_NP[month - 1]) || String(month);

      let daysHtml = '';
      for (let i = 0; i < startWeekday; i++) daysHtml += '<span></span>';
      for (let d = 1; d <= daysInMonth; d++) {
        const bsAscii = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const adYmd = NU.bsToAd(bsAscii);
        const weekday = adYmd ? new Date(adYmd + 'T00:00:00').getDay() : (startWeekday + d - 1) % 7;
        const classes = ['bs-cal-day'];
        if (weekday === 6) classes.push('saturday');
        if (bsAscii === todayBsAscii) classes.push('today');
        if (bsAscii === selectedBsAscii) classes.push('selected');
        daysHtml += `<button type="button" class="${classes.join(' ')}" data-dash-bs="${bsAscii}">${NU.toDevanagariDigits(d)}</button>`;
      }

      popup.innerHTML = `
        <div class="bs-cal-header">
          <button type="button" class="bs-cal-nav" data-dash-nav="-1">‹</button>
          <span class="bs-cal-title">${NU.toDevanagariDigits(year)} ${monthName} (${year})</span>
          <button type="button" class="bs-cal-nav" data-dash-nav="1">›</button>
        </div>
        <div class="bs-cal-weekdays">
          <span>आइत</span><span>सोम</span><span>मंगल</span><span>बुध</span><span>बिही</span><span>शुक्र</span><span>शनि</span>
        </div>
        <div class="bs-cal-days">${daysHtml}</div>
        <div class="bs-cal-footer">
          <button type="button" class="btn-chip" data-dash-today="1" style="padding:2px 8px; font-size:11.5px;">आज (Today)</button>
          <button type="button" class="btn-chip" data-dash-clear="1" style="padding:2px 8px; font-size:11.5px;">Clear Date</button>
        </div>
      `;

      popup.querySelectorAll('[data-dash-nav]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          dashCalState.month += Number(btn.dataset.dashNav);
          if (dashCalState.month < 1) { dashCalState.month = 12; dashCalState.year -= 1; }
          else if (dashCalState.month > 12) { dashCalState.month = 1; dashCalState.year += 1; }
          renderDashCal();
        });
      });

      const todayBtn = popup.querySelector('[data-dash-today]');
      if (todayBtn) {
        todayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const tb = NU.adToBs(formatDateAscii(new Date())) || '2083-08-16';
          input.value = NU.toDevanagariDigits(tb);
          if (clearBtn) clearBtn.classList.remove('hidden');
          popup.classList.add('hidden');
          renderDashboard();
        });
      }

      const clrBtn = popup.querySelector('[data-dash-clear]');
      if (clrBtn) {
        clrBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          input.value = '';
          if (clearBtn) clearBtn.classList.add('hidden');
          popup.classList.add('hidden');
          renderDashboard();
        });
      }

      popup.querySelectorAll('[data-dash-bs]').forEach((dayBtn) => {
        dayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          input.value = NU.toDevanagariDigits(dayBtn.dataset.dashBs);
          if (clearBtn) clearBtn.classList.remove('hidden');
          popup.classList.add('hidden');
          renderDashboard();
        });
      });
    }

    function openDashPopup() {
      const curAscii = NU.toAsciiDigits(input.value.trim()) || NU.adToBs(formatDateAscii(new Date())) || '2083-08-16';
      const pts = curAscii.split('-').map(Number);
      dashCalState = { year: pts[0] || 2083, month: pts[1] || 8 };
      renderDashCal();
      popup.classList.remove('hidden');
    }

    if (calBtn) {
      calBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (popup.classList.contains('hidden')) openDashPopup();
        else popup.classList.add('hidden');
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        clearBtn.classList.add('hidden');
        renderDashboard();
      });
    }

    input.addEventListener('focus', () => openDashPopup());
    input.addEventListener('input', () => {
      const digits = NU.toAsciiDigits(input.value).replace(/\D/g, '').slice(0, 8);
      let masked = digits;
      if (digits.length > 4 && digits.length <= 6) masked = `${digits.slice(0, 4)}-${digits.slice(4)}`;
      else if (digits.length > 6) masked = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
      input.value = masked ? NU.toDevanagariDigits(masked) : '';
      if (clearBtn) clearBtn.classList.toggle('hidden', !input.value);
      renderDashboard();
    });

    document.addEventListener('click', (e) => {
      if (!popup.contains(e.target) && e.target !== input && e.target !== calBtn) {
        popup.classList.add('hidden');
      }
    });
  }

  function setupDashboard() {
    setupDashBsDateFilter();
    setupReceiptPrintModal();
    document.querySelectorAll('[data-workspace-tab]').forEach((button) => {
      button.addEventListener('click', () => setWorkspaceTab(button.dataset.workspaceTab));
    });
    document.querySelectorAll('[data-stat-filter]').forEach((button) => {
      button.addEventListener('click', () => {
        setDashboardStatusFilter(button.dataset.statFilter || 'all');
      });
    });
    document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        setDashboardStatusFilter(tabBtn.dataset.statusFilter || 'all');
      });
    });
    if ($('dashSortSelect')) {
      $('dashSortSelect').addEventListener('change', renderDashboard);
    }
    if ($('dashGoFormBtn')) {
      $('dashGoFormBtn').addEventListener('click', () => showDashboardView(false));
    }
    if ($('newEnrollmentBtn')) {
      $('newEnrollmentBtn').addEventListener('click', startFreshNewEnrollment);
    }
    if ($('dashboardSearchInput')) {
      $('dashboardSearchInput').addEventListener('input', renderDashboard);
    }
    if ($('resetColumnsBtn')) {
      $('resetColumnsBtn').addEventListener('click', async () => {
        uiPrefs.tableColumns = [...DEFAULT_TABLE_COLUMNS];
        StudioStorageAdapter.saveUiPrefs(uiPrefs);
        renderTableColumnSettings();
        renderDashboard();
        const saved = await StudioStorageAdapter.syncUiPrefsToDb(uiPrefs);
        $('settingsSaveStatus').textContent = saved ? 'Default columns saved to database' : 'Defaults saved locally · database unavailable';
        if (!saved) showToast('Default columns saved locally; database sync failed.');
      });
    }
    if ($('smoothStepScrollToggle')) {
      $('smoothStepScrollToggle').addEventListener('change', (event) => {
        void saveSmoothStepScrollPreference(event.target.checked);
      });
    }
    if ($('toggleBulkSelectBtn')) {
      $('toggleBulkSelectBtn').addEventListener('click', () => {
        bulkSelectMode = !bulkSelectMode;
        if (!bulkSelectMode) selectedRecordIds.clear();
        renderDashboard();
      });
    }
    document.querySelectorAll('[data-bulk-select]').forEach((button) => {
      button.addEventListener('click', () => selectRecordsByStatus(button.dataset.bulkSelect || 'all'));
    });
    if ($('clearBulkSelectionBtn')) {
      $('clearBulkSelectionBtn').addEventListener('click', () => {
        selectedRecordIds.clear();
        bulkSelectMode = false;
        renderDashboard();
      });
    }
    if ($('deleteSelectedRecordsBtn')) {
      $('deleteSelectedRecordsBtn').addEventListener('click', deleteSelectedRecords);
    }
    if ($('defaultAppointmentLocation')) {
      $('defaultAppointmentLocation').addEventListener('change', async (event) => {
        uiPrefs.defaultAppointmentLocation = normalizeAppointmentLocation(event.target.value);
        StudioStorageAdapter.saveUiPrefs(uiPrefs);
        const saveStatus = $('settingsSaveStatus');
        if (saveStatus) saveStatus.textContent = 'Saving preferences…';
        const saved = await StudioStorageAdapter.syncUiPrefsToDb(uiPrefs);
        if (saveStatus) {
          saveStatus.textContent = saved
            ? 'Appointment default saved to database'
            : 'Appointment default saved locally · database unavailable';
        }
        if (!saved) showToast('Default appointment location saved locally; database sync failed.');
      });
    }
    if ($('settingsSaveStatus')) {
      $('settingsSaveStatus').textContent = 'Using saved preferences on this device';
    }
    $('appDialogConfirm').addEventListener('click', () => closeAppDialog(true));
    $('appDialogCancel').addEventListener('click', () => closeAppDialog(false));
    $('appDialogVerificationInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !$('appDialogConfirm').disabled) {
        event.preventDefault();
        closeAppDialog(true);
      }
    });
    $('appDialog').addEventListener('click', (event) => {
      if (event.target === $('appDialog') && !$('appDialogCancel').classList.contains('hidden')) {
        closeAppDialog(false);
      }
    });
    $('closeRecordDetails').addEventListener('click', () => $('recordDetailsModal').classList.add('hidden'));
    document.querySelectorAll('[data-record-view]').forEach((button) => {
      button.addEventListener('click', () => {
        if (activeRecordDetails) renderRecordDetailsView(activeRecordDetails, button.dataset.recordView);
      });
    });
    $('recordDetailsModal').addEventListener('click', (event) => {
      if (event.target === $('recordDetailsModal')) $('recordDetailsModal').classList.add('hidden');
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('appDialog').classList.contains('hidden') && !$('appDialogCancel').classList.contains('hidden')) {
        closeAppDialog(false);
      } else {
        $('recordDetailsModal').classList.add('hidden');
      }
    });
    if ($('recheckSessionBtn')) {
      $('recheckSessionBtn').addEventListener('click', async () => {
        const ok = await checkPortalSessionAlive({ openDashboardIfAlive: false });
        showToast(ok ? 'Live portal session is active ✓' : 'Session expired or offline.');
      });
    }
    if ($('copySessionTokenBtn')) {
      $('copySessionTokenBtn').addEventListener('click', () => {
        const val = portalSession.sessionToken || ($('sessionTokenDisplay') && $('sessionTokenDisplay').value);
        if (!val) return showToast('No active session token to copy.');
        navigator.clipboard.writeText(val).then(() => showToast('Session token copied for multi-PC use.'));
      });
    }
    if ($('copyCookieStringBtn')) {
      $('copyCookieStringBtn').addEventListener('click', () => {
        const val = portalSession.cookieString;
        if (!val) return showToast('No active portal cookie string available.');
        navigator.clipboard.writeText(val).then(() => showToast('Cookie string copied!'));
      });
    }
    if ($('importSessionBtn')) {
      $('importSessionBtn').addEventListener('click', async () => {
        const raw = ($('importSessionInput').value || '').trim();
        if (!raw) return showToast('Paste a session token or cookie string first.');
        const btn = $('importSessionBtn');
        btn.disabled = true;
        btn.textContent = 'Verifying...';
        try {
          const resp = await apiFetch('/api/session/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionToken: raw })
          });
          const data = await resp.json();
          if (!resp.ok || !data.ok || !data.alive) {
            showToast(data.error || 'Imported session is expired or invalid.');
            return;
          }
          setPortalVerified(true, {
            sessionToken: data.sessionToken,
            cookieString: data.cookieString
          });
          $('importSessionInput').value = '';
          renderDashboard();
          showToast('Session connected and verified across PC!');
        } catch (err) {
          showToast(`Import error: ${err.message}`);
        } finally {
          btn.disabled = false;
          btn.textContent = 'Connect & Verify';
        }
      });
    }
    applyDashboardStatsVisibility();
    applyFormScrollPreference();
    setWorkspaceTab(currentWorkspaceTab);
    renderDashboard();
  }

  function setupDraftAndModals() {
    setupOtpModal();
    setupDashboard();
    $('homeNavBtn').addEventListener('click', () => {
      previewMode = false;
      formStarted = false;
      $('regForm').classList.remove('is-preview-mode');
      $('preview').classList.remove('active');
      $('preview').hidden = true;
      setWorkspaceTab('form');
      goToStep(0);
    });
    const stickyFooter = $('appStickyFooter');
    const updateStickyFooterSpace = () => {
      if (stickyFooter) {
        document.documentElement.style.setProperty(
          '--app-sticky-footer-height',
          `${Math.ceil(stickyFooter.getBoundingClientRect().height)}px`
        );
      }
    };
    if (stickyFooter && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(updateStickyFooterSpace).observe(stickyFooter);
    }
    window.addEventListener('resize', updateStickyFooterSpace);
    updateStickyFooterSpace();
    $('saveDraftBtn').addEventListener('click', async () => {
      const saved = await saveDraft();
      if (!saved) return;
      formStarted = false;
      clearAllFormFields(false, false);
      setWorkspaceTab('records');
    });
    if ($('refreshFormBtn')) {
      $('refreshFormBtn').addEventListener('click', () => clearAllFormFields(false));
    }
    if ($('fillDummyBtn')) {
      $('fillDummyBtn').addEventListener('click', fillDummyData);
    }

    // Clear invalid state immediately when user edits a field
    $('regForm').addEventListener('input', (e) => {
      if (e.target.classList.contains('is-invalid')) {
        clearFieldError(e.target);
      }
    });
    $('regForm').addEventListener('focusin', (event) => {
      const field = event.target;
      if (!(field instanceof HTMLElement) || field.closest('.hidden')) return;
      requestAnimationFrame(() => {
        const footer = $('appStickyFooter');
        const header = document.querySelector('.workspace-topbar');
        const fieldRect = field.getBoundingClientRect();
        const footerTop = footer ? footer.getBoundingClientRect().top : window.innerHeight;
        const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
        const bottomGap = 18;
        const topGap = 14;
        let scrollDelta = 0;

        if (fieldRect.bottom > footerTop - bottomGap) {
          scrollDelta = fieldRect.bottom - footerTop + bottomGap;
        } else if (fieldRect.top < headerBottom + topGap) {
          scrollDelta = fieldRect.top - headerBottom - topGap;
        }

        if (scrollDelta) {
          window.scrollBy({
            top: scrollDelta,
            behavior: uiPrefs.smoothStepScroll ? 'smooth' : 'auto'
          });
        }
      });
    });
    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'r') {
        e.preventDefault();
        void handleFormResetAndSync();
      } else if (key === 'f') {
        e.preventDefault();
        openFormAndToggleFullscreen();
      } else if (key === 'g') {
        e.preventDefault();
        openRecordsFast();
      } else if (key === 'h') {
        e.preventDefault();
        toggleDashboardStats();
      } else if (key === 'j') {
        e.preventDefault();
        void startFreshNewEnrollment();
      }
    });
    $('copyRequestBtn').addEventListener('click', () => {
      const val = $('requestNumber').value;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(val).then(() => showToast(`Copied Reference No. ${val}`));
      } else {
        showToast(`Reference No. ${val}`);
      }
    });
    $('refreshRequestBtn').addEventListener('click', refreshCurrentReference);

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === 'otpModal' && requireOtpEntryLock) {
            if ($('otpBox1')) $('otpBox1').focus();
            showToast('Please enter the 4-digit OTP to continue.');
            return;
          }
          closeModal(backdrop.id);
        }
      });
    });
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  // ==================== BOOTSTRAP ====================
  document.addEventListener('DOMContentLoaded', () => {
    initSelects();
    initSearchableSelects();
    setupCascadingAddresses();
    setupConditionalControls();
    setupDateConverters();
    setupTextFormattingRules();
    setupRomanizedNepali();
    setupAppointment();
    setupNavigation();
    setupDraftAndModals();
    loadDraft();
    hydrateFullNameInputsFromHidden();
    goToStep(0);
    setWorkspaceTab(currentWorkspaceTab);
    void setupAppAuthentication();
  });
})();
