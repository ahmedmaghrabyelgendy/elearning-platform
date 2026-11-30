// SQLite setup: Node's built-in node:sqlite (DatabaseSync) — zero native
// dependencies. Opens (and creates) elearning.db and applies schema.sql.
// WAL mode + foreign keys on.
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.ELEARNING_DB_PATH || path.join(__dirname, '..', 'elearning.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

// Schema is idempotent (CREATE TABLE IF NOT EXISTS), safe to re-apply.
db.exec(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

// BEGIN IMMEDIATE: takes the write lock up front; enrollment + payment
// creation and quiz/certificate writes use this.
function transactionImmediate(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

function nowStr() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { db, transaction, transactionImmediate, nowStr };
