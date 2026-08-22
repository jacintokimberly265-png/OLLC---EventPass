// api/cloudinary.js
// Combines what used to be two separate routes (cloudinary-sign.js and
// cloudinary-delete.js) into one, dispatched by req.body.action. Merged
// specifically to stay under the Vercel Hobby plan's 12-function cap —
// see the comment in _verifyAdmin.js for the full accounting. Both
// actions still require an admin-verified request.
//
// Requires: npm install cloudinary
// Env vars (Vercel project settings → Environment Variables):
//   CLOUDINARY_CLOUD_NAME
//   CLOUDINARY_API_KEY
//   CLOUDINARY_API_SECRET

import { v2 as cloudinary } from "cloudinary";
import { verifyAdmin } from "./_verify-admin.js";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

async function handleSign(req, res) {
  const timestamp = Math.round(Date.now() / 1000);
  const folder = "media";

  // Every param included here MUST also be sent by the client in the
  // upload request, or the signature won't match.
  const signature = cloudinary.utils.api_sign_request(
    { timestamp, folder },
    process.env.CLOUDINARY_API_SECRET
  );

  res.status(200).json({
    signature,
    timestamp,
    folder,
    apiKey: process.env.CLOUDINARY_API_KEY,
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
  });
}

async function handleDelete(req, res) {
  const { publicId, resourceType } = req.body || {};
  if (!publicId) {
    res.status(400).json({ error: "publicId is required" });
    return;
  }

  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType || "image",
    });
    res.status(200).json({ result });
  } catch (err) {
    console.error("Cloudinary delete failed:", err);
    res.status(500).json({ error: "Delete failed" });
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const admin = await verifyAdmin(req);
  if (!admin.ok) {
    res.status(admin.status).json({ error: admin.error });
    return;
  }

  const { action } = req.body || {};

  if (action === "sign") return handleSign(req, res);
  if (action === "delete") return handleDelete(req, res);

  res.status(400).json({ error: "action must be 'sign' or 'delete'" });
}