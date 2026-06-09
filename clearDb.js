import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dbPath = path.join(__dirname, 'lenslocker.db');
const uploadsDir = path.join(__dirname, 'uploads');

async function clean() {
  console.log('Connecting to database...');
  const db = await open({
    filename: dbPath,
    driver: sqlite3.Database
  });

  console.log('Disabling foreign key constraints temporarily...');
  await db.run('PRAGMA foreign_keys = OFF');

  const tablesToClear = [
    'profiles',
    'attachments',
    'facial_anchors',
    'reactions',
    'feedbacks',
    'bookmarks',
    'tagged_profiles',
    'broadcasts',
    'audit_logs',
    'moderation_queue',
    'categories',
    'pending_invitations',
    'notification_preferences'
  ];

  for (const table of tablesToClear) {
    console.log(`Clearing table: ${table}`);
    try {
      await db.run(`DELETE FROM ${table}`);
      // Reset autoincrement sequence
      await db.run(`DELETE FROM sqlite_sequence WHERE name = ?`, [table]);
    } catch (err) {
      console.warn(`Could not clear table ${table}:`, err.message);
    }
  }

  console.log('Re-enabling foreign key constraints...');
  await db.run('PRAGMA foreign_keys = ON');

  // Clear uploads directory
  if (fs.existsSync(uploadsDir)) {
    console.log('Clearing uploads directory...');
    const files = fs.readdirSync(uploadsDir);
    for (const file of files) {
      if (file !== '.gitkeep') {
        const filePath = path.join(uploadsDir, file);
        try {
          if (fs.lstatSync(filePath).isDirectory()) {
            fs.rmSync(filePath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(filePath);
          }
          console.log(`Deleted upload file: ${file}`);
        } catch (err) {
          console.warn(`Failed to delete file ${file}:`, err.message);
        }
      }
    }
  }

  console.log('Database and uploads directory cleared successfully!');
  await db.close();
}

clean().catch(err => {
  console.error('Clean script failed:', err);
});
