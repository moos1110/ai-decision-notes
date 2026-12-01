import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** 极简 PNG 编码器：避免为图标引入额外依赖 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return png;
}

function roundedRectSdf(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - (halfW - r);
  const dy = Math.abs(y - cy) - (halfH - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - r;
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return Math.sqrt(dx * dx + dy * dy);
}

function drawIcon(size) {
  const ss = 4;
  const rgba = Buffer.alloc(size * size * 4);
  const s = size;
  const bg = [42, 47, 52];
  const fg = [232, 234, 237];
  const accent = [92, 189, 138];

  const bgRadius = s * 0.235;
  const lineH = s * 0.052;
  const lineY = [0.335, 0.5, 0.665].map((v) => v * s);
  const lineX1 = 0.27 * s;
  const lineX2 = [0.73, 0.67, 0.56].map((v) => v * s);
  const checkA = [0.52 * s, 0.79 * s];
  const checkB = [0.6 * s, 0.87 * s];
  const checkC = [0.79 * s, 0.63 * s];
  const checkW = s * 0.045;

  for (let y = 0; y < s; y += 1) {
    for (let x = 0; x < s; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          const inBg = roundedRectSdf(px, py, s / 2, s / 2, s / 2, s / 2, bgRadius) <= 0;
          if (!inBg) continue;
          let color = bg;
          let covered = false;

          for (let i = 0; i < 3; i += 1) {
            const d = roundedRectSdf(px, py, (lineX1 + lineX2[i]) / 2, lineY[i], (lineX2[i] - lineX1) / 2, lineH / 2, lineH / 2);
            if (d <= 0) {
              color = fg;
              covered = true;
            }
          }

          // 勾选符号（优先于线条）
          const d1 = segmentDistance(px, py, checkA[0], checkA[1], checkB[0], checkB[1]);
          const d2 = segmentDistance(px, py, checkB[0], checkB[1], checkC[0], checkC[1]);
          if (Math.min(d1, d2) <= checkW / 2) {
            color = accent;
            covered = true;
          }

          if (!covered && checkW) {
            // 保持背景
          }
          r += color[0];
          g += color[1];
          b += color[2];
          a += 255;
        }
      }
      const total = ss * ss;
      const idx = (y * s + x) * 4;
      if (a === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const n = a / 255;
        rgba[idx] = Math.round(r / n);
        rgba[idx + 1] = Math.round(g / n);
        rgba[idx + 2] = Math.round(b / n);
        rgba[idx + 3] = Math.round(a / total);
      }
    }
  }
  return encodePng(s, s, rgba);
}

const outDir = path.resolve('icons');
fs.mkdirSync(outDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const file = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(file, drawIcon(size));
  console.log('icon', file, fs.statSync(file).size, 'bytes');
}
