const { PDFDocument, PDFName, PDFDict } = require("pdf-lib");
const drive = require("./driveService");

const CACHE_MS = 10 * 60 * 1000;
const MAX_CACHE_BYTES = 60 * 1024 * 1024;
const cache = new Map();

const removeLinks = (source) => {
  for (const page of source.getPages()) {
    const annotations = page.node.Annots();
    if (!annotations) continue;
    for (let i = annotations.size() - 1; i >= 0; i -= 1) {
      const annotation = annotations.lookup(i);
      if (annotation instanceof PDFDict && annotation.get(PDFName.of("Subtype")) === PDFName.of("Link")) {
        annotations.remove(i);
      }
    }
  }
};

const trim = (keep) => {
  let total = 0;
  for (const entry of cache.values()) total += entry.size;
  for (const [fileId, entry] of cache) {
    if (total <= MAX_CACHE_BYTES) return;
    if (fileId === keep) continue;
    total -= entry.size;
    cache.delete(fileId);
  }
};

const load = async (fileId, entry) => {
  const response = await drive.files.get({ fileId, alt: "media" }, { responseType: "arraybuffer" });
  const buffer = Buffer.from(response.data);
  const source = await PDFDocument.load(buffer, { updateMetadata: false });
  removeLinks(source);
  entry.size = buffer.length;
  trim(fileId);
  return source;
};

const getEntry = (fileId) => {
  let entry = cache.get(fileId);

  if (entry && entry.expires > Date.now()) {
    cache.delete(fileId);
    cache.set(fileId, entry);
    return entry;
  }

  entry = { size: 0, expires: Date.now() + CACHE_MS, pages: new Map() };
  entry.source = load(fileId, entry).catch((err) => {
    cache.delete(fileId);
    throw err;
  });
  cache.set(fileId, entry);
  return entry;
};

setInterval(() => {
  for (const [fileId, entry] of cache) {
    if (entry.expires <= Date.now()) cache.delete(fileId);
  }
}, 60 * 1000).unref();

const getPageCount = async (fileId) => (await getEntry(fileId).source).getPageCount();

const extractPage = async (entry, pageNumber) => {
  const source = await entry.source;
  const single = await PDFDocument.create();
  const [page] = await single.copyPages(source, [pageNumber - 1]);
  single.addPage(page);
  return Buffer.from(await single.save());
};

const getPage = async (fileId, pageNumber) => {
  const entry = getEntry(fileId);
  const source = await entry.source;
  if (pageNumber > source.getPageCount()) return null;

  if (!entry.pages.has(pageNumber)) {
    const task = extractPage(entry, pageNumber).then((bytes) => {
      entry.size += bytes.length;
      trim(fileId);
      return bytes;
    });
    task.catch(() => entry.pages.delete(pageNumber));
    entry.pages.set(pageNumber, task);
  }

  return entry.pages.get(pageNumber);
};

module.exports = { getPageCount, getPage };