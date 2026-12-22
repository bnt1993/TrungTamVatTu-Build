# Trung tâm Vật tư 3.9.0 · Windows x64

## Nâng cấp từ 3.8.3

Trên máy chính, sao lưu kho và kiểm tra bản sao trước khi thay EXE. Dừng ứng dụng cũ, mở bản mới bằng đúng thư mục dữ liệu đang dùng. Cập nhật các máy trạm đồng bộ. So sánh phiên bản và mã commit của hai bên trong thông tin hệ thống.

- Sau khi chốt Transfer, thủ kho vẫn nhận trả vật tư mượn. Phiếu giữ thông tin người chốt. Muốn sửa Transfer hoặc chuyển sang Nhận luôn, thủ kho phụ trách Bin phải mở khóa và nhập lý do. Mở khóa giữ trạng thái Đã transfer và lưu nhật ký. Sau khi đối chiếu cần chốt lại.
- Phiếu lẻ kiểm tra tổng tồn cùng SAP, Bin và đơn vị tại lúc gửi. Nếu vượt tồn, người lập xác nhận lại số dư. Giỏ hàng tiếp tục kiểm tra theo từng dòng.
- Số chưa xem tính riêng cho từng thủ kho theo các phiếu chờ đã hiển thị trên trang đang xem. Lần nâng cấp đầu tiên tính lại từ các phiếu chờ hiện có. Không dùng mốc ID cũ trong trình duyệt.
- Trạng thái cập nhật tính theo phạm vi Bin. Khi chỉ một phần được cập nhật, xem chi tiết trong Trạng thái hệ thống. Máy trạm đang tra cứu tự nạp lại tồn sau khi nhận phiên LX02 mới, thường trong khoảng 25 giây. Hộp thoại đang mở được giữ nguyên.
- Tên vật tư ưu tiên dòng có tên, còn tồn và ngày GR mới. Tên thiếu được bổ sung khi có dữ liệu phù hợp. Tên đã lưu trong lịch sử được giữ nguyên.
- Excel gộp các sheet dữ liệu có tiêu đề phù hợp. Dòng cùng khóa nhưng khác nội dung giữa các sheet bị từ chối. Danh sách nhân viên có nhiều sheet hợp lệ cần tách để tránh cấp nhầm quyền. Dùng ô kiểu số Excel cho số lượng, giá và định mức. Chuỗi mơ hồ như 1,250 hoặc 1.250 sẽ báo vị trí cần sửa.
- Admin toàn kho có thể lọc nhanh tài khoản chờ đổi mật khẩu và kiểm tra mốc sao lưu tự động gần nhất ở phần Nhập dữ liệu. Chính sách mật khẩu tạm không đổi.


## Máy chính nhận kết nối web trực tiếp

Khi bật chia sẻ web, TrungTamVatTu.Server.exe nhận trực tiếp TCP 3000. Máy chủ kiểm tra địa chỉ đích thực tế trên từng kết nối, tự cập nhật khi đổi IP và dùng IP máy trạm cho giới hạn đăng nhập trên web. Kết nối mã hóa của EXE vẫn dùng cùng cổng. Máy chính không tự sửa tường lửa hoặc bật HTTP khi chưa được chọn.

Để kiểm tra từ máy khác, mở **Kiểm tra LAN** trên Máy chính rồi mở đường dẫn /health từ máy trạm. Cửa sổ hiển thị thời điểm gần nhất có kết nối TCP, yêu cầu web hợp lệ và địa chỉ bị từ chối. Chỉ lưu các mốc thời gian trong bộ nhớ cho đến khi dừng máy chủ. Xem [hướng dẫn kiểm tra LAN](docs/HUONG-DAN-377.md).

## Mở kho bằng trình duyệt trong LAN

Trên **Máy chính**, chọn **Đổi kết nối**, để trống địa chỉ HTTPS, bật **Cho phép truy cập bằng trình duyệt (HTTP nội bộ)** rồi xác nhận và mở lại ứng dụng. Vào khay hệ thống → **Sao chép địa chỉ web**. Dán toàn bộ đường dẫn vào Edge hoặc Chrome trên máy người dùng. Ví dụ với IP 192.168.1.20, mở http://192.168.1.20:3000.

HTTP mặc định tắt vì mật khẩu, phiên đăng nhập và dữ liệu đi qua mạng không được mã hóa. Chỉ bật trong mạng nội bộ tin cậy được công ty cho phép. Khi cần mã hóa, dùng EXE hoặc proxy HTTPS. Hai cách truy cập dùng chung dữ liệu và quyền tài khoản.

## Máy trạm EXE chỉ cần nhập IP

1. Cập nhật **cả hai máy**. Trên máy lưu kho, chọn **Đổi kết nối → Máy chính** và để trống địa chỉ. Xác nhận chia sẻ, mở lại ứng dụng và xem IP trên thanh trên cùng. Nếu đã chia sẻ LAN ở bản trước, chỉ cần mở bản mới.
2. Trong EXE trên máy khác, chọn **Máy trạm**, nhập IP, ví dụ `192.168.1.20`. Ứng dụng tự kết nối qua TLS đến `192.168.1.20:3000`. Xác nhận khi mã đối chiếu trùng với Máy chính. Đăng nhập bằng tài khoản kho.
3. Kết nối trực tiếp cần TCP 3000 giữa hai IP nội bộ, không cần UDP hoặc cùng mạng con. Nếu IP thay đổi, cập nhật IP ở **Đổi kết nối**. Muốn tìm tự động trong cùng mạng con, để trống địa chỉ trên Máy trạm. Chế độ đó cần thêm UDP 31735.

Ứng dụng không tự thay đổi tường lửa. Chỉ chia sẻ trên mạng tin cậy và giới hạn quyền kết nối tới Máy chính cho các máy trạm được duyệt. Các máy trạm dùng EXE chia sẻ hạn mức đăng nhập sai theo IP ở dịch vụ kho. Máy dùng web được tính theo IP kết nối trực tiếp. Để truy cập qua trình duyệt có mã hóa, xem mục proxy HTTPS trong [hướng dẫn](docs/HUONG-DAN-377.md).

## Mở lại kho hiện có trong V3.7.9

- Đóng bản cũ, chạy EXE mới và chọn đúng kết nối đang dùng. Giữ nguyên thư mục kho, tệp dữ liệu và các tệp đi kèm.
- Ứng dụng không chặn mở kho vì quyền nhóm Windows trên các tệp SQLite. Quyền đọc ghi thực tế vẫn do Windows quyết định. Tài khoản Windows đã có quyền đọc trực tiếp tệp vẫn giữ quyền đó.
- Ứng dụng vẫn kiểm tra tệp liên kết, bảo vệ kho mới và kiểm tra khóa riêng Web Push khi bật chia sẻ HTTPS.

## Thay đổi trong V3.7.8

- **Máy chính** có thể chạy nền và sao lưu khi để trống địa chỉ chia sẻ. Không cần đặt biến môi trường. Nếu đang chia sẻ kho qua proxy HTTPS, nhập địa chỉ gốc một lần trong **Đổi kết nối → Máy chính** và mở lại ứng dụng. Cấu hình cũ chỉ ghi `host` sẽ khởi động ở chế độ chỉ trên máy này đến khi nhập địa chỉ.
- **Lịch sử tìm kiếm** tự xóa sau 30 ngày kể từ lần tìm gần nhất, kể cả mục đã ghim. Lần đầu mở phiên bản này, các mục đã hết hạn cũng được dọn. Việc này chỉ áp dụng cho lịch sử tìm kiếm.
- **Thủ kho toàn kho** được tải mẫu và cập nhật giá. Quyền xem và xuất giá vẫn do quản trị cấp riêng.

Xem [Hướng dẫn nâng cấp và vận hành](docs/HUONG-DAN-377.md) để kiểm tra cấu hình máy chính và máy trạm.

Mở [Hướng dẫn khôi phục admin và chuyển kho](RECOVERY-377.md) trước khi nâng cấp máy chính. Tài liệu cũng có trong mục Artifacts của bản đóng gói.

[Tải hướng dẫn sử dụng cho tài khoản User V3.8.3 có hình minh họa (PDF)](docs/Huong-dan-User-Trung-Tam-Vat-Tu-V3.8.3.pdf)

## Đối chiếu 15 mục kiểm tra trong V3.7.7

| Mục | Thay đổi |
|---|---|
| H-01 | Kiểm tra phiên, quyền và tuyến trước khi đọc multipart. Hai lượt nhập đồng thời, giới hạn riêng cho yêu cầu nhẹ. Xác thực lại khi ghi. |
| H-02 | Đếm dữ liệu giải nén thực tế trước khi đọc XLSX, kiểm tra đường dẫn, đối tượng nhúng và gọi AMSI trên Windows. |
| H-03 | Ngừng dò tìm UDP và HTTP qua LAN. Máy chính dùng proxy HTTPS, cookie Secure và HSTS. |
| H-04 | Băm trước giao dịch ghi cho người mới. Kiểm tra lại trạng thái từng ID trong giao dịch và yêu cầu nhập lại nếu xung đột. |
| M-01 | Giới hạn theo IP, cặp IP với ID và tổng theo ID. Mặc định khi tạo, nhập Excel để trống mật khẩu hoặc đặt lại là `00000000` không hết hạn. Người biết ID có thể đăng nhập trước chủ tài khoản. Bắt buộc đổi mật khẩu trước khi vào kho. Mật khẩu mạnh do quản trị viên nhập có hạn 24 giờ. |
| M-02 | Kiểm tra quyền thư mục và tệp, kiểm tra EXE trước UAC, hỗ trợ ký Authenticode khi có chứng chỉ. IT vẫn phải xác nhận quyền và chữ ký tại nơi cài. |
| M-03 | Giữ các trường trống của nhân viên hiện có, bỏ qua mật khẩu khi cập nhật Excel, xóa bản băm phụ không dùng. |
| M-04 | Nhập trực tiếp tiền tố Bin, xác nhận riêng quyền toàn kho. |
| M-05 | Giới hạn 1.000 phiếu không phân trang và 20.000 phiếu mỗi lần xuất, trả 413 nếu vượt. |
| M-06 | Gỡ Express và Multer của Node, tách công cụ kiểm thử, đưa nguồn 3D vào repo, cố định phiên bản Rust, Node và .NET trong CI. |
| L-01 | Gzip và ETag cho tài nguyên tĩnh. API nghiệp vụ vẫn trả no-store. |
| L-02 | Dùng lại các mẫu nhận dạng chuỗi số. |
| L-03 | Chuẩn hóa đường dẫn liên kết trong workbook. |
| L-04 | Tắt lưu mật khẩu, tự điền và công cụ phát triển WebView2. Giới hạn tải xuống, chặn chứng chỉ lỗi. |
| L-05 | Kiểm thử Máy chính qua loopback, sao lưu, thông báo và kho cục bộ khi đóng gói. Phát hành hướng dẫn V3.7.7. |

## Tra cứu tồn kho trong V3.7.6

- Chọn **SAP** (mặc định), **Tên**, **Mã** (mã phụ tùng) hoặc **BM No**. Nhập từ khóa hoặc dán một cột Excel, tối đa 100 giá trị khác nhau. Đổi lựa chọn sẽ tìm lại cùng nội dung theo trường vừa chọn. Khi dán nhiều cột, chọn cột cần dùng.
- **Xóa tìm kiếm** đưa ô nhập về SAP. Khi tìm lại lượt tra cứu cũ có nhiều trường, các điều kiện còn lại nằm dưới ô tìm kiếm. Nhấn dấu × để bỏ từng điều kiện.
- Kéo vạch bên phải tiêu đề cột hoặc dùng Tab đến vạch và nhấn ← hoặc →. Độ rộng được lưu theo tài khoản trên trình duyệt đang dùng. Nhấn **Đặt lại độ rộng** để trở về mặc định.
- Màu mã SAP so với điểm đặt hàng lại gồm xanh lá ↑ khi cao hơn, vàng = khi bằng, cam ↓ khi thấp hơn và đỏ × khi hết hàng. Bảng vẫn dùng được khi tắt hiệu ứng chuyển động.
- Chọn **Xuất Excel** để tải kết quả theo bộ lọc. Đã bỏ nút CSV. Trong **Nhật ký hoạt động**, có thể lăn chuột trực tiếp trên bảng và cuộn tiếp xuống lịch sử thay đổi yêu cầu.

## Đơn giá

- Quản trị hoặc Thủ kho có phạm vi toàn kho mở **Nhập dữ liệu → Nhập dữ liệu giá → Tải mẫu giá**. Nhập **Mã SAP** dạng văn bản để giữ số 0 đầu, **Giá** dạng số không âm cùng một loại tiền. File chỉ gồm hai cột.
- **Nhập giá** cập nhật theo mã SAP. Mọi vị trí và đơn vị tính của cùng mã SAP dùng chung một giá, không quy đổi đơn vị. Các mã khác giữ nguyên giá cũ. Nếu có giá âm, thiếu giá hoặc giá xung đột, ứng dụng từ chối cả lần nhập. Chỉ quản trị toàn kho có thể tải lại phiên nhập giá.
- Quản trị được xem giá. Để cấp quyền cho Thủ kho hoặc User, mở **Tài khoản & phân quyền**, sửa tài khoản, tích **Xem giá và xuất giá trị vật tư** rồi lưu. Khi quyền thay đổi, người dùng cần đăng nhập lại. Phạm vi kho được giữ nguyên.
- Người có quyền thấy **Giá/ĐVT** cuối bảng. Tệp Excel xuất theo bộ lọc có thêm **Giá/ĐVT** và **Tổng giá trị** bằng đơn giá nhân với số lượng từng dòng. Nếu chưa có giá, bảng hiện dấu gạch ngang và tệp xuất để trống cả hai ô. Giá bằng 0 vẫn được tính.

## Thay đổi trong V3.7.4

- Trong **Yêu cầu**, cột **Tên vật tư** nằm sau **Mã SAP**, kể cả khi xuất Excel. Tên được lưu theo mã SAP, Bin và đơn vị khi tạo phiếu. Phiếu cũ lấy tên từ tồn kho khi nâng cấp. Dấu — cho biết chưa có tên.
- Thủ kho có thể chọn **Đã transfer** hoặc **Chưa transfer** trong phạm vi Bin được cấp. Trước khi chốt, chủ phiếu vẫn có thể cập nhật ở lịch sử cá nhân. Thay đổi trạng thái trên phiếu không thực hiện giao dịch SAP.
- Thủ kho duyệt yêu cầu trước khi xác nhận transfer. Với phiếu V3.7.3 còn chờ dù transfer đã xác nhận, mở hộp thư hoặc phiếu QR, đối chiếu thực tế rồi bấm **Xác nhận**. Lịch sử transfer được giữ lại.
- Cảnh báo trên phiếu và giỏ dùng tổng tồn các lô trùng mã SAP, Bin và đơn vị. Dòng tra cứu vẫn hiển thị lượng của từng lô. Khi gửi vượt tồn, máy chủ kiểm tra lại số dư người dùng đã xem.
- Nếu gửi lại giỏ đã bị xóa một phần hoặc toàn bộ, hệ thống báo rõ số dòng đã xóa. Hãy đối chiếu lịch sử theo mã G trước khi lập giỏ mới. Mã QR của giỏ vẫn mở được sau khi người lập xóa dòng đầu nếu còn dòng được phép xem.
- Nút **Cập nhật** mở danh sách commit của TrungTamVatTu-Build. Đăng nhập GitHub, mở trạng thái thành công của job **windows-x64**, chọn **Details** để tới CircleCI và tải **Artifacts**. Sao lưu trước khi nâng cấp, cập nhật đồng bộ máy chủ và máy trạm, tải lại các trang web đang mở.
- Bộ test API kiểm tra quyền trên đúng phiếu còn hiệu lực và bao gồm các tình huống trên. Các lệnh npm dùng máy chủ Rust.

## Kiểm tra cục bộ

Dùng Node.js 22.24.0, Rust 1.100.1 MSVC, Windows SDK, Perl và .NET SDK 8.0.428. Chạy `npm ci`, `npm run check`, `cargo test --release --locked` và `npm test`. Lệnh cuối biên dịch máy chủ rồi chạy API với SQLite tạm. Dùng `npm start` để chạy cục bộ tại http://127.0.0.1:31734, nhấn Enter để dừng. Đặt `DB_FILE` trỏ tới cơ sở dữ liệu phát triển riêng nếu cần lưu qua các lần dọn thư mục target.

## Các tính năng từ V3.7.3

- Mọi lần Thủ kho xóa đều cần lý do. Người tạo xem **Đã xóa** và lý do trong lịch sử, phiếu QR và Excel. Xóa phiếu không hoàn tác giao dịch SAP.
- Âm báo yêu cầu mới gồm bốn nốt, dài khoảng hai giây trên Desktop và web. Trên trình duyệt, tương tác với trang sau khi đăng nhập để bật âm thanh.
- Nhấp đúp vào dòng tồn kho không mở chi tiết. Dùng chuột phải và chọn **Chi tiết vật tư**. Nhấp đúp vào mã SAP vẫn mở mẫu yêu cầu.
- Hai thẻ **Lịch sử sử dụng** tính riêng từng đơn vị trong phạm vi được cấp. Mức dùng tháng bằng tổng trị tuyệt đối lượng xuất 201 trong 12 tháng đến hôm nay theo giờ Việt Nam chia 12. Số ngày còn lại bằng tồn hiện tại chia cho mức dùng mỗi ngày của cùng kỳ. Thiếu tồn hoặc chưa có lượng xuất thì chưa thể ước tính. Hai thẻ không thay đổi theo bộ lọc bảng.
- Sao lưu kho trước khi nâng cấp và cập nhật đồng bộ máy chính, máy trạm. Khi mở kho, ứng dụng tự thêm các trường lưu thông tin xóa. Các phiếu đã xóa vĩnh viễn trước đây không được khôi phục.

## Đóng gói trên CircleCI

- Dự án dùng nhánh main và nhánh kiểm thử codex/v3.9.0, workflow desktop-390, job windows-x64. Gói nguồn được đối chiếu với SHA-256 trong .circleci/source.json. Không đưa dữ liệu kho, khóa hoặc thông tin đăng nhập vào repo.
- Chạy kiểm thử khôi phục trên dữ liệu giả, kiểm thử API và Excel, xác minh phiên bản, thử khởi động và chuyển thư mục với hai hồ sơ thử nghiệm.
- Khi thành công, mở Artifacts → V3.9.0-Windows-x64 để tải TrungTamVatTu.Desktop.exe, SHA256.txt, HUONG-DAN-377.md và RECOVERY-377.md. Desktop cần WebView2 trên Windows.
- Để tạo lại cảnh 3D, chạy npm ci rồi npm run build trong login-scene và đối chiếu public/login-3d.js. Cập nhật SHA-256 của các tệp thay đổi trong .circleci/source.json trước khi đẩy lên main.
- CI ký máy chủ trước khi nhúng vào Desktop và ký EXE trước khi thử khởi động nếu môi trường Windows có chứng chỉ ký mã kèm khóa riêng trong CurrentUser/My và BNT_SIGN_THUMBPRINT. Bật BNT_REQUIRE_SIGNATURE=1 để dừng phát hành khi thiếu chứng chỉ. Nếu không cấu hình, gói chưa ký. Không đưa khóa riêng vào mã nguồn. Ảnh Windows, WebView2 và một số công cụ hệ thống vẫn phụ thuộc môi trường CI.
