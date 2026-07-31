"use client";

import { useEffect, useRef, useState } from "react";

const DEFAULTS = {
  guid: "acd19678a21e969320a6",
  id: "74039", // stream gambar
  detect_id: "74028", // stream deteksi (beda id dengan gambar)
  limit: "10",
};

/** Tahapan proses render, dipakai untuk progress indikatif. */
const STAGES = [
  { at: 0, label: "Meminta data ke NVR…" },
  { at: 900, label: "Mengambil gambar & titik deteksi (1 menit terakhir)…" },
  { at: 2200, label: "Menghitung gaussian & menyusun heatmap…" },
  { at: 3600, label: "Menyelesaikan render…" },
];

export default function Home() {
  const [form, setForm] = useState(DEFAULTS);
  const [images, setImages] = useState([]);
  const [selected, setSelected] = useState(null);

  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState(null);

  // State khusus proses render heatmap per gambar
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState(null);
  const [imgUrl, setImgUrl] = useState(null);
  const [meta, setMeta] = useState(null);
  const [stage, setStage] = useState(STAGES[0].label);
  const [elapsed, setElapsed] = useState(0);

  // Supaya klik cepat berturut-turut tidak saling menimpa hasil
  const reqIdRef = useRef(0);
  const objUrlRef = useRef(null);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  // Bersihkan object URL saat unmount agar tidak bocor memori
  useEffect(() => {
    return () => {
      if (objUrlRef.current) URL.revokeObjectURL(objUrlRef.current);
    };
  }, []);

  async function loadList(e) {
    e.preventDefault();
    setListLoading(true);
    setListError(null);
    setImages([]);
    // Reset panel kanan — sesuai flow, render baru jalan setelah user klik.
    clearImage();
    setSelected(null);
    try {
      const qs = new URLSearchParams(form);
      const res = await fetch(`/api/heatmap/list?${qs}`);
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.message || "Gagal memuat daftar");
      setImages(json.data.images);
      if (!json.data.images.length) setListError("Tidak ada gambar pada rentang waktu ini.");
    } catch (err) {
      setListError(err.message);
    } finally {
      setListLoading(false);
    }
  }

  function clearImage() {
    if (objUrlRef.current) {
      URL.revokeObjectURL(objUrlRef.current);
      objUrlRef.current = null;
    }
    setImgUrl(null);
    setMeta(null);
    setImgError(null);
  }

  /**
   * Dipanggil saat item daftar diklik: baru di sinilah data titik di-poll
   * dan proses gaussian dijalankan di server.
   */
  async function openImage(img) {
    const myReq = ++reqIdRef.current;
    setSelected(img);
    clearImage();
    setImgLoading(true);
    setStage(STAGES[0].label);
    setElapsed(0);

    const startedAt = Date.now();
    const ticker = setInterval(() => {
      const ms = Date.now() - startedAt;
      setElapsed(ms);
      const s = [...STAGES].reverse().find((st) => ms >= st.at);
      if (s) setStage(s.label);
    }, 100);

    try {
      const res = await fetch(img.heatmap_url);
      if (!res.ok) {
        let msg = `Gagal render (HTTP ${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch {
          /* respons bukan JSON, pakai pesan default */
        }
        throw new Error(msg);
      }

      const points = res.headers.get("X-Heatmap-Points");
      const size = res.headers.get("X-Image-Size");
      const empty = res.headers.get("X-Heatmap-Empty") === "1";
      const windowSec = res.headers.get("X-Window-Seconds");
      const widened = res.headers.get("X-Window-Widened") === "1";
      const blob = await res.blob();

      // Request lain sudah menyusul → buang hasil yang basi.
      if (myReq !== reqIdRef.current) return;

      const url = URL.createObjectURL(blob);
      objUrlRef.current = url;
      setImgUrl(url);
      setMeta({
        points,
        size,
        empty,
        windowSec,
        widened,
        ms: Date.now() - startedAt,
        bytes: blob.size,
      });
    } catch (err) {
      if (myReq === reqIdRef.current) setImgError(err.message);
    } finally {
      clearInterval(ticker);
      if (myReq === reqIdRef.current) setImgLoading(false);
    }
  }

  return (
    <main style={{ padding: 24, maxWidth: 1240, margin: "0 auto" }}>
      <header
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 16,
          marginBottom: 16,
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ fontSize: 20, margin: 0 }}>Heatmap Gaussian — NVR AIBox</h1>
        <a
          href="/api/postman"
          style={{
            fontSize: 13,
            color: "#93c5fd",
            textDecoration: "none",
            border: "1px solid #2c3038",
            padding: "7px 12px",
            borderRadius: 6,
            background: "#1a1d24",
          }}
        >
          ⬇ Download Postman Collection
        </a>
      </header>

      <form
        onSubmit={loadList}
        style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}
      >
        {[
          ["guid", "Camera GUID", 260],
          ["id", "ID Gambar", 100],
          ["detect_id", "ID Deteksi", 100],
          ["limit", "Jumlah", 80],
        ].map(([k, label, w]) => (
          <label key={k} style={{ display: "flex", flexDirection: "column", fontSize: 12, gap: 4 }}>
            <span style={{ opacity: 0.7 }}>{label}</span>
            <input
              value={form[k]}
              onChange={set(k)}
              style={{
                width: w,
                padding: "8px 10px",
                background: "#1a1d24",
                border: "1px solid #2c3038",
                borderRadius: 6,
                color: "#e6e6e6",
              }}
            />
          </label>
        ))}
        <button
          type="submit"
          disabled={listLoading}
          style={{
            alignSelf: "flex-end",
            padding: "9px 18px",
            background: listLoading ? "#334155" : "#3b82f6",
            border: 0,
            borderRadius: 6,
            color: "#fff",
            cursor: listLoading ? "progress" : "pointer",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          {listLoading && <Spinner size={13} />}
          {listLoading ? "Memuat daftar…" : "Muat Daftar"}
        </button>
      </form>

      {listError && (
        <p style={{ color: "#f87171", background: "#2a1618", padding: 12, borderRadius: 6 }}>
          {listError}
        </p>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "270px 1fr", gap: 20 }}>
        {/* KIRI: daftar gambar */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {listLoading && <SkeletonList />}

          {!listLoading &&
            images.map((img) => {
              const active = selected?.imgpath === img.imgpath;
              const busy = active && imgLoading;
              return (
                <button
                  key={img.imgpath}
                  onClick={() => openImage(img)}
                  disabled={imgLoading}
                  style={{
                    textAlign: "left",
                    padding: "9px 11px",
                    borderRadius: 6,
                    border: "1px solid " + (active ? "#3b82f6" : "#2c3038"),
                    background: active ? "#16233b" : "#1a1d24",
                    color: "#e6e6e6",
                    cursor: imgLoading ? "progress" : "pointer",
                    fontSize: 13,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    opacity: imgLoading && !active ? 0.5 : 1,
                  }}
                >
                  <span>{new Date(img.time).toLocaleString("id-ID")}</span>
                  {busy && <Spinner size={12} />}
                </button>
              );
            })}

          {!listLoading && !images.length && !listError && (
            <p style={{ opacity: 0.5, fontSize: 13 }}>Klik “Muat Daftar” untuk mulai.</p>
          )}
        </div>

        {/* KANAN: hasil render */}
        <div>
          {imgLoading && <RenderProgress stage={stage} elapsed={elapsed} />}

          {!imgLoading && imgError && (
            <div style={{ color: "#f87171", background: "#2a1618", padding: 14, borderRadius: 8 }}>
              <strong>Gagal memproses heatmap</strong>
              <p style={{ margin: "6px 0 0", fontSize: 13 }}>{imgError}</p>
              {selected && (
                <button
                  onClick={() => openImage(selected)}
                  style={{
                    marginTop: 10,
                    padding: "7px 14px",
                    borderRadius: 6,
                    border: "1px solid #7f1d1d",
                    background: "#3b1d1f",
                    color: "#fecaca",
                    cursor: "pointer",
                    fontSize: 13,
                  }}
                >
                  Coba lagi
                </button>
              )}
            </div>
          )}

          {!imgLoading && !imgError && imgUrl && meta?.empty && (
            <div
              style={{
                background: "#2a2412",
                border: "1px solid #5b4a16",
                color: "#fcd34d",
                padding: "10px 13px",
                borderRadius: 8,
                fontSize: 13,
                marginBottom: 10,
              }}
            >
              <strong>Tidak ada orang terdeteksi</strong> pada {meta.windowSec} detik terakhir
              sebelum jam ini — jadi gambar tampil polos tanpa heatmap. Ini bukan error.
              Coba perbesar <code>window</code> kalau ingin menjangkau lebih jauh ke belakang.
            </div>
          )}

          {!imgLoading && !imgError && imgUrl && (
            <>
              <img
                src={imgUrl}
                alt="heatmap"
                style={{ width: "100%", borderRadius: 8, border: "1px solid #2c3038", display: "block" }}
              />
              {meta && (
                <div
                  style={{
                    display: "flex",
                    gap: 14,
                    flexWrap: "wrap",
                    fontSize: 12,
                    opacity: 0.75,
                    marginTop: 10,
                  }}
                >
                  <span>🔵 {meta.points} titik</span>
                  <span>🖼 {meta.size}</span>
                  <span>⏱ {(meta.ms / 1000).toFixed(1)} dtk</span>
                  <span>💾 {(meta.bytes / 1024).toFixed(0)} KB</span>
                  <span title="Rentang waktu pengambilan titik deteksi">
                    🕒 window {meta.windowSec}s{meta.widened ? " (diperlebar otomatis)" : ""}
                  </span>
                </div>
              )}
              <p style={{ fontSize: 12, opacity: 0.5, marginTop: 6, wordBreak: "break-all" }}>
                {selected?.imgpath}
              </p>
            </>
          )}

          {!imgLoading && !imgError && !imgUrl && (
            <p style={{ opacity: 0.5 }}>
              {images.length
                ? "Pilih salah satu jam di daftar kiri untuk memproses heatmap."
                : "Belum ada data."}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}

function Spinner({ size = 14 }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        border: `2px solid rgba(255,255,255,.25)`,
        borderTopColor: "#fff",
        borderRadius: "50%",
        display: "inline-block",
        animation: "hmspin .7s linear infinite",
        flexShrink: 0,
      }}
    >
      <style>{`@keyframes hmspin{to{transform:rotate(360deg)}}`}</style>
    </span>
  );
}

/** Panel progres saat server mengambil titik & merender gaussian. */
function RenderProgress({ stage, elapsed }) {
  // Progres indikatif: mendekati 95% secara asimtotik (durasi tak pasti).
  const pct = Math.min(95, (1 - Math.exp(-elapsed / 2200)) * 100);
  return (
    <div
      style={{
        border: "1px solid #2c3038",
        background: "#151922",
        borderRadius: 8,
        padding: 20,
        aspectRatio: "16 / 9",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
      }}
    >
      <Spinner size={26} />
      <div style={{ fontSize: 14 }}>{stage}</div>
      <div
        style={{
          width: "min(340px, 80%)",
          height: 6,
          background: "#232833",
          borderRadius: 99,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: "linear-gradient(90deg,#3b82f6,#22d3ee)",
            transition: "width .2s linear",
          }}
        />
      </div>
      <div style={{ fontSize: 12, opacity: 0.55 }}>{(elapsed / 1000).toFixed(1)} detik</div>
    </div>
  );
}

function SkeletonList() {
  return (
    <>
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: 36,
            borderRadius: 6,
            background: "linear-gradient(90deg,#1a1d24,#232833,#1a1d24)",
            backgroundSize: "200% 100%",
            animation: "hmshine 1.2s ease-in-out infinite",
          }}
        />
      ))}
      <style>{`@keyframes hmshine{0%{background-position:200% 0}100%{background-position:-200% 0}}`}</style>
    </>
  );
}
