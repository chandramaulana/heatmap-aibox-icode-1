/**
 * GET /api/heatmap/list
 *
 * Ambil N gambar terakhir untuk sebuah kamera, lengkap dengan jam-nya dan
 * URL siap-pakai untuk mengambil versi ber-heatmap.
 *
 * Query:
 *   guid   (wajib) camera guid
 *   id     (wajib) channel/object id
 *   limit  (opsional, default 10) jumlah gambar terakhir
 *   type   (opsional, default ori_image)
 *   hours  (opsional, default 24) seberapa jauh ke belakang dicari
 *   end    (opsional) ISO time batas akhir; default sekarang
 */

import { NextResponse } from "next/server";
import { listImages, parseImagePathTime, NvrError } from "../../../../lib/nvr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request) {
  const sp = request.nextUrl.searchParams;

  const guid = sp.get("guid");
  const id = sp.get("id");
  // id stream deteksi; ikut disematkan ke heatmap_url supaya klien tidak
  // perlu tahu bahwa gambar & deteksi berada di id yang berbeda.
  const detectId = sp.get("detect_id") || process.env.NVR_DEFAULT_DETECT_ID || "";
  if (!guid || !id) {
    return NextResponse.json(
      { error: true, message: "Parameter 'guid' dan 'id' wajib diisi" },
      { status: 400 }
    );
  }

  const limit = Math.min(Math.max(parseInt(sp.get("limit") || "10", 10) || 10, 1), 200);
  const type = sp.get("type") || "ori_image";
  const hours = Math.min(Math.max(parseFloat(sp.get("hours") || "24") || 24, 0.1), 24 * 14);

  const end = sp.get("end") ? new Date(sp.get("end")) : new Date();
  if (Number.isNaN(end.getTime())) {
    return NextResponse.json(
      { error: true, message: "Parameter 'end' bukan tanggal yang valid" },
      { status: 400 }
    );
  }
  const start = new Date(end.getTime() - hours * 3600_000);

  try {
    const paths = await listImages({ guid, id, type, start, end });

    // Urutkan berdasarkan waktu (terbaru dulu) lalu ambil N teratas.
    const items = paths
      .map((p) => ({ imgpath: p, time: parseImagePathTime(p) }))
      .filter((it) => it.time !== null)
      .sort((a, b) => b.time - a.time)
      .slice(0, limit)
      .map((it) => {
        const qs = new URLSearchParams({ guid, id: String(id), imgpath: it.imgpath });
        if (detectId) qs.set("detect_id", String(detectId));
        return {
          imgpath: it.imgpath,
          time: it.time.toISOString(),
          // jam lokal NVR, enak dibaca di UI
          label: it.imgpath.split("/").pop().replace(/\.jpg$/i, ""),
          heatmap_url: `/api/heatmap/image?${qs}`,
        };
      });

    return NextResponse.json({
      error: false,
      message: "success",
      data: {
        guid,
        id,
        type,
        count: items.length,
        range: { start: start.toISOString(), end: end.toISOString() },
        images: items,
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
