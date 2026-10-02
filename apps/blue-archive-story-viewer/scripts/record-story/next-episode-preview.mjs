import fs from "node:fs";
import path from "node:path";

// Save the original artwork, without the next-episode title overlay.
export async function downloadNextEpisodePreview(request, preview, metadataPath) {
  if (!preview.backgroundUrl) return null;
  const response = await request.get(preview.backgroundUrl);
  if (!response.ok()) throw new Error(`Next-episode artwork download failed: HTTP ${response.status()}`);
  const mime = response.headers()["content-type"]?.split(";")[0].trim().toLowerCase();
  const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[mime];
  if (!extension) throw new Error(`Unsupported next-episode artwork type: ${mime}`);
  const body = await response.body();
  if (!body.length) throw new Error("Next-episode artwork is empty");
  const output = metadataPath.replace(/\.json$/u, `.${extension}`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(`${output}.tmp`, body);
  fs.renameSync(`${output}.tmp`, output);
  const metadata = { ...preview, output, downloadedAt: new Date().toISOString() };
  fs.writeFileSync(`${metadataPath}.tmp`, JSON.stringify(metadata, null, 2));
  fs.renameSync(`${metadataPath}.tmp`, metadataPath);
  return metadata;
}
