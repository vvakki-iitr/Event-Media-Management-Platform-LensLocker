import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import bcrypt from 'bcryptjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sqliteDbFilePath = path.join(__dirname, 'lenslocker.db');

export let sqliteStore = null;

export async function setupSqliteDatabase() {
  sqliteStore = await open({
    filename: sqliteDbFilePath,
    driver: sqlite3.Database
  });

  // Enable foreign key support
  await sqliteStore.run('PRAGMA foreign_keys = ON');

  // Create tables
  await sqliteStore.exec(`
    -- Groups Table
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      logo_url TEXT,
      storage_limit INTEGER DEFAULT 5368709120, -- 5GB default in bytes
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Profiles Table
    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handle TEXT UNIQUE NOT NULL,
      email_address TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      access_level TEXT CHECK(access_level IN ('Admin', 'Photographer', 'Club Member', 'Viewer')) DEFAULT 'Viewer',
      group_id INTEGER,
      face_signature TEXT, -- JSON array of 128 floats
      picture_url TEXT,
      user_consent INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
    );

    -- Occasions Table
    CREATE TABLE IF NOT EXISTS occasions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      custom_slug TEXT UNIQUE NOT NULL,
      summary TEXT,
      event_date TEXT NOT NULL,
      theme_category TEXT NOT NULL,
      group_id INTEGER NOT NULL,
      creator_id INTEGER NOT NULL,
      banner_url TEXT,
      restricted INTEGER DEFAULT 0, -- 0 for Public, 1 for Private
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
      FOREIGN KEY (creator_id) REFERENCES profiles(id)
    );

    -- Galleries Table
    CREATE TABLE IF NOT EXISTS galleries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      occasion_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      banner_url TEXT,
      restricted INTEGER DEFAULT 0, -- Inherits or overrides occasion
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (occasion_id) REFERENCES occasions(id) ON DELETE CASCADE
    );

    -- Attachments Table
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gallery_id INTEGER,
      occasion_id INTEGER NOT NULL,
      uploader_id INTEGER NOT NULL,
      file_location TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      hosting_type TEXT CHECK(hosting_type IN ('local', 's3')) DEFAULT 'local',
      mime_category TEXT CHECK(mime_category IN ('image', 'video')) DEFAULT 'image',
      original_filename TEXT NOT NULL,
      custom_title TEXT,
      restricted INTEGER DEFAULT 0,
      keywords TEXT, -- JSON array of strings
      file_checksum TEXT UNIQUE,
      description TEXT,
      location TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (gallery_id) REFERENCES galleries(id) ON DELETE SET NULL,
      FOREIGN KEY (occasion_id) REFERENCES occasions(id) ON DELETE CASCADE,
      FOREIGN KEY (uploader_id) REFERENCES profiles(id)
    );

    -- Facial Anchors Table
    CREATE TABLE IF NOT EXISTS facial_anchors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attachment_id INTEGER NOT NULL,
      embedding TEXT NOT NULL, -- JSON array of 128 floats
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
    );

    -- Reactions Table
    CREATE TABLE IF NOT EXISTS reactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      attachment_id INTEGER NOT NULL,
      UNIQUE(profile_id, attachment_id),
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
    );

    -- Feedbacks Table
    CREATE TABLE IF NOT EXISTS feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      attachment_id INTEGER NOT NULL,
      content_text TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
    );

    -- Bookmarks Table
    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      attachment_id INTEGER NOT NULL,
      UNIQUE(profile_id, attachment_id),
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
    );

    -- Tagged Profiles Table
    CREATE TABLE IF NOT EXISTS tagged_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attachment_id INTEGER NOT NULL,
      profile_id INTEGER NOT NULL,
      UNIQUE(attachment_id, profile_id),
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
    );

    -- Broadcasts Table
    CREATE TABLE IF NOT EXISTS broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      notifier_id INTEGER NOT NULL,
      alert_type TEXT CHECK(alert_type IN ('like', 'comment', 'tag')) NOT NULL,
      attachment_id INTEGER NOT NULL,
      alert_message TEXT NOT NULL,
      status_read INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (notifier_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
    );

    -- Audit Logs Table
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      group_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      metadata TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (actor_id) REFERENCES profiles(id) ON DELETE SET NULL,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
    );

    -- Moderation Queue Table
    CREATE TABLE IF NOT EXISTS moderation_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attachment_id INTEGER NOT NULL UNIQUE,
      flag_reason TEXT NOT NULL,
      confidence REAL,
      source TEXT DEFAULT 'ai',
      reporter_id INTEGER,
      status TEXT CHECK(status IN ('pending', 'approved', 'removed')) DEFAULT 'pending',
      reviewed_by INTEGER,
      reviewed_at DATETIME,
      review_note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
      FOREIGN KEY (reporter_id) REFERENCES profiles(id) ON DELETE SET NULL,
      FOREIGN KEY (reviewed_by) REFERENCES profiles(id) ON DELETE SET NULL
    );

    -- Categories Table
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      color TEXT DEFAULT '#6B6B7A',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
      UNIQUE(group_id, name)
    );

    -- Pending Invitations Table
    CREATE TABLE IF NOT EXISTS pending_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL,
      email_address TEXT NOT NULL,
      role TEXT CHECK(role IN ('Admin', 'Photographer', 'Club Member', 'Viewer')) DEFAULT 'Club Member',
      invite_token TEXT UNIQUE NOT NULL,
      invited_by INTEGER NOT NULL,
      status TEXT CHECK(status IN ('pending', 'accepted', 'expired')) DEFAULT 'pending',
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
      FOREIGN KEY (invited_by) REFERENCES profiles(id) ON DELETE CASCADE
    );

    -- Notification Preferences Table
    CREATE TABLE IF NOT EXISTS notification_preferences (
      profile_id INTEGER PRIMARY KEY,
      email_likes INTEGER DEFAULT 0,
      email_comments INTEGER DEFAULT 1,
      email_tags INTEGER DEFAULT 1,
      email_uploads INTEGER DEFAULT 1,
      push_likes INTEGER DEFAULT 1,
      push_comments INTEGER DEFAULT 1,
      push_tags INTEGER DEFAULT 1,
      push_uploads INTEGER DEFAULT 1,
      email_digest TEXT DEFAULT 'daily',
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
    );
  `);

  // Auto-migration: check if description/location columns are missing in attachments table
  const tableInfo = await sqliteStore.all('PRAGMA table_info(attachments)');
  const hasDescription = tableInfo.some(col => col.name === 'description');
  const hasLocation = tableInfo.some(col => col.name === 'location');

  if (!hasDescription) {
    await sqliteStore.run('ALTER TABLE attachments ADD COLUMN description TEXT');
    console.log('Database Migration: Added description column to attachments table.');
  }
  if (!hasLocation) {
    await sqliteStore.run('ALTER TABLE attachments ADD COLUMN location TEXT');
    console.log('Database Migration: Added location column to attachments table.');
  }

  // Seed default Groups
  const groupCount = await sqliteStore.get('SELECT COUNT(*) as count FROM groups');
  if (groupCount.count === 0) {
    await sqliteStore.run('INSERT INTO groups (name, description) VALUES (?, ?)', [
      'onrec',
      'The official photography, media, and documentation club.'
    ]);
    await sqliteStore.run('INSERT INTO groups (name, description) VALUES (?, ?)', [
      'culinary',
      'The culinary arts, food exploration, and cooking council.'
    ]);
    await sqliteStore.run('INSERT INTO groups (name, description) VALUES (?, ?)', [
      'thomsofest',
      'The grand cultural festival organization and events committee.'
    ]);
    console.log('Seeded default groups.');
  }

  // Seed default Profiles disabled to allow custom admin registration
  /*
  const profileCount = await sqliteStore.get('SELECT COUNT(*) as count FROM profiles');
  if (profileCount.count === 0) {
    const salt = bcrypt.genSaltSync(10);
    const adminHash = bcrypt.hashSync('admin123', salt);
    const photoHash = bcrypt.hashSync('photo123', salt);
    const memberHash = bcrypt.hashSync('member123', salt);
    const viewerHash = bcrypt.hashSync('viewer123', salt);

    // Get photography club id
    const photoGroup = await sqliteStore.get('SELECT id FROM groups WHERE name = ?', ['Photography Society']);
    const sportsGroup = await sqliteStore.get('SELECT id FROM groups WHERE name = ?', ['Athletics Club']);

    // Admin profile
    const rAdmin = await sqliteStore.run(
      'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
      ['admin', 'admin@lenslocker.edu', adminHash, 'Admin', photoGroup.id, 1]
    );
    await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rAdmin.lastID]);

    // Photographer profile
    const rPhoto = await sqliteStore.run(
      'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
      ['photographer', 'photo@lenslocker.edu', photoHash, 'Photographer', photoGroup.id, 1]
    );
    await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rPhoto.lastID]);

    // Member profile (Sports Club member)
    const rMember = await sqliteStore.run(
      'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
      ['member', 'member@lenslocker.edu', memberHash, 'Club Member', sportsGroup.id, 1]
    );
    await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rMember.lastID]);

    // Viewer profile (General student)
    const rViewer = await sqliteStore.run(
      'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
      ['viewer', 'viewer@lenslocker.edu', viewerHash, 'Viewer', null, 0]
    );
    await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rViewer.lastID]);

    console.log('Seeded default user profiles and notification preferences.');
  }
  */
}
