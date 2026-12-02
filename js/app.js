// NID Pre-Enrollment UI & Application Logic

(function () {
  const STORAGE_KEY = 'nid_pre_enrollment_draft_v1';
  const RECORDS_KEY = 'nid_studio_records_v1';
  const PORTAL_SESSION_KEY = 'nid_portal_session_v1';
  const UI_PREFS_KEY = 'nid_studio_ui_prefs_v1';
  const DEFAULT_APPOINTMENT_LOCATION = '114000A'; // DAO Sunsari
  const DATA = window.NID_DATA;
  const NU = window.NepaliUtils;

  let currentStep = 0;
  let maxVisitedStep = 0;
  let lastReceiptHtml = '';
  let lastReceiptFilename = 'NID-Receipt.html';
  let pendingAfterOtpCallback = null;
  let autoOtpInFlight = false;
  let requireOtpEntryLock = false;
  let bsCalState = null;
  let dashStatusFilter = 'all';
  let editingContext = null;
  let triggerAppointmentAutoSearch = null;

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
        holidays: new Set(JSON.parse(sessionStorage.getItem('nid_portal_holidays') || '[]'))
      };
    },
    saveSession(sessionObj) {
      const payload = {
        verified: Boolean(sessionObj.verified),
        mobileNumber: sessionObj.mobileNumber || '',
        sessionToken: sessionObj.sessionToken || '',
        cookieString: sessionObj.cookieString || '',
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
          showStats: parsed.showStats !== undefined ? Boolean(parsed.showStats) : true
        };
      } catch {
        return { showStats: true };
      }
    },
    saveUiPrefs(prefs) {
      const next = {
        showStats: Boolean(prefs && prefs.showStats),
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify(next));
    },
    async syncRecordToDb(record) {
      if (!record || !record.id) return false;
      try {
        const resp = await fetch('/api/db/records', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ record })
        });
        const data = await resp.json();
        return Boolean(resp.ok && data.ok && data.dbSaved);
      } catch {
        return false;
      }
    },
    async deleteRecordFromDb(id) {
      if (!id) return false;
      try {
        const resp = await fetch(`/api/db/records?id=${encodeURIComponent(id)}`, {
          method: 'DELETE'
        });
        const data = await resp.json();
        return Boolean(resp.ok && data.ok && data.dbDeleted);
      } catch {
        return false;
      }
    },
    async syncUiPrefsToDb(prefs) {
      try {
        const resp = await fetch('/api/db/prefs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ showStats: Boolean(prefs && prefs.showStats) })
        });
        const data = await resp.json();
        return Boolean(resp.ok && data.ok && data.dbSaved);
      } catch {
        return false;
      }
    },
    async syncFromDb() {
      try {
        const [recResp, prefsResp] = await Promise.all([
          fetch('/api/db/records'),
          fetch('/api/db/prefs')
        ]);
        if (prefsResp.ok) {
          const prefsData = await prefsResp.json();
          if (prefsData.ok && prefsData.dbConnected && prefsData.prefs) {
            uiPrefs.showStats = Boolean(prefsData.prefs.showStats);
            this.saveUiPrefs(uiPrefs);
            applyDashboardStatsVisibility();
          }
        }
        if (recResp.ok) {
          const recData = await recResp.json();
          if (recData.ok && recData.dbConnected && Array.isArray(recData.records)) {
            if (recData.records.length > 0) {
              this.saveRecords(recData.records);
              renderDashboard();
            } else {
              const localList = this.loadRecords();
              if (localList.length > 0) {
                await Promise.all(localList.map((item) => this.syncRecordToDb(item)));
              }
            }
          }
        }
      } catch {
        // Offline / local fallback already loaded from localStorage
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

  const tabs = Array.from(document.querySelectorAll('.tab'));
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
  }

  function setPortalVerified(verified, extra = {}) {
    portalSession.verified = Boolean(verified);
    if (extra.mobileNumber !== undefined) portalSession.mobileNumber = extra.mobileNumber;
    if (extra.sessionToken !== undefined) portalSession.sessionToken = extra.sessionToken;
    if (extra.cookieString !== undefined) portalSession.cookieString = extra.cookieString;
    persistPortalSession();
    updatePortalBadge();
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
      $('appointmentLocation').value = DEFAULT_APPOINTMENT_LOCATION;
    }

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
        saveDraft(true);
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

  function syncFatherVisibility() {
    const unknown = $('fatherStatus').value === '2';
    const card = $('fatherCard');
    const reqFields = ['fatherFirstNameLoc', 'fatherFirstName', 'fatherLastNameLoc', 'fatherLastName'];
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
    const reqFields = ['spouseFirstNameLoc', 'spouseFirstName', 'spouseLastNameLoc', 'spouseLastName'];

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
    const body = $('guardianBody');
    const reqFields = ['guardianFirstNameLoc', 'guardianFirstName', 'guardianLastNameLoc', 'guardianLastName'];
    body.classList.add('hidden');
    reqFields.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.required = false;
      el.classList.remove('validation');
      clearFieldError(el);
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
        }
        clearFieldError(dobAd);
        saveDraft(true);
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
  }

  function setupAppointmentBsCalendar() {
    const apBs = $('appointmentDateBs');
    const apAd = $('appointmentDate');
    const toggleBtn = $('appointmentCalToggleBtn');
    const popup = $('bsCalendarPopup');
    if (!apBs || !apAd || !popup) return;

    function getTodayAsciiParts() {
      const todayBs = NU.adToBs(formatDateAscii(new Date())) || '2083-08-16';
      return todayBs.split('-').map(Number);
    }

    function openBsPopup() {
      const currentBsAscii = NU.toAsciiDigits(apBs.value.trim()) || NU.adToBs(apAd.value) || NU.adToBs(formatDateAscii(new Date()));
      const parts = (currentBsAscii || '2083-08-16').split('-').map(Number);
      bsCalState = {
        year: parts[0] || 2083,
        month: parts[1] || 8
      };
      renderBsCalendarPopup();
      popup.classList.remove('hidden');
    }

    function closeBsPopup() {
      popup.classList.add('hidden');
    }

    function renderBsCalendarPopup() {
      if (!bsCalState) return;
      const { year, month } = bsCalState;
      const daysInMonth = NU.getBsMonthDays(year, month);
      const firstDayAd = NU.bsToAd(`${year}-${String(month).padStart(2, '0')}-01`);
      const startWeekday = firstDayAd ? new Date(firstDayAd + 'T00:00:00').getDay() : 0;
      const todayAd = formatDateAscii(new Date());
      const todayBsAscii = NU.adToBs(todayAd);
      const selectedBsAscii = NU.toAsciiDigits(apBs.value.trim());
      const monthName = (NU.BS_MONTH_NAMES_NP && NU.BS_MONTH_NAMES_NP[month - 1]) || String(month);

      let daysHtml = '';
      for (let i = 0; i < startWeekday; i++) {
        daysHtml += '<span></span>';
      }
      for (let d = 1; d <= daysInMonth; d++) {
        const bsAscii = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const adYmd = NU.bsToAd(bsAscii);
        const weekday = adYmd ? new Date(adYmd + 'T00:00:00').getDay() : (startWeekday + d - 1) % 7;
        const isSat = weekday === 6;
        const isPast = adYmd ? adYmd < todayAd : false;
        const isHol = isPortalHoliday(adYmd, bsAscii);
        const isToday = bsAscii === todayBsAscii;
        const isSelected = bsAscii === selectedBsAscii;
        const classes = ['bs-cal-day'];
        if (isSat) classes.push('saturday');
        if (isHol) classes.push('holiday');
        if (isToday) classes.push('today');
        if (isSelected) classes.push('selected');
        const disabled = isSat || isPast || isHol;
        const npNum = NU.toDevanagariDigits(d);
        daysHtml += `<button type="button" class="${classes.join(' ')}" data-bs="${bsAscii}" data-ad="${adYmd || ''}" ${disabled ? 'disabled' : ''}>${npNum}</button>`;
      }

      popup.innerHTML = `
        <div class="bs-cal-header">
          <button type="button" class="bs-cal-nav" data-cal-nav="-1" title="Previous BS Month">‹</button>
          <span class="bs-cal-title">${NU.toDevanagariDigits(year)} ${monthName} (${year})</span>
          <button type="button" class="bs-cal-nav" data-cal-nav="1" title="Next BS Month">›</button>
        </div>
        <div class="bs-cal-weekdays">
          <span>आइत</span><span>सोम</span><span>मंगल</span><span>बुध</span><span>बिही</span><span>शुक्र</span><span>शनि</span>
        </div>
        <div class="bs-cal-days">${daysHtml}</div>
        <div class="bs-cal-footer">
          <span>रातो: शनिबार / बिदा</span>
          <button type="button" class="btn-chip" data-cal-today="1" style="padding:2px 8px; font-size:11.5px;">आज (Today)</button>
        </div>
      `;

      popup.querySelectorAll('[data-cal-nav]').forEach((navBtn) => {
        navBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const delta = Number(navBtn.dataset.calNav);
          bsCalState.month += delta;
          if (bsCalState.month < 1) {
            bsCalState.month = 12;
            bsCalState.year -= 1;
          } else if (bsCalState.month > 12) {
            bsCalState.month = 1;
            bsCalState.year += 1;
          }
          renderBsCalendarPopup();
        });
      });

      const todayBtn = popup.querySelector('[data-cal-today]');
      if (todayBtn) {
        todayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const [ty, tm] = getTodayAsciiParts();
          bsCalState.year = ty;
          bsCalState.month = tm;
          renderBsCalendarPopup();
        });
      }

      popup.querySelectorAll('.bs-cal-day:not(:disabled)').forEach((dayBtn) => {
        dayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const adVal = dayBtn.dataset.ad;
          if (adVal) {
            syncAppointmentDateFromAd(adVal);
            clearFieldError(apBs);
            saveDraft(true);
          }
          closeBsPopup();
        });
      });
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (popup.classList.contains('hidden')) openBsPopup();
        else closeBsPopup();
      });
    }

    apBs.addEventListener('focus', () => openBsPopup());

    apBs.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const digits = NU.toAsciiDigits(apBs.value).replace(/\D/g, '').slice(0, 8);
      let masked = digits;
      if (digits.length > 4 && digits.length <= 6) masked = `${digits.slice(0, 4)}-${digits.slice(4)}`;
      else if (digits.length > 6) masked = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
      apBs.value = NU.toDevanagariDigits(masked);
      if (masked.length === 10) {
        const adVal = NU.bsToAd(masked);
        if (adVal) {
          apAd.value = adVal;
          clearFieldError(apBs);
          updateAppointmentBsHint();
          if (!popup.classList.contains('hidden')) {
            const pts = masked.split('-').map(Number);
            bsCalState = { year: pts[0], month: pts[1] };
            renderBsCalendarPopup();
          }
        } else {
          setFieldError(apBs, 'Invalid BS date.');
        }
      }
    });

    document.addEventListener('click', (e) => {
      if (!popup.contains(e.target) && e.target !== apBs && e.target !== toggleBtn) {
        closeBsPopup();
      }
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

  function setupTextFormattingRules() {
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

    function applySelectedSlot(slotTime, locText, dateVal, bsDateNp, focusNextBtn = false) {
      $('appointmentTimeSlot').value = slotTime;
      $('selectedSlotLabel').textContent = `${locText.split(' / ')[0]} — ${dateVal}${bsDateNp ? ` (${bsDateNp} BS)` : ''} · ${slotTime}`;
      $('selectedSlotSummary').classList.remove('hidden');
      $('validationBanner').classList.add('hidden');
      saveDraft(true);
      showToast(`Selected ${slotTime}${bsDateNp ? ` (${bsDateNp} BS)` : ''}`);
      if (focusNextBtn && $('nextBtn')) {
        setTimeout(() => {
          $('nextBtn').focus();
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
        if ($('nextBtn')) $('nextBtn').focus();
        return;
      }

      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      searchSlots({ startDate: getTodayWorkingYmd(), autoAdvance: true });
    });

    searchBtn.addEventListener('click', () => {
      searchSlots({ startDate: $('appointmentDate').value || getTodayWorkingYmd(), autoAdvance: false });
    });

    triggerAppointmentAutoSearch = () => {
      searchSlots({ startDate: getTodayWorkingYmd(), autoAdvance: true });
    };

    $('clearSlotBtn').addEventListener('click', () => {
      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      slotsPanel.classList.remove('hidden');
    });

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
            appointmentDate: bsDateNp || cursorDate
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

    if (stepIdx === 4) return true; // Preview step validated on submit

    let firstInvalid = null;
    const fields = Array.from(tab.querySelectorAll('input:not(.search-select-input):not(.native-date-proxy), select, textarea'));

    fields.forEach((el) => {
      clearFieldError(el);
      // Skip hidden or disabled controls
      if (el.disabled || el.closest('.hidden') !== null || !el.closest('.tab.active')) return;

      if (el.classList.contains('english-caps') && el.value) {
        el.value = el.value.toUpperCase();
      }
      if (el.classList.contains('surname-field') && el.value) {
        el.value = el.value.trim().replace(/\s{2,}/g, ' ');
      }

      const isRequired = el.required || el.classList.contains('validation');
      const val = el.value.trim();

      if (isRequired && !val) {
        setFieldError(el, 'This field is required.');
        if (!firstInvalid) firstInvalid = el;
        return;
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
      $('validationBannerText').textContent = 'Please complete all highlighted mandatory fields before continuing.';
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
    if (targetIdx !== currentStep) saveDraft(true, true);
    currentStep = targetIdx;
    if (targetIdx > maxVisitedStep) maxVisitedStep = targetIdx;

    tabs.forEach((t, idx) => t.classList.toggle('active', idx === currentStep));

    stepNavs.forEach((nav, idx) => {
      nav.classList.toggle('active', idx === currentStep);
      nav.classList.toggle('done', idx < currentStep);
      const badge = nav.querySelector('.step-badge');
      badge.textContent = idx < currentStep ? '✓' : String(idx + 1);
    });

    $('prevBtn').style.visibility = currentStep === 0 ? 'hidden' : 'visible';
    $('nextBtn').classList.toggle('hidden', currentStep === tabs.length - 1);
    $('submitBtn').classList.toggle('hidden', currentStep !== tabs.length - 1);
    $('stepProgressText').textContent = `Step ${currentStep + 1} of ${tabs.length}`;
    $('validationBanner').classList.add('hidden');

    if (currentStep === 4) {
      buildPreview();
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Auto-focus & auto-trigger per step
    setTimeout(() => {
      if (currentStep === 3) {
        if (!$('appointmentLocation').value) {
          $('appointmentLocation').value = DEFAULT_APPOINTMENT_LOCATION;
          syncSearchSelect($('appointmentLocation'));
        }
        if (
          !$('appointmentTimeSlot').value &&
          $('appointmentLocation').value &&
          $('appointmentLocation').value !== '335000D' &&
          typeof triggerAppointmentAutoSearch === 'function'
        ) {
          triggerAppointmentAutoSearch();
          return;
        }
        if ($('appointmentTimeSlot').value && $('nextBtn')) {
          $('nextBtn').focus({ preventScroll: true });
          return;
        }
      }

      if (currentStep === 4 && $('submitBtn')) {
        $('submitBtn').focus({ preventScroll: true });
        return;
      }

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

  function setupNavigation() {
    $('nextBtn').addEventListener('click', () => {
      if (!validateStep(currentStep)) return;
      goToStep(currentStep + 1);
    });

    $('prevBtn').addEventListener('click', () => {
      goToStep(currentStep - 1);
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

    $('submitBtn').addEventListener('click', handleSubmit);
    $('printPreviewBtn').addEventListener('click', () => window.print());
    $('printSlipBtn').addEventListener('click', () => window.print());

    // Pressing Enter inside form advances to the next step (or submits on Preview)
    $('regForm').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.isComposing || e.keyCode === 229 || e._handledByCombobox) return;
      const tag = e.target.tagName;
      if (tag === 'TEXTAREA' || tag === 'BUTTON') return;
      if (document.querySelector('.search-select-menu:not(.hidden)')) return;

      e.preventDefault();
      if (currentStep < tabs.length - 1) {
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

  async function handleSubmit(referenceRetryUsed = false) {
    if ($('declarationCheck')) $('declarationCheck').checked = true;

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

        if (
          !retriedWithNewReference &&
          data.error === 'Portal did not redirect to receipt generation. Check required fields or slot availability and try again.'
        ) {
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
              error: referenceResult.data.error || 'Could not obtain a new reference number. Your draft is saved.'
            };
            break;
          }

          if (Array.isArray(referenceResult.data.holidays)) {
            addPortalHolidays(referenceResult.data.holidays);
          }
          if (referenceResult.data.sessionToken || referenceResult.data.cookieString) {
            setPortalVerified(true, {
              sessionToken: referenceResult.data.sessionToken || portalSession.sessionToken,
              cookieString: referenceResult.data.cookieString || portalSession.cookieString
            });
          }

          payload.requestNumber = referenceResult.data.requestNumber;
          $('requestNumber').value = referenceResult.data.requestNumber;
          saveDraft(true, true);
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
      }

      lastReceiptHtml = data.receiptHtml || '';
      lastReceiptFilename = `NID-Receipt-${reqNo || 'enrollment'}.html`;

      // Persist full submitted form details + receipt into Studio Dashboard storage for reuse
      upsertStudioRecord('submitted', {
        receiptData: data.receiptData || null,
        receiptHtml: lastReceiptHtml
      });
      saveDraft(true);

      // Directly open OS/browser printer dialog without showing any popup modal, then return to Dashboard
      printReceiptDirectly(lastReceiptHtml, { returnToDashboard: true });
      showToast(`Submitted (${reqNo}). Opening printer...`);
    } catch (err) {
      showToast(`Submission network error: ${err.message}`);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  }

  // ==================== DRAFT SAVE / LOAD ====================
  function saveDraft(silent = false, autoSaveRecord = false) {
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
    // Keep an in-progress Dashboard record at explicit save, step changes, and refreshes.
    if (!silent) {
      upsertStudioRecord('draft', { formData: data, explicitSave: true });
      showToast(`Saved as Draft (In Progress) · Ref ${$('requestNumber').value}`);
    } else if (autoSaveRecord && hasMeaningfulFormData(data)) {
      const existing = loadStudioRecords().find((record) => record.requestNumber === data._requestNumber);
      if (!existing || existing.status !== 'submitted' || editingContext) {
        upsertStudioRecord('draft', { formData: data });
      }
    }
  }

  function applyFormDataObject(data) {
    if (!data || typeof data !== 'object') return;
    if (data._requestNumber || data.requestNumber) {
      $('requestNumber').value = data._requestNumber || data.requestNumber;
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
      $('appointmentLocation').value = DEFAULT_APPOINTMENT_LOCATION;
    }
    if ($('declarationCheck')) $('declarationCheck').checked = true;

    syncBirthPlaceOther();
    syncFatherVisibility();
    syncGuardianVisibility();
    syncCitizenshipRules();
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

  function clearAllFormFields(keepRequestNumber = false) {
    localStorage.removeItem(STORAGE_KEY);
    if (keepRequestNumber !== true) {
      editingContext = null;
    }
    const preservedReq = keepRequestNumber === true ? $('requestNumber').value : '';
    $('regForm').reset();
    $('requestNumber').value = preservedReq || generateRequestNumber();
    $('fatherStatus').value = '1';
    $('appointmentLocation').value = DEFAULT_APPOINTMENT_LOCATION;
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
    syncAllSearchSelects();
    maxVisitedStep = 0;
    goToStep(0);
    showToast('Form cleared.');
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
    $('appointmentLocation').value = DEFAULT_APPOINTMENT_LOCATION;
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
    syncAllSearchSelects();

    maxVisitedStep = 4;
    saveDraft(true);
    if (currentStep === 4) buildPreview();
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
            cookieString: data.cookieString || portalSession.cookieString
          });
          if (data.requestNumber) {
            $('requestNumber').value = data.requestNumber;
          }
          if (Array.isArray(data.holidays) && data.holidays.length) {
            addPortalHolidays(data.holidays);
          }
          if (mob && !$('mobilePhone').value) {
            $('mobilePhone').value = mob;
          }
          requireOtpEntryLock = false;
          saveDraft(true);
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

    prevUpdates.unshift({
      at: nowIso,
      bsDate: nowBs,
      action: actionLabel,
      referenceNumber: reqNo,
      previousReferenceNumber:
        existing && existing.requestNumber && existing.requestNumber !== reqNo ? existing.requestNumber : '',
      changedFields
    });

    const locObj = DATA.appointmentLocations.find(([c]) => c === formData.appointmentLocation);
    const apLocLabel = locObj ? locObj[1].split(' / ')[0] : formData.appointmentLocation || '';

    const record = {
      id: existing ? existing.id : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      requestNumber: reqNo,
      status,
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
      updates: prevUpdates.slice(0, 20),
      formData,
      receiptData: extra.receiptData !== undefined ? extra.receiptData : existing ? existing.receiptData : null,
      receiptHtml: extra.receiptHtml !== undefined ? extra.receiptHtml : existing ? existing.receiptHtml : ''
    };

    if (existingIdx >= 0) {
      records.splice(existingIdx, 1);
    }
    records.unshift(record);
    saveStudioRecords(records);
    StudioStorageAdapter.syncRecordToDb(record);
    if (status === 'submitted') {
      editingContext = null;
    } else if (editingContext) {
      editingContext.sourceId = record.id;
      editingContext.baselineFormData = { ...formData };
    }
    renderDashboard();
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

  function applyDashboardStatsVisibility() {
    const grid = $('dashStatsGrid');
    if (!grid) return;
    grid.classList.toggle('hidden', !uiPrefs.showStats);
  }

  function toggleDashboardStats() {
    uiPrefs.showStats = !uiPrefs.showStats;
    StudioStorageAdapter.saveUiPrefs(uiPrefs);
    StudioStorageAdapter.syncUiPrefsToDb(uiPrefs);
    applyDashboardStatsVisibility();
    showToast(uiPrefs.showStats ? 'Dashboard counts shown (Ctrl+G)' : 'Dashboard counts hidden (Ctrl+G)');
  }

  function showDashboardView(show) {
    const dash = $('dashboardView');
    const form = $('regForm');
    const stepper = document.querySelector('.stepper');
    const actionBar = document.querySelector('.action-bar');
    const toggleBtn = $('toggleDashboardBtn');
    const newBtn = $('dashNewFormBtn');
    if (!dash || !form) return;

    dash.classList.toggle('hidden', !show);
    form.classList.toggle('hidden', show);
    if (stepper) stepper.classList.toggle('hidden', show);
    if (actionBar) actionBar.classList.toggle('hidden', show);
    if ($('validationBanner') && show) $('validationBanner').classList.add('hidden');
    // Remove Dashboard button when inside Dashboard; show + New Enrollment in nav only in Dashboard
    if (toggleBtn) toggleBtn.classList.toggle('hidden', show);
    if (newBtn) newBtn.classList.toggle('hidden', !show);

    if (show) {
      applyDashboardStatsVisibility();
      renderDashboard();
      updatePortalBadge();
    }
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

    function closeAndStay() {
      closeModal('receiptPrintModal');
    }

    if (closeBtn) closeBtn.addEventListener('click', closeAndStay);
    if (topCloseBtn) topCloseBtn.addEventListener('click', closeAndStay);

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

    const allDraftCount = records.filter((r) => r.status !== 'submitted').length;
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

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="dash-empty-row">No applications yet. Click <strong>+ New Enrollment</strong> in the top bar to start.</td></tr>`;
      return;
    }

    filtered.forEach((rec) => {
      const isDone = rec.status === 'submitted' && Boolean(rec.receiptHtml);
      const tr = document.createElement('tr');
      const fullName = rec.applicantNameEn || rec.applicantNameNp || '(Unnamed)';
      const subName = rec.applicantNameEn && rec.applicantNameNp ? `<div class="activity-meta">${escapeHtml(rec.applicantNameNp)}</div>` : '';
      const phone = rec.mobilePhone || rec.secondaryPhone || '—';
      const appt = [rec.appointmentLocationLabel, rec.appointmentDateBs, rec.appointmentTimeSlot].filter(Boolean).join(' · ') || '—';
      const timeStr = formatRecordDate(isDone ? rec.submittedAt || rec.updatedAt : rec.updatedAt);

      const updatesList = Array.isArray(rec.updates) ? rec.updates : [];
      const latestUpd = updatesList[0];
      const changedSummary =
        latestUpd && Array.isArray(latestUpd.changedFields) && latestUpd.changedFields.length
          ? `${latestUpd.changedFields.slice(0, 2).join(', ')}${latestUpd.changedFields.length > 2 ? ` +${latestUpd.changedFields.length - 2}` : ''}`
          : latestUpd
          ? latestUpd.action
          : isDone
          ? 'Submitted'
          : 'Saved Draft';
      const historyTooltip = updatesList
        .slice(0, 6)
        .map((u) => `${formatRecordDate(u.at)} · ${u.action}${u.changedFields && u.changedFields.length ? ` (${u.changedFields.join(', ')})` : ''}`)
        .join('\n');

      const statusBadge = isDone
        ? '<span class="status-pill done">✓ Done</span>'
        : '<span class="status-pill in-progress">In Progress</span>';

      tr.innerHTML = `
        <td>${statusBadge}</td>
        <td><span class="ref-code-badge">${escapeHtml(rec.requestNumber)}</span></td>
        <td><div>${escapeHtml(fullName)}</div>${subName}</td>
        <td>${escapeHtml(phone)}</td>
        <td>${escapeHtml(appt)}</td>
        <td title="${escapeHtml(historyTooltip)}">
          <div class="dash-actions-cell" style="justify-content: space-between; align-items: center;">
            <div>
              <span class="activity-pill">${escapeHtml(changedSummary)}</span>
              <div class="activity-meta">${escapeHtml(timeStr)}</div>
            </div>
            <div class="dash-actions-cell">
              <button type="button" class="btn-primary btn-sm dash-edit-btn">Edit</button>
              ${isDone ? '<button type="button" class="btn-secondary btn-sm dash-receipt-btn">Print</button>' : ''}
              <button type="button" class="btn-outline btn-sm dash-delete-btn" title="Delete record">✕</button>
            </div>
          </div>
        </td>
      `;

      tr.querySelector('.dash-edit-btn').addEventListener('click', () => {
        editRecordWithNewReference(rec);
      });

      const recBtn = tr.querySelector('.dash-receipt-btn');
      if (recBtn) {
        recBtn.addEventListener('click', () => {
          lastReceiptHtml = rec.receiptHtml;
          lastReceiptFilename = `NID-Receipt-${rec.requestNumber}.html`;
          printReceiptDirectly(rec.receiptHtml, { returnToDashboard: false });
        });
      }

      tr.querySelector('.dash-delete-btn').addEventListener('click', () => {
        const next = loadStudioRecords().filter((r) => r.id !== rec.id);
        saveStudioRecords(next);
        StudioStorageAdapter.deleteRecordFromDb(rec.id);
        renderDashboard();
        showToast('Application removed.');
      });

      tbody.appendChild(tr);
    });
  }

  async function requestNewEnrollmentReference() {
    const resp = await apiFetch('/api/form/new', { method: 'POST' });
    const data = await resp.json();
    return { status: resp.status, ok: resp.ok, data };
  }

  async function editRecordWithNewReference(record) {
    if (!record) return;
    showToast('Requesting fresh reference number from NID portal...');
    try {
      const { status, ok, data } = await requestNewEnrollmentReference();
      if (status === 401) {
        triggerAutoOtpOnExpiry(
          data.error || 'Session expired — verifying OTP to edit this record with a new reference number.',
          () => editRecordWithNewReference(record)
        );
        return;
      }

      if (!ok || !data.ok || !data.requestNumber) {
        showToast(data.error || 'Could not obtain new reference number from portal.');
        return;
      }

      if (Array.isArray(data.holidays)) addPortalHolidays(data.holidays);
      if (data.sessionToken || data.cookieString) {
        setPortalVerified(true, {
          sessionToken: data.sessionToken || portalSession.sessionToken,
          cookieString: data.cookieString || portalSession.cookieString
        });
      }

      const cloned = { ...(record.formData || {}) };
      cloned._requestNumber = data.requestNumber;
      cloned.appointmentTimeSlot = '';
      if (!cloned.appointmentLocation) {
        cloned.appointmentLocation = DEFAULT_APPOINTMENT_LOCATION;
      }

      // Track edit origin without creating a duplicate draft entry in Dashboard
      editingContext = {
        sourceId: record.id,
        sourceRequestNumber: record.requestNumber,
        sourceStatus: record.status,
        baselineFormData: { ...(record.formData || {}) }
      };

      applyFormDataObject(cloned);
      $('requestNumber').value = data.requestNumber;
      $('appointmentTimeSlot').value = '';
      $('selectedSlotSummary').classList.add('hidden');
      $('dashboard_show_hide').classList.add('hidden');

      saveDraft(true);
      showDashboardView(false);
      maxVisitedStep = 4;
      goToStep(0);
      showToast(`Editing with new Reference No. ${data.requestNumber}`);
    } catch (err) {
      showToast(`Network error while requesting new reference: ${err.message}`);
    }
  }

  async function startFreshNewEnrollment() {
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
          clearAllFormFields(true);
          showDashboardView(false);
          showToast(`New Enrollment ready · Reference No. ${data.requestNumber}`);
          return;
        }
      } catch {
        // Fallback to local clear
      }
    }
    clearAllFormFields(false);
    showDashboardView(false);
  }

  async function checkPortalSessionAlive({ openDashboardIfAlive = false } = {}) {
    updatePortalBadge('Checking...');
    try {
      const resp = await apiFetch('/api/session/check');
      const data = await resp.json();
      if (resp.ok && data.ok && data.alive) {
        if (Array.isArray(data.holidays) && data.holidays.length) {
          addPortalHolidays(data.holidays);
        }
        setPortalVerified(true, {
          mobileNumber: data.mobileNumber !== undefined ? data.mobileNumber : portalSession.mobileNumber,
          sessionToken: data.sessionToken || portalSession.sessionToken,
          cookieString: data.cookieString || portalSession.cookieString
        });
        if (openDashboardIfAlive) {
          showDashboardView(true);
        } else {
          renderDashboard();
        }
        return true;
      }
      setPortalVerified(false, { sessionToken: '', cookieString: '' });
      renderDashboard();
      return false;
    } catch {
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
    document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        dashStatusFilter = tabBtn.dataset.statusFilter || 'all';
        document.querySelectorAll('#dashStatusTabs .dash-tab').forEach((b) => {
          b.classList.toggle('active', b === tabBtn);
        });
        renderDashboard();
      });
    });
    if ($('dashSortSelect')) {
      $('dashSortSelect').addEventListener('change', renderDashboard);
    }
    if ($('toggleDashboardBtn')) {
      $('toggleDashboardBtn').addEventListener('click', () => {
        const isHidden = $('dashboardView').classList.contains('hidden');
        showDashboardView(isHidden);
      });
    }
    if ($('dashGoFormBtn')) {
      $('dashGoFormBtn').addEventListener('click', () => showDashboardView(false));
    }
    if ($('dashNewFormBtn')) {
      $('dashNewFormBtn').addEventListener('click', startFreshNewEnrollment);
    }
    if ($('dashboardSearchInput')) {
      $('dashboardSearchInput').addEventListener('input', renderDashboard);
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
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        toggleDashboardStats();
      }
    });
    renderDashboard();
  }

  function setupDraftAndModals() {
    setupOtpModal();
    setupDashboard();
    $('saveDraftBtn').addEventListener('click', () => saveDraft(false));
    if ($('refreshFormBtn')) {
      $('refreshFormBtn').addEventListener('click', () => clearAllFormFields(false));
    }
    if ($('fillDummyBtn')) {
      $('fillDummyBtn').addEventListener('click', fillDummyData);
    }

    $('regForm').addEventListener('change', () => saveDraft(true));

    // Clear invalid state immediately when user edits a field
    $('regForm').addEventListener('input', (e) => {
      if (e.target.classList.contains('is-invalid')) {
        clearFieldError(e.target);
      }
      saveDraft(true);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
        saveDraft(true, true);
      }
    });
    window.addEventListener('beforeunload', () => saveDraft(true, true));

    $('copyRequestBtn').addEventListener('click', () => {
      const val = $('requestNumber').value;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(val).then(() => showToast(`Copied Reference No. ${val}`));
      } else {
        showToast(`Reference No. ${val}`);
      }
    });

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
    goToStep(0);
    StudioStorageAdapter.syncFromDb();
    checkPortalSessionAlive({ openDashboardIfAlive: true });
  });
})();
