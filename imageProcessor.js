const path = require('path');
const sharp = require('sharp');

const TARGET_SIZES = {
  'hero.webp': { width: 1920, height: 1080 },
  'prato-1.webp': { width: 800, height: 1000 },
  'prato-2.webp': { width: 800, height: 1000 },
  'prato-3.webp': { width: 800, height: 1000 },
  'galeria-1.webp': { width: 800, height: 1000 },
  'galeria-2.webp': { width: 800, height: 1000 },
  'galeria-3.webp': { width: 800, height: 1000 },
  'galeria-4.webp': { width: 800, height: 1000 },
  'galeria-5.webp': { width: 800, height: 1000 },
  'galeria-6.webp': { width: 800, height: 1000 },
};

function detectImageExt(data) {
  if (!data || data.length < 12) return null;
  if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return '.jpg';
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return '.png';
  if (data.slice(0, 4).toString('latin1') === 'RIFF' && data.slice(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (data.slice(0, 4).toString('latin1') === 'GIF8') return '.gif';
  return null;
}

async function processAndSaveImage(filename, buffer, outputDir) {
  const target = TARGET_SIZES[filename] || { width: 800, height: 600 };
  let pipeline = sharp(buffer).webp({ quality: 80 });

  pipeline = pipeline.resize(target.width, target.height, {
    fit: 'cover',
    position: 'center'
  });

  await pipeline.toFile(path.join(outputDir, filename));
}

module.exports = {
  detectImageExt,
  processAndSaveImage
};
