# Trung tâm Vật tư V3.7.9

## Trước khi nâng cấp

1. Trên Máy chính đang chạy phiên bản cũ, ngừng nhập liệu, sao lưu, xác nhận bản sao đọc được và lưu riêng EXE cũ. Giữ bản sao trước nâng cấp để có thể quay lại. Không chép đè kho đang chạy.
2. IT kiểm tra nguồn tải, đối chiếu SHA-256 với kết quả build tin cậy, kiểm tra chữ ký nếu có và quét tệp trên Windows. Mã băm trong cùng gói giúp phát hiện tệp khác bản build. Xác nhận nguồn phát hành độc lập trước khi chạy.
3. Trên máy lưu kho, dùng NTFS. Kiểm tra quyền thư mục dữ liệu, SaoLuu, khóa Web Push, ảnh, bản sao mạng và %ProgramData%\BNT Works\TrungTamVatTu. Chỉ cấp quyền sửa cho nhóm vận hành được chỉ định, SYSTEM và Administrators. Bỏ quyền rộng cho Everyone, Users, Authenticated Users và Guests. Kiểm tra quyền kế thừa và các quyền riêng của tệp cũ. Cấp quyền trực tiếp cho nhóm vận hành trước khi đổi ACL để tránh mất quyền khi chuyển tài khoản Windows.
4. Với kho cũ, không cần đổi quyền nhóm trên `data.db`, `data.db-wal`, `data.db-shm` hoặc `data.db-journal` để qua bước kiểm tra khởi động. Ứng dụng không tự cấp quyền đọc ghi. Giữ các tệp này cùng nhau. Nếu Windows từ chối mở tệp, kiểm tra quyền của tài khoản chạy kho. Ứng dụng vẫn từ chối liên kết và bảo vệ kho mới, hồ sơ ứng dụng, khóa Web Push khi dùng HTTPS và thư mục sao lưu mặc định.
5. Cập nhật đồng bộ Máy chính và các máy trạm. Nếu ứng dụng đề nghị tạo kho mới trong khi đã có dữ liệu, chọn **Không** và đối chiếu lại vị trí kho. Xem thêm RECOVERY-377.md. Sau nâng cấp, đăng nhập kiểm tra tồn, ảnh, phiếu, sao lưu và phân quyền trước khi cho nhập liệu trở lại.

## Kết nối

**Máy chính** có thể chạy ngay khi để trống ô địa chỉ HTTPS. Máy chính vẫn dùng kho hiện có, hỗ trợ chạy nền và sao lưu. Khi để trống, kho chỉ hoạt động trên máy này. Chế độ **Chạy riêng trên máy này** cũng dùng kết nối nội bộ.

Nếu đã chia sẻ kho ở phiên bản trước, sau khi nâng cấp hãy nhập lại địa chỉ HTTPS một lần trong **Đổi kết nối → Máy chính**. Cấu hình cũ chỉ ghi `host` sẽ mở kho cục bộ. Ứng dụng không đọc địa chỉ từ biến môi trường Windows nữa.

**Chia sẻ qua LAN** yêu cầu proxy HTTPS chạy trên chính máy lưu kho, chứng chỉ hợp lệ được các máy trạm tin cậy và tên máy chủ do IT quản lý. Không còn dò máy qua UDP hoặc đăng nhập từ xa bằng HTTP. Chuẩn bị proxy trước khi dừng bản cũ.

1. Trỏ DNS nội bộ của kho về Máy chính. Chỉ cho phép máy trạm được duyệt kết nối cổng HTTPS. Đóng luật mở cổng TCP 3000 và UDP 31735 từ mạng nếu đã dùng trước đây.
2. Proxy chỉ nhận đúng tên kho, chuyển yêu cầu đến 127.0.0.1:3000. Giữ Host và Origin, ghi đè X-Forwarded-For bằng IP máy trạm, hỗ trợ kết nối sự kiện dài, thời gian nhập và tải lên ít nhất 61 MiB. Không ghi cookie, mật khẩu, nội dung biểu mẫu hay tệp vào log. Ví dụ Caddyfile dùng chứng chỉ do IT cung cấp. Thay tất cả tên máy và đường dẫn mẫu.

```caddyfile
https://kho.example.com {
    tls C:/KhoTLS/kho.crt C:/KhoTLS/kho.key
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Forwarded-For {remote_host}
    }
}
```

3. Chọn **Máy chính**, nhập địa chỉ HTTPS gốc vào ô địa chỉ chia sẻ, chẳng hạn `https://kho.example.com`. Nhấn **Tiếp tục**. Nếu đang thay đổi kết nối, mở lại ứng dụng.

4. Từ máy trạm kiểm tra https://kho.example.com/health trả phiên bản 3.7.9 và chứng chỉ hợp lệ. Chọn **Máy trạm**, nhập cùng địa chỉ gốc HTTPS. Thay địa chỉ HTTP cũ. Không bỏ qua cảnh báo chứng chỉ. Kiểm tra thông báo trên máy trạm sau khi chuyển địa chỉ. Chỉ chạy một Máy chính.

## Tài khoản

- Quản trị toàn kho có thể nhập các tiền tố Bin như 0101,0102 hoặc đánh dấu **Cấp quyền truy cập toàn kho**. Kiểm tra riêng tùy chọn xem lịch sử yêu cầu của tất cả người dùng. Tài khoản có giới hạn Bin không quản lý tài khoản và nhật ký toàn kho.
- Khi tạo tài khoản hoặc đặt lại mật khẩu, giao diện chỉ hiện mật khẩu tạm một lần. Xác minh danh tính và gửi riêng cho từng người. Đóng hộp thoại sau khi giao. Nếu mất mật khẩu tạm, đặt lại để cấp mật khẩu khác. Hạn dùng 24 giờ và bắt buộc đổi khi đăng nhập. Rà soát các tài khoản cũ chưa đổi mật khẩu, cấp lại nếu từng dùng mật khẩu chung.
- Khi nhập Excel nhân viên, tối đa 2.000 dòng dữ liệu. ID mới cần phạm vi Bin hoặc TOÀN KHO. Nên để trống mật khẩu để nhận mật khẩu ngẫu nhiên. Nếu tự nhập, dùng ít nhất 8 ký tự, tối đa 72 byte UTF-8, có chữ hoa, số và ký tự đặc biệt. ID cũ giữ nguyên tên, chức danh, khu vực khi ô tương ứng trống. Cột mật khẩu không đổi thông tin đăng nhập của ID cũ.
- Đăng nhập sai nhiều lần có thể phải chờ tối đa 10 phút. Không chia sẻ tài khoản. Khi rời máy hãy đăng xuất và khóa Windows.

## Lịch sử tìm kiếm

Lượt tìm hết hạn sau 30 ngày kể từ lần tìm gần nhất, kể cả lượt ghim. Máy chủ loại lượt hết hạn khỏi kết quả ngay khi đọc và dọn dữ liệu khi khởi động, khi ghi lịch sử và mỗi giờ. Không xóa yêu cầu, tồn kho hay nhật ký hoạt động.

## Nhập và xuất dữ liệu

- Quản trị hoặc Thủ kho toàn kho chọn **Nhập dữ liệu → Nhập dữ liệu giá**. Nhập tệp Excel gồm **Mã SAP** và **Giá**. Việc cập nhật áp dụng cho mọi vị trí của mã SAP. Quản trị cấp riêng quyền xem và xuất giá. Chỉ quản trị toàn kho được tải lại phiên nhập giá.

- Ưu tiên XLSX chỉ chứa dữ liệu. Bỏ macro, ActiveX và đối tượng nhúng. Giới hạn mỗi tệp 30 MiB, tối đa 10 tệp và 60 MiB cho một lượt nhập nhiều tệp. Mỗi XLSX tối đa 256 MiB sau giải nén. Lưu riêng bản gốc và kiểm tra nội dung trước khi nhập.
- Windows dùng AMSI để yêu cầu quét tệp nhập. Mặc định vẫn kiểm tra định dạng khi dịch vụ quét không khả dụng. Đặt BNT_REQUIRE_AMSI=1 cho tài khoản chạy ứng dụng để từ chối nhập khi không gọi được dịch vụ. Khởi động lại, kiểm tra bằng tệp sạch. Duy trì phần mềm chống mã độc và cập nhật Windows, WebView2. XLS cũ không có cấu trúc ZIP của XLSX. Không mở tệp không rõ nguồn gốc.
- Danh sách phiếu hiển thị theo trang 50 dòng. Lời gọi không phân trang giới hạn 1.000 phiếu. Xuất Excel tối đa 20.000 phiếu mỗi lần. Nếu vượt ngưỡng, lọc theo ngày hoặc trạng thái rồi xuất từng phần. Hệ thống báo lỗi khi vượt ngưỡng để tránh mất dòng âm thầm.
- Nếu cần quay về bản cũ, dừng nhập, sao lưu trạng thái hiện tại rồi nhờ IT kiểm tra và khôi phục bản sao trước nâng cấp vào thư mục riêng. Đối chiếu các giao dịch phát sinh sau thời điểm sao lưu trước khi chuyển lại.

## Tham khảo kỹ thuật cho IT

- [Caddy hướng dẫn cấu hình proxy và trường chuyển tiếp](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults), [cấu hình chứng chỉ](https://caddyserver.com/docs/caddyfile/directives/tls).
- [Microsoft mô tả kết quả quét AMSI](https://learn.microsoft.com/en-us/windows/win32/api/amsi/ne-amsi-amsi_result).
- [OWASP khuyến nghị kiểm tra tệp tải lên](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html#file-content-validation) và [bảo vệ kết nối](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html#use-tls-for-all-pages).
