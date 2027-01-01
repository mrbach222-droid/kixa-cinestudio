# KIXA CineStudio — Xưởng Làm Phim Ngắn AI trên Cloudflare

Web App Studio (chuẩn PWA cho cả **Máy tính & Điện thoại**) tận dụng trọn vẹn hệ sinh thái API của [kixa.media](https://kixa.media/) để sản xuất phim ngắn AI từ ý tưởng đến file phim MP4 hoàn chỉnh.

## Tính năng chính
1. **AI Biên kịch & Chia cảnh (1 chạm)**: Gọi trực tiếp LLM trên KIXA (`GLM-5.3-Flash`, `DeepSeek-V4.1-Flash`) tự động sinh tên phim, tóm tắt, hồ sơ nhân vật, bối cảnh và chia từng Shot chi tiết.
2. **Hồ sơ Nhân vật & Bối cảnh cố định (Character & World Bible)**: Tạo ảnh gốc bằng `Muse Image` (160 đ/ảnh) hoặc tải ảnh từ máy, tự động gắn ảnh tham chiếu và dịch cú pháp `@Ảnh 1` / `@Image1` / `@image1` đúng chuẩn từng máy chủ `SV`.
3. **Bàn dựng Storyboard & Render Hàng Loạt thông minh**:
   - Hỗ trợ 5 chế độ quay: *Đồng nhất nhân vật (Multi-Ref)*, *Từ ảnh mở đầu (I2V)*, *Nối khung đầu–cuối (Start & End)*, *Thoại khớp môi (Lip-Sync + thu âm trực tiếp)*, *Từ văn bản (T2V)*.
   - Lấy **báo giá VNĐ chính xác** (`/v1/generations/estimate`), chống đội giá (`X-Expected-Price`), chạy song song nhiều cảnh và tự chuyển sang `SV` dự phòng khi bảo trì.
4. **Phòng chiếu & Xuất phim ngắn**:
   - Chiếu liền mạch các cảnh kèm phụ đề lời thoại.
   - **Ghép trực tiếp thành 1 file phim ngắn (`.mp4` / `.webm`)** có âm thanh + đốt phụ đề ngay trên trình duyệt.
   - **Tải gói hậu kỳ `.ZIP` không nén** giữ nguyên 100% chất lượng gốc (1080p/2K/4K) kèm phụ đề `.SRT` khớp giây để dựng thêm trên CapCut / Premiere.
5. **Đồng bộ Máy tính & Điện thoại**: Tự lưu trên thiết bị (`IndexedDB`), hỗ trợ đồng bộ đám mây qua Cloudflare KV (`PROJECTS_KV`) và chia sẻ file `.kixafilm.json`.

## Triển khai lên Cloudflare (Miễn phí)

### Cách 1: Deploy 1 lệnh bằng Wrangler (kèm tự tạo KV đồng bộ đa thiết bị)
```bash
npm install
npm run deploy:kv
```
*(Hoặc `npm run deploy` nếu không cần tạo KV).*

### Cách 2: Kết nối GitHub trên Cloudflare Dashboard
1. Vào **Cloudflare Dashboard** -> **Workers & Pages** -> **Create** -> **Import a repository**.
2. Chọn repository này:
   - **Build command**: *(để trống)*
   - **Deploy command**: `npx wrangler deploy`
3. *(Tuỳ chọn)* Vào **Settings -> Bindings**:
   - Thêm KV Namespace với tên biến `PROJECTS_KV` để bật đồng bộ đám mây giữa Điện thoại và Máy tính.
   - Hoặc thêm Secret `KIXA_API_KEY` nếu muốn gắn cố định API Key trên Worker của riêng bạn.
