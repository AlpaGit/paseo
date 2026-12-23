import { crc32, deflateSync } from "node:zlib";

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
}

/** A PNG of hills under a sun, whose colours come from the words. */
export function picture(width, height, words) {
  const seed = crc32(words);
  const [red, green, blue] = [seed & 63, (seed >> 8) & 63, (seed >> 16) & 63];
  const row = 1 + width * 3;
  const pixels = Buffer.alloc(row * height);
  const radius = Math.min(width, height) / 8;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * row + 1 + x * 3;
      const far = height * (0.6 + 0.08 * Math.sin((x / width) * 7 + red));
      const near = height * (0.78 + 0.07 * Math.sin((x / width) * 5 + green));
      const sun = Math.hypot(x - width * 0.7, y - height * 0.3) < radius;
      let color = [120 + red + (y / height) * 60, 150 + green, 190 + blue];
      if (sun) color = [250, 225, 150];
      if (y > far) color = [70 + red, 105 + green, 95 + blue / 2];
      if (y > near) color = [35 + red / 2, 65 + green, 60];
      pixels.set(color, at);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
