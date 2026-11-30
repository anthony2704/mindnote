# MindNote

Extension Chrome/Edge để bôi đen văn bản trên web và lưu ngay vào sổ tay cá nhân. **Cài là dùng được, không bắt đăng nhập.** Có nút lưu cạnh vùng chọn, sidebar ngay trên trang, tìm kiếm không dấu và nhập/xuất ghi chú.

[**Tải bản mới nhất**](https://github.com/anthony2704/mindnote/releases/latest)

Dành cho **Chrome hoặc Microsoft Edge trên máy tính**. Người cài extension không cần Node.js hay máy chủ riêng. MindNote hiện được cài thủ công từ bản phát hành GitHub, chưa có trên Chrome Web Store.

## Cài đặt

1. Mở trang **Releases** của dự án. Trong phần **Assets**, tải tệp **`mindnote-extension.zip`**. Các mục **Source code** do GitHub tạo chứa mã nguồn dành cho việc phát triển.
2. Giải nén ZIP và đặt thư mục `mindnote-extension` ở vị trí bạn sẽ giữ lâu dài, chẳng hạn trong Documents.
3. Mở `chrome://extensions` trên Chrome hoặc `edge://extensions` trên Edge.
4. Bật **Developer mode / Chế độ dành cho nhà phát triển**.
5. Chọn **Load unpacked / Tải tiện ích đã giải nén**, rồi chọn thư mục `mindnote-extension` **có tệp `manifest.json` ngay bên trong**.
6. Ghim biểu tượng **MindNote** lên thanh công cụ.
7. Mở một website, bấm biểu tượng MindNote → **Mở và giữ sidebar trên website này**, cho phép truy cập website khi được hỏi. Bôi đen một đoạn văn rồi bấm **Lưu** để thử.

Giữ thư mục đã giải nén ở vị trí đã chọn để trình duyệt tiếp tục nạp các tệp của tiện ích. Bạn cũng có thể bôi đen → chuột phải → **Lưu vào MindNote** mà chưa bật nút nổi trên website.

## Cập nhật lên bản mới

1. Trong thư viện MindNote, xuất một bản **JSON** để sao lưu ghi chú, nhất là trước khi đổi máy, trình duyệt hoặc vị trí thư mục.
2. Tải `mindnote-extension.zip` từ Release mới, giải nén và chép các tệp mới **đè vào đúng thư mục đang được Chrome/Edge nạp**.
3. Mở trang quản lý extension, bấm **Reload / Tải lại** trên MindNote, rồi tải lại website đang đọc.

Giữ nguyên extension đang cài và đường dẫn thư mục giúp tiếp tục dùng cùng vùng ghi chú cục bộ. Nếu chuyển sang một thư mục hoặc hồ sơ trình duyệt khác, hãy dùng **Nhập ghi chú** để lấy lại bản JSON đã xuất. Các bản cài thủ công được cập nhật theo cách này.

## Ghi chú được lưu ở đâu?

Mặc định, ghi chú được giữ **trong hồ sơ trình duyệt trên máy của bạn**. Mỗi người cài có kho ghi chú riêng; dữ liệu chưa tự đồng bộ sang máy khác. Bạn dùng đầy đủ chức năng lưu, tìm kiếm, chỉnh sửa và nhập/xuất khi chưa đăng nhập.

Phần tài khoản/đồng bộ hiện là **bản thử cho nhà phát triển**, trỏ tới máy chủ cục bộ `http://127.0.0.1:8787`, **chưa có dịch vụ công khai**. Nếu chỉ tải extension để sử dụng, hãy dùng chế độ chưa đăng nhập. Telegram là một kết nối nâng cao tùy chọn, không cần thiết để bắt đầu.

Bản vá **0.3.1** giữ trạng thái mở/đóng của sidebar sau khi tải lại trang và tự gắn lại giao diện khi website thay cấu trúc. Ghi chú mới giữ định dạng cơ bản; các giới hạn và hướng dẫn chi tiết được ghi bên dưới.

## Sử dụng

- **Lưu từ trang web:** bôi đen đoạn văn hoặc chat → chuột phải → **Lưu vào MindNote**. Thông báo trên trang hoặc dấu ✓ trên biểu tượng xác nhận đã lưu.
- **Phím tắt:** bôi đen → `Alt+Shift+S`. Có thể thay phím tại `chrome://extensions/shortcuts` hoặc `edge://extensions/shortcuts` nếu bị ứng dụng khác sử dụng.
- **Lưu từ biểu tượng:** giữ đoạn văn đang chọn, mở MindNote và bấm **Lưu đoạn đang chọn**.
- **Nhập tay:** mở mục **Ghi chú nhanh** trong popup, nhập hoặc dán nội dung rồi lưu.
- **Đọc lại:** mở **Thư viện** trong popup; tìm kiếm có hoặc không dấu, lọc đã/chưa đọc, lọc theo nhãn và sắp xếp ngày lưu.
- **Bổ sung ý của bạn:** mở menu `···` trên thẻ → **Chỉnh sửa ghi chú** để thêm nhận xét và nhãn, ngăn cách bằng dấu phẩy.
- **Mang dữ liệu đi:** xuất **toàn bộ** ghi chú dưới dạng Markdown hoặc JSON từ thư viện. Tệp xuất không chứa cấu hình Telegram. Markdown có thể dùng để nhập vào các công cụ ghi chú hoặc lưu lên Drive thủ công.
- **Nhập lại bản sao:** bấm **Nhập ghi chú**, chọn tệp JSON đã xuất, xem số lượng rồi xác nhận. Ghi chú hiện có được giữ nguyên; ID đã có trong kho được bỏ qua. Mỗi lần tối đa 1.000 ghi chú, tệp tối đa 10 MB và dữ liệu sau chuẩn hóa tối đa 8 MB. Chỉ các trường ghi chú được nhập, không nhập tài khoản, phiên đăng nhập hay cấu hình gửi tin.

Mỗi ghi chú giữ đoạn trích, tiêu đề trang, đường dẫn nguồn và ngày lưu. Các bản lưu trùng được giữ riêng để tránh vô tình loại bỏ nội dung người dùng muốn lưu.

## Nút lưu, sidebar và quay về đoạn nguồn

1. Mở website bạn thường đọc, bấm biểu tượng MindNote trên thanh trình duyệt.
2. Chọn **Bật nút lưu trên website này**, đồng ý quyền truy cập đúng website đó khi trình duyệt hỏi. Không cần tài khoản.
3. Bôi đen đoạn muốn giữ, bấm nút **Lưu** nhỏ xuất hiện cạnh đoạn chọn. Nút này giữ nguyên lựa chọn trong lúc lưu.
4. Bấm thẻ **MindNote** ở cạnh phải hoặc **Mở và giữ sidebar trên website này** trong popup để mở sidebar. Khi đã bật, nút hiện **Mở ghi chú trên trang**. Có thể tìm trong các ghi chú của trang, đọc đầy đủ, sao chép code/Markdown, đánh dấu đã đọc và mở toàn bộ thư viện.
5. Khi quay lại một website đã bật, sidebar/nút lưu tự sẵn sàng và khôi phục màu tô cho các đoạn đã lưu tìm lại được. Tắt bằng **Tắt nút lưu trên website này**; thao tác này gỡ giao diện hiện tại và ngừng tự hiện khi tải lại.

Mở sidebar từ popup sẽ xin quyền cho đúng website nếu chưa có quyền, để công cụ còn sau khi F5. Nếu không cấp quyền, sidebar chỉ mở tạm và popup nói rõ giới hạn này. Trạng thái mở/đóng được nhớ riêng theo từng tab và website trong phiên trình duyệt: đang mở thì F5 vẫn mở, đã đóng thì F5 không tự mở lại. Nút **Lưu** chỉ xuất hiện khi có đoạn được bôi đen; sau F5, hãy bôi đen lại để lưu đoạn mới. Chuột phải và phím tắt vẫn dùng được khi chưa bật nút nổi.

Trong thư viện, chọn **Mở đúng đoạn** trên ghi chú có dấu mốc nguồn. Nếu đã cho phép MindNote hoạt động trên website, tiện ích tìm lại đoạn bằng nội dung và ngữ cảnh trước/sau, cuộn tới đó và tô sáng. Nếu chưa cấp quyền, liên kết text fragment của trình duyệt được dùng như phương án tìm nhanh; đây là tìm kiếm tốt nhất có thể, không phải xác nhận tiện ích đã tìm thấy. Khi nguồn thay đổi hoặc có nhiều đoạn giống nhau chưa phân biệt được, sidebar báo rõ và giữ nguyên bản ghi chú.

Ghi chú mới có thể giữ **đậm/nghiêng, tiêu đề, danh sách, trích dẫn, liên kết HTTP(S), bảng và khối code**, gồm xuống dòng và thụt đầu dòng code. Có nút **Sao chép code** riêng. Xuất/nhập JSON và đồng bộ giữ cả cấu trúc định dạng lẫn dấu mốc nguồn; xuất Markdown chuyển các thành phần tương ứng. Ghi chú cũ vẫn đọc được dưới dạng văn bản thuần. Không tải ảnh, CSS, script hoặc tệp đính kèm của trang vào ghi chú; đây không phải bản sao nguyên trạng của cả trang.

Trình giữ định dạng dùng cây dữ liệu với loại thẻ cho phép, không lưu/chạy HTML thô. Nếu đoạn quá phức tạp, tiện ích giữ đầy đủ văn bản thuần thay vì cắt mất nội dung. Giới hạn văn bản 100.000 ký tự/ghi chú; phần định dạng tối đa 2.000 nút, sâu 20 mức và 512 KiB. Nội dung ẩn, mật khẩu và vùng đang soạn không được tự lấy; chọn trực tiếp trong input/textarea thông thường bằng thao tác chủ động có thể lưu văn bản thuần, không có dấu mốc.

Sidebar dùng Shadow DOM đóng. Content script chỉ được đọc ghi chú thuộc đúng trang và đánh dấu đã đọc; không được đọc cấu hình Telegram, token phiên hay gọi API đăng nhập. Highlight dùng CSS Highlight API, không bọc/chèn thẻ vào văn bản gốc của trang. Mỗi lượt tự khôi phục tối đa 30 đoạn, sidebar hiển thị tối đa 100 thẻ để giữ trang nhẹ; toàn bộ ghi chú vẫn có trong thư viện.

## Tài khoản và đồng bộ tùy chọn

Chế độ chưa đăng nhập luôn hoạt động trên máy và không gọi dịch vụ đồng bộ. Đăng nhập không phải điều kiện để lưu, tìm kiếm, chỉnh sửa, nhập hay xuất ghi chú.

Để thử tính năng tài khoản trên máy phát triển:

```powershell
npm.cmd run server
```

Giữ cửa sổ chạy máy chủ, tải lại extension rồi mở **Cài đặt → Tài khoản**. Chọn **Tạo tài khoản** hoặc **Đăng nhập**, nhập email và mật khẩu từ 10 đến 128 ký tự. Cho phép kết nối dịch vụ khi trình duyệt hỏi. Chế độ thử không gửi email xác minh.

- Ô **Chuyển ghi chú trên máy vào tài khoản này** mặc định không chọn. Chỉ khi bạn đồng ý, các ghi chú khách mới được chuyển vào kho tài khoản và đồng bộ. Nếu chưa chuyển lúc đăng nhập, có thể thực hiện sau trong phần tài khoản.
- Kho chưa đăng nhập và kho từng tài khoản được giữ riêng. Đăng xuất quay về kho chưa đăng nhập; ghi chú của tài khoản không được trộn vào đó. Thay đổi chưa gửi vẫn còn trong bộ nhớ cục bộ của tài khoản, chờ đăng nhập lại đúng tài khoản để đồng bộ.
- Khi đã đăng nhập, lưu/sửa/xóa vẫn ghi xuống máy trước rồi gửi máy chủ. Có nút **Đồng bộ ngay** và trạng thái chờ/đang đồng bộ/đã đồng bộ/lỗi. Máy chủ xác nhận thành công mới hiện đã đồng bộ; khi mất mạng, dữ liệu chờ được giữ lại để thử ở lần đồng bộ tiếp theo.
- Đồng bộ dùng revision và bản ghi xóa để hạn chế ghi đè hoặc làm ghi chú đã xóa xuất hiện lại. Nếu hai thiết bị sửa cùng một ghi chú, bản từ máy chủ được giữ ở ID gốc và bản sửa trên máy được tách thành một ghi chú mới có hậu tố **(bản trên máy)**. Một yêu cầu xóa cũ không xóa bản vừa được sửa từ thiết bị khác.
- Phiên đăng nhập có hạn 30 ngày. Khi hết hạn, bạn vẫn có thể ghi chú trên máy trong kho tài khoản và đăng nhập lại để tiếp tục gửi thay đổi.
- Cấu hình kết nối nâng cao, gồm Telegram, cũng tách riêng theo tài khoản và không đồng bộ lên máy chủ. Đăng nhập tài khoản mới không tự mang token Telegram từ kho khách sang.

Hiện thư viện là trang của extension; chưa có trang web độc lập để mở ghi chú trên điện thoại. Đồng bộ trong bản này phục vụ các trình duyệt có cài MindNote và kết nối cùng dịch vụ.

## Kết nối Telegram (tùy chọn)

1. Mở **Cài đặt → Kết nối nâng cao (tùy chọn)** của MindNote, bật **Telegram**.
2. Mở [@BotFather](https://t.me/BotFather), gửi `/newbot` và làm theo hướng dẫn để tạo bot của riêng bạn. Sao chép **bot token**.
3. Mở cuộc trò chuyện với bot vừa tạo, nhấn **Start** và gửi một tin nhắn như `Xin chào`.
4. Dán token vào MindNote, bấm **Tìm cuộc trò chuyện**, cấp quyền kết nối `api.telegram.org` khi trình duyệt hỏi, rồi chọn cuộc trò chuyện của bạn. Không cần dán token vào URL hoặc chia sẻ token với dịch vụ lấy Chat ID.
5. Bấm **Gửi tin nhắn thử đến Telegram**. Thao tác này gửi một tin nhắn thử bằng thông tin đang nhập, chưa lưu cài đặt.
6. Chọn **Lưu vào MindNote và gửi Telegram** nếu muốn tự gửi mỗi ghi chú mới, rồi bấm **Lưu cài đặt**. Hoặc giữ chế độ chỉ lưu trên máy và gửi riêng từng ghi chú qua menu `···`.

Nếu không thấy cuộc trò chuyện, gửi thêm một tin nhắn đến bot và bấm tìm lại. Telegram chỉ giữ các cập nhật trong thời gian giới hạn. Với bot đang dùng webhook hay một ứng dụng khác đang nhận tin, nên tạo bot riêng cho MindNote; tính năng tìm không thay đổi webhook. Bạn cũng có thể tự nhập Chat ID đã biết; kênh công khai có thể dùng `@ten_kenh`, bot cần quyền gửi vào nơi nhận.

Đoạn dài được chia thành các tin nhắn nhỏ. Nếu mất mạng, gửi lỗi hoặc trình duyệt tắt giữa chừng, ghi chú vẫn còn trên máy và có trạng thái lỗi để thử lại. MindNote không tự gửi lại một lần gửi có thể đã thành công; hãy kiểm tra cuộc trò chuyện trước khi thử lại để tránh trùng. Khi bật nhận mặc định, chỉ các ghi chú mới lưu sau đó được tự gửi.

## Dữ liệu và quyền truy cập

- Ghi chú được lưu bằng `chrome.storage.local` trong hồ sơ trình duyệt hiện tại. Khi chưa đăng nhập, dữ liệu chỉ nằm trên máy. Khi đăng nhập, ghi chú trong kho tài khoản được gửi đến dịch vụ đồng bộ đã cấu hình. Nên xuất ghi chú định kỳ; gỡ tiện ích sẽ xóa dữ liệu cục bộ của tiện ích.
- Phiên đăng nhập được lưu trên máy, không chứa mật khẩu. API máy chủ chỉ lưu băm mật khẩu và băm token phiên; ghi chú trên máy chủ chưa được mã hóa đầu cuối. Người vận hành máy chủ và chủ hồ sơ trình duyệt có thể tiếp cận dữ liệu được lưu tại đó. Việc tách kho trong ứng dụng không thay thế bảo vệ tài khoản hệ điều hành trên máy dùng chung.
- Token được ẩn trong giao diện, không mã hóa bằng mật khẩu riêng và không xuất cùng ghi chú. Chỉ phần mở rộng được truy cập vùng lưu này.
- Không có tài nguyên tải từ CDN, phân tích hành vi hay tính năng tự quét trang web. Dịch vụ tài khoản chỉ được sử dụng sau khi người dùng chủ động đăng nhập.
- `storage`: lưu ghi chú/cài đặt; `contextMenus`: mục lưu khi chuột phải; `activeTab` và `scripting`: lấy đoạn được chọn khi bạn chủ động dùng tiện ích và hiện xác nhận; `alarms`: đồng bộ, phục hồi hàng chờ gửi và xóa dấu thông báo.
- Quyền kết nối dịch vụ tài khoản là tùy chọn, được hỏi lúc đăng ký/đăng nhập. Bản phát triển dùng origin loopback `http://127.0.0.1/*`; bản phát hành cần cấu hình domain HTTPS của dịch vụ.
- Nút nổi/sidebar tự hiện dùng quyền tùy chọn theo từng website do bạn bật. Manifest cho phép xin quyền HTTP(S) khi cần, không cấp sẵn quyền đọc mọi website. Chỉ các website đã bật mới được đăng ký content script tự chạy; thu hồi quyền sẽ gỡ giao diện tương ứng.
- Quyền truy cập `https://api.telegram.org/*` chỉ được yêu cầu khi bạn chủ động kết nối Telegram. Nội dung được gửi khi bạn bấm gửi hoặc đặt Telegram làm nơi nhận mặc định.
- Quyền truy cập trang dựa vào `activeTab`, không yêu cầu đọc toàn bộ lịch sử hay mọi trang web thường xuyên.

## Phạm vi phiên bản 0.3

Đã có lưu trên máy không cần đăng nhập, nút nổi theo vùng chọn, sidebar theo trang, dấu mốc quay về nguồn và nội dung có định dạng; thư viện, tìm kiếm không dấu, nhận xét/nhãn, đánh dấu đọc lại, xuất Markdown/JSON, nhập JSON và tài khoản/đồng bộ với máy chủ đi kèm. Telegram là kết nối nâng cao tùy chọn. **Chưa có tích hợp trực tiếp Notion hoặc Google Drive**, đăng nhập Google, xác minh email, khôi phục mật khẩu qua email, thư viện web độc lập, OCR ảnh hoặc AI. Chưa triển khai dịch vụ tài khoản công khai.

Hỗ trợ văn bản chọn được trong trình duyệt. Trang hệ thống như `chrome://`, cửa hàng tiện ích, nội dung vẽ bằng canvas và một số trình xem PDF có hạn chế riêng. Sidebar/nút nổi chạy trong khung chính. Với văn bản trong iframe hoặc khung chat đặc biệt, hãy dùng chuột phải trên đúng đoạn được chọn; nếu không có quyền khung đó, chỉ văn bản trình duyệt cung cấp được lưu. Trang lớn hơn 2 triệu ký tự hoặc 50.000 nút có thể không tạo được dấu mốc; vẫn lưu văn bản. Trên ứng dụng web tải nội dung muộn, việc tô lại được thử có giới hạn; không bảo đảm tìm được nội dung chưa tải hoặc đã bị xóa. Có thể dán vào **Ghi chú nhanh** nếu trang không cho phép lấy trực tiếp. Tiện ích không lấy nội dung từ ứng dụng desktop ngoài trình duyệt.

## Phát triển và kiểm tra

Cần Node.js 22.13 trở lên để chạy kiểm thử/máy chủ dùng SQLite tích hợp (khuyến nghị bản Node LTS hỗ trợ `node:sqlite`). Người dùng cài extension không cần Node.js. Không cần `npm install` hay khóa API để chạy chức năng lưu trên máy.

Để thử từ mã nguồn, nạp trực tiếp thư mục gốc của dự án có `manifest.json`, hoặc chạy `npm.cmd run package` rồi nạp thư mục `dist/mindnote-extension`. Tệp `dist/mindnote-extension.zip` là gói chia sẻ cho người dùng và có thể đính kèm vào GitHub Release.

Để tạo ZIP riêng đúng cấu trúc Chrome Web Store, chạy `npm.cmd run package:store`. Tệp `dist/mindnote-chrome-web-store.zip` có `manifest.json` ngay ở gốc và không chứa README phát triển; ZIP chia sẻ unpacked được giữ riêng. Đây là bước chuẩn bị cấu trúc gói, chưa phải bản đã sẵn sàng gửi duyệt: dịch vụ tài khoản vẫn trỏ loopback, nên cần triển khai HTTPS hoặc tắt luồng tài khoản trong bản phát hành đầu, đồng thời chuẩn bị listing và URL chính sách quyền riêng tư công khai phù hợp tính năng thực tế.

```powershell
npm.cmd test
npm.cmd run check
npm.cmd run smoke
npm.cmd run smoke:page
npm.cmd run smoke:anchors
npm.cmd run smoke:reload
npm.cmd run package
npm.cmd run server
```

- `test`: kiểm thử lưu đồng thời, nhập dữ liệu, tách kho tài khoản, băm mật khẩu/token, quyền truy cập, hai thiết bị sửa/xóa/xung đột, phản hồi đến muộn, giới hạn yêu cầu và dữ liệu SQLite qua lần khởi động lại. API Telegram được giả lập; các kiểm thử tài khoản dùng HTTP thật trên cổng thử và cơ sở dữ liệu riêng.
- `check`: kiểm tra cú pháp JavaScript, manifest và đường dẫn tài nguyên HTML.
- `smoke`: chạy Edge headless trong hồ sơ riêng ở `.tmp/`; kiểm tra giao diện và luồng lưu/chỉnh sửa/tìm kiếm/xóa thật, chụp ảnh thư viện/popup. Có thể đặt biến `MINDNOTE_BROWSER` tới Chromium hỗ trợ nạp extension bằng dòng lệnh. Không dùng hồ sơ trình duyệt cá nhân.
- `smoke:page`: fixture runtime riêng với quyền loopback trong bản sao; máy chủ bài đọc thử dùng cổng ngẫu nhiên, kiểm tra nút nổi, sidebar, định dạng, khôi phục sau tải lại, mở đúng đoạn, cảnh báo nguồn đổi và tắt theo website. Manifest sản phẩm vẫn chỉ xin quyền website khi người dùng chọn.
- `smoke:anchors`: kiểm tra DOM thật cho đoạn lặp, thay đổi vị trí, nội dung ẩn, mật khẩu, định dạng code/danh sách/bảng và giới hạn trang.
- `smoke:reload`: kiểm thử F5 với sidebar mở/đóng, mở từ popup chưa bật riêng website, CSP nghiêm ngặt và trang gỡ node giao diện. Có thể đặt `MINDNOTE_BROWSER` tới Chrome hoặc Edge. Với Chrome bản thường, fixture được nạp bằng CDP `Extensions.loadUnpacked` qua pipe trong hồ sơ thử riêng; không thay cấu hình trình duyệt cá nhân.
- `package`: chép đúng các tệp cần dùng vào `dist/mindnote-extension` và tạo ZIP; không đóng gói dữ liệu thử nghiệm hoặc hồ sơ trình duyệt.
- `server`: chạy API tài khoản và đồng bộ trên `127.0.0.1:8787`, lưu SQLite trong `server/data/mindnote.sqlite`; không cung cấp giao diện web công khai.

Trong môi trường phát triển bị hạn chế tạo tiến trình sandbox của trình duyệt, có thể đặt `MINDNOTE_NO_SANDBOX=1` riêng cho lệnh smoke. Chế độ này chỉ dùng hồ sơ thử và các trang extension cục bộ. Chrome bản thông thường đã bỏ cờ nạp extension bằng dòng lệnh; dùng Edge hoặc Chrome for Testing cho smoke, còn cài dùng thật vẫn theo **Load unpacked** ở trên.

Smoke tài khoản có thể bật bằng `MINDNOTE_ACCOUNT_SMOKE=1`, chỉ chạy với cấu hình loopback mặc định và cơ sở dữ liệu riêng trong `.tmp/`. Nếu không xác nhận được hộp thoại cấp quyền trong headless, bước tài khoản sẽ được ghi rõ là bỏ qua; chế độ khách vẫn được kiểm tra đầy đủ. Các kiểm thử Node xác minh luồng tài khoản/đồng bộ qua HTTP độc lập với hộp thoại trình duyệt.

Để kiểm tra đầy đủ giao diện sau khi đã có quyền loopback, thêm `MINDNOTE_ACCOUNT_TEST_FIXTURE=1`. Script sao chép một danh sách cố định các tệp runtime sang thư mục thử, chỉ thêm quyền loopback bắt buộc trong manifest của bản sao, và chạy đăng ký/đăng nhập/đồng bộ/đăng xuất bằng dữ liệu thử riêng. Manifest của sản phẩm vẫn giữ quyền này là tùy chọn. Ví dụ trên PowerShell:

```powershell
$env:MINDNOTE_ACCOUNT_SMOKE = '1'
$env:MINDNOTE_ACCOUNT_TEST_FIXTURE = '1'
npm.cmd run smoke
```

Sau khi thay đổi mã nguồn, mở trang quản lý extension và bấm **Reload / Tải lại**. Nếu đang nạp bản `dist`, chạy lại `npm.cmd run package` trước. Giữ nguyên đường dẫn thư mục đã nạp để tránh tạo một extension ID khác và một vùng dữ liệu khác.

## Cấu trúc

```text
manifest.json        Cấu hình Manifest V3 và quyền
background.js        Bắt thao tác lưu, xử lý message, hàng chờ Telegram
lib/model.js         Kiểm tra dữ liệu và lưu tuần tự tránh ghi đè
lib/sync.js          Bản ghi công khai, chuyển/nhập dữ liệu, hợp nhất đồng bộ
lib/account-client.js HTTP client tài khoản và đồng bộ
lib/rich-content.js   Kiểm tra cây định dạng, hiển thị an toàn và xuất Markdown
lib/page-tools.js     Quyền theo website, API giới hạn theo trang và mở nguồn
content/             Nút nổi, sidebar, lấy định dạng và tìm/tô lại đoạn nguồn
config.js            Địa chỉ dịch vụ tài khoản do bên phát triển cấu hình
lib/telegram.js      Telegram API, chia tin và lỗi an toàn
popup.*              Lưu nhanh và ghi chú gần đây
library.*            Thư viện, bộ lọc, chỉnh sửa và xuất dữ liệu
options.*            Tài khoản tùy chọn và kết nối nâng cao
server/              API tài khoản, SQLite và đồng bộ theo từng người dùng
tests/               Kiểm thử bằng Node.js
scripts/             Kiểm tra, chạy trình duyệt thử và đóng gói
```

Tài liệu nền tảng: [Chrome extensions](https://developer.chrome.com/docs/extensions), [Telegram Bot API](https://core.telegram.org/bots/api).
