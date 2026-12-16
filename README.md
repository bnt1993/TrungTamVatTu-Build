# Trung tâm Vật tư 3.7.2 · Windows x64

Mở [Hướng dẫn khôi phục admin và chuyển kho](RECOVERY-372.md) trước khi nâng cấp máy chính. Tài liệu cũng có trong mục Artifacts của bản đóng gói.

## Đóng gói trên CircleCI

- Dự án dùng nhánh main, workflow desktop-372, job windows-x64. Gói nguồn được đối chiếu với SHA-256 trong .circleci/source.json. Không đưa dữ liệu kho, khóa hoặc thông tin đăng nhập vào repo.
- Chạy kiểm thử khôi phục trên dữ liệu giả, kiểm thử API và Excel, xác minh phiên bản, thử khởi động và chuyển thư mục với hai hồ sơ thử nghiệm.
- Khi thành công, mở Artifacts → V3.7.2-Windows-x64 để tải TrungTamVatTu.Desktop.exe, SHA256.txt và RECOVERY-372.md. Bản Desktop cần WebView2 trên Windows và chưa ký số.
