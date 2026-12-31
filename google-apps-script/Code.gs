/**
 * ============================================================================
 * GOOGLE APPS SCRIPT - MÁY CHỦ CHO WEB APP QUẢN LÝ HỌC SINH & THU CHI
 * ============================================================================
 * Hướng dẫn triển khai từng bước: xem file HUONG_DAN_CAI_DAT.md.
 *
 * Bảo mật:
 * - Mọi thao tác đọc toàn bộ và ghi đều cần phiên đăng nhập (token) do máy chủ cấp.
 * - Mật khẩu (dạng băm), phiên đăng nhập, token SePay và mã webhook nằm trong Script Properties,
 *   không nằm trên Sheet và không bao giờ được trả về trình duyệt.
 * - Người chưa đăng nhập chỉ gọi được: đăng nhập, quên mật khẩu, tra cứu phụ huynh,
 *   lấy thông tin chuyển khoản và gửi báo đã chuyển khoản (luôn vào hàng Chờ duyệt).
 * ============================================================================
 */

const API_VERSION = 85;
const OWNER_EMAIL = 'badaoqn132@gmail.com';

const SPREADSHEET_ID = '1dObYu0uf1pdSvYLWDdi45zKK2n67TzfbrfkDuOlsvq0';

const SHEET_NAMES = {
  STUDENTS: 'HocSinh_HocPhi',
  TRANSACTIONS: 'SoThuChi',
  PAYMENT_REQUESTS: 'XacNhanChuyenKhoan',
  SETTINGS: 'CaiDat',
  HISTORY: 'LichSuDot',
  HISTORY_STUDENTS: 'LichSuDot_HocSinh'
};

// Các khóa bí mật không bao giờ được ghi vào Sheet hoặc trả về trình duyệt
const SECRET_SETTINGS = ['adminPassword', 'sepayApiToken', 'sandboxAdminPassword'];

const DRIVE_FOLDER_NAME = 'BienLai_HocPhi_App';

function getTargetSpreadsheet() {
  try {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  } catch (e) {
    return SpreadsheetApp.getActiveSpreadsheet();
  }
}

/**
 * Khởi tạo cấu trúc các Sheet tự động nếu chưa có
 */
function setupSheets() {
  const ss = getTargetSpreadsheet();

  // Tự động xóa tab nháp "Sheet mẫu" nếu còn tồn tại
  try {
    const shMau = ss.getSheetByName('Sheet mẫu');
    if (shMau && ss.getSheets().length > 1) {
      ss.deleteSheet(shMau);
    }
  } catch (e) {}

  // 1. Sheet Học sinh & Học phí
  let shStudents = ss.getSheetByName(SHEET_NAMES.STUDENTS);
  if (!shStudents) {
    shStudents = ss.insertSheet(SHEET_NAMES.STUDENTS);
    shStudents.appendRow([
      'ID', 'MaHS', 'HoTen', 'Lop', 'TenPhuHuynh', 'SDTPhuHuynh',
      'KyHocPhi', 'MucHocPhi', 'TrangThai', 'LinkBienLai', 'NgayCapNhat', 'GhiChu'
    ]);
    styleHeader(shStudents, 12, '#1e40af');
    // Thêm quy tắc chọn trạng thái (Data Validation) trên Google Sheet để dễ chỉnh tay
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Chưa đóng', 'Chờ duyệt', 'Đã hoàn thành'], true)
      .setAllowInvalid(true)
      .build();
    shStudents.getRange('I2:I500').setDataValidation(rule);
  }

  // 2. Sheet Sổ Thu Chi
  let shTrans = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  if (!shTrans) {
    shTrans = ss.insertSheet(SHEET_NAMES.TRANSACTIONS);
    shTrans.appendRow([
      'MaGD', 'NgayGD', 'Loai', 'DanhMuc', 'SoTien',
      'NoiDung', 'MaHS', 'PhuongThuc', 'LinkBienLai', 'NguoiTao'
    ]);
    styleHeader(shTrans, 10, '#047857');
    const ruleLoai = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Thu', 'Chi'], true)
      .setAllowInvalid(true)
      .build();
    shTrans.getRange('C2:C1000').setDataValidation(ruleLoai);
  }

  // 3. Sheet Yêu cầu xác nhận chuyển khoản từ Phụ huynh
  let shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
  if (!shReq) {
    shReq = ss.insertSheet(SHEET_NAMES.PAYMENT_REQUESTS);
    shReq.appendRow([
      'MaYC', 'ThoiGianGui', 'StudentRecordID', 'MaHS', 'HoTenHS',
      'Lop', 'KyHocPhi', 'SoTien', 'SDTPhuHuynh', 'NguoiChuyen',
      'GhiChuPH', 'LinkBienLai', 'TrangThaiDuyet', 'ThoiGianDuyet'
    ]);
    styleHeader(shReq, 14, '#b45309');
    const ruleDuyet = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Chờ duyệt', 'Đã duyệt', 'Từ chối'], true)
      .setAllowInvalid(true)
      .build();
    shReq.getRange('M2:M500').setDataValidation(ruleDuyet);
  }

  // 4. Sheet Cài đặt (Thông tin lớp, Ngân hàng VietQR...)
  let shSettings = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (!shSettings) {
    shSettings = ss.insertSheet(SHEET_NAMES.SETTINGS);
    shSettings.appendRow(['Key', 'Value', 'MoTa']);
    styleHeader(shSettings, 3, '#4338ca');
    const defaultSettings = [
      ['centerName', 'Trung Tâm / Lớp Học Của Tôi', 'Tên lớp học hoặc trung tâm'],
      ['bankBin', 'MB', 'Mã ngân hàng VietQR (VD: MB, VCB, TCB, ACB, ICB, BIDV, VPB, TPB)'],
      ['bankAccountNo', '090123456789', 'Số tài khoản nhận học phí'],
      ['bankAccountName', 'NGUYEN VAN A', 'Tên chủ tài khoản'],
      ['defaultPeriod', 'Tháng 10/2026', 'Kỳ thu học phí mặc định hiện tại'],
      ['teacherPhone', '0901234567', 'Số điện thoại/Zalo liên hệ giáo viên']
    ];
    defaultSettings.forEach(r => shSettings.appendRow(r));
  }
  moveSecretsOutOfSheet_(shSettings);

  // 5. Sheet nhận giao dịch trực tiếp từ Tích hợp Google Sheets của SePay
  if (!ss.getSheetByName('SePay_GiaoDich')) {
    ss.insertSheet('SePay_GiaoDich');
  }

  return true;
}

function styleHeader(sheet, cols, bgColor) {
  const range = sheet.getRange(1, 1, 1, cols);
  range.setBackground(bgColor)
       .setFontColor('#ffffff')
       .setFontWeight('bold')
       .setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
}

// ============================================================================
// BẢO MẬT: MẬT KHẨU, PHIÊN ĐĂNG NHẬP, GIỚI HẠN SỐ LẦN GỌI
// ============================================================================
const SESSION_HOURS = 12;
const MAX_SESSIONS = 10;
const MIN_PASSWORD_LENGTH = 8;
const HASH_ROUNDS = 1000;
const OTP_MINUTES = 15;

function props_() {
  return PropertiesService.getScriptProperties();
}

function sha256_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);
}

function hashSecret_(secret, salt) {
  let digest = sha256_(salt + ':' + secret);
  for (let i = 0; i < HASH_ROUNDS; i++) {
    digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, digest);
  }
  return Utilities.base64Encode(digest);
}

function hashToken_(token) {
  return Utilities.base64Encode(sha256_('session:' + token));
}

function randomToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function safeEqual_(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** Đếm số lần gọi trong từng khung thời gian; trả false khi vượt giới hạn. */
function rateOk_(name, limit, windowSeconds) {
  const cache = CacheService.getScriptCache();
  const key = 'RATE_' + name + '_' + Math.floor(Date.now() / 1000 / windowSeconds);
  const count = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(count), Math.min(21600, windowSeconds + 5));
  return count <= limit;
}

function readSessions_() {
  let map = {};
  try {
    map = JSON.parse(props_().getProperty('SESSIONS') || '{}') || {};
  } catch (e) {}
  const now = Date.now();
  Object.keys(map).forEach(k => {
    if (!(map[k] > now)) delete map[k];
  });
  return map;
}

function createSession_() {
  const map = readSessions_();
  Object.keys(map)
    .sort((a, b) => map[b] - map[a])
    .slice(MAX_SESSIONS - 1)
    .forEach(k => delete map[k]);
  const token = randomToken_();
  const expiresAt = Date.now() + SESSION_HOURS * 3600 * 1000;
  map[hashToken_(token)] = expiresAt;
  props_().setProperty('SESSIONS', JSON.stringify(map));
  return { token: token, expiresAt: expiresAt };
}

function isValidSession_(token) {
  const t = String(token || '');
  return /^[0-9a-f]{64}$/i.test(t) && Boolean(readSessions_()[hashToken_(t)]);
}

function setPassword_(newPassword) {
  const salt = randomToken_();
  props_().setProperties({
    ADMIN_PASS_SALT: salt,
    ADMIN_PASS_HASH: hashSecret_(newPassword, salt),
    SESSIONS: '{}'
  });
}

function checkPassword_(password) {
  const p = props_();
  return safeEqual_(hashSecret_(String(password || ''), p.getProperty('ADMIN_PASS_SALT')), p.getProperty('ADMIN_PASS_HASH'));
}

function newPasswordProblem_(password) {
  if (password.length < MIN_PASSWORD_LENGTH) return 'Mật khẩu mới cần ít nhất ' + MIN_PASSWORD_LENGTH + ' ký tự.';
  if (password.length > 200) return 'Mật khẩu mới quá dài.';
  const p = props_();
  if (p.getProperty('OLD_PASS_HASH') && safeEqual_(hashSecret_(password, p.getProperty('OLD_PASS_SALT')), p.getProperty('OLD_PASS_HASH'))) {
    return 'Mật khẩu cũ đã bị lộ trên mạng, hãy chọn mật khẩu khác.';
  }
  return '';
}

function fail_(code, message) {
  return { success: false, code: code, message: message };
}

function unauthorized_() {
  return fail_('UNAUTHORIZED', 'Bạn cần đăng nhập Quản lý để dùng chức năng này.');
}

function handleLogin_(payload) {
  if (!props_().getProperty('ADMIN_PASS_HASH')) {
    return fail_('NO_PASSWORD', 'Chưa đặt mật khẩu Quản lý. Hãy bấm "Quên mật khẩu" để nhận mã qua email và đặt mật khẩu.');
  }
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('LOGIN_FAILS') || 0);
  if (fails >= 8) return fail_('LOCKED', 'Nhập sai quá nhiều lần. Hãy thử lại sau 15 phút hoặc bấm "Quên mật khẩu".');
  if (!checkPassword_(payload.password)) {
    cache.put('LOGIN_FAILS', String(fails + 1), 900);
    return fail_('WRONG_PASSWORD', 'Mật khẩu quản trị không đúng!');
  }
  cache.remove('LOGIN_FAILS');
  return Object.assign({ success: true }, createSession_());
}

function handleLogout_(payload) {
  const map = readSessions_();
  delete map[hashToken_(String(payload.token || ''))];
  props_().setProperty('SESSIONS', JSON.stringify(map));
  return { success: true };
}

function handleChangePassword_(payload) {
  if (!rateOk_('changepass', 8, 900)) return fail_('RATE_LIMIT', 'Thử quá nhiều lần. Hãy đợi 15 phút.');
  if (!checkPassword_(payload.currentPassword)) return fail_('WRONG_PASSWORD', 'Mật khẩu hiện tại không đúng.');
  const next = String(payload.newPassword || '');
  const problem = newPasswordProblem_(next);
  if (problem) return fail_('BAD_PASSWORD', problem);
  setPassword_(next);
  return Object.assign({ success: true, message: 'Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.' }, createSession_());
}

/** Tạo mã OTP trên máy chủ và chỉ gửi về email của chủ hệ thống; không bao giờ trả mã về trình duyệt. */
function handleRequestPasswordReset_() {
  if (!rateOk_('otp', 5, 3600)) return fail_('RATE_LIMIT', 'Đã gửi quá nhiều mã. Hãy thử lại sau 1 giờ.');
  const bytes = sha256_(randomToken_());
  let num = 0;
  for (let i = 0; i < 6; i++) num = num * 256 + ((bytes[i] + 256) % 256);
  const otp = String(num % 100000000).padStart(8, '0');
  const salt = randomToken_();
  MailApp.sendEmail({
    to: OWNER_EMAIL,
    subject: '[Thanh Chí Edu] Mã đặt lại mật khẩu Quản lý',
    body:
      'Mã đặt lại mật khẩu của bạn: ' + otp + '\n\n' +
      'Mã có hiệu lực ' + OTP_MINUTES + ' phút và chỉ dùng được một lần. Không gửi mã này cho bất kỳ ai.\n' +
      'Nếu bạn không yêu cầu, hãy bỏ qua email này. Mật khẩu của bạn chưa thay đổi.'
  });
  CacheService.getScriptCache().put(
    'RESET_OTP',
    JSON.stringify({ salt: salt, hash: hashSecret_(otp, salt), left: 5 }),
    OTP_MINUTES * 60
  );
  return { success: true, message: 'Đã gửi mã về email của chủ hệ thống.' };
}

function handleConfirmPasswordReset_(payload) {
  const cache = CacheService.getScriptCache();
  let saved = null;
  try {
    saved = JSON.parse(cache.get('RESET_OTP') || 'null');
  } catch (e) {}
  if (!saved || !(saved.left > 0)) return fail_('OTP_EXPIRED', 'Mã đã hết hạn hoặc nhập sai quá nhiều lần. Hãy bấm gửi lại mã.');
  const next = String(payload.newPassword || '');
  const problem = newPasswordProblem_(next);
  if (problem) return fail_('BAD_PASSWORD', problem);
  const otp = String(payload.otp || '').replace(/\D/g, '');
  if (!safeEqual_(hashSecret_(otp, saved.salt), saved.hash)) {
    saved.left -= 1;
    cache.put('RESET_OTP', JSON.stringify(saved), OTP_MINUTES * 60);
    return fail_('WRONG_OTP', 'Mã không đúng. Còn ' + saved.left + ' lần thử.');
  }
  cache.remove('RESET_OTP');
  cache.remove('LOGIN_FAILS');
  setPassword_(next);
  return Object.assign({ success: true, message: 'Đã đặt mật khẩu mới.' }, createSession_());
}

/** Chuyển token SePay sang Script Properties và xóa mật khẩu cũ (đã lộ) khỏi Sheet CaiDat. */
function moveSecretsOutOfSheet_(shSettings) {
  if (!shSettings || shSettings.getLastRow() < 2) return;
  const rows = shSettings.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const key = String(rows[i][0] || '').trim();
    if (key !== 'adminPassword' && key !== 'sepayApiToken') continue;
    const val = String(rows[i][1] || '').replace(/^'/, '').trim();
    if (key === 'adminPassword' && val) {
      const salt = randomToken_();
      props_().setProperties({ OLD_PASS_SALT: salt, OLD_PASS_HASH: hashSecret_(val, salt) });
    }
    if (key === 'sepayApiToken' && val && val !== '***MASKED***' && !props_().getProperty('SEPAY_API_TOKEN')) {
      props_().setProperty('SEPAY_API_TOKEN', val);
    }
    shSettings.getRange(i + 1, 1, 1, 3).clearContent();
  }
}

function getWebhookKey_() {
  let key = props_().getProperty('WEBHOOK_KEY');
  if (!key) {
    key = randomToken_();
    props_().setProperty('WEBHOOK_KEY', key);
  }
  return key;
}

/** Chạy hàm này trong Apps Script để xem phần đuôi cần thêm vào link webhook (chỉ cần nếu dùng Casso / SMS Forwarder / webhook). */
function xemMaWebhook() {
  console.log('Thêm vào cuối link webhook (sau /exec): ?key=' + getWebhookKey_());
}

/** Chạy hàm này trong Apps Script khi không nhận được mã đặt lại mật khẩu: lỗi thật sẽ hiện ở Nhật ký thực thi. */
function guiThuMaDatLai() {
  console.log(handleRequestPasswordReset_().message);
}

/** Cắt độ dài và bỏ ký tự điều khiển trong dữ liệu người ngoài gửi lên. */
function cleanText_(value, maxLength) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** Chặn chuỗi bị Google Sheet hiểu thành công thức. */
function textCell_(value) {
  const s = String(value === null || value === undefined ? '' : value);
  return /^\s*[=+\-@]/.test(s) ? "'" + s : s;
}

// ============================================================================
// CỔNG PHỤ HUYNH (KHÔNG CẦN ĐĂNG NHẬP, CHỈ TRẢ DỮ LIỆU CỦA ĐÚNG HỌC SINH ĐƯỢC TRA)
// ============================================================================
function normalizePhone_(value) {
  let d = String(value || '').replace(/\D/g, '');
  if (d.length === 11 && d.indexOf('84') === 0) d = '0' + d.slice(2);
  if (d.length === 9 && d.charAt(0) !== '0') d = '0' + d;
  return d;
}

function normalizeCode_(value) {
  return removeAccentsGas(value).toUpperCase().replace(/\s+/g, '');
}

function normalizeName_(value) {
  return removeAccentsGas(value).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** "Nguyễn Văn An" -> "N. V. An" */
function shortName_(fullName) {
  const words = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  return words.map((w, i) => (i === words.length - 1 ? w : w.charAt(0).toUpperCase() + '.')).join(' ');
}

function parseJson_(text) {
  try {
    return JSON.parse(text || '{}') || {};
  } catch (e) {
    return {};
  }
}

function publicConfig_(settings) {
  return {
    centerName: settings.centerName || '',
    defaultPeriod: settings.defaultPeriod || '',
    bankBin: settings.bankBin || '',
    bankAccountNo: settings.bankAccountNo || '',
    bankAccountName: settings.bankAccountName || '',
    sepayVaByAccJson: settings.sepayVaByAccJson || '',
    customQrUrl: settings.customQrUrl || ''
  };
}

function handlePublicConfig_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('PUBLIC_CONFIG');
  if (cached) return { success: true, config: JSON.parse(cached) };
  const config = publicConfig_(readSettings_(getTargetSpreadsheet().getSheetByName(SHEET_NAMES.SETTINGS)));
  try {
    cache.put('PUBLIC_CONFIG', JSON.stringify(config), 60);
  } catch (e) {}
  return { success: true, config: config };
}

/** Lịch học, bài tập và chuyên cần của đúng một học sinh (chỉ dùng khi tra bằng SĐT phụ huynh). */
function buildStudyInfo_(student, settings) {
  const cfg = parseJson_(settings.classSchedulesJson)[student.className];
  if (!cfg) return null;
  const attendance = {};
  const attByDate = parseJson_(settings.studentAttendanceJson)[student.className] || {};
  Object.keys(attByDate).forEach(d => {
    const v = attByDate[d] && attByDate[d][student.id];
    if (v !== undefined && v !== null) attendance[d] = Number(v) || 0;
  });
  const homework = {};
  const lessons = parseJson_(settings.lessonLogJson)[student.className] || {};
  Object.keys(lessons).forEach(d => {
    if (lessons[d] && lessons[d].homework) homework[d] = String(lessons[d].homework);
  });
  return {
    schedule: {
      startDate: cfg.startDate || '',
      endDate: cfg.endDate || '',
      daysOfWeek: cfg.daysOfWeek || [],
      sessionStates: cfg.sessionStates || {},
      timeStart: cfg.timeStart || ''
    },
    attendance: attendance,
    homework: homework
  };
}

/** Phụ huynh tra cứu cũng giúp ghi nhận tiền mới về, kể cả khi không ai mở trang Quản lý. */
function pullSepayOncePerMinute_(ss) {
  if (!rateOk_('sepay_lookup', 1, 60)) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(100)) return;
  try {
    pullSepayApiTransactions(ss, '', true);
  } catch (e) {
    console.error(e);
  } finally {
    lock.releaseLock();
  }
}

function handleParentLookup_(payload) {
  if (!rateOk_('lookup_m', 60, 60) || !rateOk_('lookup_h', 900, 3600)) {
    return fail_('RATE_LIMIT', 'Có quá nhiều lượt tra cứu. Vui lòng thử lại sau ít phút.');
  }
  const query = cleanText_(payload.query, 40);
  const phone = normalizePhone_(query);
  const byPhone = /^[\d\s.+()-]+$/.test(query) && phone.length >= 10 && phone.length <= 12;
  const code = normalizeCode_(query);
  if (!byPhone && !/^(?=.*\d)[A-Z0-9_-]{3,20}$/.test(code)) {
    return fail_('BAD_QUERY', 'Vui lòng nhập đúng Mã học sinh hoặc đủ số điện thoại phụ huynh.');
  }

  const ss = getTargetSpreadsheet();
  pullSepayOncePerMinute_(ss);
  const settings = readSettings_(ss.getSheetByName(SHEET_NAMES.SETTINGS));
  const outstanding = parseJson_(settings.outstandingFeeJson);
  const students = readStudents_(ss.getSheetByName(SHEET_NAMES.STUDENTS))
    .filter(s => (byPhone ? normalizePhone_(s.parentPhone) === phone : normalizeCode_(s.studentCode) === code))
    .slice(0, 12)
    .map((s, idx) => {
      const view = {
        id: 'PH' + idx + '_' + normalizeCode_(s.studentCode).replace(/[^A-Z0-9_-]/g, ''),
        studentCode: s.studentCode,
        fullName: shortName_(s.fullName),
        className: s.className,
        period: s.period,
        tuitionFee: outstanding[s.id] !== undefined && s.status !== 'Đã hoàn thành' ? Number(outstanding[s.id]) || 0 : s.tuitionFee,
        status: s.status,
        limited: !byPhone
      };
      if (byPhone) {
        view.fullName = s.fullName;
        view.parentName = s.parentName;
        view.updatedAt = s.updatedAt;
        view.note = s.note;
        view.receiptUrl = s.receiptUrl;
        view.study = buildStudyInfo_(s, settings);
      }
      return view;
    });
  return { success: true, students: students, config: publicConfig_(settings) };
}

/** Phụ huynh báo đã chuyển khoản: luôn ghi vào hàng Chờ duyệt, không tin trạng thái do trình duyệt gửi. */
function handleSubmitParentPayment_(ss, payload) {
  if (!rateOk_('submit_10m', 40, 600) || !rateOk_('submit_h', 120, 3600)) {
    return fail_('RATE_LIMIT', 'Hệ thống đang nhận quá nhiều yêu cầu. Vui lòng gửi lại sau ít phút.');
  }
  const req = payload.request || {};
  const amount = Math.round(Number(req.amount) || 0);
  if (amount < 1000 || amount > 100000000) return fail_('BAD_AMOUNT', 'Số tiền không hợp lệ.');
  const typedName = cleanText_(req.studentName, 80);
  const code = normalizeCode_(cleanText_(req.studentCode, 20));
  if (!typedName && !code) return fail_('BAD_STUDENT', 'Vui lòng nhập mã hoặc họ tên học sinh.');

  try {
    pullSepayApiTransactions(ss, '', true);
  } catch (sepayErr) {}

  const shStudents = ss.getSheetByName(SHEET_NAMES.STUDENTS);
  const students = readStudents_(shStudents);
  const typedCode = normalizeCode_(typedName);
  let matches = students.filter(s => {
    const c = normalizeCode_(s.studentCode);
    return c && (code ? c === code : c === typedCode);
  });
  if (matches.length === 0 && !code) {
    const sameName = students.filter(s => normalizeName_(s.fullName) === normalizeName_(typedName));
    if (new Set(sameName.map(s => s.studentCode)).size === 1) matches = sameName;
  }
  const period = cleanText_(req.period, 60);
  const student =
    matches.find(s => s.status !== 'Đã hoàn thành' && s.period === period) ||
    matches.find(s => s.status !== 'Đã hoàn thành') ||
    matches[0] ||
    null;

  const now = new Date();
  const nowStr = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  const shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
  const existing = shReq.getDataRange().getValues().slice(1);
  if (student) {
    const sameReq = existing.filter(r => normalizeCode_(r[3]) === normalizeCode_(student.studentCode) && Number(r[7]) === amount);
    if (student.status === 'Đã hoàn thành' && sameReq.some(r => /^YC_STK_SEPAY_/.test(String(r[0])) && String(r[12]) === 'Đã duyệt')) {
      return { success: true, status: 'Đã duyệt', message: 'Ngân hàng đã ghi nhận khoản chuyển này và học phí đã được xác nhận.' };
    }
    const isDouble = sameReq.some(r => {
      const m = String(r[0]).match(/^YC_PH_(\d{13})_/);
      return m && String(r[12]) === 'Chờ duyệt' && now.getTime() - Number(m[1]) < 2 * 60 * 1000;
    });
    if (isDouble) return { success: true, status: 'Chờ duyệt', message: 'Yêu cầu này đã được gửi, đang chờ Quản lý duyệt.' };
  }

  let receiptUrl = '';
  const image = String(req.receiptBase64 || '');
  if (image) {
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(image) || image.length > 4000000) {
      return fail_('BAD_IMAGE', 'Ảnh biên lai không hợp lệ hoặc quá lớn.');
    }
    receiptUrl = saveBase64ImageToDrive(image, 'BienLai_' + (code || 'HS').replace(/[^A-Z0-9_-]/g, '') + '_' + now.getTime() + '.jpg');
  }

  // Tiền tố YC_PH_ để trang Quản lý không nhầm yêu cầu của phụ huynh với khoản ngân hàng đã xác nhận
  shReq.appendRow([
    'YC_PH_' + now.getTime() + '_' + Math.floor(Math.random() * 1000),
    nowStr,
    student ? student.id : '',
    textCell_(student ? student.studentCode : code),
    textCell_(student ? student.fullName : typedName),
    textCell_(student ? student.className : ''),
    textCell_(student ? student.period : period),
    amount,
    "'" + cleanText_(req.parentPhone, 20).replace(/[^\d+ ]/g, ''),
    textCell_(cleanText_(req.payerName, 80)),
    textCell_(cleanText_(req.note, 300) || 'Phụ huynh gửi xác nhận chuyển khoản'),
    receiptUrl,
    'Chờ duyệt',
    ''
  ]);

  if (student && student.status === 'Chưa đóng') {
    shStudents.getRange(student.rowNumber, 9).setValue('Chờ duyệt');
    shStudents.getRange(student.rowNumber, 11).setValue(nowStr);
  }
  return { success: true, status: 'Chờ duyệt', message: 'Đã gửi xác nhận chuyển khoản, đang chờ Quản lý duyệt.' };
}

// ============================================================================
// ĐIỂM VÀO CỦA WEB APP
// ============================================================================
/** GET không trả dữ liệu nào: mọi yêu cầu đi qua POST để token không nằm trên đường dẫn. */
function doGet() {
  return jsonResponse(Object.assign(unauthorized_(), { version: API_VERSION }));
}

const PUBLIC_ACTIONS = ['login', 'requestPasswordReset', 'confirmPasswordReset', 'submitParentPayment'];
const ADMIN_ACTIONS = ['getAll', 'syncAllToSheet', 'approvePaymentRequest', 'verifySepayConnection', 'changePassword', 'logout'];

function doPost(e) {
  let payload = {};
  try {
    payload = JSON.parse((e && e.postData && e.postData.contents) || '{}') || {};
  } catch (parseErr) {
    return jsonResponse(fail_('BAD_REQUEST', 'Dữ liệu gửi lên không hợp lệ.'));
  }

  const action = String(payload.action || 'bankWebhook');
  try {
    if (action === 'publicConfig') return jsonResponse(handlePublicConfig_());
    if (action === 'parentLookup') return jsonResponse(handleParentLookup_(payload));
  } catch (err) {
    console.error(err);
    return jsonResponse(fail_('ERROR', 'Máy chủ đang bận, vui lòng thử lại.'));
  }

  // Từ chối trước khi chạm vào Sheet
  if (action === 'bankWebhook') {
    if (!safeEqual_(e && e.parameter && e.parameter.key, getWebhookKey_())) return jsonResponse(unauthorized_());
  } else if (PUBLIC_ACTIONS.indexOf(action) === -1) {
    if (ADMIN_ACTIONS.indexOf(action) === -1 || !isValidSession_(payload.token)) return jsonResponse(unauthorized_());
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return jsonResponse(fail_('BUSY', 'Hệ thống đang bận, vui lòng thử lại sau ít giây.'));
  try {
    setupSheets();
    return jsonResponse(runAction_(action, payload, getTargetSpreadsheet()));
  } catch (err) {
    console.error(err);
    // Chi tiết lỗi chỉ trả cho Quản lý đã đăng nhập
    return jsonResponse(fail_('ERROR', ADMIN_ACTIONS.indexOf(action) !== -1 ? String(err) : 'Có lỗi trên máy chủ, vui lòng thử lại.'));
  } finally {
    lock.releaseLock();
  }
}

function runAction_(action, payload, ss) {
  if (action === 'login') return handleLogin_(payload);
  if (action === 'requestPasswordReset') return handleRequestPasswordReset_();
  if (action === 'confirmPasswordReset') return handleConfirmPasswordReset_(payload);
  if (action === 'submitParentPayment') return handleSubmitParentPayment_(ss, payload);
  if (action === 'logout') return handleLogout_(payload);
  if (action === 'changePassword') return handleChangePassword_(payload);

  if (action === 'getAll') {
    try {
      pullSepayApiTransactions(ss, '', payload.forceSepay !== true);
    } catch (sepayErr) {}
    return { success: true, data: getAllSheetData(), timestamp: new Date().toISOString() };
  }

  // Đẩy toàn bộ dữ liệu từ Web lên Sheet
  if (action === 'syncAllToSheet') {
    const shStudents = ss.getSheetByName(SHEET_NAMES.STUDENTS);
    const current = Math.max(0, shStudents.getLastRow() - 1);
    // Một máy trống hoặc mới cài không được phép xóa mất danh sách đang có
    if (payload.students && !payload.confirmShrink && current >= 10 && payload.students.length < current * 0.3) {
      return fail_(
        'SUSPICIOUS_SHRINK',
        'Sheet đang có ' + current + ' học sinh nhưng thiết bị này chỉ gửi ' + payload.students.length + '. Đã dừng để tránh mất dữ liệu.'
      );
    }
    if (payload.students) writeStudentsToSheet(shStudents, payload.students);
    if (payload.transactions) writeTransactionsToSheet(ss.getSheetByName(SHEET_NAMES.TRANSACTIONS), payload.transactions);
    if (payload.paymentRequests) writeRequestsToSheet(ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS), payload.paymentRequests);
    if (payload.settings) writeSettingsToSheet(ss.getSheetByName(SHEET_NAMES.SETTINGS), payload.settings);
    if (payload.settings && payload.settings.classHistoryJson !== undefined) {
      try {
        writeHistorySheets_(ss, payload.settings.classHistoryJson);
      } catch (historyErr) {
        console.error(historyErr); // Hai tab này chỉ để xem, lỗi ở đây không được làm hỏng việc đồng bộ
      }
    }
    CacheService.getScriptCache().remove('PUBLIC_CONFIG');
    return { success: true, message: 'Đã đồng bộ dữ liệu lên Google Sheet thành công!', data: getAllSheetData() };
  }

    // 3. Quản lý duyệt hoặc từ chối yêu cầu chuyển khoản
    if (action === 'approvePaymentRequest') {
      const { requestId, status, reviewedAt, transaction } = payload;
      const shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
      const reqValues = shReq.getDataRange().getValues();
      let targetStudentRecordId = '';
      let targetStudentCode = '';
      let targetPeriod = '';
      let receiptUrl = '';

      for (let i = 1; i < reqValues.length; i++) {
        if (String(reqValues[i][0]) === String(requestId)) {
          targetStudentRecordId = String(reqValues[i][2]);
          targetStudentCode = String(reqValues[i][3]);
          targetPeriod = String(reqValues[i][6]);
          receiptUrl = String(reqValues[i][11]);
          shReq.getRange(i + 1, 13).setValue(status); // Đã duyệt / Từ chối
          shReq.getRange(i + 1, 14).setValue(reviewedAt);
          break;
        }
      }

      // Cập nhật trạng thái trong sheet HocSinh_HocPhi
      const shStudents = ss.getSheetByName(SHEET_NAMES.STUDENTS);
      const stValues = shStudents.getDataRange().getValues();
      for (let i = 1; i < stValues.length; i++) {
        const rowId = String(stValues[i][0]);
        const rowCode = String(stValues[i][1]);
        const rowPeriod = String(stValues[i][6]);
        if (rowId === targetStudentRecordId || (rowCode === targetStudentCode && rowPeriod === targetPeriod)) {
          const newStudentStatus = status === 'Đã duyệt' ? 'Đã hoàn thành' : 'Chưa đóng';
          shStudents.getRange(i + 1, 9).setValue(newStudentStatus);
          shStudents.getRange(i + 1, 11).setValue(reviewedAt);
          break;
        }
      }

      // Nếu duyệt thành công và có phiếu thu đi kèm -> thêm vào SoThuChi
      if (status === 'Đã duyệt' && transaction) {
        const shTrans = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
        shTrans.appendRow([
          transaction.id,
          transaction.date,
          'Thu',
          transaction.category || 'Thu học phí',
          Number(transaction.amount) || 0,
          textCell_(transaction.description),
          transaction.studentCode || targetStudentCode,
          transaction.method || 'Chuyển khoản',
          transaction.receiptUrl || receiptUrl,
          transaction.createdBy || 'Quản lý (Duyệt CK)'
        ]);
      }

      return {
        success: true,
        message: 'Đã cập nhật trạng thái duyệt trên Google Sheet!',
        data: getAllSheetData()
      };
    }

    // 4. Kiểm tra & Tự động liên kết SePay (Auto-Connect & Verify SePay Link + Pull REST API)
    if (action === 'verifySepayConnection') {
      const shSettings = ss.getSheetByName(SHEET_NAMES.SETTINGS);
      const bankBin = String(payload.bankBin || 'BIDV');
      const bankAccountNo = String(payload.bankAccountNo || '5801434567');
      const bankAccountName = String(payload.bankAccountName || 'HKD TRUNG TAM HUYNH THANH CHI');
      const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');

      if (shSettings) {
        if (payload.sepayApiToken !== undefined && payload.sepayApiToken !== '***MASKED***') {
          props_().setProperty('SEPAY_API_TOKEN', String(payload.sepayApiToken || '').trim());
        }
        if (payload.sepayVaByAccJson !== undefined) {
          upsertSettingKey(shSettings, 'sepayVaByAccJson', String(payload.sepayVaByAccJson || ''), 'Mã tài khoản ảo VA SePay (96247...)');
        }
        upsertSettingKey(shSettings, 'sepayLinkedAt', nowStr, 'Thời điểm kiểm tra kết nối SePay gần nhất');
        upsertSettingKey(shSettings, 'sepayLinkedAccount', bankBin + ' • ' + bankAccountNo, 'Tài khoản đang cấu hình SePay');
      }

      const apiRes = pullSepayApiTransactions(ss, '', false);
      if (shSettings && apiRes.ok) {
        upsertSettingKey(shSettings, 'sepayLinkedStatus', 'CONNECTED', 'Trạng thái kết nối SePay API');
        upsertSettingKey(shSettings, 'sepayApiVerifiedAt', nowStr, 'Xác thực SePay API thành công');
      }

      return {
        success: true,
        connected: Boolean(apiRes.ok),
        apiResult: apiRes,
        linkedAccount: bankBin + ' • ' + bankAccountNo,
        linkedOwner: bankAccountName,
        connectedAt: nowStr,
        message: apiRes.ok
          ? 'Đã kết nối SePay API thành công & đồng bộ ' + (apiRes.ingestedCount || 0) + ' giao dịch mới!'
          : (apiRes.error || 'Đã kiểm tra Google Sheet cho STK ' + bankAccountNo + ' (' + bankBin + ').'),
        data: getAllSheetData()
      };
    }

    // 5. Webhook ngân hàng (SePay, Casso, SMS Forwarder): chỉ chạy khi link có đúng mã ?key=...
    if (action === 'bankWebhook') {
      const bankResult = processIncomingBankWebhook(ss, payload);
      return { success: true, matchedCount: bankResult.matchedCount };
    }

    return fail_('BAD_ACTION', 'Chức năng không hợp lệ.');
}

function normalizeMoneyVnd(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!isFinite(val) || val === 0) return 0;
    const abs = Math.abs(Math.round(val));
    return (abs >= 1000 && abs % 1000 === 0) ? Math.round(val) : Math.round(val * 1000);
  }
  const s = String(val).trim();
  if (!s) return 0;
  const isNeg = s.startsWith('-');
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits) return 0;
  const num = Number(digits);
  if (!isFinite(num) || num === 0) return 0;
  const full = (num >= 1000 && num % 1000 === 0) ? Math.round(num) : Math.round(num * 1000);
  return isNeg ? -full : full;
}

function readStudents_(sheet) {
  const rows = sheet.getDataRange().getValues();
  const students = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[1] && !r[2]) continue; // Bỏ qua dòng trống
    students.push({
      rowNumber: i + 1,
      id: String(r[0] || ('ST_' + i)),
      studentCode: String(r[1] || '').trim(),
      fullName: String(r[2] || '').trim(),
      className: String(r[3] || '').trim(),
      parentName: String(r[4] || '').trim(),
      parentPhone: String(r[5] || '').replace(/^'/, '').trim(),
      period: String(r[6] || '').trim(),
      tuitionFee: normalizeMoneyVnd(r[7]),
      status: String(r[8] || 'Chưa đóng').trim(),
      receiptUrl: String(r[9] || '').trim(),
      updatedAt: String(r[10] || '').trim(),
      note: String(r[11] || '').trim()
    });
  }
  return students;
}

/** Đọc CaiDat; giá trị dài được lưu thành nhiều dòng "khóa", "khóa#2", "khóa#3"... Không bao giờ gồm mật khẩu hay token. */
function readSettings_(sheet) {
  const rows = sheet.getDataRange().getValues();
  const settings = {};
  for (let i = 1; i < rows.length; i++) {
    const m = String(rows[i][0] || '').trim().match(/^(.*?)(#\d+)?$/);
    const val = String(rows[i][1] || '').replace(/^'/, '');
    if (!m[1]) continue;
    settings[m[1]] = m[2] ? (settings[m[1]] || '') + val : val;
  }
  SECRET_SETTINGS.forEach(k => delete settings[k]);
  return settings;
}

/** Ghi dữ liệu mới trước rồi mới xóa phần thừa, để lỗi giữa chừng không làm mất dữ liệu cũ. */
function replaceRows_(sheet, rows, cols) {
  const oldCount = Math.max(0, sheet.getLastRow() - 1);
  if (rows.length > 0) sheet.getRange(2, 1, rows.length, cols).setValues(rows);
  if (oldCount > rows.length) sheet.getRange(rows.length + 2, 1, oldCount - rows.length, cols).clearContent();
}

/**
 * Đọc toàn bộ 4 bảng trong Google Sheet (chỉ gọi khi đã xác thực)
 */
function getAllSheetData() {
  const ss = getTargetSpreadsheet();

  // 1. Đọc Học sinh
  const students = readStudents_(ss.getSheetByName(SHEET_NAMES.STUDENTS)).map(s => {
    delete s.rowNumber;
    return s;
  });

  // 2. Đọc Sổ Thu Chi
  const shTrans = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  const trRows = shTrans.getDataRange().getValues();
  const transactions = [];
  for (let i = 1; i < trRows.length; i++) {
    const r = trRows[i];
    if (!r[0] && !r[4]) continue;
    transactions.push({
      id: String(r[0] || ('GD_' + i)),
      date: formatDateValue(r[1]),
      type: String(r[2] || 'Thu').trim(),
      category: String(r[3] || '').trim(),
      amount: normalizeMoneyVnd(r[4]),
      description: String(r[5] || '').trim(),
      studentCode: String(r[6] || '').trim(),
      method: String(r[7] || 'Chuyển khoản').trim(),
      receiptUrl: String(r[8] || '').trim(),
      createdBy: String(r[9] || 'Quản lý').trim()
    });
  }

  // 3. Đọc Yêu cầu xác nhận chuyển khoản
  const shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
  const rqRows = shReq.getDataRange().getValues();
  const paymentRequests = [];
  for (let i = 1; i < rqRows.length; i++) {
    const r = rqRows[i];
    if (!r[0] && !r[3]) continue;
    paymentRequests.push({
      id: String(r[0] || ('YC_' + i)),
      submittedAt: String(r[1] || ''),
      studentRecordId: String(r[2] || ''),
      studentCode: String(r[3] || '').trim(),
      studentName: String(r[4] || '').trim(),
      className: String(r[5] || '').trim(),
      period: String(r[6] || '').trim(),
      amount: normalizeMoneyVnd(r[7]),
      parentPhone: String(r[8] || '').replace(/^'/, '').trim(),
      payerName: String(r[9] || '').trim(),
      note: String(r[10] || '').trim(),
      receiptUrl: String(r[11] || '').trim(),
      status: String(r[12] || 'Chờ duyệt').trim(),
      reviewedAt: String(r[13] || '').trim()
    });
  }

  // 4. Đọc Cài đặt
  const settings = readSettings_(ss.getSheetByName(SHEET_NAMES.SETTINGS));
  if (props_().getProperty('SEPAY_API_TOKEN')) settings.hasSepayApiToken = 'true';

  // 5. Đọc toàn bộ các Sheet lớp học gốc trong file Google Sheet (ngoài 4 sheet hệ thống)
  const systemSheetSet = new Set([
    SHEET_NAMES.STUDENTS,
    SHEET_NAMES.TRANSACTIONS,
    SHEET_NAMES.PAYMENT_REQUESTS,
    SHEET_NAMES.SETTINGS,
    SHEET_NAMES.HISTORY,
    SHEET_NAMES.HISTORY_STUDENTS
  ]);
  const rawClassSheets = [];
  const allSheets = ss.getSheets();
  for (let sIdx = 0; sIdx < allSheets.length; sIdx++) {
    const sh = allSheets[sIdx];
    const shName = sh.getName();
    if (systemSheetSet.has(shName)) continue;
    const isSepayNamed = /sepay/i.test(shName);
    const lastRow = sh.getLastRow();
    const lastCol = Math.min(sh.getLastColumn(), 20);
    if (lastRow === 0 || lastCol === 0) {
      if (isSepayNamed) rawClassSheets.push({ sheetName: shName, values: [] });
      continue;
    }
    const headerVals = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
    if (!isSepayNamed && !/gateway|ngan\s*hang|ngân\s*hàng|transferamount|amount_in|tien\s*vao|tiền\s*vào/i.test(headerVals.join(' '))) {
      continue;
    }
    const startRow = Math.max(2, lastRow - 199);
    const bodyValues = lastRow >= 2
      ? [headerVals].concat(sh.getRange(startRow, 1, lastRow - startRow + 1, lastCol).getDisplayValues())
      : [headerVals];
    rawClassSheets.push({
      sheetName: shName,
      values: bodyValues
    });
  }

  return {
    students: students,
    transactions: transactions,
    paymentRequests: paymentRequests,
    settings: settings,
    rawClassSheets: rawClassSheets
  };
}

function writeStudentsToSheet(sheet, students) {
  if (!sheet) return;
  const rows = (students || []).map(s => {
    const status = s.status || 'Chưa đóng';
    const updatedAt = s.updatedAt || '';
    const note = s.note || '';

    return [
      s.id || '',
      s.studentCode || '',
      textCell_(s.fullName),
      textCell_(s.className),
      textCell_(s.parentName),
      "'" + (s.parentPhone || ''),
      s.period || '',
      normalizeMoneyVnd(s.tuitionFee),
      status,
      s.receiptUrl || '',
      updatedAt,
      textCell_(note)
    ];
  });

  replaceRows_(sheet, rows, 12);
}

function writeTransactionsToSheet(sheet, transactions) {
  if (!sheet) return;
  const existingRows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues() : [];

  // Bảo toàn các giao dịch tự động từ SePay/Ngân hàng đã có trên Sheet nếu gói từ Web chưa kịp có
  const incomingIds = new Set((transactions || []).map(t => String(t.id || '').trim()));
  const preservedSepayRows = [];
  const existingKeys = new Set();

  existingRows.forEach(row => {
    const id = String(row[0] || '').trim();
    const dStr = String(row[1] || '').trim().slice(0, 10);
    const amt = normalizeMoneyVnd(row[4]);
    const desc = String(row[5] || '');
    const method = String(row[7] || '');
    const createdBy = String(row[9] || '');
    if (id) existingKeys.add(id);
    if (amt > 0) existingKeys.add(dStr + '_' + amt + '_' + desc);

    const isSepay = /sepay|stk/i.test(id + ' ' + desc + ' ' + method + ' ' + createdBy) || 
                    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(id);
    if (isSepay && id && !incomingIds.has(id)) {
      preservedSepayRows.push(row);
    }
  });

  const rows = (transactions || []).map(t => {
    const dStr = String(t.date || '').trim();
    const safeDateCell = /\d{2}:\d{2}/.test(dStr) && !dStr.startsWith("'") ? "'" + dStr : dStr;
    const tid = String(t.id || '').trim();
    if (tid) existingKeys.add(tid);
    const amt = normalizeMoneyVnd(t.amount);
    if (amt > 0) existingKeys.add(dStr.slice(0, 10) + '_' + amt + '_' + String(t.description || ''));
    return [
      t.id || '',
      safeDateCell,
      t.type || 'Thu',
      t.category || '',
      amt,
      textCell_(t.description),
      t.studentCode || '',
      t.method || 'Chuyển khoản',
      t.receiptUrl || '',
      textCell_(t.createdBy || 'Quản lý')
    ];
  });

  preservedSepayRows.forEach(r => rows.push(r));

  // Tự động nạp bổ sung các giao dịch từ tab SePay_GiaoDich nếu chưa có trong SoThuChi
  try {
    const ss = sheet.getParent();
    const shSepayRaw = ss ? ss.getSheetByName('SePay_GiaoDich') : null;
    if (shSepayRaw && shSepayRaw.getLastRow() > 1) {
      const rawRows = shSepayRaw.getRange(2, 1, shSepayRaw.getLastRow() - 1, 10).getValues();
      rawRows.forEach(r => {
        const dTime = String(r[1] || '').trim();
        const rawContent = String(r[5] || '').trim();
        const amt = normalizeMoneyVnd(r[7]);
        const ref = String(r[8] || '').trim();
        const type = String(r[6] || '').toLowerCase();
        if (amt <= 0 || /^(out|chi|debit)/.test(type)) return;

        const dOnly = dTime.slice(0, 10);
        const refKey = 'GD_SEPAY_' + (ref || dOnly + '_' + amt);
        const sigDesc = 'Tự động lưu CK SePay | ND: ' + rawContent;
        const sigKey = dOnly + '_' + amt + '_' + sigDesc;

        if (!existingKeys.has(refKey) && !existingKeys.has('GD_' + ref) && !existingKeys.has(sigKey)) {
          let matchedStuCode = '';
          const mCode = rawContent.match(/\b(HS\d{3})\b/i);
          if (mCode) matchedStuCode = mCode[1].toUpperCase();

          const safeDateCell = /\d{2}:\d{2}/.test(dTime) && !dTime.startsWith("'") ? "'" + dTime : (dTime || dOnly);
          rows.push([
            refKey,
            safeDateCell,
            'Thu',
            'Học phí',
            amt,
            sigDesc,
            matchedStuCode,
            'Chuyển khoản STK (Tự động)',
            '',
            'Tự động từ STK (SePay)'
          ]);
          existingKeys.add(refKey);
          existingKeys.add(sigKey);
        }
      });
    }
  } catch (rawErr) {}

  replaceRows_(sheet, rows, 10);
}

function writeRequestsToSheet(sheet, requests) {
  const rows = (requests || []).map(r => [
    r.id || '',
    r.submittedAt || '',
    r.studentRecordId || '',
    r.studentCode || '',
    textCell_(r.studentName),
    textCell_(r.className),
    r.period || '',
    normalizeMoneyVnd(r.amount),
    "'" + (r.parentPhone || ''),
    textCell_(r.payerName),
    textCell_(r.note),
    r.receiptUrl || '',
    r.status || 'Chờ duyệt',
    r.reviewedAt || ''
  ]);
  replaceRows_(sheet, rows, 14);
}

function writeSettingsToSheet(sheet, settings) {
  const descriptions = {
    centerName: 'Tên lớp học hoặc trung tâm',
    bankBin: 'Mã ngân hàng VietQR',
    bankAccountNo: 'Số tài khoản nhận học phí',
    bankAccountName: 'Tên chủ tài khoản',
    defaultPeriod: 'Kỳ thu học phí mặc định hiện tại',
    teacherPhone: 'Số điện thoại/Zalo liên hệ giáo viên',
    outstandingFeeJson: 'Số tiền còn thiếu của học sinh đóng nhiều lần',
    sepayVaByAccJson: 'Mã tài khoản ảo VA SePay (96247...)'
  };
  const safeSettings = Object.assign({}, settings || {});
  delete safeSettings._sepaySheetConnected;
  delete safeSettings.hasSepayApiToken;
  SECRET_SETTINGS.forEach(k => delete safeSettings[k]);
  const rows = [];
  Object.keys(safeSettings).forEach(k => {
    const val = String(safeSettings[k] ?? '');
    // Một ô của Google Sheet chứa tối đa 50.000 ký tự nên giá trị dài được chia thành nhiều dòng
    for (let pos = 0, part = 1; pos === 0 || pos < val.length; pos += 45000, part++) {
      rows.push([part === 1 ? k : k + '#' + part, "'" + val.slice(pos, pos + 45000), descriptions[k] || '']);
    }
  });
  if (rows.length > 0) replaceRows_(sheet, rows, 3);
}

/** Số tiền trong lịch sử đợt; số nhỏ hơn 1000 là cách ghi tắt theo nghìn đồng. */
function historyMoney_(value) {
  const n = Math.round(Number(value) || 0);
  return Math.abs(n) < 1000 ? n * 1000 : n;
}

/** Tab chỉ để xem: tạo nếu chưa có, đủ số dòng, rồi ghi lại toàn bộ. */
function writeViewSheet_(ss, name, headers, rows, moneyCols) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name, ss.getSheets().length);
    sheet.appendRow(headers);
    styleHeader(sheet, headers.length, '#7c2d12');
    sheet.getRange(1, 1).setNote('Web tự ghi tab này mỗi lần đồng bộ. Sửa tay ở đây sẽ bị ghi đè, hãy sửa trên web.');
  }
  const missingRows = rows.length + 1 - sheet.getMaxRows();
  if (missingRows > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missingRows);
  replaceRows_(sheet, rows, headers.length);
  if (rows.length > 0) moneyCols.forEach(col => sheet.getRange(2, col, rows.length, 1).setNumberFormat('#,##0'));
}

/** Ghi lịch sử các đợt ra hai tab dễ đọc. Dữ liệu gốc vẫn nằm trong khóa classHistoryJson của CaiDat. */
function writeHistorySheets_(ss, historyJson) {
  const history = JSON.parse(historyJson || '[]');
  if (!Array.isArray(history)) return 0;
  const batchRows = [];
  const studentRows = [];
  history.filter(Boolean).forEach(h => {
    const students = (Array.isArray(h.studentsSnapshot) ? h.studentsSnapshot : []).filter(Boolean);
    const batch = [textCell_(h.className), textCell_(h.batchLabel), textCell_(h.periodLabel)];
    let expected = 0, collected = 0, missing = 0, paidCount = 0;
    students.forEach(s => {
      const fee = historyMoney_(s.tuitionFee);
      const done = s.status === 'Đã hoàn thành';
      const paid = s.splitPaid ? historyMoney_(s.splitPaid) : (done ? fee : 0);
      const left = Math.max(0, fee - paid);
      expected += fee;
      collected += paid;
      missing += left;
      if (done) paidCount++;
      studentRows.push(batch.concat([
        textCell_(s.studentCode), textCell_(s.fullName), fee, paid, left,
        s.status || 'Chưa đóng', textCell_(s.updatedAt), textCell_(s.note), h.id || ''
      ]));
    });
    const hasList = students.length > 0;
    batchRows.push(batch.concat([
      h.startDate || '', h.endDate || '', Number(h.checkedSessions) || 0,
      hasList ? students.length : Number(h.totalStudents) || 0,
      hasList ? paidCount : Number(h.paidCount) || 0,
      hasList ? expected : historyMoney_(h.totalExpected),
      hasList ? collected : historyMoney_(h.totalCollected),
      hasList ? missing : historyMoney_(h.totalMissing),
      textCell_(h.archivedAt), h.id || ''
    ]));
  });
  writeViewSheet_(ss, SHEET_NAMES.HISTORY, [
    'Lop', 'Dot', 'KyHocPhi', 'TuNgay', 'DenNgay', 'SoBuoiDaDay', 'SiSo',
    'SoHSDaDong', 'PhaiThu', 'DaThu', 'ConThieu', 'NgayLuu', 'MaDot'
  ], batchRows, [9, 10, 11]);
  writeViewSheet_(ss, SHEET_NAMES.HISTORY_STUDENTS, [
    'Lop', 'Dot', 'KyHocPhi', 'MaHS', 'HoTen', 'HocPhi', 'DaDong', 'ConThieu',
    'TrangThai', 'NgayCapNhat', 'GhiChu', 'MaDot'
  ], studentRows, [6, 7, 8]);
  return batchRows.length;
}

/** Chạy hàm này trong Apps Script để ghi ngay lịch sử đợt đang có trong CaiDat, không cần chờ web đồng bộ. */
function ghiLichSuDot() {
  const ss = getTargetSpreadsheet();
  const settings = readSettings_(ss.getSheetByName(SHEET_NAMES.SETTINGS));
  console.log('Đã ghi ' + writeHistorySheets_(ss, settings.classHistoryJson) + ' đợt vào tab ' + SHEET_NAMES.HISTORY);
}

/**
 * Lưu ảnh biên lai Base64 lên thư mục Google Drive và trả về link hiển thị trực tiếp
 */
function saveBase64ImageToDrive(base64Data, fileName) {
  try {
    const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
    let folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(DRIVE_FOLDER_NAME);

    const parts = base64Data.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const contentType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const byteCharacters = Utilities.base64Decode(parts[1]);
    const blob = Utilities.newBlob(byteCharacters, contentType, fileName);

    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    return 'https://drive.google.com/uc?export=view&id=' + file.getId();
  } catch (e) {
    // Ô của Sheet không chứa được ảnh lớn; bỏ ảnh nhưng vẫn giữ yêu cầu của phụ huynh
    console.error(e);
    return base64Data.length < 45000 ? base64Data : '';
  }
}

function formatDateValue(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]') {
    const hours = val.getHours();
    const mins = val.getMinutes();
    const secs = val.getSeconds();
    const hasTime = (hours !== 0 || mins !== 0 || secs !== 0);
    return Utilities.formatDate(val, Session.getScriptTimeZone(), hasTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
  }
  return String(val);
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Xử lý tự động bản tin Webhook biến động số dư từ Ngân hàng (SePay, Casso, SMS/Notification Forwarder)
 */
function processIncomingBankWebhook(ss, payload) {
  const incomingList = [];

  // 1. Định dạng của SePay.vn (Hỗ trợ trực tiếp BIDV)
  if (payload.transferAmount !== undefined) {
    incomingList.push({
      transferType: String(payload.transferType || 'in'),
      amount: Number(payload.transferAmount) || 0,
      accumulated: payload.accumulated !== undefined ? Number(payload.accumulated) : null,
      gateway: String(payload.gateway || 'BIDV'),
      accountNumber: String(payload.accountNumber || payload.subAccount || payload.sub_account || '8601774789'),
      subAccount: String(payload.subAccount || payload.sub_account || ''),
      content: String(payload.content || payload.description || ''),
      refCode: String(payload.referenceCode || payload.id || ('SEPAY_' + Date.now())),
      dateStr: String(payload.transactionDate || new Date().toISOString().slice(0, 10))
    });
  }
  // 2. Định dạng của Casso.vn
  else if (Array.isArray(payload.data)) {
    payload.data.forEach(item => {
      if (Number(item.amount) > 0) {
        incomingList.push({
          amount: Number(item.amount) || 0,
          content: String(item.description || ''),
          refCode: String(item.tid || item.id || ('BANK_' + Date.now())),
          dateStr: String(item.when || new Date().toISOString().slice(0, 10))
        });
      }
    });
  }
  // 3. Định dạng Chung / SMS / Notification Forwarder / Test trên Web App
  else {
    incomingList.push({
      transferType: String(payload.transferType || 'in'),
      amount: Number(payload.amount || payload.transferAmount) || 0,
      accumulated: payload.accumulated !== undefined ? Number(payload.accumulated) : null,
      gateway: String(payload.gateway || payload.bankBin || 'BIDV'),
      accountNumber: String(payload.accountNumber || payload.bankAccountNo || payload.subAccount || '5801434567'),
      subAccount: String(payload.subAccount || payload.sub_account || ''),
      content: String(payload.content || payload.description || payload.text || ''),
      refCode: String(payload.referenceCode || ('AUTO_' + Date.now())),
      dateStr: new Date().toISOString().slice(0, 10)
    });
  }

  const shStudents = ss.getSheetByName(SHEET_NAMES.STUDENTS);
  const shTrans = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  const shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
  const shSettings = ss.getSheetByName(SHEET_NAMES.SETTINGS);

  const stValues = shStudents.getDataRange().getValues();
  const reqValues = shReq.getDataRange().getValues();
  const trValues = shTrans.getDataRange().getValues();
  const deletedKeys = {};
  if (shSettings) {
    try {
      const rawDel = getSettingValueByKey(shSettings, 'deletedTxIdsJson');
      const arrDel = rawDel ? JSON.parse(rawDel) : [];
      if (Array.isArray(arrDel)) {
        arrDel.forEach(function (k) {
          if (k) deletedKeys[String(k).trim()] = true;
        });
      }
    } catch (e) {}
  }
  const buildGasSig = function (dStr, amtVal, txt, isDraftFlag) {
    const amt = Number(amtVal) || 0;
    if (!amt) return '';
    const rawTxt = String(txt || '');
    const m = rawTxt.match(/\|\s*ND:\s*(.+)$/i) || rawTxt.match(/Tự động lưu (?:CK|GD)[^:]*:\s*(.+)$/i);
    const core = removeAccentsGas(String(m ? m[1] : rawTxt).toLowerCase())
      .replace(/\[stk\s*nhap[^\]]*\]/g, '')
      .replace(/[^a-z0-9]/g, '');
    const accTag = isDraftFlag ? 'DRAFT_' : 'MAIN_';
    return core ? 'SIG_' + accTag + String(dStr || '').slice(0, 10) + '_' + amt + '_' + core.slice(0, 48) : '';
  };
  const existingTxIds = {};
  for (let tIdx = 1; tIdx < trValues.length; tIdx++) {
    const tid = String(trValues[tIdx][0] || '').trim();
    if (tid) existingTxIds[tid] = true;
    const rowDesc = String(trValues[tIdx][5] || '');
    const rowMethod = String(trValues[tIdx][7] || '');
    const rowIsDraft = /5801434567|962478SJJ2|STK\s*Nh[aá]p/i.test(rowDesc + ' ' + rowMethod);
    const tSig = buildGasSig(formatDateValue(trValues[tIdx][1]), trValues[tIdx][4], rowDesc, rowIsDraft);
    if (tSig) existingTxIds[tSig] = true;
  }
  for (let rIdx = 1; rIdx < reqValues.length; rIdx++) {
    const rid = String(reqValues[rIdx][0] || '').trim();
    if (rid) {
      existingTxIds[rid] = true;
      const rSuffix = rid.replace(/^(?:YC_STK_SEPAY_|YC_SEPAY_|YC_STK_|YC_)+/i, '').trim();
      if (rSuffix) {
        existingTxIds['GD_' + rSuffix] = true;
        existingTxIds['GD_SEPAY_' + rSuffix] = true;
      }
    }
  }
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  const todayDate = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

  let matchedCount = 0;
  const matchedStudents = [];
  const nameStopwords = { HP: 1, HOC: 1, PHI: 1, THANG: 1, LOP: 1, CK: 1, BIDV: 1, MB: 1, VCB: 1, CHUYEN: 1, KHOAN: 1, IBFT: 1, EM: 1, PH: 1 };

  // Lưu thông báo số dư mới nhất từ SePay vào sheet CaiDat để hiển thị trên Web App
  if (incomingList.length > 0 && shSettings) {
    const latestTx = incomingList[incomingList.length - 1];
    const isLatestDraftAcc =
      /^(5801434567|962478SJJ2)$/i.test(String(latestTx.accountNumber || '').trim()) ||
      /^(5801434567|962478SJJ2)$/i.test(String(latestTx.subAccount || '').trim());
    let computedBalance = latestTx.accumulated !== undefined && latestTx.accumulated !== null ? Number(latestTx.accumulated) : null;
    if (computedBalance === null) {
      const curBal = Number(getSettingValueByKey(shSettings, 'sepayBalance') || 0);
      const delta = (latestTx.transferType === 'out' ? -1 : 1) * (Number(latestTx.amount) || 0);
      computedBalance = curBal + delta;
    }
    const alertObj = {
      id: latestTx.refCode || ('TX_' + Date.now()),
      time: nowStr,
      type: latestTx.transferType || 'in',
      rawVnd: true,
      amount: latestTx.amount || 0,
      balance: computedBalance,
      content: latestTx.content || '',
      gateway: latestTx.gateway || 'BIDV',
      accountNumber: isLatestDraftAcc ? '5801434567' : (latestTx.accountNumber || '8601774789')
    };
    upsertSettingKey(shSettings, 'lastBankAlertJson', JSON.stringify(alertObj), 'Thông báo biến động số dư gần nhất từ SePay');
    if (!isLatestDraftAcc) {
      upsertSettingKey(shSettings, 'sepayBalance', String(computedBalance), 'Số dư tài khoản ngân hàng thực tế từ SePay');
    }
  }

  incomingList.forEach(tx => {
    const txIdKey = 'GD_' + tx.refCode;
    const txDateOnly = /^\d{4}-\d{2}-\d{2}/.test(String(tx.dateStr || '')) ? String(tx.dateStr).slice(0, 10) : todayDate;
    const isDraftAcc =
      /^(5801434567|962478SJJ2)$/i.test(String(tx.accountNumber || '').trim()) ||
      /^(5801434567|962478SJJ2)$/i.test(String(tx.subAccount || '').trim());
    const incomingSig = buildGasSig(txDateOnly, tx.amount, '| ND: ' + tx.content, isDraftAcc);
    if (
      deletedKeys[txIdKey] ||
      deletedKeys['GD_SEPAY_' + tx.refCode] ||
      (incomingSig && deletedKeys[incomingSig]) ||
      existingTxIds[txIdKey] ||
      existingTxIds['GD_SEPAY_' + tx.refCode] ||
      (incomingSig && existingTxIds[incomingSig])
    ) {
      return;
    }
    existingTxIds[txIdKey] = true;
    if (incomingSig) existingTxIds[incomingSig] = true;

    const draftPrefix = isDraftAcc ? '[STK Nháp 5801434567] ' : '';
    const txMethodLabel = isDraftAcc ? 'Chuyển khoản STK Nháp' : 'Chuyển khoản STK (Tự động)';

    const cleanContent = removeAccentsGas(tx.content).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const contentForName = cleanContent.replace(/\b(HO KINH DOANH\s+|HKD\s+)?(TRUNG TAM\s+)?HUYNH THANH CHI\b/g, ' ').replace(/\s+/g, ' ').trim();
    const isOut = tx.transferType === 'out';
    let matchedRowIdx = -1;

    if (!isOut && cleanContent) {
      // Vòng 1: Khớp theo Mã HS, Họ tên đầy đủ (hỗ trợ tên ngắn >= 2 ký tự như def, Nam) hoặc SĐT
      for (let i = 1; i < stValues.length; i++) {
        const stCode = removeAccentsGas(String(stValues[i][1] || '')).toUpperCase().trim();
        const stName = removeAccentsGas(String(stValues[i][2] || '')).toUpperCase().replace(/\s+/g, ' ').trim();
        const stPhone = String(stValues[i][5] || '').replace(/[^0-9]/g, '');

        const matchByCode = stCode && stCode.length >= 3 && cleanContent.indexOf(stCode) !== -1;
        const matchByName = stName && stName.length >= 2 && !nameStopwords[stName] && (` ${contentForName} `).indexOf(` ${stName} `) !== -1;
        const matchByPhone = stPhone && stPhone.length >= 8 && cleanContent.indexOf(stPhone) !== -1;

        if (matchByCode || matchByName || matchByPhone) {
          matchedRowIdx = i;
          break;
        }
      }

      // Vòng 2: Nếu chưa khớp, thử khớp theo 2 từ cuối của tên học sinh 
      if (matchedRowIdx === -1 && contentForName) {
        for (let i = 1; i < stValues.length; i++) {
          const stName = removeAccentsGas(String(stValues[i][2] || '')).toUpperCase().replace(/\s+/g, ' ').trim();
          const words = stName.split(' ').filter(Boolean);
          if (words.length >= 2) {
            const shortName = words.slice(-2).join(' ');
            if (shortName.length >= 5 && contentForName.indexOf(shortName) !== -1) {
              matchedRowIdx = i;
              break;
            }
          }
        }
      }
    }

    if (matchedRowIdx !== -1) {
      const i = matchedRowIdx;
      const stCode = String(stValues[i][1] || '');
      const stName = String(stValues[i][2] || '');
      const stClass = String(stValues[i][3] || '');
      const stPhone = String(stValues[i][5] || '');
      const stPeriod = String(stValues[i][6] || '');
      const stFee = Number(stValues[i][7]) || 0;
      const paidAmount = tx.amount > 0 ? tx.amount : stFee;

      const rawAutoApprove = shSettings ? getSettingValueByKey(shSettings, 'autoApproveBankTransfer') : 'true';
      const isAutoApproveOn = rawAutoApprove === '' || rawAutoApprove === null || String(rawAutoApprove) !== 'false';

      if (isAutoApproveOn) {
        // 1. Chế độ Duyệt tự động BẬT + Đã có kết quả chuyển tiền thành công -> Cập nhật sang Đã hoàn thành
        shStudents.getRange(i + 1, 9).setValue('Đã hoàn thành');
        shStudents.getRange(i + 1, 11).setValue(nowStr);
        shStudents.getRange(i + 1, 12).setValue(draftPrefix + 'Đã CK thành công vào STK: +' + paidAmount.toLocaleString('vi-VN') + 'đ (' + nowStr + ')');

        // 2. Tự động lưu / cập nhật vào bảng XacNhanChuyenKhoan
        let updatedExistingReq = false;
        for (let j = 1; j < reqValues.length; j++) {
          if (String(reqValues[j][3]).toUpperCase() === stCode.toUpperCase() && String(reqValues[j][12]) === 'Chờ duyệt') {
            shReq.getRange(j + 1, 11).setValue(String(reqValues[j][10] || '') + ' • ' + draftPrefix + '✅ Đã ghi nhận tiền vào STK & duyệt tự động');
            shReq.getRange(j + 1, 13).setValue('Đã duyệt');
            shReq.getRange(j + 1, 14).setValue(nowStr);
            updatedExistingReq = true;
          }
        }
        if (!updatedExistingReq) {
          shReq.appendRow([
            'YC_STK_' + tx.refCode,
            nowStr,
            stValues[i][0] || '',
            stCode,
            stName,
            stClass,
            stPeriod,
            paidAmount,
            "'" + stPhone,
            isDraftAcc ? 'Chuyển khoản STK Nháp' : 'Chuyển khoản STK tự động',
            draftPrefix + '✅ Đã ghi nhận tiền vào STK | ND CK: ' + tx.content,
            '',
            'Đã duyệt',
            nowStr
          ]);
        }

        // 3. Tự động lưu vào Sổ Thu Chi
        shTrans.appendRow([
          'GD_' + tx.refCode,
          String(tx.dateStr || '').trim() || txDateOnly,
          'Thu',
          'Thu học phí',
          paidAmount,
          draftPrefix + 'Tự động lưu CK vào STK: ' + stCode + ' - ' + stName + ' (' + stPeriod + ') | ND: ' + tx.content,
          stCode,
          txMethodLabel,
          '',
          'Tự động từ STK (SePay)'
        ]);
      } else {
        // Chế độ Duyệt tự động TẮT -> Ghi nhận kết quả chuyển tiền thành công nhưng giữ ở trạng thái Chờ duyệt để Quản lý bấm Duyệt
        const curStatus = String(stValues[i][8] || '');
        if (curStatus !== 'Đã hoàn thành') {
          shStudents.getRange(i + 1, 9).setValue('Chờ duyệt');
        }
        shStudents.getRange(i + 1, 11).setValue(nowStr);
        shStudents.getRange(i + 1, 12).setValue(draftPrefix + '✅ Đã ghi nhận CK +' + paidAmount.toLocaleString('vi-VN') + 'đ vào STK — Chờ Quản lý duyệt');

        let updatedPending = false;
        for (let j = 1; j < reqValues.length; j++) {
          if (String(reqValues[j][3]).toUpperCase() === stCode.toUpperCase() && String(reqValues[j][12]) === 'Chờ duyệt') {
            const curNote = String(reqValues[j][10] || '');
            if (curNote.indexOf('Đã ghi nhận chuyển tiền thành công vào STK') === -1) {
              shReq.getRange(j + 1, 11).setValue(curNote + ' • ' + draftPrefix + '✅ Đã ghi nhận chuyển tiền thành công vào STK');
            }
            updatedPending = true;
          }
        }
        if (!updatedPending) {
          shReq.appendRow([
            'YC_STK_' + tx.refCode,
            nowStr,
            stValues[i][0] || '',
            stCode,
            stName,
            stClass,
            stPeriod,
            paidAmount,
            "'" + stPhone,
            isDraftAcc ? 'Chuyển khoản STK Nháp' : 'Chuyển khoản STK (SePay)',
            draftPrefix + '✅ Đã ghi nhận chuyển tiền thành công vào STK | ND: ' + tx.content + ' — Chờ Quản lý duyệt',
            '',
            'Chờ duyệt',
            ''
          ]);
        }
      }

      matchedCount++;
      matchedStudents.push(stCode + ' - ' + stName);
    } else {
      // Ngay cả khi nội dung CK chưa khớp Mã HS có sẵn, vẫn TỰ ĐỘNG LƯU giao dịch vào Sổ Thu Chi để không bỏ sót bất kỳ khoản chuyển khoản nào vào STK
      const txAmount = Number(tx.amount) || 0;
      if (txAmount > 0) {
        shTrans.appendRow([
          'GD_' + tx.refCode,
          String(tx.dateStr || '').trim() || txDateOnly,
          isOut ? 'Chi' : 'Thu',
          isOut ? 'Khác' : 'Thu học phí',
          txAmount,
          draftPrefix + 'Tự động lưu GD từ STK (' + (isDraftAcc ? '5801434567' : (tx.accountNumber || '8601774789')) + '): ' + (tx.content || 'Chuyển khoản ngân hàng'),
          '',
          txMethodLabel,
          '',
          'Tự động từ STK (SePay)'
        ]);
      }
    }
  });

  return {
    matchedCount: matchedCount,
    matchedStudents: matchedStudents,
    message:
      matchedCount > 0
        ? 'Đã tự động lưu thông tin & xác nhận hoàn thành học phí cho: ' + matchedStudents.join(', ')
        : 'Đã tự động lưu giao dịch chuyển khoản từ STK vào Sổ Thu - Chi.'
  };
}

function getSettingValueByKey(shSettings, key) {
  return String(readSettings_(shSettings)[key] || '').trim();
}

function upsertSettingKey(shSettings, key, val, desc) {
  const rows = shSettings.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === key) {
      shSettings.getRange(i + 1, 2).setValue("'" + String(val));
      return;
    }
  }
  shSettings.appendRow([key, "'" + String(val), desc || '']);
}

function removeAccentsGas(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Chủ động đọc danh sách giao dịch thực tế từ SePay REST API (tránh lỗi Google Apps Script redirect 302 khi nhận Webhook)
 */
function pullSepayApiTransactions(ss, tokenOverride, useThrottle) {
  const shSettings = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (!shSettings) return { ok: false, skipped: true };
  const token = String(tokenOverride || props_().getProperty('SEPAY_API_TOKEN') || '').trim();
  if (!token) {
    return { ok: false, skipped: true, error: 'Chưa nhập SePay API Token' };
  }

  if (useThrottle) {
    try {
      const cache = CacheService.getScriptCache();
      if (cache.get('SEPAY_LAST_PULL_LOCK')) {
        return { ok: true, throttled: true, ingestedCount: 0 };
      }
      cache.put('SEPAY_LAST_PULL_LOCK', '1', 10);
    } catch (e) {}
  }

  const endpoints = [
    'https://my.sepay.vn/userapi/transactions/list?limit=25',
    'https://userapi.sepay.vn/v2/transactions?per_page=25'
  ];

  let list = null;
  let lastErr = '';
  for (let idx = 0; idx < endpoints.length; idx++) {
    try {
      const resp = UrlFetchApp.fetch(endpoints[idx], {
        method: 'get',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json'
        },
        muteHttpExceptions: true
      });
      const code = resp.getResponseCode();
      if (code === 200) {
        const parsed = JSON.parse(resp.getContentText() || '{}');
        const arr = parsed.transactions || parsed.data || [];
        if (Array.isArray(arr)) {
          list = arr;
          break;
        }
      } else {
        lastErr = 'HTTP ' + code;
      }
    } catch (fetchErr) {
      lastErr = fetchErr.toString();
    }
  }

  if (!list) {
    return { ok: false, error: 'Không kết nối được API SePay (' + (lastErr || 'Kiểm tra lại API Token') + ')' };
  }

  const shTrans = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  const trValues = shTrans ? shTrans.getDataRange().getValues() : [];
  const shReq = ss.getSheetByName(SHEET_NAMES.PAYMENT_REQUESTS);
  const reqValues = shReq ? shReq.getDataRange().getValues() : [];
  const seenIds = {};
  for (let i = 1; i < trValues.length; i++) {
    const tid = String(trValues[i][0] || '').trim();
    if (tid) seenIds[tid] = true;
  }
  for (let j = 1; j < reqValues.length; j++) {
    const rid = String(reqValues[j][0] || '').trim();
    if (rid) {
      seenIds[rid] = true;
      const rSuffix = rid.replace(/^(?:YC_STK_SEPAY_|YC_SEPAY_|YC_STK_|YC_)+/i, '').trim();
      if (rSuffix) {
        seenIds['GD_' + rSuffix] = true;
        seenIds['GD_SEPAY_' + rSuffix] = true;
      }
    }
  }
  try {
    const rawDel = getSettingValueByKey(shSettings, 'deletedTxIdsJson');
    const arrDel = rawDel ? JSON.parse(rawDel) : [];
    if (Array.isArray(arrDel)) {
      arrDel.forEach(function (k) {
        if (k) seenIds[String(k).trim()] = true;
      });
    }
  } catch (e) {}

  const chronological = list.slice().reverse();
  let ingestedCount = 0;
  for (let k = 0; k < chronological.length; k++) {
    const item = chronological[k] || {};
    const rawId = String(item.id || item.reference_number || item.referenceCode || '').trim();
    const rawRef = String(item.reference_number || item.referenceCode || '').trim();
    if (!rawId) continue;
    const refCode = 'SEPAY_' + rawId;
    if (
      seenIds['GD_' + refCode] ||
      seenIds['GD_SEPAY_' + rawId] ||
      seenIds['GD_' + rawId] ||
      (rawRef && (seenIds['GD_' + rawRef] || seenIds['GD_SEPAY_' + rawRef]))
    ) {
      continue;
    }

    const amtIn = Number(String(item.amount_in || '0').replace(/\.\d{1,2}$/, '')) || 0;
    const amtOut = Number(String(item.amount_out || '0').replace(/\.\d{1,2}$/, '')) || 0;
    const directAmt = Number(String(item.transferAmount || item.amount || '0').replace(/\.\d{1,2}$/, '')) || 0;
    const isOut = (amtOut > 0 && amtIn === 0) || String(item.transferType || '').toLowerCase() === 'out';
    const finalAmt = amtIn > 0 ? amtIn : (amtOut > 0 ? amtOut : directAmt);
    if (finalAmt <= 0) continue;

    const accumRaw = item.accumulated !== undefined && item.accumulated !== null
      ? Number(String(item.accumulated).replace(/\.\d{1,2}$/, ''))
      : undefined;

    processIncomingBankWebhook(ss, {
      transferType: isOut ? 'out' : 'in',
      transferAmount: finalAmt,
      accumulated: isFinite(accumRaw) ? accumRaw : undefined,
      gateway: item.bank_brand_name || item.gateway || 'BIDV',
      accountNumber: item.account_number || item.accountNumber || item.sub_account || '',
      subAccount: item.sub_account || item.subAccount || '',
      content: item.transaction_content || item.content || item.description || '',
      referenceCode: refCode,
      transactionDate: item.transaction_date || item.transactionDate || ''
    });
    seenIds['GD_' + refCode] = true;
    ingestedCount++;
  }

  return { ok: true, ingestedCount: ingestedCount };
}
