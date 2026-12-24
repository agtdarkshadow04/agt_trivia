import { assertDataWrite } from '../dataWrite.js';
import type { Database } from '../db.js';
import type { StoredImage } from '../images.js';
import type { ImageType, QuestionStatus } from '../../src/lib/validation.js';

/** The `images` table (#107, DATA-9): what the server detected about each stored upload. */

export interface ImageRow {
  id: string;
  fileName: string;
  mimeType: ImageType;
  sizeBytes: number;
  sha256: string;
}

interface Row {
  id: string;
  file_name: string;
  mime_type: ImageType;
  size_bytes: number;
  sha256: string;
}

const toImage = (row: Row): ImageRow => ({ id: row.id, fileName: row.file_name, mimeType: row.mime_type, sizeBytes: row.size_bytes, sha256: row.sha256 });

export function insertImage(db: Database, image: StoredImage, now = new Date()) {
  assertDataWrite();
  const at = now.toISOString();
  db.connection.prepare('INSERT INTO images (id, file_name, mime_type, size_bytes, sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(image.id, image.fileName, image.mimeType, image.sizeBytes, image.sha256, at, at);
}

export function getImage(db: Database, id: string): ImageRow | null {
  const row = db.connection.prepare('SELECT * FROM images WHERE id = ?').get(id) as Row | undefined;
  return row ? toImage(row) : null;
}

export function deleteImage(db: Database, id: string) {
  assertDataWrite();
  db.connection.prepare('DELETE FROM images WHERE id = ?').run(id);
}

/**
 * An image anyone may see (SEC-9): the cover of a category (categories are
 * always public), or the image of an approved question (#108).
 */
export function publicImage(db: Database, id: string): ImageRow | null {
  const row = db.connection.prepare(`SELECT images.* FROM images WHERE images.id = ? AND (
      EXISTS (SELECT 1 FROM categories WHERE categories.cover_image_id = images.id)
      OR EXISTS (SELECT 1 FROM questions WHERE questions.image_id = images.id AND questions.status = 'approved'))`)
    .get(id) as Row | undefined;
  return row ? toImage(row) : null;
}

/** The question an image belongs to (#108), for the check of who may see it while it is not approved. */
export function imageQuestion(db: Database, id: string): { status: QuestionStatus; createdBy: string | null } | null {
  const row = db.connection.prepare('SELECT status, created_by FROM questions WHERE image_id = ?').get(id) as { status: QuestionStatus; created_by: string | null } | undefined;
  return row ? { status: row.status, createdBy: row.created_by } : null;
}
