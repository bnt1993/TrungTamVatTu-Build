# Trung tâm Vật tư 3.7.3 · Windows x64

Mở [Hướng dẫn khôi phục admin và chuyển kho](RECOVERY-372.md) trước khi nâng cấp máy chính. Tài liệu cũng có trong mục Artifacts của bản đóng gói.

[Tải hướng dẫn User V3.7.2 có hình minh họa (PDF)](docs/Huong-dan-User-Trung-Tam-Vat-Tu-V3.7.2.pdf)

## Thay đổi trong V3.7.3

- Khi Thủ kho xác nhận transfer, Thủ kho chỉ còn nút **Xóa** trên dòng đó. Mọi lần Thủ kho xóa đều cần lý do. Người tạo xem **Đã xóa** và lý do trong lịch sử, phiếu QR và Excel. Xóa phiếu không hoàn tác giao dịch SAP.
- Âm báo yêu cầu mới gồm bốn nốt, dài khoảng hai giây trên Desktop và web. Trên trình duyệt, tương tác với trang sau khi đăng nhập để bật âm thanh.
- Nhấp đúp vào dòng tồn kho không mở chi tiết. Dùng chuột phải và chọn **Chi tiết vật tư**. Nhấp đúp vào mã SAP vẫn mở mẫu yêu cầu.
- Hai thẻ **Lịch sử sử dụng** tính riêng từng đơn vị trong phạm vi được cấp. Mức dùng tháng bằng tổng trị tuyệt đối lượng xuất 201 trong 12 tháng đến hôm nay theo giờ Việt Nam chia 12. Số ngày còn lại bằng tồn hiện tại chia cho mức dùng mỗi ngày của cùng kỳ. Thiếu tồn hoặc chưa có lượng xuất thì chưa thể ước tính. Hai thẻ không thay đổi theo bộ lọc bảng.
- Sao lưu kho trước khi nâng cấp và cập nhật đồng bộ máy chính, máy trạm. Khi mở kho, ứng dụng tự thêm các trường lưu thông tin xóa. Các phiếu đã xóa vĩnh viễn trước đây không được khôi phục.

## Đóng gói trên CircleCI

- Dự án dùng nhánh main, workflow desktop-373, job windows-x64. Gói nguồn được đối chiếu với SHA-256 trong .circleci/source.json. Không đưa dữ liệu kho, khóa hoặc thông tin đăng nhập vào repo.
- Chạy kiểm thử khôi phục trên dữ liệu giả, kiểm thử API và Excel, xác minh phiên bản, thử khởi động và chuyển thư mục với hai hồ sơ thử nghiệm.
- Khi thành công, mở Artifacts → V3.7.3-Windows-x64 để tải TrungTamVatTu.Desktop.exe, SHA256.txt và RECOVERY-372.md. Bản Desktop cần WebView2 trên Windows và chưa ký số.
