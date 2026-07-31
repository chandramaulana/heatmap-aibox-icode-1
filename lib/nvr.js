/**
 * Client untuk NVR History Object REST API.
 *
 * Semua fungsi di sini hanya membungkus 3 endpoint upstream:
 *   GET /history-object/list-image  -> daftar path gambar
 *   GET /history-object             -> data deteksi (titik orang) per rentang waktu
 *   GET /history-object/image/...   -> file jpg
 */

const BASE_URL = (process.env.NVR_BASE_URL || "http://192.168.88.248:8989").replace(/\/+$/, "");
const TOKEN = process.env.NVR_TOKEN || "";
const TZ_OFFSET = process.env.NVR_TZ_OFFSET || "+07:00";

/** Offset timezone NVR dalam menit (mis. "+07:00" -> 420). */
function tzOffsetMinutes() {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(TZ_OFFSET);
  if (!m) return 0;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
}

/**
 * Format Date -> string ISO dengan offset NVR, mis. 2026-07-31T13:59:00+07:00.
 * NVR menolak format "Z", jadi kita render waktu lokal-NVR secara eksplisit.
 */
export function toNvrTime(date) {
  const shifted = new Date(date.getTime() + tzOffsetMinutes() * 60_000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}` +
    `T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}` +
    TZ_OFFSET
  );
}

/**
 * Parse path gambar NVR menjadi Date.
 * Format: "2026073113/74039/ori_image/135922078.jpg"
 *          YYYYMMDDHH  /id   /type     /HHMMSSmmm.jpg
 * Nama file adalah jam-menit-detik-milidetik pada zona waktu NVR.
 */
export function parseImagePathTime(imgpath) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})\/[^/]+\/[^/]+\/(\d{2})(\d{2})(\d{2})(\d{1,3})?\.jpg$/i.exec(
    imgpath
  );
  if (!m) return null;
  const [, yyyy, mm, dd, , HH, MM, SS, ms] = m;
  // Bangun sebagai UTC lalu kurangi offset -> instant yang benar.
  const asUtc = Date.UTC(
    +yyyy,
    +mm - 1,
    +dd,
    +HH,
    +MM,
    +SS,
    ms ? +String(ms).padEnd(3, "0") : 0
  );
  return new Date(asUtc - tzOffsetMinutes() * 60_000);
}

function authHeaders(accept) {
  const h = { Accept: accept };
  if (TOKEN) h.Authorization = `Bearer ${TOKEN}`;
  return h;
}

const RETRIES = Math.max(0, parseInt(process.env.NVR_RETRIES || "2", 10) || 0);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Kalau NVR mati/tidak terjangkau, TCP connect menggantung sampai timeout
 * bawaan Node (10 detik); dikalikan retry jadi terasa sangat lama.
 *
 * Batas ini hanya berlaku untuk fase MENUNGGU RESPONS HEADER, bukan durasi
 * transfer body — jadi host mati ketahuan cepat, sementara respons besar
 * yang lambat tetap boleh diselesaikan.
 */
const CONNECT_TIMEOUT_MS = Math.max(
  500,
  parseInt(process.env.NVR_CONNECT_TIMEOUT_MS || "4000", 10) || 4000
);

/**
 * Gabungkan beberapa AbortSignal jadi satu (AbortSignal.any belum tersedia
 * di semua runtime yang mungkin dipakai).
 */
function anySignal(signals) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const ctrl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

/**
 * `fetch` di Node melempar TypeError("fetch failed") untuk SEMUA masalah
 * jaringan — pesannya tidak memberi tahu apa-apa ke pengguna. Di sini
 * penyebab aslinya (err.cause) diterjemahkan jadi pesan yang bisa ditindak.
 */
function describeNetworkError(err) {
  const code = err?.cause?.code || err?.code || "";
  const map = {
    ECONNREFUSED: "koneksi ditolak — service NVR kemungkinan mati",
    EHOSTUNREACH: "host tidak terjangkau — cek jaringan/VPN ke NVR",
    ENETUNREACH: "jaringan tidak terjangkau — cek koneksi ke subnet NVR",
    ETIMEDOUT: "koneksi timeout — NVR tidak merespons",
    ECONNRESET: "koneksi diputus NVR di tengah transfer",
    ENOTFOUND: "alamat NVR tidak ditemukan (DNS)",
    EAI_AGAIN: "resolusi DNS gagal sementara",
  };
  const why = map[code] || err?.cause?.message || err?.message || "penyebab tidak diketahui";
  return `Tidak bisa menghubungi NVR di ${BASE_URL} (${code || "network error"}): ${why}`;
}

/**
 * Jalankan `fn` dengan retry + backoff untuk kegagalan yang sifatnya sementara.
 * Error 4xx tidak di-retry karena mengulang request yang salah tidak akan berhasil.
 */
async function withRetry(fn, { retries = RETRIES, label = "request" } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      const status = err instanceof NvrError ? err.status : 0;
      const retryable = !(status >= 400 && status < 500);
      if (!retryable || attempt === retries) break;
      // backoff: 400ms, 800ms, ...
      await sleep(400 * 2 ** attempt);
    }
  }
  if (lastErr instanceof NvrError) throw lastErr;
  throw new NvrError(describeNetworkError(lastErr), 502, `saat ${label}`);
}

async function getJson(url, { timeoutMs = 60_000, label = "ambil data" } = {}) {
  return withRetry(
    async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let connectAborted = false;
      try {
        // Timeout connect berlaku sampai header diterima; setelah itu
        // dibatalkan supaya download body besar tidak ikut terpotong.
        const connectCtl = new AbortController();
        const connectTimer = setTimeout(() => {
          connectAborted = true;
          connectCtl.abort();
        }, CONNECT_TIMEOUT_MS);
        let res;
        try {
          res = await fetch(url, {
            headers: authHeaders("application/json"),
            signal: anySignal([ctrl.signal, connectCtl.signal]),
            cache: "no-store",
          });
        } finally {
          clearTimeout(connectTimer);
        }
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new NvrError(
            `Upstream ${res.status} ${res.statusText}`,
            res.status,
            body.slice(0, 400)
          );
        }
        return await res.json();
      } catch (err) {
        if (err.name === "AbortError") {
          // Bedakan: gagal menyambung vs respons yang terlalu lama.
          if (connectAborted) {
            throw new NvrError(
              `Tidak bisa menghubungi NVR di ${BASE_URL}: tidak ada respons dalam ` +
                `${CONNECT_TIMEOUT_MS}ms — service kemungkinan mati atau jaringan terputus`,
              502
            );
          }
          throw new NvrError(`Upstream timeout setelah ${timeoutMs}ms`, 504);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    { label }
  );
}

export class NvrError extends Error {
  constructor(message, status = 502, detail = "") {
    super(message);
    this.name = "NvrError";
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Ambil daftar path gambar untuk satu kamera dalam rentang waktu.
 * @returns {Promise<string[]>} path relatif, mis. "2026073113/74039/ori_image/135922078.jpg"
 */
export async function listImages({ guid, id, type = "ori_image", start, end }) {
  const qs = new URLSearchParams({
    guid,
    id: String(id),
    type,
    start: toNvrTime(start),
    end: toNvrTime(end),
  });
  const json = await getJson(`${BASE_URL}/history-object/list-image?${qs}`);

  // Bentuk respons: data.imgpath.<type> = [...]. Ambil bucket yang diminta,
  // fallback ke gabungan semua bucket kalau namanya beda.
  const buckets = json?.data?.imgpath || {};
  const picked = buckets[type];
  if (Array.isArray(picked)) return picked;
  return Object.values(buckets)
    .filter(Array.isArray)
    .flat();
}

/**
 * Ambil data deteksi objek (titik orang) untuk rentang waktu.
 * PENTING: respons upstream memuat crop base64 per objek dan bisa
 * puluhan MB. Kita hanya butuh bounding box, jadi buang sisanya
 * sesegera mungkin agar memori tidak meledak.
 *
 * @returns {Promise<Array<{x1:number,y1:number,x2:number,y2:number,label:string,trackId:number,time:number}>>}
 */
export async function fetchDetections({ guid, id, start, end, timeoutMs = 120_000 }) {
  const qs = new URLSearchParams({
    guid,
    id: String(id),
    type: "json",
    start: toNvrTime(start),
    end: toNvrTime(end),
  });
  const json = await getJson(`${BASE_URL}/history-object?${qs}`, { timeoutMs });

  const frames = Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const frame of frames) {
    const dets = Array.isArray(frame?.detect) ? frame.detect : [];
    for (const d of dets) {
      // Format: [x1, y1, x2, y2, label, trackId]
      if (!Array.isArray(d) || d.length < 4) continue;
      const [x1, y1, x2, y2, label, trackId] = d;
      if (![x1, y1, x2, y2].every((n) => typeof n === "number" && Number.isFinite(n))) continue;
      out.push({
        x1,
        y1,
        x2,
        y2,
        label: typeof label === "string" ? label : "",
        trackId: typeof trackId === "number" ? trackId : null,
        time: typeof frame.time === "number" ? frame.time : null,
      });
    }
  }
  return out;
}

/**
 * Ambil satu file gambar sebagai Buffer.
 * @param {string} imgpath path relatif dari list-image
 */
export async function fetchImage({ guid, imgpath, timeoutMs = 60_000 }) {
  return withRetry(
    async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let connectAborted = false;
      try {
        // imgpath berisi "/" yang bermakna sebagai struktur path -> jangan di-encode.
        const url = `${BASE_URL}/history-object/image/${encodeURIComponent(guid)}/${imgpath}`;
        const connectCtl = new AbortController();
        const connectTimer = setTimeout(() => {
          connectAborted = true;
          connectCtl.abort();
        }, CONNECT_TIMEOUT_MS);
        let res;
        try {
          res = await fetch(url, {
            headers: authHeaders("image/jpeg"),
            signal: anySignal([ctrl.signal, connectCtl.signal]),
            cache: "no-store",
          });
        } finally {
          clearTimeout(connectTimer);
        }
        if (!res.ok) {
          throw new NvrError(`Gagal ambil gambar: ${res.status} ${res.statusText}`, res.status);
        }
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (err.name === "AbortError") {
          if (connectAborted) {
            throw new NvrError(
              `Tidak bisa menghubungi NVR di ${BASE_URL}: tidak ada respons dalam ` +
                `${CONNECT_TIMEOUT_MS}ms saat mengambil gambar`,
              502
            );
          }
          throw new NvrError(`Timeout ambil gambar setelah ${timeoutMs}ms`, 504);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    { label: "ambil gambar" }
  );
}

export { BASE_URL };
