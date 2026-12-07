import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildApp } from '../app.js';
import { detectImageType, validateImage } from '../images.js';
import { HttpError } from '../http.js';
import { coverCategory, createMember, memberCookie, seedQuiz, testContext, testGif, testPng } from './helpers.js';

/** Uploaded images (SEC-9, DATA-9) and category covers (#107). */

const csrf = { 'x-agt-request': '1' };
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);

/** A `multipart/form-data` body: the text fields, and the `image` file unless null. */
function multipart(fields: Record<string, string>, image: { data: Buffer; type: string; name: string } | null) {
  const boundary = `----agt${randomUUID()}`;
  const parts: Buffer[] = Object.entries(fields).map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  if (image) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${image.name}"\r\nContent-Type: ${image.type}\r\n\r\n`), image.data, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const png = (data = testPng) => ({ data, type: 'image/png', name: 'cover.png' });

async function setup(config = '') {
  const context = testContext(config);
  const app = buildApp(context);
  const { category } = await seedQuiz(context);
  await createMember(context, 'cover.mod', 'Moderator');
  await createMember(context, 'cover.player', 'Player');
  const moderator = await memberCookie(context, 'cover.mod');
  const player = await memberCookie(context, 'cover.player');
  const uploads = join(context.dataDir, 'uploads');
  const files = () => (existsSync(uploads) ? readdirSync(uploads).sort() : []);
  const version = async () => (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator } })).json()[0].version as number;
  const put = async (cookie: string, fields: Record<string, string>, image: ReturnType<typeof png> | null, headers: Record<string, string> = csrf) => {
    const body = multipart(fields, image);
    return app.inject({ method: 'PUT', url: `/api/member/categories/${category.id}/cover`, headers: { cookie, ...headers, ...body.headers }, payload: body.payload });
  };
  return { context, app, category, moderator, player, uploads, files, version, put, close: async () => { await app.close(); context.close(); } };
}

describe('image checks (SEC-9)', () => {
  it('recognizes PNG, JPEG, WebP and GIF by their magic bytes, and nothing else', () => {
    assert.equal(detectImageType(testPng), 'image/png');
    assert.equal(detectImageType(jpeg), 'image/jpeg');
    assert.equal(detectImageType(webp), 'image/webp');
    assert.equal(detectImageType(testGif), 'image/gif');
    for (const other of [svg, Buffer.from('%PDF-1.7'), Buffer.from('<html></html>'), testPng.subarray(0, 20), Buffer.from('GIF8')]) assert.equal(detectImageType(other), null);
  });

  it('refuses SVG, wrong magic bytes, a mismatched type or extension, empty files and oversize ones', () => {
    const code = (run: () => unknown) => {
      try { run(); } catch (error) { return error instanceof HttpError ? `${error.statusCode} ${error.error}` : 'other'; }
      return 'accepted';
    };
    const max = 10 * 1024 * 1024;
    assert.equal(code(() => validateImage(testPng, { maxBytes: max, declaredType: 'image/png', fileName: 'a.PNG' })), 'accepted');
    assert.equal(code(() => validateImage(jpeg, { maxBytes: max, declaredType: 'image/jpg', fileName: 'a.jpeg' })), 'accepted');
    assert.equal(code(() => validateImage(testGif, { maxBytes: max, declaredType: 'application/octet-stream' })), 'accepted');
    assert.equal(code(() => validateImage(svg, { maxBytes: max, declaredType: 'image/svg+xml', fileName: 'a.svg' })), '415 image_rejected');
    assert.equal(code(() => validateImage(svg, { maxBytes: max, declaredType: 'image/png', fileName: 'a.png' })), '415 image_rejected');
    assert.equal(code(() => validateImage(testPng, { maxBytes: max, declaredType: 'image/gif' })), '415 image_rejected');
    assert.equal(code(() => validateImage(testPng, { maxBytes: max, fileName: 'cover.svg' })), '415 image_rejected');
    assert.equal(code(() => validateImage(testPng, { maxBytes: max, fileName: 'cover.jpg' })), '415 image_rejected');
    assert.equal(code(() => validateImage(Buffer.alloc(0), { maxBytes: max })), '400 file_required');
    assert.equal(code(() => validateImage(testPng, { maxBytes: testPng.length - 1 })), '413 file_too_large');
    // The setting can never raise the cap above 10 MB.
    assert.equal(code(() => validateImage(Buffer.concat([testPng, Buffer.alloc(max)]), { maxBytes: max * 2 })), '413 file_too_large');
  });
});

describe('category covers (#107)', () => {
  it('lets a Moderator set a cover that everyone sees, served safely', async () => {
    const s = await setup();
    try {
      const response = await s.put(s.moderator, { version: String(await s.version()), alt: '  A ringed planet  ' }, png());
      assert.equal(response.statusCode, 200, response.body);
      const cover = response.json().category.cover;
      assert.equal(cover.alt, 'A ringed planet');
      assert.deepEqual(s.files(), [`${cover.imageId}.png`]);
      const listed = (await s.app.inject('/api/categories')).json()[0];
      assert.deepEqual(listed.cover, cover);
      const image = await s.app.inject(`/api/images/${cover.imageId}`);
      assert.equal(image.statusCode, 200);
      assert.equal(image.headers['content-type'], 'image/png');
      assert.equal(image.headers['content-disposition'], 'inline');
      assert.equal(image.headers['x-content-type-options'], 'nosniff');
      assert.deepEqual(image.rawPayload, testPng);
      const again = await s.app.inject({ url: `/api/images/${cover.imageId}`, headers: { 'if-none-match': image.headers.etag as string } });
      assert.equal(again.statusCode, 304);
      for (const url of ['/api/images/not-a-uuid', `/api/images/${randomUUID()}`]) assert.equal((await s.app.inject(url)).statusCode, 404);
      // LOG-14: the image's ID, type and size, never the alt text.
      const entry = s.context.logs.listAudit({}, null, 50).find((candidate) => candidate.action === 'setCategoryCover' && candidate.outcome === 'success')!;
      assert.equal(entry.targetId, s.category.id);
      assert.ok(!JSON.stringify(entry).includes('ringed'));
      assert.ok(JSON.stringify(entry).includes(cover.imageId));
    } finally {
      await s.close();
    }
  });

  it('replaces the image and deletes the old one, changes only the alt text, and removes the cover', async () => {
    const s = await setup();
    try {
      const first = (await s.put(s.moderator, { version: String(await s.version()), alt: 'First' }, png())).json().category.cover;
      const second = await s.put(s.moderator, { version: String(await s.version()), alt: 'Second' }, { data: testGif, type: 'image/gif', name: 'second.gif' });
      assert.equal(second.statusCode, 200, second.body);
      const replaced = second.json().category.cover;
      assert.notEqual(replaced.imageId, first.imageId);
      assert.deepEqual(s.files(), [`${replaced.imageId}.gif`]);
      assert.equal((await s.app.inject(`/api/images/${first.imageId}`)).statusCode, 404);
      assert.equal((s.context.db.connection.prepare('SELECT count(*) AS n FROM images').get() as { n: number }).n, 1);

      const altOnly = await s.put(s.moderator, { version: String(await s.version()), alt: 'Renamed' }, null);
      assert.equal(altOnly.statusCode, 200, altOnly.body);
      assert.deepEqual(altOnly.json().category.cover, { imageId: replaced.imageId, alt: 'Renamed' });

      const stale = await s.app.inject({ method: 'DELETE', url: `/api/member/categories/${s.category.id}/cover?version=1`, headers: { cookie: s.moderator, ...csrf } });
      assert.equal(stale.statusCode, 409);
      const removed = await s.app.inject({ method: 'DELETE', url: `/api/member/categories/${s.category.id}/cover?version=${await s.version()}`, headers: { cookie: s.moderator, ...csrf } });
      assert.equal(removed.statusCode, 200, removed.body);
      assert.equal(removed.json().category.cover, null);
      assert.deepEqual(s.files(), []);
      assert.equal((s.context.db.connection.prepare('SELECT count(*) AS n FROM images').get() as { n: number }).n, 0);
    } finally {
      await s.close();
    }
  });

  it('deletes the cover with its category', async () => {
    const context = testContext();
    const app = buildApp(context);
    try {
      const empty = await seedQuiz(context, 0, { shortName: 'empty', name: 'Empty' });
      context.db.connection.prepare('DELETE FROM questions').run();
      const imageId = await coverCategory(context, empty.category.id);
      await createMember(context, 'cover.deleter', 'Moderator');
      const cookie = await memberCookie(context, 'cover.deleter');
      const version = (await app.inject({ url: '/api/member/categories', headers: { cookie } })).json()[0].version;
      const response = await app.inject({ method: 'DELETE', url: `/api/member/categories/${empty.category.id}?version=${version}`, headers: { cookie, ...csrf } });
      assert.equal(response.statusCode, 204, response.body);
      assert.deepEqual(readdirSync(join(context.dataDir, 'uploads')), []);
      assert.equal((context.db.connection.prepare('SELECT count(*) AS n FROM images WHERE id = ?').get(imageId) as { n: number }).n, 0);
    } finally {
      await app.close();
      context.close();
    }
  });

  it('refuses everyone but Moderators, requests without the CSRF header, and bad uploads, writing nothing', async () => {
    const s = await setup('uploads:\n  maxImageBytes: 1024\n');
    try {
      const version = String(await s.version());
      const cases: [string, Awaited<ReturnType<typeof s.put>>, number, string][] = [
        ['a Player', await s.put(s.player, { version, alt: 'x' }, png()), 403, 'forbidden'],
        ['a visitor', await s.put('', { version, alt: 'x' }, png()), 401, 'unauthorized'],
        ['no CSRF header', await s.put(s.moderator, { version, alt: 'x' }, png(), {}), 403, 'csrf'],
        ['SVG', await s.put(s.moderator, { version, alt: 'x' }, { data: svg, type: 'image/svg+xml', name: 'cover.svg' }), 415, 'image_rejected'],
        ['SVG named .png', await s.put(s.moderator, { version, alt: 'x' }, { data: svg, type: 'image/png', name: 'cover.png' }), 415, 'image_rejected'],
        ['a GIF declared as PNG', await s.put(s.moderator, { version, alt: 'x' }, { data: testGif, type: 'image/png', name: 'cover.png' }), 415, 'image_rejected'],
        ['over uploads.maxImageBytes', await s.put(s.moderator, { version, alt: 'x' }, png(Buffer.concat([testPng, Buffer.alloc(2048)]))), 413, 'file_too_large'],
        ['no alt text', await s.put(s.moderator, { version, alt: '   ' }, png()), 400, 'validation_failed'],
        ['no image and no cover yet', await s.put(s.moderator, { version, alt: 'x' }, null), 400, 'validation_failed'],
        ['no version', await s.put(s.moderator, { alt: 'x' }, png()), 400, 'validation_failed'],
        ['an old version', await s.put(s.moderator, { version: String(Number(version) + 5), alt: 'x' }, png()), 409, 'conflict'],
      ];
      for (const [name, response, status, error] of cases) {
        assert.equal(response.statusCode, status, `${name}: ${response.body}`);
        assert.equal(response.json().error, error, name);
      }
      assert.deepEqual(cases[7][1].json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['alt', 'required']]);
      assert.deepEqual(cases[8][1].json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['image', 'required']]);
      assert.equal((await s.app.inject({ method: 'PUT', url: `/api/member/categories/${s.category.id}/cover`, headers: { cookie: s.moderator, ...csrf }, payload: { version: 1 } })).json().error, 'multipart_required');
      assert.deepEqual(s.files(), []);
      assert.equal((s.context.db.connection.prepare('SELECT count(*) AS n FROM images').get() as { n: number }).n, 0);
      assert.equal((await s.app.inject('/api/categories')).json()[0].cover, null);
    } finally {
      await s.close();
    }
  });
});
