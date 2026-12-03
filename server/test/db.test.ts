import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { LOG_MIGRATIONS, openLogStore } from '../logs.js';
import { EXPECTED_TABLES, MIGRATIONS, missingTables, openDatabase, openSqlite, runMigrations, SCHEMA_VERSION, SchemaTooNewError, schemaVersion } from '../db.js';

describe('migrations (DATA-3, DATA-4)', () => {
  it('lists every migration file once, in order, numbered from 1', () => {
    const files = readdirSync('server/migrations').filter((file) => file.endsWith('.sql')).sort();
    assert.deepEqual(MIGRATIONS.map((migration) => `${migration.name}.sql`), files);
    MIGRATIONS.forEach((migration, index) => {
      assert.equal(migration.version, index + 1);
      assert.match(migration.name, new RegExp(`^${String(index + 1).padStart(4, '0')}_[a-z0-9_]+$`));
      assert.equal(migration.sql, readFileSync(join('server/migrations', `${migration.name}.sql`), 'utf8'));
      assert.doesNotMatch(migration.sql, /\b(BEGIN|COMMIT)\b/i, 'the runner wraps each migration in its transaction');
    });
    assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  });

  it('lists every log store migration file once, in order, and migrates an empty log store (LOG-1)', () => {
    const files = readdirSync('server/migrations/logs').filter((file) => file.endsWith('.sql')).sort();
    assert.deepEqual(LOG_MIGRATIONS.map((migration) => `${migration.name}.sql`), files);
    LOG_MIGRATIONS.forEach((migration, index) => assert.equal(migration.version, index + 1));
    const { store, applied } = openLogStore(':memory:');
    assert.equal(applied.length, LOG_MIGRATIONS.length);
    store.close();
  });

  it('migrates an empty database to the expected tables, once', () => {
    const sqlite = openSqlite(':memory:');
    assert.equal(runMigrations(sqlite).length, MIGRATIONS.length);
    assert.equal(schemaVersion(sqlite), SCHEMA_VERSION);
    assert.deepEqual(missingTables(sqlite), []);
    assert.deepEqual(runMigrations(sqlite), []);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
    assert.deepEqual(tables, [...EXPECTED_TABLES].sort());
    sqlite.close();
  });

  it('migrates from each earlier schema version', () => {
    for (let version = 0; version < MIGRATIONS.length; version += 1) {
      const sqlite = openSqlite(':memory:');
      runMigrations(sqlite, MIGRATIONS.slice(0, version));
      assert.equal(schemaVersion(sqlite), version);
      runMigrations(sqlite);
      assert.equal(schemaVersion(sqlite), SCHEMA_VERSION);
      assert.deepEqual(missingTables(sqlite), []);
      sqlite.close();
    }
  });

  it('deletes the removed leaderboards settings and keeps the rest (#96)', () => {
    const sqlite = openSqlite(':memory:');
    const removal = MIGRATIONS.findIndex((migration) => migration.name === '0013_remove_leaderboards');
    runMigrations(sqlite, MIGRATIONS.slice(0, removal));
    const insert = sqlite.prepare("INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    for (const [key, value] of [['leaderboards.enabled', 'true'], ['leaderboards.size', '20'], ['site.title', '"Trivia Night"']]) insert.run(key, value);
    runMigrations(sqlite);
    assert.deepEqual(sqlite.prepare('SELECT key, value FROM settings ORDER BY key').all(), [{ key: 'site.title', value: '"Trivia Night"' }]);
    sqlite.close();
  });

  it('keeps every question and choice as multiple choice when adding question types (#100)', () => {
    const sqlite = openSqlite(':memory:');
    runMigrations(sqlite, MIGRATIONS.slice(0, MIGRATIONS.findIndex((migration) => migration.name === '0014_question_types')));
    const at = '2026-01-01T00:00:00.000Z';
    sqlite.prepare("INSERT INTO categories (id, short_name, name, description, priority, version, created_at, updated_at) VALUES ('c1', 'space', 'Space', 'About space.', 1, 1, ?, ?)").run(at, at);
    sqlite.prepare("INSERT INTO questions (id, category_id, prompt, status, review_note, version, created_at, updated_at) VALUES ('q1', 'c1', 'Largest?', 'approved', '', 3, ?, ?)").run(at, at);
    const choice = sqlite.prepare('INSERT INTO question_choices (id, question_id, position, text, is_correct, created_at, updated_at) VALUES (?, \'q1\', ?, ?, ?, ?, ?)');
    choice.run('ch1', 0, 'Jupiter', 1, at, at);
    choice.run('ch2', 1, 'Mars', 0, at, at);
    runMigrations(sqlite);
    assert.deepEqual(sqlite.prepare('SELECT id, type, numeric_answer, numeric_tolerance, numeric_unit, version FROM questions').all(), [
      { id: 'q1', type: 'choice', numeric_answer: null, numeric_tolerance: null, numeric_unit: null, version: 3 },
    ]);
    assert.deepEqual(sqlite.prepare('SELECT id, question_id, side, position, text, is_correct, pair_key, created_at FROM question_choices ORDER BY position').all(), [
      { id: 'ch1', question_id: 'q1', side: 'main', position: 0, text: 'Jupiter', is_correct: 1, pair_key: null, created_at: at },
      { id: 'ch2', question_id: 'q1', side: 'main', position: 1, text: 'Mars', is_correct: 0, pair_key: null, created_at: at },
    ]);
    // The rebuilt table still cascades when its question goes.
    sqlite.prepare("DELETE FROM questions WHERE id = 'q1'").run();
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM question_choices').get() as { n: number }).n, 0);
    sqlite.close();
  });

  it('keeps every report, without an answer, when adding the answer reason (#102)', () => {
    const sqlite = openSqlite(':memory:');
    runMigrations(sqlite, MIGRATIONS.slice(0, MIGRATIONS.findIndex((migration) => migration.name === '0015_report_answers')));
    const at = '2026-01-01T00:00:00.000Z';
    sqlite.prepare("INSERT INTO categories (id, short_name, name, description, priority, version, created_at, updated_at) VALUES ('c1', 'space', 'Space', 'About space.', 1, 1, ?, ?)").run(at, at);
    sqlite.prepare("INSERT INTO questions (id, category_id, prompt, status, review_note, version, created_at, updated_at) VALUES ('q1', 'c1', 'Largest?', 'approved', '', 3, ?, ?)").run(at, at);
    sqlite.prepare(`INSERT INTO question_reports (id, question_id, member_id, reason, note, status, resolution_note, resolved_by, resolved_at, version, created_at, updated_at)
      VALUES ('r1', 'q1', 'm1', 'typo', 'Spelling.', 'resolved', 'Fixed.', 'm2', ?, 2, ?, ?)`).run(at, at, at);
    runMigrations(sqlite);
    assert.deepEqual(sqlite.prepare('SELECT id, question_id, member_id, reason, note, answer, status, resolution_note, resolved_by, version FROM question_reports').all(), [
      { id: 'r1', question_id: 'q1', member_id: 'm1', reason: 'typo', note: 'Spelling.', answer: '', status: 'resolved', resolution_note: 'Fixed.', resolved_by: 'm2', version: 2 },
    ]);
    const insert = sqlite.prepare(`INSERT INTO question_reports (id, question_id, member_id, reason, note, answer, status, resolution_note, version, created_at, updated_at)
      VALUES (?, 'q1', 'm1', ?, '', ?, 'open', '', 1, ?, ?)`);
    insert.run('r2', 'answer_should_count', 'Atlas Station', at, at);
    // The answer goes with its reason, and only with it.
    assert.throws(() => insert.run('r3', 'answer_should_count', '', at, at), /CHECK/);
    assert.throws(() => insert.run('r4', 'typo', 'Atlas', at, at), /CHECK/);
    // The rebuilt table still cascades when its question goes.
    sqlite.prepare("DELETE FROM questions WHERE id = 'q1'").run();
    assert.equal((sqlite.prepare('SELECT count(*) AS n FROM question_reports').get() as { n: number }).n, 0);
    sqlite.close();
  });

  it('refuses a newer schema without changing it (SRV-8, DATA-4)', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agt-trivia-db-'));
    try {
      const file = join(directory, 'trivia.sqlite');
      const sqlite = openSqlite(file);
      sqlite.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
      sqlite.close();
      assert.throws(() => openDatabase(file), (error: unknown) => error instanceof SchemaTooNewError && /newer than this version/.test(error.message));
      const after = openSqlite(file);
      assert.equal(schemaVersion(after), SCHEMA_VERSION + 1);
      assert.equal((after.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n, 0);
      after.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('opens a file with WAL, foreign keys and a busy timeout, creating its directory (DATA-5, DATA-10)', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agt-trivia-db-'));
    try {
      const { db, applied, schemaVersion: version } = openDatabase(join(directory, 'nested', 'trivia.sqlite'));
      assert.equal(applied.length, MIGRATIONS.length);
      assert.equal(version, SCHEMA_VERSION);
      assert.equal(db.connection.pragma('journal_mode', { simple: true }), 'wal');
      assert.equal(db.connection.pragma('foreign_keys', { simple: true }), 1);
      assert.equal(db.connection.pragma('busy_timeout', { simple: true }), 5000);
      db.ping();
      db.close();
      assert.equal(openDatabase(join(directory, 'nested', 'trivia.sqlite')).applied.length, 0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('gives every table created_at and updated_at (DATA-8)', () => {
    const sqlite = openSqlite(':memory:');
    runMigrations(sqlite);
    for (const table of EXPECTED_TABLES) {
      const columns = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
      assert.ok(columns.includes('created_at') && columns.includes('updated_at'), table);
    }
    sqlite.close();
  });
});
