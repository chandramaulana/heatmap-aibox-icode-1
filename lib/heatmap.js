/**
 * Renderer heatmap gaussian.
 *
 * Alur: akumulasi titik -> blur gaussian (separable) -> normalisasi ->
 * pewarnaan (colormap) -> komposit di atas gambar asli.
 *
 * Semua kerja berat dilakukan pada grid ber-resolusi rendah (default 1/4
 * ukuran gambar), lalu di-upscale oleh sharp. Ini jauh lebih murah daripada
 * blur di 1920x1080 dan hasilnya tetap mulus karena heatmap memang low-frequency.
 */

import sharp from "sharp";

/**
 * Kernel gaussian 1D ternormalisasi.
 */
function gaussianKernel(sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const size = radius * 2 + 1;
  const k = new Float32Array(size);
  const denom = 2 * sigma * sigma;
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const d = i - radius;
    const v = Math.exp(-(d * d) / denom);
    k[i] = v;
    sum += v;
  }
  for (let i = 0; i < size; i++) k[i] /= sum;
  return { kernel: k, radius };
}

/**
 * Blur gaussian separable (horizontal lalu vertikal) dengan clamp di tepi.
 */
function blur(src, w, h, sigma) {
  const { kernel, radius } = gaussianKernel(sigma);
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);

  // Horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -radius; i <= radius; i++) {
        const sx = Math.min(w - 1, Math.max(0, x + i));
        acc += src[row + sx] * kernel[i + radius];
      }
      tmp[row + x] = acc;
    }
  }

  // Vertikal
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -radius; i <= radius; i++) {
        const sy = Math.min(h - 1, Math.max(0, y + i));
        acc += tmp[sy * w + x] * kernel[i + radius];
      }
      dst[y * w + x] = acc;
    }
  }
  return dst;
}

/**
 * Colormap ala "jet": biru (dingin) -> cyan -> hijau -> kuning -> merah (panas).
 * @param {number} t nilai 0..1
 */
function colormap(t) {
  const stops = [
    [0.0, 0, 0, 255],
    [0.25, 0, 255, 255],
    [0.5, 0, 255, 0],
    [0.75, 255, 255, 0],
    [1.0, 255, 0, 0],
  ];
  if (t <= 0) return [stops[0][1], stops[0][2], stops[0][3]];
  if (t >= 1) return [stops[4][1], stops[4][2], stops[4][3]];
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, r0, g0, b0] = stops[i];
    const [p1, r1, g1, b1] = stops[i + 1];
    if (t >= p0 && t <= p1) {
      const f = (t - p0) / (p1 - p0);
      return [
        Math.round(r0 + (r1 - r0) * f),
        Math.round(g0 + (g1 - g0) * f),
        Math.round(b0 + (b1 - b0) * f),
      ];
    }
  }
  return [255, 0, 0];
}

/**
 * Titik representatif dari sebuah bounding box orang.
 * Kita pakai titik pijak (tengah-bawah bbox), bukan pusat bbox, karena
 * yang bermakna untuk heatmap lantai adalah posisi kaki di lantai.
 */
export function detectionToPoint(d) {
  return {
    x: (d.x1 + d.x2) / 2,
    y: d.y2,
  };
}

/**
 * Bangun buffer PNG RGBA berisi heatmap saja (transparan di area dingin).
 *
 * @param {Array<{x:number,y:number,weight?:number}>} points titik dalam koordinat gambar
 * @param {object} opts
 * @param {number} opts.width  lebar gambar asli
 * @param {number} opts.height tinggi gambar asli
 * @param {number} [opts.scale=0.25] faktor resolusi grid kerja
 * @param {number} [opts.radius=60] radius pengaruh titik (piksel gambar asli)
 * @param {number} [opts.intensity=0.75] opasitas maksimum overlay
 * @returns {Promise<{buffer: Buffer, max: number}>}
 */
export async function renderHeatmapOverlay(points, opts) {
  const {
    width,
    height,
    scale = 0.25,
    radius = 60,
    intensity = 0.75,
  } = opts;

  const gw = Math.max(1, Math.round(width * scale));
  const gh = Math.max(1, Math.round(height * scale));

  // 1) Akumulasi titik ke grid.
  const acc = new Float32Array(gw * gh);
  for (const p of points) {
    const gx = Math.round(p.x * scale);
    const gy = Math.round(p.y * scale);
    if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
    acc[gy * gw + gx] += p.weight ?? 1;
  }

  // 2) Sebar dengan gaussian. sigma diturunkan dari radius agar
  //    radius kira-kira mewakili jangkauan visual titik.
  const sigma = Math.max(1, (radius * scale) / 2);
  const field = blur(acc, gw, gh, sigma);

  // 3) Normalisasi terhadap nilai puncak.
  let max = 0;
  for (let i = 0; i < field.length; i++) if (field[i] > max) max = field[i];

  const rgba = Buffer.alloc(gw * gh * 4);
  if (max > 0) {
    for (let i = 0; i < field.length; i++) {
      // sqrt memberi kontras lebih baik pada ekor distribusi yang lemah
      const t = Math.sqrt(field[i] / max);
      if (t <= 0.02) continue; // biarkan transparan penuh, hindari kabut biru global
      const [r, g, b] = colormap(t);
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      // alpha naik seiring intensitas -> area dingin nyaris transparan
      rgba[o + 3] = Math.round(Math.min(1, t) * intensity * 255);
    }
  }

  // 4) Upscale grid ke ukuran gambar asli.
  const buffer = await sharp(rgba, { raw: { width: gw, height: gh, channels: 4 } })
    .resize(width, height, { kernel: "cubic", fit: "fill" })
    .png()
    .toBuffer();

  return { buffer, max };
}

/**
 * Komposit heatmap di atas gambar JPEG asli.
 *
 * @param {Buffer} baseJpeg gambar asli
 * @param {Array<{x:number,y:number,weight?:number}>} points
 * @param {object} [opts]
 * @returns {Promise<{jpeg: Buffer, width: number, height: number, pointCount: number}>}
 */
export async function compositeHeatmap(baseJpeg, points, opts = {}) {
  const base = sharp(baseJpeg).rotate(); // hormati EXIF orientation
  const meta = await base.metadata();
  const width = meta.width;
  const height = meta.height;

  if (!width || !height) {
    throw new Error("Tidak bisa membaca dimensi gambar asli");
  }

  // Tanpa titik: kembalikan gambar asli apa adanya.
  if (!points.length) {
    const jpeg = await base.jpeg({ quality: opts.quality ?? 85 }).toBuffer();
    return { jpeg, width, height, pointCount: 0 };
  }

  const { buffer: overlay } = await renderHeatmapOverlay(points, {
    width,
    height,
    scale: opts.scale,
    radius: opts.radius,
    intensity: opts.intensity,
  });

  const jpeg = await base
    .composite([{ input: overlay, blend: "over" }])
    .jpeg({ quality: opts.quality ?? 85 })
    .toBuffer();

  return { jpeg, width, height, pointCount: points.length };
}
