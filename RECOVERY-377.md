# Trung tâm Vật tư 3.8.2 trên Windows x64

## Trước khi cập nhật

Xem HUONG-DAN-377.md để chọn LAN tự động hoặc HTTPS, phân quyền NTFS, sao lưu và cập nhật đồng bộ. Chế độ chạy riêng chỉ dùng kết nối nội bộ.

1. Trên máy chính, bấm phải biểu tượng Trung tâm Vật tư ở khay hệ thống. Chọn **Sao lưu ngay**. Kiểm tra tệp sao lưu mới và lưu bản riêng theo quy định của công ty.
2. Đối chiếu SHA-256 của EXE với SHA256.txt trong cùng lượt đóng gói. Kiểm tra chữ ký và nguồn phát hành với IT. Gói mặc định chưa ký. Chỉ chạy bản do IT kiểm tra, từ thư mục tin cậy.
3. Khi các máy trạm đã ngừng nhập liệu, chọn **Dừng máy chủ và thoát**. Giữ bản cũ riêng. Mở V3.8.2 bằng tài khoản Windows đang vận hành kho, ở chế độ Máy chính hoặc Kho cục bộ. Nếu bị hỏi tạo kho mới, chọn **Không** và kiểm tra vị trí dữ liệu. Không tạo kho trắng để lấy mật khẩu.

## Admin duy nhất của kho cũ đã quên mật khẩu

Chỉ với thao tác xác nhận UAC lần đầu, IT kiểm tra EXE và SHA-256 từ nguồn phát hành tin cậy, cài TrungTamVatTu.Desktop.exe và SHA256.txt trong %ProgramFiles%\BNT Works\TrungTamVatTu, giữ quyền ghi cho quản trị viên Windows và SYSTEM. Mở đúng EXE đã cài bằng tài khoản vận hành thông thường. Ứng dụng kiểm tra đường dẫn và mã băm trước khi yêu cầu UAC. Khôi phục bằng mã dự phòng không cần bước cài này.

1. Trên thanh công cụ Desktop máy lưu kho, chọn **Khôi phục admin → Kho cũ chưa có mã · Xác nhận của IT**. Kiểm tra đường dẫn kho và ID admin. Nhập hai lần mật khẩu mới, ít nhất 8 ký tự, tối đa 72 byte UTF-8, có chữ hoa, số và ký tự đặc biệt.
2. Chọn **Yêu cầu IT xác nhận**. Quản trị viên Windows xác minh người phụ trách và đúng kho, chấp thuận UAC rồi xác nhận trong hộp thoại riêng trong 3 phút. Không chia sẻ mật khẩu Windows hoặc mật khẩu kho.
3. Chờ sao lưu và đổi mật khẩu. Lưu mã dự phòng mới trong trình quản lý mật khẩu được công ty phê duyệt, ngoài kho. Mã chỉ hiện một lần. Đăng nhập lại, kiểm tra tồn kho, yêu cầu và nhật ký. Đăng ký lại thông báo đẩy nếu đã sử dụng.
4. Chỉ kho nâng cấp có duy nhất tài khoản quản trị đang hoạt động mang ID admin, phạm vi toàn kho, chưa tạo mã và chưa đổi mật khẩu trên bản mới được dùng xác nhận lần đầu. Kho tạo mới không có tùy chọn khôi phục bằng cách này. Nếu bị chặn, liên hệ IT. Không xóa dữ liệu, không khôi phục đè bằng bản cũ.

## Các lần sau

- Khi đã đăng nhập quản trị toàn kho trên máy chính, chọn **Khôi phục admin → Tạo hoặc thay mã dự phòng**. Nhập đúng ID và mật khẩu hiện tại. Mã cũ hết hiệu lực.
- Khi quên mật khẩu, chọn **Dùng mã dự phòng**. Nhập ID, mã và mật khẩu mới. Mỗi lần thành công ứng dụng cấp mã khác, kết thúc phiên và gỡ các đăng ký nhận thông báo của tài khoản đó. Sau khi đổi mật khẩu thông thường, thay đổi quyền hoặc khóa tài khoản, hãy tạo lại mã khi được cấp quyền phù hợp.
- Bản sao trước khôi phục được kiểm tra và lưu dưới SaoLuu trong kho. Giữ kín các bản sao vì chúng chứa trạng thái bảo mật ở thời điểm sao lưu.

## Chuyển kho dùng chung sang ổ cục bộ

1. Dùng tài khoản quản trị toàn kho ở Desktop máy lưu dữ liệu. Mở **Nhập dữ liệu → Nơi lưu dữ liệu**. Kiểm tra đường dẫn thực tế. Tệp %ProgramData%\BNT Works\TrungTamVatTu\data-folder.txt chứa đường dẫn chung. Nếu kho đã ở ổ mong muốn thì không cần chuyển.
2. Chuẩn bị thư mục trống trên ổ cố định, ví dụ D:\KhoVatTu, ngoài hồ sơ cá nhân và ngoài kho cũ. IT chỉ cấp quyền sửa cho hai tài khoản Windows được phép vận hành kho. Đảm bảo đủ chỗ cho lịch sử sao lưu, ảnh và ít nhất hai bản database.
3. Chọn **Chuyển dữ liệu…**. Máy trạm sẽ tạm mất kết nối. Sau khi máy chủ dừng, ứng dụng sao lưu SQLite, kiểm tra bản sao, chuyển SaoLuu, ảnh JPG/JPEG trong AnhVatTu và khóa Web Push nếu có rồi mới cập nhật đường dẫn chung. Các thư mục tùy chỉnh ở ngoài kho giữ nguyên. Hồ sơ WebView2 và cài đặt cá nhân vẫn riêng theo Windows.
4. Mở lại ứng dụng. Kiểm tra đường dẫn, tài khoản, số lượng, ảnh và phiếu mới nhất trước khi cho nhập liệu. Nếu có lỗi, giữ kho cũ và thư mục đích để IT kiểm tra. Không chạy đồng thời hai máy chủ và không tự ghi đè database.
