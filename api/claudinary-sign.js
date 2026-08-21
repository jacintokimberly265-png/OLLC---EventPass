// api/cloudinary-sign.js
// Called by the browser before every upload. Returns a signature the
// client can attach to a direct, signed upload to Cloudinary — the
// API secret itself never leaves the server.
//
// Requires: npm install cloudinary
// Env vars (Vercel project settings → Environment Variables):
//   CLOUDINARY_CLOUD_NAME
//   CLOUDINARY_API_KEY
//   CLOUDINARY_API_SECRET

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