require("dotenv").config();
const connectDB = require("../Config/db");
const drive = require("../services/driveService");
const { Document } = require("../models/Document");

const apply = process.argv.includes("--apply");

const run = async () => {
  await connectDB();
  const files = await Document.find({ type: "file", mimeType: /pdf/, driveFileId: { $ne: null } })
    .select("name driveFileId");

  let changed = 0;
  let failed = 0;

  for (const file of files) {
    try {
      const { data } = await drive.permissions.list({ fileId: file.driveFileId });
      const open = data.permissions.filter((p) => p.type === "anyone" || p.type === "domain");
      if (!open.length) continue;

      if (apply) {
        for (const permission of open) {
          await drive.permissions.delete({ fileId: file.driveFileId, permissionId: permission.id });
        }
      }
      changed += 1;
      console.log(`${apply ? "Revoked" : "Would revoke"}: ${file.name}`);
    } catch (err) {
      failed += 1;
      console.error(`Failed: ${file.name}: ${err.message}`);
    }
  }

  console.log(`${files.length} PDFs checked, ${changed} ${apply ? "revoked" : "to revoke"}, ${failed} failed`);
  process.exit(failed ? 1 : 0);
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});