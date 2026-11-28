# 忠信 FRP 雙語教案活動專頁

這是一個可直接部署至 GitHub Pages 的純靜態網站，不需安裝套件或建置工具。

## 上線方式

將 `frp-events` 內的所有檔案放到 `DuCJ-creator/events` 專案中的一個公開資料夾（例如 `frp-events/`），即可透過：

`https://ducj-creator.github.io/events/frp-events/`

瀏覽網站。

## 自動載入圖片、PDF 與影片

網站會透過 GitHub 公開 API 自動讀取以下資料夾：

- `media/recitation/`：英語朗讀比賽
- `media/speech/`：英語演講比賽
- `media/debate/`：英文演講與辯論
- `media/pbl/`：PBL 活動課程
- `media/preparation/`：比賽備戰
- `media/experience/`：雙語體驗課程

支援 JPG、JPEG、PNG、WebP、GIF、AVIF、MP4、WebM、MOV 與 PDF。將檔案上傳到對應資料夾後，重新整理活動頁面即可看見。

## 加入 YouTube 影片

編輯 `data/events.json`，在活動的 `youtubeUrls` 陣列中加入完整 YouTube 連結：

```json
"youtubeUrls": [
  "https://www.youtube.com/watch?v=VIDEO_ID"
]
```

頁面會自動顯示 YouTube 封面，點擊後在站內播放。

## 修改活動內容

所有標題、說明、活動連結、素材資料夾和 YouTube 連結都集中在 `data/events.json`。網站預設也會讀取現有的 `speaking/images/` 作為「比賽備戰」圖片集。
