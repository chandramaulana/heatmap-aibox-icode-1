/**
 * GET /api/heatmap/image
 *
 * Kembalikan gambar JPEG yang sudah ditimpa heatmap gaussian.
 *
 * Gambar asli tersedia tiap ~5 menit, tapi titik deteksi diambil hanya
 * beberapa menit terakhir sebelum timestamp gambar (default 2 menit) supaya
 * respons upstream tidak berat. Kalau window itu kosong, sekali dicoba ulang
 * dengan window lebih lebar sebelum menyerah.
 *
 * Query:
 *   guid      (wajib) camera guid
 *   id        (wajib) id stream GAMBAR (mis. 74039)
 *   detect_id (opsional) id stream DETEKSI (mis. 74028). Pada NVR ini gambar
 *             dan data deteksi berada di id yang berbeda untuk kamera yang
 *             sama; kalau tidak diisi, dipakai nilai 'id'.
 *   imgpath   (wajib) path relatif dari /api/heatmap/list
 *   window      (opsional, default 120) durasi window titik dalam detik
 *   auto_widen  (opsional, default aktif) "0" untuk mematikan pelebaran
 *               window otomatis saat hasilnya kosong
 *   radius  (opsional, default 60) radius gaussian dalam piksel
 *   opacity (opsional, default 0.75) opasitas overlay 0..1
 *   scale   (opsional, default 0.25) resolusi grid kerja
 *   debug   (opsional) "1" -> balas JSON statistik, bukan gambar
 */

import { NextResponse } from "next/server";
import { fetchDetections, fetchImage, parseImagePathTime, NvrError } from "../../../../lib/nvr";
import { compositeHeatmap, detectionToPoint } from "../../../../lib/heatmap";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Rangkaian fetch upstream + render bisa memakan waktu.
export const maxDuration = 120;

/** Pengali window saat auto-widen dipicu (120s -> 360s). */
const WIDEN_FACTOR = 3;

function clampFloat(raw, def, min, max) {
  const v = parseFloat(raw ?? "");
  if (!Number.isFinite(v)) return def;
  return Math.min(Math.max(v, min), max);
}

export async function GET(request) {
  const sp = request.nextUrl.searchParams;

  const guid = sp.get("guid");
  const id = sp.get("id");
  const detectId = sp.get("detect_id") || process.env.NVR_DEFAULT_DETECT_ID || id;
  const imgpath = sp.get("imgpath");

  if (!guid || !id || !imgpath) {
    return NextResponse.json(
      { error: true, message: "Parameter 'guid', 'id', dan 'imgpath' wajib diisi" },
      { status: 400 }
    );
  }

  // imgpath berasal dari respons upstream; tolak traversal agar tidak
  // bisa dipakai menembak path sembarang di server NVR.
  if (imgpath.includes("..") || imgpath.startsWith("/")) {
    return NextResponse.json(
      { error: true, message: "Parameter 'imgpath' tidak valid" },
      { status: 400 }
    );
  }

  const imgTime = parseImagePathTime(imgpath);
  if (!imgTime) {
    return NextResponse.json(
      { error: true, message: "Format 'imgpath' tidak dikenali" },
      { status: 400 }
    );
  }

  const defaultWindow = parseFloat(process.env.NVR_DEFAULT_WINDOW_SEC || "120") || 120;
  const windowSec = clampFloat(sp.get("window"), defaultWindow, 1, 3600);
  // Kalau window kosong, boleh coba sekali lagi dengan window lebih lebar.
  const autoWiden = sp.get("auto_widen") !== "0";
  const radius = clampFloat(sp.get("radius"), 60, 4, 400);
  const opacity = clampFloat(sp.get("opacity"), 0.75, 0, 1);
  const scale = clampFloat(sp.get("scale"), 0.25, 0.05, 1);

  // Window titik: N detik TERAKHIR sebelum timestamp gambar (default 2 menit).
  const end = imgTime;
  const start = new Date(end.getTime() - windowSec * 1000);

  try {
    // Ambil gambar dan titik secara paralel — keduanya independen.
    const [baseJpeg, detections] = await Promise.all([
      fetchImage({ guid, imgpath }),
      fetchDetections({ guid, id: detectId, start, end }),
    ]);

    // Hanya orang yang dihitung untuk heatmap.
    const toPoints = (dets) =>
      dets.filter((d) => !d.label || /person/i.test(d.label)).map(detectionToPoint);

    let points = toPoints(detections);
    let usedWindow = windowSec;
    let widened = false;

    // Sebagian window memang benar-benar kosong (ruangan sepi / deteksi
    // terputus). Daripada mengembalikan foto polos tanpa penjelasan, coba
    // sekali lagi dengan window lebih lebar sebelum menyerah.
    if (!points.length && autoWiden) {
      const wideSec = Math.min(windowSec * WIDEN_FACTOR, 3600);
      const wideStart = new Date(end.getTime() - wideSec * 1000);
      const retryDets = await fetchDetections({
        guid,
        id: detectId,
        start: wideStart,
        end,
      });
      const retryPoints = toPoints(retryDets);
      if (retryPoints.length) {
        points = retryPoints;
        usedWindow = wideSec;
        widened = true;
      }
    }

    if (sp.get("debug") === "1") {
      return NextResponse.json({
        error: false,
        data: {
          imgpath,
          id,
          detect_id: detectId,
          image_time: imgTime.toISOString(),
          window: {
            start: new Date(end.getTime() - usedWindow * 1000).toISOString(),
            end: end.toISOString(),
            seconds: usedWindow,
            requested_seconds: windowSec,
            widened,
          },
          detections_total: detections.length,
          person_points: points.length,
          empty: points.length === 0,
          sample_points: points.slice(0, 10),
        },
      });
    }

    const { jpeg, width, height, pointCount } = await compositeHeatmap(baseJpeg, points, {
      radius,
      intensity: opacity,
      scale,
    });

    return new NextResponse(jpeg, {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(jpeg.length),
        // Gambar historis tidak berubah -> aman di-cache lama.
        "Cache-Control": "public, max-age=3600",
        "X-Heatmap-Points": String(pointCount),
        "X-Image-Time": imgTime.toISOString(),
        "X-Image-Size": `${width}x${height}`,
        // Klien perlu bisa membedakan "heatmap kosong karena memang tidak ada
        // orang" dari "render gagal" — keduanya sama-sama foto polos.
        "X-Heatmap-Empty": pointCount === 0 ? "1" : "0",
        "X-Window-Seconds": String(usedWindow),
        "X-Window-Widened": widened ? "1" : "0",
      },
    });
  } catch (err) {
    const status = err instanceof NvrError ? err.status : 502;
    return NextResponse.json(
      { error: true, message: err.message, detail: err.detail || undefined },
      { status }
    );
  }
}
