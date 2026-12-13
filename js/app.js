// NID Pre-Enrollment UI & Application Logic

(function () {
  const STORAGE_KEY = 'nid_pre_enrollment_draft_v1';
  const RECORDS_KEY = 'nid_studio_records_v1';
  const PORTAL_SESSION_KEY = 'nid_portal_session_v1';
  const PORTAL_SESSION_SYNC_KEY = 'nid_portal_session_sync_at_v1';
  const UI_PREFS_KEY = 'nid_studio_ui_prefs_v1';
  const PREVOTER_CACHE_KEY = 'nid_prevoter_records_v1';
  const EDITING_CONTEXT_KEY = 'nid_studio_edit_context_v1';
  const UI_ONLY_FORM_FIELD_IDS = new Set(['simOwnedByMe', 'simNotOwnedByMe']);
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
  const RECORD_ACTION_BUTTONS = [
    { key: 'view', label: 'View Details' },
    { key: 'edit', label: 'Edit' },
    { key: 'updates', label: 'Updates' },
    { key: 'receipt', label: 'Print (NID Receipt)' },
    { key: 'prevoter', label: '+ Pre Voterlist' },
    { key: 'delete', label: 'Delete' }
  ];
  const PREVOTER_ACTION_BUTTONS = [
    { key: 'view', label: 'View Details' },
    { key: 'edit', label: 'Edit' },
    { key: 'qr', label: 'QR ↗' },
    { key: 'print', label: 'Print' },
    { key: 'delete', label: 'Delete' }
  ];
  const DEFAULT_ACTION_BUTTONS = {
    records: { view: true, edit: true, updates: true, receipt: true, prevoter: true, delete: true },
    prevoterlist: { view: true, edit: true, qr: true, print: true, delete: true }
  };

  let currentStep = 0;
  let maxVisitedStep = 0;
  let previewMode = false;
  let programmaticStepTarget = null;
  let stepScrollTimer = null;
  let stepScrollEndHandler = null;
  let lastReceiptHtml = '';
  let lastReceiptFilename = 'NID-Receipt.html';
  let lastSubmittedPreVoterPayload = null;
  let pendingAfterOtpCallback = null;
  let autoOtpInFlight = false;
  let requireOtpEntryLock = false;
  let closeFormOnOtpCancel = false;
  let dashStatusFilter = 'all';
  let editingContext = null;
  let formMode = 'standard';
  let sifarishDraftId = '';
  localStorage.removeItem(EDITING_CONTEXT_KEY);
  let currentWorkspaceTab = 'form';
  let formStarted = false;
  let appDialogResolve = null;
  let appDialogRequiredText = '';
  let appDialogRequiresPassword = false;
  let activeRecordDetails = null;
  let activeRecordDetailsSource = 'records';
  let triggerAppointmentAutoSearch = null;
  let triggerAppointmentDateSearch = null;
  let bulkSelectMode = false;
  const selectedRecordIds = new Set();
  let appAuthenticated = false;
  let activeWorkspaceDevice = { deviceId: '', deviceName: '', userAgent: '' };
  const pendingRecordWrites = new Map();
  function loadPreVoterCacheFromStorage() {
    try {
      const raw = localStorage.getItem(PREVOTER_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  function savePreVoterCacheToStorage(list) {
    try {
      const trimmed = (Array.isArray(list) ? list : []).slice(0, 200).map((item) => {
        if (!item || typeof item !== 'object') return item;
        const { qrSvg, ...rest } = item;
        return rest;
      });
      localStorage.setItem(PREVOTER_CACHE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota overflow gracefully
    }
  }
  let analysisSnapshotCache = { signature: '', data: null };
  function invalidateAnalysisCache() {
    analysisSnapshotCache = { signature: '', data: null };
  }
  let preVoterRecordsCache = loadPreVoterCacheFromStorage();
  let pvStatusFilter = 'pending_nin';
  let activePreVoterRecord = null;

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
      invalidateAnalysisCache();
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
          configVersion: Number.isFinite(Number(parsed.configVersion)) ? Number(parsed.configVersion) : 0,
          showStats: parsed.showStats !== undefined ? Boolean(parsed.showStats) : true,
          tableColumns: normalizeTableColumns(parsed.tableColumns),
          defaultAppointmentLocation: normalizeAppointmentLocation(parsed.defaultAppointmentLocation),
          smoothStepScroll: parsed.smoothStepScroll !== undefined ? Boolean(parsed.smoothStepScroll) : true,
          actionButtons: normalizeActionButtons(parsed.actionButtons)
        };
      } catch {
        return {
          configVersion: 0,
          showStats: true,
          tableColumns: [...DEFAULT_TABLE_COLUMNS],
          defaultAppointmentLocation: DEFAULT_APPOINTMENT_LOCATION,
          smoothStepScroll: true,
          actionButtons: normalizeActionButtons()
        };
      }
    },
    saveUiPrefs(prefs) {
      const next = {
        configVersion: Number.isFinite(Number(prefs && prefs.configVersion)) ? Number(prefs.configVersion) : 0,
        showStats: Boolean(prefs && prefs.showStats),
        tableColumns: normalizeTableColumns(prefs && prefs.tableColumns),
        defaultAppointmentLocation: normalizeAppointmentLocation(prefs && prefs.defaultAppointmentLocation),
        smoothStepScroll: prefs && prefs.smoothStepScroll !== undefined ? Boolean(prefs.smoothStepScroll) : true,
        actionButtons: normalizeActionButtons(prefs && prefs.actionButtons),
        updatedAt: (prefs && prefs.updatedAt) || new Date().toISOString()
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
    async deleteRecordFromDb(id, password) {
      if (!id) return false;
      const pendingWrite = pendingRecordWrites.get(String(id));
      if (pendingWrite) await pendingWrite.catch(() => {});
      const resp = await fetch(`/api/db/records?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.dbDeleted) {
        const error = new Error(data.error || 'Database did not remove this record.');
        error.status = resp.status;
        throw error;
      }
      return true;
    },
    async syncUiPrefsToDb(prefs, { includeAdminConfig = false } = {}) {
      try {
        const body = {
          showStats: Boolean(prefs && prefs.showStats),
          tableColumns: normalizeTableColumns(prefs && prefs.tableColumns),
          defaultAppointmentLocation: normalizeAppointmentLocation(prefs && prefs.defaultAppointmentLocation),
          smoothStepScroll: prefs && prefs.smoothStepScroll !== undefined ? Boolean(prefs.smoothStepScroll) : true
        };
        if (includeAdminConfig) {
          body.actionButtons = normalizeActionButtons(prefs && prefs.actionButtons);
        }
        const resp = await fetch('/api/db/prefs', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        let data = {};
        try {
          data = await resp.json();
        } catch {
          data = {};
        }
        if (resp.status === 403 && data && data.adminLockRequired) {
          if ($('adminUnlockStatus')) $('adminUnlockStatus').textContent = 'Locked';
          if ($('adminControls')) $('adminControls').classList.add('hidden');
          if ($('adminUnlockForm')) $('adminUnlockForm').classList.remove('hidden');
          return { ok: false, adminLockRequired: true, error: data.error || 'Administrator controls locked.' };
        }
        if (resp.ok && data.ok && data.dbSaved) {
          if (data.prefs && typeof applyWorkspaceConfig === 'function') {
            applyWorkspaceConfig(data.prefs, { persistLocal: true });
          } else if (data.configVersion !== null && data.configVersion !== undefined) {
            uiPrefs.configVersion = Number(data.configVersion);
            this.saveUiPrefs(uiPrefs);
          }
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    async syncFromDb() {
      setRecordsSyncStatus('Connecting to database…', 'pending');
      const prefsPromise = fetch('/api/db/prefs', { credentials: 'same-origin', cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      try {
        const [recResp, prefsData] = await Promise.all([
          fetch('/api/db/records', { credentials: 'same-origin', cache: 'no-store' }),
          prefsPromise
        ]);

        if (prefsData && prefsData.ok && prefsData.dbConnected && prefsData.prefs) {
          applyWorkspaceConfig(prefsData.prefs, {
            persistLocal: true,
            statusText: 'Preferences synchronized from database'
          });
        }

        const recData = await recResp.json();
        if (!recResp.ok || !recData.ok || !recData.dbConnected || !Array.isArray(recData.records)) {
          throw new Error(recData.error || 'Could not load records from the database.');
        }

        this.saveRecords(recData.records);
        renderDashboard();
        setRecordsSyncStatus(`Synced ${recData.records.length} records`, 'success');
        return true;
      } catch (error) {
        const prefsData = await prefsPromise;
        if (prefsData && prefsData.ok && prefsData.dbConnected && prefsData.prefs) {
          applyWorkspaceConfig(prefsData.prefs, {
            persistLocal: true,
            statusText: 'Preferences synchronized from database'
          });
        }
        setRecordsSyncStatus('Database unavailable', 'error', error.message);
        renderDashboard();
        return false;
      }
    }
  };

  let uiPrefs = StudioStorageAdapter.loadUiPrefs();
  let configSyncTimer = null;
  let configSyncInFlight = false;

  function applyWorkspaceConfig(prefs, { persistLocal = true, statusText = '' } = {}) {
    if (!prefs || typeof prefs !== 'object') return false;
    const prevSnapshot = JSON.stringify({
      configVersion: uiPrefs.configVersion || 0,
      showStats: uiPrefs.showStats,
      tableColumns: uiPrefs.tableColumns,
      defaultAppointmentLocation: uiPrefs.defaultAppointmentLocation,
      smoothStepScroll: uiPrefs.smoothStepScroll,
      actionButtons: uiPrefs.actionButtons
    });

    if (prefs.configVersion !== undefined && Number.isFinite(Number(prefs.configVersion))) {
      uiPrefs.configVersion = Number(prefs.configVersion);
    }
    if (prefs.showStats !== undefined) {
      uiPrefs.showStats = Boolean(prefs.showStats);
    }
    if (Array.isArray(prefs.tableColumns)) {
      uiPrefs.tableColumns = normalizeTableColumns(prefs.tableColumns);
    }
    if (prefs.defaultAppointmentLocation !== undefined && prefs.defaultAppointmentLocation !== null) {
      uiPrefs.defaultAppointmentLocation = normalizeAppointmentLocation(prefs.defaultAppointmentLocation);
    }
    if (prefs.smoothStepScroll !== undefined && prefs.smoothStepScroll !== null) {
      uiPrefs.smoothStepScroll = Boolean(prefs.smoothStepScroll);
    }
    if (prefs.actionButtons && typeof prefs.actionButtons === 'object') {
      uiPrefs.actionButtons = normalizeActionButtons(prefs.actionButtons);
    }
    if (persistLocal) {
      StudioStorageAdapter.saveUiPrefs(uiPrefs);
    }

    applyDashboardStatsVisibility();
    applyFormScrollPreference();
    renderTableColumnSettings();
    renderAdminActionButtonSettings();
    renderDefaultAppointmentLocation();
    renderDashboard();
    renderPreVoterlist();
    if (statusText && $('settingsSaveStatus')) {
      $('settingsSaveStatus').textContent = statusText;
    }

    const nextSnapshot = JSON.stringify({
      configVersion: uiPrefs.configVersion || 0,
      showStats: uiPrefs.showStats,
      tableColumns: uiPrefs.tableColumns,
      defaultAppointmentLocation: uiPrefs.defaultAppointmentLocation,
      smoothStepScroll: uiPrefs.smoothStepScroll,
      actionButtons: uiPrefs.actionButtons
    });
    return prevSnapshot !== nextSnapshot;
  }

  async function checkWorkspaceConfigUpdates() {
    if (!appAuthenticated || configSyncInFlight) return false;
    configSyncInFlight = true;
    try {
      const ver = Number(uiPrefs.configVersion || 0);
      const resp = await fetch(`/api/db/prefs?version=${encodeURIComponent(ver)}`, {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!resp.ok) return false;
      const data = await resp.json();
      if (!data.ok || data.unchanged || !data.dbConnected || !data.prefs) return false;
      const changed = applyWorkspaceConfig(data.prefs, {
        persistLocal: true,
        statusText: 'Preferences synced across devices'
      });
      if (changed) {
        showToast('Workspace settings updated from another session.');
      }
      return changed;
    } catch {
      return false;
    } finally {
      configSyncInFlight = false;
    }
  }

  function startWorkspaceConfigLiveSync() {
    if (configSyncTimer) return;
    configSyncTimer = setInterval(() => {
      if (appAuthenticated && !document.hidden) {
        void checkWorkspaceConfigUpdates();
      }
    }, 5000);
    window.addEventListener('focus', () => {
      if (appAuthenticated) void checkWorkspaceConfigUpdates();
    });
    document.addEventListener('visibilitychange', () => {
      if (appAuthenticated && !document.hidden) void checkWorkspaceConfigUpdates();
    });
    window.addEventListener('storage', (event) => {
      if (event.key === UI_PREFS_KEY && event.newValue) {
        try {
          applyWorkspaceConfig(JSON.parse(event.newValue), { persistLocal: false });
        } catch {
          // ignore invalid cross-tab storage payload
        }
      }
    });
  }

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
    const btn = $('footerAppointmentBtn');
    if (!summary) return;
    const selected = DATA.appointmentLocations.find(([code]) => code === $('appointmentLocation')?.value);
    const locationName = selected ? selected[1].split(' / ')[0] : 'Choose location';
    const date = $('appointmentDateBs')?.value?.trim();
    const slot = $('appointmentTimeSlot')?.value?.trim();
    const text = date
      ? (slot && slot !== 'Contact Nearest DAO/AAO' ? `${locationName} · ${date} · ${slot}` : `${locationName} · ${date}`)
      : `${locationName} · Choose date`;
    summary.textContent = text;
    if (btn) btn.title = selected ? `${selected[1]}${date ? ` (${date} BS)` : ''}${slot ? ` · ${slot}` : ''}` : 'Choose location & date';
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

  function setFormMode(mode) {
    formMode = mode === 'sifarish' ? 'sifarish' : 'standard';
    const isSifarish = formMode === 'sifarish';
    const optionalFields = ['ccType', 'ccNumberLoc', 'ccIssuingDistrict', 'ccIssuingDateLoc'];
    optionalFields.forEach((id) => {
      const field = $(id);
      if (!field) return;
      field.required = !isSifarish;
      field.classList.toggle('validation', !isSifarish);
      const requiredMark = field.closest('.field-group')?.querySelector('.req');
      if (requiredMark) requiredMark.classList.toggle('hidden', isSifarish);
    });
    if ($('sifarishCitizenshipNote')) {
      $('sifarishCitizenshipNote').classList.toggle('hidden', !isSifarish);
    }
    if ($('navReferenceWrap')) {
      $('navReferenceWrap').classList.toggle('hidden', isSifarish || !formStarted || currentWorkspaceTab !== 'form');
    }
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

  function normalizeActionButtons(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const recSrc = src.records && typeof src.records === 'object' ? src.records : {};
    const pvSrc = src.prevoterlist && typeof src.prevoterlist === 'object' ? src.prevoterlist : {};
    const records = {};
    RECORD_ACTION_BUTTONS.forEach(({ key }) => {
      records[key] = recSrc[key] === undefined ? DEFAULT_ACTION_BUTTONS.records[key] : Boolean(recSrc[key]);
    });
    const prevoterlist = {};
    PREVOTER_ACTION_BUTTONS.forEach(({ key }) => {
      prevoterlist[key] = pvSrc[key] === undefined ? DEFAULT_ACTION_BUTTONS.prevoterlist[key] : Boolean(pvSrc[key]);
    });
    return { records, prevoterlist };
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
    requireText = '',
    requirePassword = false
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
    appDialogRequiresPassword = Boolean(requirePassword);
    const verification = $('appDialogVerification');
    const verificationInput = $('appDialogVerificationInput');
    const passwordToggle = $('appDialogPasswordToggle');
    const hasVerification = Boolean(appDialogRequiredText || appDialogRequiresPassword);
    if (verification && verificationInput) {
      verification.classList.toggle('hidden', !hasVerification);
      verificationInput.value = '';
      verificationInput.type = appDialogRequiresPassword ? 'password' : 'text';
      verificationInput.autocomplete = appDialogRequiresPassword ? 'current-password' : 'off';
      verificationInput.placeholder = appDialogRequiresPassword ? 'Workspace password' : appDialogRequiredText;
      verificationInput.setAttribute(
        'aria-label',
        appDialogRequiresPassword ? 'Workspace password' : 'Type DELETE to confirm'
      );
      $('appDialogVerificationLabel').textContent = appDialogRequiresPassword
        ? 'Enter your workspace password to confirm'
        : 'Type DELETE to confirm';
      if (passwordToggle) {
        passwordToggle.classList.toggle('hidden', !appDialogRequiresPassword);
        passwordToggle.classList.remove('is-visible');
        passwordToggle.setAttribute('aria-label', 'Show password');
        passwordToggle.setAttribute('aria-pressed', 'false');
      }
      confirmButton.disabled = hasVerification;
      if (hasVerification) {
        verificationInput.oninput = () => {
          if (appDialogRequiresPassword) {
            confirmButton.disabled = verificationInput.value.length === 0;
          } else {
            const cursor = verificationInput.selectionStart;
            verificationInput.value = verificationInput.value.toUpperCase();
            verificationInput.setSelectionRange(cursor, cursor);
            confirmButton.disabled = verificationInput.value !== appDialogRequiredText;
          }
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
      (hasVerification ? verificationInput : confirmButton).focus();
    });
  }

  function closeAppDialog(confirmed) {
    if (confirmed && appDialogRequiredText && $('appDialogVerificationInput').value !== appDialogRequiredText) {
      return;
    }
    if (confirmed && appDialogRequiresPassword && !$('appDialogVerificationInput').value) return;
    $('appDialog').classList.add('hidden');
    appDialogRequiredText = '';
    const password = appDialogRequiresPassword ? $('appDialogVerificationInput').value : '';
    appDialogRequiresPassword = false;
    $('appDialogVerificationInput').value = '';
    $('appDialogVerificationInput').type = 'text';
    $('appDialogPasswordToggle').classList.add('hidden');
    $('appDialogPasswordToggle').classList.remove('is-visible');
    $('appDialogPasswordToggle').setAttribute('aria-label', 'Show password');
    $('appDialogPasswordToggle').setAttribute('aria-pressed', 'false');
    $('appDialogPasswordToggle').title = 'Show password';
    $('appDialogVerificationInput').autocomplete = 'off';
    const resolve = appDialogResolve;
    appDialogResolve = null;
    if (resolve) resolve(confirmed && password ? password : confirmed);
  }

  function confirmDeleteWithPassword(dialogOptions) {
    return showAppDialog({ ...dialogOptions, requirePassword: true });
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
    selectEl._searchInput.placeholder = selectEl.closest('#regForm') ? '' : `${basePlaceholder} (type to search)`;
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

    if (badge) {
      if (isMarried) {
        badge.textContent = 'Required';
        badge.className = 'badge-required';
      } else {
        badge.textContent = 'Optional';
        badge.className = 'badge-optional';
      }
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

  const UNDER_16_ERROR_MSG = 'Applicant must be at least 16 years old.';
  const UNDER_16_CC_ISSUE_MSG = 'Citizenship issue date (Jari Miti) must be at least 16 years after Date of Birth.';

  function getCompletedYearsBetweenYmd(startYmd, endYmd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startYmd) || !/^\d{4}-\d{2}-\d{2}$/.test(endYmd)) return null;
    const [sy, sm, sd] = startYmd.split('-').map(Number);
    const [ey, em, ed] = endYmd.split('-').map(Number);
    let years = ey - sy;
    if (em < sm || (em === sm && ed < sd)) years -= 1;
    return years;
  }

  function getEffectiveApplicantBsDob() {
    const bsClean = $('dobLoc') ? NU.toAsciiDigits($('dobLoc').value.trim()) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(bsClean) && NU.bsToAd(bsClean)) return bsClean;
    const adVal = $('dob') ? $('dob').value.trim() : '';
    if (isValidAdDate(adVal)) {
      const converted = NU.adToBs(adVal);
      if (converted) return converted;
    }
    return '';
  }

  function getCitizenshipIssueBsDate() {
    const issueClean = $('ccIssuingDateLoc') ? NU.toAsciiDigits($('ccIssuingDateLoc').value.trim()) : '';
    return (/^\d{4}-\d{2}-\d{2}$/.test(issueClean) && NU.bsToAd(issueClean)) ? issueClean : '';
  }

  function updateCitizenshipIssueAgeValidation({ announce = false } = {}) {
    const issueEl = $('ccIssuingDateLoc');
    if (!issueEl) return true;
    const dobBs = getEffectiveApplicantBsDob();
    const issueBs = getCitizenshipIssueBsDate();
    const diffYears = (dobBs && issueBs) ? getCompletedYearsBetweenYmd(dobBs, issueBs) : null;
    if (diffYears !== null && diffYears < 16) {
      setFieldError(issueEl, UNDER_16_CC_ISSUE_MSG);
      if (announce) showToast(UNDER_16_CC_ISSUE_MSG);
      return false;
    }
    const err = issueEl.closest('.field-group')?.querySelector('.field-error');
    if (err?.textContent === UNDER_16_CC_ISSUE_MSG) {
      clearFieldError(issueEl);
    }
    const banner = $('validationBanner');
    const bannerText = $('validationBannerText');
    if (banner && bannerText && bannerText.textContent === UNDER_16_CC_ISSUE_MSG) {
      banner.classList.add('hidden');
    }
    return true;
  }

  function getEffectiveApplicantAdDob() {
    const adVal = $('dob') ? $('dob').value.trim() : '';
    const bsClean = $('dobLoc') ? NU.toAsciiDigits($('dobLoc').value.trim()) : '';
    const convertedFromBs = /^\d{4}-\d{2}-\d{2}$/.test(bsClean) ? NU.bsToAd(bsClean) : '';
    if (convertedFromBs) return convertedFromBs;
    return isValidAdDate(adVal) ? adVal : '';
  }

  function updateApplicantAgeValidation(adDate = '') {
    const dobBs = $('dobLoc');
    const dobAd = $('dob');
    const resolvedAd = isValidAdDate(adDate) ? adDate : getEffectiveApplicantAdDob();
    const age = resolvedAd ? getAgeFromAdDate(resolvedAd) : null;
    let valid = true;
    if (age !== null && age < 16) {
      if (dobBs) setFieldError(dobBs, UNDER_16_ERROR_MSG);
      if (dobAd) setFieldError(dobAd, UNDER_16_ERROR_MSG);
      valid = false;
    } else {
      [dobBs, dobAd].forEach((el) => {
        if (!el) return;
        const error = el.closest('.field-group')?.querySelector('.field-error');
        if (error?.textContent === UNDER_16_ERROR_MSG) {
          clearFieldError(el);
        }
      });
      const banner = $('validationBanner');
      const bannerText = $('validationBannerText');
      if (banner && bannerText && bannerText.textContent.includes('16 years old')) {
        banner.classList.add('hidden');
      }
    }
    const issueValid = updateCitizenshipIssueAgeValidation();
    return valid && issueValid;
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

    const ccIssueBs = $('ccIssuingDateLoc');
    if (ccIssueBs) {
      const validateIssueLive = () => {
        const clean = NU.toAsciiDigits(ccIssueBs.value.trim());
        if (clean.length < 10) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !NU.bsToAd(clean)) {
          setFieldError(ccIssueBs, 'Enter a valid BS date in YYYY-MM-DD format.');
          return;
        }
        updateCitizenshipIssueAgeValidation({ announce: true });
      };
      ccIssueBs.addEventListener('input', (e) => {
        if (!e.isComposing) validateIssueLive();
      });
      ccIssueBs.addEventListener('blur', validateIssueLive);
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

    function setSlotsMetaMessage(msg) {
      if ($('slotsMeta')) $('slotsMeta').textContent = msg;
      if ($('popupSlotsMeta')) $('popupSlotsMeta').textContent = msg;
    }

    function renderSlotsMessageRow(html) {
      if (tbody) tbody.innerHTML = html;
      if ($('popupSlotsTableBody')) $('popupSlotsTableBody').innerHTML = html;
    }

    function applySelectedSlot(slotTime, locText, dateVal, bsDateNp, focusSubmitBtn = false) {
      $('appointmentTimeSlot').value = slotTime;
      $('selectedSlotLabel').textContent = `${locText.split(' / ')[0]} — ${dateVal}${bsDateNp ? ` (${bsDateNp} BS)` : ''} · ${slotTime}`;
      $('selectedSlotSummary').classList.remove('hidden');
      $('validationBanner').classList.add('hidden');
      updateFooterAppointmentSummary();
      showToast(`Selected ${slotTime}${bsDateNp ? ` (${bsDateNp} BS)` : ''}`);
      if (focusSubmitBtn && $('submitBtn')) {
        setTimeout(() => {
          $('submitBtn').focus();
        }, 40);
      }
    }

    function syncSelectedRowStyles(containers, selectedTime) {
      containers.forEach((container) => {
        if (!container) return;
        container.querySelectorAll('tr').forEach((r) => {
          const isMatch = r.dataset.slotTime === selectedTime;
          r.classList.toggle('selected-row', isMatch);
          const b = r.querySelector('.select-slot-btn');
          if (b && !b.disabled) {
            b.textContent = isMatch ? 'Selected ✓' : 'Select Slot';
            b.className = `${isMatch ? 'btn-success' : 'btn-primary'} btn-sm select-slot-btn`;
          }
        });
      });
    }

    function renderSlotsTable(slots, locText, dateVal, bsDateNp, autoSelectFirst = false) {
      const popupTbody = $('popupSlotsTableBody');
      tbody.innerHTML = '';
      if (popupTbody) popupTbody.innerHTML = '';
      let autoSelected = false;
      let chosenSlotTime = $('appointmentTimeSlot').value;

      const buildRow = (slot, idx, isSelected) => {
        const tr = document.createElement('tr');
        tr.dataset.slotTime = slot.time;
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
          syncSelectedRowStyles([tbody, popupTbody], slot.time);
          const inPopup = Boolean($('appointmentPickerModal') && !$('appointmentPickerModal').classList.contains('hidden'));
          applySelectedSlot(slot.time, locText, dateVal, bsDateNp, !inPopup);
          if (previewMode) buildPreview();
        });
        return tr;
      };

      slots.forEach((slot, idx) => {
        const shouldAutoSelect = autoSelectFirst && !autoSelected && slot.quota > 0;
        const isSelected = shouldAutoSelect || (!autoSelectFirst && chosenSlotTime === slot.time);
        if (shouldAutoSelect) {
          autoSelected = true;
          chosenSlotTime = slot.time;
        }

        tbody.appendChild(buildRow(slot, idx, isSelected));
        if (popupTbody) popupTbody.appendChild(buildRow(slot, idx, isSelected));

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
      syncSelectedRowStyles([tbody, $('popupSlotsTableBody')], '');
      updateFooterAppointmentSummary();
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
      const popupSearchBtn = $('popupSearchSlotsBtn');
      const autoBtn = $('popupAutoSearchSlotsBtn');
      const prevBtnHtml = searchBtn.innerHTML;
      const prevPopupBtnHtml = popupSearchBtn ? popupSearchBtn.innerHTML : '';
      const prevAutoBtnHtml = autoBtn ? autoBtn.innerHTML : '';
      searchBtn.disabled = true;
      searchBtn.textContent = autoAdvance ? 'Auto Searching...' : 'Checking Slots...';
      if (popupSearchBtn) {
        popupSearchBtn.disabled = true;
        if (!autoAdvance) popupSearchBtn.textContent = 'Searching...';
      }
      if (autoBtn) {
        autoBtn.disabled = true;
        if (autoAdvance) autoBtn.textContent = 'Scanning Dates...';
      }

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
          setSlotsMetaMessage(`${locText.split(' / ')[0]} · Checking ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}...`);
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
              setSlotsMetaMessage(`${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`);
              renderSlotsMessageRow(`
                <tr>
                  <td colspan="4" style="text-align:center; padding:16px; color:#b45309;">
                    ${escapeHtml(bsDateNp || cursorDate)} is a Public Holiday (${escapeHtml(data.holidayReason || 'Holiday')}). No slots available.
                  </td>
                </tr>`);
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
            setSlotsMetaMessage(`${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`);
            if ($('appointmentDateBsHint')) {
              $('appointmentDateBsHint').textContent = `${bsDateNp ? `BS ${bsDateNp}` : cursorDate}${lastEarliestDate ? ` · Earliest BS: ${lastEarliestDate}` : ''}`;
            }
            renderSlotsTable(slots, locText, cursorDate, bsDateNp, true);
            return;
          }

          if (!autoAdvance) {
            setSlotsMetaMessage(`${locText.split(' / ')[0]} · ${cursorDate}${bsDateNp ? ` (BS ${bsDateNp})` : ''}`);
            renderSlotsMessageRow(`
              <tr>
                <td colspan="4" style="text-align:center; padding:16px; color:#64748b;">
                  No slots with capacity on ${bsDateNp || cursorDate}.${lastEarliestDate ? ` Earliest available BS date: <strong>${escapeHtml(lastEarliestDate)}</strong>` : ''}
                </td>
              </tr>`);
            slotsPanel.classList.remove('hidden');
            return;
          }

          cursorDate = getNextWorkingYmd(cursorDate);
        }

        // Scanned all days without finding any open slot
        renderSlotsMessageRow(`
          <tr>
            <td colspan="4" style="text-align:center; padding:16px; color:#64748b;">
              No open slots found over the next ${maxDaysToScan} working days.${lastEarliestDate ? ` Portal earliest available BS: <strong>${escapeHtml(lastEarliestDate)}</strong>` : ''}
            </td>
          </tr>`);
        slotsPanel.classList.remove('hidden');
      } catch (err) {
        if (mySearchId === activeSlotSearchId) {
          showToast(`Network error while checking slots: ${err.message}`);
        }
      } finally {
        if (mySearchId === activeSlotSearchId) {
          searchBtn.disabled = false;
          searchBtn.innerHTML = prevBtnHtml;
          if (popupSearchBtn) {
            popupSearchBtn.disabled = false;
            popupSearchBtn.innerHTML = prevPopupBtnHtml;
          }
          if (autoBtn) {
            autoBtn.disabled = false;
            autoBtn.innerHTML = prevAutoBtnHtml;
          }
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
    const tab = previewMode && stepIdx === 4 ? $('preview') : tabs[stepIdx];
    const banner = $('validationBanner');
    banner.classList.add('hidden');
    if (!tab) return true;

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

      if (el.id === 'mobilePhone' && val && NU.toAsciiDigits(val).replace(/\D/g, '').length !== 10) {
        setFieldError(el, 'Mobile number should be 10 digits.');
        if (!firstInvalid) firstInvalid = el;
      }

    });

    let ageBlocked = false;
    let ccIssueAgeBlocked = false;
    if (stepIdx === 0) {
      const effectiveDob = getEffectiveApplicantAdDob();
      const applicantAge = effectiveDob ? getAgeFromAdDate(effectiveDob) : null;
      if (applicantAge !== null && applicantAge < 16) {
        setFieldError($('dobLoc'), UNDER_16_ERROR_MSG);
        setFieldError($('dob'), UNDER_16_ERROR_MSG);
        firstInvalid = firstInvalid || $('dobLoc');
        ageBlocked = true;
      }
      if (!updateCitizenshipIssueAgeValidation({ announce: false })) {
        firstInvalid = firstInvalid || $('ccIssuingDateLoc');
        ccIssueAgeBlocked = true;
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
      const alertMsg = ccIssueAgeBlocked
        ? UNDER_16_CC_ISSUE_MSG
        : ageBlocked
          ? 'Applicants must be at least 16 years old to continue.'
          : 'Please complete all highlighted mandatory fields before continuing.';
      $('validationBannerText').textContent = alertMsg;
      if (ccIssueAgeBlocked || ageBlocked) {
        showToast(alertMsg);
      }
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

  function renderPreviewCard(title, stepIndex, rows, extraClass = '') {
    const itemsHtml = rows
      .filter(([, val]) => val !== undefined)
      .map(([label, val, sub]) => {
        const display = val ? escapeHtml(val) : '—';
        const cls = val ? 'preview-value' : 'preview-value empty';
        const subHtml = sub ? `<span class="preview-subvalue">${escapeHtml(sub)}</span>` : '';
        return `
          <div class="preview-item">
            <span class="preview-label">${escapeHtml(label)}</span>
            <div class="preview-val-col">
              <span class="${cls}">${display}</span>
              ${subHtml}
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="preview-card${extraClass ? ` ${extraClass}` : ''}">
        <div class="preview-card-head">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="btn-chip preview-edit-btn" data-jump-step="${stepIndex}">Edit</button>
        </div>
        <div class="preview-rows">${itemsHtml}</div>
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

  function splitOptionPair(id) {
    const text = getLabelText(id);
    if (!text) return { en: '', np: '' };
    const parts = text.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length <= 1) return { en: text, np: '' };
    return { en: parts[0], np: parts[parts.length - 1] };
  }

  function getNepaliOptionText(id) {
    const { en, np } = splitOptionPair(id);
    return np || en;
  }

  function getEnglishOptionText(id) {
    const { en } = splitOptionPair(id);
    return en;
  }

  function formatPreviewAddress(prefix) {
    const state = getEnglishOptionText(`${prefix}State`);
    const district = getEnglishOptionText(`${prefix}District`);
    const mun = getEnglishOptionText(`${prefix}RurMun`);
    const ward = getLabelText(`${prefix}WardLoc`);
    const village = getLabelText(`${prefix}VillageTol`);
    const villageLoc = getLabelText(`${prefix}VillageTolLoc`);

    const regionPart = [state, district, mun].filter(Boolean).join(' - ');
    const fullLine = [regionPart, ward ? `Ward ${ward}` : '', village].filter(Boolean).join(', ');
    const subLine = [ward ? `वडा ${ward}` : '', villageLoc].filter(Boolean).join(', ');
    return { fullLine, subLine };
  }

  function buildPreview() {
    const container = $('previewContent');
    const fullNameEn = getLabelText('applicantFullName') ||
      [getLabelText('firstName'), getLabelText('middleName'), getLabelText('lastName')].filter(Boolean).join(' ');
    const fullNameNp = getLabelText('applicantFullNameLoc') ||
      [getLabelText('firstNameLoc'), getLabelText('middleNameLoc'), getLabelText('lastNameLoc')].filter(Boolean).join(' ');
    const reqNo = getLabelText('requestNumber');
    const apLoc = getEnglishOptionText('appointmentLocation');
    const apDateAd = getLabelText('appointmentDate');
    const apDateBs = getLabelText('appointmentDateBs');
    const apSlot = getLabelText('appointmentTimeSlot');

    const heroHtml = `
      <div class="preview-hero-banner">
        <div class="preview-hero-cell">
          <span class="preview-hero-label">Applicant</span>
          <strong class="preview-hero-value">${escapeHtml(fullNameEn || '—')}</strong>
          ${fullNameNp ? `<span class="preview-hero-sub">${escapeHtml(fullNameNp)}</span>` : ''}
        </div>
        <div class="preview-hero-cell">
          <span class="preview-hero-label">${formMode === 'sifarish' ? 'Application Type' : 'Reference Number'}</span>
          <strong class="preview-hero-value preview-hero-mono">${escapeHtml(formMode === 'sifarish' ? 'NID with Sifarish' : reqNo || '—')}</strong>
          <span class="preview-hero-sub">${escapeHtml(formMode === 'sifarish'
            ? 'Sample copy · Not submitted'
            : getLabelText('ccNumberLoc') ? `CC: ${getLabelText('ccNumberLoc')}` : 'Ready for submission')}</span>
        </div>
        <div class="preview-hero-cell preview-hero-appointment">
          <div>
            <span class="preview-hero-label">${formMode === 'sifarish' ? 'Appointment Details' : 'Appointment Slot'}</span>
            <strong class="preview-hero-value">${escapeHtml(apLoc || '—')}</strong>
            <span class="preview-hero-sub">${escapeHtml([apDateBs ? `${apDateBs} BS` : '', apDateAd, apSlot].filter(Boolean).join(' · ') || 'Not selected')}</span>
          </div>
          ${formMode === 'sifarish' ? '' : '<button type="button" class="btn-chip preview-appointment-btn" id="previewChangeApptBtn">Change</button>'}
        </div>
      </div>
    `;

    const birthPlace =
      $('birthDistrictPlace').value === '78'
        ? `Other: ${getLabelText('birthDistrictPlaceOtherInput')}`
        : getEnglishOptionText('birthDistrictPlace');

    const applicantCard = renderPreviewCard('Personal & Citizenship Details', 0, [
      ['Full Name (English)', fullNameEn],
      ['पूरा नाम (नेपाली)', fullNameNp],
      ['Date of Birth', [getLabelText('dobLoc') ? `${getLabelText('dobLoc')} BS` : '', getLabelText('dob') ? `${getLabelText('dob')} AD` : ''].filter(Boolean).join(' / ')],
      ['Birth Place', birthPlace],
      ['Citizenship Type', getNepaliOptionText('ccType')],
      ['Citizenship No.', getLabelText('ccNumberLoc')],
      ['Issuing District & Date', [getEnglishOptionText('ccIssuingDistrict'), getLabelText('ccIssuingDateLoc') ? `${getLabelText('ccIssuingDateLoc')} BS` : ''].filter(Boolean).join(' · ')],
      ['Gender', getEnglishOptionText('gender')],
      ['Marital Status', getEnglishOptionText('maritalStatus')]
    ]);

    const permFormatted = formatPreviewAddress('perm');
    const tempFormatted = formatPreviewAddress('temp');

    const contactRows = [
      ['Mobile No.', getLabelText('mobilePhone')],
      ['Permanent Address', permFormatted.fullLine, permFormatted.subLine]
    ];
    if (tempFormatted.fullLine) {
      contactRows.push(['Temporary Address', tempFormatted.fullLine, tempFormatted.subLine]);
    }
    const contactCard = renderPreviewCard('Contact & Address Details', 1, contactRows);

    const familyEntries = [];
    if ($('fatherStatus').value !== '2') {
      familyEntries.push([
        'Father',
        getLabelText('fatherFullName') || [getLabelText('fatherFirstName'), getLabelText('fatherMiddleName'), getLabelText('fatherLastName')].filter(Boolean).join(' '),
        getLabelText('fatherFullNameLoc') || [getLabelText('fatherFirstNameLoc'), getLabelText('fatherMiddleNameLoc'), getLabelText('fatherLastNameLoc')].filter(Boolean).join(' '),
        [getLabelText('fatherVillageTolLoc'), getLabelText('fatherWardLoc') ? `Ward ${getLabelText('fatherWardLoc')}` : '', getLabelText('fatherRurMun').split(' / ')[0], getLabelText('fatherDistrict').split(' / ')[0], getLabelText('fatherForeignAddressLoc')].filter(Boolean).join(', ')
      ]);
    }
    familyEntries.push([
      'Mother',
      getLabelText('motherFullName') || [getLabelText('motherFirstName'), getLabelText('motherMiddleName'), getLabelText('motherLastName')].filter(Boolean).join(' '),
      getLabelText('motherFullNameLoc') || [getLabelText('motherFirstNameLoc'), getLabelText('motherMiddleNameLoc'), getLabelText('motherLastNameLoc')].filter(Boolean).join(' '),
      [getLabelText('motherVillageTolLoc'), getLabelText('motherWardLoc') ? `Ward ${getLabelText('motherWardLoc')}` : '', getLabelText('motherRurMun').split(' / ')[0], getLabelText('motherDistrict').split(' / ')[0], getLabelText('motherForeignAddressLoc')].filter(Boolean).join(', ')
    ]);
    familyEntries.push([
      'GrandFather',
      getLabelText('grandFatherFullName') || [getLabelText('grandFatherFirstName'), getLabelText('grandFatherMiddleName'), getLabelText('grandFatherLastName')].filter(Boolean).join(' '),
      getLabelText('grandFatherFullNameLoc') || [getLabelText('grandFatherFirstNameLoc'), getLabelText('grandFatherMiddleNameLoc'), getLabelText('grandFatherLastNameLoc')].filter(Boolean).join(' '),
      ''
    ]);
    familyEntries.push([
      'GrandMother',
      getLabelText('grandMotherFullName') || [getLabelText('grandMotherFirstName'), getLabelText('grandMotherMiddleName'), getLabelText('grandMotherLastName')].filter(Boolean).join(' '),
      getLabelText('grandMotherFullNameLoc') || [getLabelText('grandMotherFirstNameLoc'), getLabelText('grandMotherMiddleNameLoc'), getLabelText('grandMotherLastNameLoc')].filter(Boolean).join(' '),
      ''
    ]);
    if (!$('spouseCard').classList.contains('hidden') && (getLabelText('spouseFullName') || getLabelText('spouseFullNameLoc') || getLabelText('spouseFirstName'))) {
      familyEntries.push([
        'Spouse',
        getLabelText('spouseFullName') || [getLabelText('spouseFirstName'), getLabelText('spouseMiddleName'), getLabelText('spouseLastName')].filter(Boolean).join(' '),
        getLabelText('spouseFullNameLoc') || [getLabelText('spouseFirstNameLoc'), getLabelText('spouseMiddleNameLoc'), getLabelText('spouseLastNameLoc')].filter(Boolean).join(' '),
        getLabelText('spouseCCNumberLoc') ? `CC: ${getLabelText('spouseCCNumberLoc')}` : ''
      ]);
    }
    if ($('enableGuardianToggle').checked) {
      familyEntries.push([
        'Guardian',
        getLabelText('guardianFullName') || [getLabelText('guardianFirstName'), getLabelText('guardianMiddleName'), getLabelText('guardianLastName')].filter(Boolean).join(' '),
        getLabelText('guardianFullNameLoc') || [getLabelText('guardianFirstNameLoc'), getLabelText('guardianMiddleNameLoc'), getLabelText('guardianLastNameLoc')].filter(Boolean).join(' '),
        [getLabelText('guardianCCNumberLoc') ? `CC: ${getLabelText('guardianCCNumberLoc')}` : '', getLabelText('guardianNinLoc') ? `NIN: ${getLabelText('guardianNinLoc')}` : '', getLabelText('guardianDistrict').split(' / ')[0]].filter(Boolean).join(' · ')
      ]);
    }

    const familyTableRows = familyEntries.map(([rel, en, np, extra]) => `
      <tr>
        <th>${escapeHtml(rel)}</th>
        <td>
          <div class="preview-family-name-en">${escapeHtml(en || '—')}</div>
          ${np ? `<div class="preview-family-name-np">${escapeHtml(np)}</div>` : ''}
        </td>
        <td class="preview-family-extra">${escapeHtml(extra || '—')}</td>
      </tr>
    `).join('');

    const familyCard = `
      <div class="preview-card preview-family-card">
        <div class="preview-card-head">
          <h3>Family Details</h3>
          <button type="button" class="btn-chip preview-edit-btn" data-jump-step="2">Edit</button>
        </div>
        <div class="preview-family-table-wrap">
          <table class="preview-family-table">
            <thead>
              <tr>
                <th>Relation</th>
                <th>Full Name (EN / नेपाली)</th>
                <th>Details / Address</th>
              </tr>
            </thead>
            <tbody>${familyTableRows}</tbody>
          </table>
        </div>
      </div>
    `;

    container.innerHTML = `
      ${heroHtml}
      <div class="preview-board-grid">
        <div class="preview-col-left">
          ${applicantCard}
          ${contactCard}
        </div>
        <div class="preview-col-right">
          ${familyCard}
        </div>
      </div>
    `;
    container.querySelectorAll('.preview-edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        goToStep(Number(btn.dataset.jumpStep));
      });
    });
    const apptBtn = $('previewChangeApptBtn');
    if (apptBtn && $('footerAppointmentBtn')) {
      apptBtn.addEventListener('click', () => $('footerAppointmentBtn').click());
    }
  }

  async function printSifarishSample(formDataOverride = null) {
    const form = $('regForm');
    const formData = formDataOverride && typeof formDataOverride === 'object'
      ? formDataOverride
      : snapshotCurrentFormValues();
    const hasFormDataOverride = Boolean(formDataOverride && typeof formDataOverride === 'object');
    const controlValue = (control) => {
      const value = hasFormDataOverride
        ? Object.prototype.hasOwnProperty.call(formData, control.id) ? formData[control.id] : ''
        : control.value;
      return value == null ? '' : String(value).trim();
    };
    const controlChecked = (control) => hasFormDataOverride
      ? Boolean(formData[control.id])
      : control.checked;
    const selectLabel = (control) => {
      const value = controlValue(control);
      if (!value) return '';
      const option = Array.from(control.options).find((item) => item.value === value);
      return option ? option.textContent.trim() : value;
    };
    const qrDetails = {};
    Array.from(form.elements).forEach((control) => {
      if (
        !control.id ||
        !['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName) ||
        UI_ONLY_FORM_FIELD_IDS.has(control.id) ||
        control.type === 'hidden' ||
        ['button', 'submit', 'reset', 'image'].includes(control.type) ||
        control.classList.contains('native-date-proxy') ||
        control.classList.contains('search-select-input') ||
        control.closest('.name-parts-storage') ||
        /^appointment/i.test(control.id) ||
        /signature/i.test(control.id) ||
        control.id === 'declarationCheck'
      ) return;
      if (control.type === 'checkbox') {
        if (controlChecked(control)) qrDetails[control.id] = true;
      } else if (control.type === 'radio') {
        if (controlChecked(control)) qrDetails[control.name || control.id] = controlValue(control);
      } else if (control.tagName === 'SELECT') {
        const label = selectLabel(control);
        if (label) qrDetails[control.id] = label;
      } else if (controlValue(control)) {
        qrDetails[control.id] = controlValue(control);
      }
    });

    const qrText = JSON.stringify({ form: 'NID - FORM DRAFT', details: qrDetails });
    try {
      const response = await fetch('/api/form/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: qrText })
      });
      const qrResult = await response.json();
      if (!response.ok || !qrResult.ok || !qrResult.svg) {
        throw new Error(qrResult.error || 'Could not create the sample QR code.');
      }

      const fieldValue = (id) => {
        const control = $(id);
        if (!control) return '';
        if (control.tagName === 'SELECT') return selectLabel(control);
        return controlValue(control);
      };
      const nonEmptyRows = (tab) => {
        const rows = [];
        tab.querySelectorAll('.field-group').forEach((group) => {
          const label = group.querySelector('label');
          const labelClone = label ? label.cloneNode(true) : null;
          labelClone?.querySelectorAll('.req, .date-picker-btn').forEach((el) => el.remove());
          const labelText = labelClone ? labelClone.textContent.replace(/\s+/g, ' ').trim() : '';
          group.querySelectorAll(
            'input:not([type="hidden"]):not(.search-select-input):not(.native-date-proxy), select, textarea'
          ).forEach((control) => {
            if (
              !control.id ||
              UI_ONLY_FORM_FIELD_IDS.has(control.id) ||
              /^appointment/i.test(control.id) ||
              /signature/i.test(control.id) ||
              control.closest('.name-parts-storage') ||
              ((control.type === 'checkbox' || control.type === 'radio') && !controlChecked(control))
            ) return;
            const value = control.type === 'checkbox'
              ? 'Yes'
              : control.tagName === 'SELECT'
                ? selectLabel(control)
                : controlValue(control);
            if (value) rows.push([labelText || control.name || control.id, value, control.id]);
          });
        });
        return rows;
      };
      const familyNames = [
        ['Father', 'fatherFullName', 'fatherFullNameLoc'],
        ['Mother', 'motherFullName', 'motherFullNameLoc'],
        ['Grandfather', 'grandFatherFullName', 'grandFatherFullNameLoc'],
        ['Grandmother', 'grandMotherFullName', 'grandMotherFullNameLoc'],
        ['Spouse', 'spouseFullName', 'spouseFullNameLoc'],
        ['Guardian', 'guardianFullName', 'guardianFullNameLoc']
      ];
      const familyNameIds = new Set(familyNames.flatMap(([, enId, npId]) => [enId, npId]));
      const sections = Array.from(form.querySelectorAll('.tab[data-step-index]')).map((tab) => {
        const stepIndex = Number(tab.dataset.stepIndex);
        const title = stepNavs[stepIndex]?.querySelector('.step-title')?.textContent || `Step ${stepIndex + 1}`;
        if (stepIndex === 3) return '';
        const rows = nonEmptyRows(tab).filter(([, , id]) => stepIndex !== 2 || !familyNameIds.has(id));

        if (stepIndex === 2) {
          const familyTable = familyNames.map(([relation, enId, npId]) => {
            const english = fieldValue(enId);
            const nepali = fieldValue(npId);
            return english || nepali
              ? `<tr><th>${escapeHtml(relation)}</th><td>${escapeHtml(english || '—')}</td><td>${escapeHtml(nepali || '—')}</td></tr>`
              : '';
          }).filter(Boolean).join('');
          const extraTable = rows.map(([label, value]) =>
            `<tr><th>${escapeHtml(label)}</th><td colspan="2">${escapeHtml(value)}</td></tr>`
          ).join('');
          return familyTable || extraTable
            ? `<section><h2>${escapeHtml(title)}</h2><table class="family"><thead><tr><th>Relation</th><th>Name (English)</th><th>नाम (नेपाली)</th></tr></thead><tbody>${familyTable}${extraTable}</tbody></table></section>`
            : '';
        }

        return rows.length
          ? `<section><h2>${escapeHtml(title)}</h2><table><tbody>${rows.map(([label, value]) =>
            `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
          ).join('')}</tbody></table></section>`
          : '';
      }).filter(Boolean).join('');

      const html = `<!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>NID - FORM DRAFT</title>
          <style>
            *{box-sizing:border-box}
            @page{size:A4 portrait;margin:7mm}
            body{font:9pt/1.3 Arial,sans-serif;color:#172033;margin:0;max-width:196mm}
            header{display:flex;justify-content:space-between;align-items:center;gap:6mm;border-bottom:2px solid #0f766e;padding:0 0 3mm;margin-bottom:4mm}
            .title-kicker{font-size:7.5pt;font-weight:700;letter-spacing:.12em;color:#64748b;margin-bottom:1mm}
            h1{font-size:16pt;letter-spacing:.035em;color:#0f3f46;margin:0}
            .qr-box{display:flex;align-items:center;justify-content:center}
            .qr-box svg{width:28mm;height:28mm;padding:1mm;border:1px solid #dbe5e8;border-radius:2mm;background:#fff}
            .sections{display:flex;flex-direction:column;gap:2.5mm}
            section{break-inside:avoid;margin:0;border:1px solid #dbe5e8;border-radius:2mm;overflow:hidden;background:#fff}
            h2{font-size:10pt;line-height:1.2;color:#0f766e;background:#f0fdfa;margin:0;padding:1.6mm 2mm;border-bottom:1px solid #dbe5e8}
            table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:8.7pt;line-height:1.3}
            th,td{text-align:left;vertical-align:top;padding:1.15mm 1.8mm;border-bottom:.35px solid #e6edf0;overflow-wrap:anywhere}
            th{width:32%;font-weight:600;color:#475569;background:#fbfdfe}
            .family th:first-child{width:18%}.family th:nth-child(2){width:41%}.family th:nth-child(3){width:41%}
            @media screen{body{margin:10mm auto;min-height:283mm;padding:7mm;box-shadow:0 0 4mm #94a3b8}}
            @media print{body{padding-inline:4mm}}
          </style>
        </head>
        <body>
          <header><div><div class="title-kicker">NATIONAL ID / SIFARISH DRAFT</div><h1>NID - FORM DRAFT</h1></div><div class="qr-box">${qrResult.svg}</div></header>
          <main class="sections">${sections || '<p>No form details have been entered yet.</p>'}</main>
          <script>window.addEventListener('load',()=>{const scale=Math.min(1,(283*96/25.4)/document.body.scrollHeight);if(scale<1)document.body.style.zoom=String(scale);});</script>
        </body>
        </html>`;
      printReceiptDirectly(html, { returnToDashboard: false, fallbackToNewWindow: false });
    } catch (error) {
      showToast(error.message || 'Could not prepare the print sample.');
    }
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

    $('prevBtn').style.visibility = '';
    $('prevBtn').classList.toggle('hidden', currentStep === 0);
    $('nextBtn').classList.toggle('hidden', currentStep === tabs.length - 1);
    $('submitBtn').classList.toggle('hidden', formMode === 'sifarish' || currentStep !== tabs.length - 1);
    $('printSifarishBtn').classList.toggle('hidden', formMode !== 'sifarish' || currentStep !== tabs.length - 1);
    $('nextBtn').querySelector('span').textContent = currentStep === 2
      ? (formMode === 'sifarish' ? 'Review & Print' : 'Review & Submit')
      : 'Continue';
    $('validationBanner').classList.add('hidden');

    const behavior = uiPrefs.smoothStepScroll ? 'smooth' : 'auto';
    if ($('regForm') && $('regForm').scrollTo) {
      $('regForm').scrollTo({ top: 0, behavior });
    }
    programmaticStepTarget = null;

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

    if (formMode !== 'sifarish') {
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
    }

    buildPreview();
    previewMode = true;
    currentStep = 4;
    maxVisitedStep = Math.max(maxVisitedStep, 3);
    tabs.forEach((t) => t.classList.toggle('active', t.id === 'preview'));
    $('regForm').classList.add('is-preview-mode');
    $('preview').hidden = false;
    $('preview').classList.add('active');
    $('prevBtn').style.visibility = '';
    $('prevBtn').classList.remove('hidden');
    $('nextBtn').classList.add('hidden');
    $('submitBtn').classList.toggle('hidden', formMode === 'sifarish');
    $('printSifarishBtn').classList.toggle('hidden', formMode !== 'sifarish');
    $('stepNav3').classList.add('active');
    $('stepNav3').classList.remove('done');
    $('stepNav3').querySelector('.step-badge').textContent = '4';
    stepNavs.slice(0, 3).forEach((nav) => {
      nav.classList.remove('active');
      nav.classList.add('done');
      nav.querySelector('.step-badge').textContent = '✓';
    });
    document.querySelectorAll('.step-connector').forEach((connector) => connector.classList.add('done'));
    if ($('regForm') && $('regForm').scrollTo) {
      $('regForm').scrollTo({
        top: 0,
        behavior: uiPrefs.smoothStepScroll ? 'smooth' : 'auto'
      });
    }
    setTimeout(() => {
      const actionButton = formMode === 'sifarish' ? $('printSifarishBtn') : $('submitBtn');
      actionButton.focus({ preventScroll: true });
    }, 40);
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
        if (!previewMode && target === currentStep) return;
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

    // Separate steps stay isolated (no scroll-spy overriding active step)

    $('submitBtn').addEventListener('click', () => {
      void handleSubmit(false);
    });
    $('printSifarishBtn').addEventListener('click', () => {
      void printSifarishSample();
    });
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
        (formMode === 'sifarish' ? $('printSifarishBtn') : $('submitBtn')).click();
      } else if (currentStep < tabs.length - 1) {
        $('nextBtn').click();
      } else {
        (formMode === 'sifarish' ? $('printSifarishBtn') : $('submitBtn')).click();
      }
    });

    // Also allow Enter on Review screen when focus is outside #regForm inputs
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      if (currentWorkspaceTab !== 'form' || !formStarted || !previewMode) return;
      if (document.querySelector('.modal-backdrop:not(.hidden), .app-login-gate:not(.hidden), .app-dialog-backdrop:not(.hidden)')) return;
      const active = document.activeElement;
      if (active && active.closest && active.closest('#regForm')) return;
      const activeActionId = formMode === 'sifarish' ? 'printSifarishBtn' : 'submitBtn';
      if (active && ['BUTTON', 'A', 'TEXTAREA', 'SELECT', 'INPUT'].includes(active.tagName) && active.id !== activeActionId) return;
      e.preventDefault();
      const actionButton = $(activeActionId);
      if (actionButton && !actionButton.disabled) {
        actionButton.click();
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
      if (!el.name || UI_ONLY_FORM_FIELD_IDS.has(el.id)) return;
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

  let submitInFlight = false;

  function buildClientFallbackReceiptHtml(reqNo, payload = {}) {
    const fullNameEn = getLabelText('applicantFullName') ||
      [payload.firstName, payload.middleName, payload.lastName].filter(Boolean).join(' ');
    const fullNameNp = getLabelText('applicantFullNameLoc') ||
      [payload.firstNameLoc, payload.middleNameLoc, payload.lastNameLoc].filter(Boolean).join(' ');
    const apLoc = getEnglishOptionText('appointmentLocation') || payload.appointmentLocation || '';
    const apDateBs = payload.appointmentDate || getLabelText('appointmentDateBs') || '';
    const apSlot = payload.appointmentTimeSlot || getLabelText('appointmentTimeSlot') || '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NID Pre-Enrollment Receipt - ${escapeHtml(reqNo || '')}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #0f172a; }
    .sheet { max-width: 780px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 10px; padding: 24px; }
    h1 { margin: 0 0 6px; font-size: 20px; color: #0f766e; }
    .sub { margin: 0 0 18px; color: #475569; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th, td { border: 1px solid #e2e8f0; padding: 9px 12px; text-align: left; }
    th { width: 34%; background: #f8fafc; color: #334155; }
  </style>
</head>
<body>
  <div class="sheet">
    <h1>National ID Pre-Enrollment Receipt</h1>
    <p class="sub">Reference Number: <strong>${escapeHtml(reqNo || '—')}</strong></p>
    <table>
      <tr><th>Full Name (English)</th><td>${escapeHtml(fullNameEn || '—')}</td></tr>
      <tr><th>पूरा नाम (नेपाली)</th><td>${escapeHtml(fullNameNp || '—')}</td></tr>
      <tr><th>Citizenship No.</th><td>${escapeHtml(payload.ccNumberLoc || getLabelText('ccNumberLoc') || '—')}</td></tr>
      <tr><th>Date of Birth (BS)</th><td>${escapeHtml(payload.dobLoc || getLabelText('dobLoc') || '—')}</td></tr>
      <tr><th>Appointment Location</th><td>${escapeHtml(apLoc || '—')}</td></tr>
      <tr><th>Appointment Date (BS)</th><td>${escapeHtml(apDateBs || '—')}</td></tr>
      <tr><th>Time Slot</th><td>${escapeHtml(apSlot || '—')}</td></tr>
    </table>
  </div>
</body>
</html>`;
  }

  async function handleSubmit(referenceRetryUsed = false) {
    if (formMode === 'sifarish') {
      showToast('Sifarish forms are prepared for printing only and are not submitted to the NID portal.');
      return;
    }
    if (submitInFlight) return;
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    for (const stepIdx of [0, 1, 2]) {
      if (!previewMode && currentStep !== stepIdx) continue;
      // When already in previewMode, ensure Step 1-3 age & required rules still hold if user went back earlier
      if (stepIdx === 0) {
        const effectiveDob = getEffectiveApplicantAdDob();
        const age = effectiveDob ? getAgeFromAdDate(effectiveDob) : null;
        if (age !== null && age < 16) {
          goToStep(0);
          validateStep(0);
          return;
        }
        if (!updateCitizenshipIssueAgeValidation({ announce: true })) {
          goToStep(0);
          validateStep(0);
          return;
        }
      }
    }

    if (!previewMode && !validateStep(currentStep)) return;
    if (!hasAppointmentSelection()) {
      $('validationBannerText').textContent =
        'Select an appointment slot from the top location control before submitting.';
      $('validationBanner').classList.remove('hidden');
      showToast('Choose an appointment slot before submitting.');
      return;
    }

    const submitBtn = $('submitBtn');
    const prevHtml = submitBtn.innerHTML;
    submitInFlight = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting to Portal...';

    try {
      const payload = collectSubmissionPayload();
      let data;
      let retriedWithNewReference = referenceRetryUsed === true;

      while (true) {
        const resp = await apiFetch('/api/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const rawText = await resp.text();
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch {
          data = {
            ok: false,
            error: `Server returned an unexpected response (HTTP ${resp.status}). Please try again.`
          };
        }

        if (resp.status === 401) {
          submitInFlight = false;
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
            submitInFlight = false;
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

      lastSubmittedPreVoterPayload = {
        requestNumber: reqNo,
        applicantNameEn: getLabelText('applicantFullName') ||
          [payload.firstName, payload.middleName, payload.lastName].filter(Boolean).join(' '),
        applicantNameNp: getLabelText('applicantFullNameLoc') ||
          [payload.firstNameLoc, payload.middleNameLoc, payload.lastNameLoc].filter(Boolean).join(' '),
        dob: payload.dob || getLabelText('dob'),
        dobLoc: payload.dobLoc || getLabelText('dobLoc'),
        mobilePhone: payload.mobilePhone || getLabelText('mobilePhone'),
        citizenshipNo: payload.ccNumberLoc || getLabelText('ccNumberLoc'),
        formData: payload
      };

      lastReceiptHtml = (data.receiptHtml && String(data.receiptHtml).trim())
        ? data.receiptHtml
        : buildClientFallbackReceiptHtml(reqNo, payload);
      lastReceiptFilename = `NID-Receipt-${reqNo || 'enrollment'}.html`;

      let databaseSaved = false;
      try {
        databaseSaved = Boolean(await upsertStudioRecord('submitted', {
          receiptData: data.receiptData || null,
          receiptHtml: lastReceiptHtml
        }));
      } catch {
        databaseSaved = false;
      }
      if (databaseSaved) {
        localStorage.removeItem(STORAGE_KEY);
        editingContext = null;
        persistEditingContext();
        formStarted = false;
      } else {
        showToast('Submitted successfully, but the database did not confirm the record save. Keep this receipt safely.');
      }

      openReceiptPrintModal(lastReceiptHtml, reqNo);
      if (databaseSaved) showToast(`Submitted (${reqNo}). Receipt is ready to print.`);
    } catch (err) {
      showToast(`Submission network error: ${err.message}`);
    } finally {
      submitInFlight = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = prevHtml;
    }
  }

  // ==================== DRAFT SAVE / LOAD ====================
  function saveDraft() {
    if (!formStarted) return Promise.resolve(true);
    const form = $('regForm');
    const data = {};
    Array.from(form.elements).forEach((el) => {
      if (!el.id || UI_ONLY_FORM_FIELD_IDS.has(el.id)) return;
      if (el.type === 'checkbox') {
        data[el.id] = el.checked;
      } else {
        data[el.id] = el.value;
      }
    });
    data._requestNumber = $('requestNumber').value;
    data._formMode = formMode;
    if (formMode === 'sifarish' && sifarishDraftId) data._draftId = sifarishDraftId;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    if (editingContext && editingContext.sourceStatus === 'submitted') {
      showToast('Submitted-record edits are saved when you submit and print; draft saving is disabled.');
      return Promise.resolve(true);
    }

    const saveResult = upsertStudioRecord('draft', { formData: data, explicitSave: true });
    if (!saveResult) {
      showToast('Enter applicant details before saving a draft.');
      return Promise.resolve(false);
    }

    return saveResult.then((saved) => {
      if (formMode === 'sifarish' && data._draftId) {
        sifarishDraftId = data._draftId;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      }
      showToast(
        saved
          ? (formMode === 'sifarish'
            ? 'Sifarish draft saved.'
            : `Saved as Draft (In Progress) · Ref ${$('requestNumber').value}`)
          : 'Draft is stored in this browser, but the database save failed.'
      );
      return saved;
    });
  }

  function applyFormDataObject(data) {
    if (!data || typeof data !== 'object') return;
    setFormMode(data._formMode);
    sifarishDraftId = formMode === 'sifarish' ? String(data._draftId || '') : '';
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
      if (id.startsWith('_') || UI_ONLY_FORM_FIELD_IDS.has(id)) return;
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

  function clearAllFormFields(keepRequestNumber = false, showMessage = true, generateReference = true) {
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
    $('requestNumber').value = preservedReq || (generateReference ? generateRequestNumber() : '');
    updateWorkspaceTopbarSize();
    $('fatherStatus').value = '1';
    $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    syncAppointmentDateFromAd(getDefaultWorkingDate());
    $('appointmentTimeSlot').value = '';
    $('othersLocationNotice').classList.add('hidden');
    $('selectedSlotSummary').classList.add('hidden');
    $('dashboard_show_hide').classList.add('hidden');
    if ($('popupSlotsMeta')) {
      $('popupSlotsMeta').textContent = 'Select location & date and click Search Slots.';
    }
    if ($('popupSlotsTableBody')) {
      $('popupSlotsTableBody').innerHTML = `
        <tr>
          <td colspan="4" style="text-align:center; padding:14px; color:#64748b;">
            Click <strong>Search Slots</strong> to load live biometric slots for the selected date.
          </td>
        </tr>`;
    }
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

  async function triggerAutoOtpOnExpiry(reasonMessage = '', afterVerifyCallback = null, closeFormOnCancel = false) {
    pendingAfterOtpCallback = typeof afterVerifyCallback === 'function' ? afterVerifyCallback : null;
    requireOtpEntryLock = true;
    closeFormOnOtpCancel = closeFormOnCancel;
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
          closeFormOnOtpCancel = false;
          setOtpStatus(data.message || 'Portal session started!', 'success');
          showToast(data.message || 'Portal session verified!');
          const resumeCb = pendingAfterOtpCallback;
          pendingAfterOtpCallback = null;
          setTimeout(() => {
            closeModal('otpModal');
            if (typeof resumeCb === 'function') {
              resumeCb(data.requestNumber || '');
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
    const previous = oldData && typeof oldData === 'object' ? oldData : {};
    const next = newData && typeof newData === 'object' ? newData : {};
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
    const changed = [];
    keys.forEach((key) => {
      if (
        key.startsWith('_') ||
        UI_ONLY_FORM_FIELD_IDS.has(key) ||
        ['action', 'declarationCheck', 'editData', 'requestNumber'].includes(key)
      ) return;
      const field = $(key);
      if (
        field?.closest('.name-parts-storage') ||
        field?.classList.contains('native-date-proxy') ||
        field?.classList.contains('search-select-input')
      ) return;

      const before = previous[key];
      const after = next[key];
      let beforeText;
      let afterText;
      if (field && field.type === 'checkbox') {
        const beforeChecked = before === true || before === 'on';
        const afterChecked = after === true || after === 'on';
        if (beforeChecked === afterChecked && (before !== undefined || !afterChecked)) return;
        beforeText = before === undefined ? '—' : beforeChecked ? 'Yes' : 'No';
        afterText = afterChecked ? 'Yes' : 'No';
      } else {
        const beforeRaw = before == null ? '' : typeof before === 'object' ? JSON.stringify(before) : String(before).trim();
        const afterRaw = after == null ? '' : typeof after === 'object' ? JSON.stringify(after) : String(after).trim();
        if (beforeRaw === afterRaw) return;
        const getDisplayValue = (value) => {
          if (value == null || value === '') return '—';
          if (field?.tagName === 'SELECT') {
            const option = Array.from(field.options).find((item) => item.value === String(value));
            if (option && option.textContent.trim()) return option.textContent.trim();
          }
          return typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
        };
        beforeText = getDisplayValue(before);
        afterText = getDisplayValue(after);
      }

      let label = TRACKED_FIELD_LABELS[key];
      if (!label && field) {
        const sourceLabel = field.closest('.field-group')?.querySelector('label');
        if (sourceLabel) {
          const labelClone = sourceLabel.cloneNode(true);
          labelClone.querySelectorAll('.req, .date-picker-btn').forEach((item) => item.remove());
          label = labelClone.textContent.replace(/\s+/g, ' ').trim();
        }
      }
      if (!label) label = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
      changed.push(`${label}: ${beforeText} → ${afterText}`);
    });
    return changed;
  }

  function getCurrentDeviceAuditInfo() {
    const deviceId = String(activeWorkspaceDevice.deviceId || '');
    const deviceName = String(activeWorkspaceDevice.deviceName || activeWorkspaceDevice.userAgent || '').trim();
    return {
      deviceId,
      deviceName: deviceName || (deviceId ? `Device ${deviceId.slice(0, 8)}` : 'Unknown signed-in device'),
      userAgent: String(activeWorkspaceDevice.userAgent || '')
    };
  }

  function getDeviceAuditLabel(device) {
    if (typeof device === 'string') return device || 'Device not recorded';
    if (!device || typeof device !== 'object') return 'Device not recorded';
    return String(device.deviceName || device.userAgent || (device.deviceId ? `Device ${String(device.deviceId).slice(0, 8)}` : 'Device not recorded'));
  }

  function getUpdateDeviceAudit(update) {
    if (!update || !update.actorDeviceId && !update.actorDeviceName && !update.actorUserAgent) return null;
    return {
      deviceId: update.actorDeviceId || '',
      deviceName: update.actorDeviceName || '',
      userAgent: update.actorUserAgent || ''
    };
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
      label.textContent =
        state === 'pending'
          ? (message && message.includes('Resetting') ? 'Resetting…' : 'Syncing…')
          : state === 'error'
            ? 'Sync issue'
            : (message && message.includes('Refreshed') ? message : 'Synced');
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
      if (status.deviceId) {
        activeWorkspaceDevice = {
          deviceId: String(status.deviceId),
          deviceName: String(status.deviceName || ''),
          userAgent: String(status.userAgent || '')
        };
      }
      if (appAuthenticated) return;
      appAuthenticated = true;
      setLoginGateVisible(false);
      $('adminUnlockStatus').textContent = status.settingsUnlocked ? 'Unlocked' : 'Locked';
      $('adminControls').classList.toggle('hidden', !status.settingsUnlocked);
      $('adminUnlockForm').classList.toggle('hidden', Boolean(status.settingsUnlocked));
      if (status.workspaceConfig) {
        applyWorkspaceConfig(status.workspaceConfig, { persistLocal: true });
      }
      await StudioStorageAdapter.syncFromDb();
      startWorkspaceConfigLiveSync();
      updatePortalSessionSyncTime();
      await Promise.all([
        checkPortalSessionAlive({ openDashboardIfAlive: false, preferDatabase: true }),
        typeof loadPreVoterlistRecordsFromDb === 'function'
          ? loadPreVoterlistRecordsFromDb({ silent: true })
          : Promise.resolve(false)
      ]);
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
          const status = await requestAuthApi('login', { password: $('appLoginPassword').value });
          $('appLoginPassword').value = '';
          await initializeAuthenticatedWorkspace(status);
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
          if (device.deviceId === result.currentDeviceId) row.classList.add('is-current-device');
          const details = document.createElement('div');
          const title = document.createElement('strong');
          title.textContent = device.deviceName || device.userAgent || 'Unknown device';
          if (device.deviceId === result.currentDeviceId) {
            const currentBadge = document.createElement('span');
            currentBadge.className = 'admin-device-current-badge';
            currentBadge.textContent = 'This device';
            title.append(' ', currentBadge);
          }
          if (device.deviceName && device.userAgent) {
            const userAgent = document.createElement('small');
            userAgent.textContent = device.userAgent;
            details.append(userAgent);
          }
          const lastSeen = document.createElement('small');
          lastSeen.textContent = `Last active ${formatRecordDate(device.lastSeenAt)}`;
          details.prepend(title);
          details.append(lastSeen);
          const actions = document.createElement('div');
          actions.className = 'admin-device-actions';
          const renameButton = document.createElement('button');
          renameButton.type = 'button';
          renameButton.className = 'btn-secondary btn-sm';
          renameButton.textContent = 'Rename';
          renameButton.addEventListener('click', async () => {
            const proposedName = window.prompt(
              'Name this signed-in device. The name applies only to the selected device:',
              device.deviceName || ''
            );
            if (proposedName === null) return;
            const nextName = proposedName.trim();
            if (!nextName) {
              showToast('Device name cannot be empty.');
              return;
            }
            if ([...nextName].length > 60) {
              showToast('Device name must be 60 characters or fewer.');
              return;
            }
            renameButton.disabled = true;
            try {
              const renamed = await requestJsonApi('/api/devices', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ deviceId: device.deviceId, deviceName: nextName })
              }, 'Device management');
              if (renamed.currentDevice) {
                activeWorkspaceDevice.deviceName = renamed.deviceName;
              }
              await loadAdminDevices();
              showToast('Device name updated.');
            } catch (error) {
              showToast(error.message || 'Could not rename this device.');
            } finally {
              renameButton.disabled = false;
            }
          });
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
          actions.append(renameButton, revokeButton);
          row.append(details, actions);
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
      if (!el.id || UI_ONLY_FORM_FIELD_IDS.has(el.id)) return;
      if (el.type === 'checkbox') data[el.id] = el.checked;
      else data[el.id] = el.value;
    });
    data._requestNumber = $('requestNumber') ? $('requestNumber').value : '';
    data._formMode = formMode;
    if (formMode === 'sifarish' && sifarishDraftId) data._draftId = sifarishDraftId;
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
    const isSifarish = formData._formMode === 'sifarish';
    if (!reqNo && !isSifarish) return;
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
    if (existingIdx < 0 && isSifarish && formData._draftId) {
      existingIdx = records.findIndex((r) => r.id === formData._draftId);
    }
    if (existingIdx < 0 && reqNo) {
      existingIdx = records.findIndex((r) => r.requestNumber === reqNo);
    }

    const existing = existingIdx >= 0 ? records[existingIdx] : null;
    const recordId = existing ? existing.id : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (isSifarish) formData._draftId = recordId;
    const prevUpdates = existing && Array.isArray(existing.updates) ? existing.updates.slice() : [];
    const baseline =
      editingContext && editingContext.baselineFormData
        ? editingContext.baselineFormData
        : existing
        ? existing.formData
        : null;
    const changedFields = computeChangedFieldLabels(baseline || {}, formData);

    const actionLabel =
      status === 'submitted'
        ? existing
          ? changedFields.length
          ? 'Form updated and submitted'
            : 'Re-submitted'
        : 'Form filled and submitted'
        : existing
        ? changedFields.length
          ? 'Form updated · Draft saved'
          : 'Draft saved'
        : 'Form filled · Draft saved';

    const recordHistory = extra.recordHistory !== false && (status === 'submitted' || !existing || extra.explicitSave);
    const actorDevice = getCurrentDeviceAuditInfo();
    if (recordHistory) {
      prevUpdates.unshift({
        at: nowIso,
        bsDate: nowBs,
        action: actionLabel,
        referenceNumber: reqNo,
        previousReferenceNumber:
          existing && existing.requestNumber && existing.requestNumber !== reqNo ? existing.requestNumber : '',
        changedFields,
        actorDeviceId: actorDevice.deviceId,
        actorDeviceName: actorDevice.deviceName,
        actorUserAgent: actorDevice.userAgent,
        formData: { ...formData }
      });
    }

    const locObj = DATA.appointmentLocations.find(([c]) => c === formData.appointmentLocation);
    const apLocLabel = locObj ? locObj[1].split(' / ')[0] : formData.appointmentLocation || '';

    const record = {
      id: recordId,
      requestNumber: reqNo,
      formMode: isSifarish ? 'sifarish' : 'standard',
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
      createdByDevice: existing
        ? existing.createdByDevice || getUpdateDeviceAudit(existing.updates && existing.updates[existing.updates.length - 1])
        : actorDevice,
      lastUpdatedByDevice: actorDevice,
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

  function formatRelativeDaysLabel(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const targetStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((todayStart - targetStart) / 86400000);
    if (diffDays <= 0) return 'Today';
    if (diffDays === 1) return '1 day ago';
    return `${diffDays} days ago`;
  }

  function formatDateWithDaysAgoCell(iso) {
    if (!iso) return '—';
    const main = formatRecordDateOnly(iso);
    if (main === '—') return '—';
    const rel = formatRelativeDaysLabel(iso);
    return `<div class="table-primary-value">${escapeHtml(main)}</div>${rel ? `<div class="table-secondary-value date-ago-sub">${escapeHtml(rel)}</div>` : ''}`;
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
    const show = Boolean(uiPrefs.showStats);
    if ($('dashStatsGrid')) $('dashStatsGrid').classList.toggle('hidden', !show);
    if ($('pvStatsGrid')) $('pvStatsGrid').classList.toggle('hidden', !show);
  }

  function toggleDashboardStats() {
    uiPrefs.showStats = !uiPrefs.showStats;
    StudioStorageAdapter.saveUiPrefs(uiPrefs);
    applyDashboardStatsVisibility();
    StudioStorageAdapter.syncUiPrefsToDb(uiPrefs).then((saved) => {
      if (!saved) showToast('Counts updated locally; database preference sync failed.');
    });
    showToast(uiPrefs.showStats ? 'Summary counts shown (Ctrl+H)' : 'Summary counts hidden (Ctrl+H)');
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

  async function persistAdminActionButtons(nextButtons) {
    const prevButtons = normalizeActionButtons(uiPrefs.actionButtons);
    uiPrefs.actionButtons = normalizeActionButtons(nextButtons);
    StudioStorageAdapter.saveUiPrefs(uiPrefs);
    renderAdminActionButtonSettings();
    renderDashboard();
    renderPreVoterlist();
    const saveStatus = $('settingsSaveStatus');
    if (saveStatus) saveStatus.textContent = 'Saving & syncing across all PCs…';
    const result = await StudioStorageAdapter.syncUiPrefsToDb(uiPrefs, { includeAdminConfig: true });
    if (result && result.adminLockRequired) {
      uiPrefs.actionButtons = prevButtons;
      StudioStorageAdapter.saveUiPrefs(uiPrefs);
      renderAdminActionButtonSettings();
      renderDashboard();
      renderPreVoterlist();
      if (saveStatus) saveStatus.textContent = 'Administrator lock expired — unlock again to update all PCs';
      showToast(result.error || 'Unlock administrator controls again to save button settings for all PCs.');
      return;
    }
    const saved = Boolean(result === true);
    if (saveStatus) saveStatus.textContent = saved ? 'Saved & synced to all logged-in PCs' : 'Saved locally · database unavailable';
    if (!saved) showToast('Button visibility NOT saved to database; check server/DB connection.');
  }

  function renderAdminActionButtonSettings() {
    const actionPrefs = normalizeActionButtons(uiPrefs.actionButtons);
    const groups = [
      ['adminRecordsButtonSettings', 'records', RECORD_ACTION_BUTTONS],
      ['adminPreVoterButtonSettings', 'prevoterlist', PREVOTER_ACTION_BUTTONS]
    ];
    groups.forEach(([containerId, groupKey, defs]) => {
      const container = $(containerId);
      if (!container) return;
      container.innerHTML = '';
      defs.forEach(({ key, label: btnLabel }) => {
        const label = document.createElement('label');
        label.className = 'settings-column-option';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = Boolean(actionPrefs[groupKey][key]);
        checkbox.addEventListener('change', () => {
          const updated = normalizeActionButtons(uiPrefs.actionButtons);
          updated[groupKey][key] = checkbox.checked;
          void persistAdminActionButtons(updated);
        });
        const text = document.createElement('span');
        text.textContent = btnLabel;
        const indicator = document.createElement('span');
        indicator.className = 'settings-column-check';
        indicator.setAttribute('aria-hidden', 'true');
        label.append(checkbox, text, indicator);
        container.appendChild(label);
      });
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
    const locInput = $('footerAppointmentLocation');
    const popupNotice = $('popupOthersLocationNotice');
    const popupSlotsPanel = $('popupSlotsPanel');
    const updateBsPreview = () => {
      const bsDate = dateInput.value ? NU.adToBs(dateInput.value) : '';
      bsPreview.textContent = bsDate
        ? `BS ${NU.toDevanagariDigits(bsDate)} · AD ${dateInput.value}`
        : '';
    };
    const updatePopupSelectionDisplay = () => {
      const badge = $('popupCurrentSelectionBadge');
      const box = $('popupSelectedSlotBox');
      const officeLbl = $('popupSelectedOfficeLabel');
      const timeLbl = $('popupSelectedTimeLabel');
      const selectedLoc = DATA.appointmentLocations.find(([code]) => code === ($('appointmentLocation')?.value || locInput.value));
      const locName = selectedLoc ? selectedLoc[1].split(/\s*\/\s*/)[0] : 'Office not selected';
      const bsStr = $('appointmentDateBs')?.value?.trim() || bsInput.value?.trim() || '';
      const adStr = $('appointmentDate')?.value?.trim() || dateInput.value?.trim() || '';
      const slot = $('appointmentTimeSlot')?.value?.trim() || '';
      if (badge) {
        badge.textContent = slot
          ? `${locName} · ${bsStr || adStr} · ${slot}`
          : `${locName}${bsStr ? ` · ${bsStr}` : ''}`;
      }
      if (box && officeLbl && timeLbl) {
        box.classList.toggle('hidden', !slot);
        officeLbl.textContent = locName;
        timeLbl.textContent = [bsStr ? `${bsStr} BS` : '', adStr, slot].filter(Boolean).join(' · ');
      }
    };
    const updatePopupLocationState = () => {
      const isOthers = locInput.value === '335000D';
      if (popupNotice) popupNotice.classList.toggle('hidden', !isOthers);
      if (popupSlotsPanel) popupSlotsPanel.classList.toggle('hidden', isOthers);
      updatePopupSelectionDisplay();
    };
    const close = () => modal.classList.add('hidden');
    setupBsDatePicker({
      bsInput,
      adInput: dateInput,
      popup: calendarPopup,
      toggleBtn: $('footerAppointmentCalToggleBtn'),
      onDateSelected: updateBsPreview
    });

    locInput.addEventListener('change', updatePopupLocationState);

    modal.querySelectorAll('.popup-quick-date-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const offset = Number(btn.dataset.dayOffset || 0);
        const dt = new Date();
        dt.setDate(dt.getDate() + offset);
        if (dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
        const ymd = formatDateAscii(dt);
        dateInput.value = ymd;
        bsInput.value = NU.toDevanagariDigits(NU.adToBs(ymd) || '');
        updateBsPreview();
        modal.querySelectorAll('.popup-quick-date-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      });
    });

    $('footerAppointmentBtn').addEventListener('click', () => {
      locInput.value = $('appointmentLocation').value ||
        normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
      syncSearchSelect(locInput);
      dateInput.value = $('appointmentDate').value || '';
      bsInput.value = dateInput.value
        ? NU.toDevanagariDigits(NU.adToBs(dateInput.value) || '')
        : '';
      updateBsPreview();
      updatePopupLocationState();
      if ($('slotsMeta')?.textContent && $('popupSlotsMeta')) {
        $('popupSlotsMeta').textContent = $('slotsMeta').textContent;
      }
      modal.classList.remove('hidden');
      const focusEl = locInput._searchInput || locInput;
      focusEl.focus();
    });

    const runPopupSearch = (autoAdvance = false) => {
      const location = locInput.value;
      if (!location) {
        showToast('Choose an enrollment location first.');
        (locInput._searchInput || locInput).focus();
        return;
      }
      if (location === '335000D') {
        $('appointmentLocation').value = location;
        syncSearchSelect($('appointmentLocation'));
        $('appointmentTimeSlot').value = 'Contact Nearest DAO/AAO';
        updatePopupLocationState();
        updateFooterAppointmentSummary();
        if (previewMode) buildPreview();
        return;
      }
      if (!dateInput.value) {
        const defaultDate = new Date();
        defaultDate.setDate(defaultDate.getDate() + 1);
        if (defaultDate.getDay() === 6) defaultDate.setDate(defaultDate.getDate() + 1);
        dateInput.value = formatDateAscii(defaultDate);
        bsInput.value = NU.toDevanagariDigits(NU.adToBs(dateInput.value) || '');
        updateBsPreview();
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
      updatePopupLocationState();
      updateFooterAppointmentSummary();
      const runner = autoAdvance ? triggerAppointmentAutoSearch : triggerAppointmentDateSearch;
      if (typeof runner === 'function') {
        const search = runner();
        if (search) {
          void search.then(() => {
            if ($('appointmentDate').value && $('appointmentDate').value !== dateInput.value) {
              dateInput.value = $('appointmentDate').value;
              bsInput.value = $('appointmentDateBs')?.value || NU.toDevanagariDigits(NU.adToBs(dateInput.value) || '');
              updateBsPreview();
            }
            updatePopupSelectionDisplay();
            if (previewMode) buildPreview();
          });
        }
      }
    };

    if ($('popupSearchSlotsBtn')) {
      $('popupSearchSlotsBtn').addEventListener('click', () => runPopupSearch(false));
    }
    if ($('popupAutoSearchSlotsBtn')) {
      $('popupAutoSearchSlotsBtn').addEventListener('click', () => runPopupSearch(true));
    }

    $('appointmentLocation').addEventListener('change', () => {
      updateFooterAppointmentSummary();
      updatePopupSelectionDisplay();
    });
    $('appointmentDateBs').addEventListener('input', () => {
      updateFooterAppointmentSummary();
      updatePopupSelectionDisplay();
    });
    $('closeAppointmentPicker').addEventListener('click', close);
    $('cancelAppointmentPicker').addEventListener('click', close);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close();
    });
    $('saveAppointmentPicker').addEventListener('click', () => {
      const location = locInput.value;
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
      updatePopupSelectionDisplay();
      close();
      if (formStarted) {
        if (location === '335000D') {
          $('appointmentTimeSlot').value = 'Contact Nearest DAO/AAO';
          updateFooterAppointmentSummary();
          if (previewMode) buildPreview();
        } else if ((appointmentChanged || !$('appointmentTimeSlot').value) && typeof triggerAppointmentDateSearch === 'function') {
          const search = triggerAppointmentDateSearch();
          if (previewMode && search) {
            void search.then(() => {
              if (previewMode) buildPreview();
            });
          }
        } else if (previewMode) {
          buildPreview();
        }
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.classList.contains('hidden')) close();
    });
  }

  function getRecordColumnValue(record, key) {
    const isSifarish = isSifarishRecord(record);
    const values = {
      reference: `<span class="ref-code-badge">${escapeHtml(record.requestNumber || '—')}</span>${isSifarish ? '<span class="sifarish-type-pill">Sifarish Form</span>' : ''}`,
      applicant: escapeHtml(record.applicantNameEn || '(Unnamed)'),
      applicantNp: escapeHtml(record.applicantNameNp || '—'),
      dob: escapeHtml(record.dobLoc || (record.dob ? NU.adToBs(record.dob) : '') || '—'),
      citizenship: escapeHtml(record.citizenshipNo || '—'),
      phone: escapeHtml(record.mobilePhone || '—'),
      secondaryPhone: escapeHtml(record.secondaryPhone || '—'),
      appointment: `<div class="table-primary-value">${escapeHtml(record.appointmentLocationLabel || 'Office not selected')}</div><div class="table-secondary-value">${escapeHtml([record.appointmentDateBs, record.appointmentTimeSlot].filter(Boolean).join(' · ') || 'No appointment selected')}</div>`,
      created: formatDateWithDaysAgoCell(getRecordCreatedAt(record)),
      updated: formatDateWithDaysAgoCell(record.updatedAt),
      activity: `${isSifarish ? '<span class="sifarish-type-pill">Sifarish Form</span>' : ''}<span class="activity-pill">${escapeHtml(record.status === 'submitted' ? 'Submitted' : 'Draft saved')}</span>`
    };
    return values[key] || '—';
  }

  function isSifarishRecord(record) {
    return record?.formMode === 'sifarish' || record?.formData?._formMode === 'sifarish';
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
    return `<div class="record-info-table-wrap"><table class="record-info-table"><tbody>${populated.map(([label, value]) =>
      `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
    ).join('')}</tbody></table></div>`;
  }

  function renderRecordDetailsView(record, view = 'overview') {
    activeRecordDetails = record;
    activeRecordDetailsSource = 'records';
    const title = record.applicantNameEn || record.applicantNameNp || 'Unnamed application';
    const isSubmitted = record.status === 'submitted';
    $('recordDetailsTitle').textContent = title;
    $('recordDetailsSubtitle').innerHTML = `
      <span class="record-details-status ${isSubmitted ? 'is-submitted' : 'is-draft'}">${isSubmitted ? 'Submitted' : 'In progress'}</span>
      <span class="record-details-reference">Reference ${escapeHtml(record.requestNumber || '—')}</span>`;
    const content = $('recordDetailsContent');
    const formData = record.formData && typeof record.formData === 'object' ? record.formData : {};
    document.querySelectorAll('[data-record-view]').forEach((button) => {
      button.classList.toggle('active', button.dataset.recordView === view);
    });

    if (view === 'updates') {
      const updates = Array.isArray(record.updates) ? record.updates : [];
      const historyHtml = updates.length
        ? `<ol class="record-history-timeline">${updates.map((update, index) => {
          const storedChanges = Array.isArray(update.changedFields) ? update.changedFields : [];
          const previousFormData = updates[index + 1] && updates[index + 1].formData;
          const reconstructedChanges = update.formData && typeof update.formData === 'object'
            ? computeChangedFieldLabels(previousFormData || {}, update.formData)
            : [];
          const changedFields = storedChanges.some((field) => String(field).includes(' → '))
            ? storedChanges
            : reconstructedChanges.length ? reconstructedChanges : storedChanges;
          const actorDevice = getUpdateDeviceAudit(update);
          const actorName = getDeviceAuditLabel(actorDevice);
          const actorId = actorDevice && actorDevice.deviceId
            ? String(actorDevice.deviceId).slice(0, 8)
            : '';
          const actorLabel = actorDevice && actorDevice.deviceId ? 'Signed-in device' : 'Update source';
          const changedHtml = changedFields.length
            ? `<div class="record-history-changes">${changedFields.map((field) => `<span>${escapeHtml(field)}</span>`).join('')}</div>`
            : '<p class="record-history-no-changes">Initial record snapshot</p>';
          return `<li class="record-history-entry">
            <span class="record-history-marker">${index === 0 ? '●' : '○'}</span>
            <article>
              <div class="record-history-meta"><strong>${escapeHtml(update.action || 'Record updated')}</strong><time>${escapeHtml(formatRecordDate(update.at))}</time></div>
              <div class="record-history-ref">Reference ${escapeHtml(update.referenceNumber || record.requestNumber || '—')}</div>
              ${update.previousReferenceNumber ? `<div class="record-history-ref">Previous reference ${escapeHtml(update.previousReferenceNumber)}</div>` : ''}
              <div class="record-history-device"><span>${actorLabel}</span><strong>${escapeHtml(actorName)}</strong>${actorId ? `<small>Device ID · ${escapeHtml(actorId)}</small>` : ''}</div>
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
      const updates = Array.isArray(record.updates) ? record.updates : [];
      const createdByDevice = record.createdByDevice ||
        getUpdateDeviceAudit(updates[updates.length - 1]);
      const lastUpdatedByDevice = record.lastUpdatedByDevice ||
        getUpdateDeviceAudit(updates[0]);
      const auditRows = [
        ['Status', record.status === 'submitted' ? 'Done · Submitted' : 'In progress · Draft'],
        ['Registered', formatRecordDate(getRecordCreatedAt(record))],
        ['Created on device', getDeviceAuditLabel(createdByDevice)],
        ['Last updated', formatRecordDate(record.updatedAt)],
        ['Last updated by', getDeviceAuditLabel(lastUpdatedByDevice)]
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

  function isVoterlistServerRegistered(record) {
    return String(record && record.VoterlistServerRegisteredStatus || '').trim().toLowerCase() === 'done';
  }

  function renderPreVoterDetailsView(record, view = 'overview') {
    activeRecordDetails = record;
    activeRecordDetailsSource = 'prevoterlist';
    const formData = record.formData && typeof record.formData === 'object' ? record.formData : {};
    const updates = Array.isArray(record.updates) ? record.updates : [];
    const hasNin = Boolean(String(record.ninNumber || '').trim());
    const isRegistered = isVoterlistServerRegistered(record);
    const isComplete = isRegistered && hasNin;
    const createdByDevice = record.createdByDevice || getUpdateDeviceAudit(updates[updates.length - 1]);
    const lastUpdatedByDevice = record.lastUpdatedByDevice || getUpdateDeviceAudit(updates[0]);
    const title = record.applicantNameEn || record.applicantNameNp || 'Pre-Voterlist Record';

    $('recordDetailsTitle').textContent = title;
    $('recordDetailsSubtitle').innerHTML = `
      <span class="record-details-status ${isComplete ? 'is-submitted' : 'is-draft'}">${isComplete ? 'Voterlist Server Registered' : 'Pending Voterlist Registration'}</span>
      <span class="record-details-reference">Reference ${escapeHtml(record.requestNumber || '—')}</span>`;
    document.querySelectorAll('[data-record-view]').forEach((button) => {
      button.classList.toggle('active', button.dataset.recordView === view);
    });

    const content = $('recordDetailsContent');
    if (view === 'updates') {
      content.innerHTML = `
        <section class="record-detail-section record-update-section">
          <div class="record-detail-section-heading"><div><span class="settings-eyebrow">AUDIT TRAIL</span><h3>Pre-Voterlist updates</h3><p>Changes and signed-in device activity, newest first.</p></div><span class="record-update-count">${updates.length} ${updates.length === 1 ? 'update' : 'updates'}</span></div>
          ${formatPreVoterHistoryHtml(record)}
        </section>`;
    } else {
      const identityRows = [
        ['Full name (English)', record.applicantNameEn],
        ['पूरा नाम (नेपाली)', record.applicantNameNp],
        ['Reference number', record.requestNumber],
        ['Date of birth (BS)', record.dobLoc],
        ['Date of birth (AD)', record.dob]
      ];
      const citizenshipRows = [
        ['Citizenship number', record.citizenshipNo || formData.ccNumberLoc],
        ['Citizenship type', getFormFieldValue(formData, 'ccType')],
        ['Issuing district', getFormFieldValue(formData, 'ccIssuingDistrict')],
        ['Issue date (BS)', getFormFieldValue(formData, 'ccIssuingDateLoc')]
      ];
      const contactRows = [
        ['Mobile number', record.mobilePhone],
        ['NID / NIN', record.ninNumber],
        ['NIN status', hasNin ? 'NIN Updated' : 'NIN Pending'],
        ['Voterlist server registration', isRegistered ? 'Done' : 'Not Done'],
        ['Last updated', formatRecordDate(record.updatedAt)]
      ];
      const auditRows = [
        ['Registered', formatRecordDate(record.createdAt || record.updatedAt)],
        ['Created on device', getDeviceAuditLabel(createdByDevice)],
        ['Last updated by', getDeviceAuditLabel(lastUpdatedByDevice)]
      ];
      content.innerHTML = `
        <div class="record-overview-grid is-prevoter">
          <section class="record-detail-section"><h3>Applicant identity</h3>${recordInfoTable(identityRows)}</section>
          <section class="record-detail-section"><h3>Citizenship document</h3>${recordInfoTable(citizenshipRows)}</section>
          <section class="record-detail-section"><h3>Contact &amp; NID</h3>${recordInfoTable(contactRows)}</section>
          <section class="record-detail-section"><h3>Record history</h3>${recordInfoTable(auditRows)}</section>
        </div>`;
    }
    $('recordDetailsModal').classList.remove('hidden');
  }

  function setWorkspaceTab(tab) {
    currentWorkspaceTab = ['form', 'prevoterlist', 'settings'].includes(tab) ? tab : 'records';
    const isRecords = currentWorkspaceTab === 'records';
    const isPreVoter = currentWorkspaceTab === 'prevoterlist';
    const isSettings = currentWorkspaceTab === 'settings';
    const showForm = currentWorkspaceTab === 'form' && formStarted;
    if (isRecords) setDashboardStatusFilter('all');
    document.querySelectorAll('[data-workspace-tab]').forEach((button) => {
      const active = button.dataset.workspaceTab === currentWorkspaceTab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    $('dashboardView').classList.toggle('hidden', !isRecords);
    if ($('preVoterlistView')) $('preVoterlistView').classList.toggle('hidden', !isPreVoter);
    $('settingsView').classList.toggle('hidden', !isSettings);
    document.body.classList.toggle('is-records-view', isRecords || isPreVoter);
    $('formStartChooser').classList.toggle('hidden', currentWorkspaceTab !== 'form' || showForm);
    $('regForm').classList.toggle('hidden', !showForm);
    $('regForm').classList.remove('is-scroll-form');
    if (isRecords || isPreVoter) $('validationBanner').classList.add('hidden');
    document.querySelector('.stepper').classList.toggle('hidden', !showForm);
    $('formActionControls').classList.toggle('hidden', !showForm);
    if ($('navReferenceWrap')) {
      $('navReferenceWrap').classList.toggle('hidden', !showForm || formMode === 'sifarish');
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
      if (appAuthenticated) void checkWorkspaceConfigUpdates();
    }
    if (isPreVoter) {
      applyDashboardStatsVisibility();
      renderPreVoterlist();
      if (appAuthenticated) {
        void checkWorkspaceConfigUpdates();
        void loadPreVoterlistRecordsFromDb({ silent: true });
      }
    }
    if (isSettings) {
      renderTableColumnSettings();
      renderAdminActionButtonSettings();
      renderDefaultAppointmentLocation();
      if (appAuthenticated) void checkWorkspaceConfigUpdates();
    }
  }

  function setDashboardStatusFilter(filter) {
    dashStatusFilter = filter;
    document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((button) => {
      button.classList.toggle('active', button.dataset.statusFilter === filter);
    });
    renderDashboard();
  }

  let resetIndicatorTimer = null;

  async function handleFormResetAndSync() {
    const activeTab = currentWorkspaceTab || 'form';
    const indicator = $('workspaceSyncIndicator');
    if (resetIndicatorTimer) {
      clearTimeout(resetIndicatorTimer);
      resetIndicatorTimer = null;
    }
    if (indicator) {
      indicator.classList.remove('is-reset-flash');
      indicator.classList.add('is-syncing');
    }
    setRecordsSyncStatus('Resetting & syncing…', 'pending');
    try {
      formStarted = false;
      editingContext = null;
      persistEditingContext();
      clearAllFormFields(false, false);

      if (activeTab === 'records') {
        if ($('dashboardSearchInput')) $('dashboardSearchInput').value = '';
        if ($('dashDateFilterBs')) $('dashDateFilterBs').value = '';
        if ($('dashDateFilterClearBtn')) $('dashDateFilterClearBtn').classList.add('hidden');
        dashDatePreset = '';
        if ($('dashSortSelect')) $('dashSortSelect').value = 'newest';
        setDashboardStatusFilter('all');
      }
      if (activeTab === 'prevoterlist') {
        if ($('pvSearchInput')) $('pvSearchInput').value = '';
        if ($('pvDateFilterBs')) $('pvDateFilterBs').value = '';
        if ($('pvDateFilterClearBtn')) $('pvDateFilterClearBtn').classList.add('hidden');
        pvDatePreset = '';
        if ($('pvSortSelect')) $('pvSortSelect').value = 'recent';
        setPreVoterStatusFilter('all');
      }

      setWorkspaceTab(activeTab);

      const [synced] = await Promise.all([
        StudioStorageAdapter.syncFromDb(),
        typeof checkPortalSessionAlive === 'function'
          ? checkPortalSessionAlive({ openDashboardIfAlive: false, preferDatabase: true }).catch(() => false)
          : Promise.resolve(false),
        loadPreVoterlistRecordsFromDb({ silent: true }).catch(() => false),
      ]);
      setWorkspaceTab(activeTab);

      if (!synced) {
        showToast('Database sync failed. Your saved local records remain available.');
      } else {
        setRecordsSyncStatus('Refreshed · Synced', 'success');
        if (!indicator) showToast('Form refreshed · Synced');
      }

      if (indicator) {
        indicator.classList.remove('is-syncing');
        void indicator.offsetWidth;
        indicator.classList.add('is-reset-flash');
        resetIndicatorTimer = setTimeout(() => {
          indicator.classList.remove('is-reset-flash');
          if ($('workspaceSyncLabel') && !indicator.classList.contains('is-syncing') && !indicator.classList.contains('has-sync-error')) {
            $('workspaceSyncLabel').textContent = 'Synced';
          }
          resetIndicatorTimer = null;
        }, 1800);
      }

      if (activeTab === 'form' && !formStarted && $('newEnrollmentBtn')) {
        $('newEnrollmentBtn').focus();
      }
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

  let isDirectPrinting = false;

  function printReceiptDirectly(html, {
    returnToDashboard = true,
    onAfterPrint = null,
    fallbackToNewWindow = true
  } = {}) {
    if (isDirectPrinting) return;
    isDirectPrinting = true;
    const rawHtml = String(html || '').trim() || buildClientFallbackReceiptHtml($('requestNumber')?.value || '');
    const hideToolbarStyle = '<style>.nid-download-toolbar,.close_button,.print_button{display:none !important;}</style>';
    // Prevent any embedded onload print call inside upstream HTML from triggering a duplicate print dialog
    let sanitizedHtml = rawHtml.replace(/\sonload\s*=\s*(['"])[^'"]*print[^'"]*\1/gi, '');
    const cleanHtml = /<\/head>/i.test(sanitizedHtml)
      ? sanitizedHtml.replace(/<\/head>/i, `${hideToolbarStyle}</head>`)
      : `${hideToolbarStyle}${sanitizedHtml}`;

    const oldFrame = document.getElementById('directPrintFrame');
    if (oldFrame) oldFrame.remove();

    const frame = document.createElement('iframe');
    frame.id = 'directPrintFrame';
    frame.style.position = 'fixed';
    frame.style.left = '-12000px';
    frame.style.top = '0';
    frame.style.width = '860px';
    frame.style.height = '1100px';
    frame.style.border = '0';
    frame.style.visibility = 'hidden';
    frame.style.pointerEvents = 'none';

    let printStarted = false;
    let finished = false;
    let safetyTimer = null;
    let printCalledAt = 0;

    const handleWindowFocus = () => {
      if (printStarted && Date.now() - printCalledAt > 120) {
        finishPrint();
      }
    };

    const finishPrint = () => {
      if (finished) return;
      finished = true;
      isDirectPrinting = false;
      if (safetyTimer) clearTimeout(safetyTimer);
      window.removeEventListener('focus', handleWindowFocus);
      setTimeout(() => {
        if (frame.parentNode) frame.remove();
      }, 600);
      if (typeof onAfterPrint === 'function') {
        setTimeout(() => {
          try {
            onAfterPrint();
          } catch {
            // ignore callback errors
          }
        }, 160);
        return;
      }
      if (returnToDashboard) {
        showDashboardView(true);
        showToast('Returned to Dashboard.');
      }
    };

    const triggerPrintOnce = () => {
      if (printStarted || finished) return;
      printStarted = true;
      const win = frame.contentWindow;
      if (!win) {
        isDirectPrinting = false;
        if (fallbackToNewWindow) {
          if (!openReceiptInNewWindow(cleanHtml)) showToast('Unable to open printer dialog.');
        } else {
          showToast('Unable to open printer dialog.');
        }
        finishPrint();
        return;
      }
      try {
        win.onafterprint = finishPrint;
      } catch {
        // Ignore cross-browser listener quirks
      }
      setTimeout(() => {
        printCalledAt = Date.now();
        window.addEventListener('focus', handleWindowFocus, { once: true });
        try {
          win.focus();
          win.print();
          if (Date.now() - printCalledAt > 250) {
            setTimeout(finishPrint, 120);
          } else {
            safetyTimer = setTimeout(finishPrint, 45000);
          }
        } catch {
          isDirectPrinting = false;
          if (fallbackToNewWindow) {
            openReceiptInNewWindow(cleanHtml);
          } else {
            showToast('Unable to open printer dialog.');
          }
          finishPrint();
        }
      }, 80);
    };

    frame.addEventListener('load', triggerPrintOnce, { once: true });
    frame.srcdoc = cleanHtml;
    document.body.appendChild(frame);
    setTimeout(triggerPrintOnce, 900);
  }

  function buildVoterlistPrintSectionHtml(rec = {}, qrSvg = '', { standalone = false } = {}) {
    const nameEn = String(rec.applicantNameEn || [rec.firstName, rec.middleName, rec.lastName].filter(Boolean).join(' ') || '—').toUpperCase();
    const nidOrRef = String(rec.requestNumber || rec.ninNumber || '—');
    const dobAd = String(rec.dob || '—');
    const dobBs = rec.dobLoc ? NU.toAsciiDigits(String(rec.dobLoc)) : '—';
    const mobile = String(rec.mobilePhone || '—');
    const wrapClass = standalone ? 'vl-standalone-sheet' : 'vl-page-break';

    return `
<style>
  @page {
    size: A4 portrait;
    margin: 10mm;
  }
  .vl-page-break {
    display: block !important;
    page-break-before: always !important;
    break-before: page !important;
    page-break-inside: avoid !important;
    break-inside: avoid !important;
    width: 100%;
    padding: 20px 14px;
    background: #ffffff !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f2942;
  }
  .vl-standalone-sheet {
    display: block;
    width: 100%;
    padding: 20px 14px;
    background: #ffffff !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f2942;
  }
  .vl-page-break *, .vl-page-break *::before, .vl-page-break *::after,
  .vl-standalone-sheet *, .vl-standalone-sheet *::before, .vl-standalone-sheet *::after {
    box-sizing: border-box;
  }
  .vl-card {
    max-width: 820px;
    margin: 0 auto;
    padding: 24px 28px 20px;
    background: #ffffff;
    border: 1.5px solid #8fd3c8;
    border-radius: 16px;
  }
  .vl-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 24px;
  }
  .vl-left {
    flex: 1 1 auto;
    min-width: 0;
  }
  .vl-eyebrow {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: #0f766e;
    text-transform: uppercase;
  }
  .vl-name {
    margin: 5px 0 14px;
    font-size: 22px;
    font-weight: 700;
    color: #0f2942;
    letter-spacing: 0.01em;
    word-break: break-word;
  }
  .vl-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 12px;
  }
  .vl-box {
    padding: 9px 13px;
    border: 1px solid #cbd5e1;
    border-radius: 10px;
    background: #ffffff;
  }
  .vl-box-label {
    display: block;
    font-size: 10px;
    font-weight: 650;
    letter-spacing: 0.05em;
    color: #64748b;
    text-transform: uppercase;
  }
  .vl-box-val {
    display: block;
    margin-top: 3px;
    font-size: 14px;
    font-weight: 600;
    color: #0f172a;
    word-break: break-word;
  }
  .vl-qr-wrap {
    flex: 0 0 226px;
    width: 226px;
    height: 226px;
    padding: 10px;
    border: 1.5px solid #cbd5e1;
    border-radius: 14px;
    background: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .vl-qr-wrap svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .vl-divider {
    height: 2px;
    background: #0f766e;
    margin: 18px 0 12px;
  }
  .vl-bullets {
    margin: 0;
    padding-left: 18px;
    font-size: 11.5px;
    line-height: 1.65;
    color: #334155;
  }
  .vl-studio {
    margin-top: 10px;
    text-align: right;
  }
  .vl-studio-name {
    font-size: 14px;
    font-weight: 650;
    color: #0f2942;
    letter-spacing: 0.03em;
  }
  .vl-studio-phones {
    margin-top: 4px;
    display: inline-flex;
    align-items: center;
    gap: 14px;
    font-size: 12.5px;
    font-weight: 550;
    color: #1e293b;
  }
  .vl-phone-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  @media print {
    html, body {
      height: auto !important;
      min-height: 0 !important;
      max-height: none !important;
      overflow: visible !important;
      display: block !important;
      position: static !important;
      background: #ffffff !important;
    }
    .vl-page-break {
      display: block !important;
      visibility: visible !important;
      opacity: 1 !important;
      position: relative !important;
      float: none !important;
      clear: both !important;
      page-break-before: always !important;
      break-before: page !important;
      page-break-inside: avoid !important;
      break-inside: avoid !important;
      padding: 6mm 4mm !important;
      margin: 0 !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .vl-page-break * {
      visibility: visible !important;
    }
    .vl-standalone-sheet {
      display: block !important;
      visibility: visible !important;
      padding: 6mm 4mm !important;
      margin: 0 !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
  }
</style>
<div class="${wrapClass}">
  <div class="vl-card">
    <div class="vl-top">
      <div class="vl-left">
        <div class="vl-eyebrow">VOTERLIST FORM RECORD</div>
        <div class="vl-name">${escapeHtml(nameEn)}</div>
        <div class="vl-grid">
          <div class="vl-box">
            <span class="vl-box-label">NID FORM REFERENCE</span>
            <span class="vl-box-val">${escapeHtml(nidOrRef)}</span>
          </div>
          <div class="vl-box">
            <span class="vl-box-label">DATE OF BIRTH (AD)</span>
            <span class="vl-box-val">${escapeHtml(dobAd)}</span>
          </div>
          <div class="vl-box">
            <span class="vl-box-label">DATE OF BIRTH (BS)</span>
            <span class="vl-box-val">${escapeHtml(dobBs)}</span>
          </div>
          <div class="vl-box">
            <span class="vl-box-label">MOBILE NUMBER</span>
            <span class="vl-box-val">${escapeHtml(mobile)}</span>
          </div>
        </div>
      </div>
      <div class="vl-qr-wrap">${qrSvg}</div>
    </div>
    <div class="vl-divider"></div>
    <ul class="vl-bullets">
      <li>राष्ट्रिय परिचयपत्र अनलाइन सक्रिय भएपछि त्यसको जानकारीको सन्देश तपाईंको फोनमा प्राप्त हुनेछ।</li>
      <li>सन्देश प्राप्त भएपछि यहाँ दर्ता गरिएको विवरण अनलाइनमा हेर्न सक्नुहुनेछ।</li>
      <li>तपाईंको निवेदनको स्थिति जाँच गर्न QR स्क्यान गर्नुहोस्। सबै अपडेट यहीं उपलब्ध हुनेछन्।</li>
      <li>तपाईंसँग WhatsApp नम्बर भएमा दर्ता गरिएको PDF उक्त नम्बरमा पठाइनेछ।</li>
      <li>भोट हाल्न जाँदा नागरिकता लिएर जानुपर्नेछ; यो कागज पसलमा तपाईंले दिनुभएको फारमको स्थिति जाँच गर्नका लागि हो।</li>
    </ul>
    <div class="vl-studio">
      <div class="vl-studio-name">INTERNATIONAL DIGITAL PHOTO STUDIO</div>
      <div class="vl-studio-phones">
        <span class="vl-phone-item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="#16a34a" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5.1-1.3A10 10 0 1 0 12 2zm5.5 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1.1.1-1.8-.1-.4-.1-1-.3-1.7-.7-3-1.3-4.9-4.3-5.1-4.5-.1-.2-1.2-1.6-1.2-3 0-1.4.7-2.1 1-2.4.2-.3.5-.4.7-.4h.5c.2 0 .4 0 .6.4.2.5.7 1.8.8 1.9.1.2.1.3 0 .5-.1.2-.2.3-.3.5l-.4.5c-.2.2-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.8-1c.2-.2.4-.2.6-.1l1.8.9c.3.1.4.2.5.3.1.2.1.7-.1 1.3z"/></svg>
          <span>9804090881</span>
        </span>
        <span class="vl-phone-item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#334155" stroke-width="2" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
          <span>9842101229</span>
        </span>
      </div>
    </div>
  </div>
</div>`;
  }

  function buildStandaloneVoterlistPrintHtml(rec = {}, qrSvg = '') {
    const titleName = escapeHtml(rec.applicantNameEn || rec.requestNumber || 'Voterlist Form Record');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Voterlist Form Record - ${titleName}</title>
</head>
<body style="margin:0;background:#fff;">
  ${buildVoterlistPrintSectionHtml(rec, qrSvg, { standalone: true })}
</body>
</html>`;
  }

  function mergeReceiptWithVoterlistHtml(receiptHtml, preVoterRec, qrSvg) {
    const baseHtml = String(receiptHtml || '').trim() || buildClientFallbackReceiptHtml(preVoterRec.requestNumber || '');
    const voterSection = buildVoterlistPrintSectionHtml(preVoterRec, qrSvg, { standalone: false });
    const a4PrintOverride = `<style>
@page { size: A4 portrait; margin: 10mm; }
@media print {
  html, body {
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    overflow: visible !important;
    display: block !important;
    position: static !important;
  }
  .vl-page-break {
    display: block !important;
    visibility: visible !important;
    position: relative !important;
    float: none !important;
    clear: both !important;
    page-break-before: always !important;
    break-before: page !important;
  }
  .vl-page-break * {
    visibility: visible !important;
  }
}
</style>`;
    let merged = /<\/head>/i.test(baseHtml)
      ? baseHtml.replace(/<\/head>/i, `${a4PrintOverride}\n</head>`)
      : `${a4PrintOverride}\n${baseHtml}`;
    if (/<\/body>/i.test(merged)) {
      return merged.replace(/<\/body>/i, `${voterSection}\n${a4PrintOverride}\n</body>`);
    }
    return `${merged}\n${voterSection}\n${a4PrintOverride}`;
  }

  const PUBLIC_VOTER_ORIGIN = 'https://nidform.sujalmehta.com.np';

  function getPreVoterPublicQrUrl(rec = {}) {
    if (rec && rec.token) return `${PUBLIC_VOTER_ORIGIN}/v/${encodeURIComponent(rec.token)}`;
    if (rec && rec.qrPath) {
      const cleanPath = String(rec.qrPath).startsWith('/') ? String(rec.qrPath) : `/${String(rec.qrPath)}`;
      return `${PUBLIC_VOTER_ORIGIN}${cleanPath}`;
    }
    const raw = String((rec && rec.qrUrl) || '').trim();
    if (!raw) return '#';
    return raw
      .replace(/^http:\/\/localhost(?::\d+)?/i, PUBLIC_VOTER_ORIGIN)
      .replace(/^http:\/\/nidform\.sujalmehta\.com\.np/i, PUBLIC_VOTER_ORIGIN);
  }

  function formatNinDigits(raw) {
    const digits = String(raw || '').replace(/\D/g, '').slice(0, 10);
    if (!digits) return '';
    return digits.replace(/(\d{3})(?=\d)/g, '$1-');
  }

  function buildPreVoterPayloadFromRecord(rec) {
    const fd = rec && rec.formData && typeof rec.formData === 'object' ? rec.formData : {};
    return {
      requestNumber: (rec && rec.requestNumber) || fd._requestNumber || fd.requestNumber || '',
      applicantNameEn: (rec && rec.applicantNameEn) || formName(fd, '') || '',
      applicantNameNp: (rec && rec.applicantNameNp) || formName(fd, '', 'np') || '',
      dob: (rec && rec.dob) || fd.dob || ((rec && rec.dobLoc) ? NU.bsToAd(NU.toAsciiDigits(rec.dobLoc)) : '') || '',
      dobLoc: (rec && rec.dobLoc) || fd.dobLoc || '',
      mobilePhone: (rec && rec.mobilePhone) || fd.mobilePhone || '',
      citizenshipNo: (rec && rec.citizenshipNo) || fd.ccNumberLoc || '',
      formData: fd
    };
  }

  async function checkPreVoterCitizenshipNo(citizenshipNo) {
    const value = String(citizenshipNo || '').trim();
    if (!value) return;
    const response = await apiFetch(
      `/api/prevoterlist?checkCitizenshipNo=${encodeURIComponent(value)}`,
      { cache: 'no-store' }
    );
    const rawText = await response.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = {};
    }
    if (!response.ok || !data.ok) {
      throw new Error(data.error || `Could not check citizenship number (HTTP ${response.status}).`);
    }
    if (data.exists) {
      throw new Error(data.error || 'This citizenship number is already registered in Pre-Voterlist.');
    }
  }

  async function savePreVoterRecordPayload(payload) {
    const resp = await apiFetch('/api/prevoterlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const rawText = await resp.text();
    let resData = {};
    try {
      resData = rawText ? JSON.parse(rawText) : {};
    } catch {
      resData = {};
    }
    if (!resp.ok || !resData.ok) {
      const serverHint = resp.status === 404
        ? ' (/api/prevoterlist route not found — restart server if running locally)'
        : '';
      throw new Error((resData.error || `Could not save to prevoterlist (HTTP ${resp.status}).`) + serverHint);
    }
    if (resData.record) {
      upsertPreVoterCacheItem({ ...resData.record, qrSvg: resData.qrSvg || '' });
      renderPreVoterlist();
    }
    const resolvedRecord = resData.record || payload;
    return {
      resData,
      record: resolvedRecord,
      qrUrl: getPreVoterPublicQrUrl(resData.record || resData),
      voterlistPrintHtml: buildStandaloneVoterlistPrintHtml(resolvedRecord, resData.qrSvg || '')
    };
  }

  let receiptModalReturnToDashboard = true;

  function openReceiptPrintModal(html, reqNo = '', { returnToDashboard = true } = {}) {
    receiptModalReturnToDashboard = Boolean(returnToDashboard);
    lastReceiptHtml = (html && String(html).trim())
      ? html
      : lastReceiptHtml || buildClientFallbackReceiptHtml(reqNo);
    const sub = $('receiptPrintSub');
    const msgText = $('receiptMessageText');
    const errBox = $('receiptModalError');
    const voterCheck = $('optRegisterVoterlist');
    const smartCardCheck = $('optRegisterNidSmartCard');
    const printBtn = $('receiptPrintModalBtn');
    const resolvedRef = reqNo || (lastSubmittedPreVoterPayload && lastSubmittedPreVoterPayload.requestNumber) || ($('requestNumber') && $('requestNumber').value) || '—';
    const alreadyInPreVoter = preVoterRecordsCache.some((r) => r && String(r.requestNumber || '').trim() === String(resolvedRef).trim());

    if (errBox) {
      errBox.textContent = '';
      errBox.classList.add('hidden');
    }
    if (sub) {
      sub.textContent = alreadyInPreVoter
        ? `Reference: ${resolvedRef} · Already in Pre-Voterlist ✓`
        : `Reference: ${resolvedRef} · Ready to Print`;
    }
    if (msgText) {
      msgText.innerHTML = alreadyInPreVoter
        ? 'Tick <strong>Register Voterlist</strong> to also print the <strong>Voterlist Form Record</strong> paper (Page 2) with dynamic QR, or press <strong>Enter</strong> / click <strong>Print</strong> for NID receipt only.'
        : 'Tick <strong>Register Voterlist</strong> to save to Pre-Voterlist DB &amp; print both the NID receipt (Page 1) and Voterlist QR slip (Page 2), or press <strong>Enter</strong> / click <strong>Print</strong> for NID only.';
    }
    if (voterCheck) voterCheck.checked = false;
    if (smartCardCheck) {
      smartCardCheck.checked = false;
      smartCardCheck.disabled = true;
      smartCardCheck.setAttribute('aria-disabled', 'true');
    }

    openModal('receiptPrintModal');
    const focusPrint = () => {
      if (printBtn) printBtn.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusPrint);
    setTimeout(focusPrint, 50);
  }

  function setupReceiptPrintModal() {
    const modal = $('receiptPrintModal');
    const printBtn = $('receiptPrintModalBtn');
    const closeBtn = $('receiptCloseModalBtn');
    const topCloseBtn = $('receiptCloseTopBtn');
    const voterCheck = $('optRegisterVoterlist');
    const errBox = $('receiptModalError');
    let receiptModalBusy = false;

    function closeReceiptModal() {
      closeModal('receiptPrintModal');
      if (receiptModalReturnToDashboard) showDashboardView(true);
    }

    if (closeBtn) closeBtn.addEventListener('click', closeReceiptModal);
    if (topCloseBtn) topCloseBtn.addEventListener('click', closeReceiptModal);
    if (voterCheck && errBox) {
      voterCheck.addEventListener('change', () => {
        errBox.textContent = '';
        errBox.classList.add('hidden');
      });
    }

    if (printBtn) {
      printBtn.addEventListener('click', async () => {
        if (receiptModalBusy) return;
        const registerVoterlist = Boolean(voterCheck && voterCheck.checked);
        let voterlistPrintHtml = '';

        if (errBox) {
          errBox.textContent = '';
          errBox.classList.add('hidden');
        }

        if (registerVoterlist) {
          receiptModalBusy = true;
          const prevLabel = printBtn.innerHTML;
          printBtn.disabled = true;
          printBtn.textContent = 'Saving Voterlist...';
          try {
            const fallbackReqNo = $('requestNumber')?.value || '';
            const payload = (lastSubmittedPreVoterPayload && lastSubmittedPreVoterPayload.requestNumber)
              ? lastSubmittedPreVoterPayload
              : {
                  requestNumber: fallbackReqNo,
                  applicantNameEn: getLabelText('applicantFullName'),
                  applicantNameNp: getLabelText('applicantFullNameLoc'),
                  dob: getLabelText('dob'),
                  dobLoc: getLabelText('dobLoc'),
                  mobilePhone: getLabelText('mobilePhone'),
                  citizenshipNo: getLabelText('ccNumberLoc')
                };
            const savedResult = await savePreVoterRecordPayload(payload);
            voterlistPrintHtml = savedResult.voterlistPrintHtml;
            showToast(`Saved to Pre-Voterlist · Dynamic QR ready (${savedResult.qrUrl})`);
          } catch (err) {
            const msg = `Pre-Voterlist save failed: ${err.message}`;
            if (errBox) {
              errBox.textContent = `${msg}. Please fix or retry, or untick "Register Voterlist" to print NID receipt only.`;
              errBox.classList.remove('hidden');
            }
            showToast(msg);
            return;
          } finally {
            receiptModalBusy = false;
            printBtn.disabled = false;
            printBtn.innerHTML = prevLabel;
          }
        }

        closeModal('receiptPrintModal');
        if (!lastReceiptHtml) {
          if (voterlistPrintHtml) {
            printReceiptDirectly(voterlistPrintHtml, { returnToDashboard: receiptModalReturnToDashboard });
          } else {
            showToast('Receipt HTML was unavailable for printing.');
            if (receiptModalReturnToDashboard) showDashboardView(true);
          }
          return;
        }
        if (voterlistPrintHtml) {
          printReceiptDirectly(lastReceiptHtml, {
            returnToDashboard: false,
            onAfterPrint: () => {
              showToast('Opening Voterlist Form Record print dialog...');
              printReceiptDirectly(voterlistPrintHtml, { returnToDashboard: receiptModalReturnToDashboard });
            }
          });
        } else {
          printReceiptDirectly(lastReceiptHtml, { returnToDashboard: receiptModalReturnToDashboard });
        }
      });
    }

    if (modal) {
      document.addEventListener('keydown', (e) => {
        if (modal.classList.contains('hidden')) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          closeReceiptModal();
          return;
        }
        if (e.key === 'Enter' && printBtn && !printBtn.disabled && !receiptModalBusy) {
          const active = document.activeElement;
          if (active === closeBtn || active === topCloseBtn) return;
          e.preventDefault();
          printBtn.click();
        }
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

  let dashDatePreset = '';
  let pvDatePreset = '';

  function recordMatchesNepaliDateFilter(rec, preset, rawFilterText = '') {
    const todayDt = new Date();
    const todayYmd = formatDateAscii(todayDt);
    const todayBs = NU.adToBs(todayYmd) || '';
    const yesterdayDt = new Date(todayDt);
    yesterdayDt.setDate(yesterdayDt.getDate() - 1);
    const yesterdayYmd = formatDateAscii(yesterdayDt);
    const yesterdayBs = NU.adToBs(yesterdayYmd) || '';

    const createdIso = getRecordCreatedAt(rec);
    const adCandidates = [
      createdIso ? String(createdIso).slice(0, 10) : '',
      rec.submittedAt ? String(rec.submittedAt).slice(0, 10) : '',
      rec.updatedAt ? String(rec.updatedAt).slice(0, 10) : '',
    ].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));

    const bsCandidates = [
      ...adCandidates.map((ymd) => NU.adToBs(ymd) || ''),
      NU.toAsciiDigits(rec.updatedBsDate || ''),
      NU.toAsciiDigits(rec.appointmentDateBs || ''),
    ].filter(Boolean);

    if (preset === 'today') {
      return adCandidates.includes(todayYmd) || (todayBs && bsCandidates.includes(todayBs));
    }
    if (preset === 'yesterday') {
      return adCandidates.includes(yesterdayYmd) || (yesterdayBs && bsCandidates.includes(yesterdayBs));
    }
    if (preset === 'week') {
      const sundayDt = new Date(todayDt.getFullYear(), todayDt.getMonth(), todayDt.getDate() - todayDt.getDay());
      const saturdayDt = new Date(sundayDt);
      saturdayDt.setDate(sundayDt.getDate() + 6);
      const startYmd = formatDateAscii(sundayDt);
      const endYmd = formatDateAscii(saturdayDt);
      return adCandidates.some((ymd) => ymd >= startYmd && ymd <= endYmd);
    }
    if (preset === 'month') {
      const monthPrefix = todayBs ? todayBs.slice(0, 7) : todayYmd.slice(0, 7);
      return bsCandidates.some((bs) => bs.startsWith(monthPrefix));
    }

    const ascii = NU.toAsciiDigits(rawFilterText || '').trim();
    if (ascii.length >= 4) {
      const allBs = [...bsCandidates, NU.toAsciiDigits(rec.dobLoc || '')];
      return allBs.some((d) => d && d.includes(ascii));
    }
    return true;
  }

  function renderDashboard() {
    const records = loadStudioRecords();
    const query = ($('dashboardSearchInput') ? $('dashboardSearchInput').value : '').trim().toLowerCase();
    const dateFilterRaw = $('dashDateFilterBs') ? $('dashDateFilterBs').value : '';
    const sortMode = $('dashSortSelect') ? $('dashSortSelect').value : 'newest';

    let filtered = records.filter((r) => {
      if (pendingUniversalPin && pendingUniversalPin.source === 'records') {
        return String(r.id) === String(pendingUniversalPin.id);
      }
      if (dashStatusFilter === 'sifarish' && !isSifarishRecord(r)) return false;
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

      if (!recordMatchesNepaliDateFilter(r, dashDatePreset, dateFilterRaw)) {
        return false;
      }

      return true;
    });

    filtered.sort((a, b) => {
      const aDone = a.status === 'submitted' ? 1 : 0;
      const bDone = b.status === 'submitted' ? 1 : 0;
      if (sortMode === 'dateDesc') {
        if (aDone !== bDone) return aDone - bDone;
        return getRecordSortableBsDate(b).localeCompare(getRecordSortableBsDate(a));
      }
      if (sortMode === 'dateAsc') {
        if (aDone !== bDone) return aDone - bDone;
        return getRecordSortableBsDate(a).localeCompare(getRecordSortableBsDate(b));
      }
      if (aDone !== bDone) return aDone - bDone;
      const bKey = String(b.updatedAt || getRecordCreatedAt(b) || '');
      const aKey = String(a.updatedAt || getRecordCreatedAt(a) || '');
      return bKey.localeCompare(aKey);
    });

    const allDraftCount = records.filter((r) => r.status === 'draft').length;
    const allSubmittedCount = records.filter((r) => r.status === 'submitted').length;
    const allSifarishCount = records.filter(isSifarishRecord).length;

    if ($('dashboardBadge')) $('dashboardBadge').textContent = String(records.length);
    if ($('dashTotalCount')) $('dashTotalCount').textContent = String(records.length);
    if ($('dashTabAllCount')) $('dashTabAllCount').textContent = String(records.length);
    if ($('dashDraftCount')) $('dashDraftCount').textContent = String(allDraftCount);
    if ($('dashSubmittedCount')) $('dashSubmittedCount').textContent = String(allSubmittedCount);
    if ($('draftBadgeCount')) $('draftBadgeCount').textContent = String(allDraftCount);
    if ($('submittedBadgeCount')) $('submittedBadgeCount').textContent = String(allSubmittedCount);
    if ($('sifarishBadgeCount')) $('sifarishBadgeCount').textContent = String(allSifarishCount);
    if ($('dashAnalysisCount')) {
      $('dashAnalysisCount').textContent = String(countRecordsForToday(records, 'records'));
    }

    const tbody = $('unifiedRecordsBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    const visibleColumns = normalizeTableColumns(uiPrefs.tableColumns);
    const recBtnPrefs = normalizeActionButtons(uiPrefs.actionButtons).records;
    const showRecordActionsCol = RECORD_ACTION_BUTTONS.some(({ key }) => Boolean(recBtnPrefs[key])) || filtered.some(isSifarishRecord);
    const tableHead = $('unifiedRecordsHead');
    if (tableHead) {
      tableHead.innerHTML = `<tr>${bulkSelectMode ? '<th scope="col" class="bulk-select-cell"><input type="checkbox" id="selectVisibleRecords" aria-label="Select visible records" /></th>' : ''}${visibleColumns.map((key) => {
        const column = TABLE_COLUMNS.find((item) => item.key === key);
        return `<th scope="col" data-column="${key}">${escapeHtml(column ? column.label : key)}</th>`;
      }).join('')}${showRecordActionsCol ? '<th scope="col" data-column="actions">Actions</th>' : ''}</tr>`;
    }

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="${visibleColumns.length + Number(showRecordActionsCol) + Number(bulkSelectMode)}" class="dash-empty-row">No records match these filters. Start a new enrollment from the Form tab.</td></tr>`;
      updateBulkSelectionUi();
      return;
    }

    filtered.forEach((rec) => {
      const isDone = rec.status === 'submitted';
      const isSifarish = isSifarishRecord(rec);
      const tr = document.createElement('tr');
      const fullName = rec.applicantNameEn || rec.applicantNameNp || '(Unnamed)';
      const isPinTarget = pendingUniversalPin && pendingUniversalPin.source === 'records' && String(rec.id) === String(pendingUniversalPin.id);
      tr.className = `record-row ${isDone ? 'status-row-done' : 'status-row-draft'}${isSifarish ? ' sifarish-row' : ''}${isPinTarget ? ' us-jumped-target' : ''}`;
      tr.dataset.recordStatus = isDone ? 'done' : 'in-progress';
      tr.dataset.recordType = isSifarish ? 'sifarish' : 'standard';
      const actionsHtml = showRecordActionsCol
        ? `<td data-column="actions" class="record-actions-cell">
          ${recBtnPrefs.edit ? '<button type="button" class="btn-primary btn-sm dash-edit-btn">Edit</button>' : ''}
          ${isSifarish ? '<button type="button" class="btn-secondary btn-sm dash-sifarish-print-btn" title="Print Sifarish draft">Print</button>' : ''}
          ${isDone && recBtnPrefs.receipt ? '<button type="button" class="btn-secondary btn-sm dash-receipt-btn">Print</button>' : ''}
          ${isSifarish ? '<button type="button" class="btn-success btn-sm dash-complete-btn">Complete it</button>' : ''}
          ${recBtnPrefs.view ? '<button type="button" class="btn-secondary btn-sm dash-view-btn">View Details</button>' : ''}
          ${recBtnPrefs.updates ? '<button type="button" class="btn-secondary btn-sm dash-updates-btn">Updates</button>' : ''}
          ${isDone && recBtnPrefs.prevoter ? '<button type="button" class="btn-secondary btn-sm dash-prevoter-btn" title="Add to Pre Voterlist &amp; print Voterlist slip">+ Pre Voterlist</button>' : ''}
          ${recBtnPrefs.delete ? '<button type="button" class="btn-outline btn-sm dash-delete-btn" title="Delete record">Delete</button>' : ''}
        </td>`
        : '';
      tr.innerHTML = `${bulkSelectMode ? `<td class="bulk-select-cell"><input type="checkbox" class="record-select-checkbox" data-record-id="${escapeHtml(rec.id)}" aria-label="Select ${escapeHtml(fullName)}" ${selectedRecordIds.has(String(rec.id)) ? 'checked' : ''} /></td>` : ''}${visibleColumns.map((key) => `<td data-column="${key}">${getRecordColumnValue(rec, key)}</td>`).join('')}${actionsHtml}`;

      tr.querySelector('.dash-view-btn')?.addEventListener('click', () => renderRecordDetails(rec));
      tr.querySelector('.dash-edit-btn')?.addEventListener('click', () => editRecordWithNewReference(rec));
      tr.querySelector('.dash-complete-btn')?.addEventListener('click', (event) => {
        event.stopPropagation();
        void completeSifarishRecord(rec, event.currentTarget);
      });
      tr.querySelector('.dash-sifarish-print-btn')?.addEventListener('click', (event) => {
        event.stopPropagation();
        void printSifarishSample(rec.formData || {});
      });
      tr.querySelector('.dash-updates-btn')?.addEventListener('click', () => renderRecordDetailsView(rec, 'updates'));
      tr.querySelector('.record-select-checkbox')?.addEventListener('change', (event) => {
        const id = String(rec.id);
        if (event.currentTarget.checked) selectedRecordIds.add(id);
        else selectedRecordIds.delete(id);
        updateBulkSelectionUi();
      });

      const recBtn = tr.querySelector('.dash-receipt-btn');
      if (recBtn) {
        recBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          const fd = rec.formData && typeof rec.formData === 'object' ? rec.formData : {};
          const receiptSource = (rec.receiptHtml && String(rec.receiptHtml).trim())
            ? rec.receiptHtml
            : buildClientFallbackReceiptHtml(rec.requestNumber || '', fd);
          printReceiptDirectly(receiptSource, { returnToDashboard: false });
        });
      }

      const pvAddBtn = tr.querySelector('.dash-prevoter-btn');
      if (pvAddBtn) {
        pvAddBtn.addEventListener('click', async (event) => {
          event.stopPropagation();
          const btn = event.currentTarget || pvAddBtn;
          const prevLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Checking...';
          try {
            const payload = buildPreVoterPayloadFromRecord(rec);
            await checkPreVoterCitizenshipNo(payload.citizenshipNo);
            const confirmed = await showAppDialog({
              title: 'Add to Pre Voterlist?',
              message: `Confirm you want to add ${fullName} (Ref ${rec.requestNumber || '—'}) to Pre Voterlist and print the Voterlist paper.`,
              confirmLabel: 'Confirm & Print',
              cancelLabel: 'Cancel'
            });
            if (!confirmed) return;

            btn.textContent = 'Adding...';
            const savedResult = await savePreVoterRecordPayload(payload);
            showToast('Added to Pre Voterlist · Printing Voterlist slip...');
            isDirectPrinting = false;
            printReceiptDirectly(savedResult.voterlistPrintHtml, { returnToDashboard: false });
          } catch (err) {
            await showAppDialog({
              title: 'Could not add to Pre Voterlist',
              message: err.message || 'An unexpected error occurred while adding this record.',
              confirmLabel: 'Close'
            });
          } finally {
            btn.disabled = false;
            btn.textContent = prevLabel;
          }
        });
      }

      tr.querySelector('.dash-delete-btn')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const password = await confirmDeleteWithPassword({
          title: 'Delete this record?',
          message: `Permanently remove ${fullName} (${rec.requestNumber})? This cannot be undone.`,
          confirmLabel: 'Delete permanently',
          cancelLabel: 'Keep record',
          tone: 'danger'
        });
        if (!password) return;
        button.disabled = true;
        try {
          await StudioStorageAdapter.deleteRecordFromDb(rec.id, password);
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
    const password = await confirmDeleteWithPassword({
      title: `Delete ${targets.length} selected records?`,
      message: 'These records will be permanently removed from the database and this device.',
      confirmLabel: `Delete ${targets.length} records`,
      cancelLabel: 'Keep records',
      tone: 'danger'
    });
    if (!password) return;

    const failedIds = new Set();
    const deletedIds = new Set();
    let deletedCount = 0;
    for (const record of targets) {
      try {
        await StudioStorageAdapter.deleteRecordFromDb(record.id, password);
        selectedRecordIds.delete(String(record.id));
        deletedIds.add(String(record.id));
        deletedCount++;
      } catch (error) {
        failedIds.add(String(record.id));
        showToast(`Could not delete ${record.requestNumber}: ${error.message}`);
        if (error.status === 401) break;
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

  // ==================== PRE-VOTERLIST REGISTRY & UNIVERSAL MODAL ====================
  function upsertPreVoterCacheItem(record) {
    if (!record) return;
    const targetId = String(record.id || record._id || '');
    const idx = preVoterRecordsCache.findIndex((item) =>
      (targetId && String(item.id || item._id || '') === targetId) ||
      (record.requestNumber && item.requestNumber === record.requestNumber)
    );
    if (idx >= 0) {
      preVoterRecordsCache[idx] = { ...preVoterRecordsCache[idx], ...record, id: targetId || preVoterRecordsCache[idx].id };
    } else {
      preVoterRecordsCache.unshift({ ...record, id: targetId });
    }
    invalidateAnalysisCache();
    savePreVoterCacheToStorage(preVoterRecordsCache);
  }

  function setPreVoterStatusFilter(filter) {
    pvStatusFilter = ['all', 'pending_nin', 'nin_updated'].includes(filter) ? filter : 'all';
    document.querySelectorAll('#pvStatusTabs .dash-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pvFilter === pvStatusFilter);
    });
    renderPreVoterlist();
  }

  async function loadPreVoterlistRecordsFromDb({ silent = false } = {}) {
    try {
      const resp = await apiFetch('/api/prevoterlist', { cache: 'no-store' });
      const rawText = await resp.text();
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!resp.ok || !data.ok || !Array.isArray(data.records)) {
        throw new Error(data.error || `Could not load Pre Voterlist (HTTP ${resp.status}).`);
      }
      const prevSvgById = new Map(
        preVoterRecordsCache
          .filter((r) => r && r.id && r.qrSvg)
          .map((r) => [String(r.id), r.qrSvg])
      );
      preVoterRecordsCache = data.records.map((rec) => {
        const id = String(rec.id || rec._id || '');
        return {
          ...rec,
          id,
          qrSvg: prevSvgById.get(id) || rec.qrSvg || '',
        };
      });
      invalidateAnalysisCache();
      savePreVoterCacheToStorage(preVoterRecordsCache);
      renderPreVoterlist();
      return true;
    } catch (err) {
      if (!silent) showToast(`Pre Voterlist sync error: ${err.message}`);
      renderPreVoterlist();
      return false;
    }
  }

  function formatPreVoterHistoryHtml(record) {
    const updates = Array.isArray(record && record.updates) ? record.updates : [];
    if (!updates.length) {
      return '<p class="record-details-empty">Initial registration recorded. Any edit or NID / NIN update will appear here.</p>';
    }
    return `<ol class="record-history-timeline">${updates.map((u, idx) => {
      const fields = Array.isArray(u.changedFields) ? u.changedFields : [];
      const actorDevice = getUpdateDeviceAudit(u);
      const actorName = getDeviceAuditLabel(actorDevice);
      const actorLabel = actorDevice && actorDevice.deviceId ? 'Signed-in device' : 'Update source';
      const changesHtml = fields.length
        ? `<div class="record-history-changes">${fields.map((f) => `<span>${escapeHtml(f)}</span>`).join('')}</div>`
        : '<p class="record-history-no-changes">Initial Pre-Voterlist record created</p>';
      return `<li class="record-history-entry">
        <span class="record-history-marker">${idx === 0 ? '●' : '○'}</span>
        <article>
          <div class="record-history-meta">
            <strong>${escapeHtml(u.action || 'Record updated')}</strong>
            <time>${escapeHtml(formatRecordDate(u.at))}</time>
          </div>
          <div class="record-history-device"><span>${actorLabel}</span><strong>${escapeHtml(actorName)}</strong></div>
          ${changesHtml}
        </article>
      </li>`;
    }).join('')}</ol>`;
  }

  function renderPreVoterModalState(record, qrSvg = '') {
    if (!record) return;
    activePreVoterRecord = { ...record, qrSvg: qrSvg || record.qrSvg || '' };
    const hasNin = Boolean(String(record.ninNumber || '').trim());
    const fullName = record.applicantNameEn || record.applicantNameNp || 'Pre-Voterlist Record';
    if ($('pvModalTitle')) $('pvModalTitle').textContent = fullName;
    if ($('pvModalSubtitle')) {
      $('pvModalSubtitle').textContent = `Reference ${record.requestNumber || '—'} · ${hasNin ? `NIN ${record.ninNumber}` : 'NIN pending'} · Updated ${formatRecordDate(record.updatedAt)}`;
    }
    const badge = $('pvModalNinStatusBadge');
    if (badge) {
      badge.className = `status-pill ${hasNin ? 'nin-updated' : 'nin-pending'}`;
      badge.textContent = hasNin ? 'NIN Updated' : 'NIN Not Entered';
    }
    const serverStatusBadge = $('pvModalServerStatusBadge');
    const serverRegistered = isVoterlistServerRegistered(record);
    if (serverStatusBadge) {
      serverStatusBadge.className = `status-pill ${serverRegistered ? 'nin-updated' : 'nin-pending'}`;
      serverStatusBadge.textContent = serverRegistered ? 'Server Done' : 'Server Not Done';
    }
    if ($('pvFieldNinNumber')) $('pvFieldNinNumber').value = formatNinDigits(record.ninNumber || '') || record.ninNumber || '';
    if ($('pvFieldNameEn')) $('pvFieldNameEn').value = record.applicantNameEn || '';
    if ($('pvFieldNameNp')) $('pvFieldNameNp').value = record.applicantNameNp || '';
    if ($('pvFieldDobLoc')) $('pvFieldDobLoc').value = record.dobLoc || '';
    if ($('pvFieldDob')) $('pvFieldDob').value = record.dob || '';
    if ($('pvFieldMobile')) $('pvFieldMobile').value = record.mobilePhone || '';
    if ($('pvFieldCitizenshipNo')) $('pvFieldCitizenshipNo').value = record.citizenshipNo || '';
    if ($('pvFieldUpdateNote')) $('pvFieldUpdateNote').value = '';
    if ($('pvModalHistory')) $('pvModalHistory').innerHTML = formatPreVoterHistoryHtml(record);

    const qrHref = getPreVoterPublicQrUrl(record);
    if ($('pvModalVisitQrLink')) $('pvModalVisitQrLink').href = qrHref;
  }

  async function openPreVoterlistModal(rec) {
    if (!rec) return;
    const statusBanner = $('pvModalStatusBanner');
    if (statusBanner) {
      statusBanner.textContent = '';
      statusBanner.classList.add('hidden');
      statusBanner.classList.remove('is-error', 'is-success');
    }
    renderPreVoterModalState(rec, rec.qrSvg || '');
    openModal('preVoterlistModal');

    if (rec.id) {
      try {
        const resp = await apiFetch(`/api/prevoterlist?id=${encodeURIComponent(rec.id)}`, { cache: 'no-store' });
        const data = await resp.json();
        if (resp.ok && data.ok && data.record) {
          const fresh = { ...data.record, qrSvg: data.qrSvg || '' };
          upsertPreVoterCacheItem(fresh);
          if (activePreVoterRecord && String(activePreVoterRecord.id) === String(fresh.id)) {
            renderPreVoterModalState(fresh, fresh.qrSvg);
          }
          renderPreVoterlist();
        }
      } catch {
        // Keep cached view visible even if background refresh fails
      }
    }
  }

  async function savePreVoterlistModalChanges() {
    if (!activePreVoterRecord || !activePreVoterRecord.id) return;
    const saveBtn = $('pvModalSaveBtn');
    const statusBanner = $('pvModalStatusBanner');
    const prevText = saveBtn ? saveBtn.textContent : 'Save Changes & Track';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
    }
    if (statusBanner) {
      statusBanner.classList.add('hidden');
      statusBanner.classList.remove('is-error', 'is-success');
    }
    try {
      const rawNinInput = ($('pvFieldNinNumber')?.value || '').trim();
      const ninDigits = rawNinInput.replace(/\D/g, '');
      if (rawNinInput && ninDigits.length !== 10) {
        throw new Error('NID / NIN number must be exactly 10 digits (e.g. 199-018-866-8).');
      }
      const formattedNin = rawNinInput ? formatNinDigits(ninDigits) : '';
      if ($('pvFieldNinNumber') && formattedNin) {
        $('pvFieldNinNumber').value = formattedNin;
      }
      const payload = {
        id: activePreVoterRecord.id,
        ninNumber: formattedNin,
        applicantNameEn: ($('pvFieldNameEn')?.value || '').trim().toUpperCase(),
        applicantNameNp: ($('pvFieldNameNp')?.value || '').trim(),
        dobLoc: ($('pvFieldDobLoc')?.value || '').trim(),
        dob: ($('pvFieldDob')?.value || '').trim(),
        mobilePhone: ($('pvFieldMobile')?.value || '').trim(),
        citizenshipNo: ($('pvFieldCitizenshipNo')?.value || '').trim(),
        note: ($('pvFieldUpdateNote')?.value || '').trim(),
      };
      const resp = await apiFetch('/api/prevoterlist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.record) {
        throw new Error(data.error || `Failed to save changes (HTTP ${resp.status}).`);
      }
      const updated = { ...data.record, qrSvg: data.qrSvg || activePreVoterRecord.qrSvg || '' };
      upsertPreVoterCacheItem(updated);
      renderPreVoterModalState(updated, updated.qrSvg);
      renderPreVoterlist();
      if (statusBanner) {
        statusBanner.textContent = 'Saved updates to Pre-Voterlist database and recorded in Update History.';
        statusBanner.classList.add('is-success');
        statusBanner.classList.remove('hidden');
      }
      showToast('Pre-Voterlist record updated.');
    } catch (err) {
      if (statusBanner) {
        statusBanner.textContent = err.message || 'Could not save Pre-Voterlist updates.';
        statusBanner.classList.add('is-error');
        statusBanner.classList.remove('hidden');
      }
      showToast(err.message || 'Could not update Pre-Voterlist record.');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = prevText;
      }
    }
  }

  async function printPreVoterRecordSlip(rec, buttonEl) {
    if (!rec) return;
    let svg = rec.qrSvg || '';
    let latestRec = rec;
    const prevLabel = buttonEl ? buttonEl.textContent : '';
    if (!svg && rec.id) {
      if (buttonEl) {
        buttonEl.disabled = true;
        buttonEl.textContent = 'Preparing...';
      }
      try {
        const resp = await apiFetch(`/api/prevoterlist?id=${encodeURIComponent(rec.id)}`, { cache: 'no-store' });
        const data = await resp.json();
        if (resp.ok && data.ok) {
          svg = data.qrSvg || '';
          if (data.record) {
            latestRec = { ...data.record, qrSvg: svg };
            upsertPreVoterCacheItem(latestRec);
          }
        }
      } catch {
        // Fallback to printing with existing record data
      } finally {
        if (buttonEl) {
          buttonEl.disabled = false;
          buttonEl.textContent = prevLabel;
        }
      }
    }
    const html = buildStandaloneVoterlistPrintHtml(latestRec, svg);
    printReceiptDirectly(html, { returnToDashboard: false });
  }

  async function deletePreVoterlistRecord(rec, buttonEl) {
    if (!rec || !rec.id) return;
    const fullName = rec.applicantNameEn || rec.applicantNameNp || '(Unnamed)';
    const password = await confirmDeleteWithPassword({
      title: 'Delete this Pre-Voterlist record?',
      message: `Permanently remove ${fullName} (Ref ${rec.requestNumber || '—'}) from Pre Voterlist? Its dynamic QR link will stop working. This cannot be undone.`,
      confirmLabel: 'Delete permanently',
      cancelLabel: 'Keep record',
      tone: 'danger'
    });
    if (!password) return;

    if (buttonEl) buttonEl.disabled = true;
    try {
      const resp = await apiFetch(`/api/prevoterlist?id=${encodeURIComponent(rec.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Could not delete record (HTTP ${resp.status}).`);
      }
      preVoterRecordsCache = preVoterRecordsCache.filter((item) => String(item.id) !== String(rec.id));
      invalidateAnalysisCache();
      savePreVoterCacheToStorage(preVoterRecordsCache);
      if (activePreVoterRecord && String(activePreVoterRecord.id) === String(rec.id)) {
        closeModal('preVoterlistModal');
        activePreVoterRecord = null;
      }
      renderPreVoterlist();
      showToast('Pre-Voterlist record permanently deleted.');
    } catch (err) {
      if (buttonEl) buttonEl.disabled = false;
      showToast(`Delete failed: ${err.message}`);
    }
  }

  function renderPreVoterlist() {
    const list = Array.isArray(preVoterRecordsCache) ? preVoterRecordsCache : [];
    const totalCount = list.length;
    const updatedCount = list.filter((record) =>
      isVoterlistServerRegistered(record) && Boolean(String(record.ninNumber || '').trim())
    ).length;
    const pendingCount = totalCount - updatedCount;

    if ($('preVoterlistBadge')) $('preVoterlistBadge').textContent = String(totalCount);
    if ($('pvTotalCount')) $('pvTotalCount').textContent = String(totalCount);
    if ($('pvPendingCount')) $('pvPendingCount').textContent = String(pendingCount);
    if ($('pvUpdatedCount')) $('pvUpdatedCount').textContent = String(updatedCount);
    if ($('pvTabAllCount')) $('pvTabAllCount').textContent = String(totalCount);
    if ($('pvTabPendingCount')) $('pvTabPendingCount').textContent = String(pendingCount);
    if ($('pvTabUpdatedCount')) $('pvTabUpdatedCount').textContent = String(updatedCount);
    if ($('pvAnalysisCount')) {
      $('pvAnalysisCount').textContent = String(countRecordsForToday(list, 'prevoterlist'));
    }

    const tbody = $('preVoterlistTableBody');
    if (!tbody) return;

    const query = ($('pvSearchInput')?.value || '').trim().toLowerCase();
    const qAscii = NU.toAsciiDigits(query);
    const pvDateRaw = $('pvDateFilterBs') ? $('pvDateFilterBs').value : '';
    const sortMode = $('pvSortSelect')?.value || 'recent';

    const filtered = list.filter((r) => {
      if (pendingUniversalPin && pendingUniversalPin.source === 'prevoterlist') {
        return String(r.id || r._id) === String(pendingUniversalPin.id);
      }
      const hasNin = Boolean(String(r.ninNumber || '').trim());
      const isComplete = isVoterlistServerRegistered(r) && hasNin;
      if (pvStatusFilter === 'pending_nin' && isComplete) return false;
      if (pvStatusFilter === 'nin_updated' && !isComplete) return false;
      if (query) {
        const hay = [
          r.requestNumber,
          r.ninNumber,
          r.applicantNameEn,
          r.applicantNameNp,
          r.mobilePhone,
          r.dob,
          r.dobLoc,
          NU.toAsciiDigits(r.dobLoc || ''),
          r.citizenshipNo,
          NU.toAsciiDigits(r.citizenshipNo || ''),
        ].join(' ').toLowerCase();
        if (!hay.includes(query) && !hay.includes(qAscii)) return false;
      }
      if (!recordMatchesNepaliDateFilter(r, pvDatePreset, pvDateRaw)) {
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const aHas = isVoterlistServerRegistered(a) && Boolean(String(a.ninNumber || '').trim());
      const bHas = isVoterlistServerRegistered(b) && Boolean(String(b.ninNumber || '').trim());
      if (sortMode === 'nameAsc') {
        if (aHas !== bHas) return aHas ? 1 : -1;
        return String(a.applicantNameEn || '').localeCompare(String(b.applicantNameEn || ''));
      }
      if (sortMode === 'oldest') {
        if (aHas !== bHas) return aHas ? 1 : -1;
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      }
      if (aHas !== bHas) return aHas ? 1 : -1;
      return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
    });

    if ($('pvVisibleCount')) $('pvVisibleCount').textContent = String(filtered.length);
    const pvBtnPrefs = normalizeActionButtons(uiPrefs.actionButtons).prevoterlist;
    const showPvActionsCol = PREVOTER_ACTION_BUTTONS.some(({ key }) => Boolean(pvBtnPrefs[key]));
    if ($('pvActionsColHead')) $('pvActionsColHead').classList.toggle('hidden', !showPvActionsCol);
    tbody.innerHTML = '';

    if (!filtered.length) {
      const msg = totalCount === 0
        ? 'No Pre-Voterlist records yet. Tick "Register Voterlist" when printing an enrollment receipt.'
        : 'No Pre-Voterlist records match the current filter.';
      tbody.innerHTML = `<tr><td colspan="${6 + Number(showPvActionsCol)}" class="dash-empty-row">${escapeHtml(msg)}</td></tr>`;
      return;
    }

    filtered.forEach((rec) => {
      const hasNin = Boolean(String(rec.ninNumber || '').trim());
      const isComplete = isVoterlistServerRegistered(rec) && hasNin;
      const createdIso = rec.createdAt || rec.updatedAt || '';
      const updatedIso = rec.updatedAt || rec.createdAt || '';
      const tr = document.createElement('tr');
      const isPinTarget = pendingUniversalPin && pendingUniversalPin.source === 'prevoterlist' && String(rec.id || rec._id) === String(pendingUniversalPin.id);
      tr.className = `record-row pv-record-row ${isComplete ? 'pv-row-updated status-row-done' : 'pv-row-pending status-row-draft'}${isPinTarget ? ' us-jumped-target' : ''}`;
      const qrHref = getPreVoterPublicQrUrl(rec);
      const dobSecondary = [rec.mobilePhone, rec.citizenshipNo && `CC: ${rec.citizenshipNo}`].filter(Boolean).join(' · ') || '—';
      const pvActionsHtml = showPvActionsCol
        ? `<td class="record-actions-cell">
          ${pvBtnPrefs.view ? '<button type="button" class="btn-secondary btn-sm pv-view-btn">View Details</button>' : ''}
          ${pvBtnPrefs.edit ? '<button type="button" class="btn-primary btn-sm pv-open-btn">Edit</button>' : ''}
          ${pvBtnPrefs.print ? '<button type="button" class="btn-secondary btn-sm pv-print-btn">Print</button>' : ''}
          ${pvBtnPrefs.qr ? `<a href="${escapeHtml(qrHref)}" target="_blank" rel="noopener noreferrer" class="btn-secondary btn-sm pv-action-link pv-visit-qr-btn">QR ↗</a>` : ''}
          ${pvBtnPrefs.delete ? '<button type="button" class="btn-outline btn-sm pv-delete-btn" title="Delete Pre-Voterlist record">Delete</button>' : ''}
        </td>`
        : '';

      tr.innerHTML = `
        <td><span class="ref-code-badge">${escapeHtml(rec.requestNumber || '—')}</span></td>
        <td>
          <div class="table-primary-value">${escapeHtml(rec.applicantNameEn || '(Unnamed)')}</div>
          ${rec.applicantNameNp ? `<div class="table-secondary-value">${escapeHtml(rec.applicantNameNp)}</div>` : ''}
        </td>
        <td>
          <span class="status-pill ${isComplete ? 'nin-updated' : 'nin-pending'}">${isComplete ? 'Server Registered' : 'Registration Pending'}</span>
          <div class="table-secondary-value">${hasNin ? 'NIN Updated' : 'NIN Pending'}</div>
          ${hasNin ? `<span class="pv-nin-code">${escapeHtml(rec.ninNumber)}</span>` : ''}
        </td>
        <td>
          <div class="table-primary-value">${escapeHtml(rec.dobLoc || rec.dob || '—')}</div>
          <div class="table-secondary-value">${escapeHtml(dobSecondary)}</div>
        </td>
        <td>${formatDateWithDaysAgoCell(createdIso)}</td>
        <td>${formatDateWithDaysAgoCell(updatedIso)}</td>
        ${pvActionsHtml}`;

      tr.querySelector('.pv-open-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void openPreVoterlistModal(rec);
      });
      tr.querySelector('.pv-view-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        renderPreVoterDetailsView(rec);
      });
      tr.querySelector('.pv-visit-qr-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
      });
      tr.querySelector('.pv-print-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void printPreVoterRecordSlip(rec, e.currentTarget);
      });
      tr.querySelector('.pv-delete-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void deletePreVoterlistRecord(rec, e.currentTarget);
      });

      tbody.appendChild(tr);
    });
  }

  let activeAnalysisSource = 'records';

  function getRecordAnalyticsDateInfo(rec, sourceType) {
    const iso = sourceType === 'prevoterlist'
      ? (rec && (rec.createdAt || rec.updatedAt || ''))
      : ((rec && getRecordCreatedAt(rec)) || '');
    let adYmd = '';
    if (iso) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(iso).trim())) {
        adYmd = String(iso).trim();
      } else {
        const dt = new Date(iso);
        if (!Number.isNaN(dt.getTime())) adYmd = formatDateAscii(dt);
        else if (/^\d{4}-\d{2}-\d{2}/.test(String(iso))) adYmd = String(iso).slice(0, 10);
      }
    }
    let bsYmd = adYmd ? (NU.adToBs(adYmd) || '') : '';
    if (!bsYmd && rec) {
      const fb = NU.toAsciiDigits(rec.updatedBsDate || rec.bsDate || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(fb)) bsYmd = fb;
    }
    const bsParts = bsYmd ? bsYmd.split('-').map(Number) : [];
    const isDone = sourceType === 'prevoterlist'
      ? Boolean(rec && isVoterlistServerRegistered(rec) && String(rec.ninNumber || '').trim())
      : Boolean(rec && rec.status === 'submitted');
    return {
      adYmd,
      bsYmd,
      bsYear: bsParts[0] || 0,
      bsMonth: bsParts[1] || 0,
      isDone
    };
  }

  function countRecordsForToday(list, sourceType) {
    if (!Array.isArray(list) || !list.length) return 0;
    const todayAd = formatDateAscii(new Date());
    const todayBs = NU.adToBs(todayAd) || '';
    let count = 0;
    list.forEach((rec) => {
      const info = getRecordAnalyticsDateInfo(rec, sourceType);
      if ((info.adYmd && info.adYmd === todayAd) || (todayBs && info.bsYmd === todayBs)) {
        count += 1;
      }
    });
    return count;
  }

  function computeAnalysisSnapshot(source) {
    const nidRecords = loadStudioRecords();
    const pvRecords = Array.isArray(preVoterRecordsCache) ? preVoterRecordsCache : [];
    const todayDt = new Date();
    const todayAd = formatDateAscii(todayDt);
    const todayBs = NU.adToBs(todayAd) || '2083-08-19';
    const sig = `${source}|${todayAd}|${nidRecords.length}:${nidRecords[0]?.updatedAt || ''}|${pvRecords.length}:${pvRecords[0]?.updatedAt || ''}`;
    if (analysisSnapshotCache.signature === sig && analysisSnapshotCache.data) {
      return analysisSnapshotCache.data;
    }

    const items = [];
    if (source === 'records' || source === 'combined') {
      nidRecords.forEach((r) => items.push(getRecordAnalyticsDateInfo(r, 'records')));
    }
    if (source === 'prevoterlist' || source === 'combined') {
      pvRecords.forEach((r) => items.push(getRecordAnalyticsDateInfo(r, 'prevoterlist')));
    }

    const [curBsYear, curBsMonth] = todayBs.split('-').map(Number);
    const prevBsMonthYear = curBsMonth === 1 ? curBsYear - 1 : curBsYear;
    const prevBsMonthNum = curBsMonth === 1 ? 12 : curBsMonth - 1;
    const prevBsYear = curBsYear - 1;

    const sundayDt = new Date(todayDt.getFullYear(), todayDt.getMonth(), todayDt.getDate() - todayDt.getDay());
    const saturdayDt = new Date(sundayDt);
    saturdayDt.setDate(sundayDt.getDate() + 6);
    const weekStartYmd = formatDateAscii(sundayDt);
    const weekEndYmd = formatDateAscii(saturdayDt);
    const weekStartBs = NU.adToBs(weekStartYmd) || weekStartYmd;
    const weekEndBs = NU.adToBs(weekEndYmd) || weekEndYmd;

    const bsMonthName = (m) => (NU.BS_MONTH_NAMES_NP && NU.BS_MONTH_NAMES_NP[m - 1]) || String(m);

    const summary = {
      todayCount: 0,
      todaySub: `BS ${NU.toDevanagariDigits(todayBs)}`,
      weekCount: 0,
      weekSub: `${NU.toDevanagariDigits(weekStartBs.slice(5))} – ${NU.toDevanagariDigits(weekEndBs.slice(5))}`,
      thisMonthCount: 0,
      thisMonthSub: `${bsMonthName(curBsMonth)} ${NU.toDevanagariDigits(curBsYear)}`,
      prevMonthCount: 0,
      prevMonthSub: `${bsMonthName(prevBsMonthNum)} ${NU.toDevanagariDigits(prevBsMonthYear)}`,
      thisYearCount: 0,
      thisYearSub: `${NU.toDevanagariDigits(curBsYear)} BS (${curBsYear})`,
      prevYearCount: 0,
      prevYearSub: `${NU.toDevanagariDigits(prevBsYear)} BS (${prevBsYear})`
    };

    const byAdDay = new Map();
    const byBsMonth = new Map();
    const byBsYear = new Map();
    const bump = (map, key, isDone) => {
      if (!key) return;
      const cur = map.get(key) || { total: 0, done: 0, pending: 0 };
      cur.total += 1;
      if (isDone) cur.done += 1;
      else cur.pending += 1;
      map.set(key, cur);
    };

    items.forEach((info) => {
      if ((info.adYmd && info.adYmd === todayAd) || (todayBs && info.bsYmd === todayBs)) {
        summary.todayCount += 1;
      }
      if (info.adYmd && info.adYmd >= weekStartYmd && info.adYmd <= weekEndYmd) {
        summary.weekCount += 1;
      }
      if (info.bsYear === curBsYear && info.bsMonth === curBsMonth) {
        summary.thisMonthCount += 1;
      }
      if (info.bsYear === prevBsMonthYear && info.bsMonth === prevBsMonthNum) {
        summary.prevMonthCount += 1;
      }
      if (info.bsYear === curBsYear) summary.thisYearCount += 1;
      if (info.bsYear === prevBsYear) summary.prevYearCount += 1;

      if (info.adYmd) bump(byAdDay, info.adYmd, info.isDone);
      if (info.bsYear && info.bsMonth) {
        bump(byBsMonth, `${info.bsYear}-${String(info.bsMonth).padStart(2, '0')}`, info.isDone);
      }
      if (info.bsYear) bump(byBsYear, String(info.bsYear), info.isDone);
    });

    // Build 12 Days: previous at top (11 days ago) -> Today at bottom (offset 0)
    const days12 = [];
    for (let offset = 11; offset >= 0; offset--) {
      const dt = new Date(todayDt.getFullYear(), todayDt.getMonth(), todayDt.getDate() - offset);
      const ymd = formatDateAscii(dt);
      const bs = NU.adToBs(ymd) || ymd;
      const bucket = byAdDay.get(ymd) || { total: 0, done: 0, pending: 0 };
      const rel = offset === 0 ? 'Today' : (offset === 1 ? '1 day ago' : `${offset} days ago`);
      const adShort = dt.toLocaleDateString([], { month: 'short', day: 'numeric' });
      days12.push({
        label: NU.toDevanagariDigits(bs),
        sub: `${adShort} · ${rel}`,
        isCurrent: offset === 0,
        ...bucket
      });
    }

    // Build 12 Months (BS): previous at top (11 months back) -> current BS month at bottom
    const months12 = [];
    for (let offset = 11; offset >= 0; offset--) {
      let totalMonths = (curBsYear * 12 + (curBsMonth - 1)) - offset;
      const mYear = Math.floor(totalMonths / 12);
      const mMonth = (totalMonths % 12) + 1;
      const key = `${mYear}-${String(mMonth).padStart(2, '0')}`;
      const bucket = byBsMonth.get(key) || { total: 0, done: 0, pending: 0 };
      months12.push({
        label: `${bsMonthName(mMonth)} ${NU.toDevanagariDigits(mYear)}`,
        sub: offset === 0 ? `${key} · Current Month` : key,
        isCurrent: offset === 0,
        ...bucket
      });
    }

    // Build 12 Years (BS): previous at top (curBsYear - 11) -> current BS year at bottom
    const years12 = [];
    for (let offset = 11; offset >= 0; offset--) {
      const yr = curBsYear - offset;
      const key = String(yr);
      const bucket = byBsYear.get(key) || { total: 0, done: 0, pending: 0 };
      years12.push({
        label: `${NU.toDevanagariDigits(yr)} BS`,
        sub: offset === 0 ? `${yr} · Current Year` : String(yr),
        isCurrent: offset === 0,
        ...bucket
      });
    }

    const result = { summary, days12, months12, years12 };
    analysisSnapshotCache = { signature: sig, data: result };
    return result;
  }

  function renderAnalysisColumnRows(containerId, totalBadgeId, rows, source) {
    const container = $(containerId);
    const totalEl = $(totalBadgeId);
    if (!container) return;
    const maxVal = Math.max(1, ...rows.map((r) => r.total));
    const totalSum = rows.reduce((acc, r) => acc + r.total, 0);
    if (totalEl) totalEl.textContent = String(totalSum);
    const doneLabel = source === 'prevoterlist' ? 'NIN' : 'Done';
    const pendLabel = source === 'prevoterlist' ? 'Pend' : 'Draft';

    container.innerHTML = rows.map((row) => {
      const pct = row.total > 0 ? Math.max(6, Math.round((row.total / maxVal) * 100)) : 0;
      const splitHtml = row.total > 0
        ? `<span class="analysis-row-split">${doneLabel} ${row.done} · ${pendLabel} ${row.pending}</span>`
        : '';
      return `
        <div class="analysis-row${row.isCurrent ? ' is-current-row' : ''}">
          <div class="analysis-row-top">
            <div>
              <span class="analysis-row-title">${escapeHtml(row.label)}</span>
              <span class="analysis-row-sub">${escapeHtml(row.sub)}</span>
            </div>
            <div class="analysis-row-nums">
              ${splitHtml}
              <strong class="analysis-row-badge">${row.total}</strong>
            </div>
          </div>
          <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${pct}%"></div></div>
        </div>`;
    }).join('');
  }

  function renderAnalysisModal() {
    const snap = computeAnalysisSnapshot(activeAnalysisSource);
    const s = snap.summary;
    if ($('anTodayCount')) $('anTodayCount').textContent = String(s.todayCount);
    if ($('anTodaySub')) $('anTodaySub').textContent = s.todaySub;
    if ($('anWeekCount')) $('anWeekCount').textContent = String(s.weekCount);
    if ($('anWeekSub')) $('anWeekSub').textContent = s.weekSub;
    if ($('anThisMonthCount')) $('anThisMonthCount').textContent = String(s.thisMonthCount);
    if ($('anThisMonthSub')) $('anThisMonthSub').textContent = s.thisMonthSub;
    if ($('anPrevMonthCount')) $('anPrevMonthCount').textContent = String(s.prevMonthCount);
    if ($('anPrevMonthSub')) $('anPrevMonthSub').textContent = s.prevMonthSub;
    if ($('anThisYearCount')) $('anThisYearCount').textContent = String(s.thisYearCount);
    if ($('anThisYearSub')) $('anThisYearSub').textContent = s.thisYearSub;
    if ($('anPrevYearCount')) $('anPrevYearCount').textContent = String(s.prevYearCount);
    if ($('anPrevYearSub')) $('anPrevYearSub').textContent = s.prevYearSub;

    renderAnalysisColumnRows('an12DaysList', 'an12DaysTotal', snap.days12, activeAnalysisSource);
    renderAnalysisColumnRows('an12MonthsList', 'an12MonthsTotal', snap.months12, activeAnalysisSource);
    renderAnalysisColumnRows('an12YearsList', 'an12YearsTotal', snap.years12, activeAnalysisSource);
  }

  function openAnalysisModal(defaultSource = 'records') {
    activeAnalysisSource = ['records', 'prevoterlist', 'combined'].includes(defaultSource) ? defaultSource : 'records';
    document.querySelectorAll('#analysisSourceTabs .analysis-source-tab').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.analysisSource || 'records') === activeAnalysisSource);
    });
    renderAnalysisModal();
    openModal('analysisModal');
  }

  function setupPreVoterlist() {
    document.querySelectorAll('#pvStatusTabs .dash-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingUniversalPin = null;
        setPreVoterStatusFilter(btn.dataset.pvFilter || 'all');
      });
    });
    if ($('pvSearchInput')) {
      $('pvSearchInput').addEventListener('input', () => {
        pendingUniversalPin = null;
        renderPreVoterlist();
      });
    }
    if ($('pvSortSelect')) {
      $('pvSortSelect').addEventListener('change', () => {
        pendingUniversalPin = null;
        renderPreVoterlist();
      });
    }
    if ($('pvRefreshBtn')) {
      $('pvRefreshBtn').addEventListener('click', async () => {
        const btn = $('pvRefreshBtn');
        const prev = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Syncing...';
        try {
          const ok = await loadPreVoterlistRecordsFromDb({ silent: false });
          if (ok) showToast(`Pre Voterlist synced (${preVoterRecordsCache.length} records).`);
        } finally {
          btn.disabled = false;
          btn.textContent = prev;
        }
      });
    }
    if ($('pvModalCloseBtn')) {
      $('pvModalCloseBtn').addEventListener('click', () => closeModal('preVoterlistModal'));
    }
    if ($('pvModalCancelBtn')) {
      $('pvModalCancelBtn').addEventListener('click', () => closeModal('preVoterlistModal'));
    }
    if ($('pvFieldNinNumber')) {
      $('pvFieldNinNumber').addEventListener('input', (e) => {
        e.currentTarget.value = formatNinDigits(e.currentTarget.value);
      });
    }
    if ($('pvModalForm')) {
      $('pvModalForm').addEventListener('submit', (e) => {
        e.preventDefault();
        void savePreVoterlistModalChanges();
      });
    }
    if ($('pvModalDeleteBtn')) {
      $('pvModalDeleteBtn').addEventListener('click', (e) => {
        if (activePreVoterRecord) {
          void deletePreVoterlistRecord(activePreVoterRecord, e.currentTarget);
        }
      });
    }
    if ($('pvModalPrintBtn')) {
      $('pvModalPrintBtn').addEventListener('click', (e) => {
        if (activePreVoterRecord) {
          void printPreVoterRecordSlip(activePreVoterRecord, e.currentTarget);
        }
      });
    }
    renderPreVoterlist();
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
      // 1. Save current form details into draft before requesting a fresh reference number
      await saveDraft();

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

      // If previous record was a draft, detach editingContext so the saved draft keeps its old reference
      if (editingContext && editingContext.sourceStatus !== 'submitted') {
        editingContext = null;
        persistEditingContext();
      }

      applyFreshReferenceResponse(data);
      const localDraft = snapshotCurrentFormValues();
      localDraft._requestNumber = data.requestNumber;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(localDraft));
      showToast(`Saved previous draft & switched to new reference ${data.requestNumber} with form data kept.`);
    } catch (error) {
      showToast(`Could not get a new reference number: ${error.message}. Your form details are unchanged.`);
    } finally {
      button.disabled = false;
      button.classList.remove('is-refreshing');
    }
  }

  async function completeSifarishRecord(record, button) {
    if (!isSifarishRecord(record)) return;
    const previousLabel = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Getting Ref...';
    }

    try {
      showToast('Requesting a reference number to complete this Sifarish form...');
      const { status, ok, data } = await requestNewEnrollmentReference();
      if (status === 401) {
        triggerAutoOtpOnExpiry(
          data.error || 'Verify OTP to get a reference and complete this Sifarish form.',
          () => { void completeSifarishRecord(record); }
        );
        return;
      }
      if (!ok || !data.ok || !data.requestNumber) {
        showToast(data.error || 'Could not obtain a reference number. The Sifarish draft is unchanged.');
        return;
      }

      const appointmentDate = new Date();
      appointmentDate.setDate(appointmentDate.getDate() + 1);
      if (appointmentDate.getDay() === 6) appointmentDate.setDate(appointmentDate.getDate() + 1);
      const appointmentDateAd = formatDateAscii(appointmentDate);
      const formData = {
        ...(record.formData || {}),
        _formMode: 'standard',
        _requestNumber: data.requestNumber,
        appointmentDate: appointmentDateAd,
        appointmentDateBs: NU.toDevanagariDigits(NU.adToBs(appointmentDateAd) || ''),
        appointmentLocation: normalizeAppointmentLocation(
          (record.formData && record.formData.appointmentLocation) || uiPrefs.defaultAppointmentLocation
        ),
        appointmentTimeSlot: ''
      };
      delete formData._draftId;
      editingContext = {
        sourceId: record.id,
        sourceRequestNumber: record.requestNumber || '',
        sourceStatus: record.status,
        baselineFormData: { ...(record.formData || {}) }
      };
      persistEditingContext();
      sifarishDraftId = '';
      formStarted = true;

      applyFormDataObject(formData);
      applyFreshReferenceResponse(data);
      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      syncAppointmentDateFromAd(appointmentDateAd);

      $('dashboard_show_hide').classList.add('hidden');
      showDashboardView(false);
      maxVisitedStep = tabs.length - 1;
      goToStep(0);
      if (typeof triggerAppointmentAutoSearch === 'function') {
        void triggerAppointmentAutoSearch();
      }
      showToast(`Sifarish draft opened as a full enrollment form · Ref ${data.requestNumber}`);
    } catch (error) {
      showToast(`Could not complete the Sifarish form: ${error.message}`);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = previousLabel;
      }
    }
  }

  async function editRecordWithNewReference(record) {
    if (!record) return;
    if (record.formMode === 'sifarish' || record.formData?._formMode === 'sifarish') {
      clearAllFormFields(false, false, false);
      formStarted = true;
      sifarishDraftId = String(record.id || '');
      editingContext = {
        sourceId: record.id,
        sourceRequestNumber: '',
        sourceStatus: record.status,
        baselineFormData: { ...(record.formData || {}) }
      };
      persistEditingContext();
      applyFormDataObject({
        ...(record.formData || {}),
        _formMode: 'sifarish',
        _draftId: record.id,
        _requestNumber: ''
      });
      showDashboardView(false);
      maxVisitedStep = tabs.length - 1;
      goToStep(0);
      showToast('Sifarish draft opened. Review and print when ready.');
      return;
    }
    try {
      showToast(
        record.status === 'submitted'
          ? 'Requesting a fresh reference number for this submitted record...'
          : 'Requesting a fresh reference number from the server for this draft...'
      );
      const { status, ok, data } = await requestNewEnrollmentReference();
      if (status === 401) {
        triggerAutoOtpOnExpiry(
          data.error || 'Session expired — verifying OTP to open this record with a new reference number.',
          () => editRecordWithNewReference(record)
        );
        return;
      }

      if (!ok || !data.ok || !data.requestNumber) {
        showToast(data.error || 'Could not obtain new reference number from portal.');
        return;
      }

      const requestNumber = data.requestNumber;
      if (Array.isArray(data.holidays)) addPortalHolidays(data.holidays);
      if (data.sessionToken || data.cookieString) {
        setPortalVerified(true, {
          sessionToken: data.sessionToken || portalSession.sessionToken,
          cookieString: data.cookieString || portalSession.cookieString
        });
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
        if (portalSession.verified && typeof triggerAppointmentAutoSearch === 'function') {
          void triggerAppointmentAutoSearch();
        }
      }
      $('dashboard_show_hide').classList.add('hidden');

      showDashboardView(false);
      maxVisitedStep = tabs.length - 1;
      goToStep(0);
      showToast(
        record.status === 'submitted'
          ? `Editing submitted record with new reference ${requestNumber}. Submit to update and print.`
          : `Draft opened with new reference ${requestNumber}.`
      );
    } catch (err) {
      showToast(`Could not open record for editing: ${err.message}`);
    }
  }

  async function startFreshNewEnrollment(mode = 'standard') {
    setFormMode(mode);
    sifarishDraftId = '';
    editingContext = null;
    persistEditingContext();
    clearAllFormFields(false, false, false);
    formStarted = true;
    $('appointmentLocation').value = normalizeAppointmentLocation(uiPrefs.defaultAppointmentLocation);
    syncSearchSelect($('appointmentLocation'));
    const appointmentDate = new Date();
    appointmentDate.setDate(appointmentDate.getDate() + 1);
    if (appointmentDate.getDay() === 6) appointmentDate.setDate(appointmentDate.getDate() + 1);
    syncAppointmentDateFromAd(formatDateAscii(appointmentDate));
    showDashboardView(false);
    if (formMode === 'sifarish') {
      return;
    }

    const applyOtpReference = (requestNumber) => {
      if (!requestNumber) {
        showToast('OTP verified, but the portal did not return a reference. Use the reference refresh button to try again.');
        return;
      }
      $('requestNumber').value = requestNumber;
      updateWorkspaceTopbarSize();
      if (typeof triggerAppointmentAutoSearch === 'function') triggerAppointmentAutoSearch();
      showToast(`New Enrollment ready · Reference No. ${requestNumber}`);
    };
    const requireOtp = (message) => {
      triggerAutoOtpOnExpiry(message, applyOtpReference, true);
    };

    try {
      const { status, ok, data } = await requestNewEnrollmentReference();
      if (status === 401) {
        requireOtp(data.error || 'Verify OTP to get a reference from the NID portal.');
        return;
      }
      if (!ok || !data.ok || !data.requestNumber) {
        requireOtp(data.error || 'A reference could not be obtained. Verify OTP to continue.');
        return;
      }
      applyFreshReferenceResponse(data);
      if (typeof triggerAppointmentAutoSearch === 'function') triggerAppointmentAutoSearch();
      showToast(`New Enrollment ready · Reference No. ${data.requestNumber}`);
    } catch (error) {
      requireOtp(`Could not get a reference from the NID portal: ${error.message}. Verify OTP to continue.`);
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

  function setupNepaliBsFilterControl({ inputId, calBtnId, clearBtnId, popupId, getPreset, setPreset, onFilterChange }) {
    const input = $(inputId);
    const calBtn = $(calBtnId);
    const clearBtn = $(clearBtnId);
    const popup = $(popupId);
    if (!input || !popup) return;

    let calState = null;
    const PRESET_LABELS = {
      today: 'आज (Today)',
      yesterday: 'हिजो (Yesterday)',
      week: 'यो हप्ता (This Week)',
      month: 'यो महिना (This Month)',
    };

    function applyPreset(preset) {
      setPreset(preset);
      input.value = preset ? (PRESET_LABELS[preset] || preset) : '';
      if (clearBtn) clearBtn.classList.toggle('hidden', !input.value);
      popup.classList.add('hidden');
      onFilterChange();
    }

    function renderCal() {
      if (!calState) return;
      const { year, month } = calState;
      const daysInMonth = NU.getBsMonthDays(year, month);
      const firstDayAd = NU.bsToAd(`${year}-${String(month).padStart(2, '0')}-01`);
      const startWeekday = firstDayAd ? new Date(firstDayAd + 'T00:00:00').getDay() : 0;
      const todayBsAscii = NU.adToBs(formatDateAscii(new Date()));
      const activePreset = getPreset();
      const selectedBsAscii = activePreset ? '' : NU.toAsciiDigits(input.value.trim());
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
        daysHtml += `<button type="button" class="${classes.join(' ')}" data-bs-day="${bsAscii}">${NU.toDevanagariDigits(d)}</button>`;
      }

      const presetChips = [
        ['', 'सबै (All)'],
        ['today', 'आज (Today)'],
        ['yesterday', 'हिजो (Yesterday)'],
        ['week', 'यो हप्ता (Week)'],
        ['month', 'यो महिना (Month)'],
      ].map(([key, label]) =>
        `<button type="button" class="bs-cal-preset-btn${activePreset === key ? ' is-active' : ''}" data-bs-preset="${key}">${label}</button>`
      ).join('');

      popup.innerHTML = `
        <div class="bs-cal-presets" role="group" aria-label="Quick Nepali date ranges">${presetChips}</div>
        <div class="bs-cal-header">
          <button type="button" class="bs-cal-nav" data-cal-nav="-1">‹</button>
          <span class="bs-cal-title">${NU.toDevanagariDigits(year)} ${monthName} (${year})</span>
          <button type="button" class="bs-cal-nav" data-cal-nav="1">›</button>
        </div>
        <div class="bs-cal-weekdays">
          <span>आइत</span><span>सोम</span><span>मंगल</span><span>बुध</span><span>बिही</span><span>शुक्र</span><span>शनि</span>
        </div>
        <div class="bs-cal-days">${daysHtml}</div>
      `;

      popup.querySelectorAll('[data-bs-preset]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          applyPreset(btn.dataset.bsPreset || '');
        });
      });

      popup.querySelectorAll('[data-cal-nav]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          calState.month += Number(btn.dataset.calNav);
          if (calState.month < 1) { calState.month = 12; calState.year -= 1; }
          else if (calState.month > 12) { calState.month = 1; calState.year += 1; }
          renderCal();
        });
      });

      popup.querySelectorAll('[data-bs-day]').forEach((dayBtn) => {
        dayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          setPreset('');
          input.value = NU.toDevanagariDigits(dayBtn.dataset.bsDay);
          if (clearBtn) clearBtn.classList.remove('hidden');
          popup.classList.add('hidden');
          onFilterChange();
        });
      });
    }

    function openPopup() {
      const curAscii = (!getPreset() && NU.toAsciiDigits(input.value.trim())) || NU.adToBs(formatDateAscii(new Date())) || '2083-08-16';
      const pts = curAscii.split('-').map(Number);
      calState = { year: pts[0] || 2083, month: pts[1] || 8 };
      renderCal();
      popup.classList.remove('hidden');
    }

    if (calBtn) {
      calBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (popup.classList.contains('hidden')) openPopup();
        else popup.classList.add('hidden');
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        setPreset('');
        input.value = '';
        clearBtn.classList.add('hidden');
        onFilterChange();
      });
    }

    input.addEventListener('focus', () => openPopup());
    input.addEventListener('input', () => {
      setPreset('');
      const digits = NU.toAsciiDigits(input.value).replace(/\D/g, '').slice(0, 8);
      let masked = digits;
      if (digits.length > 4 && digits.length <= 6) masked = `${digits.slice(0, 4)}-${digits.slice(4)}`;
      else if (digits.length > 6) masked = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
      input.value = masked ? NU.toDevanagariDigits(masked) : '';
      if (clearBtn) clearBtn.classList.toggle('hidden', !input.value);
      onFilterChange();
    });

    document.addEventListener('click', (e) => {
      if (!popup.contains(e.target) && e.target !== input && e.target !== calBtn) {
        popup.classList.add('hidden');
      }
    });
  }

  function setupDashBsDateFilter() {
    setupNepaliBsFilterControl({
      inputId: 'dashDateFilterBs',
      calBtnId: 'dashDateFilterCalBtn',
      clearBtnId: 'dashDateFilterClearBtn',
      popupId: 'dashBsCalendarPopup',
      getPreset: () => dashDatePreset,
      setPreset: (p) => {
        pendingUniversalPin = null;
        dashDatePreset = p;
      },
      onFilterChange: renderDashboard,
    });
    setupNepaliBsFilterControl({
      inputId: 'pvDateFilterBs',
      calBtnId: 'pvDateFilterCalBtn',
      clearBtnId: 'pvDateFilterClearBtn',
      popupId: 'pvBsCalendarPopup',
      getPreset: () => pvDatePreset,
      setPreset: (p) => {
        pendingUniversalPin = null;
        pvDatePreset = p;
      },
      onFilterChange: renderPreVoterlist,
    });
  }

  let universalSearchScope = 'all';
  let universalSearchItems = [];
  let universalSearchActiveIdx = 0;
  let pendingUniversalPin = null;

  function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightUniversalText(text, tokens) {
    const raw = String(text || '');
    if (!raw) return '';
    const cleanTokens = Array.isArray(tokens) ? tokens.filter((t) => t && t.length >= 1) : [];
    if (!cleanTokens.length) return escapeHtml(raw);
    const pattern = cleanTokens
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex)
      .join('|');
    if (!pattern) return escapeHtml(raw);
    const re = new RegExp(`(${pattern})`, 'gi');
    const parts = raw.split(re);
    return parts.map((part, idx) => (idx % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join('');
  }

  function buildUniversalSearchDataset() {
    const items = [];
    const nidRecords = loadStudioRecords();
    nidRecords.forEach((rec) => {
      if (!rec) return;
      const isDone = rec.status === 'submitted';
      items.push({
        source: 'records',
        id: String(rec.id || ''),
        requestNumber: String(rec.requestNumber || '').trim(),
        nameEn: String(rec.applicantNameEn || '').trim(),
        nameNp: String(rec.applicantNameNp || '').trim(),
        ninNumber: '',
        mobile: String(rec.mobilePhone || '').trim(),
        secondaryPhone: String(rec.secondaryPhone || '').trim(),
        citizenshipNo: String(rec.citizenshipNo || '').trim(),
        dob: String(rec.dob || '').trim(),
        dobLoc: String(rec.dobLoc || '').trim(),
        office: String(rec.appointmentLocationLabel || '').trim(),
        createdAt: getRecordCreatedAt(rec) || '',
        updatedAt: rec.updatedAt || getRecordCreatedAt(rec) || '',
        isDone,
        statusLabel: isDone ? 'Submitted' : 'In Progress',
      });
    });

    const pvRecords = Array.isArray(preVoterRecordsCache) ? preVoterRecordsCache : [];
    pvRecords.forEach((rec) => {
      if (!rec) return;
      const hasNin = Boolean(String(rec.ninNumber || '').trim());
      const isComplete = isVoterlistServerRegistered(rec) && hasNin;
      items.push({
        source: 'prevoterlist',
        id: String(rec.id || rec._id || ''),
        requestNumber: String(rec.requestNumber || '').trim(),
        nameEn: String(rec.applicantNameEn || '').trim(),
        nameNp: String(rec.applicantNameNp || '').trim(),
        ninNumber: String(rec.ninNumber || '').trim(),
        mobile: String(rec.mobilePhone || '').trim(),
        secondaryPhone: '',
        citizenshipNo: String(rec.citizenshipNo || '').trim(),
        dob: String(rec.dob || '').trim(),
        dobLoc: String(rec.dobLoc || '').trim(),
        office: '',
        createdAt: rec.createdAt || rec.updatedAt || '',
        updatedAt: rec.updatedAt || rec.createdAt || '',
        isDone: isComplete,
        statusLabel: isComplete ? 'Voterlist Server Registered' : 'Pending Voterlist Registration',
      });
    });

    return items;
  }

  function scoreUniversalSearchItem(item, queryRaw) {
    const rawTrimmed = String(queryRaw || '').trim().toLowerCase();
    const asciiTrimmed = NU.toAsciiDigits(rawTrimmed);
    const tokens = Array.from(new Set([...rawTrimmed.split(/\s+/), ...asciiTrimmed.split(/\s+/)])).filter(Boolean);
    const cleanAsciiTokens = asciiTrimmed.split(/\s+/).filter(Boolean);
    const rawTokens = rawTrimmed.split(/\s+/).filter(Boolean);

    if (!rawTokens.length) {
      return { matched: true, score: item.isDone ? 10 : 30, tokens: [] };
    }

    const nameEnLower = item.nameEn.toLowerCase();
    const nameNpLower = item.nameNp.toLowerCase();
    const refLower = item.requestNumber.toLowerCase();
    const ninLower = item.ninNumber.toLowerCase();
    const ninDigits = item.ninNumber.replace(/\D/g, '');
    const dobLocAscii = NU.toAsciiDigits(item.dobLoc).toLowerCase();
    const ccAscii = NU.toAsciiDigits(item.citizenshipNo).toLowerCase();

    const hay = [
      nameEnLower,
      nameNpLower,
      refLower,
      ninLower,
      ninDigits,
      item.mobile.toLowerCase(),
      item.secondaryPhone.toLowerCase(),
      item.citizenshipNo.toLowerCase(),
      ccAscii,
      item.dob.toLowerCase(),
      item.dobLoc.toLowerCase(),
      dobLocAscii,
      item.office.toLowerCase(),
      item.statusLabel.toLowerCase(),
    ].join(' ');

    // Match each raw token (or its ASCII digit equivalent) across all fields
    for (let i = 0; i < rawTokens.length; i++) {
      const tok = rawTokens[i];
      const tokAscii = cleanAsciiTokens[i] || tok;
      const tokDigits = tokAscii.replace(/\D/g, '');
      const hit = hay.includes(tok) || hay.includes(tokAscii) || (tokDigits.length >= 3 && ninDigits.includes(tokDigits));
      if (!hit) {
        return { matched: false, score: 0, tokens };
      }
    }

    let score = 20;
    const fullQuery = cleanAsciiTokens.join(' ');
    if (nameEnLower === fullQuery || refLower === fullQuery || ninLower === fullQuery || (ninDigits && ninDigits === fullQuery.replace(/\D/g, ''))) {
      score += 220;
    } else if (nameEnLower.startsWith(fullQuery) || refLower.startsWith(fullQuery) || ninLower.startsWith(fullQuery)) {
      score += 140;
    } else if (nameEnLower.includes(fullQuery) || nameNpLower.includes(rawTrimmed)) {
      score += 95;
    }
    rawTokens.forEach((tok) => {
      if (nameEnLower.split(/\s+/).some((w) => w.startsWith(tok))) score += 45;
      if (refLower.includes(tok) || ninLower.includes(tok)) score += 35;
      if (item.mobile.includes(tok)) score += 30;
    });
    if (!item.isDone) score += 8;

    return { matched: true, score, tokens };
  }

  function renderUniversalSearchResults() {
    const input = $('universalSearchInput');
    const resultsEl = $('universalSearchResults');
    const clearBtn = $('universalSearchClearBtn');
    const matchStatus = $('universalSearchMatchStatus');
    if (!input || !resultsEl) return;

    const query = input.value || '';
    if (clearBtn) clearBtn.classList.toggle('hidden', !query.trim());

    const dataset = buildUniversalSearchDataset();
    const allMatched = [];
    let recMatches = 0;
    let pvMatches = 0;

    dataset.forEach((item) => {
      const res = scoreUniversalSearchItem(item, query);
      if (!res.matched) return;
      if (item.source === 'records') recMatches += 1;
      else pvMatches += 1;
      allMatched.push({ item, score: res.score, tokens: res.tokens });
    });

    allMatched.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.item.updatedAt || '').localeCompare(String(a.item.updatedAt || ''));
    });

    if ($('usScopeAllCount')) $('usScopeAllCount').textContent = String(allMatched.length);
    if ($('usScopeRecordsCount')) $('usScopeRecordsCount').textContent = String(recMatches);
    if ($('usScopePvCount')) $('usScopePvCount').textContent = String(pvMatches);

    const scoped = allMatched
      .filter((entry) => universalSearchScope === 'all' || entry.item.source === universalSearchScope)
      .slice(0, 60);

    universalSearchItems = scoped.map((entry) => entry.item);
    if (universalSearchActiveIdx >= universalSearchItems.length) {
      universalSearchActiveIdx = Math.max(0, universalSearchItems.length - 1);
    }

    if (matchStatus) {
      matchStatus.textContent = scoped.length === 1
        ? '1 matching record'
        : `${scoped.length} matching records`;
    }

    if (!scoped.length) {
      resultsEl.classList.remove('is-split-columns');
      resultsEl.innerHTML = query.trim()
        ? `<div class="us-empty">No matching records found for <strong>${escapeHtml(query.trim())}</strong> in ${universalSearchScope === 'all' ? 'NID Records or Pre Voterlist' : (universalSearchScope === 'records' ? 'NID Records' : 'Pre Voterlist')}.</div>`
        : '<div class="us-empty">Type an applicant name, Reference No., NID / NIN, mobile number, citizenship, or DOB.</div>';
      return;
    }

    const createResultButton = (entry, flatIndex, showSourceBadge) => {
      const { item, tokens } = entry;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.dataset.usIdx = String(flatIndex);
      btn.className = `us-result-item ${item.source === 'prevoterlist' ? 'is-prevoter' : 'is-records'}${flatIndex === universalSearchActiveIdx ? ' is-selected' : ''}`;
      btn.setAttribute('aria-selected', flatIndex === universalSearchActiveIdx ? 'true' : 'false');

      const displayName = item.nameEn || item.nameNp || '(Unnamed)';
      const dateStr = formatRecordDateOnly(item.updatedAt || item.createdAt);
      const relStr = formatRelativeDaysLabel(item.updatedAt || item.createdAt);

      const metaParts = [
        item.requestNumber ? `<span class="us-result-ref">Ref ${highlightUniversalText(item.requestNumber, tokens)}</span>` : '',
        item.ninNumber ? `<span class="us-result-ref is-nin">NIN ${highlightUniversalText(item.ninNumber, tokens)}</span>` : '',
        item.mobile ? `<span>📱 ${highlightUniversalText(item.mobile, tokens)}</span>` : '',
        item.dobLoc ? `<span>DOB ${highlightUniversalText(item.dobLoc, tokens)}</span>` : (item.dob ? `<span>DOB ${highlightUniversalText(item.dob, tokens)}</span>` : ''),
        dateStr !== '—' ? `<span>${escapeHtml(dateStr)}${relStr ? ` · ${escapeHtml(relStr)}` : ''}</span>` : '',
      ].filter(Boolean).join('');

      btn.innerHTML = `
        <div class="us-result-top">
          <div class="us-result-title-wrap">
            <span class="us-result-name">${highlightUniversalText(displayName, tokens)}</span>
            ${item.nameNp && item.nameEn ? `<span class="us-result-np">${highlightUniversalText(item.nameNp, tokens)}</span>` : ''}
          </div>
          <div class="us-result-badges">
            <span class="us-status-badge ${item.isDone ? 'is-done' : 'is-pending'}">${escapeHtml(item.statusLabel)}</span>
            ${showSourceBadge ? `<span class="us-source-badge ${item.source === 'prevoterlist' ? 'is-prevoter' : 'is-records'}">${item.source === 'prevoterlist' ? 'Pre Voterlist' : 'NID Record'}</span>` : ''}
          </div>
        </div>
        <div class="us-result-meta">${metaParts}</div>`;

      btn.addEventListener('mouseenter', () => {
        universalSearchActiveIdx = flatIndex;
        resultsEl.querySelectorAll('.us-result-item').forEach((el) => {
          const isMatch = Number(el.dataset.usIdx) === flatIndex;
          el.classList.toggle('is-selected', isMatch);
          el.setAttribute('aria-selected', isMatch ? 'true' : 'false');
        });
      });
      btn.addEventListener('click', () => selectUniversalSearchResult(item));
      return btn;
    };

    const recEntries = allMatched.filter((e) => e.item.source === 'records').slice(0, 35);
    const pvEntries = allMatched.filter((e) => e.item.source === 'prevoterlist').slice(0, 35);
    const useSplit = universalSearchScope === 'all' && recEntries.length > 0 && pvEntries.length > 0;

    resultsEl.innerHTML = '';
    if (useSplit) {
      resultsEl.classList.add('is-split-columns');
      const orderedEntries = [...recEntries, ...pvEntries];
      universalSearchItems = orderedEntries.map((entry) => entry.item);
      if (universalSearchActiveIdx >= universalSearchItems.length) {
        universalSearchActiveIdx = Math.max(0, universalSearchItems.length - 1);
      }

      const buildColGroup = (title, totalInCol, entries, startIdx, colClass) => {
        const col = document.createElement('div');
        col.className = `us-col-group ${colClass}`;
        col.innerHTML = `
          <div class="us-col-header">
            <span class="us-col-title">${escapeHtml(title)}</span>
            <span class="us-col-count">${totalInCol}</span>
          </div>`;
        entries.forEach((entry, i) => {
          col.appendChild(createResultButton(entry, startIdx + i, false));
        });
        return col;
      };

      resultsEl.appendChild(buildColGroup('NID Records', recMatches, recEntries, 0, 'is-records-col'));
      resultsEl.appendChild(buildColGroup('Pre Voterlist', pvMatches, pvEntries, recEntries.length, 'is-prevoter-col'));
    } else {
      resultsEl.classList.remove('is-split-columns');
      scoped.forEach((entry, index) => {
        resultsEl.appendChild(createResultButton(entry, index, universalSearchScope === 'all'));
      });
    }
  }

  function updateUniversalSearchActiveSelection(nextIndex) {
    if (!universalSearchItems.length) return;
    const len = universalSearchItems.length;
    universalSearchActiveIdx = ((nextIndex % len) + len) % len;
    const listEl = $('universalSearchResults');
    if (!listEl) return;
    const items = listEl.querySelectorAll('.us-result-item');
    items.forEach((el) => {
      const selected = Number(el.dataset.usIdx) === universalSearchActiveIdx;
      el.classList.toggle('is-selected', selected);
      el.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectUniversalSearchResult(item) {
    if (!item) return;
    closeModal('universalSearchModal');

    if (item.source === 'records') {
      dashDatePreset = '';
      if ($('dashDateFilterBs')) $('dashDateFilterBs').value = '';
      if ($('dashDateFilterClearBtn')) $('dashDateFilterClearBtn').classList.add('hidden');
      if ($('dashboardSearchInput')) {
        $('dashboardSearchInput').value = item.requestNumber || item.nameEn || item.mobile || '';
      }
      pendingUniversalPin = item.id ? { source: 'records', id: String(item.id) } : null;
      setWorkspaceTab('records');
      showToast(`Filtered NID Record: ${item.nameEn || item.requestNumber || 'Selected record'}`);
    } else {
      pvDatePreset = '';
      if ($('pvDateFilterBs')) $('pvDateFilterBs').value = '';
      if ($('pvDateFilterClearBtn')) $('pvDateFilterClearBtn').classList.add('hidden');
      pvStatusFilter = 'all';
      document.querySelectorAll('#pvStatusTabs .dash-tab').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.pvFilter || 'all') === 'all');
      });
      if ($('pvSearchInput')) {
        $('pvSearchInput').value = item.requestNumber || item.ninNumber || item.nameEn || item.mobile || '';
      }
      pendingUniversalPin = item.id ? { source: 'prevoterlist', id: String(item.id) } : null;
      setWorkspaceTab('prevoterlist');
      showToast(`Filtered Pre Voterlist: ${item.nameEn || item.requestNumber || 'Selected record'}`);
    }
  }

  function openUniversalSearchModal() {
    const modal = $('universalSearchModal');
    const input = $('universalSearchInput');
    if (!modal || !input) return;

    universalSearchActiveIdx = 0;
    renderUniversalSearchResults();
    openModal('universalSearchModal');
    setTimeout(() => {
      input.focus();
      input.select();
    }, 20);

    if (appAuthenticated && (!Array.isArray(preVoterRecordsCache) || !preVoterRecordsCache.length)) {
      void loadPreVoterlistRecordsFromDb({ silent: true }).then((ok) => {
        if (ok && !modal.classList.contains('hidden')) renderUniversalSearchResults();
      });
    }
  }

  function setupUniversalSearchModal() {
    const input = $('universalSearchInput');
    const clearBtn = $('universalSearchClearBtn');
    const closeBtn = $('universalSearchCloseBtn');

    if (closeBtn) {
      closeBtn.addEventListener('click', () => closeModal('universalSearchModal'));
    }
    if (clearBtn && input) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        universalSearchActiveIdx = 0;
        renderUniversalSearchResults();
        input.focus();
      });
    }
    document.querySelectorAll('#universalSearchScopeTabs .us-scope-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        universalSearchScope = tabBtn.dataset.searchScope || 'all';
        document.querySelectorAll('#universalSearchScopeTabs .us-scope-tab').forEach((b) => {
          b.classList.toggle('active', (b.dataset.searchScope || 'all') === universalSearchScope);
        });
        universalSearchActiveIdx = 0;
        renderUniversalSearchResults();
        if (input) input.focus();
      });
    });
    if (input) {
      input.addEventListener('input', () => {
        universalSearchActiveIdx = 0;
        renderUniversalSearchResults();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          updateUniversalSearchActiveSelection(universalSearchActiveIdx + 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          updateUniversalSearchActiveSelection(universalSearchActiveIdx - 1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (universalSearchItems[universalSearchActiveIdx]) {
            selectUniversalSearchResult(universalSearchItems[universalSearchActiveIdx]);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeModal('universalSearchModal');
        }
      });
    }
  }

  function setupDashboard() {
    setupDashBsDateFilter();
    setupReceiptPrintModal();
    setupPreVoterlist();
    setupUniversalSearchModal();
    document.querySelectorAll('[data-workspace-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        pendingUniversalPin = null;
        setWorkspaceTab(button.dataset.workspaceTab);
      });
    });
    document.querySelectorAll('[data-stat-filter]').forEach((button) => {
      button.addEventListener('click', () => {
        pendingUniversalPin = null;
        setDashboardStatusFilter(button.dataset.statFilter || 'all');
      });
    });
    document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        pendingUniversalPin = null;
        setDashboardStatusFilter(tabBtn.dataset.statusFilter || 'all');
      });
    });
    if ($('dashSortSelect')) {
      $('dashSortSelect').addEventListener('change', () => {
        pendingUniversalPin = null;
        renderDashboard();
      });
    }
    if ($('dashGoFormBtn')) {
      $('dashGoFormBtn').addEventListener('click', () => showDashboardView(false));
    }
    if ($('newEnrollmentBtn')) {
      $('newEnrollmentBtn').addEventListener('click', startFreshNewEnrollment);
    }
    if ($('sifarishEnrollmentBtn')) {
      $('sifarishEnrollmentBtn').addEventListener('click', () => startFreshNewEnrollment('sifarish'));
    }
    if ($('dashboardSearchInput')) {
      $('dashboardSearchInput').addEventListener('input', () => {
        pendingUniversalPin = null;
        renderDashboard();
      });
    }
    if ($('dashAnalysisCard')) {
      $('dashAnalysisCard').addEventListener('click', () => openAnalysisModal('records'));
    }
    if ($('pvAnalysisCard')) {
      $('pvAnalysisCard').addEventListener('click', () => openAnalysisModal('prevoterlist'));
    }
    document.querySelectorAll('#analysisSourceTabs .analysis-source-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeAnalysisSource = btn.dataset.analysisSource || 'records';
        document.querySelectorAll('#analysisSourceTabs .analysis-source-tab').forEach((b) => {
          b.classList.toggle('active', (b.dataset.analysisSource || 'records') === activeAnalysisSource);
        });
        renderAnalysisModal();
      });
    });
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
    if ($('resetAdminActionButtonsBtn')) {
      $('resetAdminActionButtonsBtn').addEventListener('click', () => {
        void persistAdminActionButtons(DEFAULT_ACTION_BUTTONS);
      });
    }
    document.querySelectorAll('[data-admin-btn-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = btn.dataset.adminBtnGroup;
        const showAll = btn.dataset.adminBtnAll === '1';
        const next = normalizeActionButtons(uiPrefs.actionButtons);
        const defs = group === 'records' ? RECORD_ACTION_BUTTONS : PREVOTER_ACTION_BUTTONS;
        if (next[group]) {
          defs.forEach(({ key }) => {
            next[group][key] = showAll;
          });
          void persistAdminActionButtons(next);
        }
      });
    });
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
    $('appDialogPasswordToggle').addEventListener('click', () => {
      const input = $('appDialogVerificationInput');
      const toggle = $('appDialogPasswordToggle');
      const showPassword = input.type === 'password';
      input.type = showPassword ? 'text' : 'password';
      toggle.classList.toggle('is-visible', showPassword);
      toggle.setAttribute('aria-label', showPassword ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(showPassword));
      toggle.title = showPassword ? 'Hide password' : 'Show password';
      input.focus();
    });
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
        if (!activeRecordDetails) return;
        if (activeRecordDetailsSource === 'prevoterlist') {
          renderPreVoterDetailsView(activeRecordDetails, button.dataset.recordView);
        } else {
          renderRecordDetailsView(activeRecordDetails, button.dataset.recordView);
        }
      });
    });
    $('recordDetailsModal').addEventListener('click', (event) => {
      if (event.target === $('recordDetailsModal')) $('recordDetailsModal').classList.add('hidden');
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if ($('otpModal') && !$('otpModal').classList.contains('hidden') && closeFormOnOtpCancel) {
        cancelNewEnrollmentOtp();
        return;
      }
      if ($('universalSearchModal') && !$('universalSearchModal').classList.contains('hidden')) {
        closeModal('universalSearchModal');
        return;
      }
      if ($('shortcutsInfoModal') && !$('shortcutsInfoModal').classList.contains('hidden')) {
        closeModal('shortcutsInfoModal');
        return;
      }
      if ($('analysisModal') && !$('analysisModal').classList.contains('hidden')) {
        closeModal('analysisModal');
        return;
      }
      if (!$('appDialog').classList.contains('hidden') && !$('appDialogCancel').classList.contains('hidden')) {
        closeAppDialog(false);
      } else {
        $('recordDetailsModal').classList.add('hidden');
        if ($('preVoterlistModal')) $('preVoterlistModal').classList.add('hidden');
      }
    });
    if ($('shortcutsInfoBtn')) {
      $('shortcutsInfoBtn').addEventListener('click', () => openModal('shortcutsInfoModal'));
    }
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
    const simOwned = $('simOwnedByMe');
    const simNotOwned = $('simNotOwnedByMe');
    const simOwnershipNote = $('simOwnershipNote');
    const updateSimOwnership = (changed) => {
      if (changed === simOwned) {
        if (simOwned.checked) simNotOwned.checked = false;
        else if (!simNotOwned.checked) simOwned.checked = true;
      } else if (changed === simNotOwned) {
        if (simNotOwned.checked) simOwned.checked = false;
        else if (!simOwned.checked) simNotOwned.checked = true;
      }
      simOwnershipNote.classList.toggle('hidden', !simNotOwned.checked);
    };
    simOwned.addEventListener('change', () => updateSimOwnership(simOwned));
    simNotOwned.addEventListener('change', () => updateSimOwnership(simNotOwned));
    $('regForm').addEventListener('reset', () => {
      setTimeout(updateSimOwnership, 0);
    });
    updateSimOwnership();
    if ($('homeNavBtn')) {
      $('homeNavBtn').addEventListener('click', () => {
        previewMode = false;
        formStarted = false;
        setFormMode('standard');
        sifarishDraftId = '';
        $('regForm').classList.remove('is-preview-mode');
        $('preview').classList.remove('active');
        $('preview').hidden = true;
        setWorkspaceTab('form');
        goToStep(0);
      });
    }
    $('saveDraftBtn').addEventListener('click', async () => {
      const saved = await saveDraft();
      if (!saved) return;
      formStarted = false;
      clearAllFormFields(false, false);
      setFormMode('standard');
      sifarishDraftId = '';
      setWorkspaceTab('records');
    });
    if ($('refreshFormBtn')) {
      $('refreshFormBtn').addEventListener('click', () => {
        clearAllFormFields(false, true, formMode !== 'sifarish');
        sifarishDraftId = '';
      });
    }
    if ($('closeFormBtn')) {
      $('closeFormBtn').addEventListener('click', () => {
        previewMode = false;
        formStarted = false;
        setFormMode('standard');
        sifarishDraftId = '';
        editingContext = null;
        persistEditingContext();
        $('regForm').classList.remove('is-preview-mode');
        $('preview').classList.remove('active');
        $('preview').hidden = true;
        clearAllFormFields(false, false);
        setWorkspaceTab('form');
        showToast('Form closed.');
      });
    }

    // Clear invalid state immediately when user edits a field
    $('regForm').addEventListener('input', (e) => {
      if (e.target.id === 'mobilePhone') {
        const mobile = e.target;
        mobile.value = NU.toAsciiDigits(mobile.value).replace(/\D/g, '').slice(0, 10);
        if (!mobile.value || mobile.value.length === 10) {
          clearFieldError(mobile);
        } else {
          setFieldError(mobile, 'Mobile number should be 10 digits.');
        }
        return;
      }
      if (e.target.id === 'dobLoc' || e.target.id === 'dob' || e.target.id === 'ccIssuingDateLoc') {
        if (e.target.classList.contains('is-invalid')) {
          const msg = e.target.closest('.field-group')?.querySelector('.field-error')?.textContent || '';
          if (msg !== UNDER_16_ERROR_MSG && msg !== UNDER_16_CC_ISSUE_MSG) clearFieldError(e.target);
        }
        updateApplicantAgeValidation();
        return;
      }
      if (e.target.classList.contains('is-invalid')) {
        clearFieldError(e.target);
      }
    });
    $('regForm').addEventListener('focusin', (event) => {
      const field = event.target;
      const regForm = $('regForm');
      if (!regForm || !(field instanceof HTMLElement) || field.closest('.hidden')) return;
      requestAnimationFrame(() => {
        const containerRect = regForm.getBoundingClientRect();
        const fieldRect = field.getBoundingClientRect();
        const bottomGap = 18;
        const topGap = 14;
        let scrollDelta = 0;

        if (fieldRect.bottom > containerRect.bottom - bottomGap) {
          scrollDelta = fieldRect.bottom - containerRect.bottom + bottomGap;
        } else if (fieldRect.top < containerRect.top + topGap) {
          scrollDelta = fieldRect.top - containerRect.top - topGap;
        }

        if (scrollDelta) {
          regForm.scrollBy({
            top: scrollDelta,
            behavior: uiPrefs.smoothStepScroll ? 'smooth' : 'auto'
          });
        }
      });
    });
    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        openUniversalSearchModal();
      } else if (key === 'r') {
        e.preventDefault();
        pendingUniversalPin = null;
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
      btn.addEventListener('click', () => {
        if (btn.dataset.closeModal === 'otpModal' && closeFormOnOtpCancel) {
          cancelNewEnrollmentOtp();
          return;
        }
        closeModal(btn.dataset.closeModal);
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === 'otpModal' && closeFormOnOtpCancel) {
            cancelNewEnrollmentOtp();
            return;
          }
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

  function cancelNewEnrollmentOtp() {
    closeFormOnOtpCancel = false;
    requireOtpEntryLock = false;
    pendingAfterOtpCallback = null;
    closeModal('otpModal');
    if ($('closeFormBtn')) $('closeFormBtn').click();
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
