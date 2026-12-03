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
