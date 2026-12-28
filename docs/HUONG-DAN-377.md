# Trung tâm Vật tư V4.1.0

## Trước khi nâng cấp

1. Trên Máy chính đang chạy phiên bản cũ, ngừng nhập liệu, sao lưu, xác nhận bản sao đọc được và lưu riêng EXE cũ. Giữ bản sao trước nâng cấp để có thể quay lại. Không chép đè kho đang chạy.
2. IT kiểm tra nguồn tải, đối chiếu SHA-256 với kết quả build tin cậy, kiểm tra chữ ký nếu có và quét tệp trên Windows. Mã băm trong cùng gói giúp phát hiện tệp khác bản build. Xác nhận nguồn phát hành độc lập trước khi chạy.
3. Trên máy lưu kho, dùng NTFS. Kiểm tra quyền thư mục dữ liệu, SaoLuu, khóa Web Push, ảnh, bản sao mạng và %ProgramData%\BNT Works\TrungTamVatTu. Chỉ cấp quyền sửa cho nhóm vận hành được chỉ định, SYSTEM và Administrators. Bỏ quyền rộng cho Everyone, Users, Authenticated Users và Guests. Kiểm tra quyền kế thừa và các quyền riêng của tệp cũ. Cấp quyền trực tiếp cho nhóm vận hành trước khi đổi ACL để tránh mất quyền khi chuyển tài khoản Windows.
4. Với kho cũ, không cần đổi quyền nhóm trên `data.db`, `data.db-wal`, `data.db-shm` hoặc `data.db-journal` để qua bước kiểm tra khởi động. Ứng dụng không tự cấp quyền đọc ghi. Giữ các tệp này cùng nhau. Nếu Windows từ chối mở tệp, kiểm tra quyền của tài khoản chạy kho. Ứng dụng vẫn từ chối liên kết và bảo vệ kho mới, hồ sơ ứng dụng, khóa Web Push khi dùng HTTPS và thư mục sao lưu mặc định.
5. Cập nhật đồng bộ Máy chính và các máy trạm. Nếu ứng dụng đề nghị tạo kho mới trong khi đã có dữ liệu, chọn **Không** và đối chiếu lại vị trí kho. Xem thêm RECOVERY-377.md. Sau nâng cấp, đăng nhập kiểm tra tồn, ảnh, phiếu, sao lưu và phân quyền trước khi cho nhập liệu trở lại.

## Kết nối

### Truy cập bằng Edge hoặc Chrome qua địa chỉ Máy chính

1. Dừng bản cũ trong khay hệ thống, mở bản mới trên máy đang giữ kho. Chọn **Đổi kết nối → Máy chính**, để trống ô địa chỉ HTTPS, tích **Cho phép truy cập bằng trình duyệt (HTTP nội bộ)** rồi nhấn **Tiếp tục**. Đọc cảnh báo và chỉ đồng ý nếu mạng nội bộ được công ty cho phép. Mở lại ứng dụng.
2. Nhấp phải biểu tượng khay hệ thống, chọn **Sao chép địa chỉ web**. Nếu có nhiều card mạng, xem **Địa chỉ máy chủ** và chọn IP mà máy trạm truy cập được. Luôn để Máy chính chạy.
3. Trên máy người dùng, dán cả đường dẫn vào Edge hoặc Chrome, ví dụ http://192.168.1.20:3000 rồi đăng nhập bằng tài khoản kho. Không cần cài EXE trên máy dùng trình duyệt. Dùng IP của Máy chính hiện tại, gồm cả http:// và cổng 3000.
4. Nếu IP Máy chính thay đổi, lấy và gửi lại đường dẫn mới. Để khỏi phải gửi lại, nhờ IT cố định IP (DHCP reservation), hoặc dùng **Sao chép địa chỉ theo tên máy**, ví dụ http://kho-lx02:3000. Cách dùng tên cần mạng công ty phân giải được tên máy; thử trước bằng đường dẫn có đuôi /health trong **Kiểm tra LAN**. Máy chính cập nhật địa chỉ khi đang chạy. Nếu chỉ máy khác không truy cập được, kiểm tra kết nối TCP 3000 và chính sách mạng với IT. Nếu máy báo chưa bật truy cập web, kiểm tra lại tùy chọn ở bước 1 và bảo đảm đã thoát hẳn bản cũ.

**Phạm vi chia sẻ**. Tùy chọn web mặc định tắt. HTTP không mã hóa mật khẩu, phiên đăng nhập hay dữ liệu. Chỉ cho phép các máy cần dùng trên mạng nội bộ tin cậy. Không chuyển tiếp cổng ra Internet. Khi cần mã hóa, dùng ứng dụng EXE hoặc proxy HTTPS do IT quản lý. Để tắt web, bỏ tích tùy chọn và mở lại Máy chính. EXE vẫn dùng kết nối mã hóa trên cùng cổng.

### Kiểm tra khi Máy chính vào được nhưng máy khác không vào được

1. Trên Máy chính mở **Kiểm tra LAN** từ thanh công cụ hoặc khay hệ thống. Giữ cửa sổ này mở. Khi đã bật web, màn hình cập nhật mỗi hai giây.
2. Từ một máy khác mở đúng đường dẫn có đuôi /health trong cửa sổ. Đối chiếu thời điểm vừa thử với các mốc hiển thị. Các mốc là lần gần nhất từ bất kỳ máy khác nào, không lưu lịch sử địa chỉ hay nội dung yêu cầu.
3. Nếu không có mốc nào thay đổi, kiểm tra đúng IP và thử lại bằng một cửa sổ mới. Nhờ IT kiểm tra đường mạng và quyền nhận TCP 3000 từ các máy trạm được phép cho tệp %LOCALAPPDATA%\BNT Works\TrungTamVatTu\bin\TrungTamVatTu.Server.exe trên tài khoản Windows chạy kho. Không cần tắt tường lửa.
4. Nếu có **TCP 3000** nhưng chưa có **Web hợp lệ**, kiểm tra trình duyệt có chuyển http:// sang https:// hay dùng proxy khác hay không. Kết nối EXE cũng có thể làm mốc TCP thay đổi.
5. Nếu **IP bị từ chối** thay đổi, nhờ IT kiểm tra cả địa chỉ nguồn và đích có thuộc dải IPv4 riêng được phép. Nếu **Web hợp lệ** thay đổi, máy chủ đã nhận yêu cầu có địa chỉ và nguồn hợp lệ. Ghi lại phản hồi hoặc mã lỗi trong trình duyệt nếu vẫn không mở được kho.

### Kết nối trực tiếp bằng IP trong ứng dụng Windows

1. Cập nhật cùng phiên bản EXE trên Máy chính và Máy trạm. Máy chính ở bản mới dùng TCP 3000 thay cho TCP 31736. Dừng hẳn bản cũ ở khay hệ thống trước khi chạy bản mới.
2. Trên máy giữ kho, chọn **Đổi kết nối → Máy chính**, để trống địa chỉ, nhấn **Tiếp tục**, đồng ý chia sẻ rồi mở lại ứng dụng. Nếu đã bật chia sẻ LAN ở bản trước thì giữ nguyên chế độ. Cần giữ Máy chính chạy. Không chia sẻ thư mục dữ liệu.
3. Đọc địa chỉ trên thanh trên cùng. Nhấp vào đó hoặc mở **Địa chỉ máy chủ** ở khay hệ thống để xem các IP khi máy có nhiều card mạng. Ví dụ nếu thấy **192.168.1.20:3000** thì IP cần gửi cho người dùng là **192.168.1.20**.
4. Trong EXE trên máy khác, chọn **Máy trạm** và nhập **192.168.1.20** (thay bằng IP nội bộ thực tế). Ứng dụng tự thêm cổng 3000. Có thể dán cả IP kèm cổng. Nhấn **Tiếp tục** rồi mở lại nếu được yêu cầu. Khi thấy mã đối chiếu, chỉ xác nhận nếu khớp với mã trên Máy chính. Sau đó đăng nhập. Ứng dụng ghi nhớ IP và dấu vân tay chứng chỉ cho các lần sau.
5. Khi IP thay đổi, sửa IP trong **Đổi kết nối**. Nếu app báo lỗi ngay lúc mở, chọn **Hủy** để sửa IP. Chỉ đánh dấu **Chọn lại Máy chính** khi chuyển máy hoặc đã xác nhận việc đổi chứng chỉ với người phụ trách kho. Đổi tài khoản Windows vận hành kho cũng có thể thay đổi chứng chỉ.

**Nếu chưa kết nối được** hãy kiểm tra Máy chính hiển thị địa chỉ kèm cổng 3000. Địa chỉ cần thuộc dải IPv4 nội bộ 10.x.x.x, 172.16.x.x đến 172.31.x.x hoặc 192.168.x.x. Hai máy có thể khác mạng con nếu công ty cho phép kết nối trực tiếp. Khi hết thời gian chờ, nhờ IT kiểm tra đường mạng và TCP 3000 từ máy trạm tới máy giữ kho. Giới hạn quyền truy cập cho các máy được phép. Không mở cổng ra Internet. TCP 31734 chỉ dùng trên từng máy.

**Tự tìm khi để trống địa chỉ Máy trạm** vẫn dùng UDP 31735 trong cùng mạng con và tự tìm lại máy đã ghép khi IP thay đổi. Nếu mạng chặn UDP, hãy nhập IP. Chế độ chạy riêng không chia sẻ LAN. Máy trạm EXE luôn dùng TLS dù Máy chính có bật truy cập web hay không.

### Dùng địa chỉ HTTPS do IT cấp

Đây là tùy chọn cho trình duyệt hoặc khi công ty đã có proxy HTTPS. Cấu hình này dùng proxy HTTPS trên máy giữ kho, chứng chỉ hợp lệ được các máy trạm tin cậy và tên máy chủ do IT quản lý.

1. Trỏ DNS nội bộ của kho về Máy chính. Chỉ cho phép máy trạm được duyệt kết nối cổng HTTPS. Khi dùng proxy, không cần mở cổng 3000 hoặc 31735 ra mạng.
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

4. Từ máy trạm kiểm tra https://kho.example.com/health trả phiên bản 4.1.0 và chứng chỉ hợp lệ. Chọn **Máy trạm**, nhập cùng địa chỉ gốc HTTPS. Thay địa chỉ HTTP cũ. Không bỏ qua cảnh báo chứng chỉ. Kiểm tra thông báo trên máy trạm sau khi chuyển địa chỉ. Chỉ chạy một Máy chính.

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
