import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { fieldError } from '../src/lib/errors.js';
import { imageLimits, type ImageType } from '../src/lib/validation.js';
import type { AppContext } from './context.js';
import { assertDataWrite } from './dataWrite.js';
import { HttpError } from './http.js';

/**
 * Uploaded images (SEC-9, DATA-9, #107): PNG, JPEG, WebP and GIF, recognized
 * by their magic bytes, never SVG; at most `uploads.maxImageBytes`. Files are
 * stored as `<uuid>.<ext>` under `storage.uploadsDir`; the `images` table has
 * the ID, detected type, size and SHA-256. Only the data write writes or
 * deletes them (BAK-8).
 */

const EXTENSIONS: Record<ImageType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const EXTENSION_TYPES: Record<string, ImageType> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
};

/** A stored image's file name: a UUIDv4 and the detected type's extension. */
export const STORED_IMAGE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;

/** The uploads directory (`storage.uploadsDir` inside `storage.dataDir`). */
export function uploadsDir(context: Pick<AppContext, 'dataDir' | 'config'>) {
  return resolve(context.dataDir, context.config.storage.uploadsDir);
}

/** The image type the file's magic bytes show; null for anything else, SVG included. */
export function detectImageType(data: Uint8Array): ImageType | null {
  const ascii = (start: number, end: number) => Buffer.from(data.subarray(start, end)).toString('latin1');
  if (data.length >= 24 && data[0] === 0x89 && ascii(1, 4) === 'PNG' && ascii(4, 8) === '\r\n\x1a\n' && ascii(12, 16) === 'IHDR') return 'image/png';
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 16 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' && ascii(12, 15) === 'VP8') return 'image/webp';
  if (data.length >= 13 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  return null;
}

const rejected = (message: string) => new HttpError(415, 'image_rejected', message);

/**
 * Checks an image by its contents (SEC-9): not empty, within `maxBytes`, one
 * of the four types; a declared media type or file extension naming another
 * type is refused. Returns the detected type.
 */
export function validateImage(data: Uint8Array, options: { maxBytes: number; declaredType?: string | null; fileName?: string | null }): ImageType {
  const maxBytes = Math.min(options.maxBytes, imageLimits.maxImageBytes.max);
  if (data.length === 0) throw new HttpError(400, 'file_required', 'The image file is empty.');
  if (data.length > maxBytes) throw new HttpError(413, 'file_too_large', `The image is larger than ${maxBytes} bytes.`, { params: { maxBytes } });
  const detected = detectImageType(data);
  if (!detected) throw rejected('Only PNG, JPEG, WebP and GIF images are allowed (never SVG).');
  const declared = options.declaredType?.toLowerCase().split(';')[0].trim();
  if (declared && declared !== 'application/octet-stream') {
    const normalized = declared === 'image/jpg' || declared === 'image/pjpeg' ? 'image/jpeg' : declared;
    if (normalized !== detected) throw rejected(`The declared type ${declared} does not match the file's contents (${detected}).`);
  }
  const extension = options.fileName ? extname(options.fileName).slice(1).toLowerCase() : '';
  if (extension && EXTENSION_TYPES[extension] !== detected) throw rejected(`The extension .${extension} does not match the file's contents (${detected}).`);
  return detected;
}

export interface StoredImage {
  id: string;
  fileName: string;
  mimeType: ImageType;
  sizeBytes: number;
  sha256: string;
}

export const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Writes a checked image under a new server-generated name: a temporary file first, then a rename. */
export function writeImageFile(dir: string, data: Uint8Array, mimeType: ImageType): StoredImage {
  assertDataWrite();
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const fileName = `${id}.${EXTENSIONS[mimeType]}`;
  const temporary = join(dir, `.${fileName}.tmp`);
  writeFileSync(temporary, data, { flag: 'wx' });
  renameSync(temporary, join(dir, fileName));
  return { id, fileName, mimeType, sizeBytes: data.length, sha256: sha256Hex(data) };
}

/** Deletes a stored image's file; a name that is not a stored image's is ignored. */
export function removeImageFile(dir: string, fileName: string) {
  assertDataWrite();
  if (STORED_IMAGE_NAME.test(fileName)) rmSync(join(dir, fileName), { force: true });
}

/** An image upload read before the data write: the file (if any) checked, and the text fields. */
export interface ImageUpload {
  image: { data: Buffer; mimeType: ImageType } | null;
  fields: Record<string, string>;
}

/**
 * Reads a multipart image upload in the route's `prepare` step, before the
 * data write: the `image` file, at most `uploads.maxImageBytes`, enforced
 * while streaming (SEC-9), and the text fields named in `fieldNames`. The file
 * stays in memory; it reaches the disk only in the data write.
 */
export async function readImageUpload(request: FastifyRequest, maxBytes: number, fieldNames: readonly string[]): Promise<ImageUpload> {
  if (!request.isMultipart()) throw new HttpError(415, 'multipart_required', 'The image must be uploaded as multipart/form-data.');
  const fields: Record<string, string> = {};
  let image: ImageUpload['image'] = null;
  try {
    for await (const part of request.parts({ limits: { fileSize: maxBytes, files: 1, fields: fieldNames.length, parts: fieldNames.length + 1, fieldSize: 4096 } })) {
      if (part.type === 'field') {
        if (fieldNames.includes(part.fieldname)) fields[part.fieldname] = String(part.value);
        continue;
      }
      if (part.fieldname !== 'image') { part.file.resume(); continue; }
      const data = await part.toBuffer();
      if (part.file.truncated) throw Object.assign(new Error('too large'), { code: 'FST_REQ_FILE_TOO_LARGE' });
      image = { data, mimeType: validateImage(data, { maxBytes, declaredType: part.mimetype, fileName: part.filename }) };
    }
  } catch (error) {
    if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new HttpError(413, 'file_too_large', `The image is larger than ${maxBytes} bytes.`, { params: { maxBytes } });
    }
    throw error;
  }
  return { image, fields };
}

/** A whole-number multipart field such as `version`; anything else is a `validation_failed` field error. */
export function integerField(fields: Record<string, string>, name: string): number {
  const value = fields[name];
  if (value === undefined || !/^[1-9][0-9]{0,8}$/.test(value)) {
    throw new HttpError(400, 'validation_failed', `${name} must be a whole number.`, { fields: [fieldError(name, value === undefined ? 'required' : 'invalid_format', `${name} must be a whole number.`)] });
  }
  return Number(value);
}
