/**
 * Báo cáo: Sổ quỹ, Công nợ, Đối soát. Kèm phiếu thu in được, khóa sổ, xuất Excel
 * và cách đóng/mở chung cho mọi hộp thoại. Nạp sau workspace.js.
 *
 * Dữ liệu thêm vào appState.settings:
 *   bookLockJson  { until: 'YYYY-MM-DD' }  phiếu từ ngày này trở về trước không sửa, xóa được
 */
(function () {
  'use strict';

  const { $, esc, icon, dm, addDays, daysBetween, readJson, copyText, openZalo, zaloPhone, ACTIONS } = window.WS;
  const PAID = 'Đã hoàn thành';
  const PENDING = 'Chờ duyệt';
  const money = v => formatCurrency(v);
  const dmy = key => (key ? key.split('-').reverse().join('/') : '');
  const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);

  // ------------------------------------------------------------------ Dữ liệu
  function dayOf(item) {
    const raw = String(item?.date || '');
    const iso = raw.match(/^\d{4}-\d{2}-\d{2}/);
    if (iso) return iso[0];
    const vn = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    return vn ? `${vn[3]}-${vn[2].padStart(2, '0')}-${vn[1].padStart(2, '0')}` : '';
  }
  const amountOf = t => normalizeStoredVnd(t.amount) || 0;
  const isIncome = t => t.type !== 'Chi';

  /** Các phiếu được tính vào sổ, cũ trước mới sau. */
  function bookEntries() {
    return (appState.transactions || [])
      .filter(t => t && isCountedInMainFinance(t))
      .map(t => ({ t, day: dayOf(t), amount: amountOf(t), income: isIncome(t) }))
      .sort((a, b) => a.day.localeCompare(b.day) || String(a.t.date).localeCompare(String(b.t.date)));
  }

  const codeOf = s => String(s?.studentCode || '').trim().toUpperCase();
  const personKey = s => `${codeOf(s) || s.id}|${normalizePersonName(s.fullName)}`;

  /** Mọi bản ghi học phí: đợt đang học và các đợt đã lưu. */
  function feeRecords() {
    const map = getClassSchedulesMap();
    const out = [];
    (appState.students || []).forEach(s => {
      if (!s) return;
      const cfg = map[s.className] || {};
      out.push({ s, historyId: '', cls: s.className, batch: cfg.batchLabel || '', period: cfg.periodLabel || s.period || '', end: cfg.endDate || '' });
    });
    getClassHistoryList().forEach(h =>
      (h.studentsSnapshot || []).forEach(s => {
        if (s) out.push({ s, historyId: h.id, cls: h.className, batch: h.batchLabel || '', period: h.periodLabel || '', end: h.endDate || String(h.archivedAt || '').slice(0, 10) });
      })
    );
    return out;
  }

  const BUCKETS = [
    ['now', 'Trong đợt'],
    ['d30', 'Quá 1 đến 30 ngày'],
    ['d60', 'Quá 31 đến 60 ngày'],
    ['old', 'Quá trên 60 ngày']
  ];
  const bucketOf = late => (late <= 0 ? 'now' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : 'old');

  /** Học phí còn thiếu, gộp theo từng học sinh. Hạn đóng tính là ngày cuối đợt. */
  function debtors() {
    const today = getTodayDateKey();
    const people = new Map();
    feeRecords().forEach(r => {
      if (r.s.status === PAID || (!r.historyId && r.s.status === PENDING)) return;
      const amount = outstandingFee(r.s);
      if (!(amount > 0)) return;
      const key = personKey(r.s);
      if (!people.has(key)) people.set(key, { key, s: r.s, items: [], total: 0, late: 0 });
      const p = people.get(key);
      if (!r.historyId) p.s = r.s;
      const late = r.end ? Math.max(0, daysBetween(r.end, today)) : 0;
      p.items.push({ ...r, amount, fee: normalizeStoredVnd(r.s.tuitionFee), late });
      p.total += amount;
      p.late = Math.max(p.late, late);
    });
    people.forEach(p => {
      p.current = (appState.students || []).find(s => s && personKey(s) === p.key) || null;
      if (p.current) p.s = p.current;
      p.items.sort((a, b) => b.late - a.late);
    });
    return [...people.values()].sort((a, b) => b.late - a.late || b.total - a.total);
  }

  /** So trạng thái đóng học phí với các phiếu thu thật có trong sổ. */
  function reconcile() {
    const receipts = new Map();
    const unassigned = [];
    const slot = (historyId, s) => `${historyId}|${codeOf(s) || s.id || s.studentRecordId || ''}`;
    bookEntries().forEach(({ t, day, amount, income }) => {
      if (!income) return;
      paymentSlices(t).forEach(p => {
        const s = p.matchedStu || p.histMatchedStu || { id: t.studentRecordId, studentCode: p.studentCode || t.studentCode };
        if (!codeOf(s) && !s.id) {
          if (/học phí/i.test(t.category || '')) unassigned.push({ t, day, amount });
          return;
        }
        const key = slot(p.historyId || '', s);
        if (!receipts.has(key)) receipts.set(key, []);
        receipts.get(key).push({ t, day, amount: p === undefined ? amount : normalizeStoredVnd(p.amount) || 0 });
      });
    });

    const missing = [];
    const over = [];
    const twice = [];
    feeRecords().forEach(r => {
      const fee = normalizeStoredVnd(r.s.tuitionFee);
      const list = receipts.get(slot(r.historyId, r.s)) || [];
      const got = sum(list, x => x.amount);
      if (r.s.status === PAID && fee > 0 && got < fee) missing.push({ ...r, fee, got });
      if (fee > 0 && got > fee) over.push({ ...r, fee, got, list });
      const seen = new Map();
      list.forEach(x => {
        const k = `${x.day}|${x.amount}`;
        if (seen.has(k)) twice.push({ ...r, a: seen.get(k), b: x });
        else seen.set(k, x);
      });
    });
    const pending = (appState.paymentRequests || []).filter(q => q && q.status === PENDING);
    return { pending, unassigned: unassigned.reverse(), missing, over, twice };
  }

  // ------------------------------------------------------------------ Khóa sổ
  const lockedUntil = () => {
    const day = String(readJson('bookLockJson').until || '');
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
  };
  const isLockedDay = day => Boolean(day && lockedUntil() && day <= lockedUntil());
  const txById = id => (appState.transactions || []).find(t => t && t.id === String(id || '').trim());
  const isLockedTx = id => isLockedDay(dayOf(txById(id)));

  async function setLock(until) {
    const old = lockedUntil();
    let message;
    if (until) {
      const waiting = (appState.paymentRequests || []).filter(q => q && q.status === PENDING && String(q.submittedAt || '').slice(0, 10) <= until).length;
      const loose = reconcile().unassigned.filter(x => x.day <= until).length;
      const notes = [];
      if (waiting) notes.push(`${waiting} khoản chuyển tiền đến ngày này chưa duyệt`);
      if (loose) notes.push(`${loose} khoản học phí chưa gắn học sinh`);
      message = `Phiếu thu, chi từ ngày ${dmy(until)} trở về trước sẽ không sửa, xóa hay thêm mới được. Vẫn gắn học sinh vào phiếu được. Có thể mở khóa bất cứ lúc nào.${notes.length ? `\n\nCòn ${notes.join(' và ')}.` : ''}`;
    } else {
      message = `Phiếu thu, chi từ ngày ${dmy(old)} trở về trước sẽ sửa và xóa được trở lại.`;
    }
    const ok = await appConfirm(message, { title: until ? `Khóa sổ đến ${dmy(until)}` : 'Mở khóa sổ', okText: until ? 'Khóa sổ' : 'Mở khóa', tone: 'blue' });
    if (!ok) return;
    appState.settings.bookLockJson = JSON.stringify(until ? { until } : {});
    saveStateToLocal();
    window.renderReportsTab();
    triggerAutoSyncIfNeeded(until ? `Đã khóa sổ đến ngày ${dmy(until)}.` : 'Đã mở khóa sổ.');
  }

  /** Chặn một hàm sửa sổ khi nó đụng tới phiếu đã khóa. */
  function guard(name, touchesLocked) {
    const base = window[name];
    if (typeof base !== 'function') return;
    window[name] = function (...args) {
      if (lockedUntil() && touchesLocked(...args)) {
        args[0]?.preventDefault?.();
        showToast(`Sổ đã khóa đến ngày ${dmy(lockedUntil())}, không sửa được phiếu trong thời gian này.`, 'warning', {
          durationMs: 9000,
          actionLabel: 'Xem khóa sổ',
          onAction: () => openReport('cash')
        });
        return undefined;
      }
      return base.apply(this, args);
    };
  }
  const selectionLocked = () => [...selectedFinanceItemIds].some(isLockedTx);
  guard('saveTransactionForm', () => {
    const id = String($('trans-form-id')?.value || '').trim();
    if (id.startsWith('REQ::')) return false;
    return isLockedTx(id) || isLockedDay($('trans-form-date')?.value);
  });
  // Phiếu đã tách: chỉ chia lại theo đợt, không đổi số tiền trong sổ nên vẫn cho mở
  guard('editTransactionRecord', id => isLockedTx(id) && !txById(id).batchParts);
  guard('deleteTransactionRecord', isLockedTx);
  guard('toggleTransactionExcludedFromSystem', isLockedTx);
  guard('saveTransactionTagFromDetailModal', isLockedTx);
  guard('toggleDraftTransactionMainAccount', isLockedTx);
  guard('openBulkEditTransactionsModal', selectionLocked);
  guard('saveBulkEditTransactionsForm', () => selectionLocked() || isLockedDay($('bulk-trans-date')?.value));
  guard('handleBulkDeleteTransactions', selectionLocked);
  guard('handleBulkToggleExcludeTransactions', selectionLocked);

  // ------------------------------------------------------------------ Số tiền bằng chữ
  const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
  function readTriple(n, full) {
    const [h, t, u] = [Math.floor(n / 100), Math.floor(n / 10) % 10, n % 10];
    const out = [];
    if (full || h) out.push(DIGITS[h], 'trăm');
    if (t === 1) out.push('mười');
    else if (t > 1) out.push(DIGITS[t], 'mươi');
    else if (u && (full || h)) out.push('lẻ');
    if (u === 1 && t > 1) out.push('mốt');
    else if (u === 5 && t) out.push('lăm');
    else if (u) out.push(DIGITS[u]);
    return out.join(' ');
  }
  function moneyInWords(value) {
    let n = Math.round(Math.abs(Number(value) || 0));
    if (!n) return 'Không đồng';
    const groups = [];
    for (; n; n = Math.floor(n / 1000)) groups.push(n % 1000);
    const units = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ'];
    const words = groups
      .map((g, i) => (g ? `${readTriple(g, i < groups.length - 1)} ${units[i]}`.trim() : ''))
      .reverse()
      .filter(Boolean)
      .join(' ');
    return `${words[0].toUpperCase()}${words.slice(1)} đồng`;
  }

  // ------------------------------------------------------------------ Tờ phiếu (một ảnh dùng để xem, in, gửi Zalo)
  const PAPER_W = 760;
  function drawPaper(spec) {
    const scale = 2;
    const pad = 44;
    const inner = PAPER_W - pad * 2;
    const font = (size, weight = 400) => `${weight} ${size}px "Be Vietnam Pro", Inter, Arial, sans-serif`;
    const canvas = document.createElement('canvas');
    let ctx = canvas.getContext('2d');
    const wrap = (text, width) => {
      const lines = [];
      String(text).split('\n').forEach(part => {
        let line = '';
        part.split(/\s+/).forEach(word => {
          const next = line ? `${line} ${word}` : word;
          if (line && ctx.measureText(next).width > width) {
            lines.push(line);
            line = word;
          } else line = next;
        });
        lines.push(line);
      });
      return lines;
    };
    const paint = () => {
      let y = pad;
      const text = (str, x, size, { weight = 400, color = '#1b1d29', align = 'left', width = inner, gap = 1.5 } = {}) => {
        ctx.font = font(size, weight);
        ctx.fillStyle = color;
        ctx.textAlign = align;
        const lines = wrap(str, width);
        lines.forEach((l, i) => ctx.fillText(l, x, y + size + i * size * gap));
        return lines.length * size * gap;
      };
      const rule = () => {
        ctx.fillStyle = '#cfd3de';
        ctx.fillRect(pad, y, inner, 1);
      };
      y += text(spec.center, pad, 15, { weight: 600 });
      if (spec.phone) y += text(`Điện thoại: ${spec.phone}`, pad, 13, { color: '#5b6072' });
      y += 22;
      y += text(spec.title, PAPER_W / 2, 26, { weight: 700, align: 'center' });
      y += text(spec.sub, PAPER_W / 2, 14, { color: '#5b6072', align: 'center' });
      y += 20;
      spec.fields.filter(([, v]) => v).forEach(([k, v]) => {
        text(k, pad, 15, { color: '#5b6072' });
        y += text(v, pad + 170, 15, { weight: 600, width: inner - 170 }) + 5;
      });
      if (spec.rows) {
        y += 12;
        rule();
        spec.rows.forEach(([a, b]) => {
          y += 9;
          text(b, PAPER_W - pad, 15, { weight: 600, align: 'right', width: 200 });
          y += text(a, pad, 15, { width: inner - 190 }) + 5;
          rule();
        });
      }
      y += 16;
      text(spec.totalLabel, pad, 16, { weight: 600 });
      y += text(money(spec.total), PAPER_W - pad, 24, { weight: 700, align: 'right' });
      y += text(`Bằng chữ: ${moneyInWords(spec.total)}.`, pad, 14, { color: '#5b6072' }) + 6;
      if (spec.note) y += text(spec.note, pad, 14) + 4;
      if (spec.signs) {
        y += 22;
        spec.signs.forEach((label, i) => text(label, pad + (inner * (i + 0.5)) / spec.signs.length, 14, { weight: 600, align: 'center', width: 260 }));
        y += 110;
      }
      return y + pad * 0.6;
    };
    // Lượt đầu đo chiều cao, lượt sau vẽ thật
    const height = Math.ceil(paint());
    canvas.width = PAPER_W * scale;
    canvas.height = height * scale;
    ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, PAPER_W, height);
    paint();
    return canvas;
  }

  let paper = null;
  async function showPaper(spec) {
    try {
      await Promise.all(['400', '600', '700'].map(w => document.fonts.load(`${w} 16px "Be Vietnam Pro"`, 'Phiếu')));
    } catch (e) {}
    const s = appState.settings || {};
    const canvas = drawPaper({ center: s.centerName || 'Lớp học', phone: s.teacherPhone || '', ...spec });
    paper = { canvas, name: spec.file };
    $('bc-paper-title').textContent = spec.heading;
    $('bc-paper-img').src = canvas.toDataURL('image/png');
    $('bc-paper-img').alt = [spec.title, spec.sub, ...spec.fields.filter(f => f[1]).map(f => f.join(': ')), ...(spec.rows || []).map(r => r.join(': ')), `${spec.totalLabel}: ${money(spec.total)}`].join('. ');
    $('bc-paper-modal').classList.remove('hidden');
  }

  function showReceipt(id) {
    const t = txById(id);
    if (!t) return;
    const income = isIncome(t);
    const slices = income ? paymentSlices(t) : [];
    const first = slices[0] || {};
    const who = [first.studentName || t.studentName, first.studentCode || t.studentCode].filter(Boolean).join(', ');
    const label = p => [p.batchLabel, p.periodLabel].filter(Boolean).join(', ');
    showPaper({
      heading: income ? 'Phiếu thu' : 'Phiếu chi',
      title: income ? 'PHIẾU THU' : 'PHIẾU CHI',
      sub: `Số ${formatCompactTxId(t.id).replace(/^#/, '')}, ngày ${dmy(dayOf(t))}`,
      file: `${income ? 'phieu-thu' : 'phieu-chi'}-${dayOf(t)}-${formatCompactTxId(t.id).replace(/[^\w-]/g, '')}`,
      fields: [
        ['Học sinh', income ? who : ''],
        ['Lớp', income ? first.className || t.className : ''],
        ['Khoản', t.category],
        ['Đợt', slices.length === 1 ? label(first) : ''],
        // Nội dung chuyển khoản thô của ngân hàng dài và khó đọc nên không đưa vào phiếu
        ['Nội dung', !income || !who ? String(t.description || '').slice(0, 160) : ''],
        ['Hình thức', /tiền mặt/i.test(t.method || '') ? 'Tiền mặt' : 'Chuyển khoản']
      ],
      rows: slices.length > 1 ? slices.map(p => [label(p), money(p.amount)]) : null,
      totalLabel: income ? 'Đã thu' : 'Đã chi',
      total: amountOf(t),
      signs: income ? ['Người nộp tiền', 'Người thu tiền'] : ['Người nhận tiền', 'Người chi tiền']
    });
  }

  const debtLine = i => `${[i.batch, i.period].filter(Boolean).join(', ')} (lớp ${i.cls})`;

  function showStatement(p) {
    showPaper({
      heading: 'Bảng kê học phí còn thiếu',
      title: 'BẢNG KÊ HỌC PHÍ',
      sub: `Tính đến ngày ${dmy(getTodayDateKey())}`,
      file: `bang-ke-hoc-phi-${codeOf(p.s) || 'hoc-sinh'}`,
      fields: [['Học sinh', [p.s.fullName, codeOf(p.s)].filter(Boolean).join(', ')], ['Lớp', p.s.className]],
      rows: p.items.map(i => [debtLine(i), money(i.amount)]),
      totalLabel: 'Còn phải đóng',
      total: p.total,
      note: `Nội dung chuyển khoản: ${buildTransferMemo(p.s)}`
    });
  }

  function statementMessage(p) {
    const bank = getCurrentActiveBankProfile();
    const memo = buildTransferMemo(p.s);
    return [
      `Chào anh/chị, lớp gửi bảng kê học phí còn thiếu của em ${p.s.fullName}:`,
      '',
      ...p.items.map(i => `- ${debtLine(i)}: ${money(i.amount)}`),
      '',
      `Tổng cộng: ${money(p.total)}`,
      `Nội dung chuyển khoản: ${memo}`,
      `Mã QR: ${buildVietQrUrl(bank.bankBin, bank.bankAccountNo, bank.bankAccountName, p.total, memo)}`,
      '',
      'Nếu anh/chị đã đóng rồi, nhờ anh/chị báo lại để lớp kiểm tra. Cảm ơn anh/chị.'
    ].join('\n');
  }

  function savePaperImage() {
    const a = document.createElement('a');
    a.href = paper.canvas.toDataURL('image/png');
    a.download = `${paper.name}.png`;
    a.click();
  }

  async function copyPaperImage() {
    try {
      const blob = new Promise(done => paper.canvas.toBlob(done, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('Đã chép ảnh phiếu. Dán vào khung chat Zalo để gửi.', 'success');
    } catch (e) {
      savePaperImage();
      showToast('Trình duyệt không cho chép ảnh nên đã tải ảnh phiếu về máy.', 'warning');
    }
  }

  // ------------------------------------------------------------------ Xuất Excel (.xlsx thật, số tiền là số)
  const CRC = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  /** Đóng gói zip không nén, đủ cho định dạng xlsx. */
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const le = (...pairs) => {
      const out = [];
      pairs.forEach(([v, size]) => {
        for (let i = 0; i < size; i++) out.push((v >>> (8 * i)) & 255);
      });
      return new Uint8Array(out);
    };
    files.forEach(([path, body]) => {
      const name = enc.encode(path);
      const data = enc.encode(body);
      const meta = [[20, 2], [0x0800, 2], [0, 2], [0, 2], [0x21, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
      const head = le([0x04034b50, 4], ...meta);
      parts.push(head, name, data);
      central.push(le([0x02014b50, 4], [20, 2], ...meta, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), name);
      offset += head.length + name.length + data.length;
    });
    const size = central.reduce((n, p) => n + p.length, 0);
    return new Blob([...parts, ...central, le([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2])], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }
  const xml = v => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function colName(i) {
    let s = '';
    for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    return s;
  }
  function buildXlsx(sheets) {
    const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const PKG = 'http://schemas.openxmlformats.org/package/2006';
    const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const sheetXml = ({ headers, rows }) => {
      const all = [headers, ...rows];
      const widths = headers.map((_, c) => Math.min(60, Math.max(8, ...all.map(r => String(r[c] ?? '').length + 2))));
      const cell = (v, r, c) => {
        const ref = `${colName(c)}${r + 1}`;
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="2"><v>${v}</v></c>`;
        return v === '' || v == null ? '' : `<c r="${ref}" t="inlineStr"${r ? '' : ' s="1"'}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
      };
      return `${HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols><sheetData>${all.map((r, i) => `<row r="${i + 1}">${r.map((v, c) => cell(v, i, c)).join('')}</row>`).join('')}</sheetData></worksheet>`;
    };
    return zip([
      ['[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `${HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf fontId="1" xfId="0" applyFont="1"/><xf numFmtId="3" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)])
    ]);
  }
  function downloadXlsx(name, sheets) {
    const url = URL.createObjectURL(buildXlsx(sheets));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Đã tải file ${name}.xlsx.`, 'success');
  }
  // Mọi nút "Xuất Excel" cũ cùng ra file .xlsx: file .csv mở bằng Excel tiếng Việt bị dồn vào một cột
  window.downloadCsvFile = (filename, headers, rows) => downloadXlsx(filename.replace(/\.csv$/i, ''), [{ name: 'Dữ liệu', headers, rows }]);

  // ------------------------------------------------------------------ Trang Báo cáo
  const view = { tab: 'cash', range: 'month', from: '', to: '', all: {}, cls: 'ALL', bucket: 'ALL' };
  const RANGES = [['month', 'Tháng này'], ['last', 'Tháng trước'], ['quarter', 'Quý này'], ['year', 'Năm nay'], ['all', 'Từ đầu đến nay'], ['custom', 'Chọn ngày']];

  function monthStart(key, shift = 0) {
    const [y, m] = key.split('-').map(Number);
    const d = new Date(y, m - 1 + shift, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  }
  /** Khoảng đang xem và khoảng liền trước để so sánh. */
  function period(entries) {
    const today = getTodayDateKey();
    const m = monthStart(today);
    const q = `${today.slice(0, 5)}${String(Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
    const y = `${today.slice(0, 4)}-01-01`;
    const span = (from, step) => ({ from, to: addDays(monthStart(from, step), -1), pFrom: monthStart(from, -step), pTo: addDays(from, -1) });
    if (view.range === 'month') return { ...span(m, 1), before: 'tháng trước' };
    if (view.range === 'last') return { ...span(monthStart(m, -1), 1), before: 'tháng trước đó' };
    if (view.range === 'quarter') return { ...span(q, 3), before: 'quý trước' };
    if (view.range === 'year') return { ...span(y, 12), before: 'năm trước' };
    const first = entries.find(e => e.day)?.day || today;
    const last = entries.length ? entries[entries.length - 1].day : today;
    if (view.range === 'all') return { from: first, to: last > today ? last : today };
    const [from, to] = [view.from || m, view.to || today].sort();
    return { from, to };
  }

  function cashData() {
    const entries = bookEntries();
    const p = period(entries);
    const net = list => sum(list, e => (e.income ? e.amount : -e.amount));
    const within = (a, b) => entries.filter(e => e.day >= a && e.day <= b);
    const open = net(entries.filter(e => e.day < p.from));
    const list = within(p.from, p.to);
    let run = open;
    list.forEach(e => (e.balance = run += e.income ? e.amount : -e.amount));
    const total = (arr, income) => sum(arr.filter(e => e.income === income), e => e.amount);
    const prev = p.pFrom ? within(p.pFrom, p.pTo) : null;
    return { p, open, list, close: run, income: total(list, true), spend: total(list, false), prev: prev && { income: total(prev, true), spend: total(prev, false) } };
  }

  function groupBy(list, keyOf) {
    const map = new Map();
    list.forEach(e => {
      const k = keyOf(e) || 'Chưa phân loại';
      map.set(k, (map.get(k) || 0) + e.amount);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }
  const methodOf = e => (/tiền mặt/i.test(e.t.method || '') ? 'Tiền mặt' : 'Chuyển khoản');
  const classOf = e => resolveTransactionBatchInfo(e.t, appState).className || e.t.className || 'Chưa gắn lớp';
  const personOf = e => {
    const info = e.income ? resolveTransactionBatchInfo(e.t, appState) : {};
    return { name: info.studentName || e.t.studentName || '', code: info.studentCode || e.t.studentCode || '' };
  };
  const whoOf = e => Object.values(personOf(e)).filter(Boolean).join(', ');

  function groupCard(title, groups, total) {
    if (!groups.length) return '';
    const top = groups[0][1] || 1;
    return `<section class="ws-card"><h3>${title}</h3><ul class="bc-bars">${groups
      .map(([k, v]) => `<li><span>${esc(k)}</span><strong>${money(v)}</strong><span class="ws-meter"><span style="width:${Math.max(1, (v / top) * 100)}%"></span></span><small>${total ? `${Math.round((v / total) * 100)}%` : ''}</small></li>`)
      .join('')}</ul></section>`;
  }

  function change(now, before, label) {
    if (!label || before === undefined) return '';
    if (!before) return `<small>${label} chưa có</small>`;
    const pct = Math.round(((now - before) / before) * 100);
    return `<small>${pct === 0 ? `Bằng ${label}` : `${pct > 0 ? 'Tăng' : 'Giảm'} ${Math.abs(pct)}% so với ${label}`}</small>`;
  }

  function moreButton(key, total, shown) {
    return total > shown ? `<button type="button" class="ws-link bc-more" data-ws="bc-all" data-key="${key}">Xem hết ${total} dòng</button>` : '';
  }

  function cashView() {
    const d = cashData();
    const locked = lockedUntil();
    const rows = [...d.list].reverse();
    const shown = view.all.cash ? rows : rows.slice(0, 40);
    const incomes = d.list.filter(e => e.income);
    const spends = d.list.filter(e => !e.income);
    const suggest = addDays(monthStart(getTodayDateKey()), -1);
    return `
      <div class="ws-toolbar">
        <div class="ws-row">
          <label class="sr-only" for="bc-range">Thời gian</label>
          <select id="bc-range" class="ws-select" data-bc-change="range">${RANGES.map(([k, l]) => `<option value="${k}" ${k === view.range ? 'selected' : ''}>${l}</option>`).join('')}</select>
          ${
            view.range === 'custom'
              ? `<input type="date" class="ws-select" title="Từ ngày" aria-label="Từ ngày" data-bc-change="from" value="${d.p.from}" />
                 <span>đến</span>
                 <input type="date" class="ws-select" title="Đến ngày" aria-label="Đến ngày" data-bc-change="to" value="${d.p.to}" />`
              : `<span class="bc-range-text">${dmy(d.p.from)} đến ${dmy(d.p.to)}</span>`
          }
        </div>
        <button type="button" class="ws-btn" data-ws="bc-cash-excel" ${d.list.length ? '' : 'disabled'}>${icon('download')}Xuất Excel</button>
      </div>
      <dl class="ws-card bc-figures">
        <div><dt>Đầu kỳ</dt><dd>${money(d.open)}</dd></div>
        <div><dt>Thu</dt><dd class="is-green">${money(d.income)}</dd>${change(d.income, d.prev?.income, d.p.before)}</div>
        <div><dt>Chi</dt><dd class="is-red">${money(d.spend)}</dd>${change(d.spend, d.prev?.spend, d.p.before)}</div>
        <div><dt>Cuối kỳ</dt><dd>${money(d.close)}</dd><small>Theo phiếu trong sổ, không phải số dư ngân hàng</small></div>
      </dl>
      <div class="bc-groups">
        ${groupCard('Thu theo lớp', groupBy(incomes, classOf), d.income)}
        ${groupCard('Thu theo hình thức', groupBy(incomes, methodOf), d.income)}
        ${groupCard('Chi theo khoản', groupBy(spends, e => e.t.category), d.spend)}
      </div>
      <section class="ws-card">
        <div class="ws-card-head"><h3>Sổ quỹ</h3><span class="ws-hint">${d.list.length} phiếu</span></div>
        ${
          shown.length
            ? `<div class="bc-scroll"><table class="bc-table">
                <thead><tr><th>Ngày</th><th>Nội dung</th><th class="is-num">Thu</th><th class="is-num">Chi</th><th class="is-num">Còn lại</th></tr></thead>
                <tbody>${shown
                  .map(
                    e => `<tr><td>${dmy(e.day)}</td>
                      <td><button type="button" class="ws-link" data-ws="bc-tx" data-id="${esc(e.t.id)}">${esc(whoOf(e) || e.t.description || e.t.category || 'Xem phiếu')}</button><small>${esc(e.t.category || '')}${isLockedDay(e.day) ? ', đã khóa' : ''}</small></td>
                      <td class="is-num is-green">${e.income ? money(e.amount) : ''}</td><td class="is-num is-red">${e.income ? '' : money(e.amount)}</td><td class="is-num">${money(e.balance)}</td></tr>`
                  )
                  .join('')}</tbody></table></div>${moreButton('cash', rows.length, shown.length)}`
            : '<p class="ws-empty">Không có phiếu nào trong khoảng này. Chọn khoảng khác, hoặc bấm Thêm ở góc trên để ghi phiếu.</p>'
        }
      </section>
      <section class="ws-card bc-lock">
        <div>
          <h3>Khóa sổ</h3>
          <p class="ws-hint">${
            locked
              ? `Đang khóa đến ngày <strong>${dmy(locked)}</strong>. Phiếu từ ngày đó trở về trước không sửa, xóa hay thêm được.`
              : 'Khi đã đối chiếu xong một tháng, khóa lại để không sửa hay xóa nhầm phiếu cũ.'
          }</p>
        </div>
        <div class="ws-row">
          <label for="bc-lock-date">Khóa đến hết ngày</label>
          <input type="date" id="bc-lock-date" class="ws-select" title="Khóa đến hết ngày" value="${locked || suggest}" />
          <button type="button" class="ws-btn" data-ws="bc-lock">${icon('lock')}${locked ? 'Đổi ngày khóa' : 'Khóa sổ'}</button>
          ${locked ? `<button type="button" class="ws-btn" data-ws="bc-unlock">${icon('lock-open')}Mở khóa</button>` : ''}
        </div>
      </section>`;
  }

  function debtView() {
    const everyone = debtors();
    const inClass = i => view.cls === 'ALL' || i.cls === view.cls;
    const inBucket = i => view.bucket === 'ALL' || bucketOf(i.late) === view.bucket;
    const classes = [...new Set(everyone.flatMap(p => p.items.map(i => i.cls)))].sort((a, b) => a.localeCompare(b, 'vi'));
    if (view.cls !== 'ALL' && !classes.includes(view.cls)) view.cls = 'ALL';
    const items = everyone.flatMap(p => p.items).filter(inClass);
    const total = sum(items, i => i.amount);
    const list = everyone.filter(p => p.items.some(i => inClass(i) && inBucket(i)));
    const shown = view.all.debt ? list : list.slice(0, 40);
    const waiting = (appState.students || []).filter(s => s && s.status === PENDING && (view.cls === 'ALL' || s.className === view.cls)).length;
    return `
      <div class="ws-toolbar">
        <div class="ws-row">
          <label class="sr-only" for="bc-class">Lớp</label>
          <select id="bc-class" class="ws-select" data-bc-change="cls"><option value="ALL">Tất cả lớp</option>${classes.map(c => `<option value="${esc(c)}" ${c === view.cls ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          ${waiting ? `<button type="button" class="ws-link" data-ws="tab" data-tab="finance">${waiting} em đang chờ duyệt chuyển khoản, chưa tính vào đây</button>` : ''}
        </div>
        <button type="button" class="ws-btn" data-ws="bc-debt-excel" ${list.length ? '' : 'disabled'}>${icon('download')}Xuất Excel</button>
      </div>
      <div class="ws-card bc-buckets" role="group" aria-label="Lọc theo thời gian quá hạn">
        ${[['ALL', 'Tổng còn thiếu'], ...BUCKETS]
          .map(([k, label]) => {
            const part = k === 'ALL' ? items : items.filter(i => bucketOf(i.late) === k);
            return `<button type="button" data-ws="bc-bucket" data-key="${k}" aria-pressed="${view.bucket === k}"><span>${label}</span><strong>${money(k === 'ALL' ? total : sum(part, i => i.amount))}</strong><small>${part.length} đợt chưa đóng đủ</small></button>`;
          })
          .join('')}
      </div>
      <section class="ws-card">
        <div class="ws-card-head"><h3>${list.length ? `${list.length} học sinh còn thiếu học phí` : 'Không có khoản nào còn thiếu'}</h3></div>
        <p class="ws-hint">Số ngày quá hạn tính từ ngày cuối của đợt.</p>
        ${
          shown.length
            ? `<ul class="ws-people ws-people-lg">${shown
                .map(
                  p => `<li>
                    <button type="button" class="ws-person" ${p.current ? `data-ws="student" data-id="${esc(p.current.id)}"` : `data-ws="bc-statement" data-key="${esc(p.key)}"`}>
                      <strong>${esc(p.s.fullName)}</strong>
                      <small>${esc(codeOf(p.s))} ${esc(p.s.className)}${p.current ? '' : ', đã nghỉ'}</small>
                      ${p.items.map(i => `<small class="bc-debt">${esc([i.batch, i.period].filter(Boolean).join(', ') || 'Đợt này')}${i.cls !== p.s.className ? ` (${esc(i.cls)})` : ''}: ${money(i.amount)}${i.late ? `, <em class="${i.late > 30 ? 'is-red' : 'is-amber'}">quá ${i.late} ngày</em>` : ''}</small>`).join('')}
                    </button>
                    <strong class="ws-money">${money(p.total)}</strong>
                    <span class="ws-row ws-row-actions">
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="bc-statement" data-key="${esc(p.key)}">Bảng kê</button>
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="bc-debt-copy" data-key="${esc(p.key)}">${icon('copy')}Chép tin</button>
                      <button type="button" class="ws-btn ws-btn-sm" data-ws="bc-debt-zalo" data-key="${esc(p.key)}" ${zaloPhone(p.s.parentPhone) ? '' : 'disabled title="Chưa có số điện thoại phụ huynh"'}>Zalo</button>
                    </span>
                  </li>`
                )
                .join('')}</ul>${moreButton('debt', list.length, shown.length)}`
            : '<p class="ws-empty">Các đợt trong mục đang chọn đều đã đóng đủ.</p>'
        }
      </section>`;
  }

  function checkCard(key, title, hint, list, row) {
    const shown = view.all[key] ? list : list.slice(0, 6);
    return `<section class="ws-card bc-check">
      <div class="ws-card-head"><h3><span class="ws-dot ${list.length ? 'is-amber' : 'is-ok'}"></span>${title}</h3><strong>${list.length || 'Khớp'}</strong></div>
      ${list.length ? `<p class="ws-hint">${hint}</p><ul>${shown.map(x => `<li>${row(x)}</li>`).join('')}</ul>${moreButton(key, list.length, shown.length)}` : ''}
    </section>`;
  }
  const line = (attrs, title, sub, value) => `<button type="button" ${attrs}><span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span><em>${value}</em>${icon('chevron-right')}</button>`;
  // Đợt cũ thì mở Lịch sử, đợt đang học thì mở hồ sơ học sinh
  const recordAttrs = r => (r.historyId ? `data-ws="bc-history" data-cls="${esc(r.cls)}"` : `data-ws="student" data-id="${esc(r.s.id)}"`);
  const recordSub = r => `${codeOf(r.s)} ${r.cls}, ${[r.batch, r.period].filter(Boolean).join(', ')}`;

  function checkView() {
    const c = reconcile();
    return `<div class="bc-checks">
      ${checkCard('pending', 'Chuyển khoản chờ duyệt', 'Tiền đã báo về nhưng chưa ghi vào sổ.', c.pending, q => line('data-ws="tab" data-tab="finance"', q.studentName || 'Chưa rõ học sinh', dmy(dayOf({ date: q.submittedAt })), money(normalizeStoredVnd(q.amount))))}
      ${checkCard('unassigned', 'Học phí chưa gắn học sinh', 'Mở phiếu để chọn đúng học sinh, nếu không em đó vẫn bị tính là chưa đóng.', c.unassigned, x => line(`data-ws="bc-tx" data-id="${esc(x.t.id)}"`, x.t.description || x.t.category, dmy(x.day), money(x.amount)))}
      ${checkCard('missing', 'Đã đánh dấu đóng nhưng sổ thiếu phiếu thu', 'Trạng thái là đã đóng, nhưng phiếu thu trong sổ chưa đủ số tiền. Thường do thu tiền mặt mà chưa ghi phiếu.', c.missing, r => line(recordAttrs(r), r.s.fullName, recordSub(r), `${money(r.got)} / ${money(r.fee)}`))}
      ${checkCard('over', 'Thu nhiều hơn học phí', 'Có thể phụ huynh đóng trước cho đợt sau, hoặc phiếu gắn nhầm đợt.', c.over, r => line(`data-ws="bc-tx" data-id="${esc(r.list[r.list.length - 1].t.id)}"`, r.s.fullName, recordSub(r), `Dư ${money(r.got - r.fee)}`))}
      ${checkCard('twice', 'Nghi ghi trùng phiếu', 'Cùng học sinh, cùng đợt, cùng ngày và cùng số tiền.', c.twice, r => line(`data-ws="bc-tx" data-id="${esc(r.b.t.id)}"`, r.s.fullName, `${recordSub(r)}, ${dmy(r.b.day)}`, money(r.b.amount)))}
    </div>`;
  }

  window.renderReportsTab = function () {
    const el = $('admin-tab-reports');
    if (!el) return;
    const c = reconcile();
    const issues = c.pending.length + c.unassigned.length + c.over.length + c.twice.length;
    const tab = (key, label, n) => `<button type="button" role="tab" aria-selected="${view.tab === key}" data-ws="report-tab" data-key="${key}">${label}${n ? `<span>${n}</span>` : ''}</button>`;
    el.innerHTML = `
      <div class="ws-toolbar"><div class="ws-tabs" role="tablist" aria-label="Báo cáo">
        ${tab('cash', 'Sổ quỹ')}${tab('debt', 'Công nợ')}${tab('check', 'Đối soát', issues)}
      </div></div>
      <div class="bc-body">${view.tab === 'debt' ? debtView() : view.tab === 'check' ? checkView() : cashView()}</div>`;
    lucide.createIcons();
  };

  function openReport(tab) {
    view.tab = tab;
    closeStudentDetailModal();
    closeTransactionDetailModal();
    switchAdminTab('reports');
  }

  /** Học phí các đợt đã kết thúc mà chưa đóng, dùng cho việc cần làm ở trang Hôm nay. */
  window.WS.oldDebt = () => {
    const list = debtors().filter(p => p.items.some(i => i.historyId));
    return { count: list.length, total: sum(list, p => sum(p.items.filter(i => i.historyId), i => i.amount)) };
  };

  const debtorBy = key => debtors().find(p => p.key === key);
  Object.assign(ACTIONS, {
    reports: d => openReport(d.key),
    'report-tab': d => {
      view.tab = d.key;
      window.renderReportsTab();
    },
    'bc-debt-old': () => {
      view.bucket = 'ALL';
      openReport('debt');
    },
    'bc-bucket': d => {
      view.bucket = d.key;
      window.renderReportsTab();
    },
    'bc-all': d => {
      view.all[d.key] = true;
      window.renderReportsTab();
    },
    'bc-tx': d => openTransactionDetailModal(d.id),
    'bc-history': d => openHistoryClassGroup(d.cls),
    'bc-receipt': d => showReceipt(d.id),
    'bc-statement': d => {
      const p = debtorBy(d.key);
      if (p) showStatement(p);
    },
    'bc-student-debt': d => {
      const s = (appState.students || []).find(x => x.id === d.id);
      const p = s && debtorBy(personKey(s));
      if (p) showStatement(p);
      else showToast('Học sinh này không còn khoản học phí nào thiếu.', 'success');
    },
    'bc-debt-copy': d => {
      const p = debtorBy(d.key);
      if (p) copyText(statementMessage(p), `Đã chép bảng kê của ${p.s.fullName}.`);
    },
    'bc-debt-zalo': d => {
      const p = debtorBy(d.key);
      if (p) openZalo(p.s, statementMessage(p), 'Đã chép tin. Dán vào khung chat Zalo vừa mở.');
    },
    'bc-lock': () => {
      const day = $('bc-lock-date').value;
      if (!day) showToast('Chọn ngày cần khóa đến.', 'warning');
      else if (day > getTodayDateKey()) showToast('Chỉ khóa được đến hôm nay trở về trước.', 'warning');
      else setLock(day);
    },
    'bc-unlock': () => setLock(''),
    'bc-paper-copy': copyPaperImage,
    'bc-paper-save': savePaperImage,
    'bc-paper-print': () => window.print(),
    'bc-paper-close': () => $('bc-paper-modal').classList.add('hidden'),
    'bc-cash-excel': () => {
      const d = cashData();
      downloadXlsx(`So-quy-${d.p.from}-den-${d.p.to}`, [
        {
          name: 'Sổ quỹ',
          headers: ['Ngày', 'Mã phiếu', 'Khoản', 'Học sinh', 'Mã HS', 'Lớp', 'Nội dung', 'Hình thức', 'Thu', 'Chi', 'Còn lại'],
          rows: [
            ['', '', 'Đầu kỳ', '', '', '', '', '', '', '', d.open],
            ...d.list.map(e => [dmy(e.day), e.t.id, e.t.category, personOf(e).name, personOf(e).code, e.income ? classOf(e) : '', e.t.description, methodOf(e), e.income ? e.amount : '', e.income ? '' : e.amount, e.balance]),
            ['', '', 'Cộng', '', '', '', '', '', d.income, d.spend, d.close]
          ]
        }
      ]);
    },
    'bc-debt-excel': () => {
      const rows = debtors().flatMap(p =>
        p.items
          .filter(i => (view.cls === 'ALL' || i.cls === view.cls) && (view.bucket === 'ALL' || bucketOf(i.late) === view.bucket))
          .map(i => [codeOf(p.s), p.s.fullName, i.cls, p.s.parentName, p.s.parentPhone, i.batch, i.period, dmy(i.end), i.late, i.fee, i.fee - i.amount, i.amount])
      );
      downloadXlsx(`Cong-no-hoc-phi-${getTodayDateKey()}`, [
        {
          name: 'Công nợ',
          headers: ['Mã HS', 'Họ tên', 'Lớp', 'Phụ huynh', 'Điện thoại', 'Đợt', 'Kỳ', 'Hết đợt', 'Quá hạn (ngày)', 'Học phí', 'Đã đóng', 'Còn thiếu'],
          rows: [...rows, ['', 'Cộng', '', '', '', '', '', '', '', sum(rows, r => r[9]), sum(rows, r => r[10]), sum(rows, r => r[11])]]
        }
      ]);
    }
  });

  document.addEventListener('change', e => {
    const kind = e.target.dataset?.bcChange;
    if (!kind) return;
    view[kind] = e.target.value;
    if (kind === 'range') view.all.cash = false;
    window.renderReportsTab();
  });

  // Phiếu đang mở: thêm nút In phiếu, và báo rõ khi phiếu đã khóa
  const baseDetail = window.openTransactionDetailModal;
  window.openTransactionDetailModal = function (id) {
    const out = baseDetail.apply(this, arguments);
    const tx = txById(id);
    const actions = $('tx-detail-footer')?.lastElementChild;
    if (!tx || !actions) return out;
    if (isCountedInMainFinance(tx)) {
      actions.insertAdjacentHTML('afterbegin', `<button type="button" class="ws-btn" data-ws="bc-receipt" data-id="${esc(tx.id)}">${icon('printer')}In phiếu</button>`);
    }
    if (isLockedTx(tx.id)) {
      actions.querySelectorAll('button').forEach(b => {
        const call = b.getAttribute('onclick') || '';
        if (call.includes('deleteTransactionRecord') || (call.includes('editTransactionRecord') && !tx.batchParts)) {
          b.disabled = true;
          b.title = `Sổ đã khóa đến ngày ${dmy(lockedUntil())}`;
        }
      });
    }
    lucide.createIcons();
    return out;
  };

  // ------------------------------------------------------------------ Hộp thoại: cùng cách mở, đóng
  const DIALOGS = [
    'payment-modal', 'student-modal', 'student-detail-modal', 'batch-period-modal', 'transaction-modal', 'bulk-edit-transaction-modal',
    'class-schedule-modal', 'sepay-guide-modal', 'rollover-batch-modal', 'theme-customizer-modal', 'delete-class-picker-modal',
    'grade-manager-modal', 'ios-install-modal', 'transaction-detail-modal', 'group-qr-modal', 'forgot-password-modal', 'tc-app-dialog-modal', 'bc-paper-modal'
  ].map($).filter(Boolean);
  const isOpen = el => !el.classList.contains('hidden');
  const memory = new WeakMap();
  const formValues = el => JSON.stringify([...el.querySelectorAll('form input:not([type=hidden]), form select, form textarea')].map(f => (/checkbox|radio/.test(f.type) ? f.checked : f.value)));

  DIALOGS.forEach(el => {
    el.classList.add('ws-dialog');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    const title = el.querySelector('h3');
    if (title) {
      title.id = title.id || `${el.id}-title`;
      el.setAttribute('aria-labelledby', title.id);
    }
    const close = closeButton(el);
    if (close && !close.getAttribute('aria-label')) close.setAttribute('aria-label', 'Đóng');
    let open = isOpen(el);
    new MutationObserver(() => {
      if (isOpen(el) === open) return;
      open = !open;
      if (open) {
        memory.set(el, { focus: document.activeElement, values: formValues(el) });
        const panel = el.firstElementChild;
        if (!el.contains(document.activeElement)) {
          panel.tabIndex = -1;
          panel.focus({ preventScroll: true });
        }
      } else {
        const back = memory.get(el)?.focus;
        if (back && document.contains(back) && !DIALOGS.some(isOpen)) back.focus({ preventScroll: true });
      }
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  });

  // Nút X ở góc, dùng chung hàm đóng sẵn có của từng hộp thoại
  function closeButton(el) {
    return [...el.querySelectorAll('button')].find(b => /close\w*\(|bc-paper-close/.test(`${b.getAttribute('onclick') || ''}${b.dataset.ws || ''}`));
  }
  function topDialog() {
    return DIALOGS.filter(isOpen).sort((a, b) => (Number(getComputedStyle(b).zIndex) || 0) - (Number(getComputedStyle(a).zIndex) || 0) || (a.compareDocumentPosition(b) & 4 ? 1 : -1))[0];
  }
  document.addEventListener('keydown', async e => {
    if (e.key === 'Tab') {
      const el = topDialog();
      if (!el) return;
      const items = [...el.querySelectorAll('button:not([disabled]), input:not([type=hidden]), select, textarea, a[href]')].filter(x => x.offsetParent);
      if (!items.length) return;
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge || !el.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
      return;
    }
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Lịch chọn ngày, chuông, ô tìm nhanh, hộp xác nhận và ảnh biên lai tự xử lý Esc trước
    if (['tc-datepicker-popover', 'ws-search', 'receipt-viewer-modal'].some(id => $(id) && isOpen($(id)))) return;
    const el = topDialog();
    if (!el || el.id === 'tc-app-dialog-modal') return;
    e.stopImmediatePropagation();
    const before = memory.get(el)?.values;
    if (before !== undefined && before !== formValues(el)) {
      const ok = await appConfirm('Những gì vừa nhập trong hộp thoại này sẽ mất.', { title: 'Đóng mà không lưu?', okText: 'Đóng, không lưu' });
      if (!ok) return;
    }
    closeButton(el)?.click();
  }, true);

  window.WS.reports = { cashData, debtors, reconcile, moneyInWords, buildXlsx, lockedUntil, isLockedTx };
})();
