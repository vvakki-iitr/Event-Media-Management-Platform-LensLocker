import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { Server } from 'socket.io';
import http from 'http';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Jimp from 'jimp';
import { v4 as uuidv4 } from 'uuid';
import { setupSqliteDatabase, sqliteStore } from './databaseStore.js';
import { uploadMediaToCloudOrDisk, downloadMediaFromCloudOrDisk, deleteMediaFromCloudOrDisk } from './storageWrapper.js';
import { downloadModelsIfMissing } from './modelDownloader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;
const TOKEN_SIGNING_KEY = process.env.TOKEN_SIGNING_KEY || 'lenslocker_secret_key_2026';

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Force-disable browser caching for all static assets (prevents stale service worker cache)
app.use((req, res, next) => {
  // Set aggressive no-cache headers on HTML, JS, CSS files
  if (req.path.endsWith('.html') || req.path.endsWith('.js') || req.path.endsWith('.css') || req.path === '/') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
  }
  next();
});

// Serve frontend static files (with caching disabled)
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  lastModified: false,
  maxAge: 0
}));
// Serve local uploads if fallback is used
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Configure Multer for temp file uploads
const tempDir = path.join(__dirname, 'uploads', 'temp');
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir, { recursive: true });
}
const upload = multer({ dest: tempDir });

// Authentication Middleware
function validateSessionToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ error: 'Access token missing' });

  jwt.verify(token, TOKEN_SIGNING_KEY, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
}

// Optional Auth for public endpoints that might show more data if logged in
function extractOptionalSession(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    req.user = null;
    return next();
  }

  jwt.verify(token, TOKEN_SIGNING_KEY, (err, user) => {
    if (err) req.user = null;
    else req.user = user;
    next();
  });
}

// WebSocket Connections & Client Mapping
const connectedSockets = new Map(); // profileId -> Set of sockets

io.on('connection', (socket) => {
  let userProfileId = null;

  socket.on('authenticate', (token) => {
    jwt.verify(token, TOKEN_SIGNING_KEY, (err, decoded) => {
      if (err) {
        socket.emit('auth_error', 'Invalid token');
        return;
      }
      userProfileId = decoded.id;
      if (!connectedSockets.has(userProfileId)) {
        connectedSockets.set(userProfileId, new Set());
      }
      connectedSockets.get(userProfileId).add(socket.id);
      socket.join(`profile:${userProfileId}`);
      if (decoded.group_id) {
        socket.join(`group:${decoded.group_id}`);
      }
      socket.emit('authenticated', 'Successfully joined realtime channels');
    });
  });

  socket.on('disconnect', () => {
    if (userProfileId && connectedSockets.has(userProfileId)) {
      const sockets = connectedSockets.get(userProfileId);
      sockets.delete(socket.id);
      if (sockets.size === 0) {
        connectedSockets.delete(userProfileId);
      }
    }
  });
});

// Broadcast Helper
async function sendBroadcast(recipientId, notifierId, type, attachmentId, message) {
  try {
    // Insert into db
    const res = await sqliteStore.run(
      'INSERT INTO broadcasts (profile_id, notifier_id, alert_type, attachment_id, alert_message) VALUES (?, ?, ?, ?, ?)',
      [recipientId, notifierId, type, attachmentId, message]
    );
    const notificationId = res.lastID;

    // Fetch details of notification with notifier's handle
    const notifier = await sqliteStore.get('SELECT handle, picture_url FROM profiles WHERE id = ?', [notifierId]);

    // Send realtime alert
    io.to(`profile:${recipientId}`).emit('new_broadcast', {
      id: notificationId,
      alert_type: type,
      attachment_id: attachmentId,
      alert_message: message,
      status_read: 0,
      created_at: new Date().toISOString(),
      notifier_handle: notifier ? notifier.handle : 'Someone',
      notifier_picture: notifier ? notifier.picture_url : null
    });
  } catch (err) {
    console.error('Failed to create broadcast:', err);
  }
}

// Audit Logger Helper
async function logAction(req, action, entityType = null, entityId = null, metadata = {}) {
  try {
    const actorId = req && req.user ? req.user.id : null;
    const groupId = req && req.user ? req.user.group_id : null;
    const ipAddress = req ? (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip) : null;
    const userAgent = req ? req.headers['user-agent'] : null;
    const metadataStr = JSON.stringify(metadata);

    await sqliteStore.run(
      'INSERT INTO audit_logs (actor_id, group_id, action, entity_type, entity_id, metadata, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [actorId, groupId, action, entityType, entityId ? String(entityId) : null, metadataStr, ipAddress, userAgent]
    );
  } catch (err) {
    console.error('Audit logger failed:', err);
  }
}

// // Authentication Routes
// // GET /api/groups - get list of groups for registration
app.get('/api/groups', async (req, res) => {
  try {
    const societies = await sqliteStore.all('SELECT id, name, description FROM groups');
    res.json(societies);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/auth/register
const ROLE_REGISTRATION_PASSCODE = '12345@#'; // Secret key required to register as Admin

app.post('/api/auth/register', async (req, res) => {
  const { handle, email_address, password, group_id, access_level, admin_key } = req.body;
  const trimmedHandle = typeof handle === 'string' ? handle.trim() : '';
  const trimmedEmail = typeof email_address === 'string' ? email_address.trim() : '';

  if (!trimmedHandle || !trimmedEmail || !password) {
    return res.status(400).json({ error: 'Handle, email and password are required' });
  }

  const role = access_level || 'Viewer';
  const groupId = group_id ? parseInt(group_id) : null;

  // Validate role authorization key for Admin, Photographer, and Club Member
  if (role === 'Admin' || role === 'Photographer' || role === 'Club Member') {
    if (!admin_key || admin_key !== ROLE_REGISTRATION_PASSCODE) {
      return res.status(403).json({ error: 'Invalid Access Key. Access denied.' });
    }
    // Enforce only one Admin in the entire system
    if (role === 'Admin') {
      const existingAdmin = await sqliteStore.get(
        'SELECT id FROM profiles WHERE access_level = "Admin"'
      );
      if (existingAdmin) {
        return res.status(400).json({ error: 'Only one Admin is permitted in the system. An Admin profile already exists.' });
      }
    }
  }

  try {
    const salt = bcrypt.genSaltSync(10);
    const pass_hash = bcrypt.hashSync(password, salt);

    // Check if handle or email exists
    const existing = await sqliteStore.get(
      'SELECT id FROM profiles WHERE handle = ? OR email_address = ?',
      [trimmedHandle, trimmedEmail]
    );
    if (existing) {
      return res.status(400).json({ error: 'Handle or Email already registered' });
    }

    const result = await sqliteStore.run(
      'INSERT INTO profiles (handle, email_address, pass_hash, access_level, group_id) VALUES (?, ?, ?, ?, ?)',
      [trimmedHandle, trimmedEmail, pass_hash, role, groupId]
    );

    const profileId = result.lastID;
    
    // Create default notification preferences
    await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [profileId]);
    const token = jwt.sign(
      { id: profileId, handle: trimmedHandle, access_level: role, group_id: groupId },
      TOKEN_SIGNING_KEY,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      token,
      profile: {
        id: profileId,
        handle: trimmedHandle,
        email_address: trimmedEmail,
        access_level: role,
        group_id: groupId,
        user_consent: 0
      }
    });
  } catch (err) {
    console.error('Registration failed:', err);
    res.status(500).json({ error: 'Failed to register profile' });
  }
});


// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  const { identity, password } = req.body; // identity can be handle or email
  const trimmedIdentity = typeof identity === 'string' ? identity.trim() : '';
  console.log('Login attempt for identity:', trimmedIdentity);
  if (!trimmedIdentity || !password) {
    return res.status(400).json({ error: 'Identity and password are required' });
  }

  try {
    const user = await sqliteStore.get(
      'SELECT * FROM profiles WHERE handle = ? OR email_address = ?',
      [trimmedIdentity, trimmedIdentity]
    );
    if (!user) {
      return res.status(400).json({ error: 'Invalid login credentials' });
    }

    const isMatch = bcrypt.compareSync(password, user.pass_hash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid login credentials' });
    }

    const token = jwt.sign(
      { id: user.id, handle: user.handle, access_level: user.access_level, group_id: user.group_id },
      TOKEN_SIGNING_KEY,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      profile: {
        id: user.id,
        handle: user.handle,
        email_address: user.email_address,
        access_level: user.access_level,
        group_id: user.group_id,
        picture_url: user.picture_url,
        user_consent: user.user_consent,
        face_signature: !!user.face_signature
      }
    });
  } catch (err) {
    console.error('Login failed:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// GET /api/auth/me
app.get('/api/auth/me', validateSessionToken, async (req, res) => {
  try {
    const user = await sqliteStore.get(
      'SELECT id, handle, email_address, access_level, group_id, picture_url, user_consent, face_signature FROM profiles WHERE id = ?',
      [req.user.id]
    );
    if (!user) return res.status(404).json({ error: 'Profile not found' });
    res.json({
      ...user,
      face_signature: !!user.face_signature
    });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// // Occasion & Gallery Routes
// // GET /api/occasions
app.get('/api/occasions', extractOptionalSession, async (req, res) => {
  const userGroupId = req.user ? req.user.group_id : null;
  const userAccess = req.user ? req.user.access_level : null;

  try {
    let query = `
      SELECT o.*, g.name as group_name, p.handle as creator_handle
      FROM occasions o
      JOIN groups g ON o.group_id = g.id
      JOIN profiles p ON o.creator_id = p.id
    `;
    const params = [];

    // Access control: Viewers/guests can only see public (restricted=0). Members can see their group's private events. Admins and Photographers see all.
    if (userAccess !== 'Admin' && userAccess !== 'Photographer') {
      if (userGroupId) {
        query += ' WHERE o.restricted = 0 OR o.group_id = ?';
        params.push(userGroupId);
      } else {
        query += ' WHERE o.restricted = 0';
      }
    }

    query += ' ORDER BY o.event_date DESC';
    const list = await sqliteStore.all(query, params);
    res.json(list);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch occasions' });
  }
});

// POST /api/occasions
app.post('/api/occasions', validateSessionToken, async (req, res) => {
  const { title, summary, event_date, theme_category, group_id, restricted, banner_url } = req.body;
  if (!title || !event_date || !theme_category || !group_id) {
    return res.status(400).json({ error: 'Missing required occasion details' });
  }

  // Authorization: Admin or Club Member in the specific group
  if (req.user.access_level !== 'Admin' && !(req.user.access_level === 'Club Member' && req.user.group_id === parseInt(group_id))) {
    return res.status(403).json({ error: 'Unauthorized to create occasions. Only club members and admins can create events.' });
  }

  try {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Math.floor(Math.random() * 10000);
    const result = await sqliteStore.run(
      'INSERT INTO occasions (title, custom_slug, summary, event_date, theme_category, group_id, creator_id, banner_url, restricted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [title, slug, summary, event_date, theme_category, parseInt(group_id), req.user.id, banner_url || null, restricted ? 1 : 0]
    );

    const occasion = await sqliteStore.get('SELECT * FROM occasions WHERE id = ?', [result.lastID]);
    res.status(201).json(occasion);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create occasion' });
  }
});

// GET /api/occasions/:slug
app.get('/api/occasions/:slug', extractOptionalSession, async (req, res) => {
  const { slug } = req.params;
  try {
    const occasion = await sqliteStore.get(
      'SELECT o.*, g.name as group_name FROM occasions o JOIN groups g ON o.group_id = g.id WHERE o.custom_slug = ?',
      [slug]
    );
    if (!occasion) return res.status(404).json({ error: 'Occasion not found' });

    // Access validation
    if (occasion.restricted === 1) {
      if (!req.user || (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer' && req.user.group_id !== occasion.group_id)) {
        return res.status(403).json({ error: 'This gallery is restricted to club members.' });
      }
    }

    res.json(occasion);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// DELETE /api/occasions/:id
app.delete('/api/occasions/:id', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);

  try {
    const occasion = await sqliteStore.get('SELECT creator_id FROM occasions WHERE id = ?', [id]);
    if (!occasion) return res.status(404).json({ error: 'Occasion not found' });

    if (req.user.access_level !== 'Admin' && occasion.creator_id !== req.user.id) {
      return res.status(403).json({ error: 'Only administrators or the occasion creator can delete this occasion' });
    }
    const files = await sqliteStore.all('SELECT file_location, hosting_type FROM attachments WHERE occasion_id = ?', [id]);
    
    // Delete files physically
    for (const f of files) {
      await deleteMediaFromCloudOrDisk(f.file_location, f.hosting_type);
    }

    // Delete occasion from DB (cascade deletes galleries and attachments)
    await sqliteStore.run('DELETE FROM occasions WHERE id = ?', [id]);
    res.json({ success: true, message: 'Occasion and all associated media deleted successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete occasion' });
  }
});

// GET /api/occasions/:id/galleries (Galleries in an occasion)
app.get('/api/occasions/:id/galleries', extractOptionalSession, async (req, res) => {
  const occasionId = parseInt(req.params.id);
  try {
    const occasion = await sqliteStore.get('SELECT restricted, group_id FROM occasions WHERE id = ?', [occasionId]);
    if (!occasion) return res.status(404).json({ error: 'Occasion not found' });

    if (occasion.restricted === 1) {
      if (!req.user || (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer' && req.user.group_id !== occasion.group_id)) {
        return res.status(403).json({ error: 'Access denied' });
      }
    }

    const subGalleries = await sqliteStore.all('SELECT * FROM galleries WHERE occasion_id = ?', [occasionId]);
    res.json(subGalleries);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/occasions/:id/galleries
app.post('/api/occasions/:id/galleries', validateSessionToken, async (req, res) => {
  const occasionId = parseInt(req.params.id);
  const { title, summary, restricted, banner_url } = req.body;
  if (!title) return res.status(400).json({ error: 'Gallery title is required' });

  try {
    const occasion = await sqliteStore.get('SELECT group_id FROM occasions WHERE id = ?', [occasionId]);
    if (!occasion) return res.status(404).json({ error: 'Occasion not found' });

    // Authorization check
    if (req.user.access_level !== 'Admin' && !(req.user.access_level === 'Club Member' && req.user.group_id === occasion.group_id)) {
      return res.status(403).json({ error: 'Unauthorized to create sub-galleries. Only club members and admins can create albums.' });
    }

    const result = await sqliteStore.run(
      'INSERT INTO galleries (occasion_id, title, summary, restricted, banner_url) VALUES (?, ?, ?, ?, ?)',
      [occasionId, title, summary, restricted ? 1 : 0, banner_url || null]
    );

    const gallery = await sqliteStore.get('SELECT * FROM galleries WHERE id = ?', [result.lastID]);
    res.status(201).json(gallery);
  } catch (err) {
    res.status(500).json({ error: 'Failed to create sub-gallery' });
  }
});

// // Media Attachments Routes & File Uploads
// // POST /api/attachments/upload
app.post('/api/attachments/upload', validateSessionToken, upload.single('mediaFile'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No media file provided' });

  const { occasion_id, gallery_id, keywords, file_checksum, face_embeddings, description, location } = req.body;
  if (!occasion_id) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Occasion ID is required' });
  }

  try {
    const occasionId = parseInt(occasion_id);
    const galleryId = gallery_id ? parseInt(gallery_id) : null;

    const occasion = await sqliteStore.get('SELECT group_id, restricted FROM occasions WHERE id = ?', [occasionId]);
    if (!occasion) {
      fs.unlinkSync(req.file.path);
      return res.status(404).json({ error: 'Occasion not found' });
    }

    // Role verification: Admins, Photographers, and respective Club Members
    const isAllowed = 
      req.user.access_level === 'Admin' || 
      req.user.access_level === 'Photographer' || 
      (req.user.access_level === 'Club Member' && req.user.group_id === occasion.group_id);

    if (!isAllowed) {
      fs.unlinkSync(req.file.path);
      return res.status(403).json({ error: 'Unauthorized to upload media to this occasion.' });
    }

    // Check storage quota limit
    const group = await sqliteStore.get('SELECT storage_limit FROM groups WHERE id = ?', [occasion.group_id]);
    const storageUsed = await sqliteStore.get(`
      SELECT SUM(a.byte_size) as total FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      WHERE o.group_id = ?
    `, [occasion.group_id]);

    const limit = group ? group.storage_limit : 5368709120; // 5GB default
    const used = storageUsed.total || 0;
    if (used + req.file.size > limit) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: `Storage quota limit exceeded for this club. Limit is ${(limit / (1024 * 1024)).toFixed(2)} MB.` });
    }

    // Determine type (image or video)
    const mimeCategory = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    const ext = path.extname(req.file.originalname);
    const customFilename = `${uuidv4()}${ext}`;

    // Upload to local / cloud storage
    const storageInfo = await uploadMediaToCloudOrDisk(req.file.path, customFilename);

    // Save attachment record in db
    const customTitle = req.body.custom_title || req.file.originalname;
    const keywordArray = keywords ? (Array.isArray(keywords) ? keywords : JSON.parse(keywords)) : [];
    const desc = description || '';
    const loc = location || '';

    const dbResult = await sqliteStore.run(
      'INSERT INTO attachments (gallery_id, occasion_id, uploader_id, file_location, byte_size, hosting_type, mime_category, original_filename, custom_title, restricted, keywords, file_checksum, description, location) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        galleryId,
        occasionId,
        req.user.id,
        storageInfo.file_location,
        req.file.size,
        storageInfo.hosting_type,
        mimeCategory,
        req.file.originalname,
        customTitle,
        occasion.restricted,
        JSON.stringify(keywordArray),
        file_checksum || uuidv4(),
        desc,
        loc
      ]
    );

    const attachmentId = dbResult.lastID;

    // Face detection embeddings store
    if (face_embeddings && mimeCategory === 'image') {
      const parsedEmbeddings = JSON.parse(face_embeddings); // Array of Float32 array descriptors
      for (const desc of parsedEmbeddings) {
        await sqliteStore.run(
          'INSERT INTO facial_anchors (attachment_id, embedding) VALUES (?, ?)',
          [attachmentId, JSON.stringify(desc)]
        );
      }

      // Check matched profiles (facial discovery notification)
      // We will perform matches in background thread or async here
      // For each user profile that has user_consent=1 and face_signature set, compute Euclidean distance
      const consentingProfiles = await sqliteStore.all('SELECT id, handle, face_signature FROM profiles WHERE user_consent = 1 AND face_signature IS NOT NULL');
      for (const p of consentingProfiles) {
        try {
          const userEmb = JSON.parse(p.face_signature);
          for (const desc of parsedEmbeddings) {
            // Euclidean distance
            let sum = 0;
            for (let i = 0; i < 128; i++) {
              const diff = userEmb[i] - desc[i];
              sum += diff * diff;
            }
            const dist = Math.sqrt(sum);
            if (dist < 0.6) {
              // Create dynamic tag inside tagged_profiles
              await sqliteStore.run(
                'INSERT OR IGNORE INTO tagged_profiles (attachment_id, profile_id) VALUES (?, ?)',
                [attachmentId, p.id]
              );
              // Notify user
              await sendBroadcast(
                p.id,
                req.user.id,
                'tag',
                attachmentId,
                `You were identified in a new photo uploaded in the occasion.`
              );
              break; // Found matching face for this profile in the image, avoid duplicated tag alerts
            }
          }
        } catch (err) {
          console.error(`Failed face check for user ${p.handle}:`, err);
        }
      }
    }

    const savedRecord = await sqliteStore.get('SELECT * FROM attachments WHERE id = ?', [attachmentId]);
    res.status(201).json(savedRecord);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to upload attachment' });
  }
});

// GET /api/occasions/:id/attachments (Fetch list of media files in an occasion)
app.get('/api/occasions/:id/attachments', extractOptionalSession, async (req, res) => {
  const occasionId = parseInt(req.params.id);
  const galleryId = req.query.gallery_id ? parseInt(req.query.gallery_id) : null;
  const keywordFilter = req.query.keyword || '';
  const searchFilter = req.query.search || '';
  
  try {
    const occasion = await sqliteStore.get('SELECT restricted, group_id FROM occasions WHERE id = ?', [occasionId]);
    if (!occasion) return res.status(404).json({ error: 'Occasion not found' });

    if (occasion.restricted === 1) {
      if (!req.user || (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer' && req.user.group_id !== occasion.group_id)) {
        return res.status(403).json({ error: 'Access denied to private occasion media.' });
      }
    }

    let query = `
      SELECT a.*, p.handle as uploader_handle, o.group_id as occasion_group_id,
             (SELECT COUNT(*) FROM reactions r WHERE r.attachment_id = a.id) as reaction_count,
             (SELECT COUNT(*) FROM feedbacks f WHERE f.attachment_id = a.id) as feedback_count
    `;

    if (req.user) {
      query += `,
             EXISTS(SELECT 1 FROM reactions WHERE attachment_id = a.id AND profile_id = ${req.user.id}) as has_reacted,
             EXISTS(SELECT 1 FROM bookmarks WHERE attachment_id = a.id AND profile_id = ${req.user.id}) as has_bookmarked
      `;
    } else {
      query += `, 0 as has_reacted, 0 as has_bookmarked`;
    }

    query += ` FROM attachments a JOIN profiles p ON a.uploader_id = p.id JOIN occasions o ON a.occasion_id = o.id WHERE a.occasion_id = ?`;
    const params = [occasionId];

    if (galleryId) {
      query += ` AND a.gallery_id = ?`;
      params.push(galleryId);
    }

    const items = await sqliteStore.all(query, params);

    // Apply filtering client-side/JS-side for robustness
    let filteredItems = items;
    if (keywordFilter) {
      filteredItems = filteredItems.filter(item => {
        try {
          const kw = JSON.parse(item.keywords || '[]');
          return kw.includes(keywordFilter);
        } catch {
          return false;
        }
      });
    }

    if (searchFilter) {
      const lower = searchFilter.toLowerCase();
      filteredItems = filteredItems.filter(item => {
        return item.original_filename.toLowerCase().includes(lower) || 
               (item.uploader_handle && item.uploader_handle.toLowerCase().includes(lower));
      });
    }

    res.json(filteredItems);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch media' });
  }
});

// GET /api/attachments/:id
app.get('/api/attachments/:id', extractOptionalSession, async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    let query = `
      SELECT a.*, o.restricted as occasion_restricted, o.group_id as occasion_group_id, p.handle as uploader_handle,
             (SELECT COUNT(*) FROM reactions r WHERE r.attachment_id = a.id) as reaction_count,
             (SELECT COUNT(*) FROM feedbacks f WHERE f.attachment_id = a.id) as feedback_count
    `;

    if (req.user) {
      query += `,
             EXISTS(SELECT 1 FROM reactions WHERE attachment_id = a.id AND profile_id = ${req.user.id}) as has_reacted,
             EXISTS(SELECT 1 FROM bookmarks WHERE attachment_id = a.id AND profile_id = ${req.user.id}) as has_bookmarked
      `;
    } else {
      query += `, 0 as has_reacted, 0 as has_bookmarked`;
    }

    query += `
      FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE a.id = ?
    `;

    const attachment = await sqliteStore.get(query, [id]);
    if (!attachment) return res.status(404).json({ error: 'Attachment not found' });

    if (attachment.occasion_restricted === 1) {
      if (!req.user || (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer' && req.user.group_id !== attachment.occasion_group_id)) {
        return res.status(403).json({ error: 'Access denied' });
      }
    }

    res.json(attachment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// DELETE /api/attachments/:id
app.delete('/api/attachments/:id', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const fileRecord = await sqliteStore.get(`
      SELECT a.*, o.group_id as occasion_group_id
      FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      WHERE a.id = ?
    `, [id]);

    if (!fileRecord) return res.status(404).json({ error: 'File not found' });

    // Validate ownership/role: Admin, Photographer uploader, or Respective Club Member
    const isUploader = fileRecord.uploader_id === req.user.id;
    const isRespectiveClubMember = req.user.access_level === 'Club Member' && req.user.group_id === fileRecord.occasion_group_id;
    const isAdmin = req.user.access_level === 'Admin';

    if (!isAdmin && !isUploader && !isRespectiveClubMember) {
      return res.status(403).json({ error: 'Unauthorized to delete this media. Only the uploader, admins, or club members of the respective club can delete it.' });
    }

    // Delete file from disk/S3
    await deleteMediaFromCloudOrDisk(fileRecord.file_location, fileRecord.hosting_type);

    // Remove DB references
    await sqliteStore.run('DELETE FROM attachments WHERE id = ?', [id]);
    res.json({ success: true, message: 'Attachment successfully removed' });
  } catch (err) {
    res.status(500).json({ error: 'Database deletion error' });
  }
});

// PUT /api/attachments/:id (Edit title, description, location, and keywords)
app.put('/api/attachments/:id', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);
  const { custom_title, keywords, description, location } = req.body;

  try {
    const fileRecord = await sqliteStore.get(`
      SELECT a.*, o.group_id as occasion_group_id
      FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      WHERE a.id = ?
    `, [id]);

    if (!fileRecord) return res.status(404).json({ error: 'Media attachment not found' });

    // Validate ownership/role: Admin, Photographer uploader, or Respective Club Member
    const isUploader = fileRecord.uploader_id === req.user.id;
    const isRespectiveClubMember = req.user.access_level === 'Club Member' && req.user.group_id === fileRecord.occasion_group_id;
    const isAdmin = req.user.access_level === 'Admin';

    if (!isAdmin && !isUploader && !isRespectiveClubMember) {
      return res.status(403).json({ error: 'Unauthorized to edit this media. Only the uploader, admins, or club members of the respective club can edit it.' });
    }

    const title = custom_title !== undefined ? custom_title : fileRecord.custom_title;
    const keywordArray = keywords !== undefined ? (Array.isArray(keywords) ? keywords : JSON.parse(keywords)) : JSON.parse(fileRecord.keywords || '[]');
    const desc = description !== undefined ? description : fileRecord.description;
    const loc = location !== undefined ? location : fileRecord.location;

    await sqliteStore.run(
      'UPDATE attachments SET custom_title = ?, keywords = ?, description = ?, location = ? WHERE id = ?',
      [title, JSON.stringify(keywordArray), desc, loc, id]
    );

    const updated = await sqliteStore.get('SELECT * FROM attachments WHERE id = ?', [id]);
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to edit media metadata' });
  }
});

// // Social Features Routes (Reactions, Feedbacks, Bookmarks)
// // POST /api/attachments/:id/react
app.post('/api/attachments/:id/react', validateSessionToken, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  const profileId = req.user.id;

  try {
    const fileRecord = await sqliteStore.get('SELECT uploader_id, title FROM attachments a JOIN occasions o ON a.occasion_id = o.id WHERE a.id = ?', [attachmentId]);
    if (!fileRecord) return res.status(404).json({ error: 'Media attachment not found' });

    const reacted = await sqliteStore.get('SELECT id FROM reactions WHERE profile_id = ? AND attachment_id = ?', [profileId, attachmentId]);

    if (reacted) {
      // Unlike
      await sqliteStore.run('DELETE FROM reactions WHERE profile_id = ? AND attachment_id = ?', [profileId, attachmentId]);
      res.json({ reacted: false });
    } else {
      // Like
      await sqliteStore.run('INSERT INTO reactions (profile_id, attachment_id) VALUES (?, ?)', [profileId, attachmentId]);
      
      // Notify uploader if not liking own photo
      if (fileRecord.uploader_id !== profileId) {
        await sendBroadcast(
          fileRecord.uploader_id,
          profileId,
          'like',
          attachmentId,
          `${req.user.handle} liked your photo in "${fileRecord.title}".`
        );
      }
      res.json({ reacted: true });
    }
  } catch (err) {
    res.status(500).json({ error: 'Failed to toggle reaction' });
  }
});

// GET /api/attachments/:id/feedbacks (Comments list)
app.get('/api/attachments/:id/feedbacks', extractOptionalSession, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  try {
    const list = await sqliteStore.all(
      'SELECT f.*, p.handle as profile_handle, p.picture_url as profile_picture FROM feedbacks f JOIN profiles p ON f.profile_id = p.id WHERE f.attachment_id = ? ORDER BY f.created_at ASC',
      [attachmentId]
    );
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// POST /api/attachments/:id/feedbacks (Add Comment)
app.post('/api/attachments/:id/feedbacks', validateSessionToken, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  const { content_text } = req.body;
  if (!content_text || content_text.trim() === '') {
    return res.status(400).json({ error: 'Comment text cannot be empty' });
  }

  try {
    const fileRecord = await sqliteStore.get('SELECT uploader_id, title FROM attachments a JOIN occasions o ON a.occasion_id = o.id WHERE a.id = ?', [attachmentId]);
    if (!fileRecord) return res.status(404).json({ error: 'Media attachment not found' });

    const result = await sqliteStore.run(
      'INSERT INTO feedbacks (profile_id, attachment_id, content_text) VALUES (?, ?, ?)',
      [req.user.id, attachmentId, content_text]
    );

    const comment = await sqliteStore.get(
      'SELECT f.*, p.handle as profile_handle, p.picture_url as profile_picture FROM feedbacks f JOIN profiles p ON f.profile_id = p.id WHERE f.id = ?',
      [result.lastID]
    );

    // Notify uploader if not commenting on own photo
    if (fileRecord.uploader_id !== req.user.id) {
      await sendBroadcast(
        fileRecord.uploader_id,
        req.user.id,
        'comment',
        attachmentId,
        `${req.user.handle} commented: "${content_text.substring(0, 30)}..." on your photo.`
      );
    }

    res.status(201).json(comment);
  } catch (err) {
    res.status(500).json({ error: 'Failed to add comment' });
  }
});

// DELETE /api/feedbacks/:id
app.delete('/api/feedbacks/:id', validateSessionToken, async (req, res) => {
  const commentId = parseInt(req.params.id);
  try {
    const comment = await sqliteStore.get('SELECT * FROM feedbacks WHERE id = ?', [commentId]);
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    // Validate ownership
    if (req.user.access_level !== 'Admin' && comment.profile_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to delete this comment' });
    }

    await sqliteStore.run('DELETE FROM feedbacks WHERE id = ?', [commentId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// PUT /api/feedbacks/:id (Edit Comment)
app.put('/api/feedbacks/:id', validateSessionToken, async (req, res) => {
  const commentId = parseInt(req.params.id);
  const { content_text } = req.body;
  if (!content_text) return res.status(400).json({ error: 'Comment content required' });
  try {
    const comment = await sqliteStore.get('SELECT * FROM feedbacks WHERE id = ?', [commentId]);
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    if (comment.profile_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to edit this comment' });
    }

    await sqliteStore.run('UPDATE feedbacks SET content_text = ? WHERE id = ?', [content_text, commentId]);
    res.json({ success: true, commentId, content_text });
  } catch (err) {
    res.status(500).json({ error: 'Database update error' });
  }
});

// POST /api/attachments/:id/bookmark
app.post('/api/attachments/:id/bookmark', validateSessionToken, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  const profileId = req.user.id;

  try {
    const fileRecord = await sqliteStore.get('SELECT id FROM attachments WHERE id = ?', [attachmentId]);
    if (!fileRecord) return res.status(404).json({ error: 'Media not found' });

    const bookmarked = await sqliteStore.get('SELECT id FROM bookmarks WHERE profile_id = ? AND attachment_id = ?', [profileId, attachmentId]);

    if (bookmarked) {
      await sqliteStore.run('DELETE FROM bookmarks WHERE profile_id = ? AND attachment_id = ?', [profileId, attachmentId]);
      res.json({ bookmarked: false });
    } else {
      await sqliteStore.run('INSERT INTO bookmarks (profile_id, attachment_id) VALUES (?, ?)', [profileId, attachmentId]);
      res.json({ bookmarked: true });
    }
  } catch (err) {
    res.status(500).json({ error: 'Database toggle error' });
  }
});

// GET /api/bookmarks
app.get('/api/bookmarks', validateSessionToken, async (req, res) => {
  try {
    const list = await sqliteStore.all(`
      SELECT a.*, p.handle as uploader_handle
      FROM bookmarks b
      JOIN attachments a ON b.attachment_id = a.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE b.profile_id = ?
      ORDER BY b.id DESC
    `, [req.user.id]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// GET /api/likes (Get liked attachments for the current user)
app.get('/api/likes', validateSessionToken, async (req, res) => {
  try {
    const list = await sqliteStore.all(`
      SELECT a.*, p.handle as uploader_handle
      FROM reactions r
      JOIN attachments a ON r.attachment_id = a.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE r.profile_id = ?
      ORDER BY r.id DESC
    `, [req.user.id]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// POST /api/attachments/:id/tag-profile
app.post('/api/attachments/:id/tag-profile', validateSessionToken, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  const { target_profile_id } = req.body;
  if (!target_profile_id) return res.status(400).json({ error: 'Target profile ID is required' });

  try {
    await sqliteStore.run(
      'INSERT OR IGNORE INTO tagged_profiles (attachment_id, profile_id) VALUES (?, ?)',
      [attachmentId, parseInt(target_profile_id)]
    );

    // Notify user
    await sendBroadcast(
      parseInt(target_profile_id),
      req.user.id,
      'tag',
      attachmentId,
      `${req.user.handle} tagged you in a photo.`
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to tag user' });
  }
});

// GET /api/attachments/:id/tags (Get tagged users in a media file)
app.get('/api/attachments/:id/tags', extractOptionalSession, async (req, res) => {
  const attachmentId = parseInt(req.params.id);
  try {
    const list = await sqliteStore.all(`
      SELECT p.id, p.handle, p.picture_url
      FROM tagged_profiles tp
      JOIN profiles p ON tp.profile_id = p.id
      WHERE tp.attachment_id = ?
    `, [attachmentId]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// // AI Facial Discovery & Selfie Enrollment Routes
// // POST /api/profile/selfie (Selfie face embedding enrollment)
app.post('/api/profile/selfie', validateSessionToken, async (req, res) => {
  const { face_signature, user_consent } = req.body;
  if (!face_signature) return res.status(400).json({ error: 'Face signature is required.' });

  try {
    // Save signature and consent status
    await sqliteStore.run(
      'UPDATE profiles SET face_signature = ?, user_consent = ? WHERE id = ?',
      [JSON.stringify(face_signature), user_consent ? 1 : 0, req.user.id]
    );

    res.json({ success: true, message: 'Face signature successfully enrolled' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to register face signature' });
  }
});

// POST /api/profile/change-password
app.post('/api/profile/change-password', validateSessionToken, async (req, res) => {
  const { old_password, new_password } = req.body;
  if (!old_password || !new_password) {
    return res.status(400).json({ error: 'Old and new passwords are required' });
  }

  try {
    const user = await sqliteStore.get('SELECT pass_hash FROM profiles WHERE id = ?', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'Profile not found' });

    const isMatch = bcrypt.compareSync(old_password, user.pass_hash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Incorrect old password' });
    }

    const salt = bcrypt.genSaltSync(10);
    const pass_hash = bcrypt.hashSync(new_password, salt);

    await sqliteStore.run('UPDATE profiles SET pass_hash = ? WHERE id = ?', [pass_hash, req.user.id]);
    res.json({ success: true, message: 'Password changed successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database update failed' });
  }
});

// GET /api/profile/discover (Discover matched photos for the user)
app.get('/api/profile/discover', validateSessionToken, async (req, res) => {
  try {
    const profile = await sqliteStore.get('SELECT face_signature, user_consent, group_id, access_level FROM profiles WHERE id = ?', [req.user.id]);
    if (!profile || !profile.face_signature || profile.user_consent === 0) {
      return res.json([]); // Return empty list if no face signature or no consent
    }

    const userEmb = JSON.parse(profile.face_signature);

    // Get all facial anchors with corresponding media details
    const anchors = await sqliteStore.all(`
      SELECT fa.*, a.file_location, a.hosting_type, a.original_filename, a.byte_size, a.mime_category, a.keywords, a.occasion_id, a.uploader_id, o.restricted, o.group_id as occasion_group_id, o.title as occasion_title, p.handle as uploader_handle
      FROM facial_anchors fa
      JOIN attachments a ON fa.attachment_id = a.id
      JOIN occasions o ON a.occasion_id = o.id
      JOIN profiles p ON a.uploader_id = p.id
    `);

    const matches = [];
    const seenMediaIds = new Set();

    for (const a of anchors) {
      if (seenMediaIds.has(a.attachment_id)) continue;

      // Access control check
      if (a.restricted === 1) {
        if (profile.access_level !== 'Admin' && profile.group_id !== a.occasion_group_id) {
          continue; // Skip private photo if not authorized
        }
      }

      const fileEmb = JSON.parse(a.embedding);

      // Euclidean distance
      let sum = 0;
      for (let i = 0; i < 128; i++) {
        const diff = userEmb[i] - fileEmb[i];
        sum += diff * diff;
      }
      const dist = Math.sqrt(sum);

      if (dist < 0.6) { // Similarity threshold
        seenMediaIds.add(a.attachment_id);
        matches.push({
          id: a.attachment_id,
          file_location: a.file_location,
          hosting_type: a.hosting_type,
          original_filename: a.original_filename,
          byte_size: a.byte_size,
          mime_category: a.mime_category,
          keywords: a.keywords,
          occasion_id: a.occasion_id,
          occasion_title: a.occasion_title,
          uploader_id: a.uploader_id,
          uploader_handle: a.uploader_handle,
          distance: dist
        });
      }
    }

    res.json(matches);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error discovering faces' });
  }
});

// // Realtime Broadcasts Route
// // GET /api/broadcasts
app.get('/api/broadcasts', validateSessionToken, async (req, res) => {
  try {
    const list = await sqliteStore.all(`
      SELECT b.*, p.handle as notifier_handle, p.picture_url as notifier_picture
      FROM broadcasts b
      JOIN profiles p ON b.notifier_id = p.id
      WHERE b.profile_id = ?
      ORDER BY b.created_at DESC
      LIMIT 50
    `, [req.user.id]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// POST /api/broadcasts/mark-read
app.post('/api/broadcasts/mark-read', validateSessionToken, async (req, res) => {
  try {
    await sqliteStore.run('UPDATE broadcasts SET status_read = 1 WHERE profile_id = ?', [req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database update error' });
  }
});

// // Watermarked Image Download Route (Jimp)
// // GET /api/attachments/:id/download
app.get('/api/attachments/:id/download', extractOptionalSession, async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const fileRecord = await sqliteStore.get(
      'SELECT a.*, o.title as occasion_title, o.restricted, o.group_id as occasion_group_id, g.name as group_name FROM attachments a JOIN occasions o ON a.occasion_id = o.id JOIN groups g ON o.group_id = g.id WHERE a.id = ?',
      [id]
    );

    if (!fileRecord) return res.status(404).json({ error: 'Media attachment not found' });

    // Validate access
    if (fileRecord.restricted === 1) {
      if (!req.user || (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer' && req.user.group_id !== fileRecord.occasion_group_id)) {
        return res.status(403).json({ error: 'Unauthorized download' });
      }
    }

    const fileBufferOrPath = await downloadMediaFromCloudOrDisk(fileRecord.file_location, fileRecord.hosting_type);

    // If it's a video, serve it raw (watermarking only supports images)
    if (fileRecord.mime_category === 'video') {
      res.setHeader('Content-Disposition', `attachment; filename="${fileRecord.original_filename}"`);
      res.setHeader('Content-Type', 'video/mp4');
      if (typeof fileBufferOrPath === 'string') {
        return res.sendFile(fileBufferOrPath);
      } else {
        return res.send(fileBufferOrPath);
      }
    }

    // Watermark dynamic text
    const groupName = fileRecord.group_name;
    const occasionTitle = fileRecord.occasion_title;
    const accessLevel = req.user ? req.user.access_level : 'Viewer';
    const watermarkText = `LensLocker | ${groupName} | ${occasionTitle} | ${accessLevel}`;

    // Read image with Jimp
    const image = await Jimp.read(fileBufferOrPath);
    
    // Scale down image size if it's too large to save memory / bandwidth
    if (image.getWidth() > 2048) {
      image.resize(2048, Jimp.AUTO);
    }

    // Load standard Jimp font (using small white font)
    const font = await Jimp.loadFont(Jimp.FONT_SANS_16_WHITE);

    // Calculate position (bottom-right with offset)
    const textWidth = Jimp.measureText(font, watermarkText);
    const textHeight = Jimp.measureTextHeight(font, watermarkText, textWidth);
    const x = image.getWidth() - textWidth - 20;
    const y = image.getHeight() - textHeight - 20;

    // Draw background rectangle for readability
    const bgPadding = 6;
    const bgWidth = textWidth + bgPadding * 2;
    const bgHeight = textHeight + bgPadding * 2;
    
    const overlay = new Jimp(bgWidth, bgHeight, '#000000aa'); // semi-transparent black
    image.composite(overlay, x - bgPadding, y - bgPadding, {
      mode: Jimp.BLEND_SOURCE_OVER,
      opacitySource: 0.6
    });

    // Write text
    image.print(font, x, y, watermarkText);

    // Get buffer and send
    const watermarkedBuffer = await image.getBufferAsync(Jimp.MIME_JPEG);
    
    res.setHeader('Content-Disposition', `attachment; filename="lenslocker_${fileRecord.original_filename}"`);
    res.setHeader('Content-Type', 'image/jpeg');
    res.send(watermarkedBuffer);

  } catch (err) {
    console.error('Watermarking failed:', err);
    res.status(500).json({ error: 'Watermarking/Download failed' });
  }
});

// // Admin & Analytics Dashboard Routes
// // GET /api/admin/analytics
app.get('/api/admin/analytics', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  try {
    const totalProfiles = await sqliteStore.get('SELECT COUNT(*) as count FROM profiles');
    const totalOccasions = await sqliteStore.get('SELECT COUNT(*) as count FROM occasions');
    const totalAttachments = await sqliteStore.get('SELECT COUNT(*) as count FROM attachments');
    const totalReactions = await sqliteStore.get('SELECT COUNT(*) as count FROM reactions');

    const groupStats = await sqliteStore.all(`
      SELECT g.id, g.name, COUNT(a.id) as media_count, SUM(a.byte_size) as storage_used
      FROM groups g
      LEFT JOIN occasions o ON o.group_id = g.id
      LEFT JOIN attachments a ON a.occasion_id = o.id
      GROUP BY g.id
    `);

    res.json({
      summary: {
        profiles: totalProfiles.count,
        occasions: totalOccasions.count,
        attachments: totalAttachments.count,
        reactions: totalReactions.count
      },
      group_stats: groupStats
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// // Global Search & Autocomplete
// // GET /api/search
app.get('/api/search', extractOptionalSession, async (req, res) => {
  const { q, type, category } = req.query;
  const userGroupId = req.user ? req.user.group_id : null;
  const userAccess = req.user ? req.user.access_level : null;

  try {
    const queryTerm = `%${q || ''}%`;
    const results = { occasions: [], attachments: [], groups: [] };

    // Search Occasions
    let occQuery = `
      SELECT o.*, g.name as group_name FROM occasions o 
      JOIN groups g ON o.group_id = g.id
      WHERE (o.title LIKE ? OR o.summary LIKE ?)
    `;
    const occParams = [queryTerm, queryTerm];

    if (userAccess !== 'Admin') {
      if (userGroupId) {
        occQuery += ' AND (o.restricted = 0 OR o.group_id = ?)';
        occParams.push(userGroupId);
      } else {
        occQuery += ' AND o.restricted = 0';
      }
    }
    if (category) {
      occQuery += ' AND o.theme_category = ?';
      occParams.push(category);
    }
    occQuery += ' ORDER BY o.event_date DESC';
    results.occasions = await sqliteStore.all(occQuery, occParams);

    // Search Attachments (by tags/keywords, title, event name, date, or username)
    let attQuery = `
      SELECT a.*, o.title as occasion_title, o.group_id as occasion_group_id, p.handle as uploader_handle
      FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE (a.original_filename LIKE ? OR a.keywords LIKE ? OR a.custom_title LIKE ? OR o.title LIKE ? OR p.handle LIKE ? OR a.created_at LIKE ?)
    `;
    const attParams = [queryTerm, queryTerm, queryTerm, queryTerm, queryTerm, queryTerm];
    if (userAccess !== 'Admin') {
      if (userGroupId) {
        attQuery += ' AND (o.restricted = 0 OR o.group_id = ?)';
        attParams.push(userGroupId);
      } else {
        attQuery += ' AND o.restricted = 0';
      }
    }
    results.attachments = await sqliteStore.all(attQuery, attParams);

    // Search Groups (Clubs)
    if (!type || type === 'groups') {
      results.groups = await sqliteStore.all(
        'SELECT id, name, description, logo_url FROM groups WHERE name LIKE ? OR description LIKE ?',
        [queryTerm, queryTerm]
      );
    }

    res.json(results);
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Failed to search' });
  }
});

// GET /api/search/suggest
app.get('/api/search/suggest', extractOptionalSession, async (req, res) => {
  const { q } = req.query;
  if (!q) return res.json([]);
  try {
    const queryTerm = `%${q}%`;
    const suggestions = [];

    // Occasion titles
    const occasions = await sqliteStore.all('SELECT title FROM occasions WHERE title LIKE ? LIMIT 5', [queryTerm]);
    occasions.forEach(o => suggestions.push({ type: 'occasion', text: o.title }));

    // Keywords/Tags in attachments
    const attachments = await sqliteStore.all('SELECT keywords FROM attachments WHERE keywords LIKE ? LIMIT 10', [queryTerm]);
    const tags = new Set();
    attachments.forEach(a => {
      try {
        const kws = JSON.parse(a.keywords || '[]');
        kws.forEach(k => {
          if (k.toLowerCase().includes(q.toLowerCase())) tags.add(k);
        });
      } catch (e) {}
    });
    Array.from(tags).slice(0, 5).forEach(t => suggestions.push({ type: 'tag', text: t }));

    res.json(suggestions);
  } catch (err) {
    res.status(500).json({ error: 'Suggestions failed' });
  }
});

// // Moderation Queue APIs
// // GET /api/admin/moderation-queue
app.get('/api/admin/moderation-queue', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  try {
    const list = await sqliteStore.all(`
      SELECT mq.*, a.file_location, a.original_filename, a.byte_size, p.handle as uploader_handle
      FROM moderation_queue mq
      JOIN attachments a ON mq.attachment_id = a.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE mq.status = 'pending'
      ORDER BY mq.created_at DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch moderation queue' });
  }
});

// POST /api/admin/moderation-queue/:id/approve
app.post('/api/admin/moderation-queue/:id/approve', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const id = parseInt(req.params.id);
  try {
    // Get attachment id first
    const mqItem = await sqliteStore.get('SELECT attachment_id FROM moderation_queue WHERE id = ?', [id]);
    if (!mqItem) return res.status(404).json({ error: 'Moderation item not found' });

    await sqliteStore.run(
      'UPDATE moderation_queue SET status = "approved", reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?',
      [req.user.id, id]
    );
    await sqliteStore.run('UPDATE attachments SET restricted = 0 WHERE id = ?', [mqItem.attachment_id]);
    await logAction(req, 'approve_media', 'attachment', mqItem.attachment_id, { moderation_id: id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database update error' });
  }
});

// POST /api/admin/moderation-queue/:id/remove
app.post('/api/admin/moderation-queue/:id/remove', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const id = parseInt(req.params.id);
  try {
    const mqItem = await sqliteStore.get('SELECT attachment_id FROM moderation_queue WHERE id = ?', [id]);
    if (!mqItem) return res.status(404).json({ error: 'Moderation item not found' });

    const fileRecord = await sqliteStore.get('SELECT file_location, hosting_type FROM attachments WHERE id = ?', [mqItem.attachment_id]);
    if (fileRecord) {
      await deleteMediaFromCloudOrDisk(fileRecord.file_location, fileRecord.hosting_type);
    }
    await sqliteStore.run('DELETE FROM attachments WHERE id = ?', [mqItem.attachment_id]);
    await sqliteStore.run('UPDATE moderation_queue SET status = "removed", reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?', [req.user.id, id]);
    
    await logAction(req, 'reject_and_delete_media', 'attachment', mqItem.attachment_id, { moderation_id: id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove media' });
  }
});

// POST /api/media/:id/report
app.post('/api/media/:id/report', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);
  const { reason } = req.body;
  try {
    const exists = await sqliteStore.get('SELECT id FROM attachments WHERE id = ?', [id]);
    if (!exists) return res.status(404).json({ error: 'Media not found' });

    await sqliteStore.run(
      'INSERT INTO moderation_queue (attachment_id, flag_reason, source, reporter_id) VALUES (?, ?, ?, ?)',
      [id, reason || 'User Report', 'user_report', req.user.id]
    );
    res.json({ success: true });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.json({ success: true, message: 'Already reported' });
    }
    res.status(500).json({ error: 'Failed to submit report' });
  }
});

// // Member Management & Invitations
// // GET /api/admin/members
app.get('/api/admin/members', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin' && req.user.access_level !== 'Photographer') {
    return res.status(403).json({ error: 'Unauthorized admin/photographer access' });
  }
  const groupId = req.user.group_id;
  try {
    let members;
    if (req.user.access_level === 'Admin') {
      // Admin can see ALL registered profiles across the entire system
      members = await sqliteStore.all(`
        SELECT p.id, p.handle, p.email_address, p.access_level, p.group_id, p.picture_url, g.name as group_name
        FROM profiles p
        LEFT JOIN groups g ON p.group_id = g.id
      `);
    } else {
      // Photographers only see members of their own group
      if (!groupId) return res.status(403).json({ error: 'Unauthorized club access' });
      members = await sqliteStore.all(`
        SELECT p.id, p.handle, p.email_address, p.access_level, p.group_id, p.picture_url, g.name as group_name
        FROM profiles p
        LEFT JOIN groups g ON p.group_id = g.id
        WHERE p.group_id = ?
      `, [groupId]);
    }
    const invites = groupId
      ? await sqliteStore.all('SELECT * FROM pending_invitations WHERE group_id = ? AND status = "pending"', [groupId])
      : [];
    res.json({ members, invites });
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// POST /api/admin/invitations
app.post('/api/admin/invitations', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const { email_address, role } = req.body;
  const groupId = req.user.group_id;
  if (!email_address || !role || !groupId) {
    return res.status(400).json({ error: 'Missing invitation parameters' });
  }
  try {
    const inviteToken = uuidv4();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 days

    await sqliteStore.run(
      'INSERT INTO pending_invitations (group_id, email_address, role, invite_token, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      [groupId, email_address, role, inviteToken, req.user.id, expiresAt]
    );

    await logAction(req, 'create_invitation', 'pending_invitations', null, { email_address, role });
    res.status(201).json({ success: true, invite_token: inviteToken });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create invitation' });
  }
});

// PUT /api/admin/members/:id/role
app.put('/api/admin/members/:id/role', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const memberId = parseInt(req.params.id);
  const { role } = req.body;
  const groupId = req.user.group_id; // Admin's own group

  try {
    const member = await sqliteStore.get('SELECT group_id, handle FROM profiles WHERE id = ?', [memberId]);
    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    // Set group association: club roles join the admin's club; Viewers have no club
    const targetGroupId = (role === 'Viewer') ? null : groupId;

    // Enforce only one Admin in the entire system
    if (role === 'Admin') {
      const existingAdmin = await sqliteStore.get(
        'SELECT id FROM profiles WHERE access_level = "Admin" AND id != ?',
        [memberId]
      );
      if (existingAdmin) {
        return res.status(400).json({ error: 'Only one Admin is permitted in the system. Please demote the existing Admin before promoting another user.' });
      }
    }

    await sqliteStore.run('UPDATE profiles SET access_level = ?, group_id = ? WHERE id = ?', [role, targetGroupId, memberId]);
    await logAction(req, 'update_member_role', 'profile', memberId, { handle: member.handle, new_role: role, new_group: targetGroupId });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database update error' });
  }
});

// DELETE /api/admin/members/:id
app.delete('/api/admin/members/:id', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const memberId = parseInt(req.params.id);
  const adminId = req.user.id;

  try {
    const member = await sqliteStore.get('SELECT group_id, handle FROM profiles WHERE id = ?', [memberId]);
    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    if (memberId === adminId) {
      return res.status(400).json({ error: 'You cannot delete your own admin account.' });
    }

    // Option B: Keep the photos/events but transfer their ownership to the deleting Admin
    await sqliteStore.run('UPDATE occasions SET creator_id = ? WHERE creator_id = ?', [adminId, memberId]);
    await sqliteStore.run('UPDATE attachments SET uploader_id = ? WHERE uploader_id = ?', [adminId, memberId]);

    // Explicitly delete notification preferences and profile (others cascade)
    await sqliteStore.run('DELETE FROM notification_preferences WHERE profile_id = ?', [memberId]);
    await sqliteStore.run('DELETE FROM profiles WHERE id = ?', [memberId]);

    await logAction(req, 'delete_member_completely', 'profile', memberId, { handle: member.handle, transferredToAdminId: adminId });
    res.json({ success: true, message: 'Member profile deleted and media ownership transferred to Admin.' });
  } catch (err) {
    console.error('Failed to delete user profile:', err);
    res.status(500).json({ error: 'Database deletion error' });
  }
});

// // Club Settings & Categories
// // GET /api/clubs/:id/settings
app.get('/api/clubs/:id/settings', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);
  if (req.user.access_level !== 'Admin' || req.user.group_id !== id) {
    return res.status(403).json({ error: 'Unauthorized settings access' });
  }
  try {
    const group = await sqliteStore.get('SELECT id, name, description, logo_url, storage_limit FROM groups WHERE id = ?', [id]);
    if (!group) return res.status(404).json({ error: 'Group settings not found' });
    res.json(group);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// PUT /api/clubs/:id/settings
app.put('/api/clubs/:id/settings', validateSessionToken, async (req, res) => {
  const id = parseInt(req.params.id);
  if (req.user.access_level !== 'Admin' || req.user.group_id !== id) {
    return res.status(403).json({ error: 'Unauthorized settings access' });
  }
  const { name, description, logo_url } = req.body;
  try {
    await sqliteStore.run(
      'UPDATE groups SET name = ?, description = ?, logo_url = ? WHERE id = ?',
      [name, description, logo_url || null, id]
    );
    await logAction(req, 'update_club_settings', 'groups', id, { name });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// GET /api/clubs/:id/categories
app.get('/api/clubs/:id/categories', validateSessionToken, async (req, res) => {
  const clubId = parseInt(req.params.id);
  try {
    const list = await sqliteStore.all('SELECT * FROM categories WHERE group_id = ?', [clubId]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/clubs/:id/categories
app.post('/api/clubs/:id/categories', validateSessionToken, async (req, res) => {
  const clubId = parseInt(req.params.id);
  if (req.user.access_level !== 'Admin' || req.user.group_id !== clubId) {
    return res.status(403).json({ error: 'Unauthorized category access' });
  }
  const { name, color } = req.body;
  if (!name) return res.status(400).json({ error: 'Category name is required' });

  try {
    await sqliteStore.run('INSERT INTO categories (group_id, name, color) VALUES (?, ?, ?)', [clubId, name, color || '#6B6B7A']);
    res.json({ success: true, name });
  } catch (err) {
    res.status(500).json({ error: 'Category already exists or database error' });
  }
});

// DELETE /api/clubs/:id/categories/:catId
app.delete('/api/clubs/:id/categories/:catId', validateSessionToken, async (req, res) => {
  const clubId = parseInt(req.params.id);
  const catId = parseInt(req.params.catId);
  if (req.user.access_level !== 'Admin' || req.user.group_id !== clubId) {
    return res.status(403).json({ error: 'Unauthorized category access' });
  }
  try {
    await sqliteStore.run('DELETE FROM categories WHERE id = ? AND group_id = ?', [catId, clubId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// // User Profile & Media Tabs
// // GET /api/users/:username
app.get('/api/users/:username', validateSessionToken, async (req, res) => {
  const { username } = req.params;
  try {
    const user = await sqliteStore.get(
      'SELECT id, handle, email_address, access_level, picture_url, created_at, user_consent FROM profiles WHERE handle = ?',
      [username]
    );
    if (!user) return res.status(404).json({ error: 'User profile not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/users/:username/media
app.get('/api/users/:username/media', validateSessionToken, async (req, res) => {
  const { username } = req.params;
  const { tab } = req.query; 
  try {
    const user = await sqliteStore.get('SELECT id, group_id FROM profiles WHERE handle = ?', [username]);
    if (!user) return res.status(404).json({ error: 'Profile not found' });

    let query = '';
    const params = [];

    // Validate access (public events vs private member access)
    const accessFilter = req.user.access_level === 'Admin' 
      ? '' 
      : (req.user.group_id 
          ? ` AND (o.restricted = 0 OR o.group_id = ${req.user.group_id})` 
          : ' AND o.restricted = 0');

    if (tab === 'liked') {
      query = `
        SELECT a.*, o.title as occasion_title, o.group_id as occasion_group_id FROM attachments a
        JOIN reactions r ON r.attachment_id = a.id
        JOIN occasions o ON a.occasion_id = o.id
        WHERE r.profile_id = ? ${accessFilter}
        ORDER BY a.created_at DESC
      `;
      params.push(user.id);
    } else if (tab === 'bookmarks') {
      query = `
        SELECT a.*, o.title as occasion_title, o.group_id as occasion_group_id FROM attachments a
        JOIN bookmarks b ON b.attachment_id = a.id
        JOIN occasions o ON a.occasion_id = o.id
        WHERE b.profile_id = ? ${accessFilter}
        ORDER BY a.created_at DESC
      `;
      params.push(user.id);
    } else if (tab === 'tagged') {
      query = `
        SELECT a.*, o.title as occasion_title, o.group_id as occasion_group_id FROM attachments a
        JOIN tagged_profiles tp ON tp.attachment_id = a.id
        JOIN occasions o ON a.occasion_id = o.id
        WHERE tp.profile_id = ? ${accessFilter}
        ORDER BY a.created_at DESC
      `;
      params.push(user.id);
    } else {
      // Default: uploaded
      query = `
        SELECT a.*, o.title as occasion_title, o.group_id as occasion_group_id FROM attachments a
        JOIN occasions o ON a.occasion_id = o.id
        WHERE a.uploader_id = ? ${accessFilter}
        ORDER BY a.created_at DESC
      `;
      params.push(user.id);
    }

    const media = await sqliteStore.all(query, params);
    res.json(media);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch user media' });
  }
});

// PUT /api/users/me
app.put('/api/users/me', validateSessionToken, async (req, res) => {
  const { picture_url } = req.body;
  try {
    await sqliteStore.run('UPDATE profiles SET picture_url = ? WHERE id = ?', [picture_url || null, req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Database update failed' });
  }
});

// GET /api/users/me/preferences
app.get('/api/users/me/preferences', validateSessionToken, async (req, res) => {
  try {
    let pref = await sqliteStore.get('SELECT * FROM notification_preferences WHERE profile_id = ?', [req.user.id]);
    if (!pref) {
      await sqliteStore.run('INSERT INTO notification_preferences (profile_id) VALUES (?)', [req.user.id]);
      pref = await sqliteStore.get('SELECT * FROM notification_preferences WHERE profile_id = ?', [req.user.id]);
    }
    res.json(pref);
  } catch (err) {
    res.status(500).json({ error: 'Database query error' });
  }
});

// PUT /api/users/me/preferences
app.put('/api/users/me/preferences', validateSessionToken, async (req, res) => {
  const { email_likes, email_comments, email_tags, email_uploads, push_likes, push_comments, push_tags, push_uploads } = req.body;
  try {
    await sqliteStore.run(`
      UPDATE notification_preferences
      SET email_likes = ?, email_comments = ?, email_tags = ?, email_uploads = ?,
          push_likes = ?, push_comments = ?, push_tags = ?, push_uploads = ?
      WHERE profile_id = ?
    `, [
      email_likes ? 1 : 0, email_comments ? 1 : 0, email_tags ? 1 : 0, email_uploads ? 1 : 0,
      push_likes ? 1 : 0, push_comments ? 1 : 0, push_tags ? 1 : 0, push_uploads ? 1 : 0,
      req.user.id
    ]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update preferences' });
  }
});

// // Super Admin Panel APIs
// // GET /api/superadmin/dashboard
app.get('/api/superadmin/dashboard', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin' || req.user.handle !== 'admin') {
    return res.status(403).json({ error: 'Super Admin access required' });
  }
  try {
    const totalClubs = await sqliteStore.get('SELECT COUNT(*) as count FROM groups');
    const totalUsers = await sqliteStore.get('SELECT COUNT(*) as count FROM profiles');
    const totalMedia = await sqliteStore.get('SELECT COUNT(*) as count FROM attachments');
    const storageUsedResult = await sqliteStore.get('SELECT SUM(byte_size) as total FROM attachments');

    res.json({
      clubs: totalClubs.count,
      users: totalUsers.count,
      media: totalMedia.count,
      storage_used: storageUsedResult.total || 0
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch global dashboard' });
  }
});

// GET /api/superadmin/clubs
app.get('/api/superadmin/clubs', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin' || req.user.handle !== 'admin') {
    return res.status(403).json({ error: 'Super Admin access required' });
  }
  try {
    const list = await sqliteStore.all(`
      SELECT g.*, COUNT(DISTINCT p.id) as members_count, COUNT(DISTINCT a.id) as media_count, SUM(a.byte_size) as storage_used
      FROM groups g
      LEFT JOIN profiles p ON p.group_id = g.id
      LEFT JOIN occasions o ON o.group_id = g.id
      LEFT JOIN attachments a ON a.occasion_id = o.id
      GROUP BY g.id
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch clubs list' });
  }
});

// POST /api/superadmin/clubs
app.post('/api/superadmin/clubs', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin' || req.user.handle !== 'admin') {
    return res.status(403).json({ error: 'Super Admin access required' });
  }
  const { name, description, storage_limit } = req.body;
  if (!name) return res.status(400).json({ error: 'Club name is required' });

  try {
    const limit = storage_limit ? parseInt(storage_limit) : 5368709120; // 5GB default
    await sqliteStore.run(
      'INSERT INTO groups (name, description, storage_limit) VALUES (?, ?, ?)',
      [name, description || '', limit]
    );
    await logAction(req, 'create_club_by_superadmin', 'groups', null, { name, storage_limit: limit });
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create club' });
  }
});

// PUT /api/superadmin/clubs/:id/quota
app.put('/api/superadmin/clubs/:id/quota', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin' || req.user.handle !== 'admin') {
    return res.status(403).json({ error: 'Super Admin access required' });
  }
  const clubId = parseInt(req.params.id);
  const { storage_limit } = req.body;
  if (!storage_limit) return res.status(400).json({ error: 'Storage limit is required' });

  try {
    await sqliteStore.run('UPDATE groups SET storage_limit = ? WHERE id = ?', [parseInt(storage_limit), clubId]);
    await logAction(req, 'update_club_quota_by_superadmin', 'groups', clubId, { storage_limit });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update club quota' });
  }
});

// GET /api/admin/audit-log
app.get('/api/admin/audit-log', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  try {
    let list = [];
    if (req.user.handle === 'admin') {
      // Super Admin sees global logs
      list = await sqliteStore.all(`
        SELECT al.*, p.handle as actor_handle
        FROM audit_logs al
        LEFT JOIN profiles p ON al.actor_id = p.id
        ORDER BY al.created_at DESC
        LIMIT 200
      `);
    } else {
      // Club Admin sees club logs
      list = await sqliteStore.all(`
        SELECT al.*, p.handle as actor_handle
        FROM audit_logs al
        LEFT JOIN profiles p ON al.actor_id = p.id
        WHERE al.group_id = ?
        ORDER BY al.created_at DESC
        LIMIT 200
      `, [req.user.group_id]);
    }
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// GET /api/admin/dashboard
app.get('/api/admin/dashboard', validateSessionToken, async (req, res) => {
  if (req.user.access_level !== 'Admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  const groupId = req.user.group_id;
  try {
    const totalEvents = await sqliteStore.get('SELECT COUNT(*) as count FROM occasions WHERE group_id = ?', [groupId]);
    const totalPhotos = await sqliteStore.get(`
      SELECT COUNT(a.id) as count FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      WHERE o.group_id = ?
    `, [groupId]);
    const storageUsed = await sqliteStore.get(`
      SELECT SUM(a.byte_size) as total FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      WHERE o.group_id = ?
    `, [groupId]);
    const totalMembers = await sqliteStore.get('SELECT COUNT(*) as count FROM profiles WHERE group_id = ?', [groupId]);

    const recentUploads = await sqliteStore.all(`
      SELECT a.*, p.handle as uploader_handle FROM attachments a
      JOIN occasions o ON a.occasion_id = o.id
      JOIN profiles p ON a.uploader_id = p.id
      WHERE o.group_id = ?
      ORDER BY a.created_at DESC
      LIMIT 10
    `, [groupId]);

    const pendingModeration = await sqliteStore.get(`
      SELECT COUNT(mq.id) as count FROM moderation_queue mq
      JOIN attachments a ON mq.attachment_id = a.id
      JOIN occasions o ON a.occasion_id = o.id
      WHERE o.group_id = ? AND mq.status = 'pending'
    `, [groupId]);

    res.json({
      events: totalEvents.count,
      photos: totalPhotos.count,
      storage_used: storageUsed.total || 0,
      members: totalMembers.count,
      recent_uploads: recentUploads,
      pending_moderation: pendingModeration.count
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to compile admin dashboard data' });
  }
});

// GET /api/profiles - Search users for tag friends dropdown
app.get('/api/profiles', validateSessionToken, async (req, res) => {
  try {
    const list = await sqliteStore.all('SELECT id, handle, picture_url FROM profiles WHERE id != ? LIMIT 20', [req.user.id]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// Start server
async function start() {
  await setupSqliteDatabase();
  await downloadModelsIfMissing();

  server.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(`LensLocker platform listening on http://localhost:${PORT}`);
    console.log(`====================================================`);
  });
}

start().catch(err => {
  console.error('Server failed to start:', err);
});
