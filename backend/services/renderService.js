const path = require("path");
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
const drive = require("./driveService");

const pdfRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const assetDir = (name) => path.join(pdfRoot, name) + "/";

GlobalFonts.registerFromPath(path.join(pdfRoot, "standard_fonts", "LiberationSans-Regular.ttf"), "Watermark");

const CACHE_LIMIT = 4;
const CACHE_MS = 5 * 60 * 1000;
const MAX_PARALLEL = 2;
const cache = new Map();
const waiting = [];
let active = 0;

const getPdfBuffer = async (fileId) => {
  const hit = cache.get(fileId);
  if (hit && hit.expires > Date.now()) return hit.buffer;

  const response = await drive.files.get({ fileId, alt: "media" }, { responseType: "arraybuffer" });
  const buffer = Buffer.from(response.data);

  cache.delete(fileId);
  cache.set(fileId, { buffer, expires: Date.now() + CACHE_MS });
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);

  return buffer;
};

const withSlot = async (task) => {
  while (active >= MAX_PARALLEL) await new Promise((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
};

const openPdf = async (fileId) => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const buffer = await getPdfBuffer(fileId);
  return pdfjs.getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: assetDir("standard_fonts"),
    cMapUrl: assetDir("cmaps"),
    cMapPacked: true,
    isEvalSupported: false,
    verbosity: 0
  }).promise;
};

const getPageCount = (fileId) =>
  withSlot(async () => {
    const pdf = await openPdf(fileId);
    const count = pdf.numPages;
    await pdf.destroy();
    return count;
  });

const renderPage = (fileId, pageNumber, watermark) =>
  withSlot(async () => {
    const pdf = await openPdf(fileId);
    try {
      if (pageNumber > pdf.numPages) return null;

      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 1400 / base.width) });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d");

      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;

      context.save();
      context.globalAlpha = 0.14;
      context.fillStyle = "#000000";
      context.font = `${Math.round(canvas.width / 45)}px Watermark`;
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(-Math.PI / 6);
      context.textAlign = "center";
      for (let y = -canvas.height; y <= canvas.height; y += canvas.height / 5) {
        context.fillText(watermark, 0, y);
      }
      context.restore();

      return await canvas.encode("jpeg", 82);
    } finally {
      await pdf.destroy();
    }
  });

module.exports = { getPageCount, renderPage };