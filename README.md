# Heatmap AIBox — API Heatmap Gaussian dari NVR

API Next.js yang membungkus NVR History Object REST API, supaya bisa langsung
dapat **daftar gambar terakhir** dan **gambar yang sudah ada heatmap gaussian**-nya.

## Cara jalanin

```bash
npm install
cp .env.example .env.local   # lalu isi NVR_TOKEN
npm run dev                  # http://localhost:3000
```

> `.env.local` di-gitignore karena berisi token. Template-nya ada di `.env.example`.

Buka `http://localhost:3000` untuk UI viewer.

### Alur pemakaian

1. Isi `guid` + `id` → klik **Muat Daftar** → keluar daftar jam (cepat, belum ada proses berat).
2. **Klik salah satu jam** → baru di sinilah titik deteksi di-poll dan gaussian diproses.
   Selama proses (~3–4 detik) muncul indikator: spinner, tahapan proses, progress bar,
   dan penghitung detik. Kalau gagal, muncul pesan error + tombol **Coba lagi**.
3. Setelah selesai tampil gambar ber-heatmap + info: jumlah titik, dimensi, durasi, ukuran file.

## Postman Collection

Klik tombol **⬇ Download Postman Collection** di pojok kanan atas UI, atau:

```bash
curl -O -J http://localhost:3000/api/postman
```

Collection dibuat dinamis mengikuti host yang sedang dipakai, berisi 3 request
(List → Get Heatmap → Debug). Request #1 punya test script yang otomatis menyimpan
`imgpath` terbaru ke collection variable, jadi request #2 langsung bisa dijalankan
tanpa copy-paste manual. Untuk menyimpan gambarnya, pakai **Send and Download**.

Konfigurasi ada di `.env.local`:

| Variabel | Isi |
|---|---|
| `NVR_BASE_URL` | `http://192.168.88.248:8989` |
| `NVR_TOKEN` | Bearer token JWT |
| `NVR_TZ_OFFSET` | `+07:00` (WIB) |
| `NVR_DEFAULT_DETECT_ID` | id stream deteksi default (`74028`) |

## PENTING: id gambar ≠ id deteksi

Di NVR ini, untuk kamera yang sama, **gambar dan data deteksi ada di id yang berbeda**:

- `id=74039` → punya gambar (`list-image`), tapi data deteksinya kosong
- `id=74028` → punya data deteksi (titik orang), dipakai untuk heatmap

Jadi parameter `id` = id gambar, dan `detect_id` = id deteksi. Kalau `detect_id`
tidak dikirim, dipakai `NVR_DEFAULT_DETECT_ID`, lalu fallback ke `id`.

---

## 1. `GET /api/heatmap/list`

Ambil N gambar terakhir beserta jamnya.

**Query**

| Param | Wajib | Default | Keterangan |
|---|---|---|---|
| `guid` | ya | — | camera guid |
| `id` | ya | — | id stream gambar (mis. `74039`) |
| `detect_id` | tidak | env | id stream deteksi (mis. `74028`) |
| `limit` | tidak | `10` | jumlah gambar terakhir (maks 200) |
| `type` | tidak | `ori_image` | tipe gambar |
| `hours` | tidak | `24` | jangkauan pencarian ke belakang (jam) |
| `end` | tidak | sekarang | batas akhir waktu (ISO) |

**Contoh**

```bash
curl "http://localhost:3000/api/heatmap/list?guid=acd19678a21e969320a6&id=74039&detect_id=74028&limit=10"
```

**Respons**

```json
{
  "error": false,
  "message": "success",
  "data": {
    "guid": "acd19678a21e969320a6",
    "count": 10,
    "images": [
      {
        "imgpath": "2026073114/74039/ori_image/142422464.jpg",
        "time": "2026-07-31T07:24:22.464Z",
        "label": "142422464",
        "heatmap_url": "/api/heatmap/image?guid=...&id=74039&imgpath=...&detect_id=74028"
      }
    ]
  }
}
```

Urutan **terbaru dulu**. `heatmap_url` tinggal dipakai langsung di `<img src>`.

---

## 2. `GET /api/heatmap/image`

Balikin **JPEG** gambar asli yang sudah ditimpa heatmap gaussian.

**Query**

| Param | Wajib | Default | Keterangan |
|---|---|---|---|
| `guid` | ya | — | camera guid |
| `id` | ya | — | id stream gambar |
| `imgpath` | ya | — | path dari endpoint list |
| `detect_id` | tidak | env | id stream deteksi |
| `window` | tidak | `120` | durasi ambil titik (detik), **2 menit terakhir** sebelum jam gambar |
| `auto_widen` | tidak | aktif | `0` untuk mematikan pelebaran window otomatis saat hasil kosong |
| `radius` | tidak | `60` | radius sebaran gaussian (piksel) |
| `opacity` | tidak | `0.75` | opasitas overlay `0..1` |
| `scale` | tidak | `0.25` | resolusi grid kerja (makin kecil makin cepat) |
| `debug` | tidak | — | `1` → balas JSON statistik, bukan gambar |

**Contoh**

```bash
curl "http://localhost:3000/api/heatmap/image?guid=acd19678a21e969320a6&id=74039&detect_id=74028&imgpath=2026073114/74039/ori_image/140422082.jpg" --output heat.jpg
```

Response header berisi info berguna: `X-Heatmap-Points`, `X-Image-Time`, `X-Image-Size`,
`X-Heatmap-Empty`, `X-Window-Seconds`, `X-Window-Widened`.

### Kenapa kadang heatmap-nya kosong?

Karena **memang kadang tidak ada orang** pada window tersebut — bukan bug. Hasil
pengukuran nyata pada 10 gambar berurutan (window 60 detik):

| Jam | Titik |
|---|---|
| 07:39 | **0** ← ruangan sepi |
| 07:34 | 32 |
| 07:29 | 8 |
| 07:24 | **0** ← ruangan sepi |
| 07:19 | **0** ← ruangan sepi |
| 07:14 | 618 |
| 07:09 | 734 |

Pada kasus kosong, NVR mengembalikan **0 frame** — jadi tidak ada data yang hilang
di sisi API. Yang bisa dilakukan adalah **memperlebar rentang waktu**, dan itulah
dua perubahan berikut:

1. **Default window jadi 120 detik** (dari 60) — menjangkau lebih banyak aktivitas.
2. **Auto-widen**: kalau window tetap kosong, API otomatis mencoba **sekali lagi**
   dengan window 3x lebih lebar (360 detik) sebelum menyerah.

Kalau hasilnya tetap kosong, UI menampilkan pemberitahuan kuning yang tegas
menyatakan "tidak ada orang terdeteksi — ini bukan error", supaya tidak
tertukar dengan kegagalan render.

Cek dulu ada berapa titik tanpa render gambar:

```bash
curl "...&imgpath=...&debug=1"
```

---

## Cara kerja heatmap

1. Ambil gambar asli (`/history-object/image/...`) dan data deteksi
   (`/history-object?type=json`) **paralel**.
2. Window deteksi = **1 menit terakhir sebelum jam gambar** — sesuai kebutuhan
   supaya respons upstream tidak berat (respons 1 menit saja sudah ~8 MB karena
   memuat crop base64 per objek; crop-nya langsung dibuang, hanya bounding box dipakai).
3. Tiap bbox orang `[x1,y1,x2,y2]` diubah jadi **titik pijak** = tengah-bawah bbox
   (`x=(x1+x2)/2`, `y=y2`). Dipakai titik kaki, bukan pusat badan, supaya panasnya
   jatuh di lantai — sesuai maksud heatmap okupansi.
4. Titik diakumulasi ke grid ¼ resolusi → blur gaussian separable → normalisasi
   `sqrt` (biar ekor lemah tetap kelihatan) → colormap jet (biru→cyan→hijau→kuning→merah)
   → upscale → komposit di atas gambar asli.

Koordinat deteksi sudah dalam piksel gambar (1920×1080), jadi tidak perlu penskalaan.

## Ketahanan koneksi

NVR kadang tidak terjangkau atau memutus koneksi di tengah request. Sebelumnya
ini muncul sebagai pesan `fetch failed` yang tidak menjelaskan apa-apa. Sekarang:

- **Retry otomatis** 2x dengan backoff untuk kegagalan jaringan sementara
  (error 4xx tidak di-retry karena mengulang request yang salah tidak akan berhasil).
- **Fail fast**: kalau NVR benar-benar mati, gagal dalam ~13 detik, bukan ~33 detik.
- **Pesan error jelas**, menyebut host dan penyebabnya, mis.
  `Tidak bisa menghubungi NVR di http://192.168.88.248:8989: tidak ada respons dalam 4000ms — service kemungkinan mati atau jaringan terputus`

Batas waktu connect hanya berlaku sampai header diterima, **bukan** durasi transfer —
jadi respons besar yang lambat tetap boleh selesai.

Variabel terkait di `.env.local`: `NVR_RETRIES`, `NVR_CONNECT_TIMEOUT_MS`, `NVR_DEFAULT_WINDOW_SEC`.

## Catatan performa

- Render penuh 1920×1080 ≈ **3–4 detik**, mayoritas dihabiskan menunggu respons
  JSON upstream, bukan render.
- Gambar historis tidak berubah → response di-cache `max-age=3600`.
- Kalau mau lebih cepat: turunkan `scale` (mis. `0.15`) atau perkecil `window`.

## Struktur

```
app/
  api/heatmap/list/route.js    daftar gambar terakhir
  api/heatmap/image/route.js   render JPEG + heatmap
  api/postman/route.js         download Postman collection
  page.js                      UI viewer + indikator loading
lib/
  nvr.js                       client upstream NVR + parsing waktu
  heatmap.js                   gaussian blur, colormap, komposit
```
