import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import bcrypt from 'bcryptjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sqliteDbFilePath = path.join(__dirname, 'lenslocker.db');

async function run() {
  console.log('Opening database...');
  const sqliteStore = await open({
    filename: sqliteDbFilePath,
    driver: sqlite3.Database
  });

  console.log('Clearing existing users...');
  await sqliteStore.run('PRAGMA foreign_keys = OFF');
  await sqliteStore.run('DELETE FROM profiles');
  await sqliteStore.run('DELETE FROM sqlite_sequence WHERE name = "profiles"');
  await sqliteStore.run('DELETE FROM notification_preferences');

  console.log('Fetching group ids...');
  const onrecGroup = await sqliteStore.get('SELECT id FROM groups WHERE name = "onrec"');
  const culinaryGroup = await sqliteStore.get('SELECT id FROM groups WHERE name = "culinary"');

  const onrecGroupId = onrecGroup ? onrecGroup.id : null;
  const culinaryGroupId = culinaryGroup ? culinaryGroup.id : null;

  const salt = bcrypt.genSaltSync(10);
  const adminHash = bcrypt.hashSync('admin123', salt);
  const memberHash = bcrypt.hashSync('member123', salt);
  const photoHash = bcrypt.hashSync('photo123', salt);
  const viewerHash = bcrypt.hashSync('viewer123', salt);

  console.log('Inserting seed profiles...');

  // 1. Admin for onrec
  const rAdmin = await sqliteStore.run(
    'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
    ['admin', 'admin@onrec.club', adminHash, 'Admin', onrecGroupId, 1]
  );
  await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rAdmin.lastID]);

  // 2. Club Member for onrec
  const rMember = await sqliteStore.run(
    'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
    ['member', 'member@onrec.club', memberHash, 'Club Member', onrecGroupId, 1]
  );
  await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rMember.lastID]);

  // 3. Photographer (global)
  const rPhoto = await sqliteStore.run(
    'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
    ['photographer', 'photo@lenslocker.edu', photoHash, 'Photographer', null, 1]
  );
  await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rPhoto.lastID]);

  // 4. Viewer (global)
  const rViewer = await sqliteStore.run(
    'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id, user_consent) VALUES (?, ?, ?, ?, ?, ?)',
    ['viewer', 'viewer@lenslocker.edu', viewerHash, 'Viewer', null, 0]
  );
  await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [rViewer.lastID]);

  console.log('Re-enabling foreign keys...');
  await sqliteStore.run('PRAGMA foreign_keys = ON');

  console.log('Seeding profiles complete!');
  await sqliteStore.close();
}

run().catch(console.error);
