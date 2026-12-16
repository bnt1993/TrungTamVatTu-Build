# Trung tâm Vật tư 3.7.1 · BNT Works

Bản đóng gói Windows x64 cho CircleCI. Giữ kho ở chế độ **Private** và giới hạn quyền của CircleCI ở kho này. Không đưa bảng tính, cơ sở dữ liệu thật hoặc khóa ký vào dự án.

## Đóng gói

1. Chọn kho này trong CircleCI và dùng cấu hình sẵn có tại `.circleci/config.yml` trên nhánh `main`.
2. Chạy pipeline **desktop-371** trên `main`. Job **windows-x64** kiểm tra tệp nguồn, biên dịch Rust, kiểm thử API xuất Excel, tạo ứng dụng .NET và khởi động thử hai lần trên dữ liệu tạm.
3. Khi job thành công, mở **Artifacts → V3.7.1-Windows-x64** để tải `TrungTamVatTu.Desktop.exe` và `SHA256.txt`. Đối chiếu mã bằng `Get-FileHash .\TrungTamVatTu.Desktop.exe -Algorithm SHA256`.

## Phạm vi

Bản chụp mã nguồn của PR 15. Tệp `.circleci/source.json` ghi mã commit gốc và SHA-256 của từng tệp đầu vào. Mỗi lần cập nhật nguồn cần kiểm tra lại danh sách và các mã này. Bản build cần WebView2 Runtime trên máy chạy và không có chữ ký số. Sao lưu kho và cập nhật máy chủ trước máy trạm.
