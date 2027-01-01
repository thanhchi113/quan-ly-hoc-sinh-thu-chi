/**
 * Không gian làm việc hằng ngày: Hôm nay, Lịch dạy, Buổi học, Liên lạc phụ huynh, Tìm nhanh, Sao lưu.
 * Nạp sau app.js và dùng chung appState, cách lưu, cách đồng bộ của app.js.
 *
 * Dữ liệu thêm vào appState.settings (tự đẩy lên tab Cài đặt của Google Sheet):
 *   lessonLogJson    { [lớp]: { 'YYYY-MM-DD': { topic, homework } } }
 *   feeReminderJson  { 'idHS|đợt|kỳ': 'YYYY-MM-DD' }
 *   feeReminderTemplate  mẫu tin nhắc học phí
 * Giờ học nằm trong cấu hình lớp: cfg.timeStart, cfg.timeEnd.
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = v => escapeHtml(v);
  const icon = (name, cls = 'w-4 h-4') => `<i data-lucide="${name}" class="${cls}"></i>`;
  const plain = v => removeVietnameseTones(String(v || '').toLowerCase()).replace(/\s+/g, ' ').trim();
  const PAID = 'Đã hoàn thành';
  const PENDING = 'Chờ duyệt';
  const DAY_NAMES = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
  const DAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  // Một ô Google Sheet chứa tối đa 50.000 ký tự; vượt quá sẽ làm hỏng cả lần đồng bộ
  const SHEET_CELL_LIMIT = 45000;

  // ------------------------------------------------------------------ Ngày
  function toKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function fromKey(key) {
    return new Date(key + 'T00:00:00');
  }
  function addDays(key, n) {
    const d = fromKey(key);
    d.setDate(d.getDate() + n);
    return toKey(d);
  }
  function mondayOf(key) {
    return addDays(key, -((fromKey(key).getDay() + 6) % 7));
  }
  function dm(key) {
    const d = fromKey(key);
    return `${d.getDate()}/${d.getMonth() + 1}`;
  }
  function dayAndDate(key) {
    return `${DAY_NAMES[fromKey(key).getDay()]} ${dm(key)}`;
  }
  function daysBetween(a, b) {
    return Math.round((fromKey(b) - fromKey(a)) / 86400000);
  }

  // ------------------------------------------------------------------ Dữ liệu
  function readJson(key, state = appState) {
    try {
      const v = JSON.parse(state?.settings?.[key] || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      return {};
    }
  }

  function writeLessonLog(log) {
    let json = JSON.stringify(log);
    while (json.length > SHEET_CELL_LIMIT) {
      let oldest = null;
      Object.entries(log).forEach(([cls, days]) =>
        Object.keys(days).forEach(d => {
          if (!oldest || d < oldest.d) oldest = { cls, d };
        })
      );
      if (!oldest) break;
      delete log[oldest.cls][oldest.d];
      if (!Object.keys(log[oldest.cls]).length) delete log[oldest.cls];
      json = JSON.stringify(log);
    }
    appState.settings.lessonLogJson = json;
  }

  window.renameClassInLessonLog = function (oldName, newName) {
    const log = readJson('lessonLogJson');
    if (!log[oldName]) return;
    log[newName] = { ...(log[newName] || {}), ...log[oldName] };
    delete log[oldName];
    writeLessonLog(log);
  };

  function studentsOf(cls, state = appState) {
    return (state.students || []).filter(s => s && s.className === cls);
  }

  function snapshot() {
    return {
      map: getClassSchedulesMap(),
      att: getStudentAttendanceMap(),
      lessons: readJson('lessonLogJson'),
      today: getTodayDateKey(),
      auto: isAutoAttendanceEnabled()
    };
  }

  function sessionsBetween(from, to, data) {
    const out = [];
    Object.entries(data.map).forEach(([cls, cfg]) => {
      if (!cfg || cfg.status === 'Đã kết thúc') return;
      const all = getScheduledSessionListForConfig(cfg);
      all.forEach(s => {
        if (s.dateKey < from || s.dateKey > to) return;
        out.push({
          cls,
          cfg,
          dateKey: s.dateKey,
          number: s.sessionNumber,
          total: all.length,
          start: cfg.timeStart || '',
          end: cfg.timeEnd || ''
        });
      });
    });
    return out.sort(
      (a, b) =>
        a.dateKey.localeCompare(b.dateKey) ||
        (a.start || '99').localeCompare(b.start || '99') ||
        a.cls.localeCompare(b.cls, 'vi')
    );
  }

  function sessionStatus(s, data) {
    const students = studentsOf(s.cls);
    const day = data.att?.[s.cls]?.[s.dateKey] || {};
    const marked = students.filter(st => Number(day[st.id]) > 0);
    const absent = marked.filter(st => Number(day[st.id]) === 2).length;
    const excused = marked.filter(st => Number(day[st.id]) === 3).length;
    const cal = Number(s.cfg.sessionStates?.[s.dateKey] || 0);
    const base = { size: students.length, marked: marked.length, absent, excused };
    if (cal === 3) return { ...base, kind: 'off', label: 'Nghỉ' };
    if (students.length && marked.length === students.length) {
      const away = absent + excused;
      return { ...base, kind: 'done', label: away ? `Vắng ${away}` : 'Đủ mặt' };
    }
    if (marked.length) return { ...base, kind: 'partial', label: `${marked.length}/${students.length} em` };
    if (cal === 1 || cal === 2) return { ...base, kind: 'done', label: 'Đã dạy' };
    if (s.dateKey < data.today) {
      return data.auto ? { ...base, kind: 'auto', label: 'Tự tính có mặt' } : { ...base, kind: 'missed', label: 'Chưa điểm danh' };
    }
    return { ...base, kind: 'next', label: s.dateKey === data.today ? 'Chưa điểm danh' : '' };
  }

  function overlaps(a, b) {
    return a.start && a.end && b.start && b.end && a.start < b.end && b.start < a.end;
  }

  function markConflicts(list, data) {
    const live = list.filter(s => sessionStatus(s, data).kind !== 'off');
    list.forEach(s => {
      s.conflict = live.includes(s) && live.some(o => o !== s && o.dateKey === s.dateKey && overlaps(s, o));
    });
    return list;
  }

  /** Điểm chuyên cần 0-100, tính trên tối đa 8 buổi gần nhất của đợt hiện tại. */
  function careOf(student, data) {
    const cfg = data.map[student.className];
    if (!cfg) return null;
    const past = getScheduledSessionListForConfig(cfg)
      .filter(s => s.dateKey <= data.today && Number(cfg.sessionStates?.[s.dateKey] || 0) !== 3)
      .map(s => ({
        dateKey: s.dateKey,
        ...getEffectiveStudentSessionState(student.className, student.id, s.dateKey, cfg, data.att, data.today, data.auto)
      }))
      .filter(s => s.state > 0);
    const recent = past.slice(-8);
    const absent = recent.filter(s => s.state === 2).length;
    const excused = recent.filter(s => s.state === 3).length;
    let streak = 0;
    for (let i = recent.length - 1; i >= 0 && recent[i].state === 2; i--) streak++;
    const score = Math.max(0, 100 - absent * 12 - excused * 4 - (streak >= 2 ? streak * 6 : 0));
    const reasons = [];
    if (streak >= 2) reasons.push(`vắng ${streak} buổi liền`);
    else if (absent) reasons.push(`vắng ${absent} buổi`);
    if (excused) reasons.push(`có phép ${excused} buổi`);
    return { score, reasons, recent, past, absent, excused, streak };
  }

  function studentsNeedingCare(data) {
    return (appState.students || [])
      .map(s => ({ s, care: careOf(s, data) }))
      .filter(x => x.care && (x.care.score < 80 || x.care.streak >= 2))
      .sort((a, b) => a.care.score - b.care.score);
  }

  function unpaidStudents() {
    return (appState.students || []).filter(
      s => s && s.status !== PAID && s.status !== PENDING && outstandingFee(s) > 0
    );
  }

  function reminderKey(s, map) {
    const cfg = map[s.className] || {};
    return `${s.id}|${cfg.batchLabel || ''}|${cfg.periodLabel || s.period || ''}`;
  }

  // ------------------------------------------------------------------ Sao chép, Zalo
  async function copyText(text, okMessage) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch (err) {}
      ta.remove();
    }
    showToast(ok ? okMessage : 'Trình duyệt không cho sao chép. Hãy chọn và chép thủ công.', ok ? 'success' : 'error');
    return ok;
  }

  function zaloPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '').replace(/^84(?=\d{9}$)/, '0');
    return /^0\d{9}$/.test(digits) ? digits : '';
  }

  function openZalo(student, message, okMessage) {
    const phone = zaloPhone(student.parentPhone);
    if (!phone) {
      showToast(`${student.fullName} chưa có số điện thoại phụ huynh hợp lệ. Bấm vào tên để bổ sung.`, 'warning');
      return Promise.resolve(false);
    }
    // Mở ngay trong lượt bấm để trình duyệt không chặn cửa sổ mới
    const copied = copyText(message, okMessage);
    window.open(`https://zalo.me/${phone}`, '_blank', 'noopener');
    return copied;
  }

  // ------------------------------------------------------------------ Hôm nay
  function sessionRow(s, data) {
    const st = sessionStatus(s, data);
    const time = s.start ? `<time>${esc(s.start)}</time>` : `<time class="is-empty">--:--</time>`;
    return `
      <li>
        <button type="button" class="ws-board-row" data-ws="session" data-cls="${esc(s.cls)}" data-date="${s.dateKey}">
          ${time}
          <span class="ws-board-main">
            <strong>${esc(s.cls)}</strong>
            <span>Buổi ${s.number} trên ${s.total}, ${st.size} học sinh${s.conflict ? ', <em>trùng giờ lớp khác</em>' : ''}</span>
          </span>
          <span class="ws-board-state is-${st.kind}">${esc(st.kind === 'next' ? 'Điểm danh' : st.label)}</span>
        </button>
      </li>`;
  }

  function buildTasks(data) {
    const tasks = [];
    const pending = (appState.paymentRequests || []).filter(r => r && r.status === PENDING);
    if (pending.length) {
      tasks.push({
        tone: 'red',
        title: `Duyệt ${pending.length} khoản chuyển tiền`,
        sub: `Tổng ${formatCurrency(pending.reduce((n, r) => n + (Number(r.amount) || 0), 0))} đang chờ`,
        attrs: 'data-ws="tab" data-tab="finance"'
      });
    }

    const overdue = [];
    const ending = [];
    const noTime = [];
    Object.entries(data.map).forEach(([cls, cfg]) => {
      if (cfg.status !== 'Đang diễn ra' || !studentsOf(cls).length) return;
      const left = cfg.endDate ? daysBetween(data.today, cfg.endDate) : 99;
      if (left < 0) overdue.push(cls);
      else if (left <= 7) ending.push({ cls, left });
      if (!cfg.timeStart) noTime.push(cls);
    });
    if (overdue.length) {
      tasks.push({
        tone: 'red',
        title: `${overdue.length} lớp đã hết đợt`,
        sub: `Chuyển đợt mới cho ${overdue.slice(0, 2).join(', ')}${overdue.length > 2 ? ` và ${overdue.length - 2} lớp khác` : ''}`,
        attrs: `data-ws="rollover" data-cls="${esc(overdue[0])}"`
      });
    }

    const from = addDays(data.today, -14);
    const loose = sessionsBetween(from, addDays(data.today, -1), data).filter(s =>
      ['auto', 'missed', 'partial'].includes(sessionStatus(s, data).kind)
    );
    if (loose.length) {
      const last = loose[loose.length - 1];
      tasks.push({
        tone: 'amber',
        title: `${loose.length} buổi chưa điểm danh xong`,
        sub: `Gần nhất: ${last.cls}, ${dayAndDate(last.dateKey)}`,
        attrs: `data-ws="session" data-cls="${esc(last.cls)}" data-date="${last.dateKey}"`
      });
    }

    const unpaid = unpaidStudents();
    if (unpaid.length) {
      tasks.push({
        tone: 'amber',
        title: `Nhắc học phí ${unpaid.length} học sinh`,
        sub: `Còn thiếu ${formatCurrency(unpaid.reduce((n, s) => n + outstandingFee(s), 0))}`,
        attrs: 'data-ws="contact" data-view="fee"'
      });
    }
    const old = window.WS.oldDebt();
    if (old.count) {
      tasks.push({
        tone: 'amber',
        title: `${old.count} em còn thiếu học phí đợt cũ`,
        sub: `Tổng ${formatCurrency(old.total)} của các đợt đã kết thúc`,
        attrs: 'data-ws="bc-debt-old"'
      });
    }
    ending.sort((a, b) => a.left - b.left);
    if (ending.length) {
      tasks.push({
        tone: 'ink',
        title: `${ending.length} lớp sắp hết đợt`,
        sub: ending.slice(0, 2).map(e => `${e.cls} ${e.left ? `còn ${e.left} ngày` : 'hết hôm nay'}`).join(', '),
        attrs: `data-ws="class" data-cls="${esc(ending[0].cls)}"`
      });
    }
    if (noTime.length) {
      tasks.push({
        tone: 'ink',
        title: `Nhập giờ học cho ${noTime.length} lớp`,
        sub: 'Có giờ thì lịch mới xếp đúng thứ tự và báo trùng giờ',
        attrs: `data-ws="class-form" data-cls="${esc(noTime[0])}"`
      });
    }
    return tasks;
  }

  window.renderTodayTab = function () {
    const el = $('admin-tab-today');
    if (!el) return;
    const data = snapshot();
    const d = fromKey(data.today);
    const list = markConflicts(sessionsBetween(data.today, data.today, data), data);
    const nextUp = list.length ? null : sessionsBetween(addDays(data.today, 1), addDays(data.today, 30), data)[0];
    const tasks = buildTasks(data);
    const care = studentsNeedingCare(data).slice(0, 5);
    const classes = getOrderedClassNamesList(data.map)
      .map(cls => {
        const students = studentsOf(cls);
        return { cls, total: students.length, paid: students.filter(s => s.status === PAID).length, missing: missingFees(students) };
      })
      .filter(c => c.total && c.missing > 0)
      .sort((a, b) => b.missing - a.missing);
    const log = readActivity().filter(l => isRecentActivity(l, data.today)).slice(0, 5);

    el.innerHTML = `
      <div class="ws-today">
        <section class="ws-board" aria-labelledby="ws-board-title">
          <header>
            <div>
              <h2 id="ws-board-title">${DAY_NAMES[d.getDay()]}, ${d.getDate()} tháng ${d.getMonth() + 1}</h2>
              <p>${list.length ? `${list.length} buổi dạy hôm nay` : 'Hôm nay không có buổi dạy'}</p>
            </div>
            <button type="button" class="ws-board-btn" data-ws="tab" data-tab="calendar">${icon('calendar-days')}Lịch cả tuần</button>
          </header>
          ${
            list.length
              ? `<ul>${list.map(s => sessionRow(s, data)).join('')}</ul>`
              : `<div class="ws-board-empty">${
                  nextUp
                    ? `<p>Buổi tiếp theo: <strong>${esc(nextUp.cls)}</strong>, ${dayAndDate(nextUp.dateKey)}${nextUp.start ? ` lúc ${esc(nextUp.start)}` : ''}.</p>`
                    : `<p>Chưa có buổi nào trong 30 ngày tới. Kiểm tra ngày bắt đầu và kết thúc đợt của từng lớp.</p>
                       <button type="button" class="ws-board-btn" data-ws="tab" data-tab="classbook">Mở Lớp học</button>`
                }</div>`
          }
          <div class="ws-tray" aria-hidden="true"></div>
        </section>

        <section class="ws-card ws-tasks" aria-labelledby="ws-tasks-title">
          <h3 id="ws-tasks-title">Việc cần làm</h3>
          ${
            tasks.length
              ? `<ul>${tasks
                  .map(
                    t => `<li><button type="button" ${t.attrs}>
                      <span class="ws-dot is-${t.tone}"></span>
                      <span><strong>${esc(t.title)}</strong><small>${esc(t.sub)}</small></span>
                      ${icon('chevron-right')}
                    </button></li>`
                  )
                  .join('')}</ul>`
              : '<p class="ws-empty">Không còn việc nào đang chờ.</p>'
          }
        </section>

        <section class="ws-card ws-fees" aria-labelledby="ws-fees-title">
          <div class="ws-card-head">
            <h3 id="ws-fees-title">Học phí còn thiếu theo lớp</h3>
            ${classes.length ? '<button type="button" class="ws-link" data-ws="contact" data-view="fee">Xem từng học sinh</button>' : ''}
          </div>
          ${
            classes.length
              ? `<ul>${classes
                  .slice(0, 8)
                  .map(
                    c => `<li>
                      <button type="button" class="ws-link ws-fee-name" data-ws="class" data-cls="${esc(c.cls)}">${esc(c.cls)}</button>
                      <span class="ws-meter" role="img" aria-label="${c.paid} trên ${c.total} em đã đóng"><span style="width:${Math.round((c.paid / c.total) * 100)}%"></span></span>
                      <span class="ws-fee-count">${c.paid}/${c.total} đã đóng</span>
                      <strong>${formatCurrency(c.missing)}</strong>
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="contact" data-view="fee" data-cls="${esc(c.cls)}">Nhắc</button>
                    </li>`
                  )
                  .join('')}</ul>`
              : '<p class="ws-empty">Các lớp đã đóng đủ học phí đợt này.</p>'
          }
        </section>

        <section class="ws-card" aria-labelledby="ws-care-title">
          <div class="ws-card-head">
            <h3 id="ws-care-title">Học sinh hay vắng</h3>
            ${care.length ? '<button type="button" class="ws-link" data-ws="contact" data-view="care">Xem tất cả</button>' : ''}
          </div>
          ${
            care.length
              ? `<ul class="ws-people">${care.map(x => personRow(x.s, x.care)).join('')}</ul>`
              : '<p class="ws-empty">Không có em nào vắng nhiều trong 8 buổi gần nhất.</p>'
          }
          <h3 class="ws-sub-title">Vừa thay đổi</h3>
          ${
            log.length
              ? `<ul class="ws-log">${log.map(l => `<li><time>${esc(l.t)}</time><span>${esc(l.m)}</span></li>`).join('')}</ul>`
              : '<p class="ws-empty">Không có thay đổi nào trong 3 ngày qua trên máy này.</p>'
          }
        </section>
      </div>`;
  };

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/);
    return parts.slice(-2).map(p => p[0] || '').join('').toUpperCase();
  }

  function scoreClass(score) {
    return score < 65 ? 'is-red' : score < 80 ? 'is-amber' : 'is-green';
  }

  function personRow(s, care, actions = '') {
    return `<li>
      <span class="ws-avatar" aria-hidden="true">${esc(initials(s.fullName))}</span>
      <button type="button" class="ws-person" data-ws="student" data-id="${esc(s.id)}">
        <strong>${esc(s.fullName)}</strong>
        <small>${esc(s.studentCode || '')} ${esc(s.className)}: ${esc(care.reasons.join(', ') || 'đi học đều')}</small>
      </button>
      <span class="ws-score ${scoreClass(care.score)}" title="Điểm chuyên cần trên 100">${care.score}</span>
      ${actions}
    </li>`;
  }

  // ------------------------------------------------------------------ Lịch dạy
  let weekStart = '';
  let calendarClass = 'ALL';

  window.renderCalendarTab = function () {
    const el = $('admin-tab-calendar');
    if (!el) return;
    const data = snapshot();
    if (!weekStart) weekStart = mondayOf(data.today);
    if (calendarClass !== 'ALL' && !data.map[calendarClass]) calendarClass = 'ALL';
    const weekEnd = addDays(weekStart, 6);
    // Xét trùng giờ trên mọi lớp trước khi lọc theo lớp đang chọn
    const list = markConflicts(sessionsBetween(weekStart, weekEnd, data), data).filter(
      s => calendarClass === 'ALL' || s.cls === calendarClass
    );
    const conflicts = list.filter(s => s.conflict).length;
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

    el.innerHTML = `
      <div class="ws-toolbar">
        <div class="ws-row">
          <button type="button" class="ws-btn ws-btn-icon" data-ws="week" data-step="-7" aria-label="Tuần trước">${icon('chevron-left')}</button>
          <button type="button" class="ws-btn" data-ws="week" data-step="0">Tuần này</button>
          <button type="button" class="ws-btn ws-btn-icon" data-ws="week" data-step="7" aria-label="Tuần sau">${icon('chevron-right')}</button>
          <h2 class="ws-week-title">${dm(weekStart)} đến ${dm(weekEnd)}</h2>
        </div>
        <div class="ws-row">
          <label class="sr-only" for="ws-cal-class">Lớp</label>
          <select id="ws-cal-class" class="ws-select" data-ws-change="cal-class">
            <option value="ALL">Tất cả lớp</option>
            ${getOrderedClassNamesList(data.map).map(c => `<option value="${esc(c)}" ${c === calendarClass ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
          <button type="button" class="ws-btn" data-ws="copy-week">${icon('copy')}Chép lịch tuần</button>
        </div>
      </div>
      ${conflicts ? `<p class="ws-notice is-red">${icon('triangle-alert')}${conflicts} buổi trùng giờ nhau. Bấm vào buổi học để sửa giờ của lớp.</p>` : ''}
      <div class="ws-week">
        ${days
          .map(key => {
            const items = list.filter(s => s.dateKey === key);
            return `<section class="ws-day ${key === data.today ? 'is-today' : ''} ${items.length ? '' : 'is-free'}">
              <h3><span>${DAY_SHORT[fromKey(key).getDay()]}</span>${dm(key)}</h3>
              ${items.map(s => calendarCard(s, data)).join('') || '<p>Trống</p>'}
            </section>`;
          })
          .join('')}
      </div>`;
  };

  function calendarCard(s, data) {
    const st = sessionStatus(s, data);
    const lesson = data.lessons?.[s.cls]?.[s.dateKey];
    return `<button type="button" class="ws-slot is-${st.kind} ${s.conflict ? 'has-conflict' : ''}" data-ws="session" data-cls="${esc(s.cls)}" data-date="${s.dateKey}">
      <time>${s.start ? `${esc(s.start)}${s.end ? ` - ${esc(s.end)}` : ''}` : 'Chưa có giờ'}</time>
      <strong>${esc(s.cls)}</strong>
      ${lesson?.topic ? `<span class="ws-slot-topic">${esc(lesson.topic)}</span>` : ''}
      <span class="ws-slot-foot"><span>Buổi ${s.number}</span>${s.conflict ? '<em>Trùng giờ</em>' : st.label ? `<em>${esc(st.label)}</em>` : ''}</span>
    </button>`;
  }

  function weekText() {
    const data = snapshot();
    const list = sessionsBetween(weekStart, addDays(weekStart, 6), data).filter(
      s => (calendarClass === 'ALL' || s.cls === calendarClass) && sessionStatus(s, data).kind !== 'off'
    );
    const lines = [`Lịch học từ ${dm(weekStart)} đến ${dm(addDays(weekStart, 6))}`];
    let last = '';
    list.forEach(s => {
      if (s.dateKey !== last) lines.push('', dayAndDate(s.dateKey));
      last = s.dateKey;
      lines.push(`${s.start ? `${s.start}${s.end ? `-${s.end}` : ''}  ` : ''}${s.cls}`);
    });
    return list.length ? lines.join('\n') : '';
  }

  // ------------------------------------------------------------------ Khung buổi học
  let openSession = null;
  let drawerReturnFocus = null;

  function openSessionDrawer(cls, dateKey) {
    const data = snapshot();
    const cfg = data.map[cls];
    if (!cfg) return;
    openSession = { cls, dateKey };
    drawerReturnFocus = document.activeElement;
    const sessions = getScheduledSessionListForConfig(cfg);
    const cur = sessions.find(s => s.dateKey === dateKey);
    const idx = sessions.indexOf(cur);
    const prev = sessions[idx - 1];
    const next = sessions[idx + 1];
    const lesson = data.lessons?.[cls]?.[dateKey] || {};
    $('ws-drawer-panel').innerHTML = `
      <header>
        <div>
          <h2 id="ws-drawer-title">${esc(cls)}</h2>
          <p>${dayAndDate(dateKey)}${cfg.timeStart ? `, ${esc(cfg.timeStart)}${cfg.timeEnd ? ` đến ${esc(cfg.timeEnd)}` : ''}` : ''}${cur ? `. Buổi ${cur.sessionNumber} trên ${sessions.length}` : ''}</p>
        </div>
        <div class="ws-row">
          <button type="button" class="ws-btn ws-btn-icon" aria-label="Buổi trước" ${prev ? `data-ws="session" data-cls="${esc(cls)}" data-date="${prev.dateKey}"` : 'disabled'}>${icon('chevron-left')}</button>
          <button type="button" class="ws-btn ws-btn-icon" aria-label="Buổi sau" ${next ? `data-ws="session" data-cls="${esc(cls)}" data-date="${next.dateKey}"` : 'disabled'}>${icon('chevron-right')}</button>
          <button type="button" class="ws-btn ws-btn-icon" data-ws="close-drawer" aria-label="Đóng" id="ws-drawer-close">${icon('x')}</button>
        </div>
      </header>
      <div class="ws-drawer-body">
        <section id="ws-roll"></section>
        <form id="ws-lesson-form" class="ws-form">
          <h3>Nội dung buổi học</h3>
          <label>Bài đã dạy
            <input type="text" id="ws-lesson-topic" maxlength="160" value="${esc(lesson.topic || '')}" placeholder="Ví dụ: Cực trị của hàm số" />
          </label>
          <label>Bài tập về nhà
            <textarea id="ws-lesson-homework" rows="2" maxlength="300" placeholder="Ví dụ: Bài 1 đến 5, phiếu số 3">${esc(lesson.homework || '')}</textarea>
          </label>
          <div class="ws-row">
            <button type="submit" class="ws-btn ws-btn-primary">Lưu nội dung</button>
            <button type="button" class="ws-btn" data-ws="copy-lesson">${icon('copy')}Chép tin cho nhóm lớp</button>
          </div>
        </form>
        <form id="ws-time-form" class="ws-form">
          <h3>Giờ học của lớp</h3>
          <div class="ws-row">
            <label>Vào học <input type="time" id="ws-time-start" value="${esc(cfg.timeStart || '')}" /></label>
            <label>Tan học <input type="time" id="ws-time-end" value="${esc(cfg.timeEnd || '')}" /></label>
            <button type="submit" class="ws-btn">Lưu giờ</button>
          </div>
        </form>
      </div>
      <footer class="ws-row">
        <button type="button" class="ws-btn" data-ws="class" data-cls="${esc(cls)}">${icon('school')}Sổ lớp</button>
        <button type="button" class="ws-btn" data-ws="attendance" data-cls="${esc(cls)}">${icon('calendar-check-2')}Bảng điểm danh</button>
        <button type="button" class="ws-btn" data-ws="contact" data-view="fee" data-cls="${esc(cls)}">${icon('wallet')}Học phí lớp</button>
      </footer>`;
    renderRoll();
    $('ws-drawer').classList.remove('hidden');
    document.body.classList.add('ws-locked');
    lucide.createIcons();
    $('ws-drawer-close')?.focus();
  }

  function closeDrawer() {
    if ($('ws-drawer')?.classList.contains('hidden')) return;
    $('ws-drawer').classList.add('hidden');
    document.body.classList.remove('ws-locked');
    openSession = null;
    if (drawerReturnFocus && document.contains(drawerReturnFocus)) drawerReturnFocus.focus();
  }

  function renderRoll() {
    const box = $('ws-roll');
    if (!box || !openSession) return;
    const { cls, dateKey } = openSession;
    const data = snapshot();
    const cfg = data.map[cls];
    if (!cfg) return closeDrawer();
    const active = box.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
    const students = studentsOf(cls);
    const off = Number(cfg?.sessionStates?.[dateKey] || 0) === 3;
    const rows = students.map(s => ({
      s,
      eff: getEffectiveStudentSessionState(cls, s.id, dateKey, cfg, data.att, data.today, data.auto)
    }));
    const marked = rows.filter(r => r.eff.state > 0 && !r.eff.isAuto).length;
    const allPresent = students.length > 0 && students.every(s => Number(data.att?.[cls]?.[dateKey]?.[s.id]) === 1);

    box.innerHTML = `
      <div class="ws-card-head">
        <h3>Điểm danh</h3>
        <span class="ws-roll-count">${off ? 'Buổi này nghỉ' : `${marked}/${students.length} em`}</span>
      </div>
      ${off ? '' : `<span class="ws-meter"><span style="width:${students.length ? Math.round((marked / students.length) * 100) : 0}%"></span></span>`}
      <div class="ws-row ws-roll-actions">
        <button type="button" class="ws-btn ws-btn-primary" data-ws="all-present" ${off || allPresent || !students.length ? 'disabled' : ''}>${icon('check-check')}Cả lớp có mặt</button>
        <button type="button" class="ws-btn" data-ws="toggle-off">${off ? 'Mở lại buổi này' : 'Đánh dấu nghỉ'}</button>
      </div>
      ${
        !students.length
          ? '<p class="ws-empty">Lớp chưa có học sinh.</p>'
          : off
          ? ''
          : `<ul class="ws-roll">${rows
              .map(({ s, eff }) => {
                const btn = (val, label, tone) =>
                  `<button type="button" class="is-${tone}" aria-pressed="${eff.state === val && !eff.isAuto}" data-ws="mark" data-id="${esc(s.id)}" data-val="${val}">${label}</button>`;
                return `<li>
                  <span class="ws-avatar" aria-hidden="true">${esc(initials(s.fullName))}</span>
                  <span class="ws-roll-name"><button type="button" class="ws-person" data-ws="student" data-id="${esc(s.id)}"><strong>${esc(s.fullName)}</strong></button>
                    ${eff.isAuto ? '<small>Tự tính có mặt, chưa xác nhận</small>' : eff.state === 2 ? `<button type="button" class="ws-link" data-ws="absent-msg" data-id="${esc(s.id)}">Nhắn phụ huynh</button>` : ''}
                  </span>
                  <span class="ws-seg" role="group" aria-label="Điểm danh ${esc(s.fullName)}">${btn(1, 'Có mặt', 'green')}${btn(2, 'Vắng', 'red')}${btn(3, 'Phép', 'amber')}</span>
                </li>`;
              })
              .join('')}</ul>`
      }`;
    lucide.createIcons();
    // Danh sách vừa được vẽ lại, trả con trỏ bàn phím về đúng nút vừa bấm
    if (active) {
      [...box.querySelectorAll('button:not([disabled])')]
        .find(b => b.dataset.ws === active.ws && b.dataset.id === active.id && b.dataset.val === active.val)
        ?.focus({ preventScroll: true });
    }
  }

  function markStudent(id, val) {
    // Dùng lại đúng luật điểm danh của bảng Điểm danh, chỉ mượn "cọ" trong một lần bấm
    const brush = currentAttendanceBrush;
    currentAttendanceBrush = val;
    try {
      toggleStudentSessionAttendance(openSession.cls, id, openSession.dateKey);
    } finally {
      currentAttendanceBrush = brush;
    }
    renderRoll();
  }

  function toggleSessionOff() {
    const { cls, dateKey } = openSession;
    const map = getClassSchedulesMap();
    const cfg = map[cls];
    const states = { ...(cfg.sessionStates || {}) };
    const wasOff = Number(states[dateKey] || 0) === 3;
    if (wasOff) delete states[dateKey];
    else states[dateKey] = 3;
    map[cls] = { ...cfg, sessionStates: states };
    recalcPerSessionTuitionForClass(cls, map);
    saveClassSchedulesMap(map, wasOff ? `Đã mở lại buổi ${dm(dateKey)} của ${cls}.` : `Đã đánh dấu nghỉ buổi ${dm(dateKey)} của ${cls}.`);
    renderRoll();
  }

  function saveLesson() {
    const { cls, dateKey } = openSession;
    const topic = $('ws-lesson-topic').value.trim();
    const homework = $('ws-lesson-homework').value.trim();
    const log = readJson('lessonLogJson');
    if (!log[cls]) log[cls] = {};
    if (topic || homework) log[cls][dateKey] = { topic, homework };
    else delete log[cls][dateKey];
    if (!Object.keys(log[cls]).length) delete log[cls];
    writeLessonLog(log);
    saveStateToLocal();
    triggerAutoSyncIfNeeded(`Đã lưu nội dung buổi ${dm(dateKey)} của ${cls}.`);
  }

  function saveTime() {
    const { cls, dateKey } = openSession;
    const timeStart = $('ws-time-start').value;
    const timeEnd = $('ws-time-end').value;
    if (timeStart && timeEnd && timeEnd <= timeStart) {
      showToast('Giờ tan học phải sau giờ vào học.', 'warning');
      return;
    }
    const map = getClassSchedulesMap();
    map[cls] = { ...map[cls], timeStart, timeEnd };
    saveClassSchedulesMap(map, `Đã lưu giờ học của ${cls}.`);
    openSessionDrawer(cls, dateKey);
  }

  function lessonMessage() {
    const { cls, dateKey } = openSession;
    const data = snapshot();
    const topic = $('ws-lesson-topic').value.trim();
    const homework = $('ws-lesson-homework').value.trim();
    const next = getScheduledSessionListForConfig(data.map[cls]).find(
      s => s.dateKey > dateKey && Number(data.map[cls].sessionStates?.[s.dateKey] || 0) !== 3
    );
    const lines = [`Lớp ${cls}, ${dayAndDate(dateKey).toLowerCase()}`];
    if (topic) lines.push(`Bài đã học: ${topic}`);
    if (homework) lines.push(`Bài tập về nhà: ${homework}`);
    if (next) lines.push(`Buổi sau: ${dayAndDate(next.dateKey).toLowerCase()}${data.map[cls].timeStart ? ` lúc ${data.map[cls].timeStart}` : ''}`);
    return topic || homework ? lines.join('\n') : '';
  }

  // ------------------------------------------------------------------ Liên lạc phụ huynh
  const contact = { view: 'fee', cls: 'ALL', studentId: '', withFee: true, comments: {} };
  const DEFAULT_FEE_TEMPLATE = `Chào anh/chị, học phí {ky} của em {ten_hs} (lớp {lop}) còn {so_tien}.
Anh/chị quét mã QR này để chuyển khoản: {link_qr}
Nội dung chuyển khoản: {noi_dung_ck}
Nếu đã chuyển rồi, anh/chị bỏ qua tin này giúp lớp. Cảm ơn anh/chị.`;
  const COMMENT_PHRASES = [
    'Em tiếp thu tốt, làm bài nhanh.',
    'Em làm đủ bài tập về nhà.',
    'Em tiến bộ so với đợt trước.',
    'Em cần tính toán cẩn thận hơn.',
    'Em còn thiếu bài tập về nhà.',
    'Em cần tập trung hơn trong giờ.',
    'Em cần ôn lại kiến thức cũ.'
  ];

  function feeMessage(s, map) {
    const bank = getCurrentActiveBankProfile();
    const memo = buildTransferMemo(s);
    const amount = outstandingFee(s);
    const values = {
      ten_hs: s.fullName,
      lop: s.className,
      ky: map[s.className]?.periodLabel || s.period || 'đợt này',
      so_tien: formatCurrency(amount),
      noi_dung_ck: memo,
      link_qr: buildVietQrUrl(bank.bankBin, bank.bankAccountNo, bank.bankAccountName, amount, memo)
    };
    const tpl = String(appState.settings?.feeReminderTemplate || '').trim() || DEFAULT_FEE_TEMPLATE;
    return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in values ? values[k] : m));
  }

  function setReminded(s, on) {
    const map = getClassSchedulesMap();
    const today = getTodayDateKey();
    const log = readJson('feeReminderJson');
    const cutoff = addDays(today, -120);
    Object.keys(log).forEach(k => {
      if (log[k] < cutoff) delete log[k];
    });
    const key = reminderKey(s, map);
    if (on) log[key] = today;
    else delete log[key];
    appState.settings.feeReminderJson = JSON.stringify(log);
    saveStateToLocal();
    if (isAutoSyncEnabled() && getGasUrl()) syncAllToGoogleSheet(false);
  }

  function reportMessage(s, data) {
    const cfg = data.map[s.className] || {};
    const care = careOf(s, data) || { past: [] };
    const present = care.past.filter(p => p.state === 1).length;
    const away = care.past.filter(p => p.state === 2);
    const excused = care.past.filter(p => p.state === 3);
    const lessons = Object.entries(data.lessons?.[s.className] || {})
      .filter(([d]) => d >= (cfg.startDate || '') && d <= data.today)
      .sort((a, b) => a[0].localeCompare(b[0]));
    const lines = [`Chào anh/chị, lớp gửi tình hình học của em ${s.fullName}, lớp ${s.className}, từ ${dm(cfg.startDate || data.today)} đến nay.`, ''];
    if (care.past.length) {
      let line = `Đi học: ${present}/${care.past.length} buổi`;
      if (away.length) line += `, vắng ${away.length} (${away.map(p => dm(p.dateKey)).join(', ')})`;
      if (excused.length) line += `, có phép ${excused.length} (${excused.map(p => dm(p.dateKey)).join(', ')})`;
      lines.push(line + '.');
    }
    const topics = lessons.filter(([, l]) => l.topic).slice(-5);
    if (topics.length) lines.push(`Đã học: ${topics.map(([d, l]) => `${l.topic} (${dm(d)})`).join('; ')}.`);
    const hw = lessons.filter(([, l]) => l.homework).pop();
    if (hw) lines.push(`Bài tập gần nhất: ${hw[1].homework}.`);
    const comment = String(contact.comments[s.id] || '').trim();
    if (comment) lines.push(`Nhận xét: ${comment}`);
    if (contact.withFee) {
      lines.push(
        s.status === PAID ? 'Học phí đợt này: đã đóng đủ.' : s.status === PENDING ? 'Học phí đợt này: đang đối chiếu chuyển khoản.' : `Học phí đợt này: còn ${formatCurrency(outstandingFee(s))}.`
      );
    }
    lines.push('', 'Cảm ơn anh/chị đã đồng hành cùng lớp.');
    return lines.join('\n');
  }

  window.renderContactTab = function () {
    const el = $('admin-tab-contact');
    if (!el) return;
    // Không vẽ lại khi đang gõ nhận xét hoặc sửa mẫu tin
    if (el.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
    const data = snapshot();
    if (contact.cls !== 'ALL' && !data.map[contact.cls]) contact.cls = 'ALL';
    const inClass = s => contact.cls === 'ALL' || s.className === contact.cls;
    const counts = { fee: unpaidStudents().length, care: studentsNeedingCare(data).length };
    const tab = (view, label, n) =>
      `<button type="button" role="tab" aria-selected="${contact.view === view}" data-ws="contact" data-view="${view}">${label}${n ? `<span>${n}</span>` : ''}</button>`;

    const body = contact.view === 'fee' ? feeView(data, inClass) : contact.view === 'report' ? reportView(data, inClass) : careView(data, inClass);
    el.innerHTML = `
      <div class="ws-toolbar">
        <div class="ws-tabs" role="tablist" aria-label="Liên lạc phụ huynh">
          ${tab('fee', 'Nhắc học phí', counts.fee)}${tab('report', 'Báo cáo học tập')}${tab('care', 'Hay vắng', counts.care)}
        </div>
        <div>
          <label class="sr-only" for="ws-contact-class">Lớp</label>
          <select id="ws-contact-class" class="ws-select" data-ws-change="contact-class">
            <option value="ALL">Tất cả lớp</option>
            ${getOrderedClassNamesList(data.map).map(c => `<option value="${esc(c)}" ${c === contact.cls ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
        </div>
      </div>
      ${body}`;
    lucide.createIcons();
  };

  function feeView(data, inClass) {
    const log = readJson('feeReminderJson');
    const list = unpaidStudents()
      .filter(inClass)
      .map(s => ({ s, reminded: log[reminderKey(s, data.map)] || '' }))
      .sort((a, b) => a.reminded.localeCompare(b.reminded) || a.s.className.localeCompare(b.s.className, 'vi') || a.s.fullName.localeCompare(b.s.fullName, 'vi'));
    const waiting = (appState.students || []).filter(s => s.status === PENDING && inClass(s)).length;
    const total = list.reduce((n, x) => n + outstandingFee(x.s), 0);
    return `
      <section class="ws-card">
        <div class="ws-card-head">
          <h3>${list.length ? `${list.length} em chưa đóng, còn ${formatCurrency(total)}` : 'Không còn ai chưa đóng học phí'}</h3>
          <span class="ws-row">
            ${waiting ? `<button type="button" class="ws-link" data-ws="tab" data-tab="finance">${waiting} em đang chờ duyệt</button>` : ''}
            <button type="button" class="ws-btn ws-btn-sm" data-ws="group-qr">${icon('qr-code')}Mã QR chung</button>
          </span>
        </div>
        ${
          list.length
            ? `<ul class="ws-people ws-people-lg">${list
                .map(
                  ({ s, reminded }) => `<li>
                    <span class="ws-avatar" aria-hidden="true">${esc(initials(s.fullName))}</span>
                    <button type="button" class="ws-person" data-ws="student" data-id="${esc(s.id)}">
                      <strong>${esc(s.fullName)}</strong><small>${esc(s.studentCode || '')} ${esc(s.className)}</small>
                    </button>
                    <strong class="ws-money">${formatCurrency(outstandingFee(s))}</strong>
                    <span class="ws-reminded">${
                      reminded
                        ? `<button type="button" class="ws-link" data-ws="unremind" data-id="${esc(s.id)}" title="Bấm để bỏ đánh dấu">Đã nhắc ${dm(reminded)}</button>`
                        : 'Chưa nhắc'
                    }</span>
                    <span class="ws-row ws-row-actions">
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="fee-copy" data-id="${esc(s.id)}">${icon('copy')}Chép tin</button>
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="fee-zalo" data-id="${esc(s.id)}" ${zaloPhone(s.parentPhone) ? '' : 'disabled title="Chưa có số điện thoại phụ huynh"'}>Zalo</button>
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="fee-qr" data-id="${esc(s.id)}">Mã QR</button>
                    </span>
                  </li>`
                )
                .join('')}</ul>`
            : '<p class="ws-empty">Khi có học sinh chưa đóng, danh sách sẽ hiện ở đây kèm tin nhắn soạn sẵn.</p>'
        }
      </section>
      <details class="ws-card ws-template">
        <summary>Sửa mẫu tin nhắc học phí</summary>
        <form id="ws-template-form" class="ws-form">
          <label>Nội dung
            <textarea id="ws-fee-template" rows="6">${esc(String(appState.settings?.feeReminderTemplate || '').trim() || DEFAULT_FEE_TEMPLATE)}</textarea>
          </label>
          <p>Các chỗ tự điền: <code>{ten_hs}</code> <code>{lop}</code> <code>{ky}</code> <code>{so_tien}</code> <code>{noi_dung_ck}</code> <code>{link_qr}</code></p>
          <div class="ws-row">
            <button type="submit" class="ws-btn ws-btn-primary">Lưu mẫu tin</button>
            <button type="button" class="ws-btn" data-ws="reset-template">Dùng lại mẫu gốc</button>
          </div>
        </form>
      </details>`;
  }

  function reportView(data, inClass) {
    const list = (appState.students || [])
      .filter(inClass)
      .sort((a, b) => a.className.localeCompare(b.className, 'vi') || a.fullName.localeCompare(b.fullName, 'vi'));
    if (!list.length) return '<section class="ws-card"><p class="ws-empty">Lớp này chưa có học sinh.</p></section>';
    let i = list.findIndex(s => s.id === contact.studentId);
    if (i < 0) i = 0;
    const s = list[i];
    contact.studentId = s.id;
    const guessed = (careOf(s, data)?.past || []).filter(p => p.isAuto).length;
    return `
      <section class="ws-card ws-report">
        <div class="ws-report-form ws-form">
          <label>Học sinh
            <select class="ws-select" data-ws-change="report-student">
              ${list.map(x => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(x.fullName)} (${esc(x.studentCode || '')}, ${esc(x.className)})</option>`).join('')}
            </select>
          </label>
          <label>Nhận xét
            <textarea id="ws-report-comment" rows="4" placeholder="Viết vài câu, hoặc bấm câu gợi ý bên dưới">${esc(contact.comments[s.id] || '')}</textarea>
          </label>
          <div class="ws-phrases">${COMMENT_PHRASES.map((p, k) => `<button type="button" data-ws="phrase" data-i="${k}">${esc(p)}</button>`).join('')}</div>
          <label class="ws-check"><input type="checkbox" data-ws-change="report-fee" ${contact.withFee ? 'checked' : ''} /> Kèm tình trạng học phí</label>
          <p>Nhận xét chỉ giữ đến khi tải lại trang.${guessed ? ` Có ${guessed} buổi được tính có mặt tự động, nên kiểm tra điểm danh trước khi gửi.` : ''}</p>
        </div>
        <div class="ws-report-view">
          <h3>Tin sẽ gửi</h3>
          <pre id="ws-report-text">${esc(reportMessage(s, data))}</pre>
          <div class="ws-row">
            <button type="button" class="ws-btn ws-btn-primary" data-ws="report-copy">${icon('copy')}Chép tin</button>
            <button type="button" class="ws-btn" data-ws="report-zalo" ${zaloPhone(s.parentPhone) ? '' : 'disabled title="Chưa có số điện thoại phụ huynh"'}>Chép và mở Zalo</button>
            <button type="button" class="ws-btn" data-ws="report-next" data-id="${esc(list[(i + 1) % list.length].id)}">Em tiếp theo</button>
          </div>
        </div>
      </section>`;
  }

  function careView(data, inClass) {
    const list = studentsNeedingCare(data).filter(x => inClass(x.s));
    return `<section class="ws-card">
      <div class="ws-card-head">
        <h3>${list.length ? `${list.length} em nên hỏi thăm` : 'Không có em nào vắng nhiều'}</h3>
      </div>
      <p class="ws-hint">Điểm chuyên cần tính trên 8 buổi gần nhất: vắng trừ 12, có phép trừ 4, vắng liền từ 2 buổi trừ thêm 6 mỗi buổi. Danh sách gồm các em dưới 80 điểm hoặc vắng liền 2 buổi.</p>
      ${
        list.length
          ? `<ul class="ws-people ws-people-lg">${list
              .map(x => personRow(x.s, x.care, `<span class="ws-row ws-row-actions"><button type="button" class="ws-btn ws-btn-sm" data-ws="care-zalo" data-id="${esc(x.s.id)}" ${zaloPhone(x.s.parentPhone) ? '' : 'disabled title="Chưa có số điện thoại phụ huynh"'}>Hỏi thăm qua Zalo</button><button type="button" class="ws-btn ws-btn-sm" data-ws="report" data-id="${esc(x.s.id)}">Báo cáo</button></span>`))
              .join('')}</ul>`
          : ''
      }
    </section>`;
  }

  // ------------------------------------------------------------------ Hồ sơ học sinh
  window.renderStudentCareStrip = function (s) {
    const box = $('stu-detail-care');
    if (!box) return;
    const care = careOf(s, snapshot());
    const marks = { 1: ['is-green', 'Có mặt'], 2: ['is-red', 'Vắng'], 3: ['is-amber', 'Có phép'] };
    const past = care?.past.slice(-12) || [];
    box.innerHTML = `
      <div class="ws-strip">
        <div>
          <strong>Chuyên cần</strong>
          ${
            past.length
              ? `<span class="ws-marks">${past.map(p => `<span class="${marks[p.state][0]} ${p.isAuto ? 'is-auto' : ''}" title="${marks[p.state][1]} ${dm(p.dateKey)}${p.isAuto ? ' (tự tính)' : ''}">${dm(p.dateKey)}</span>`).join('')}</span>`
              : '<span>Đợt này chưa có buổi nào được điểm danh.</span>'
          }
          ${care && past.length ? `<span class="ws-score ${scoreClass(care.score)}" title="Điểm chuyên cần trên 100">${care.score}</span>` : ''}
        </div>
        <div class="ws-row">
          <button type="button" class="ws-btn ws-btn-sm" data-ws="report" data-id="${esc(s.id)}">${icon('message-circle')}Báo cáo phụ huynh</button>
          ${s.status !== PAID && s.status !== PENDING && outstandingFee(s) > 0 ? `<button type="button" class="ws-btn ws-btn-sm" data-ws="fee-copy" data-id="${esc(s.id)}">${icon('copy')}Chép tin nhắc phí</button>` : ''}
          <button type="button" class="ws-btn ws-btn-sm" data-ws="class" data-cls="${esc(s.className)}" data-id="${esc(s.id)}">${icon('school')}Mở lớp</button>
          <button type="button" class="ws-btn ws-btn-sm" data-ws="student-tx" data-id="${esc(s.id)}">${icon('wallet')}Giao dịch</button>
          <button type="button" class="ws-btn ws-btn-sm" data-ws="bc-student-debt" data-id="${esc(s.id)}">${icon('file-text')}Bảng kê học phí</button>
        </div>
      </div>`;
  };

  // ------------------------------------------------------------------ Tìm nhanh
  const COMMANDS = [
    ['Hôm nay', 'sun', () => switchAdminTab('today'), 'trang chu viec can lam'],
    ['Lịch dạy', 'calendar-days', () => switchAdminTab('calendar'), 'thoi khoa bieu tuan'],
    ['Điểm danh', 'calendar-check-2', () => switchAdminTab('attendance'), 'chuyen can vang'],
    ['Lớp học', 'school', () => switchAdminTab('classbook'), 'so lop'],
    ['Danh sách học sinh', 'users', () => switchAdminTab('students'), 'thong ke'],
    ['Nhắc học phí', 'message-circle', () => openContact('fee'), 'chua dong no'],
    ['Báo cáo học tập', 'file-text', () => openContact('report'), 'phu huynh nhan xet'],
    ['Thu chi và giao dịch', 'wallet', () => switchAdminTab('finance'), 'so quy tien duyet'],
    ['Sổ quỹ', 'book-open', () => ACTIONS.reports({ key: 'cash' }), 'bao cao thu chi thang khoa so'],
    ['Công nợ', 'receipt', () => ACTIONS.reports({ key: 'debt' }), 'bao cao hoc phi con thieu no cu qua han'],
    ['Đối soát', 'list-checks', () => ACTIONS.reports({ key: 'check' }), 'bao cao kiem tra khop so trung phieu'],
    ['Tổng quan', 'chart-pie', () => switchAdminTab('dashboard'), 'bieu do doanh thu'],
    ['Lịch sử đợt', 'archive', () => switchAdminTab('history'), 'dot cu'],
    ['Cài đặt', 'settings', () => switchAdminTab('settings'), 'ngan hang sheet sepay mat khau'],
    ['Thêm học sinh', 'user-plus', () => openStudentModal(), 'moi'],
    ['Thêm phiếu thu', 'arrow-down-left', () => openTransactionModal('Thu'), 'moi ghi'],
    ['Thêm phiếu chi', 'arrow-up-right', () => openTransactionModal('Chi'), 'moi ghi'],
    ['Tạo lớp học', 'plus', () => newClass(), 'moi'],
    ['Tải bản sao lưu', 'download', () => downloadBackup(), 'backup json']
  ];
  let results = [];
  let cursor = 0;
  let searchReturnFocus = null;

  function newClass() {
    switchAdminTab('classbook');
    openClassScheduleModal(true);
  }

  function runSearch(q) {
    const words = plain(q).split(' ').filter(Boolean);
    const hit = text => {
      const t = plain(text);
      return words.every(w => t.includes(w));
    };
    const out = [];
    if (words.length) {
      const digits = q.replace(/\D/g, '');
      (appState.students || [])
        .filter(s => hit(`${s.fullName} ${s.studentCode} ${s.parentName || ''} ${s.className}`) || (digits.length >= 4 && String(s.parentPhone || '').replace(/\D/g, '').includes(digits)))
        .sort((a, b) => Number(plain(b.studentCode) === words[0]) - Number(plain(a.studentCode) === words[0]) || a.fullName.localeCompare(b.fullName, 'vi'))
        .slice(0, 7)
        .forEach(s => out.push({ group: 'Học sinh', icon: 'user', title: s.fullName, sub: `${s.studentCode || ''} ${s.className}`, tag: s.status, run: () => openStudentDetailModal(s.id) }));
      getOrderedClassNamesList()
        .filter(hit)
        .slice(0, 5)
        .forEach(cls => out.push({ group: 'Lớp', icon: 'school', title: cls, sub: `${studentsOf(cls).length} học sinh`, run: () => openClassbookForClass(cls) }));
    }
    COMMANDS.filter(([label, , , keys]) => !words.length || hit(`${label} ${keys}`))
      .slice(0, words.length ? 5 : 12)
      .forEach(([label, ic, run]) => out.push({ group: 'Chức năng', icon: ic, title: label, sub: '', run }));
    if (words.length) {
      (appState.transactions || [])
        .filter(t => t && hit(`${t.id} ${t.description} ${t.studentCode || ''} ${t.studentName || ''} ${t.amount}`))
        .slice(0, 5)
        .forEach(t => out.push({ group: 'Giao dịch', icon: t.type === 'Chi' ? 'arrow-up-right' : 'arrow-down-left', title: t.description || t.category, sub: String(t.date || ''), tag: `${t.type === 'Chi' ? '-' : '+'}${formatCurrency(t.amount)}`, run: () => openTransactionDetailModal(t.id) }));
    }
    return out;
  }

  function renderSearch() {
    const box = $('ws-search-results');
    results = runSearch($('ws-search-input').value);
    cursor = 0;
    let last = '';
    box.innerHTML = results.length
      ? results
          .map((r, i) => {
            const head = r.group !== last ? `<p>${r.group}</p>` : '';
            last = r.group;
            return `${head}<button type="button" role="option" id="ws-opt-${i}" data-ws="result" data-i="${i}">${icon(r.icon)}<span><strong>${esc(r.title)}</strong>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span>${r.tag ? `<em>${esc(r.tag)}</em>` : ''}</button>`;
          })
          .join('')
      : '<p class="ws-empty">Không tìm thấy. Thử gõ tên, mã học sinh hoặc 4 số cuối điện thoại.</p>';
    lucide.createIcons();
    moveCursor(0);
  }

  function moveCursor(step) {
    if (!results.length) return;
    cursor = (cursor + step + results.length) % results.length;
    results.forEach((_, i) => $(`ws-opt-${i}`)?.setAttribute('aria-selected', String(i === cursor)));
    $('ws-search-input').setAttribute('aria-activedescendant', `ws-opt-${cursor}`);
    $(`ws-opt-${cursor}`)?.scrollIntoView({ block: 'nearest' });
  }

  function openSearch() {
    if (currentMode !== 'admin' || !isAdminAuthenticated()) return;
    searchReturnFocus = document.activeElement;
    $('ws-search').classList.remove('hidden');
    $('ws-search-input').value = '';
    renderSearch();
    $('ws-search-input').focus();
  }

  function closeSearch(restoreFocus = true) {
    if ($('ws-search').classList.contains('hidden')) return;
    $('ws-search').classList.add('hidden');
    if (restoreFocus && searchReturnFocus && document.contains(searchReturnFocus)) searchReturnFocus.focus();
  }

  function pickResult(i) {
    const r = results[i];
    if (!r) return;
    closeSearch(false);
    closeDrawer();
    r.run();
  }

  // ------------------------------------------------------------------ Nhật ký thay đổi (chỉ trên máy này)
  function activityKey() {
    return isSandboxDraftMode ? 'tc_activity_log_nhap' : 'tc_activity_log';
  }
  function readActivity() {
    try {
      const list = JSON.parse(localStorage.getItem(activityKey()) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }
  // "Vừa thay đổi" chỉ hiện 3 ngày gần nhất. Dòng cũ chỉ ghi ngày/tháng nên so theo ngày/tháng.
  function isRecentActivity(entry, today) {
    const day = String(entry?.t || '').split(' ')[0];
    return [0, 1, 2].some(n => dm(addDays(today, -n)) === day);
  }
  const baseTrigger = window.triggerAutoSyncIfNeeded;
  window.triggerAutoSyncIfNeeded = function (message) {
    if (message) {
      const now = new Date();
      const entry = {
        t: `${now.getDate()}/${now.getMonth() + 1} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        m: String(message).replace(/^[^\p{L}\d]+/u, '').slice(0, 200)
      };
      try {
        localStorage.setItem(activityKey(), JSON.stringify([entry, ...readActivity()].slice(0, 100)));
      } catch (e) {}
      if (currentAdminTab === 'today' && currentMode === 'admin') window.renderTodayTab();
    }
    return baseTrigger.apply(this, arguments);
  };

  // ------------------------------------------------------------------ Sao lưu và khôi phục
  function downloadBackup() {
    const { adminPassword, sandboxAdminPassword, sepayApiToken, ...settings } = appState.settings || {};
    const payload = {
      app: 'thanh-chi-edu',
      version: 1,
      exportedAt: new Date().toISOString(),
      students: appState.students || [],
      transactions: appState.transactions || [],
      paymentRequests: appState.paymentRequests || [],
      settings
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `sao-luu-lop-hoc-${getTodayDateKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Đã tải bản sao lưu. File có tên và số điện thoại phụ huynh, hãy cất ở nơi riêng tư.', 'success');
  }

  async function restoreBackup(file) {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (e) {
      showToast('Không đọc được file. Hãy chọn file .json tải từ nút “Tải bản sao lưu”.', 'error');
      return;
    }
    const valid = data && data.app === 'thanh-chi-edu' && Array.isArray(data.students) && Array.isArray(data.transactions) && Array.isArray(data.paymentRequests) && data.settings && typeof data.settings === 'object';
    if (!valid) {
      showToast('File này không phải bản sao lưu của web.', 'error');
      return;
    }
    if (Boolean(data.settings.isSandboxData) !== isSandboxDraftMode) {
      showToast(isSandboxDraftMode ? 'Đây là dữ liệu thật, không khôi phục vào bản dùng thử.' : 'Đây là dữ liệu dùng thử, không khôi phục vào dữ liệu thật.', 'error');
      return;
    }
    const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString('vi-VN') : 'không rõ ngày';
    const ok = await appConfirm(
      `Bản sao lưu ngày ${when}: ${data.students.length} học sinh, ${data.transactions.length} giao dịch.\n\nToàn bộ dữ liệu hiện tại (${(appState.students || []).length} học sinh, ${(appState.transactions || []).length} giao dịch) sẽ bị thay thế${isSandboxDraftMode ? '' : ', và Google Sheet cũng được cập nhật theo'}. Có thể bấm “Quay lại” để hoàn tác.`,
      { title: 'Khôi phục dữ liệu', okText: 'Thay thế dữ liệu', icon: 'upload' }
    );
    if (!ok) return;
    const { adminPassword, sandboxAdminPassword, sepayApiToken } = appState.settings || {};
    const kept = Object.fromEntries(Object.entries({ adminPassword, sandboxAdminPassword, sepayApiToken }).filter(([, v]) => v !== undefined));
    appState = {
      ...appState,
      students: data.students,
      transactions: data.transactions,
      paymentRequests: data.paymentRequests,
      settings: { ...data.settings, ...kept }
    };
    selectedClassbookClass = Object.keys(getClassSchedulesMap())[0] || '';
    populateSettingsForm();
    saveStateToLocal();
    triggerAutoSyncIfNeeded(`Đã khôi phục dữ liệu từ bản sao lưu ngày ${when}.`);
  }

  // ------------------------------------------------------------------ Cổng phụ huynh
  // Chưa đăng nhập thì chỉ có phần dữ liệu máy chủ trả cho đúng học sinh được tra (s.study)
  window.renderParentStudyPanel = function (s) {
    const remote = isRemoteParentPortal();
    if (remote && s.limited) {
      return '<dl class="ws-parent-study"><div><dt>Lịch học</dt><dd>Tra cứu bằng số điện thoại phụ huynh để xem lịch học, bài tập và chuyên cần.</dd></div></dl>';
    }
    const stu = remote ? s : (appState.students || []).find(x => x.studentCode && x.studentCode === s.studentCode && x.className === s.className);
    const cfg = remote ? s.study?.schedule : readJson('classSchedulesJson', appState)[s.className];
    if (!stu || !cfg) return '';
    const today = getTodayDateKey();
    const sessions = getScheduledSessionListForConfig(cfg).filter(x => Number(cfg.sessionStates?.[x.dateKey] || 0) !== 3);
    const upcoming = sessions.filter(x => x.dateKey >= today).slice(0, 3);
    // Mã học sinh dễ đoán, nên chỉ hiện ngày vắng khi tra bằng đúng số điện thoại phụ huynh
    const typed = String($('parent-search-input')?.value || '').replace(/\D/g, '');
    const phone = String(s.parentPhone || '').replace(/\D/g, '');
    const byPhone = remote || (typed.length >= 9 && typed === phone);
    const att = remote ? {} : readJson('studentAttendanceJson', appState)[s.className] || {};
    const stateOn = d => Number((remote ? s.study.attendance?.[d] : att[d]?.[stu.id]) || 0);
    const past = sessions.filter(x => x.dateKey <= today).map(x => ({ ...x, v: stateOn(x.dateKey) })).filter(x => x.v > 0);
    const away = past.filter(x => x.v === 2);
    const excused = past.filter(x => x.v === 3);
    const lesson = (remote
      ? Object.entries(s.study.homework || {}).map(([d, homework]) => [d, { homework }])
      : Object.entries(readJson('lessonLogJson', appState)[s.className] || {})
    ).filter(([d, l]) => d <= today && l.homework).sort((a, b) => b[0].localeCompare(a[0]))[0];
    const rows = [];
    if (upcoming.length) {
      rows.push(['Buổi học sắp tới', upcoming.map(x => dayAndDate(x.dateKey)).join(', ') + (cfg.timeStart ? `, lúc ${esc(cfg.timeStart)}` : '')]);
    }
    if (lesson) rows.push(['Bài tập gần nhất', `${esc(lesson[1].homework)} (giao ${dm(lesson[0])})`]);
    if (byPhone && past.length) {
      const list = a => a.map(x => dm(x.dateKey)).join(', ');
      rows.push(['Chuyên cần', `Đi học ${past.length - away.length - excused.length}/${past.length} buổi${away.length ? `, vắng ${list(away)}` : ''}${excused.length ? `, có phép ${list(excused)}` : ''}`]);
    } else if (!byPhone && past.length) {
      rows.push(['Chuyên cần', 'Tra cứu bằng số điện thoại phụ huynh để xem các buổi vắng.']);
    }
    return rows.length ? `<dl class="ws-parent-study">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : '';
  };

  // ------------------------------------------------------------------ Điều hướng
  function openContact(view, cls) {
    contact.view = view || contact.view;
    if (cls !== undefined) contact.cls = cls;
    closeDrawer();
    closeStudentDetailModal();
    switchAdminTab('contact');
  }

  let handlingPop = false;
  window.onWorkspaceTabChange = function (tab, changed) {
    closeDrawer();
    if (!changed || handlingPop) return;
    window.scrollTo({ top: 0 });
    try {
      history.pushState({ wsTab: tab }, '');
    } catch (e) {}
  };
  window.addEventListener('popstate', e => {
    if (currentMode !== 'admin' || !isAdminAuthenticated()) return;
    closeSearch(false);
    closeDrawer();
    handlingPop = true;
    try {
      switchAdminTab(e.state?.wsTab || 'today');
    } finally {
      handlingPop = false;
    }
  });

  const RAIL_KEY = 'tc_sidebar_rail';
  function applyRail() {
    const saved = localStorage.getItem(RAIL_KEY);
    const rail = saved === null ? window.innerWidth < 1440 : saved === '1';
    document.body.classList.toggle('ws-rail', rail);
    const label = document.querySelector('.ws-rail-toggle .tc-sidebar-label');
    if (label) label.textContent = rail ? 'Mở rộng' : 'Thu gọn';
  }

  function toggleAddMenu(open) {
    const menu = $('ws-add-menu');
    const next = open === undefined ? menu.classList.contains('hidden') : open;
    menu.classList.toggle('hidden', !next);
    $('ws-add-btn').setAttribute('aria-expanded', String(next));
    if (next) menu.querySelector('button')?.focus();
  }

  const findStudent = id => (appState.students || []).find(s => s.id === id);

  const ACTIONS = {
    search: openSearch,
    'add-menu': () => toggleAddMenu(),
    'new-student': () => openStudentModal(),
    'new-income': () => openTransactionModal('Thu'),
    'new-expense': () => openTransactionModal('Chi'),
    'new-class': newClass,
    'group-qr': () => openGeneralGroupQrModal(),
    'toggle-rail': () => {
      localStorage.setItem(RAIL_KEY, document.body.classList.contains('ws-rail') ? '0' : '1');
      applyRail();
      if (typeof scheduleStickyHeaderSync === 'function') setTimeout(() => scheduleStickyHeaderSync(true), 120);
    },
    tab: d => switchAdminTab(d.tab),
    contact: d => openContact(d.view, d.cls),
    session: d => openSessionDrawer(d.cls, d.date),
    'close-drawer': closeDrawer,
    class: d => {
      closeDrawer();
      openClassbookForClass(d.cls, d.id || '');
    },
    attendance: d => {
      closeDrawer();
      selectedClassbookClass = d.cls;
      selectedAttendanceGradeFilter = 'ALL';
      switchAdminTab('attendance');
    },
    'class-form': d => {
      selectedClassbookClass = d.cls;
      openClassScheduleModal(false);
    },
    rollover: d => {
      openClassbookForClass(d.cls);
      openRolloverBatchModal();
    },
    student: d => {
      closeDrawer();
      openStudentDetailModal(d.id);
    },
    'student-tx': d => {
      const s = findStudent(d.id);
      if (!s) return;
      closeStudentDetailModal();
      switchAdminTab('finance');
      const input = $('filter-trans-search');
      if (input) input.value = s.studentCode || s.fullName;
      renderAdminTransactions();
    },
    week: d => {
      weekStart = Number(d.step) ? addDays(weekStart, Number(d.step)) : mondayOf(getTodayDateKey());
      window.renderCalendarTab();
      lucide.createIcons();
    },
    'copy-week': () => {
      const text = weekText();
      if (text) copyText(text, 'Đã chép lịch tuần. Dán vào nhóm lớp để gửi.');
      else showToast('Tuần này không có buổi học nào để chép.', 'warning');
    },
    mark: d => markStudent(d.id, Number(d.val)),
    'all-present': () => {
      toggleWholeSessionAttendance(openSession.cls, openSession.dateKey);
      renderRoll();
    },
    'toggle-off': toggleSessionOff,
    'copy-lesson': () => {
      const text = lessonMessage();
      if (text) copyText(text, 'Đã chép tin buổi học. Dán vào nhóm lớp để gửi.');
      else showToast('Nhập bài đã dạy hoặc bài tập trước khi chép tin.', 'warning');
    },
    'absent-msg': d => {
      const s = findStudent(d.id);
      if (!s) return;
      const msg = `Chào anh/chị, ${dayAndDate(openSession.dateKey).toLowerCase()} em ${s.fullName} vắng buổi học lớp ${s.className}. Anh/chị cho lớp biết lý do để lớp gửi bài và sắp xếp học bù cho em nhé.`;
      if (zaloPhone(s.parentPhone)) openZalo(s, msg, 'Đã chép tin. Dán vào khung chat Zalo vừa mở.');
      else copyText(msg, 'Đã chép tin. Học sinh này chưa có số điện thoại phụ huynh nên không mở được Zalo.');
    },
    'fee-copy': async d => {
      const s = findStudent(d.id);
      if (s && (await copyText(feeMessage(s, getClassSchedulesMap()), `Đã chép tin nhắc học phí của ${s.fullName}.`))) setReminded(s, true);
    },
    'fee-zalo': async d => {
      const s = findStudent(d.id);
      if (s && (await openZalo(s, feeMessage(s, getClassSchedulesMap()), 'Đã chép tin. Dán vào khung chat Zalo vừa mở.'))) setReminded(s, true);
    },
    'fee-qr': d => openPaymentModal(d.id),
    unremind: d => {
      const s = findStudent(d.id);
      if (s) setReminded(s, false);
    },
    'reset-template': () => {
      $('ws-fee-template').value = DEFAULT_FEE_TEMPLATE;
      showToast('Đã điền lại mẫu gốc. Bấm “Lưu mẫu tin” để dùng.', 'info');
    },
    report: d => {
      const s = findStudent(d.id);
      if (!s) return;
      contact.studentId = s.id;
      openContact('report', contact.cls === s.className ? undefined : 'ALL');
    },
    phrase: d => {
      const cur = String(contact.comments[contact.studentId] || '').trim();
      const phrase = COMMENT_PHRASES[Number(d.i)];
      contact.comments[contact.studentId] = cur.includes(phrase) ? cur.replace(phrase, '').replace(/\s+/g, ' ').trim() : `${cur} ${phrase}`.trim();
      window.renderContactTab();
    },
    'report-copy': () => copyText($('ws-report-text').textContent, 'Đã chép báo cáo.'),
    'report-zalo': () => {
      const s = findStudent(contact.studentId);
      if (s) openZalo(s, $('ws-report-text').textContent, 'Đã chép báo cáo. Dán vào khung chat Zalo vừa mở.');
    },
    'report-next': d => {
      contact.studentId = d.id;
      window.renderContactTab();
    },
    'care-zalo': d => {
      const s = findStudent(d.id);
      const care = s && careOf(s, snapshot());
      if (!care) return;
      openZalo(s, `Chào anh/chị, gần đây em ${s.fullName} (lớp ${s.className}) ${care.reasons.join(', ')}. Anh/chị cho lớp hỏi em có gặp khó khăn gì không, để lớp hỗ trợ và sắp xếp học bù cho em.`, 'Đã chép tin hỏi thăm. Dán vào khung chat Zalo vừa mở.');
    },
    result: d => pickResult(Number(d.i)),
    backup: downloadBackup,
    restore: () => $('ws-restore-file').click()
  };

  // Bắt ở pha capture vì các hộp thoại cũ chặn sự kiện click nổi lên document
  document.addEventListener('click', e => {
    const target = e.target.closest?.('[data-ws]');
    if (!e.target.closest?.('.ws-add')) toggleAddMenu(false);
    if (e.target.id === 'ws-drawer') closeDrawer();
    if (e.target.id === 'ws-search') closeSearch();
    if (!target || target.disabled) return;
    const act = ACTIONS[target.dataset.ws];
    if (!act) return;
    if (target.closest('#ws-add-menu')) toggleAddMenu(false);
    act(target.dataset);
  }, true);

  document.addEventListener('change', e => {
    const kind = e.target.dataset?.wsChange;
    if (kind === 'cal-class') {
      calendarClass = e.target.value;
      window.renderCalendarTab();
      lucide.createIcons();
    } else if (kind === 'contact-class') {
      contact.cls = e.target.value;
      window.renderContactTab();
    } else if (kind === 'report-student') {
      contact.studentId = e.target.value;
      window.renderContactTab();
    } else if (kind === 'report-fee') {
      contact.withFee = e.target.checked;
      window.renderContactTab();
    } else if (e.target.id === 'ws-restore-file') {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) restoreBackup(file);
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'ws-search-input') renderSearch();
    if (e.target.id === 'ws-report-comment') {
      contact.comments[contact.studentId] = e.target.value;
      const s = findStudent(contact.studentId);
      if (s) $('ws-report-text').textContent = reportMessage(s, snapshot());
    }
  });

  document.addEventListener('submit', e => {
    const save = { 'ws-lesson-form': saveLesson, 'ws-time-form': saveTime }[e.target.id];
    if (save) {
      e.preventDefault();
      save();
    } else if (e.target.id === 'ws-template-form') {
      e.preventDefault();
      const text = $('ws-fee-template').value.trim();
      appState.settings.feeReminderTemplate = text === DEFAULT_FEE_TEMPLATE ? '' : text;
      saveStateToLocal();
      triggerAutoSyncIfNeeded('Đã lưu mẫu tin nhắc học phí.');
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (currentMode === 'admin' && isAdminAuthenticated()) {
        e.preventDefault();
        openSearch();
      }
      return;
    }
    if (!$('ws-search').classList.contains('hidden')) {
      if (e.key === 'ArrowDown') moveCursor(1);
      else if (e.key === 'ArrowUp') moveCursor(-1);
      else if (e.key === 'Enter') pickResult(cursor);
      else if (e.key === 'Escape') closeSearch();
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      toggleAddMenu(false);
      closeDrawer();
    }
    // Giữ phím Tab ở trong khung buổi học khi khung đang mở
    if (e.key === 'Tab' && !$('ws-drawer').classList.contains('hidden')) {
      const items = [...$('ws-drawer-panel').querySelectorAll('button:not([disabled]), input, textarea')];
      const first = items[0];
      const lastItem = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // Số em chưa đóng học phí trên menu Phụ huynh, cập nhật mỗi lần dữ liệu đổi
  const baseRefresh = window.refreshAllViews;
  window.refreshAllViews = function () {
    const out = baseRefresh.apply(this, arguments);
    if (openSession) renderRoll();
    const badge = $('sidebar-contact-badge');
    if (badge && currentMode === 'admin' && isAdminAuthenticated()) {
      const n = unpaidStudents().length;
      badge.textContent = n;
      badge.classList.toggle('hidden', !n);
    }
    return out;
  };

  // Dùng chung cho bao-cao.js
  window.WS = { $, esc, icon, dm, addDays, daysBetween, readJson, copyText, openZalo, zaloPhone, ACTIONS };

  applyRail();
  window.addEventListener('resize', () => {
    if (localStorage.getItem(RAIL_KEY) === null) applyRail();
  });
})();
