const express = require("express");
const rateLimit = require("express-rate-limit");
const { Document } = require("../models/Document");
const drive = require("../services/driveService");
const { getPageCount, renderPage } = require("../services/renderService");
const { getToken, isPdf, resolveUser, verifyTurnstile, checkFullPathAccess } = require("../utils/documentPolicy");
const { createToken, readToken, loadSessionUser, buildFileUrl } = require("../utils/viewSession");

const router = express.Router();
const limiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

const findPdf = async (id) => {
  const doc = await Document.findById(id).select("name originalName type mimeType driveFileId");
  return doc && isPdf(doc) && doc.driveFileId ? doc : null;
};

const countLinkUse = (docId, key) =>
  key
    ? Document.updateOne(
        { _id: docId, "privateAccessLinks.linkId": key },
        { $inc: { "privateAccessLinks.$.accessCount": 1 } }
      )
    : null;

const authorizeSession = async (req, res) => {
  const session = readToken(req.body?.session, "view");
  if (!session || session.doc !== req.params.id) {
    res.status(401).json({ message: "Viewing session expired" });
    return null;
  }

  const user = await loadSessionUser(session);
  const access = await checkFullPathAccess(session.doc, user.id, session.key, user.isAdmin, user.isPremium);

  if (!access.hasAccess) {
    const linkJustUsedUp = session.key && access.privateItem;
    if (!linkJustUsedUp) {
      res.status(403).json({ message: access.reason });
      return null;
    }
    const stored = await Document.findById(session.doc).select("privateAccessLinks");
    const link = stored?.privateAccessLinks.find((l) => l.linkId === session.key);
    if (!link || !link.isActive || (link.expiresAt && link.expiresAt <= new Date())) {
      res.status(403).json({ message: access.reason });
      return null;
    }
  }

  return { session, user, access };
};

router.post("/api/viewer/:id/session", limiter, async (req, res) => {
  try {
    const user = await resolveUser(getToken(req));
    const { key, turnstileToken } = req.body || {};

    if (!user.isAdmin && !user.isPremium) {
      if (!turnstileToken || !(await verifyTurnstile(turnstileToken))) {
        return res.status(403).json({ message: "Turnstile verification required", requiresTurnstile: true });
      }
    }

    const doc = await findPdf(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    const userId = user.isAuthenticated ? user.id : null;
    const access = await checkFullPathAccess(doc._id, userId, key, user.isAdmin, user.isPremium);
    if (!access.hasAccess) return res.status(403).json({ message: access.reason });

    const pageCount = await getPageCount(doc.driveFileId);
    await countLinkUse(doc._id, key);

    const session = createToken(
      {
        purpose: "view",
        doc: String(doc._id),
        uid: userId,
        isAdmin: user.isAdmin,
        key: key || null,
        label: user.email || req.ip
      },
      "10m"
    );

    res.set("Cache-Control", "no-store");
    res.json({ session, name: doc.name, pageCount, canDownload: Boolean(access.canDownload) });
  } catch (err) {
    console.error("Viewer session error:", err);
    res.status(500).json({ message: "Could not open document" });
  }
});

router.post("/api/viewer/:id/page", limiter, async (req, res) => {
  try {
    const context = await authorizeSession(req, res);
    if (!context) return;

    const page = Number(req.body.page);
    if (!Number.isInteger(page) || page < 1) return res.status(400).json({ message: "Invalid page" });

    const doc = await findPdf(req.params.id);
    if (!doc) return res.status(404).json({ message: "Document not found" });

    const watermark = `${context.session.label}  ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
    const image = await renderPage(doc.driveFileId, page, watermark);
    if (!image) return res.status(404).json({ message: "Page not found" });

    res.set("Content-Type", "image/jpeg");
    res.set("Cache-Control", "no-store");
    res.send(image);
  } catch (err) {
    console.error("Viewer page error:", err);
    res.status(500).json({ message: "Could not render page" });
  }
});

router.post("/api/viewer/:id/download-link", limiter, async (req, res) => {
  try {
    const context = await authorizeSession(req, res);
    if (!context) return;
    if (!context.access.canDownload) return res.status(403).json({ message: "Download is not allowed" });

    res.json({ url: buildFileUrl(req, req.params.id, context.user, context.session.key) });
  } catch (err) {
    console.error("Download link error:", err);
    res.status(500).json({ message: "Could not prepare download" });
  }
});

router.get("/api/viewer/file/:ticket", limiter, async (req, res) => {
  try {
    const ticket = readToken(req.params.ticket, "download");
    if (!ticket) return res.status(410).send("This download link has expired.");

    const user = await loadSessionUser(ticket);
    const access = await checkFullPathAccess(ticket.doc, user.id, ticket.key, user.isAdmin, user.isPremium);
    const linkJustUsedUp = ticket.key && access.privateItem;
    if (!linkJustUsedUp && (!access.hasAccess || !access.canDownload)) {
      return res.status(403).send("Download is not allowed.");
    }

    const doc = await findPdf(ticket.doc);
    if (!doc) return res.status(404).send("Not found");

    const file = await drive.files.get({ fileId: doc.driveFileId, alt: "media" }, { responseType: "stream" });
    res.set("Content-Type", "application/pdf");
    res.set("Cache-Control", "no-store");
    res.attachment(doc.originalName || doc.name);
    file.data.on("error", () => res.destroy());
    file.data.pipe(res);
  } catch (err) {
    console.error("File stream error:", err);
    res.status(500).send("Could not download file");
  }
});

module.exports = router;