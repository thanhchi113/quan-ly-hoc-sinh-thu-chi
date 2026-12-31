# Hướng dẫn cài đặt và cập nhật máy chủ (Apps Script)

Làm lần lượt từ trên xuống. Nên làm liền một mạch, vào lúc không có phụ huynh đang đóng tiền: từ bước 3 đến hết bước 5, web chưa đồng bộ được với Google Sheet. Dữ liệu trong trình duyệt của bạn vẫn còn nguyên trong lúc đó.

## 1. Sao lưu

1. Mở web trên máy bạn dùng hằng ngày, đăng nhập Quản lý, vào **Cài đặt** và tải file sao lưu về máy.
2. Mở Google Sheet, chọn **Tệp → Tạo bản sao**. Giữ bản sao ở chế độ riêng tư.

Cần file sao lưu của web vì Google Sheet không chứa đủ mọi chi tiết, ví dụ các lần đóng tiền chia nhỏ.

## 2. Khóa quyền xem Google Sheet

1. Trong Google Sheet, bấm **Chia sẻ**.
2. Ở mục **Quyền truy cập chung**, đổi "Bất kỳ ai có đường liên kết" thành **Bị hạn chế**.
3. Giữ nguyên những tài khoản được chia sẻ đích danh mà bạn nhận ra, chẳng hạn tài khoản của SePay. Gỡ tài khoản lạ.

## 3. Thay mã Apps Script

1. Trong Google Sheet, chọn **Tiện ích mở rộng → Apps Script**.
2. Mở file `Code.gs`, xóa hết mã cũ, dán toàn bộ nội dung file `google-apps-script/Code.gs` của dự án này rồi bấm **Lưu**.
3. Ở thanh công cụ phía trên, chọn hàm `setupSheets` rồi bấm **Chạy**. Nếu Google hỏi quyền, chọn tài khoản của bạn và cho phép.

Bước này chuyển token SePay khỏi Sheet `CaiDat` và xóa mật khẩu cũ khỏi đó. Mật khẩu cũ không dùng lại được nữa.

## 4. Cập nhật bản triển khai, giữ nguyên link

1. Bấm **Triển khai → Quản lý các bản triển khai**.
2. Chọn bản triển khai có link trùng với link trong phần **Cài đặt** của web, rồi bấm biểu tượng **bút chì**.
3. Ở mục **Phiên bản**, chọn **Phiên bản mới**. Kiểm tra: **Thực thi với tư cách** là *Tôi*, **Người có quyền truy cập** là *Bất kỳ ai*. Bấm **Triển khai**.
4. Với **mọi bản triển khai khác** trong danh sách, bấm biểu tượng **Lưu trữ**. Bản cũ vẫn chạy mã cũ, nên để lại là vẫn hở.

Mục "Bất kỳ ai" là bắt buộc để phụ huynh tra cứu được. Máy chủ tự từ chối người chưa đăng nhập.

## 5. Đưa bản web mới lên và đặt mật khẩu

1. Đưa bản web mới lên GitHub, đợi vài phút rồi mở web và bấm **Ctrl + F5**.
2. Vào **Quản lý → Quên mật khẩu → Gửi mã về email**. Mã 8 số được gửi về email của chủ hệ thống. Nếu không thấy, hãy xem mục Thư rác.
3. Nhập mã và mật khẩu mới, ít nhất 8 ký tự. Đừng dùng lại mật khẩu của nơi khác.
4. Nếu web hỏi chọn bản dữ liệu, hãy so số học sinh và giờ lưu của hai bên. Trên máy bạn dùng hằng ngày, thường nên giữ dữ liệu của máy (bấm **Hủy**).

## 6. Đổi token SePay

Token cũ từng nằm trên Sheet nên cần thay.

1. Vào my.sepay.vn, tạo API Token mới và xóa token cũ.
2. Trên web, mở phần kết nối SePay, dán token mới rồi bấm lưu. Token được gửi thẳng lên máy chủ, không lưu trong trình duyệt.

Nếu bạn chỉ dùng tính năng "Tích hợp Google Sheets" của SePay và không dùng API Token, chỉ cần xóa token cũ.

## 7. Webhook (bỏ qua nếu không dùng)

Chỉ làm bước này nếu SePay, Casso hoặc SMS Forwarder đang gọi thẳng vào link Apps Script.

1. Trong Apps Script, chọn hàm `xemMaWebhook` rồi bấm **Chạy**.
2. Chép phần `?key=...` hiện trong **Nhật ký thực thi** và thêm vào cuối link webhook, ngay sau `/exec`.
3. Không gửi link có mã này cho ai.

## 8. Kiểm tra

- [ ] Mở link Apps Script (đuôi `/exec`) bằng cửa sổ ẩn danh: chỉ thấy `"code":"UNAUTHORIZED"`, không có dữ liệu học sinh.
- [ ] Đăng nhập Quản lý bằng mật khẩu mới: đủ số học sinh.
- [ ] Sửa một ghi chú rồi bấm đồng bộ: Google Sheet đổi theo.
- [ ] Trên điện thoại chưa đăng nhập, tra bằng mã học sinh: tên viết tắt và học phí.
- [ ] Tra bằng số điện thoại phụ huynh: đủ tên, lịch học, bài tập và chuyên cần.
- [ ] Bấm thanh toán: mã QR đúng số tài khoản và số tiền.

## Khi gặp trục trặc

| Hiện tượng | Cách xử lý |
| --- | --- |
| "Apps Script chưa được cập nhật bản mới" | Làm lại bước 4, nhớ chọn **Phiên bản mới** trên đúng link. |
| "Nhập sai quá nhiều lần" | Đợi 15 phút hoặc dùng **Quên mật khẩu**. |
| Không nhận được mã | Xem Thư rác. Mỗi giờ gửi được tối đa 5 mã. Nếu vẫn không có, chạy hàm `guiThuMaDatLai` trong Apps Script và cho phép quyền gửi email khi được hỏi. |
| "Số học sinh giảm bất thường" | Máy này đang có ít học sinh hơn Sheet nhiều. Nếu không phải do bạn xóa, bấm Hủy, rồi vào Cài đặt và bấm **Tải lại dữ liệu**. |
| Phụ huynh tra số điện thoại không ra | Số đó chưa có ở cột SĐT phụ huynh. Nhập số trong hồ sơ học sinh rồi đồng bộ. |

## Xem dữ liệu trên Google Sheet

| Tab | Nội dung |
| --- | --- |
| `SoThuChi` | Mọi khoản thu và chi. |
| `LichSuDot` | Mỗi đợt đã lưu một dòng: lớp, ngày học, sĩ số, phải thu, đã thu, còn thiếu. |
| `LichSuDot_HocSinh` | Từng học sinh trong từng đợt đã lưu. |

Web tự ghi các tab này mỗi lần đồng bộ. Hai tab lịch sử chỉ để xem: hãy sửa trên web, vì sửa tay trên Sheet sẽ bị ghi đè. Muốn ghi lại lịch sử ngay, chạy hàm `ghiLichSuDot` trong Apps Script.

## Từ nay cần nhớ

- Phiên đăng nhập kéo dài 12 giờ. Đăng nhập cần có mạng.
- Đổi mật khẩu trong **Cài đặt** sẽ đăng xuất mọi thiết bị khác.
- Sửa `Code.gs` xong phải triển khai **Phiên bản mới** thì thay đổi mới có hiệu lực.
- Đổi sang máy khác thì đăng nhập để tải dữ liệu từ Sheet. Nếu cần đủ mọi chi tiết, hãy khôi phục từ file sao lưu.
