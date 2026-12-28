import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = dirname(fileURLToPath(import.meta.url));
const iconsDir = resolve(__dirname, '..', 'public', 'icons');
const svgPath = resolve(iconsDir, 'jumavoy-mark.svg');
const svgBuffer = readFileSync(svgPath);

const sizes = [16, 32, 48, 128];

async function main() {
  for (const size of sizes) {
    const outPath = resolve(iconsDir, `icon-${size}.png`);
    await sharp(svgBuffer, { density: 384 })
      .resize(size, size, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toFile(outPath);
  }
  console.log(`Generated Jumavoy PNG icons (${sizes.join(', ')}px) in ${iconsDir}`);
}

main().catch((err) => {
  console.error('Failed to generate icons:', err);
  process.exit(1);
});
