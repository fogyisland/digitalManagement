#!/usr/bin/env node

/**
 * Turn the supplied artwork into web-ready product logos.
 *
 * The source PNGs have an opaque near-white background. This script makes
 * that background transparent, trims the empty margin and writes both PNG and
 * WebP at the sizes the interface uses. Keep it in the repository so the
 * assets can be regenerated if the artwork changes.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(ROOT, 'public');

/** Remove near-white pixels while keeping coloured artwork intact. */
async function cutBackground(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  for (let index = 0; index < data.length; index += channels) {
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const lightest = Math.min(red, green, blue);
    const brightest = Math.max(red, green, blue);
    const saturation = brightest - lightest;
    const average = (red + green + blue) / 3;
    let alpha = 255;
    if (saturation < 30 && average > 185) {
      // Low-saturation, bright pixels are the paper background or its shadow.
      alpha = 0;
    } else if (saturation < 45 && average > 150) {
      // Feather the transition so the mark does not get a hard white halo.
      alpha = Math.round(((235 - average) / 85) * 255);
    }
    data[index + 3] = alpha;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels } })
    .trim()
    .png();
}

async function writeVariants(source, baseName, width) {
  const prepared = await cutBackground(path.join(ROOT, source));
  const png = await prepared
    .clone()
    .resize({ width, withoutEnlargement: true })
    .png({ compressionLevel: 9, palette: true, quality: 92, effort: 10 })
    .toBuffer();
  const webp = await prepared.clone().resize({ width, withoutEnlargement: true }).webp({ quality: 92 }).toBuffer();
  fs.writeFileSync(path.join(PUBLIC, `${baseName}.png`), png);
  fs.writeFileSync(path.join(PUBLIC, `${baseName}.webp`), webp);
  console.log(`${baseName}.png ${(png.length / 1024).toFixed(1)} KB, ${baseName}.webp ${(webp.length / 1024).toFixed(1)} KB`);
}

async function main() {
  fs.mkdirSync(PUBLIC, { recursive: true });
  await writeVariants('DAM.png', 'logo-mark', 512);
  await writeVariants('dAMWithLetter.png', 'logo-full', 1024);

  // A compact favicon from the mark.
  const mark = await cutBackground(path.join(ROOT, 'DAM.png'));
  await mark.clone().resize(128, 128, { fit: 'inside' }).png({ compressionLevel: 9 }).toFile(path.join(PUBLIC, 'logo-mark-128.png'));
  console.log('logo-mark-128.png written');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
