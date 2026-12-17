# Trung tâm Vật tư 3.7.6 · Windows x64

Mở [Hướng dẫn khôi phục admin và chuyển kho](RECOVERY-374.md) trước khi nâng cấp máy chính. Tài liệu cũng có trong mục Artifacts của bản đóng gói.

[Tải hướng dẫn User V3.7.2 có hình minh họa (PDF)](docs/Huong-dan-User-Trung-Tam-Vat-Tu-V3.7.2.pdf)

## Tra cứu tồn kho trong V3.7.6

- Chọn **SAP** (mặc định), **Tên**, **Mã** (mã phụ tùng) hoặc **BM No**. Nhập từ khóa hoặc dán một cột Excel, tối đa 100 giá trị khác nhau. Đổi lựa chọn sẽ tìm lại cùng nội dung theo trường vừa chọn. Khi dán nhiều cột, chọn cột cần dùng.
- **Xóa tìm kiếm** đưa ô nhập về SAP. Khi tìm lại lượt tra cứu cũ có nhiều trường, các điều kiện còn lại nằm dưới ô tìm kiếm. Nhấn dấu × để bỏ từng điều kiện.
- Kéo vạch bên phải tiêu đề cột hoặc dùng Tab đến vạch và nhấn ← hoặc →. Độ rộng được lưu theo tài khoản trên trình duyệt đang dùng. Nhấn **Đặt lại độ rộng** để trở về mặc định.
- Màu mã SAP so với điểm đặt hàng lại gồm xanh lá ↑ khi cao hơn, vàng = khi bằng, cam ↓ khi thấp hơn và đỏ × khi hết hàng. Bảng vẫn dùng được khi tắt hiệu ứng chuyển động.
- Chọn **Xuất Excel** để tải kết quả theo bộ lọc. Đã bỏ nút CSV. Trong **Nhật ký hoạt động**, có thể lăn chuột trực tiếp trên bảng và cuộn tiếp xuống lịch sử thay đổi yêu cầu.

## Đơn giá

- Quản trị toàn kho mở **Nhập dữ liệu → Nhập dữ liệu giá → Tải mẫu giá**. Nhập **Mã SAP** dạng văn bản để giữ số 0 đầu, **Giá** dạng số không âm cùng một loại tiền. File chỉ gồm hai cột.
- **Nhập giá** cập nhật theo mã SAP. Mọi vị trí và đơn vị tính của cùng mã SAP dùng chung một giá, không quy đổi đơn vị. Các mã khác giữ nguyên giá cũ. Nếu có giá âm, thiếu giá hoặc giá xung đột, ứng dụng từ chối cả lần nhập. Chỉ quản trị toàn kho có thể tải lại phiên nhập giá.
- Quản trị được xem giá. Để cấp quyền cho Thủ kho hoặc User, mở **Tài khoản & phân quyền**, sửa tài khoản, tích **Xem giá và xuất giá trị vật tư** rồi lưu. Khi quyền thay đổi, người dùng cần đăng nhập lại. Phạm vi kho được giữ nguyên.
- Người có quyền thấy **Giá/ĐVT** cuối bảng. Tệp Excel xuất theo bộ lọc có thêm **Giá/ĐVT** và **Tổng giá trị** bằng đơn giá nhân với số lượng từng dòng. Nếu chưa có giá, bảng hiện dấu gạch ngang và tệp xuất để trống cả hai ô. Giá bằng 0 vẫn được tính.

## Thay đổi trong V3.7.4

- Thủ kho duyệt yêu cầu trước khi xác nhận transfer. Với phiếu V3.7.3 còn chờ dù transfer đã xác nhận, mở hộp thư hoặc phiếu QR, đối chiếu thực tế rồi bấm **Xác nhận**. Lịch sử transfer được giữ lại.
- Cảnh báo trên phiếu và giỏ dùng tổng tồn các lô trùng mã SAP, Bin và đơn vị. Dòng tra cứu vẫn hiển thị lượng của từng lô. Khi gửi vượt tồn, máy chủ kiểm tra lại số dư người dùng đã xem.
- Nếu gửi lại giỏ đã bị xóa một phần hoặc toàn bộ, hệ thống báo rõ số dòng đã xóa. Hãy đối chiếu lịch sử theo mã G trước khi lập giỏ mới. Mã QR của giỏ vẫn mở được sau khi người lập xóa dòng đầu nếu còn dòng được phép xem.
- Nút **Cập nhật** mở danh sách commit của TrungTamVatTu-Build. Đăng nhập GitHub, mở trạng thái thành công của job **windows-x64**, chọn **Details** để tới CircleCI và tải **Artifacts**. Sao lưu trước khi nâng cấp, cập nhật đồng bộ máy chủ và máy trạm, tải lại các trang web đang mở.
- Bộ test API kiểm tra quyền trên đúng phiếu còn hiệu lực và bao gồm các tình huống trên. Các lệnh npm dùng máy chủ Rust.

## Kiểm tra cục bộ

Dùng Node.js 22, Rust stable MSVC, Windows SDK, Perl và .NET 8. Chạy `npm ci`, `npm run check`, `cargo test --release --locked` và `npm test`. Lệnh cuối biên dịch máy chủ rồi chạy API với SQLite tạm. Dùng `npm start` để chạy cục bộ tại http://127.0.0.1:31734, nhấn Enter để dừng. Đặt `DB_FILE` trỏ tới cơ sở dữ liệu phát triển riêng nếu cần lưu qua các lần dọn thư mục target.

## Các tính năng từ V3.7.3

- Khi Thủ kho xác nhận transfer, Thủ kho chỉ còn nút **Xóa** trên dòng đó. Mọi lần Thủ kho xóa đều cần lý do. Người tạo xem **Đã xóa** và lý do trong lịch sử, phiếu QR và Excel. Xóa phiếu không hoàn tác giao dịch SAP.
- Âm báo yêu cầu mới gồm bốn nốt, dài khoảng hai giây trên Desktop và web. Trên trình duyệt, tương tác với trang sau khi đăng nhập để bật âm thanh.
- Nhấp đúp vào dòng tồn kho không mở chi tiết. Dùng chuột phải và chọn **Chi tiết vật tư**. Nhấp đúp vào mã SAP vẫn mở mẫu yêu cầu.
- Hai thẻ **Lịch sử sử dụng** tính riêng từng đơn vị trong phạm vi được cấp. Mức dùng tháng bằng tổng trị tuyệt đối lượng xuất 201 trong 12 tháng đến hôm nay theo giờ Việt Nam chia 12. Số ngày còn lại bằng tồn hiện tại chia cho mức dùng mỗi ngày của cùng kỳ. Thiếu tồn hoặc chưa có lượng xuất thì chưa thể ước tính. Hai thẻ không thay đổi theo bộ lọc bảng.
- Sao lưu kho trước khi nâng cấp và cập nhật đồng bộ máy chính, máy trạm. Khi mở kho, ứng dụng tự thêm các trường lưu thông tin xóa. Các phiếu đã xóa vĩnh viễn trước đây không được khôi phục.

## Đóng gói trên CircleCI

- Dự án dùng nhánh main, workflow desktop-376, job windows-x64. Gói nguồn được đối chiếu với SHA-256 trong .circleci/source.json. Không đưa dữ liệu kho, khóa hoặc thông tin đăng nhập vào repo.
- Chạy kiểm thử khôi phục trên dữ liệu giả, kiểm thử API và Excel, xác minh phiên bản, thử khởi động và chuyển thư mục với hai hồ sơ thử nghiệm.
- Khi thành công, mở Artifacts → V3.7.6-Windows-x64 để tải TrungTamVatTu.Desktop.exe, SHA256.txt và RECOVERY-374.md. Bản Desktop cần WebView2 trên Windows và chưa ký số.
