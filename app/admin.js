(() => {
  'use strict';

  const POLL_INTERVAL_MS = 3000;
  const COUNTDOWN_INTERVAL_MS = 1000;
  const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];
  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

  const state = {
    data: null,
    activeTab: 'calendar',
    currentMonth: getLocalTodayYmd().slice(0, 7),
    selectedDate: getLocalTodayYmd(),
    selectedEventId: null,
    rosterSearch: '',
    rosterFilter: 'all',
    memberSearch: '',
    memberFilter: 'all',
    statsSearch: '',
    statsFilter: 'all',
    statsSortKey: 'name',
    statsSortDir: 'asc',
    revealedPinIds: new Set(),
    pendingMarkIds: new Set(),
    firstRunTouched: false,
    pollTimerId: null,
    countdownTimerId: null,
    fetchInFlight: false,
    requestSeq: 0,
    isTerminated: false,
    lastKnownSessionEvent: null,
    lastQrImageKey: '',
    qrCacheNonce: 0,
    qrTargetEventId: null,
    lastSelectedAddress: '',
    lastCalendarHtml: '',
    lastRosterHtml: '',
    lastMembersHtml: '',
    lastStatsHtml: '',
    lastQrAttendeesHtml: '',
    bulkRows: [],
    rosterRows: [],
    rosterImportEventId: null,
    nextRowId: 1,
    confirmResolver: null,
    ocrBusyTarget: null,
  };

  const els = {};

  function byId(id) {
    return document.getElementById(id);
  }

  function cacheElements() {
    const ids = [
      'clubNameBtn', 'liveQrPill', 'liveQrPillText', 'openSettingsBtn',
      'globalErrorBar', 'globalErrorText', 'globalRetryBtn', 'globalErrorCloseBtn',
      'firstRunBar', 'firstRunForm', 'firstClubInput', 'firstGoalInput', 'firstRunSubmitBtn', 'firstRunError',
      'viewCalendar', 'viewMembers', 'viewStats',
      'calMonthTitle', 'calPrevMonth', 'calTodayBtn', 'calNextMonth', 'newEventBtn',
      'kpiEvents', 'kpiEventsSub', 'kpiAttends', 'kpiAttendsSub', 'kpiActiveMembers', 'kpiActiveMembersSub', 'kpiAchieved', 'kpiAchievedSub',
      'calendarGrid', 'dayPanelDateTitle', 'dayPanelEventCount', 'addEventOnDayBtn',
      'dayEventSwitcher', 'dayEventContent', 'dayEmptyState', 'dayEmptyText', 'emptyAddEventBtn',
      'selectedEventTitle', 'selectedEventMeta', 'editSelectedEventBtn', 'selectedEventCounts',
      'openQrBtn', 'openQrBtnLabel', 'openRosterImportBtn',
      'rosterSearchInput', 'rosterFilterPills', 'rosterList',
      'membersCountSummary', 'openAddMemberBtn', 'openBulkMembersBtn',
      'memberSearchInput', 'memberFilterPills', 'membersTable', 'membersTableBody',
      'membersEmptyState', 'membersEmptyTitle', 'membersEmptyDesc', 'membersEmptyActions', 'emptyAddMemberBtn', 'emptyBulkMemberBtn',
      'statsMonthTitle', 'statsPrevMonth', 'statsTodayBtn', 'statsNextMonth', 'downloadExcelBtn',
      'statsKpiGoal', 'statsKpiEventsSub', 'statsKpiAchieved', 'statsKpiAchievedSub', 'statsKpiShortfall', 'statsKpiGrace',
      'statsSearchInput', 'statsFilterPills', 'statsExcludedNote',
      'statsTable', 'statsTableBody', 'statsEmptyState', 'statsEmptyTitle', 'statsEmptyDesc',
      'eventModal', 'eventModalTitle', 'eventForm', 'eventIdInput', 'eventTitleInput', 'eventDateInput', 'eventTimeInput', 'eventFormError', 'eventSubmitBtn',
      'memberModal', 'memberModalTitle', 'memberForm', 'memberEditIdInput', 'memberNameInput', 'memberJoinedInput', 'memberFormError', 'memberSubmitBtn',
      'bulkMembersModal', 'bulkDefaultJoined', 'bulkApplyJoinedBtn', 'bulkTextInput', 'bulkParseTextBtn',
      'bulkOcrSelectBtn', 'bulkOcrFileInput', 'bulkOcrDropzone', 'bulkOcrPreview', 'bulkOcrStatus',
      'bulkReviewSummary', 'bulkAddRowBtn', 'bulkClearRowsBtn', 'bulkReviewList', 'bulkMembersError', 'bulkMembersSubmitBtn',
      'rosterImportModal', 'rosterImportEventInfo', 'rosterImportText', 'rosterParseTextBtn',
      'rosterOcrSelectBtn', 'rosterOcrFileInput', 'rosterOcrDropzone', 'rosterOcrPreview', 'rosterOcrStatus',
      'rosterImportSummary', 'rosterAddRowBtn', 'rosterClearRowsBtn', 'rosterImportReviewList', 'rosterImportError', 'rosterImportSubmitBtn',
      'qrModal', 'qrModalTitle', 'qrModalSubtitle', 'qrSetupPane', 'qrNoAddressBox', 'qrRefreshAddrBtn',
      'qrOpenForm', 'qrAddressSelect', 'qrMinutesInput', 'qrMinutePresets', 'qrOpenError', 'qrOpenSubmitBtn',
      'qrLivePane', 'qrOtherEventNotice', 'qrOtherEventText', 'qrImage', 'qrImageFallback',
      'qrCountdownText', 'qrLiveCountText', 'qrUrlText', 'qrCopyUrlBtn', 'qrAttendeeSub', 'qrLiveAttendees', 'qrLiveError', 'qrCloseSessionBtn',
      'settingsModal', 'settingsForm', 'settingsClubInput', 'settingsGoalInput', 'settingsFormError', 'settingsSubmitBtn',
      'backupDownloadBtn', 'quitServerBtn',
      'confirmModal', 'confirmModalTitle', 'confirmCloseBtn', 'confirmMessage', 'confirmCancelBtn', 'confirmOkBtn',
      'quitOverlay', 'toastContainer',
    ];
    for (const id of ids) {
      els[id] = byId(id);
    }
    els.navTabs = Array.from(document.querySelectorAll('.nav-tab'));
  }

  /* ===== 날짜 및 문자열 유틸리티 ===== */
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getLocalTodayYmd() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseYmd(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  }

  function parseYm(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]) };
  }

  function formatYmd(y, m, d) {
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function formatYm(y, m) {
    return `${y}-${pad2(m)}`;
  }

  function shiftMonth(ym, delta) {
    const parsed = parseYm(ym);
    if (!parsed) return getLocalTodayYmd().slice(0, 7);
    const dt = new Date(parsed.y, parsed.m - 1 + delta, 1);
    return formatYm(dt.getFullYear(), dt.getMonth() + 1);
  }

  function formatMonthKo(ym) {
    const parsed = parseYm(ym);
    if (!parsed) return ym || '';
    return `${parsed.y}년 ${parsed.m}월`;
  }

  function getWeekdayIndex(ymd) {
    const p = parseYmd(ymd);
    if (!p) return 0;
    return new Date(p.y, p.m - 1, p.d).getDay();
  }

  function formatDateKo(ymd) {
    const p = parseYmd(ymd);
    if (!p) return ymd || '';
    const wd = WEEKDAYS_KO[getWeekdayIndex(ymd)];
    return `${p.m}월 ${p.d}일 (${wd})`;
  }

  function formatFullDateKo(ymd) {
    const p = parseYmd(ymd);
    if (!p) return ymd || '';
    const wd = WEEKDAYS_KO[getWeekdayIndex(ymd)];
    return `${p.y}년 ${p.m}월 ${p.d}일 (${wd})`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatCountdown(endsAt) {
    const remainSec = Math.max(0, Math.ceil((Number(endsAt) - Date.now()) / 1000));
    const hrs = Math.floor(remainSec / 3600);
    const mins = Math.floor((remainSec % 3600) / 60);
    const secs = remainSec % 60;
    if (hrs > 0) {
      return `${hrs}:${pad2(mins)}:${pad2(secs)}`;
    }
    return `${pad2(mins)}:${pad2(secs)}`;
  }

  function extractCandidateNames(text) {
    const rawLines = String(text || '').split(/\r?\n/);
    const out = [];
    for (const line of rawLines) {
      const chunks = line.split(/[,;\t|]+/);
      for (const chunk of chunks) {
        let cleaned = chunk.trim();
        if (!cleaned) continue;
        cleaned = cleaned
          .replace(/^\s*(?:\[\d{1,3}\]|\(\d{1,3}\)|\d{1,3}\s*[.)\]:-])\s*/, '')
          .replace(/^\s*[-\u2022\u00B7*\u25AA\u25B8\u25BA\u25B6\u2713\u2714\u2611\u25A1\u25A0\u25CB\u25CF]+\s*/, '')
          .trim();
        if (cleaned) {
          out.push(cleaned);
        }
      }
    }
    return out;
  }

  function parseFilenameFromDisposition(disposition, fallback) {
    if (!disposition) return fallback;
    const utf8Match = /filename\*=UTF-8''([^;\n]+)/i.exec(disposition);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      } catch (_err) {
        // fallback below
      }
    }
    const plainMatch = /filename="?([^";\n]+)"?/i.exec(disposition);
    if (plainMatch && plainMatch[1]) {
      return plainMatch[1].trim();
    }
    return fallback;
  }

  /* ===== 토스트 & 알림 ===== */
  function showToast(message, type) {
    const toast = document.createElement('div');
    toast.className = 'toast' + (type === 'error' ? ' is-error' : type === 'success' ? ' is-success' : '');
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3200);
  }

  function showGlobalError(message) {
    els.globalErrorText.textContent = message;
    els.globalErrorBar.hidden = false;
  }

  function hideGlobalError() {
    els.globalErrorBar.hidden = true;
    els.globalErrorText.textContent = '';
  }

  function setInlineError(el, message) {
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  async function copyToClipboard(text) {
    const str = String(text || '');
    if (!str) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(str);
        return true;
      } catch (_err) {
        // fallback below
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (_err) {
      return false;
    }
  }

  /* ===== 확인 모달 ===== */
  function askConfirm(options) {
    const title = options.title || '확인';
    const message = options.message || '';
    const confirmText = options.confirmText || '확인';
    const isDanger = Boolean(options.danger);

    els.confirmModalTitle.textContent = title;
    els.confirmMessage.textContent = message;
    els.confirmOkBtn.textContent = confirmText;
    els.confirmOkBtn.className = isDanger ? 'btn btn-danger' : 'btn btn-primary';
    els.confirmModal.hidden = false;
    els.confirmOkBtn.focus();

    return new Promise((resolve) => {
      state.confirmResolver = resolve;
    });
  }

  function resolveConfirm(result) {
    els.confirmModal.hidden = true;
    if (typeof state.confirmResolver === 'function') {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(Boolean(result));
    }
  }

  /* ===== 모달 공통 열기/닫기 ===== */
  function openModal(id) {
    const el = byId(id);
    if (!el) return;
    el.hidden = false;
  }

  function closeModal(id) {
    const el = byId(id);
    if (!el) return;
    el.hidden = true;
  }

  function isModalOpen(id) {
    const el = byId(id);
    return Boolean(el && !el.hidden);
  }

  /* ===== API 통신 ===== */
  async function apiGet(url) {
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        headers: { 'Accept': 'application/json' },
      });
    } catch (_err) {
      throw new Error('서버와 연결하지 못했습니다. 모임체크 프로그램이 실행 중인지 확인해 주세요.');
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch (_err) {
      payload = null;
    }
    if (!res.ok) {
      throw new Error((payload && payload.error) || `요청을 처리하지 못했습니다. (${res.status})`);
    }
    return payload;
  }

  async function apiPost(url, body) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Moim': '1',
        },
        body: JSON.stringify(body || {}),
      });
    } catch (_err) {
      throw new Error('서버와 통신하지 못했습니다. 프로그램 실행 상태를 확인해 주세요.');
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch (_err) {
      payload = null;
    }
    if (!res.ok) {
      throw new Error((payload && payload.error) || `요청을 처리하지 못했습니다. (${res.status})`);
    }
    return payload;
  }

  async function downloadFile(url, fallbackFilename) {
    let res;
    try {
      res = await fetch(url, { method: 'GET', cache: 'no-store' });
    } catch (_err) {
      throw new Error('파일을 내려받지 못했습니다. 서버 연결을 확인해 주세요.');
    }
    if (!res.ok) {
      let msg = `다운로드에 실패했습니다. (${res.status})`;
      try {
        const data = await res.json();
        if (data && data.error) msg = data.error;
      } catch (_err) {
        // non-json error
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const filename = parseFilenameFromDisposition(res.headers.get('Content-Disposition'), fallbackFilename);
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }

  /* ===== 상태 조회 및 3초 폴링 ===== */
  async function loadState(options) {
    const opts = options || {};
    if (state.isTerminated) return false;
    if (opts.isPoll && state.fetchInFlight) return false;

    const targetMonth = opts.month || state.currentMonth;
    const seq = ++state.requestSeq;
    state.fetchInFlight = true;
    try {
      const data = await apiGet(`/api/state?month=${encodeURIComponent(targetMonth)}`);
      if (seq < state.requestSeq || state.isTerminated) {
        return false;
      }
      const prevSession = state.data ? state.data.session : null;
      state.data = normalizeStateData(data, targetMonth);
      state.currentMonth = state.data.month;

      if (opts.isInitial) {
        const todayYm = state.data.today.slice(0, 7);
        if (state.currentMonth === todayYm) {
          state.selectedDate = state.data.today;
        } else {
          state.selectedDate = pickDefaultDateForMonth(state.data.month, state.data.events, state.data.today);
        }
      } else if (opts.selectMonthDefault) {
        state.selectedDate = pickDefaultDateForMonth(state.data.month, state.data.events, state.data.today);
        state.selectedEventId = null;
      }

      if (opts.focusDate) {
        state.selectedDate = opts.focusDate;
      }
      if (opts.focusEventId !== undefined) {
        state.selectedEventId = opts.focusEventId;
      }

      syncSelectedEvent();
      updateLastKnownSessionEvent();
      hideGlobalError();
      renderApp({ isPoll: Boolean(opts.isPoll), preserveScroll: Boolean(opts.isPoll || opts.preserveScroll) });

      if (prevSession && !state.data.session && opts.isPoll) {
        showToast('QR 출석 접수가 종료되었습니다.', 'info');
      }

      syncPollingTimers();
      return true;
    } catch (err) {
      if (!opts.isPoll) {
        showGlobalError(err.message || '데이터를 불러오지 못했습니다.');
      }
      return false;
    } finally {
      if (seq === state.requestSeq) {
        state.fetchInFlight = false;
      }
    }
  }

  function normalizeStateData(raw, fallbackMonth) {
    const safe = raw && typeof raw === 'object' ? raw : {};
    const today = typeof safe.today === 'string' && parseYmd(safe.today) ? safe.today : getLocalTodayYmd();
    const month = typeof safe.month === 'string' && parseYm(safe.month) ? safe.month : fallbackMonth;
    const members = Array.isArray(safe.members)
      ? safe.members.map((m) => ({
          id: Number(m.id),
          name: String(m.name || ''),
          joined: String(m.joined || ''),
          active: Boolean(m.active),
          pin: String(m.pin || ''),
        }))
      : [];
    const events = Array.isArray(safe.events)
      ? safe.events.map((ev) => ({
          id: Number(ev.id),
          title: String(ev.title || ''),
          date: String(ev.date || ''),
          time: String(ev.time || ''),
          marks: ev.marks && typeof ev.marks === 'object' ? ev.marks : {},
          sources: ev.sources && typeof ev.sources === 'object' ? ev.sources : {},
        }))
      : [];
    events.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.time !== b.time) return a.time.localeCompare(b.time);
      return a.id - b.id;
    });
    const session = safe.session && typeof safe.session === 'object'
      ? {
          eventId: Number(safe.session.eventId),
          url: String(safe.session.url || ''),
          endsAt: Number(safe.session.endsAt || 0),
        }
      : null;
    const addresses = Array.isArray(safe.addresses)
      ? safe.addresses.map((a) => String(a || '')).filter(Boolean)
      : [];

    return {
      club: String(safe.club || ''),
      goal: Number.isFinite(Number(safe.goal)) ? Number(safe.goal) : 2,
      today,
      month,
      members,
      events,
      session,
      addresses,
    };
  }

  function pickDefaultDateForMonth(ym, events, today) {
    if (today && today.slice(0, 7) === ym) {
      return today;
    }
    if (events && events.length > 0) {
      return events[0].date;
    }
    return `${ym}-01`;
  }

  function getEventsOnDate(ymd) {
    if (!state.data) return [];
    return state.data.events.filter((ev) => ev.date === ymd);
  }

  function getEventById(id) {
    if (!state.data || id == null) return null;
    return state.data.events.find((ev) => ev.id === Number(id)) || null;
  }

  function syncSelectedEvent() {
    if (!state.data) {
      state.selectedEventId = null;
      return;
    }
    const dayEvents = getEventsOnDate(state.selectedDate);
    if (dayEvents.length === 0) {
      state.selectedEventId = null;
      return;
    }
    const stillExists = dayEvents.some((ev) => ev.id === state.selectedEventId);
    if (!stillExists) {
      state.selectedEventId = dayEvents[0].id;
    }
  }

  function updateLastKnownSessionEvent() {
    if (!state.data || !state.data.session) {
      state.lastKnownSessionEvent = null;
      return;
    }
    const sid = state.data.session.eventId;
    const found = getEventById(sid);
    if (found) {
      state.lastKnownSessionEvent = {
        id: found.id,
        title: found.title,
        date: found.date,
        time: found.time,
      };
    } else if (state.lastKnownSessionEvent && state.lastKnownSessionEvent.id !== sid) {
      state.lastKnownSessionEvent = null;
    }
  }

  function syncPollingTimers() {
    const hasSession = Boolean(state.data && state.data.session && !state.isTerminated);
    if (hasSession) {
      if (!state.pollTimerId) {
        state.pollTimerId = setInterval(() => {
          loadState({ isPoll: true });
        }, POLL_INTERVAL_MS);
      }
      if (!state.countdownTimerId) {
        state.countdownTimerId = setInterval(updateLiveCountdowns, COUNTDOWN_INTERVAL_MS);
      }
    } else {
      stopAllTimers();
    }
  }

  function stopAllTimers() {
    if (state.pollTimerId) {
      clearInterval(state.pollTimerId);
      state.pollTimerId = null;
    }
    if (state.countdownTimerId) {
      clearInterval(state.countdownTimerId);
      state.countdownTimerId = null;
    }
  }

  function updateLiveCountdowns() {
    if (!state.data || !state.data.session) {
      stopAllTimers();
      return;
    }
    const s = state.data.session;
    const remainText = formatCountdown(s.endsAt);
    const ev = getEventById(s.eventId);
    const presentCount = ev ? countEventMarks(ev).P : null;

    els.liveQrPillText.textContent =
      presentCount !== null
        ? `QR 접수 중 · ${remainText} · ${presentCount}명`
        : `QR 접수 중 · ${remainText}`;

    if (isModalOpen('qrModal') && !els.qrLivePane.hidden) {
      els.qrCountdownText.textContent = remainText;
    }

    const selectedEv = getEventById(state.selectedEventId);
    if (selectedEv && selectedEv.id === s.eventId) {
      els.openQrBtnLabel.textContent = `QR 보기 (${remainText})`;
    }

    if (s.endsAt <= Date.now() && !state.fetchInFlight) {
      loadState({ isPoll: true });
    }
  }

  /* ===== 통계 & 집계 계산 ===== */
  function countEventMarks(ev) {
    const counts = { P: 0, A: 0, X: 0, qrP: 0 };
    if (!ev || !ev.marks) return counts;
    for (const key of Object.keys(ev.marks)) {
      const val = ev.marks[key];
      if (val === 'P') {
        counts.P += 1;
        if (ev.sources && ev.sources[key] === 'QR') {
          counts.qrP += 1;
        }
      } else if (val === 'A') {
        counts.A += 1;
      } else if (val === 'X') {
        counts.X += 1;
      }
    }
    return counts;
  }

  function computeMonthlyStats(data) {
    const month = data.month;
    const goal = Math.max(0, Number(data.goal) || 0);
    const events = data.events;
    const totalEvents = events.length;

    let excludedFutureCount = 0;
    let achievedCount = 0;
    let shortfallCount = 0;
    let graceCount = 0;
    let activeEligibleCount = 0;
    let totalAttendanceMarks = 0;

    for (const ev of events) {
      totalAttendanceMarks += countEventMarks(ev).P;
    }

    const rows = [];
    for (const member of data.members) {
      const joinedMonth = (member.joined || '').slice(0, 7);
      if (joinedMonth && joinedMonth > month) {
        excludedFutureCount += 1;
        continue;
      }
      const key = String(member.id);
      let present = 0;
      let absent = 0;
      let excused = 0;
      let unmarked = 0;
      for (const ev of events) {
        const mark = ev.marks[key] || '';
        if (mark === 'P') present += 1;
        else if (mark === 'A') absent += 1;
        else if (mark === 'X') excused += 1;
        else unmarked += 1;
      }

      const isJoiningMonth = joinedMonth === month;
      let status = 'shortfall';
      if (!member.active) {
        status = 'inactive';
      } else {
        activeEligibleCount += 1;
        if (present >= goal) {
          status = 'achieved';
          achievedCount += 1;
        } else if (isJoiningMonth) {
          status = 'grace';
          graceCount += 1;
        } else {
          status = 'shortfall';
          shortfallCount += 1;
        }
      }

      rows.push({
        member,
        joinedMonth,
        isJoiningMonth,
        present,
        absent,
        excused,
        unmarked,
        hasAnyRecord: present + absent + excused > 0,
        status,
      });
    }

    return {
      month,
      goal,
      totalEvents,
      totalAttendanceMarks,
      excludedFutureCount,
      achievedCount,
      shortfallCount,
      graceCount,
      activeEligibleCount,
      rows,
    };
  }

  /* ===== 전체 렌더링 ===== */
  function renderApp(options) {
    if (!state.data) return;
    const isPoll = Boolean(options && options.isPoll);
    const preserveScroll = Boolean(options && (options.preserveScroll || options.isPoll));

    renderTopbar();
    renderFirstRunBar();

    const stats = computeMonthlyStats(state.data);

    if (state.activeTab === 'calendar') {
      renderCalendarView(stats, preserveScroll);
    } else if (state.activeTab === 'members') {
      renderMembersView(preserveScroll);
    } else if (state.activeTab === 'stats') {
      renderStatsView(stats, preserveScroll);
    }

    if (isModalOpen('qrModal')) {
      renderQrModal({ fromPoll: isPoll });
    }

    if (isPoll && isModalOpen('rosterImportModal')) {
      refreshRosterRowStatuses();
    }
  }

  function renderTopbar() {
    const club = state.data.club.trim();
    if (club) {
      els.clubNameBtn.textContent = club;
      els.clubNameBtn.classList.remove('is-placeholder');
      document.title = `${club} · 모임체크`;
    } else {
      els.clubNameBtn.textContent = '모임 이름 설정';
      els.clubNameBtn.classList.add('is-placeholder');
      document.title = '모임체크 — 동호회 출석 관리';
    }

    const session = state.data.session;
    if (session) {
      els.liveQrPill.hidden = false;
      updateLiveCountdowns();
    } else {
      els.liveQrPill.hidden = true;
    }

    for (const tabBtn of els.navTabs) {
      const active = tabBtn.dataset.tab === state.activeTab;
      tabBtn.classList.toggle('is-active', active);
      tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  function renderFirstRunBar() {
    const needsSetup = state.data.club.trim() === '';
    els.firstRunBar.hidden = !needsSetup;
    if (needsSetup && !state.firstRunTouched) {
      els.firstGoalInput.value = String(state.data.goal || 2);
    }
  }

  function switchTab(tab) {
    if (state.activeTab === tab) return;
    state.activeTab = tab;
    els.viewCalendar.hidden = tab !== 'calendar';
    els.viewMembers.hidden = tab !== 'members';
    els.viewStats.hidden = tab !== 'stats';

    state.lastCalendarHtml = '';
    state.lastRosterHtml = '';
    state.lastMembersHtml = '';
    state.lastStatsHtml = '';

    renderApp({ isPoll: false });
  }

  /* ===== 탭 1: 출석 달력 & 선택일 출석부 ===== */
  function renderCalendarView(stats, isPoll) {
    els.calMonthTitle.textContent = formatMonthKo(state.data.month);

    const activeTotal = state.data.members.filter((m) => m.active).length;
    const inactiveTotal = state.data.members.length - activeTotal;
    const avgAttend = stats.totalEvents > 0
      ? (stats.totalAttendanceMarks / stats.totalEvents).toFixed(1).replace(/\.0$/, '')
      : '0';

    els.kpiEvents.textContent = `${stats.totalEvents}회`;
    els.kpiEventsSub.textContent = stats.totalEvents > 0 ? '이번 달 등록 모임' : '새 모임을 추가해 보세요';

    els.kpiAttends.textContent = `${stats.totalAttendanceMarks}명`;
    els.kpiAttendsSub.textContent = `모임당 평균 ${avgAttend}명`;

    els.kpiActiveMembers.textContent = `${activeTotal}명`;
    els.kpiActiveMembersSub.textContent = inactiveTotal > 0
      ? `전체 ${state.data.members.length}명 · 비활성 ${inactiveTotal}명`
      : `전체 ${state.data.members.length}명`;

    els.kpiAchieved.textContent = `${stats.achievedCount}명`;
    const targetMembers = stats.achievedCount + stats.shortfallCount;
    els.kpiAchievedSub.textContent = stats.graceCount > 0
      ? `월 ${stats.goal}회 기준 · 대상 ${targetMembers}명 · 유예 ${stats.graceCount}명`
      : `월 ${stats.goal}회 기준 · 대상 ${targetMembers}명`;

    renderCalendarGrid();
    renderDayPanel(isPoll);
  }

  function renderCalendarGrid() {
    const parsed = parseYm(state.data.month);
    if (!parsed) return;
    const { y, m } = parsed;
    const firstWeekday = new Date(y, m - 1, 1).getDay();
    const totalDays = new Date(y, m, 0).getDate();
    const totalCells = Math.ceil((firstWeekday + totalDays) / 7) * 7;

    const eventsByDate = new Map();
    for (const ev of state.data.events) {
      if (!eventsByDate.has(ev.date)) {
        eventsByDate.set(ev.date, []);
      }
      eventsByDate.get(ev.date).push(ev);
    }

    const sessionEventId = state.data.session ? state.data.session.eventId : null;
    const cellsHtml = [];

    for (let idx = 0; idx < totalCells; idx += 1) {
      const dt = new Date(y, m - 1, 1 - firstWeekday + idx);
      const cellYmd = formatYmd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
      const inCurrentMonth = dt.getMonth() + 1 === m && dt.getFullYear() === y;
      const weekday = dt.getDay();
      const isToday = cellYmd === state.data.today;
      const isSelected = cellYmd === state.selectedDate;
      const isWeekend = weekday === 0 || weekday === 6;
      const dayEvents = inCurrentMonth ? (eventsByDate.get(cellYmd) || []) : [];

      const cellClasses = ['cal-cell'];
      if (!inCurrentMonth) cellClasses.push('is-other-month');
      if (isWeekend) cellClasses.push('is-weekend');
      if (isToday) cellClasses.push('is-today');
      if (isSelected) cellClasses.push('is-selected');

      const dayNumClass = weekday === 0 ? 'cal-day-num is-sun' : weekday === 6 ? 'cal-day-num is-sat' : 'cal-day-num';

      let eventsHtml = '';
      if (dayEvents.length > 0) {
        const visibleEvents = dayEvents.slice(0, 3);
        const chips = visibleEvents.map((ev) => {
          const presentCount = countEventMarks(ev).P;
          const isActiveEv = ev.id === state.selectedEventId;
          const isQrLive = sessionEventId === ev.id;
          return (
            `<button type="button" class="cal-event-chip${isActiveEv ? ' is-active-event' : ''}" ` +
            `data-cal-event-id="${ev.id}" data-cal-date="${cellYmd}" title="${escapeHtml(ev.time ? ev.time + ' ' + ev.title : ev.title)}">` +
            `<span class="cal-event-left">` +
            (isQrLive ? '<span class="cal-event-live" aria-label="QR 접수 중"></span>' : '') +
            `<span class="cal-event-title">${escapeHtml(ev.title)}</span>` +
            `</span>` +
            `<span class="cal-event-count">${presentCount}</span>` +
            `</button>`
          );
        });
        if (dayEvents.length > 3) {
          chips.push(`<span class="cal-event-more">+${dayEvents.length - 3}개 더</span>`);
        }
        eventsHtml = `<div class="cal-events">${chips.join('')}</div>`;
      }

      cellsHtml.push(
        `<div class="${cellClasses.join(' ')}" data-cal-date="${cellYmd}" role="gridcell" tabindex="0" aria-label="${escapeHtml(formatFullDateKo(cellYmd))}">` +
        `<div class="cal-cell-head">` +
        `<span class="${dayNumClass}">${dt.getDate()}</span>` +
        (isToday ? '<span class="cal-today-tag">오늘</span>' : '') +
        `</div>` +
        eventsHtml +
        `</div>`
      );
    }

    const html = cellsHtml.join('');
    if (html !== state.lastCalendarHtml) {
      els.calendarGrid.innerHTML = html;
      state.lastCalendarHtml = html;
    }
  }

  function renderDayPanel(isPoll) {
    els.dayPanelDateTitle.textContent = formatDateKo(state.selectedDate);
    const dayEvents = getEventsOnDate(state.selectedDate);
    els.dayPanelEventCount.textContent = dayEvents.length > 0 ? `모임 ${dayEvents.length}개` : '';

    if (dayEvents.length === 0) {
      els.dayEventSwitcher.hidden = true;
      els.dayEventContent.hidden = true;
      els.dayEmptyState.hidden = false;
      els.dayEmptyText.textContent = `${formatDateKo(state.selectedDate)}에 등록된 모임이 없습니다.`;
      state.lastRosterHtml = '';
      return;
    }

    els.dayEmptyState.hidden = true;
    els.dayEventContent.hidden = false;

    if (dayEvents.length > 1) {
      els.dayEventSwitcher.hidden = false;
      const sessionEventId = state.data.session ? state.data.session.eventId : null;
      const tabsHtml = dayEvents.map((ev) => {
        const active = ev.id === state.selectedEventId;
        const pCount = countEventMarks(ev).P;
        const isLive = sessionEventId === ev.id;
        return (
          `<button type="button" class="event-switch-tab${active ? ' is-active' : ''}" data-switch-event-id="${ev.id}">` +
          (isLive ? '<span class="cal-event-live"></span>' : '') +
          `<span>${escapeHtml(ev.time ? `${ev.time} ${ev.title}` : ev.title)}</span>` +
          `<span>(${pCount})</span>` +
          `</button>`
        );
      }).join('');
      if (els.dayEventSwitcher.innerHTML !== tabsHtml) {
        els.dayEventSwitcher.innerHTML = tabsHtml;
      }
    } else {
      els.dayEventSwitcher.hidden = true;
    }

    const ev = getEventById(state.selectedEventId) || dayEvents[0];
    state.selectedEventId = ev.id;

    els.selectedEventTitle.textContent = ev.title;
    els.selectedEventMeta.textContent = `${formatFullDateKo(ev.date)}${ev.time ? ` · ${ev.time}` : ''}`;

    const rosterMembers = getEventRosterMembers(ev);
    const counts = { P: 0, A: 0, X: 0, U: 0 };
    for (const m of rosterMembers) {
      const mark = ev.marks[String(m.id)] || '';
      if (mark === 'P') counts.P += 1;
      else if (mark === 'A') counts.A += 1;
      else if (mark === 'X') counts.X += 1;
      else counts.U += 1;
    }

    const countsHtml =
      `<span class="count-chip is-present">출석 ${counts.P}</span>` +
      `<span class="count-chip is-absent">불참 ${counts.A}</span>` +
      `<span class="count-chip is-excused">제외 ${counts.X}</span>` +
      `<span class="count-chip">미기록 ${counts.U}</span>`;
    if (els.selectedEventCounts.innerHTML !== countsHtml) {
      els.selectedEventCounts.innerHTML = countsHtml;
    }

    const isThisQrActive = Boolean(state.data.session && state.data.session.eventId === ev.id);
    if (isThisQrActive) {
      els.openQrBtnLabel.textContent = `QR 보기 (${formatCountdown(state.data.session.endsAt)})`;
    } else {
      els.openQrBtnLabel.textContent = 'QR 열기';
    }

    renderRosterList(ev, rosterMembers, isPoll);
  }

  function getEventRosterMembers(ev) {
    const list = state.data.members.filter((m) => {
      if (m.active) return true;
      return Boolean(ev.marks && ev.marks[String(m.id)]);
    });
    list.sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      const cmp = a.name.localeCompare(b.name, 'ko');
      return cmp !== 0 ? cmp : a.id - b.id;
    });
    return list;
  }

  function renderRosterList(ev, rosterMembers, isPoll) {
    if (state.data.members.length === 0) {
      const emptyHtml =
        `<div class="empty-state">` +
        `<p class="empty-title">등록된 회원이 아직 없습니다.</p>` +
        `<p class="empty-desc">회원을 등록하면 이곳에서 출석·불참·제외를 바로 기록할 수 있습니다.</p>` +
        `<div class="empty-actions">` +
        `<button type="button" class="btn btn-sm btn-secondary" data-quick-action="add-member">회원 추가</button>` +
        `<button type="button" class="btn btn-sm btn-primary" data-quick-action="bulk-members">명단 일괄등록</button>` +
        `</div>` +
        `</div>`;
      if (emptyHtml !== state.lastRosterHtml) {
        els.rosterList.innerHTML = emptyHtml;
        state.lastRosterHtml = emptyHtml;
      }
      return;
    }

    const query = state.rosterSearch.trim().toLowerCase();
    const filtered = rosterMembers.filter((m) => {
      if (query && !m.name.toLowerCase().includes(query)) return false;
      const mark = ev.marks[String(m.id)] || '';
      if (state.rosterFilter === 'all') return true;
      if (state.rosterFilter === 'U') return mark === '';
      return mark === state.rosterFilter;
    });

    let html = '';
    if (filtered.length === 0) {
      html =
        `<div class="empty-state">` +
        `<p class="empty-title">조건에 맞는 회원이 없습니다.</p>` +
        `<p class="empty-desc">검색어나 상태 필터를 변경해 보세요.</p>` +
        `</div>`;
    } else {
      html = filtered.map((m) => {
        const key = String(m.id);
        const mark = ev.marks[key] || '';
        const source = ev.sources ? (ev.sources[key] || '') : '';
        const isPending = state.pendingMarkIds.has(m.id);
        const joinedAfter = Boolean(m.joined && ev.date && m.joined > ev.date);

        const subTags = [];
        if (!m.active) {
          subTags.push('<span class="badge badge-muted">비활성</span>');
        }
        if (joinedAfter) {
          subTags.push('<span class="badge badge-muted">이후 가입</span>');
        }
        if (mark && source) {
          const srcCls = source === 'QR' ? 'source-tag is-qr' : source === '명단' ? 'source-tag is-roster' : 'source-tag';
          subTags.push(`<span class="${srcCls}">${escapeHtml(source)}</span>`);
        }

        const clearBtnHtml = mark
          ? `<button type="button" class="mark-clear-btn" data-mark-member="${m.id}" data-mark-status="" title="미기록으로 복원" aria-label="${escapeHtml(m.name)} 미기록으로 복원"${isPending ? ' disabled' : ''}>` +
            `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 3L9 9M9 3L3 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>` +
            `</button>`
          : '<span class="mark-clear-placeholder" aria-hidden="true"></span>';

        return (
          `<div class="roster-row">` +
          `<div class="roster-member-info">` +
          `<div class="roster-member-top"><span class="roster-member-name">${escapeHtml(m.name)}</span></div>` +
          (subTags.length > 0 ? `<div class="roster-member-sub">${subTags.join('')}</div>` : '') +
          `</div>` +
          `<div class="roster-controls-group">` +
          `<div class="status-segment" role="group" aria-label="${escapeHtml(m.name)} 출석 상태">` +
          `<button type="button" class="seg-btn${mark === 'P' ? ' is-active-P' : ''}" data-mark-member="${m.id}" data-mark-status="${mark === 'P' ? '' : 'P'}" aria-pressed="${mark === 'P' ? 'true' : 'false'}"${isPending ? ' disabled' : ''}>출석</button>` +
          `<button type="button" class="seg-btn${mark === 'A' ? ' is-active-A' : ''}" data-mark-member="${m.id}" data-mark-status="${mark === 'A' ? '' : 'A'}" aria-pressed="${mark === 'A' ? 'true' : 'false'}"${isPending ? ' disabled' : ''}>불참</button>` +
          `<button type="button" class="seg-btn${mark === 'X' ? ' is-active-X' : ''}" data-mark-member="${m.id}" data-mark-status="${mark === 'X' ? '' : 'X'}" aria-pressed="${mark === 'X' ? 'true' : 'false'}"${isPending ? ' disabled' : ''}>제외</button>` +
          `</div>` +
          clearBtnHtml +
          `</div>` +
          `</div>`
        );
      }).join('');
    }

    if (html !== state.lastRosterHtml) {
      const prevScroll = els.rosterList.scrollTop;
      els.rosterList.innerHTML = html;
      if (isPoll) {
        els.rosterList.scrollTop = prevScroll;
      }
      state.lastRosterHtml = html;
    }
  }

  async function handleManualMark(memberId, nextStatus) {
    if (!state.data || state.selectedEventId == null) return;
    if (state.pendingMarkIds.has(memberId)) return;

    state.pendingMarkIds.add(memberId);
    state.lastRosterHtml = '';
    const ev = getEventById(state.selectedEventId);
    if (ev) {
      renderRosterList(ev, getEventRosterMembers(ev), true);
    }

    try {
      await apiPost('/api/mark', {
        eventId: state.selectedEventId,
        rows: [{ id: memberId, status: nextStatus }],
        source: '수동',
      });
      await loadState({ preserveScroll: true });
    } catch (err) {
      showToast(err.message || '출석 상태를 저장하지 못했습니다.', 'error');
    } finally {
      state.pendingMarkIds.delete(memberId);
      state.lastRosterHtml = '';
      if (state.data && state.activeTab === 'calendar') {
        renderDayPanel(true);
      }
    }
  }

  /* ===== 탭 2: 회원 관리 ===== */
  function renderMembersView(isPoll) {
    const allMembers = state.data.members;
    const activeCount = allMembers.filter((m) => m.active).length;
    const inactiveCount = allMembers.length - activeCount;

    els.membersCountSummary.textContent = `활동 ${activeCount}명 · 비활성 ${inactiveCount}명 · 전체 ${allMembers.length}명`;

    const query = state.memberSearch.trim().toLowerCase();
    const filtered = allMembers.filter((m) => {
      if (state.memberFilter === 'active' && !m.active) return false;
      if (state.memberFilter === 'inactive' && m.active) return false;
      if (query) {
        const hitName = m.name.toLowerCase().includes(query);
        const hitPin = m.pin.toLowerCase().includes(query);
        if (!hitName && !hitPin) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      const cmp = a.name.localeCompare(b.name, 'ko');
      return cmp !== 0 ? cmp : a.id - b.id;
    });

    if (filtered.length === 0) {
      els.membersTable.hidden = true;
      els.membersEmptyState.hidden = false;
      if (allMembers.length === 0) {
        els.membersEmptyTitle.textContent = '등록된 회원이 없습니다.';
        els.membersEmptyDesc.textContent = '회원 명단을 붙여넣거나 이미지에서 글자를 읽어 한 번에 등록해 보세요.';
        els.membersEmptyActions.hidden = false;
      } else {
        els.membersEmptyTitle.textContent = '검색 조건에 맞는 회원이 없습니다.';
        els.membersEmptyDesc.textContent = '다른 검색어나 상태 필터를 선택해 보세요.';
        els.membersEmptyActions.hidden = true;
      }
      state.lastMembersHtml = '';
      return;
    }

    els.membersTable.hidden = false;
    els.membersEmptyState.hidden = true;

    const html = filtered.map((m) => {
      const revealed = state.revealedPinIds.has(m.id);
      const pinDisplay = revealed ? escapeHtml(m.pin || '-') : '••••';
      return (
        `<tr class="${m.active ? '' : 'is-inactive-row'}">` +
        `<td data-label="이름"><div class="member-name-cell"><span>${escapeHtml(m.name)}</span></div></td>` +
        `<td data-label="가입일">${escapeHtml(m.joined)}</td>` +
        `<td data-label="상태">${m.active ? '<span class="badge badge-teal">활동</span>' : '<span class="badge badge-muted">비활성</span>'}</td>` +
        `<td data-label="개인 출석번호">` +
        `<div class="pin-cell">` +
        `<span class="pin-value${revealed ? '' : ' is-masked'}">${pinDisplay}</span>` +
        `<button type="button" class="btn btn-xs btn-ghost" data-member-action="toggle-pin" data-member-id="${m.id}">${revealed ? '숨기기' : '보기'}</button>` +
        `<button type="button" class="btn btn-xs btn-secondary" data-member-action="copy-pin" data-member-id="${m.id}">복사</button>` +
        `<button type="button" class="btn btn-xs btn-ghost" data-member-action="reset-pin" data-member-id="${m.id}">재발급</button>` +
        `</div>` +
        `</td>` +
        `<td data-label="관리" class="col-actions">` +
        `<div class="row-actions">` +
        `<button type="button" class="btn btn-xs btn-secondary" data-member-action="edit" data-member-id="${m.id}">수정</button>` +
        (m.active
          ? `<button type="button" class="btn btn-xs btn-danger-outline" data-member-action="deactivate" data-member-id="${m.id}">비활성</button>`
          : `<button type="button" class="btn btn-xs btn-primary" data-member-action="restore" data-member-id="${m.id}">복귀</button>`) +
        `</div>` +
        `</td>` +
        `</tr>`
      );
    }).join('');

    if (html !== state.lastMembersHtml) {
      const prevScrollY = window.scrollY;
      els.membersTableBody.innerHTML = html;
      if (isPoll) {
        window.scrollTo(window.scrollX, prevScrollY);
      }
      state.lastMembersHtml = html;
    }
  }

  async function handleMemberAction(action, memberId) {
    const member = state.data && state.data.members.find((m) => m.id === memberId);
    if (!member) return;

    if (action === 'toggle-pin') {
      if (state.revealedPinIds.has(memberId)) {
        state.revealedPinIds.delete(memberId);
      } else {
        state.revealedPinIds.add(memberId);
      }
      state.lastMembersHtml = '';
      renderMembersView(false);
      return;
    }

    if (action === 'copy-pin') {
      const ok = await copyToClipboard(member.pin);
      if (ok) {
        showToast(`${member.name} 회원의 출석번호를 복사했습니다.`, 'success');
      } else {
        showToast('복사에 실패했습니다. 보기 버튼을 눌러 번호를 확인해 주세요.', 'error');
      }
      return;
    }

    if (action === 'reset-pin') {
      const confirmed = await askConfirm({
        title: '개인 출석번호 재발급',
        message: `${member.name} 회원의 개인 출석번호를 새로 발급할까요?\n기존 번호는 즉시 사용할 수 없게 되며, 회원은 새 번호로 다시 기기를 연결해야 합니다.`,
        confirmText: '재발급하기',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await apiPost('/api/member', { id: memberId, resetPin: true });
        state.revealedPinIds.add(memberId);
        await loadState();
        showToast(`${member.name} 회원의 새 출석번호가 발급되었습니다.`, 'success');
      } catch (err) {
        showToast(err.message || '출석번호를 재발급하지 못했습니다.', 'error');
      }
      return;
    }

    if (action === 'edit') {
      openMemberModal(member);
      return;
    }

    if (action === 'deactivate') {
      const confirmed = await askConfirm({
        title: '회원 비활성 전환',
        message: `${member.name} 회원을 비활성 상태로 전환할까요?\n이전 출석 기록은 그대로 유지되며 언제든 다시 복귀시킬 수 있습니다.`,
        confirmText: '비활성 전환',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await apiPost('/api/member', { id: memberId, active: false });
        await loadState();
        showToast(`${member.name} 회원을 비활성 상태로 변경했습니다.`, 'success');
      } catch (err) {
        showToast(err.message || '회원 상태를 변경하지 못했습니다.', 'error');
      }
      return;
    }

    if (action === 'restore') {
      const confirmed = await askConfirm({
        title: '회원 복귀',
        message: `${member.name} 회원을 활동 회원으로 복귀시킬까요?`,
        confirmText: '복귀하기',
      });
      if (!confirmed) return;
      try {
        await apiPost('/api/member', { id: memberId, active: true });
        await loadState();
        showToast(`${member.name} 회원이 활동 회원으로 복귀했습니다.`, 'success');
      } catch (err) {
        showToast(err.message || '회원 복귀에 실패했습니다.', 'error');
      }
    }
  }

  /* ===== 탭 3: 월간 통계 ===== */
  function renderStatsView(stats, isPoll) {
    els.statsMonthTitle.textContent = `${formatMonthKo(stats.month)} 통계`;
    els.statsKpiGoal.textContent = `${stats.goal}회`;
    els.statsKpiEventsSub.textContent = `이번 달 모임 ${stats.totalEvents}회`;

    const targetTotal = stats.achievedCount + stats.shortfallCount;
    const rate = targetTotal > 0 ? Math.round((stats.achievedCount / targetTotal) * 100) : 0;
    els.statsKpiAchieved.textContent = `${stats.achievedCount}명`;
    els.statsKpiAchievedSub.textContent = targetTotal > 0 ? `유예 제외 대상 ${targetTotal}명 중 ${rate}%` : '판정 대상 없음';

    els.statsKpiShortfall.textContent = `${stats.shortfallCount}명`;
    els.statsKpiGrace.textContent = `${stats.graceCount}명`;

    if (stats.excludedFutureCount > 0) {
      els.statsExcludedNote.textContent = `${formatMonthKo(stats.month)} 이후 가입 회원 ${stats.excludedFutureCount}명은 집계에서 제외됨`;
      els.statsExcludedNote.hidden = false;
    } else {
      els.statsExcludedNote.hidden = true;
    }

    const query = state.statsSearch.trim().toLowerCase();
    const filtered = stats.rows.filter((row) => {
      if (state.statsFilter === 'all') {
        if (!row.member.active && !row.hasAnyRecord) return false;
      } else if (row.status !== state.statsFilter) {
        return false;
      }
      if (query && !row.member.name.toLowerCase().includes(query)) return false;
      return true;
    });

    const statusOrder = { achieved: 1, grace: 2, shortfall: 3, inactive: 4 };
    filtered.sort((a, b) => {
      let cmp = 0;
      if (state.statsSortKey === 'name') {
        cmp = a.member.name.localeCompare(b.member.name, 'ko');
      } else if (state.statsSortKey === 'joined') {
        cmp = a.member.joined.localeCompare(b.member.joined);
      } else if (state.statsSortKey === 'present') {
        cmp = a.present - b.present;
      } else if (state.statsSortKey === 'status') {
        cmp = (statusOrder[a.status] || 9) - (statusOrder[b.status] || 9);
      }
      if (cmp === 0) cmp = a.member.name.localeCompare(b.member.name, 'ko');
      return state.statsSortDir === 'asc' ? cmp : -cmp;
    });

    document.querySelectorAll('[data-stats-sort]').forEach((btn) => {
      const active = btn.dataset.statsSort === state.statsSortKey;
      btn.classList.toggle('is-sorted', active);
    });

    if (filtered.length === 0) {
      els.statsTable.hidden = true;
      els.statsEmptyState.hidden = false;
      if (state.data.members.length === 0) {
        els.statsEmptyTitle.textContent = '등록된 회원이 없습니다.';
        els.statsEmptyDesc.textContent = '회원 관리 탭에서 회원을 등록하면 월간 출석 통계가 집계됩니다.';
      } else if (stats.rows.length === 0 && stats.excludedFutureCount > 0) {
        els.statsEmptyTitle.textContent = `${formatMonthKo(stats.month)} 기준 집계 대상 회원이 없습니다.`;
        els.statsEmptyDesc.textContent = '모든 회원이 이 달 이후에 가입해 이전 달 집계에서 제외되었습니다.';
      } else {
        els.statsEmptyTitle.textContent = '조건에 맞는 통계 내역이 없습니다.';
        els.statsEmptyDesc.textContent = '검색어나 판정 필터를 변경해 보세요.';
      }
      state.lastStatsHtml = '';
      return;
    }

    els.statsTable.hidden = false;
    els.statsEmptyState.hidden = true;

    const goalDenom = Math.max(1, stats.goal);
    const html = filtered.map((row) => {
      const pct = Math.min(100, Math.round((row.present / goalDenom) * 100));
      let badgeHtml = '';
      let fillClass = 'goal-bar-fill';
      if (row.status === 'achieved') {
        badgeHtml = '<span class="badge badge-teal">달성</span>';
      } else if (row.status === 'grace') {
        badgeHtml = '<span class="badge badge-warn">가입월 유예</span>';
        fillClass += ' is-grace';
      } else if (row.status === 'shortfall') {
        badgeHtml = '<span class="badge badge-danger">목표 미달</span>';
        fillClass += ' is-shortfall';
      } else {
        badgeHtml = '<span class="badge badge-muted">비활성</span>';
        fillClass += ' is-inactive';
      }

      const nameBadges = [];
      if (row.isJoiningMonth && row.member.active) {
        nameBadges.push('<span class="badge badge-muted">가입월</span>');
      }

      return (
        `<tr class="${row.member.active ? '' : 'is-inactive-row'}">` +
        `<td data-label="이름"><div class="member-name-cell"><span>${escapeHtml(row.member.name)}</span>${nameBadges.join('')}</div></td>` +
        `<td data-label="가입일">${escapeHtml(row.member.joined)}</td>` +
        `<td data-label="출석" class="num-col"><strong>${row.present}</strong></td>` +
        `<td data-label="불참" class="num-col">${row.absent}</td>` +
        `<td data-label="제외" class="num-col">${row.excused}</td>` +
        `<td data-label="미기록" class="num-col">${row.unmarked}</td>` +
        `<td data-label="기준 대비">` +
        `<div class="goal-progress-wrap">` +
        `<div class="goal-bar-track"><div class="${fillClass}" style="width: ${pct}%"></div></div>` +
        `<span class="goal-ratio-text">${row.present} / ${stats.goal}회</span>` +
        `</div>` +
        `</td>` +
        `<td data-label="판정">${badgeHtml}</td>` +
        `</tr>`
      );
    }).join('');

    if (html !== state.lastStatsHtml) {
      const prevScrollY = window.scrollY;
      els.statsTableBody.innerHTML = html;
      if (isPoll) {
        window.scrollTo(window.scrollX, prevScrollY);
      }
      state.lastStatsHtml = html;
    }
  }

  /* ===== 모임 생성 / 수정 모달 ===== */
  function openEventModal(eventToEdit, defaultDate) {
    setInlineError(els.eventFormError, '');
    if (eventToEdit) {
      els.eventModalTitle.textContent = '모임 수정';
      els.eventIdInput.value = String(eventToEdit.id);
      els.eventTitleInput.value = eventToEdit.title;
      els.eventDateInput.value = eventToEdit.date;
      els.eventTimeInput.value = eventToEdit.time || '19:00';
      els.eventSubmitBtn.textContent = '수정 저장';
    } else {
      els.eventModalTitle.textContent = '새 모임 만들기';
      els.eventIdInput.value = '';
      els.eventTitleInput.value = '';
      els.eventDateInput.value = defaultDate || state.selectedDate || (state.data ? state.data.today : getLocalTodayYmd());
      els.eventTimeInput.value = '19:00';
      els.eventSubmitBtn.textContent = '모임 등록';
    }
    openModal('eventModal');
    els.eventTitleInput.focus();
  }

  async function handleEventFormSubmit(e) {
    e.preventDefault();
    setInlineError(els.eventFormError, '');
    const idVal = els.eventIdInput.value.trim();
    const title = els.eventTitleInput.value.trim();
    const date = els.eventDateInput.value.trim();
    const time = els.eventTimeInput.value.trim();

    if (!title) {
      setInlineError(els.eventFormError, '모임 제목을 입력해 주세요.');
      return;
    }
    if (!parseYmd(date)) {
      setInlineError(els.eventFormError, '올바른 날짜를 선택해 주세요.');
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(time)) {
      setInlineError(els.eventFormError, '올바른 시간을 입력해 주세요.');
      return;
    }

    const payload = { title, date, time };
    if (idVal) payload.id = Number(idVal);

    els.eventSubmitBtn.disabled = true;
    try {
      const res = await apiPost('/api/event', payload);
      closeModal('eventModal');
      const targetMonth = date.slice(0, 7);
      const focusId = res && res.id ? Number(res.id) : (idVal ? Number(idVal) : null);
      await loadState({ month: targetMonth, focusDate: date, focusEventId: focusId });
      showToast(idVal ? '모임 정보를 수정했습니다.' : '새 모임을 등록했습니다.', 'success');
    } catch (err) {
      setInlineError(els.eventFormError, err.message || '모임을 저장하지 못했습니다.');
    } finally {
      els.eventSubmitBtn.disabled = false;
    }
  }

  /* ===== 회원 단건 추가 / 수정 모달 ===== */
  function openMemberModal(memberToEdit) {
    setInlineError(els.memberFormError, '');
    if (memberToEdit) {
      els.memberModalTitle.textContent = '회원 정보 수정';
      els.memberEditIdInput.value = String(memberToEdit.id);
      els.memberNameInput.value = memberToEdit.name;
      els.memberJoinedInput.value = memberToEdit.joined;
      els.memberSubmitBtn.textContent = '수정 저장';
    } else {
      els.memberModalTitle.textContent = '회원 추가';
      els.memberEditIdInput.value = '';
      els.memberNameInput.value = '';
      els.memberJoinedInput.value = state.data ? state.data.today : getLocalTodayYmd();
      els.memberSubmitBtn.textContent = '회원 등록';
    }
    openModal('memberModal');
    els.memberNameInput.focus();
  }

  async function handleMemberFormSubmit(e) {
    e.preventDefault();
    setInlineError(els.memberFormError, '');
    const idVal = els.memberEditIdInput.value.trim();
    const name = els.memberNameInput.value.trim();
    const joined = els.memberJoinedInput.value.trim();

    if (!name) {
      setInlineError(els.memberFormError, '회원 이름을 입력해 주세요.');
      return;
    }
    if (!parseYmd(joined)) {
      setInlineError(els.memberFormError, '가입일을 올바르게 선택해 주세요.');
      return;
    }

    els.memberSubmitBtn.disabled = true;
    try {
      if (idVal) {
        await apiPost('/api/member', { id: Number(idVal), name, joined });
        showToast('회원 정보를 수정했습니다.', 'success');
      } else {
        await apiPost('/api/members', { rows: [{ name, joined }] });
        showToast(`${name} 회원을 등록했습니다.`, 'success');
      }
      closeModal('memberModal');
      await loadState();
    } catch (err) {
      setInlineError(els.memberFormError, err.message || '회원 정보를 저장하지 못했습니다.');
    } finally {
      els.memberSubmitBtn.disabled = false;
    }
  }

  /* ===== 공통 이미지 OCR 처리 (PNG/JPG 파일 + 드래그 + Ctrl+V) ===== */
  function readImageBlobAsDataUrl(fileOrBlob, strictFormat) {
    return new Promise((resolve, reject) => {
      if (!fileOrBlob) {
        reject(new Error('이미지 파일을 읽을 수 없습니다.'));
        return;
      }
      const type = String(fileOrBlob.type || '').toLowerCase();
      const name = String(fileOrBlob.name || '').toLowerCase();
      const extAllowed = /\.(png|jpe?g)$/.test(name);

      if (strictFormat && !ALLOWED_IMAGE_TYPES.has(type) && !extAllowed) {
        reject(new Error('PNG 또는 JPG 이미지 파일만 사용할 수 있습니다.'));
        return;
      }

      if (ALLOWED_IMAGE_TYPES.has(type) || (!type && extAllowed)) {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('이미지 파일을 불러오지 못했습니다.'));
        reader.readAsDataURL(fileOrBlob);
        return;
      }

      // 클립보드에서 전달된 기타 이미지 형식(예: BMP/WebP)은 PNG로 안전하게 변환
      const objectUrl = URL.createObjectURL(fileOrBlob);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const pngDataUrl = canvas.toDataURL('image/png');
          URL.revokeObjectURL(objectUrl);
          resolve(pngDataUrl);
        } catch (_err) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('이미지를 PNG 형식으로 변환하지 못했습니다.'));
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('지원하지 않는 이미지 형식입니다. PNG 또는 JPG 이미지를 사용해 주세요.'));
      };
      img.src = objectUrl;
    });
  }

  async function processOcrImage(target, fileOrBlob, strictFormat) {
    const isBulk = target === 'bulk';
    const previewEl = isBulk ? els.bulkOcrPreview : els.rosterOcrPreview;
    const statusEl = isBulk ? els.bulkOcrStatus : els.rosterOcrStatus;
    const errorEl = isBulk ? els.bulkMembersError : els.rosterImportError;

    setInlineError(errorEl, '');
    if (state.ocrBusyTarget) {
      setInlineError(errorEl, '이미지에서 글자를 읽는 중입니다. 잠시만 기다려 주세요.');
      return;
    }

    state.ocrBusyTarget = target;
    statusEl.textContent = '이미지에서 글자를 읽고 있습니다...';
    try {
      const dataUrl = await readImageBlobAsDataUrl(fileOrBlob, strictFormat);
      previewEl.src = dataUrl;
      previewEl.hidden = false;

      const res = await apiPost('/api/ocr', { image: dataUrl });
      const lines = Array.isArray(res && res.lines) ? res.lines : [];
      const extracted = extractCandidateNames(lines.join('\n'));

      if (extracted.length === 0) {
        statusEl.textContent = '이미지에서 읽을 수 있는 글자를 찾지 못했습니다. 다른 이미지로 시도하거나 직접 입력해 주세요.';
        return;
      }

      if (isBulk) {
        appendBulkRows(extracted);
      } else {
        appendRosterRows(extracted);
      }
      statusEl.textContent = `이미지에서 ${extracted.length}개 항목을 읽어 아래 목록에 추가했습니다. 눈으로 확인·수정한 뒤 적용해 주세요.`;
    } catch (err) {
      statusEl.textContent = 'PNG/JPG 파일을 놓거나, Ctrl+V로 이미지를 붙여넣어 주세요.';
      setInlineError(errorEl, err.message || '이미지 글자 인식에 실패했습니다.');
    } finally {
      state.ocrBusyTarget = null;
    }
  }

  function handleGlobalPaste(e) {
    const target = isModalOpen('bulkMembersModal')
      ? 'bulk'
      : isModalOpen('rosterImportModal')
        ? 'roster'
        : null;
    if (!target) return;

    const clipboard = e.clipboardData;
    if (!clipboard || !clipboard.items) return;

    for (let i = 0; i < clipboard.items.length; i += 1) {
      const item = clipboard.items[i];
      if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (blob) {
          processOcrImage(target, blob, false);
        }
        return;
      }
    }
  }

  /* ===== 회원 일괄등록 모달 ===== */
  function openBulkMembersModal() {
    const today = state.data ? state.data.today : getLocalTodayYmd();
    els.bulkDefaultJoined.value = today;
    els.bulkTextInput.value = '';
    els.bulkOcrFileInput.value = '';
    els.bulkOcrPreview.hidden = true;
    els.bulkOcrPreview.removeAttribute('src');
    els.bulkOcrStatus.innerHTML = 'PNG/JPG 파일을 놓거나, 화면에서 <strong>Ctrl+V</strong>로 이미지를 붙여넣어 주세요.';
    setInlineError(els.bulkMembersError, '');
    state.bulkRows = [];
    renderBulkReviewList();
    openModal('bulkMembersModal');
    els.bulkTextInput.focus();
  }

  function appendBulkRows(names) {
    const defaultJoined = els.bulkDefaultJoined.value || (state.data ? state.data.today : getLocalTodayYmd());
    for (const name of names) {
      state.bulkRows.push({
        rowId: state.nextRowId++,
        name: String(name || ''),
        joined: defaultJoined,
      });
    }
    renderBulkReviewList();
  }

  function evaluateBulkRows() {
    const existingMap = new Map();
    if (state.data) {
      for (const m of state.data.members) {
        const key = m.name.trim();
        if (key && !existingMap.has(key)) {
          existingMap.set(key, m);
        }
      }
    }

    const seenNames = new Set();
    const results = new Map();
    let readyCount = 0;
    let existingCount = 0;
    let duplicateCount = 0;

    for (const row of state.bulkRows) {
      const trimmed = row.name.trim();
      let info;
      if (!trimmed) {
        info = { valid: false, badge: '빈 이름', badgeClass: 'badge-muted', hint: '등록 제외' };
      } else if (seenNames.has(trimmed)) {
        duplicateCount += 1;
        info = { valid: false, badge: '목록 중복', badgeClass: 'badge-warn', hint: '중복 제외' };
      } else {
        seenNames.add(trimmed);
        if (existingMap.has(trimmed)) {
          existingCount += 1;
          const ex = existingMap.get(trimmed);
          info = {
            valid: false,
            badge: ex.active ? '이미 등록됨' : '비활성 회원 있음',
            badgeClass: 'badge-danger',
            hint: '중복 등록 제외',
          };
        } else if (!parseYmd(row.joined)) {
          info = { valid: false, badge: '가입일 확인', badgeClass: 'badge-danger', hint: '날짜 선택 필요' };
        } else {
          readyCount += 1;
          info = { valid: true, badge: '신규 등록', badgeClass: 'badge-teal', hint: '' };
        }
      }
      results.set(row.rowId, info);
    }

    return { results, readyCount, existingCount, duplicateCount };
  }

  function renderBulkReviewList() {
    if (state.bulkRows.length === 0) {
      els.bulkReviewList.innerHTML = '<div class="review-empty">명단을 붙여넣거나 이미지에서 글자를 읽으면 확인 목록이 여기에 표시됩니다.</div>';
      refreshBulkRowStatuses();
      return;
    }

    const { results } = evaluateBulkRows();
    const html = state.bulkRows.map((row) => {
      const info = results.get(row.rowId);
      return (
        `<div class="review-row is-bulk-row" data-bulk-row-id="${row.rowId}">` +
        `<input type="text" class="input input-sm" data-bulk-field="name" value="${escapeHtml(row.name)}" placeholder="회원 이름">` +
        `<input type="date" class="input input-sm review-date-input" data-bulk-field="joined" value="${escapeHtml(row.joined)}">` +
        `<div class="review-status-wrap">` +
        `<span class="badge ${info.badgeClass}" data-bulk-badge>${escapeHtml(info.badge)}</span>` +
        `<span class="review-hint" data-bulk-hint>${escapeHtml(info.hint)}</span>` +
        `</div>` +
        `<button type="button" class="btn btn-xs btn-ghost" data-bulk-remove="${row.rowId}" aria-label="행 삭제">삭제</button>` +
        `</div>`
      );
    }).join('');
    els.bulkReviewList.innerHTML = html;
    refreshBulkRowStatuses();
  }

  function refreshBulkRowStatuses() {
    const evalData = evaluateBulkRows();
    for (const row of state.bulkRows) {
      const rowEl = els.bulkReviewList.querySelector(`[data-bulk-row-id="${row.rowId}"]`);
      if (!rowEl) continue;
      const info = evalData.results.get(row.rowId);
      const badgeEl = rowEl.querySelector('[data-bulk-badge]');
      const hintEl = rowEl.querySelector('[data-bulk-hint]');
      if (badgeEl) {
        badgeEl.className = `badge ${info.badgeClass}`;
        badgeEl.textContent = info.badge;
      }
      if (hintEl) {
        hintEl.textContent = info.hint;
      }
    }

    const parts = [`등록 가능 ${evalData.readyCount}명`];
    if (evalData.existingCount > 0) parts.push(`이미 등록됨 ${evalData.existingCount}명`);
    if (evalData.duplicateCount > 0) parts.push(`목록 중복 ${evalData.duplicateCount}건`);
    els.bulkReviewSummary.textContent = parts.join(' · ');

    els.bulkMembersSubmitBtn.textContent = `확인한 ${evalData.readyCount}명 등록하기`;
    els.bulkMembersSubmitBtn.disabled = evalData.readyCount === 0;
  }

  async function handleBulkMembersSubmit() {
    setInlineError(els.bulkMembersError, '');
    const evalData = evaluateBulkRows();
    const validRows = [];
    for (const row of state.bulkRows) {
      const info = evalData.results.get(row.rowId);
      if (info && info.valid) {
        validRows.push({ name: row.name.trim(), joined: row.joined });
      }
    }

    if (validRows.length === 0) {
      setInlineError(els.bulkMembersError, '새로 등록할 회원이 없습니다. 이름을 확인해 주세요.');
      return;
    }

    els.bulkMembersSubmitBtn.disabled = true;
    try {
      await apiPost('/api/members', { rows: validRows });
      closeModal('bulkMembersModal');
      await loadState();
      showToast(`${validRows.length}명의 회원을 일괄 등록했습니다.`, 'success');
    } catch (err) {
      setInlineError(els.bulkMembersError, err.message || '회원 일괄등록에 실패했습니다.');
    } finally {
      refreshBulkRowStatuses();
    }
  }

  /* ===== 모임 명단 출석 모달 (정확 일치, 중복/모호/없음 안내, 불참/제외 보호) ===== */
  function openRosterImportModal(eventId) {
    const ev = getEventById(eventId);
    if (!ev) return;

    state.rosterImportEventId = ev.id;
    els.rosterImportEventInfo.textContent = `${ev.title} · ${formatFullDateKo(ev.date)}${ev.time ? ` ${ev.time}` : ''}`;
    els.rosterImportText.value = '';
    els.rosterOcrFileInput.value = '';
    els.rosterOcrPreview.hidden = true;
    els.rosterOcrPreview.removeAttribute('src');
    els.rosterOcrStatus.innerHTML = 'PNG/JPG 파일을 놓거나, <strong>Ctrl+V</strong>로 캡처 이미지를 붙여넣어 주세요.';
    setInlineError(els.rosterImportError, '');
    state.rosterRows = [];
    renderRosterReviewList();
    openModal('rosterImportModal');
    els.rosterImportText.focus();
  }

  function appendRosterRows(names) {
    for (const name of names) {
      state.rosterRows.push({
        rowId: state.nextRowId++,
        name: String(name || ''),
        checked: true,
      });
    }
    renderRosterReviewList();
  }

  function evaluateRosterRows() {
    const ev = getEventById(state.rosterImportEventId);
    const activeByName = new Map();
    const inactiveByName = new Map();
    const activeMembers = [];

    if (state.data) {
      for (const m of state.data.members) {
        const key = m.name.trim();
        if (!key) continue;
        if (m.active) {
          activeMembers.push(m);
          if (!activeByName.has(key)) activeByName.set(key, []);
          activeByName.get(key).push(m);
        } else {
          if (!inactiveByName.has(key)) inactiveByName.set(key, []);
          inactiveByName.get(key).push(m);
        }
      }
    }

    const seenNames = new Set();
    const results = new Map();
    const summary = {
      selected: 0,
      ready: 0,
      alreadyPresent: 0,
      protectedCount: 0,
      duplicate: 0,
      ambiguous: 0,
      missing: 0,
    };

    for (const row of state.rosterRows) {
      const trimmed = row.name.trim();
      let info;

      if (!trimmed) {
        info = {
          applicable: false,
          protected: false,
          badge: '빈 이름',
          badgeClass: 'badge-muted',
          hint: '적용 제외',
          memberId: null,
        };
      } else if (seenNames.has(trimmed)) {
        summary.duplicate += 1;
        info = {
          applicable: false,
          protected: false,
          badge: '목록 중복',
          badgeClass: 'badge-warn',
          hint: '앞 항목으로 1회만 반영',
          memberId: null,
        };
      } else {
        seenNames.add(trimmed);
        const activeMatches = activeByName.get(trimmed) || [];
        const inactiveMatches = inactiveByName.get(trimmed) || [];

        if (activeMatches.length > 1) {
          summary.ambiguous += 1;
          info = {
            applicable: false,
            protected: false,
            badge: `모호 (동명이인 ${activeMatches.length}명)`,
            badgeClass: 'badge-warn',
            hint: '출석부에서 직접 선택해 주세요',
            memberId: null,
          };
        } else if (activeMatches.length === 1) {
          const member = activeMatches[0];
          const curMark = ev && ev.marks ? (ev.marks[String(member.id)] || '') : '';
          if (curMark === 'P') {
            summary.alreadyPresent += 1;
            info = {
              applicable: false,
              protected: false,
              badge: '이미 출석',
              badgeClass: 'badge-muted',
              hint: '중복 출석 방지 (기존 기록 유지)',
              memberId: member.id,
            };
          } else if (curMark === 'A') {
            summary.protectedCount += 1;
            info = {
              applicable: false,
              protected: true,
              badge: '불참 보호',
              badgeClass: 'badge-warn',
              hint: '기존 불참 유지 (변경 시 출석부에서 직접 수정)',
              memberId: member.id,
            };
          } else if (curMark === 'X') {
            summary.protectedCount += 1;
            info = {
              applicable: false,
              protected: true,
              badge: '제외 보호',
              badgeClass: 'badge-warn',
              hint: '기존 제외 유지 (변경 시 출석부에서 직접 수정)',
              memberId: member.id,
            };
          } else {
            summary.ready += 1;
            if (row.checked) summary.selected += 1;
            info = {
              applicable: true,
              protected: false,
              badge: '출석 적용',
              badgeClass: 'badge-teal',
              hint: inactiveMatches.length > 0 ? '활동 회원과 정확히 일치' : '정확히 일치',
              memberId: member.id,
            };
          }
        } else if (inactiveMatches.length > 0) {
          summary.missing += 1;
          info = {
            applicable: false,
            protected: false,
            badge: '비활성 회원',
            badgeClass: 'badge-muted',
            hint: '활동 회원만 명단 출석 적용',
            memberId: null,
          };
        } else {
          const similar = [];
          if (trimmed.length >= 2) {
            for (const m of activeMembers) {
              if (m.name.includes(trimmed) || trimmed.includes(m.name)) {
                similar.push(m.name);
                if (similar.length >= 2) break;
              }
            }
          }
          if (similar.length > 0) {
            summary.ambiguous += 1;
            info = {
              applicable: false,
              protected: false,
              badge: '모호 · 미일치',
              badgeClass: 'badge-danger',
              hint: `유사 회원(${similar.join(', ')}) — 정확히 일치해야 적용`,
              memberId: null,
            };
          } else {
            summary.missing += 1;
            info = {
              applicable: false,
              protected: false,
              badge: '없는 이름',
              badgeClass: 'badge-danger',
              hint: '자동 등록되지 않음',
              memberId: null,
            };
          }
        }
      }

      results.set(row.rowId, info);
    }

    return { results, summary };
  }

  function renderRosterReviewList() {
    if (state.rosterRows.length === 0) {
      els.rosterImportReviewList.innerHTML = '<div class="review-empty">참석 명단을 붙여넣거나 이미지에서 글자를 읽으면 회원 대조 결과가 표시됩니다.</div>';
      refreshRosterRowStatuses();
      return;
    }

    const { results } = evaluateRosterRows();
    const html = state.rosterRows.map((row) => {
      const info = results.get(row.rowId);
      const isChecked = info.applicable && row.checked;
      return (
        `<div class="review-row${info.protected ? ' is-protected' : ''}" data-roster-row-id="${row.rowId}">` +
        `<input type="checkbox" class="review-check" data-roster-check="${row.rowId}"${isChecked ? ' checked' : ''}${info.applicable ? '' : ' disabled'} aria-label="출석 적용 선택">` +
        `<input type="text" class="input input-sm" data-roster-name="${row.rowId}" value="${escapeHtml(row.name)}" placeholder="회원 이름">` +
        `<div class="review-status-wrap">` +
        `<span class="badge ${info.badgeClass}" data-roster-badge>${escapeHtml(info.badge)}</span>` +
        `<span class="review-hint" data-roster-hint>${escapeHtml(info.hint)}</span>` +
        `</div>` +
        `<button type="button" class="btn btn-xs btn-ghost" data-roster-remove="${row.rowId}" aria-label="행 삭제">삭제</button>` +
        `</div>`
      );
    }).join('');

    els.rosterImportReviewList.innerHTML = html;
    refreshRosterRowStatuses();
  }

  function refreshRosterRowStatuses() {
    const { results, summary } = evaluateRosterRows();
    for (const row of state.rosterRows) {
      const rowEl = els.rosterImportReviewList.querySelector(`[data-roster-row-id="${row.rowId}"]`);
      if (!rowEl) continue;
      const info = results.get(row.rowId);
      rowEl.classList.toggle('is-protected', Boolean(info.protected));

      const checkEl = rowEl.querySelector('[data-roster-check]');
      if (checkEl) {
        checkEl.disabled = !info.applicable;
        checkEl.checked = Boolean(info.applicable && row.checked);
      }
      const badgeEl = rowEl.querySelector('[data-roster-badge]');
      if (badgeEl) {
        badgeEl.className = `badge ${info.badgeClass}`;
        badgeEl.textContent = info.badge;
      }
      const hintEl = rowEl.querySelector('[data-roster-hint]');
      if (hintEl) {
        hintEl.textContent = info.hint;
      }
    }

    const parts = [`적용 ${summary.selected}명`];
    if (summary.alreadyPresent > 0) parts.push(`이미 출석 ${summary.alreadyPresent}명`);
    if (summary.protectedCount > 0) parts.push(`불참/제외 보호 ${summary.protectedCount}명`);
    if (summary.duplicate > 0) parts.push(`중복 ${summary.duplicate}건`);
    if (summary.ambiguous > 0) parts.push(`모호 ${summary.ambiguous}건`);
    if (summary.missing > 0) parts.push(`없는 이름 ${summary.missing}건`);
    els.rosterImportSummary.textContent = parts.join(' · ');

    els.rosterImportSubmitBtn.textContent = `확인한 ${summary.selected}명 출석 적용`;
    els.rosterImportSubmitBtn.disabled = summary.selected === 0;
  }

  async function handleRosterImportSubmit() {
    setInlineError(els.rosterImportError, '');
    if (state.rosterImportEventId == null) return;

    const { results } = evaluateRosterRows();
    const rowsToMark = [];
    const uniqueMemberIds = new Set();

    for (const row of state.rosterRows) {
      const info = results.get(row.rowId);
      if (info && info.applicable && row.checked && info.memberId != null && !uniqueMemberIds.has(info.memberId)) {
        uniqueMemberIds.add(info.memberId);
        rowsToMark.push({ id: info.memberId, status: 'P' });
      }
    }

    if (rowsToMark.length === 0) {
      setInlineError(els.rosterImportError, '출석 적용할 일치 회원이 없습니다.');
      return;
    }

    els.rosterImportSubmitBtn.disabled = true;
    try {
      await apiPost('/api/mark', {
        eventId: state.rosterImportEventId,
        rows: rowsToMark,
        source: '명단',
      });
      closeModal('rosterImportModal');
      await loadState();
      showToast(`${rowsToMark.length}명의 명단 출석을 반영했습니다.`, 'success');
    } catch (err) {
      setInlineError(els.rosterImportError, err.message || '명단 출석을 저장하지 못했습니다.');
    } finally {
      refreshRosterRowStatuses();
    }
  }

  /* ===== QR 출석 모달 ===== */
  function openQrModal(targetEventId) {
    setInlineError(els.qrOpenError, '');
    setInlineError(els.qrLiveError, '');
    state.qrTargetEventId = targetEventId != null ? Number(targetEventId) : state.selectedEventId;
    renderQrModal({ fromPoll: false });
    openModal('qrModal');
  }

  function renderQrModal(options) {
    const fromPoll = Boolean(options && options.fromPoll);
    const session = state.data ? state.data.session : null;

    if (session) {
      els.qrSetupPane.hidden = true;
      els.qrLivePane.hidden = false;
      els.qrModalTitle.textContent = 'QR 출석 진행 중';

      const activeEv = getEventById(session.eventId) || state.lastKnownSessionEvent;
      if (activeEv) {
        els.qrModalSubtitle.textContent = `${activeEv.title} · ${formatFullDateKo(activeEv.date)}${activeEv.time ? ` ${activeEv.time}` : ''}`;
      } else {
        els.qrModalSubtitle.textContent = '현재 열려 있는 모임의 QR 출석을 접수하고 있습니다.';
      }

      if (state.qrTargetEventId != null && state.qrTargetEventId !== session.eventId) {
        const targetEv = getEventById(state.qrTargetEventId);
        const activeName = activeEv ? activeEv.title : '다른 모임';
        const targetName = targetEv ? targetEv.title : '선택한 모임';
        els.qrOtherEventText.textContent = `현재 "${activeName}"의 QR 접수가 열려 있습니다. "${targetName}"의 QR을 새로 열려면 먼저 아래에서 현재 접수를 종료해 주세요.`;
        els.qrOtherEventNotice.hidden = false;
      } else {
        els.qrOtherEventNotice.hidden = true;
      }

      const imageKey = `${session.eventId}|${session.url}|${session.endsAt}|${state.qrCacheNonce}`;
      if (state.lastQrImageKey !== imageKey) {
        state.lastQrImageKey = imageKey;
        els.qrImageFallback.hidden = true;
        els.qrImage.hidden = false;
        els.qrImage.src = `/api/qr.svg?v=${encodeURIComponent(imageKey)}&t=${Date.now()}`;
      }

      els.qrUrlText.textContent = session.url;
      els.qrCountdownText.textContent = formatCountdown(session.endsAt);

      const liveEv = getEventById(session.eventId);
      if (liveEv) {
        const counts = countEventMarks(liveEv);
        els.qrLiveCountText.textContent = counts.qrP > 0 ? `${counts.P}명 (QR ${counts.qrP})` : `${counts.P}명`;

        const qrNames = [];
        for (const m of state.data.members) {
          const key = String(m.id);
          if (liveEv.marks[key] === 'P' && liveEv.sources && liveEv.sources[key] === 'QR') {
            qrNames.push(m.name);
          }
        }
        qrNames.sort((a, b) => a.localeCompare(b, 'ko'));
        const attendeesHtml = qrNames.length > 0
          ? qrNames.map((n) => `<span class="badge badge-teal">${escapeHtml(n)}</span>`).join('')
          : '<span class="qr-attendee-empty">아직 QR로 출석한 회원이 없습니다.</span>';
        if (attendeesHtml !== state.lastQrAttendeesHtml) {
          const prevScroll = els.qrLiveAttendees.scrollTop;
          els.qrLiveAttendees.innerHTML = attendeesHtml;
          els.qrLiveAttendees.scrollTop = prevScroll;
          state.lastQrAttendeesHtml = attendeesHtml;
        }
      } else {
        els.qrLiveCountText.textContent = '접수 중';
        els.qrLiveAttendees.innerHTML = '<span class="qr-attendee-empty">다른 달을 보고 있어 실시간 출석 인원은 해당 달에서 확인할 수 있습니다.</span>';
      }
      return;
    }

    // QR 세션이 열려 있지 않음 -> 설정 화면
    const wasLivePane = !els.qrLivePane.hidden;
    els.qrLivePane.hidden = true;
    els.qrSetupPane.hidden = false;
    els.qrModalTitle.textContent = 'QR 출석 열기';

    const targetEv = getEventById(state.qrTargetEventId);
    els.qrModalSubtitle.textContent = targetEv
      ? `${targetEv.title} · ${formatFullDateKo(targetEv.date)}${targetEv.time ? ` ${targetEv.time}` : ''}`
      : '모임을 먼저 선택해 주세요.';

    const addresses = state.data ? state.data.addresses : [];
    if (!fromPoll || wasLivePane || els.qrAddressSelect.options.length === 0) {
      if (addresses.length === 0) {
        els.qrNoAddressBox.hidden = false;
        els.qrAddressSelect.innerHTML = '<option value="">사용 가능한 IP 주소 없음</option>';
        els.qrAddressSelect.disabled = true;
        els.qrOpenSubmitBtn.disabled = true;
      } else {
        els.qrNoAddressBox.hidden = true;
        els.qrAddressSelect.disabled = false;
        els.qrOpenSubmitBtn.disabled = !targetEv;
        const selectedAddr = addresses.includes(state.lastSelectedAddress)
          ? state.lastSelectedAddress
          : addresses[0];
        els.qrAddressSelect.innerHTML = addresses
          .map((addr) => `<option value="${escapeHtml(addr)}"${addr === selectedAddr ? ' selected' : ''}>${escapeHtml(addr)}</option>`)
          .join('');
      }
    }
  }

  async function handleQrOpenSubmit(e) {
    e.preventDefault();
    setInlineError(els.qrOpenError, '');

    if (state.qrTargetEventId == null) {
      setInlineError(els.qrOpenError, 'QR을 열 모임을 선택해 주세요.');
      return;
    }
    const address = els.qrAddressSelect.value.trim();
    const minutes = Math.round(Number(els.qrMinutesInput.value));

    if (!address) {
      setInlineError(els.qrOpenError, '연결할 사설 IP 주소를 선택해 주세요.');
      return;
    }
    if (!Number.isFinite(minutes) || minutes < 10 || minutes > 180) {
      setInlineError(els.qrOpenError, '유지 시간은 10분에서 180분 사이로 입력해 주세요.');
      return;
    }

    state.lastSelectedAddress = address;
    els.qrOpenSubmitBtn.disabled = true;
    try {
      await apiPost('/api/open', {
        eventId: state.qrTargetEventId,
        address,
        minutes,
      });
      state.qrCacheNonce += 1;
      state.lastQrImageKey = '';
      await loadState();
      showToast('QR 출석 접수를 시작했습니다.', 'success');
    } catch (err) {
      setInlineError(els.qrOpenError, err.message || 'QR 접수를 열지 못했습니다.');
    } finally {
      els.qrOpenSubmitBtn.disabled = false;
    }
  }

  async function handleQrCloseSession() {
    setInlineError(els.qrLiveError, '');
    const confirmed = await askConfirm({
      title: 'QR 출석 종료',
      message: '진행 중인 QR 출석 접수를 종료할까요?\n종료 후에는 회원이 QR 코드로 출석할 수 없습니다.',
      confirmText: '접수 종료',
      danger: true,
    });
    if (!confirmed) return;

    els.qrCloseSessionBtn.disabled = true;
    try {
      await apiPost('/api/close', {});
      state.lastQrImageKey = '';
      state.lastQrAttendeesHtml = '';
      await loadState();
      closeModal('qrModal');
      showToast('QR 출석 접수를 종료했습니다.', 'success');
    } catch (err) {
      setInlineError(els.qrLiveError, err.message || 'QR 접수를 종료하지 못했습니다.');
    } finally {
      els.qrCloseSessionBtn.disabled = false;
    }
  }

  /* ===== 설정 / 초기 설정 / 백업 / 종료 ===== */
  async function handleFirstRunSubmit(e) {
    e.preventDefault();
    setInlineError(els.firstRunError, '');

    const club = els.firstClubInput.value.trim();
    const goal = Math.round(Number(els.firstGoalInput.value));

    if (!club) {
      setInlineError(els.firstRunError, '모임 이름을 입력해 주세요.');
      return;
    }
    if (!Number.isFinite(goal) || goal < 1 || goal > 31) {
      setInlineError(els.firstRunError, '월 출석 기준은 1~31회로 입력해 주세요.');
      return;
    }

    els.firstRunSubmitBtn.disabled = true;
    try {
      await apiPost('/api/settings', { club, goal });
      await loadState();
      showToast('모임 설정을 저장했습니다.', 'success');
    } catch (err) {
      setInlineError(els.firstRunError, err.message || '설정을 저장하지 못했습니다.');
    } finally {
      els.firstRunSubmitBtn.disabled = false;
    }
  }

  function openSettingsModal() {
    setInlineError(els.settingsFormError, '');
    if (state.data) {
      els.settingsClubInput.value = state.data.club;
      els.settingsGoalInput.value = String(state.data.goal || 2);
    }
    openModal('settingsModal');
    els.settingsClubInput.focus();
  }

  async function handleSettingsSubmit(e) {
    e.preventDefault();
    setInlineError(els.settingsFormError, '');

    const club = els.settingsClubInput.value.trim();
    const goal = Math.round(Number(els.settingsGoalInput.value));

    if (!club) {
      setInlineError(els.settingsFormError, '모임 이름을 입력해 주세요.');
      return;
    }
    if (!Number.isFinite(goal) || goal < 1 || goal > 31) {
      setInlineError(els.settingsFormError, '월 출석 기준은 1~31회 사이로 입력해 주세요.');
      return;
    }

    els.settingsSubmitBtn.disabled = true;
    try {
      await apiPost('/api/settings', { club, goal });
      closeModal('settingsModal');
      await loadState();
      showToast('설정을 저장했습니다.', 'success');
    } catch (err) {
      setInlineError(els.settingsFormError, err.message || '설정을 저장하지 못했습니다.');
    } finally {
      els.settingsSubmitBtn.disabled = false;
    }
  }

  async function handleBackupDownload() {
    els.backupDownloadBtn.disabled = true;
    try {
      const today = state.data ? state.data.today : getLocalTodayYmd();
      await downloadFile('/api/backup', `모임체크_백업_${today}.json`);
      showToast('전체 데이터 백업 파일을 내려받았습니다.', 'success');
    } catch (err) {
      setInlineError(els.settingsFormError, err.message || '백업 파일을 내려받지 못했습니다.');
    } finally {
      els.backupDownloadBtn.disabled = false;
    }
  }

  async function handleExcelDownload() {
    els.downloadExcelBtn.disabled = true;
    try {
      const ym = state.data ? state.data.month : state.currentMonth;
      await downloadFile(`/api/excel?month=${encodeURIComponent(ym)}`, `모임체크_${ym}.xlsx`);
      showToast(`${formatMonthKo(ym)} 출석 통계 엑셀을 내려받았습니다.`, 'success');
    } catch (err) {
      showToast(err.message || '엑셀 파일을 내려받지 못했습니다.', 'error');
    } finally {
      els.downloadExcelBtn.disabled = false;
    }
  }

  async function handleQuitServer() {
    const hasQr = Boolean(state.data && state.data.session);
    const confirmed = await askConfirm({
      title: '프로그램 종료',
      message: hasQr
        ? '모임체크 서버를 종료할까요?\n현재 진행 중인 QR 출석 접수도 함께 종료됩니다.'
        : '모임체크 서버를 안전하게 종료할까요?',
      confirmText: '종료하기',
      danger: true,
    });
    if (!confirmed) return;

    els.quitServerBtn.disabled = true;
    try {
      await apiPost('/api/quit', {});
      state.isTerminated = true;
      stopAllTimers();
      closeModal('settingsModal');
      els.quitOverlay.hidden = false;
    } catch (err) {
      setInlineError(els.settingsFormError, err.message || '서버 종료 요청에 실패했습니다.');
      els.quitServerBtn.disabled = false;
    }
  }

  /* ===== 월 이동 ===== */
  function navigateMonth(targetYm, options) {
    loadState({
      month: targetYm,
      selectMonthDefault: !(options && options.focusDate),
      focusDate: options && options.focusDate,
      focusEventId: options && options.focusEventId,
    });
  }

  /* ===== 이벤트 바인딩 ===== */
  function bindEvents() {
    // 상단 내비게이션
    for (const tabBtn of els.navTabs) {
      tabBtn.addEventListener('click', () => {
        switchTab(tabBtn.dataset.tab);
      });
    }
    els.clubNameBtn.addEventListener('click', openSettingsModal);
    els.openSettingsBtn.addEventListener('click', openSettingsModal);
    els.liveQrPill.addEventListener('click', () => {
      const sid = state.data && state.data.session ? state.data.session.eventId : null;
      openQrModal(sid);
    });

    // 전역 오류 바
    els.globalRetryBtn.addEventListener('click', () => loadState());
    els.globalErrorCloseBtn.addEventListener('click', hideGlobalError);

    // 초기 설정 바
    els.firstClubInput.addEventListener('input', () => {
      state.firstRunTouched = true;
    });
    els.firstGoalInput.addEventListener('input', () => {
      state.firstRunTouched = true;
    });
    els.firstRunForm.addEventListener('submit', handleFirstRunSubmit);

    // 달력 월 이동 & 새 모임
    els.calPrevMonth.addEventListener('click', () => navigateMonth(shiftMonth(state.currentMonth, -1)));
    els.calNextMonth.addEventListener('click', () => navigateMonth(shiftMonth(state.currentMonth, 1)));
    els.calTodayBtn.addEventListener('click', () => {
      const today = state.data ? state.data.today : getLocalTodayYmd();
      navigateMonth(today.slice(0, 7), { focusDate: today });
    });
    els.newEventBtn.addEventListener('click', () => openEventModal(null, state.selectedDate));
    els.addEventOnDayBtn.addEventListener('click', () => openEventModal(null, state.selectedDate));
    els.emptyAddEventBtn.addEventListener('click', () => openEventModal(null, state.selectedDate));

    // 달력 셀 / 모임 칩 클릭 (이벤트 위임)
    els.calendarGrid.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cal-event-id]');
      if (chip) {
        e.stopPropagation();
        const evId = Number(chip.dataset.calEventId);
        const date = chip.dataset.calDate;
        state.selectedDate = date;
        state.selectedEventId = evId;
        state.lastCalendarHtml = '';
        state.lastRosterHtml = '';
        renderCalendarGrid();
        renderDayPanel(false);
        return;
      }

      const cell = e.target.closest('[data-cal-date]');
      if (!cell) return;
      const date = cell.dataset.calDate;
      const targetYm = date.slice(0, 7);
      if (targetYm !== state.currentMonth) {
        navigateMonth(targetYm, { focusDate: date });
      } else {
        state.selectedDate = date;
        state.selectedEventId = null;
        syncSelectedEvent();
        state.lastCalendarHtml = '';
        state.lastRosterHtml = '';
        renderCalendarGrid();
        renderDayPanel(false);
      }
    });

    els.calendarGrid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const cell = e.target.closest('[data-cal-date]');
      if (!cell || e.target.closest('button')) return;
      e.preventDefault();
      cell.click();
    });

    // 선택일 모임 전환 & 수정 & QR & 명단 출석
    els.dayEventSwitcher.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-switch-event-id]');
      if (!btn) return;
      state.selectedEventId = Number(btn.dataset.switchEventId);
      state.lastCalendarHtml = '';
      state.lastRosterHtml = '';
      renderCalendarGrid();
      renderDayPanel(false);
    });

    els.editSelectedEventBtn.addEventListener('click', () => {
      const ev = getEventById(state.selectedEventId);
      if (ev) openEventModal(ev);
    });

    els.openQrBtn.addEventListener('click', () => {
      if (state.selectedEventId != null) {
        openQrModal(state.selectedEventId);
      }
    });

    els.openRosterImportBtn.addEventListener('click', () => {
      if (state.selectedEventId != null) {
        openRosterImportModal(state.selectedEventId);
      }
    });

    // 출석부 검색 / 필터 / 수동 체크
    els.rosterSearchInput.addEventListener('input', () => {
      state.rosterSearch = els.rosterSearchInput.value;
      state.lastRosterHtml = '';
      if (state.data && state.activeTab === 'calendar') {
        renderDayPanel(false);
      }
    });

    els.rosterFilterPills.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-roster-filter]');
      if (!pill) return;
      state.rosterFilter = pill.dataset.rosterFilter;
      els.rosterFilterPills.querySelectorAll('.pill').forEach((p) => {
        p.classList.toggle('is-active', p === pill);
      });
      state.lastRosterHtml = '';
      if (state.data) renderDayPanel(false);
    });

    els.rosterList.addEventListener('click', (e) => {
      const quickBtn = e.target.closest('[data-quick-action]');
      if (quickBtn) {
        if (quickBtn.dataset.quickAction === 'add-member') openMemberModal(null);
        else if (quickBtn.dataset.quickAction === 'bulk-members') openBulkMembersModal();
        return;
      }

      const markBtn = e.target.closest('[data-mark-member]');
      if (!markBtn) return;
      const memberId = Number(markBtn.dataset.markMember);
      const nextStatus = markBtn.dataset.markStatus;
      handleManualMark(memberId, nextStatus);
    });

    // 회원 관리 탭
    els.openAddMemberBtn.addEventListener('click', () => openMemberModal(null));
    els.emptyAddMemberBtn.addEventListener('click', () => openMemberModal(null));
    els.openBulkMembersBtn.addEventListener('click', openBulkMembersModal);
    els.emptyBulkMemberBtn.addEventListener('click', openBulkMembersModal);

    els.memberSearchInput.addEventListener('input', () => {
      state.memberSearch = els.memberSearchInput.value;
      state.lastMembersHtml = '';
      if (state.data) renderMembersView(false);
    });

    els.memberFilterPills.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-member-filter]');
      if (!pill) return;
      state.memberFilter = pill.dataset.memberFilter;
      els.memberFilterPills.querySelectorAll('.pill').forEach((p) => {
        p.classList.toggle('is-active', p === pill);
      });
      state.lastMembersHtml = '';
      if (state.data) renderMembersView(false);
    });

    els.membersTableBody.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-member-action]');
      if (!btn) return;
      handleMemberAction(btn.dataset.memberAction, Number(btn.dataset.memberId));
    });

    // 월간 통계 탭
    els.statsPrevMonth.addEventListener('click', () => navigateMonth(shiftMonth(state.currentMonth, -1)));
    els.statsNextMonth.addEventListener('click', () => navigateMonth(shiftMonth(state.currentMonth, 1)));
    els.statsTodayBtn.addEventListener('click', () => {
      const today = state.data ? state.data.today : getLocalTodayYmd();
      navigateMonth(today.slice(0, 7), { focusDate: today });
    });
    els.downloadExcelBtn.addEventListener('click', handleExcelDownload);

    els.statsSearchInput.addEventListener('input', () => {
      state.statsSearch = els.statsSearchInput.value;
      state.lastStatsHtml = '';
      if (state.data) renderStatsView(computeMonthlyStats(state.data), false);
    });

    els.statsFilterPills.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-stats-filter]');
      if (!pill) return;
      state.statsFilter = pill.dataset.statsFilter;
      els.statsFilterPills.querySelectorAll('.pill').forEach((p) => {
        p.classList.toggle('is-active', p === pill);
      });
      state.lastStatsHtml = '';
      if (state.data) renderStatsView(computeMonthlyStats(state.data), false);
    });

    els.statsTable.addEventListener('click', (e) => {
      const sortBtn = e.target.closest('[data-stats-sort]');
      if (!sortBtn) return;
      const key = sortBtn.dataset.statsSort;
      if (state.statsSortKey === key) {
        state.statsSortDir = state.statsSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.statsSortKey = key;
        state.statsSortDir = key === 'present' ? 'desc' : 'asc';
      }
      state.lastStatsHtml = '';
      if (state.data) renderStatsView(computeMonthlyStats(state.data), false);
    });

    // 모임 / 회원 단건 폼
    els.eventForm.addEventListener('submit', handleEventFormSubmit);
    els.memberForm.addEventListener('submit', handleMemberFormSubmit);

    // 회원 일괄등록 모달
    els.bulkApplyJoinedBtn.addEventListener('click', () => {
      const joined = els.bulkDefaultJoined.value;
      if (!parseYmd(joined)) return;
      for (const row of state.bulkRows) {
        row.joined = joined;
      }
      renderBulkReviewList();
    });

    els.bulkParseTextBtn.addEventListener('click', () => {
      const names = extractCandidateNames(els.bulkTextInput.value);
      if (names.length === 0) {
        setInlineError(els.bulkMembersError, '추가할 이름이 없습니다. 명단을 입력하거나 붙여넣어 주세요.');
        return;
      }
      setInlineError(els.bulkMembersError, '');
      appendBulkRows(names);
      els.bulkTextInput.value = '';
    });

    els.bulkTextInput.addEventListener('paste', (e) => {
      const hasImg = e.clipboardData && Array.from(e.clipboardData.items || []).some((it) => it.type && it.type.startsWith('image/'));
      if (hasImg) return;
      setTimeout(() => {
        const names = extractCandidateNames(els.bulkTextInput.value);
        if (names.length > 0) {
          setInlineError(els.bulkMembersError, '');
          appendBulkRows(names);
          els.bulkTextInput.value = '';
          showToast(`붙여넣은 ${names.length}건을 확인 목록에 추가했습니다.`, 'info');
        }
      }, 0);
    });

    els.bulkOcrSelectBtn.addEventListener('click', () => els.bulkOcrFileInput.click());
    els.bulkOcrFileInput.addEventListener('change', () => {
      const file = els.bulkOcrFileInput.files && els.bulkOcrFileInput.files[0];
      els.bulkOcrFileInput.value = '';
      if (file) processOcrImage('bulk', file, true);
    });
    bindDropzone(els.bulkOcrDropzone, 'bulk');

    els.bulkAddRowBtn.addEventListener('click', () => {
      appendBulkRows(['']);
      const lastInput = els.bulkReviewList.querySelector('.review-row:last-child input[type="text"]');
      if (lastInput) lastInput.focus();
    });

    els.bulkClearRowsBtn.addEventListener('click', () => {
      state.bulkRows = [];
      renderBulkReviewList();
    });

    els.bulkReviewList.addEventListener('input', (e) => {
      const rowEl = e.target.closest('[data-bulk-row-id]');
      if (!rowEl) return;
      const rowId = Number(rowEl.dataset.bulkRowId);
      const row = state.bulkRows.find((r) => r.rowId === rowId);
      if (!row) return;
      const field = e.target.dataset.bulkField;
      if (field === 'name') row.name = e.target.value;
      else if (field === 'joined') row.joined = e.target.value;
      refreshBulkRowStatuses();
    });

    els.bulkReviewList.addEventListener('click', (e) => {
      const rmBtn = e.target.closest('[data-bulk-remove]');
      if (!rmBtn) return;
      const rowId = Number(rmBtn.dataset.bulkRemove);
      state.bulkRows = state.bulkRows.filter((r) => r.rowId !== rowId);
      renderBulkReviewList();
    });

    els.bulkMembersSubmitBtn.addEventListener('click', handleBulkMembersSubmit);

    // 모임 명단 출석 모달
    els.rosterParseTextBtn.addEventListener('click', () => {
      const names = extractCandidateNames(els.rosterImportText.value);
      if (names.length === 0) {
        setInlineError(els.rosterImportError, '추가할 이름이 없습니다. 명단을 입력하거나 붙여넣어 주세요.');
        return;
      }
      setInlineError(els.rosterImportError, '');
      appendRosterRows(names);
      els.rosterImportText.value = '';
    });

    els.rosterImportText.addEventListener('paste', (e) => {
      const hasImg = e.clipboardData && Array.from(e.clipboardData.items || []).some((it) => it.type && it.type.startsWith('image/'));
      if (hasImg) return;
      setTimeout(() => {
        const names = extractCandidateNames(els.rosterImportText.value);
        if (names.length > 0) {
          setInlineError(els.rosterImportError, '');
          appendRosterRows(names);
          els.rosterImportText.value = '';
          showToast(`붙여넣은 ${names.length}건을 대조 목록에 추가했습니다.`, 'info');
        }
      }, 0);
    });

    els.rosterOcrSelectBtn.addEventListener('click', () => els.rosterOcrFileInput.click());
    els.rosterOcrFileInput.addEventListener('change', () => {
      const file = els.rosterOcrFileInput.files && els.rosterOcrFileInput.files[0];
      els.rosterOcrFileInput.value = '';
      if (file) processOcrImage('roster', file, true);
    });
    bindDropzone(els.rosterOcrDropzone, 'roster');

    els.rosterAddRowBtn.addEventListener('click', () => {
      appendRosterRows(['']);
      const lastInput = els.rosterImportReviewList.querySelector('.review-row:last-child input[type="text"]');
      if (lastInput) lastInput.focus();
    });

    els.rosterClearRowsBtn.addEventListener('click', () => {
      state.rosterRows = [];
      renderRosterReviewList();
    });

    els.rosterImportReviewList.addEventListener('input', (e) => {
      const nameInput = e.target.closest('[data-roster-name]');
      if (!nameInput) return;
      const rowId = Number(nameInput.dataset.rosterName);
      const row = state.rosterRows.find((r) => r.rowId === rowId);
      if (!row) return;
      row.name = nameInput.value;
      refreshRosterRowStatuses();
    });

    els.rosterImportReviewList.addEventListener('change', (e) => {
      const chk = e.target.closest('[data-roster-check]');
      if (!chk) return;
      const rowId = Number(chk.dataset.rosterCheck);
      const row = state.rosterRows.find((r) => r.rowId === rowId);
      if (!row) return;
      row.checked = chk.checked;
      refreshRosterRowStatuses();
    });

    els.rosterImportReviewList.addEventListener('click', (e) => {
      const rmBtn = e.target.closest('[data-roster-remove]');
      if (!rmBtn) return;
      const rowId = Number(rmBtn.dataset.rosterRemove);
      state.rosterRows = state.rosterRows.filter((r) => r.rowId !== rowId);
      renderRosterReviewList();
    });

    els.rosterImportSubmitBtn.addEventListener('click', handleRosterImportSubmit);

    // QR 모달
    els.qrOpenForm.addEventListener('submit', handleQrOpenSubmit);
    els.qrRefreshAddrBtn.addEventListener('click', async () => {
      await loadState();
      if (isModalOpen('qrModal')) renderQrModal({ fromPoll: false });
    });

    els.qrMinutePresets.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-minutes]');
      if (!pill) return;
      els.qrMinutesInput.value = pill.dataset.minutes;
      syncMinutePresetHighlight();
    });
    els.qrMinutesInput.addEventListener('input', syncMinutePresetHighlight);

    els.qrImage.addEventListener('error', () => {
      els.qrImage.hidden = true;
      els.qrImageFallback.hidden = false;
    });
    els.qrImage.addEventListener('load', () => {
      els.qrImage.hidden = false;
      els.qrImageFallback.hidden = true;
    });

    els.qrCopyUrlBtn.addEventListener('click', async () => {
      const url = state.data && state.data.session ? state.data.session.url : '';
      const ok = await copyToClipboard(url);
      if (ok) {
        showToast('출석 링크를 복사했습니다.', 'success');
      } else {
        showToast('링크를 복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요.', 'error');
      }
    });

    els.qrCloseSessionBtn.addEventListener('click', handleQrCloseSession);

    // 설정 모달
    els.settingsForm.addEventListener('submit', handleSettingsSubmit);
    els.backupDownloadBtn.addEventListener('click', handleBackupDownload);
    els.quitServerBtn.addEventListener('click', handleQuitServer);

    // 확인 모달
    els.confirmOkBtn.addEventListener('click', () => resolveConfirm(true));
    els.confirmCancelBtn.addEventListener('click', () => resolveConfirm(false));
    els.confirmCloseBtn.addEventListener('click', () => resolveConfirm(false));

    // 모달 닫기 버튼 & 배경 클릭 & ESC 키
    document.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }
      if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
        if (e.target.id === 'confirmModal') {
          resolveConfirm(false);
        } else {
          e.target.hidden = true;
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (isModalOpen('confirmModal')) {
        resolveConfirm(false);
        return;
      }
      const modals = ['qrModal', 'rosterImportModal', 'bulkMembersModal', 'memberModal', 'eventModal', 'settingsModal'];
      for (const id of modals) {
        if (isModalOpen(id)) {
          closeModal(id);
          return;
        }
      }
    });

    document.addEventListener('paste', handleGlobalPaste);
  }

  function bindDropzone(zoneEl, target) {
    zoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      zoneEl.classList.add('is-dragover');
    });
    zoneEl.addEventListener('dragleave', () => {
      zoneEl.classList.remove('is-dragover');
    });
    zoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      zoneEl.classList.remove('is-dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) {
        processOcrImage(target, file, true);
      }
    });
  }

  function syncMinutePresetHighlight() {
    const cur = String(els.qrMinutesInput.value || '').trim();
    els.qrMinutePresets.querySelectorAll('[data-minutes]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.minutes === cur);
    });
  }

  /* ===== 초기화 ===== */
  function init() {
    cacheElements();
    bindEvents();
    loadState({ isInitial: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
