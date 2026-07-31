/**
 * GET /api/postman
 *
 * Unduh Postman Collection (v2.1) untuk menguji API heatmap ini.
 * Collection dibangun dinamis supaya base URL selalu ikut host yang sedang
 * dipakai (localhost saat dev, IP/domain saat sudah dideploy).
 */

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const GUID = "acd19678a21e969320a6";
const IMAGE_ID = "74039";
const DETECT_ID = "74028";
const SAMPLE_IMGPATH = "2026073114/74039/ori_image/140422082.jpg";

function q(key, value, description, disabled = false) {
  const item = { key, value, description };
  if (disabled) item.disabled = true;
  return item;
}

export async function GET(request) {
  const origin = request.nextUrl.origin;

  const collection = {
    info: {
      _postman_id: "b7f1c4e2-8a3d-4c19-9f2b-heatmapaibox01",
      name: "Heatmap AIBox — Gaussian Heatmap API",
      description: [
        "API heatmap gaussian dari data deteksi NVR AIBox.",
        "",
        "## Alur pakai",
        "1. **List Gambar Terakhir** — kirim `guid` + `id`, dapat N gambar terakhir beserta jamnya.",
        "2. Ambil salah satu `imgpath` dari respons.",
        "3. **Get Gambar + Heatmap** — kirim `imgpath` tadi, dapat JPEG yang sudah ada heatmap-nya.",
        "",
        "Request #1 otomatis menyimpan `imgpath` terbaru ke variable `imgpath`,",
        "jadi request #2 bisa langsung dijalankan tanpa copy-paste manual.",
        "",
        "## PENTING: id gambar != id deteksi",
        "Pada NVR ini, untuk kamera yang sama, gambar dan data deteksi berada di id berbeda:",
        "- `id` = " + IMAGE_ID + " → stream **gambar**",
        "- `detect_id` = " + DETECT_ID + " → stream **deteksi** (titik orang)",
        "",
        "Titik gaussian diambil dari **2 menit terakhir** sebelum jam gambar,",
        "supaya respons upstream tidak berat. Kalau window itu kosong, API",
        "otomatis mencoba sekali lagi dengan window lebih lebar (3x).",
        "",
        "Heatmap yang kosong belum tentu bug — bisa saja memang tidak ada orang.",
        "Cek header `X-Heatmap-Empty` atau jalankan request Debug untuk memastikan.",
      ].join("\n"),
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    variable: [
      { key: "baseUrl", value: origin, type: "string" },
      { key: "guid", value: GUID, type: "string" },
      { key: "id", value: IMAGE_ID, type: "string" },
      { key: "detect_id", value: DETECT_ID, type: "string" },
      { key: "imgpath", value: SAMPLE_IMGPATH, type: "string" },
    ],
    item: [
      {
        name: "1. List Gambar Terakhir",
        event: [
          {
            listen: "test",
            script: {
              type: "text/javascript",
              exec: [
                "const json = pm.response.json();",
                "pm.test('status 200', () => pm.response.to.have.status(200));",
                "pm.test('tidak error', () => pm.expect(json.error).to.eql(false));",
                "",
                "// Simpan imgpath terbaru supaya request #2 langsung bisa jalan.",
                "if (json.data && json.data.images && json.data.images.length) {",
                "  pm.collectionVariables.set('imgpath', json.data.images[0].imgpath);",
                "  console.log('imgpath tersimpan:', json.data.images[0].imgpath);",
                "} else {",
                "  console.warn('Daftar gambar kosong — coba perbesar parameter hours.');",
                "}",
              ],
            },
          },
        ],
        request: {
          method: "GET",
          header: [{ key: "Accept", value: "application/json" }],
          url: {
            raw: "{{baseUrl}}/api/heatmap/list?guid={{guid}}&id={{id}}&detect_id={{detect_id}}&limit=10",
            host: ["{{baseUrl}}"],
            path: ["api", "heatmap", "list"],
            query: [
              q("guid", "{{guid}}", "(Wajib) camera guid"),
              q("id", "{{id}}", "(Wajib) id stream GAMBAR"),
              q("detect_id", "{{detect_id}}", "id stream DETEKSI — beda dari id gambar"),
              q("limit", "10", "Jumlah gambar terakhir (default 10, maks 200)"),
              q("type", "ori_image", "Tipe gambar (default ori_image)", true),
              q("hours", "24", "Jangkauan pencarian ke belakang, jam (default 24)", true),
              q("end", "2026-07-31T14:00:00+07:00", "Batas akhir waktu (default: sekarang)", true),
            ],
          },
          description:
            "Mengembalikan N gambar terakhir, urut terbaru dulu. Tiap item berisi " +
            "`imgpath`, `time`, dan `heatmap_url` yang siap dipakai langsung.",
        },
      },
      {
        name: "2. Get Gambar + Heatmap (JPEG)",
        request: {
          method: "GET",
          header: [{ key: "Accept", value: "image/jpeg" }],
          url: {
            raw: "{{baseUrl}}/api/heatmap/image?guid={{guid}}&id={{id}}&detect_id={{detect_id}}&imgpath={{imgpath}}",
            host: ["{{baseUrl}}"],
            path: ["api", "heatmap", "image"],
            query: [
              q("guid", "{{guid}}", "(Wajib) camera guid"),
              q("id", "{{id}}", "(Wajib) id stream GAMBAR"),
              q("detect_id", "{{detect_id}}", "id stream DETEKSI"),
              q("imgpath", "{{imgpath}}", "(Wajib) path dari request #1"),
              q("window", "120", "Durasi ambil titik dalam detik (default 120 = 2 menit)", true),
              q("auto_widen", "0", "Set 0 untuk mematikan pelebaran window otomatis", true),
              q("radius", "60", "Radius sebaran gaussian, piksel (default 60)", true),
              q("opacity", "0.75", "Opasitas overlay 0..1 (default 0.75)", true),
              q("scale", "0.25", "Resolusi grid kerja — kecilkan agar lebih cepat", true),
            ],
          },
          description: [
            "Mengembalikan **JPEG** gambar asli yang sudah ditimpa heatmap gaussian.",
            "",
            "Klik **Send and Download** di Postman untuk menyimpan gambarnya.",
            "",
            "Response header berisi info berguna:",
            "- `X-Heatmap-Points` — jumlah titik yang dipakai",
            "- `X-Heatmap-Empty` — `1` bila tidak ada orang terdeteksi (bukan error)",
            "- `X-Window-Seconds` — window yang benar-benar dipakai",
            "- `X-Window-Widened` — `1` bila window dilebarkan otomatis",
            "- `X-Image-Time` — waktu gambar",
            "- `X-Image-Size` — dimensi gambar",
          ].join("\n"),
        },
      },
      {
        name: "3. Debug — Cek Jumlah Titik (JSON)",
        request: {
          method: "GET",
          header: [{ key: "Accept", value: "application/json" }],
          url: {
            raw: "{{baseUrl}}/api/heatmap/image?guid={{guid}}&id={{id}}&detect_id={{detect_id}}&imgpath={{imgpath}}&debug=1",
            host: ["{{baseUrl}}"],
            path: ["api", "heatmap", "image"],
            query: [
              q("guid", "{{guid}}", "(Wajib) camera guid"),
              q("id", "{{id}}", "(Wajib) id stream GAMBAR"),
              q("detect_id", "{{detect_id}}", "id stream DETEKSI"),
              q("imgpath", "{{imgpath}}", "(Wajib) path dari request #1"),
              q("debug", "1", "Balas JSON statistik, bukan gambar"),
            ],
          },
          description:
            "Cek berapa titik yang terdeteksi pada window 1 menit **tanpa** merender gambar. " +
            "Berguna saat hasil heatmap terlihat kosong — kalau `person_points` = 0, " +
            "kemungkinan besar `detect_id` salah.",
        },
      },
    ],
  };

  const body = JSON.stringify(collection, null, 2);
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="Heatmap-AIBox-API.postman_collection.json"',
      "Cache-Control": "no-store",
    },
  });
}
