const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const User = require("../models/userSchema");

const getSecret = () => {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not set");
  return crypto.createHmac("sha256", process.env.JWT_SECRET).update("view-session").digest("hex");
};

const createToken = (payload, expiresIn) => jwt.sign(payload, getSecret(), { expiresIn });

const readToken = (token, purpose) => {
  try {
    const payload = jwt.verify(String(token), getSecret());
    return payload.purpose === purpose ? payload : null;
  } catch (e) {
    return null;
  }
};

const loadSessionUser = async (payload) => {
  if (payload.isAdmin) return { id: payload.uid, isAdmin: true, isPremium: true };
  const user = payload.uid ? await User.findById(payload.uid) : null;
  return {
    id: user ? String(user._id) : null,
    isAdmin: false,
    isPremium: Boolean(user?.isPremium)
  };
};

const getBaseUrl = (req) => {
  const protocol = req.headers["x-forwarded-proto"]?.split(",")[0] || req.protocol;
  return (process.env.BACKEND_URL || `${protocol}://${req.get("host")}`).replace(/\/$/, "");
};

const buildFileUrl = (req, docId, user, key) => {
  const ticket = createToken(
    {
      purpose: "download",
      doc: String(docId),
      uid: user.id || null,
      isAdmin: Boolean(user.isAdmin),
      key: key || null
    },
    "2m"
  );
  return `${getBaseUrl(req)}/api/viewer/file/${ticket}`;
};

module.exports = { createToken, readToken, loadSessionUser, buildFileUrl };