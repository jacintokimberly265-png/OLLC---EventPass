// api/cloudinary-delete.js
// Deletes a file from Cloudinary. Must run server-side — the destroy
// call needs your API secret, same as signing.

import { v2 as cloudinary } from "cloudinary";
import { verifyAdmin } from "./verifyAdmin.js";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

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