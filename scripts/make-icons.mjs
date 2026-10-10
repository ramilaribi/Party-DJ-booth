// Draws the home-screen icons from the same shapes as public/favicon.svg, so no image tools are
// needed. Run with `npm run icons` after changing the design.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

// The favicon's shapes, on its 64-unit canvas.
const background = [5, 5, 5];
const shapes = [
  { kind: "ring", x: 22, y: 28, r: 13, width: 5, color: [33, 245, 199] },
  { kind: "ring", x: 42, y: 36, r: 13, width: 5, color: [255, 61, 129] },
  { kind: "dot", x: 22, y: 28, r: 3, color: [248, 243, 90] },
  { kind: "dot", x: 42, y: 36, r: 3, color: [248, 243, 90] },
  { kind: "line", x1: 16, y1: 49, x2: 48, y2: 49, width: 5, color: [255, 255, 255] },
];

function covers(shape, x, y) {
  if (shape.kind === "ring") return Math.abs(Math.hypot(x - shape.x, y - shape.y) - shape.r) <= shape.width / 2;
  if (shape.kind === "dot") return Math.hypot(x - shape.x, y - shape.y) <= shape.r;
  const t = Math.max(0, Math.min(1, (x - shape.x1) / (shape.x2 - shape.x1)));
  return Math.hypot(x - (shape.x1 + t * (shape.x2 - shape.x1)), y - shape.y1) <= shape.width / 2;
}

// Full-bleed square: phones round the corners themselves, and Android may crop to a circle, so the
// design is shrunk to stay inside the middle 80% ("maskable" safe zone).
function draw(size) {
  const samples = 4;
  const scale = (size / 64) * 0.82;
  const pixels = Buffer.alloc(size * size * 3);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = (px + (sx + 0.5) / samples - size / 2) / scale + 32;
          const y = (py + (sy + 0.5) / samples - size / 2) / scale + 32;
          let color = background;
          for (const shape of shapes) if (covers(shape, x, y)) color = shape.color;
          color.forEach((value, channel) => {
            sum[channel] += value;
          });
        }
      }
      const offset = (py * size + px) * 3;
      sum.forEach((value, channel) => {
        pixels[offset + channel] = Math.round(value / samples ** 2);
      });
    }
  }
  return pixels;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  const rows = [];
  for (let y = 0; y < size; y += 1) {
    rows.push(Buffer.from([0]), pixels.subarray(y * size * 3, (y + 1) * size * 3));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  fs.writeFileSync(path.join(publicDir, name), png(size, draw(size)));
  console.log(`Wrote public/${name} (${size}×${size})`);
}
