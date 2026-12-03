import { v2 as cloudinary } from 'cloudinary';
import { config } from '../config/env.js';

cloudinary.config({
  cloud_name: config.cloudinaryCloudName,
  api_key: config.cloudinaryApiKey,
  api_secret: config.cloudinaryApiSecret,
});

export function isCloudinaryConfigured() {
  return Boolean(
    config.cloudinaryCloudName &&
      config.cloudinaryApiKey &&
      config.cloudinaryApiSecret
  );
}

export function uploadImageBufferToCloudinary(buffer, opts = {}) {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: opts.folder || 'ticketing/events',
        resource_type: 'image',
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    uploadStream.end(buffer);
  });
}

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', '3gp', '3g2',
  'ts', 'mts', 'm2ts', 'ogv', 'ogg', 'mpeg', 'mpg', 'vob', 'asf', 'rm', 'rmvb',
]);

export function isImageUpload(file) {
  return Boolean(file?.mimetype && String(file.mimetype).toLowerCase().startsWith('image/'));
}

export function isVideoUpload(file) {
  const mime = String(file?.mimetype || '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  if (!mime || mime === 'application/octet-stream') {
    const ext = String(file?.originalname || '').split('.').pop()?.toLowerCase() || '';
    return VIDEO_EXTENSIONS.has(ext);
  }
  return false;
}

export function isEventMediaUpload(file) {
  return isImageUpload(file) || isVideoUpload(file);
}

export function uploadVideoBufferToCloudinary(buffer, opts = {}) {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: opts.folder || 'ticketing/landing/videos',
        resource_type: 'video',
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    uploadStream.end(buffer);
  });
}

export function extractCloudinaryPublicId(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  try {
    const url = new URL(imageUrl);
    if (!url.hostname.includes('res.cloudinary.com')) return null;

    const pathParts = url.pathname.split('/').filter(Boolean);
    const uploadIndex = pathParts.indexOf('upload');
    if (uploadIndex === -1) return null;

    let publicIdParts = pathParts.slice(uploadIndex + 1);
    if (publicIdParts.length === 0) return null;

    // Skip optional version segment like v1712345678
    if (/^v\d+$/.test(publicIdParts[0])) {
      publicIdParts = publicIdParts.slice(1);
    }
    if (publicIdParts.length === 0) return null;

    const last = publicIdParts[publicIdParts.length - 1];
    publicIdParts[publicIdParts.length - 1] = last.replace(/\.[^/.]+$/, '');
    const publicId = publicIdParts.join('/');
    return publicId || null;
  } catch {
    return null;
  }
}

export async function deleteImageFromCloudinary(publicId) {
  if (!publicId) return { result: 'not_found' };
  return cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
}

export async function deleteVideoFromCloudinary(publicId) {
  if (!publicId) return { result: 'not_found' };
  return cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
}

export function extractCloudinaryAsset(mediaUrl) {
  const publicId = extractCloudinaryPublicId(mediaUrl);
  if (!publicId) return null;
  const lower = String(mediaUrl).toLowerCase();
  const isVideo = lower.includes('/video/upload/') || isVideoUpload({ originalname: lower.split('?')[0] });
  return { publicId, resourceType: isVideo ? 'video' : 'image' };
}

export function collectEventMediaUrls(event) {
  if (!event || typeof event !== 'object') return [];
  const urls = [];
  if (typeof event.imageUrl === 'string' && event.imageUrl.trim()) {
    urls.push(event.imageUrl.trim());
  }
  if (Array.isArray(event.imageUrls)) {
    for (const url of event.imageUrls) {
      if (typeof url === 'string' && url.trim()) urls.push(url.trim());
    }
  }
  if (Array.isArray(event.sponsors)) {
    for (const sponsor of event.sponsors) {
      if (typeof sponsor?.imageUrl === 'string' && sponsor.imageUrl.trim()) {
        urls.push(sponsor.imageUrl.trim());
      }
    }
  }
  return [...new Set(urls)];
}

export async function deleteMediaUrlsFromCloudinary(urls) {
  const assets = [];
  const seen = new Set();
  for (const url of urls || []) {
    const asset = extractCloudinaryAsset(url);
    if (!asset) continue;
    const key = `${asset.resourceType}:${asset.publicId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    assets.push(asset);
  }
  if (!assets.length) return [];
  if (!isCloudinaryConfigured()) {
    console.warn('[cloudinary] Skipping media deletion because Cloudinary is not configured');
    return [];
  }
  return Promise.all(
    assets.map(async ({ publicId, resourceType }) => {
      try {
        const res =
          resourceType === 'video'
            ? await deleteVideoFromCloudinary(publicId)
            : await deleteImageFromCloudinary(publicId);
        return { publicId, resourceType, result: res?.result || 'unknown' };
      } catch (err) {
        console.error(`[cloudinary] Failed to delete ${resourceType} ${publicId}:`, err?.message || err);
        return { publicId, resourceType, result: 'error' };
      }
    }),
  );
}
