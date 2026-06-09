// LensLocker Frontend Engine
// Safely mock lucide if CDN fails or is blocked
if (typeof window.lucide === 'undefined') {
  window.lucide = {
    createIcons: () => {
      console.warn('Lucide icon library not loaded. Icon styling skipped.');
    }
  };
}

// Unregister service worker once to force-clear cache lockups
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (let r of registrations) {
      r.unregister();
    }
  });
}

import { generateAutoKeywords, extractFaceVectors, startSelfieEnrollment } from './aiEngine.js';

// Migrate/Clear localStorage to force credentials prompt on reopen
if (localStorage.getItem('token')) {
  localStorage.removeItem('token');
  localStorage.removeItem('profile');
}

// State Management
export const platformState = {
  token: sessionStorage.getItem('token') || null,
  profile: JSON.parse(sessionStorage.getItem('profile')) || null,
  activeRoute: '#/occasions',
  groups: [],
  occasions: [],
  currentOccasion: null,
  currentGalleries: [],
  activeGalleryId: null,
  currentAttachments: [],
  currentAttachmentIndex: -1,
  broadcasts: [],
  selectedUploadFiles: [], // { file, id, checksum, keywords, progress, tempUrl }
  socket: null,
  dashboardBookmarks: [],
  dashboardLikes: []
};

// API Fetch Helper
export async function executeSecureApiRequest(endpoint, options = {}) {
  const headers = { ...options.headers };
  if (platformState.token) {
    headers['Authorization'] = `Bearer ${platformState.token}`;
  }

  // Set Content-Type only if body is not FormData
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const res = await fetch(endpoint, { ...options, headers });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        // Handle expiration
        logout();
      }
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP error ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    showToast(err.message, 'error');
    throw err;
  }
}

// Global UI Toast Helper
export function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast glass ${type}`;
  toast.innerText = message;
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// // Realtime WebSockets Integration
function initSockets() {
  if (platformState.token) {
    platformState.socket = io();
    
    platformState.socket.on('connect', () => {
      platformState.socket.emit('authenticate', platformState.token);
    });

    platformState.socket.on('authenticated', (msg) => {
      console.log('Realtime socket tunnel established:', msg);
    });

    platformState.socket.on('new_broadcast', (broadcast) => {
      platformState.broadcasts.unshift(broadcast);
      updateBroadcastBadge();
      renderBroadcastList();
      showToast(broadcast.alert_message, 'broadcast');
    });

    platformState.socket.on('auth_error', (err) => {
      console.error('Socket authentication failed:', err);
    });
  }
}

function disconnectSockets() {
  if (platformState.socket) {
    platformState.socket.disconnect();
    platformState.socket = null;
  }
}

// // Authentication Handlers
function updateAuthUI() {
  const nav = document.getElementById('header-nav');
  const userMenu = document.getElementById('user-menu-root');
  const bellContainer = document.getElementById('bell-container');

  if (platformState.profile) {
    bellContainer.style.display = 'block';
    
    // Header Links
    let html = `
      <a href="#/occasions" class="nav-link ${platformState.activeRoute === '#/occasions' || platformState.activeRoute.startsWith('#/clubs/') ? 'active' : ''}">Clubs</a>
      <a href="#/discover-me" class="nav-link ${platformState.activeRoute === '#/discover-me' ? 'active' : ''}">Discover Me</a>
      <a href="#/dashboard" class="nav-link ${platformState.activeRoute === '#/dashboard' ? 'active' : ''}">Dashboard</a>
      <a href="#/search" class="nav-link ${platformState.activeRoute === '#/search' ? 'active' : ''}">Search</a>
      <a href="#/familier" class="nav-link ${platformState.activeRoute === '#/familier' ? 'active' : ''}">Familier</a>
    `;

    if (platformState.profile.access_level === 'Admin') {
      html += `<a href="#/admin" class="nav-link ${platformState.activeRoute.startsWith('#/admin') ? 'active' : ''}">Admin Control</a>`;
    }
    nav.innerHTML = html;

    // User Avatar / Handle Dropdown
    let superAdminBtn = '';
    if (platformState.profile.handle === 'admin') {
      superAdminBtn = `<button class="btn secondary-btn w-full" id="btn-super-admin" style="margin-bottom: 6px; font-size: 0.8rem; padding: 6px 12px; border-color: var(--accent-color);">Super Admin</button>`;
    }

    userMenu.innerHTML = `
      <div class="user-menu-btn" id="user-menu-btn">
        <i data-lucide="user" class="user-avatar-placeholder"></i>
        <span>@${platformState.profile.handle}</span>
        <i data-lucide="chevron-down"></i>
      </div>
      <div class="bell-dropdown glass hidden" id="user-menu-dropdown" style="top: 50px; right: 0; width: 180px; padding: 6px;">
        <button class="btn secondary-btn w-full" id="btn-user-profile" style="margin-bottom: 6px; font-size: 0.8rem; padding: 6px 12px;">My Profile</button>
        <button class="btn secondary-btn w-full" id="btn-selfie-enroll" style="margin-bottom: 6px; font-size: 0.8rem; padding: 6px 12px;">Face ID Selfie</button>
        <button class="btn secondary-btn w-full" id="btn-user-prefs" style="margin-bottom: 6px; font-size: 0.8rem; padding: 6px 12px;">Notification Prefs</button>
        ${superAdminBtn}
        <button class="btn primary-btn w-full" id="btn-logout" style="font-size: 0.8rem; padding: 6px 12px;">Sign Out</button>
      </div>
    `;
    lucide.createIcons();

    // Toggle user dropdown menu
    document.getElementById('user-menu-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('user-menu-dropdown').classList.toggle('hidden');
    });

    // Sign out button click
    document.getElementById('btn-logout').addEventListener('click', () => {
      logout();
    });

    // Selfie capture enrollment
    document.getElementById('btn-selfie-enroll').addEventListener('click', () => {
      document.getElementById('user-menu-dropdown').classList.add('hidden');
      displaySelfieEnrollmentModal();
    });

    // My Profile button click
    document.getElementById('btn-user-profile').addEventListener('click', () => {
      document.getElementById('user-menu-dropdown').classList.add('hidden');
      window.location.hash = `#/profile/${platformState.profile.handle}`;
    });

    // Notification Prefs button click
    document.getElementById('btn-user-prefs').addEventListener('click', () => {
      document.getElementById('user-menu-dropdown').classList.add('hidden');
      openPreferencesModal();
    });

    // Super Admin control panel button click
    if (platformState.profile.handle === 'admin') {
      document.getElementById('btn-super-admin').addEventListener('click', () => {
        document.getElementById('user-menu-dropdown').classList.add('hidden');
        window.location.hash = '#/superadmin';
      });
    }

    // Load initial broadcasts
    fetchBroadcasts();
  } else {
    bellContainer.style.display = 'none';
    nav.innerHTML = `<a href="#/occasions" class="nav-link active">Occasions</a>`;
    userMenu.innerHTML = `
      <button class="btn primary-btn" id="btn-open-auth">Join Platform</button>
    `;
    document.getElementById('btn-open-auth').addEventListener('click', () => {
      document.getElementById('auth-modal').classList.remove('hidden');
    });
  }
}

async function fetchBroadcasts() {
  try {
    const list = await executeSecureApiRequest('/api/broadcasts');
    platformState.broadcasts = list;
    updateBroadcastBadge();
    renderBroadcastList();
  } catch (err) {
    console.error('Error fetching broadcasts:', err);
  }
}

function updateBroadcastBadge() {
  const badge = document.getElementById('bell-badge');
  const unreadCount = platformState.broadcasts.filter(b => b.status_read === 0).length;
  if (unreadCount > 0) {
    badge.innerText = unreadCount;
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

function renderBroadcastList() {
  const listEl = document.getElementById('bell-list');
  if (platformState.broadcasts.length === 0) {
    listEl.innerHTML = `<p class="text-center py-4 text-xs text-muted">No recent alerts</p>`;
    return;
  }

  let itemsHtml = platformState.broadcasts.map(b => `
    <div class="broadcast-item ${b.status_read === 0 ? 'unread' : ''}" data-id="${b.id}" data-media-id="${b.attachment_id}">
      <div class="broadcast-avatar">
        <i data-lucide="bell" style="width: 16px; height: 16px; color: var(--accent-color);"></i>
      </div>
      <div class="broadcast-details">
        <p>${b.alert_message}</p>
        <span class="broadcast-time">${new Date(b.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
    </div>
  `).join('');

  listEl.innerHTML = itemsHtml + `
    <div class="text-center border-t border-glass-border" style="padding: 8px 0;">
      <a href="#/notifications" class="text-xs nav-link" style="color: var(--accent-color); font-weight: 600; text-decoration: none;">View All Notifications</a>
    </div>
  `;
  lucide.createIcons();

  // Bind clicks
  document.querySelectorAll('.broadcast-item').forEach(item => {
    item.addEventListener('click', () => {
      const mediaId = item.getAttribute('data-media-id');
      displayLightboxById(parseInt(mediaId));
      document.getElementById('bell-dropdown').classList.add('hidden');
    });
  });
}

function logout() {
  sessionStorage.removeItem('token');
  sessionStorage.removeItem('profile');
  platformState.token = null;
  platformState.profile = null;
  disconnectSockets();
  updateAuthUI();
  window.location.hash = '#/occasions';
  showToast('Signed out successfully');
}

// // Router & Page Rendering
export async function router() {
  const hash = window.location.hash || '#/';
  platformState.activeRoute = hash;

  // Force credentials prompt on startup if not authenticated
  if (!platformState.token) {
    document.body.classList.add('not-logged-in');
    const authModal = document.getElementById('auth-modal');
    if (authModal) {
      authModal.classList.remove('hidden');
      const authCloseBtn = document.getElementById('auth-close-btn');
      if (authCloseBtn) authCloseBtn.style.display = 'none';
    }
  } else {
    document.body.classList.remove('not-logged-in');
    const authCloseBtn = document.getElementById('auth-close-btn');
    if (authCloseBtn) authCloseBtn.style.display = 'block';
  }
  
  // Close any open dropdowns/modals
  document.getElementById('bell-dropdown')?.classList.add('hidden');
  const userDrop = document.getElementById('user-menu-dropdown');
  if (userDrop) userDrop.classList.add('hidden');

  updateAuthUI();

  // Route matches
  if (hash === '#/' || hash === '#/occasions') {
    showClubsDashboard();
  } else if (hash.startsWith('#/clubs/')) {
    const clubId = hash.replace('#/clubs/', '');
    showClubEventsGallery(clubId);
  } else if (hash.startsWith('#/occasions/')) {
    const slug = hash.replace('#/occasions/', '');
    showEventDetails(slug);
  } else if (hash === '#/discover-me') {
    renderDiscoverMePage();
  } else if (hash === '#/familier') {
    showFamilierMatches();
  } else if (hash === '#/dashboard') {
    showPersonalDashboard();
  } else if (hash.startsWith('#/admin')) {
    const subpage = hash === '#/admin' ? 'dashboard' : hash.replace('#/admin/', '');
    showAdminControlCenter(subpage);
  } else if (hash === '#/superadmin') {
    renderSuperAdminPage();
  } else if (hash === '#/search') {
    showSearchCatalog();
  } else if (hash.startsWith('#/profile/')) {
    const username = hash.replace('#/profile/', '');
    renderProfilePage(username);
  } else if (hash === '#/profile') {
    renderProfilePage(platformState.profile ? platformState.profile.handle : '');
  } else if (hash === '#/notifications') {
    renderNotificationsPage();
  } else if (hash === '#/about') {
    renderStaticPage('About LensLocker', 'LensLocker is a localized Event & Media Management Platform tailored for university clubs, societies, and groups to seamlessly organize, secure, and share event memories. Built with cutting edge client-side TensorFlow.js models, it provides premium facial discovery with complete user privacy.');
  } else if (hash === '#/terms') {
    renderStaticPage('Terms of Use', 'Welcome to LensLocker. By using our platform, you agree to comply with our academic guidelines, honor code restrictions regarding photo ownership, and respect the privacy of individuals matching faces locally.');
  } else if (hash === '#/privacy') {
    renderStaticPage('Privacy Policy', 'LensLocker takes privacy seriously. Face signatures (128-dimensional vectors) are generated locally in your browser. Raw images are stored securely on the server/S3 bucket. We do not transmit selfie data without your explicit GDPR consent.');
  } else {
    // 404 fallback
    document.getElementById('app-viewport').innerHTML = `
      <div class="text-center py-12">
        <h2>Page Not Found</h2>
        <a href="#/" class="btn primary-btn mt-4">Go to Home</a>
      </div>
    `;
  }
}

// Static Page renderer
function renderStaticPage(title, text) {
  document.getElementById('app-viewport').innerHTML = `
    <div class="page-title mb-4">
      <h1>${title}</h1>
    </div>
    <div class="glass" style="padding: 30px; border-radius: var(--radius-md); max-width: 700px; line-height: 1.6;">
      <p>${text}</p>
    </div>
  `;
}

async function showClubsDashboard() {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Loading clubs...</p>
    </div>
  `;

  try {
    const clubs = await executeSecureApiRequest('/api/groups');
    platformState.groups = clubs;

    // Set dropdowns in modals
    const regGroupSelect = document.getElementById('reg-group');
    if (regGroupSelect) {
      regGroupSelect.innerHTML = '<option value="">No Association</option>' + 
        platformState.groups.map(g => `<option value="${g.id}">${g.name}</option>`).join('');
    }

    const occGroupSelect = document.getElementById('occ-group-select');
    if (occGroupSelect) {
      occGroupSelect.innerHTML = '<option value="">Select Organizing Group</option>' + 
        platformState.groups.map(g => `<option value="${g.id}">${g.name}</option>`).join('');
    }

    // Render Clubs Grid
    viewport.innerHTML = `
      <div class="page-header">
        <div class="page-title">
          <h1>Clubs & Societies</h1>
          <p>Select a club to explore its event media collections</p>
        </div>
      </div>

      <div class="clubs-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 24px; margin-top: 30px;">
        ${clubs.map(c => {
          let icon = 'users';
          let color = 'var(--accent-color)';
          if (c.name === 'onrec') {
            icon = 'camera';
            color = '#ff5e62';
          }
          if (c.name === 'culinary') {
            icon = 'utensils';
            color = '#10b981';
          }
          if (c.name === 'thomsofest') {
            icon = 'music';
            color = '#6366f1';
          }

          const desc = c.description || 'University club group';

          return `
            <div class="glass occasion-card" onclick="window.location.hash='#/clubs/${c.id}'" style="padding: 30px; border-radius: var(--radius-lg); cursor: pointer; transition: var(--transition-smooth); border: 1px solid var(--glass-border); display: flex; flex-direction: column; justify-content: space-between; position: relative; overflow: hidden;" onmouseenter="this.style.transform='translateY(-5px)'" onmouseleave="this.style.transform='translateY(0)'">
              <div style="position: absolute; top: -10%; left: -10%; width: 150px; height: 150px; background: ${color}; filter: blur(70px); opacity: 0.08; border-radius: 50%; pointer-events: none;"></div>
              <div>
                <div style="width: 55px; height: 55px; background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.08); color: ${color}; border-radius: 12px; display: flex; align-items: center; justify-content: center; margin-bottom: 20px; box-shadow: 0 4px 12px rgba(0,0,0,0.1);">
                  <i data-lucide="${icon}" style="width: 24px; height: 24px;"></i>
                </div>
                <h3 style="font-family: 'Outfit'; font-size: 1.4rem; margin-bottom: 12px; text-transform: capitalize;">${c.name}</h3>
                <p style="color: var(--text-secondary); font-size: 0.9rem; line-height: 1.5; margin-bottom: 20px;">${desc}</p>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; color: ${color}; font-weight: 600; font-size: 0.9rem; margin-top: 10px;">
                Explore Events <i data-lucide="arrow-right" style="width: 14px; height: 14px;"></i>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    lucide.createIcons();
  } catch (err) {
    viewport.innerHTML = `<div class="text-center py-12"><p class="text-danger">Failed to retrieve clubs.</p></div>`;
  }
}

async function showClubEventsGallery(clubId) {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Loading club events...</p>
    </div>
  `;

  try {
    const parsedClubId = parseInt(clubId);
    
    // Fetch clubs and occasions
    const clubs = await executeSecureApiRequest('/api/groups');
    const club = clubs.find(c => c.id === parsedClubId);
    if (!club) {
      viewport.innerHTML = `<div class="text-center py-12"><p class="text-danger">Club not found.</p></div>`;
      return;
    }

    const occasionsList = await executeSecureApiRequest('/api/occasions');
    // Filter occasions for this club
    const clubOccasions = occasionsList.filter(o => o.group_id === parsedClubId);

    // Show create occasion button for Admin or Club Member of this group
    let createBtnHtml = '';
    if (platformState.profile && (
      platformState.profile.access_level === 'Admin' || 
      (platformState.profile.access_level === 'Club Member' && platformState.profile.group_id === parsedClubId)
    )) {
      createBtnHtml = `<button class="btn primary-btn" id="btn-open-create-occasion"><i data-lucide="plus"></i> New Event</button>`;
    }

    let color = '#ff5e62';
    if (club.name === 'culinary') color = '#10b981';
    if (club.name === 'thomsofest') color = '#6366f1';

    viewport.innerHTML = `
      <div class="page-header">
        <div class="page-title">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px;">
            <a href="#/occasions" style="color: var(--text-secondary); text-decoration: none; display: inline-flex; align-items: center; gap: 4px; font-size: 0.85rem; font-weight: 500; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); padding: 4px 10px; border-radius: 6px;" onmouseenter="this.style.background='rgba(255,255,255,0.06)'" onmouseleave="this.style.background='rgba(255,255,255,0.03)'">
              <i data-lucide="chevron-left" style="width: 14px; height: 14px;"></i> Back to Clubs
            </a>
          </div>
          <h1 style="text-transform: capitalize; font-family: 'Outfit'; font-size: 2.2rem;">${club.name}</h1>
          <p style="color: var(--text-secondary);">${club.description || 'Browse all media categories from this club'}</p>
        </div>
        ${createBtnHtml}
      </div>

      <div class="filter-bar">
        <input type="text" placeholder="Search events..." class="filter-input" id="search-occasion-input">
        <select class="filter-select" id="filter-category-select">
          <option value="">All Categories</option>
          <option value="Photoshoot">Photoshoot</option>
          <option value="Workshop">Workshop</option>
          <option value="Trip">Trip</option>
          <option value="Competition">Competition</option>
          <option value="Cultural Fest">Cultural Fest</option>
          <option value="Party">Party</option>
        </select>
        <select class="filter-select" id="sort-occasion-select">
          <option value="date-desc">Newest First</option>
          <option value="date-asc">Oldest First</option>
          <option value="name-asc">Event Name (A-Z)</option>
          <option value="name-desc">Event Name (Z-A)</option>
          <option value="category-asc">Category (A-Z)</option>
        </select>
      </div>

      <div class="occasions-grid mt-6" id="occasions-grid-list">
        ${clubOccasions.length === 0 ? `
          <div class="glass text-center py-12" style="grid-column: 1/-1; border-radius: var(--radius-md);">
            <i data-lucide="image-off" style="width: 48px; height: 48px; color: var(--text-secondary); margin-bottom: 12px; display: inline-block;"></i>
            <p class="text-secondary text-sm">No occasions/events registered for this club yet.</p>
          </div>
        ` : clubOccasions.map(o => {
          const dateStr = new Date(o.event_date).toLocaleDateString([], { dateStyle: 'medium' });
          const banner = o.banner_url || 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?w=800&auto=format&fit=crop&q=60';
          return `
            <div class="occasion-card glass" onclick="window.location.hash='#/occasions/${o.custom_slug}'" style="cursor: pointer;">
              <div class="occasion-cover-wrapper">
                <img src="${banner}" alt="${o.title}" class="occasion-cover" loading="lazy">
                <span class="restricted-badge ${o.restricted === 0 ? 'public' : ''}">
                  <i data-lucide="${o.restricted === 0 ? 'globe' : 'lock'}" style="width: 12px; height:12px;"></i>
                  ${o.restricted === 0 ? 'Public' : 'Private'}
                </span>
              </div>
              <div class="occasion-details">
                <span class="occasion-category" style="color: ${color};">${o.theme_category}</span>
                <h3>${o.title}</h3>
                <p class="occasion-desc">${o.summary || 'No description provided.'}</p>
                <div class="occasion-meta">
                  <div class="meta-item">
                    <i data-lucide="calendar" style="width:14px; height:14px;"></i>
                    <span>${dateStr}</span>
                  </div>
                  <div class="meta-item">
                    <i data-lucide="user" style="width:14px; height:14px;"></i>
                    <span>@${o.creator_handle}</span>
                  </div>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    lucide.createIcons();

    // Bind event creation modal open
    const openCreateBtn = document.getElementById('btn-open-create-occasion');
    if (openCreateBtn) {
      openCreateBtn.addEventListener('click', () => {
        const groupSelect = document.getElementById('occ-group-select');
        if (groupSelect) {
          groupSelect.value = parsedClubId;
          groupSelect.parentElement.style.display = 'none'; // hide select inside club context
        }
        document.getElementById('create-occasion-modal').classList.remove('hidden');
      });
    }

    // Bind client-side filters
    const searchInput = document.getElementById('search-occasion-input');
    const categorySelect = document.getElementById('filter-category-select');
    const sortSelect = document.getElementById('sort-occasion-select');
    const gridList = document.getElementById('occasions-grid-list');

    const filterHandler = () => {
      const q = searchInput.value.toLowerCase();
      const cat = categorySelect.value;
      const sortBy = sortSelect.value;

      const filtered = clubOccasions.filter(o => {
        const matchesSearch = o.title.toLowerCase().includes(q) || (o.summary && o.summary.toLowerCase().includes(q));
        const matchesCategory = !cat || o.theme_category === cat;
        return matchesSearch && matchesCategory;
      });

      // Sort results
      filtered.sort((a, b) => {
        if (sortBy === 'date-desc') {
          return new Date(b.event_date) - new Date(a.event_date);
        } else if (sortBy === 'date-asc') {
          return new Date(a.event_date) - new Date(b.event_date);
        } else if (sortBy === 'name-asc') {
          return a.title.localeCompare(b.title);
        } else if (sortBy === 'name-desc') {
          return b.title.localeCompare(a.title);
        } else if (sortBy === 'category-asc') {
          return a.theme_category.localeCompare(b.theme_category);
        }
        return 0;
      });

      if (filtered.length === 0) {
        gridList.innerHTML = `
          <div class="glass text-center py-12" style="grid-column: 1/-1; border-radius: var(--radius-md);">
            <i data-lucide="search" style="width: 48px; height: 48px; color: var(--text-secondary); margin-bottom: 12px; display: inline-block;"></i>
            <p class="text-secondary text-sm">No events matched your search.</p>
          </div>
        `;
        lucide.createIcons();
      } else {
        gridList.innerHTML = filtered.map(o => {
          const dateStr = new Date(o.event_date).toLocaleDateString([], { dateStyle: 'medium' });
          const banner = o.banner_url || 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?w=800&auto=format&fit=crop&q=60';
          return `
            <div class="occasion-card glass" onclick="window.location.hash='#/occasions/${o.custom_slug}'" style="cursor: pointer;">
              <div class="occasion-cover-wrapper">
                <img src="${banner}" alt="${o.title}" class="occasion-cover" loading="lazy">
                <span class="restricted-badge ${o.restricted === 0 ? 'public' : ''}">
                  <i data-lucide="${o.restricted === 0 ? 'globe' : 'lock'}" style="width: 12px; height:12px;"></i>
                  ${o.restricted === 0 ? 'Public' : 'Private'}
                </span>
              </div>
              <div class="occasion-details">
                <span class="occasion-category" style="color: ${color};">${o.theme_category}</span>
                <h3>${o.title}</h3>
                <p class="occasion-desc">${o.summary || 'No description provided.'}</p>
                <div class="occasion-meta">
                  <div class="meta-item">
                    <i data-lucide="calendar" style="width:14px; height:14px;"></i>
                    <span>${dateStr}</span>
                  </div>
                  <div class="meta-item">
                    <i data-lucide="user" style="width:14px; height:14px;"></i>
                    <span>@${o.creator_handle}</span>
                  </div>
                </div>
              </div>
            </div>
          `;
        }).join('');
        lucide.createIcons();
      }
    };

    searchInput.addEventListener('input', filterHandler);
    categorySelect.addEventListener('change', filterHandler);
    sortSelect.addEventListener('change', filterHandler);

  } catch (err) {
    console.error(err);
    viewport.innerHTML = `<div class="text-center py-12"><p class="text-danger">Failed to retrieve club events.</p></div>`;
  }
}

async function showEventDetails(slug) {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Fetching occasion gallery...</p>
    </div>
  `;

  try {
    const occasion = await executeSecureApiRequest(`/api/occasions/${slug}`);
    platformState.currentOccasion = occasion;

    // Load sub-galleries
    platformState.currentGalleries = await executeSecureApiRequest(`/api/occasions/${occasion.id}/galleries`);
    platformState.activeGalleryId = null; // Start with all images

    // Load attachments / media
    await loadMediaForOccasion();

    renderOccasionDetailUI();

  } catch (err) {
    viewport.innerHTML = `
      <div class="text-center py-12">
        <h3>Private Gallery</h3>
        <p class="text-secondary mt-2">Sign in as an authorized group member to view private attachments.</p>
        <button class="btn primary-btn mt-4" onclick="document.getElementById('auth-modal').classList.remove('hidden')">Join Platform</button>
      </div>
    `;
  }
}

async function loadMediaForOccasion() {
  const query = platformState.activeGalleryId ? `?gallery_id=${platformState.activeGalleryId}` : '';
  const list = await executeSecureApiRequest(`/api/occasions/${platformState.currentOccasion.id}/attachments${query}`);
  platformState.currentAttachments = list;
}

function renderOccasionDetailUI() {
  const viewport = document.getElementById('app-viewport');
  const occasion = platformState.currentOccasion;
  const banner = occasion.banner_url || 'https://images.unsplash.com/photo-1542038784456-1ea8e935640e?q=80&w=1200';


  // Populate galleries tab bar
  let galleriesTabsHtml = `<button class="gallery-tab ${!platformState.activeGalleryId ? 'active' : ''}" data-id="all">All Media</button>`;
  galleriesTabsHtml += platformState.currentGalleries.map(g => `
    <button class="gallery-tab ${platformState.activeGalleryId === g.id ? 'active' : ''}" data-id="${g.id}">
      <i data-lucide="folder" style="width:12px; height:12px; display:inline-block; vertical-align:middle; margin-right:4px;"></i>
      ${g.title}
    </button>
  `).join('');  
  let actionButtonsHtml = '';
  if (platformState.profile) {
    if (platformState.profile.access_level === 'Admin' || Number(platformState.profile.id) === Number(occasion.creator_id)) {
      actionButtonsHtml += `
        <button class="btn success-btn" id="btn-delete-occasion" style="background: var(--danger-color); box-shadow: none;"><i data-lucide="trash-2"></i> Delete Occasion</button>
      `;
    }
    if (platformState.profile.access_level === 'Admin' || platformState.profile.access_level === 'Photographer' || (platformState.profile.access_level === 'Club Member' && platformState.profile.group_id === occasion.group_id)) {
      actionButtonsHtml += `
        <button class="btn secondary-btn" id="btn-create-subgallery"><i data-lucide="folder-plus"></i> New Sub-gallery</button>
        <button class="btn primary-btn" id="btn-open-upload-modal"><i data-lucide="upload-cloud"></i> Upload Media</button>
      `;
    }
  }

  viewport.innerHTML = `
    <div class="occasion-banner-hero">
      <img src="${banner}" alt="${occasion.title}" class="banner-img">
      <div class="banner-overlay">
        <div class="banner-text">
          <h1>${occasion.title}</h1>
          <div class="banner-meta-row">
            <span><i data-lucide="calendar" style="width:14px; height:14px; vertical-align:middle;"></i> ${occasion.event_date}</span>
            <span><i data-lucide="shield" style="width:14px; height:14px; vertical-align:middle;"></i> Organized by ${occasion.group_name}</span>
          </div>
        </div>
        <div class="header-actions" style="gap: 10px;">
          ${actionButtonsHtml}
        </div>
      </div>
    </div>

    <div class="media-gallery-section">
      <div class="galleries-tabs">
        ${galleriesTabsHtml}
      </div>

      <div class="filter-bar" style="margin-bottom:0;">
        <input type="text" placeholder="Filter by filename..." class="filter-input" id="search-media-input">
        <input type="text" placeholder="Filter by tag (e.g. sports)..." class="filter-input" id="tag-media-input">
      </div>

      <div class="media-masonry-grid" id="media-grid-container">
        <!-- Media rendered dynamically -->
      </div>
    </div>
  `;
  lucide.createIcons();

  // Bind Tab Click Handlers
  document.querySelectorAll('.gallery-tab').forEach(tab => {
    tab.addEventListener('click', async () => {
      const id = tab.getAttribute('data-id');
      platformState.activeGalleryId = id === 'all' ? null : parseInt(id);
      
      // Reload media
      const container = document.getElementById('media-grid-container');
      container.innerHTML = `<div class="loader-container" style="grid-column: 1/-1;"><div class="small-spinner"></div><p>Syncing gallery feed...</p></div>`;
      
      try {
        await loadMediaForOccasion();
        renderMediaGrid();
        
        // Update tabs active state
        document.querySelectorAll('.gallery-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
      } catch (err) {}
    });
  });

  // Bind Media Filters
  const searchMediaInp = document.getElementById('search-media-input');
  const tagMediaInp = document.getElementById('tag-media-input');

  const filterTrigger = () => {
    renderMediaGrid(searchMediaInp.value, tagMediaInp.value);
  };
  searchMediaInp.addEventListener('input', filterTrigger);
  tagMediaInp.addEventListener('input', filterTrigger);

  // Initial media grid load
  renderMediaGrid();

  // Bind Action Buttons
  const deleteOccBtn = document.getElementById('btn-delete-occasion');
  if (deleteOccBtn) {
    deleteOccBtn.addEventListener('click', async () => {
      if (confirm('Are you sure you want to delete this occasion and all its media files permanently?')) {
        try {
          await executeSecureApiRequest(`/api/occasions/${occasion.id}`, { method: 'DELETE' });
          showToast('Occasion deleted successfully');
          window.location.hash = '#/occasions';
        } catch (err) {}
      }
    });
  }

  const createSubBtn = document.getElementById('btn-create-subgallery');
  if (createSubBtn) {
    createSubBtn.addEventListener('click', () => {
      document.getElementById('create-gallery-modal').classList.remove('hidden');
    });
  }

  const uploadBtn = document.getElementById('btn-open-upload-modal');
  if (uploadBtn) {
    uploadBtn.addEventListener('click', () => {
      // Set the select option inside upload modal
      const select = document.getElementById('upload-occasion-select');
      select.innerHTML = `<option value="${occasion.id}">${occasion.title}</option>`;
      
      // Populate sub-gallery selector in upload modal
      const galSelect = document.getElementById('upload-gallery-select');
      galSelect.innerHTML = '<option value="">Full Event Feed</option>' + 
        platformState.currentGalleries.map(g => `<option value="${g.id}">${g.title}</option>`).join('');

      document.getElementById('upload-modal').classList.remove('hidden');
    });
  }
}

function renderMediaGrid(search = '', tag = '') {
  const container = document.getElementById('media-grid-container');
  if (!container) return;

  let filtered = [...platformState.currentAttachments];

  if (search) {
    const lower = search.toLowerCase();
    filtered = filtered.filter(a => a.original_filename.toLowerCase().includes(lower));
  }

  if (tag) {
    const lower = tag.toLowerCase();
    filtered = filtered.filter(a => {
      try {
        const keywords = JSON.parse(a.keywords || '[]');
        return keywords.some(k => k.toLowerCase().includes(lower));
      } catch {
        return false;
      }
    });
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="text-center py-12" style="grid-column: 1/-1;">
        <i data-lucide="image-off" style="width: 48px; height: 48px; color: var(--text-muted); margin-bottom: 12px;"></i>
        <p class="text-secondary">No attachments found in this section.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  container.innerHTML = filtered.map((a, index) => {
    const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
    const isVideo = a.mime_category === 'video';
    
    return `
      <div class="media-card glass" data-index="${index}" onclick="displayLightbox(${index})">
        ${isVideo ? `
          <div class="video-badge"><i data-lucide="play" style="width:12px; height:12px; fill: white; color: white;"></i></div>
          <video src="${path}" class="media-card-img" muted preload="metadata"></video>
        ` : `
          <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
        `}
        <div class="media-card-overlay">
          <span class="media-card-title">${a.custom_title || a.original_filename}</span>
          <div class="media-card-stats">
            <span class="stat-val"><i data-lucide="heart" style="width:12px; height:12px;"></i> ${a.reaction_count || 0}</span>
            <span class="stat-val"><i data-lucide="message-square" style="width:12px; height:12px;"></i> ${a.feedback_count || 0}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');
  lucide.createIcons();
}

async function renderDiscoverMePage() {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Querying face matching results...</p>
    </div>
  `;

  try {
    // Call face discovery endpoint
    const matches = await executeSecureApiRequest('/api/profile/discover');

    if (!platformState.profile.user_consent || !platformState.profile.face_signature) {
      viewport.innerHTML = `
        <div class="page-title mb-4">
          <h1>Discover Me</h1>
          <p>Find photos of yourself across all occasion albums using client-side AI</p>
        </div>
        <div class="glass discover-consent-panel">
          <i data-lucide="eye" class="lock-large-icon"></i>
          <h3>Enable Facial Recognition Discovery</h3>
          <p>Enroll a face signature reference to scan other media records. Your face features remain private and matching takes place locally.</p>
          <button class="btn primary-btn" onclick="displaySelfieEnrollmentModal()">Set Up Face ID</button>
        </div>
      `;
      lucide.createIcons();
      return;
    }

    let resultsHtml = '';
    if (matches.length === 0) {
      resultsHtml = `
        <div class="text-center py-12">
          <i data-lucide="sparkles" style="width: 48px; height: 48px; color: var(--text-muted); margin-bottom: 12px;"></i>
          <h3>No matches discovered yet</h3>
          <p class="text-secondary mt-2">Try uploading photos containing yourself, or enroll a clearer selfie.</p>
          <button class="btn secondary-btn mt-4" onclick="displaySelfieEnrollmentModal()">Re-enroll Selfie</button>
        </div>
      `;
    } else {
      platformState.currentAttachments = matches; // Store for lightbox navigation
      
      resultsHtml = `
        <div class="media-masonry-grid" id="discover-matches-container">
          ${matches.map((a, index) => {
            const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
            return `
              <div class="media-card glass" onclick="displayLightbox(${index})">
                <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
                <div class="media-card-overlay">
                  <span class="media-card-title">${a.custom_title || a.original_filename}</span>
                  <div class="media-card-stats">
                    <span class="stat-val" style="color: var(--success-color); font-weight:600;">Match Score: ${(100 - (a.distance * 100)).toFixed(0)}%</span>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    viewport.innerHTML = `
      <div class="page-header">
        <div class="page-title">
          <h1>Discover Me</h1>
          <p>AI identified these media items matching your enrolled Face ID signature</p>
        </div>
        <button class="btn secondary-btn" onclick="displaySelfieEnrollmentModal()"><i data-lucide="camera"></i> Update Selfie</button>
      </div>
      ${resultsHtml}
    `;
    lucide.createIcons();

  } catch (err) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Failed to query facial recognition signatures</h3></div>`;
  }
}

async function showFamilierMatches() {
  const viewport = document.getElementById('app-viewport');
  if (!platformState.profile) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Please login to view your matched photos</h3></div>`;
    return;
  }

  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Searching for photos matching your face...</p>
    </div>
  `;

  try {
    // Call face discovery endpoint
    const matches = await executeSecureApiRequest('/api/profile/discover');

    if (!platformState.profile.user_consent || !platformState.profile.face_signature) {
      viewport.innerHTML = `
        <div class="page-title mb-4">
          <h1>Familier</h1>
          <p>Discover photos you appear in using client-side AI face recognition</p>
        </div>
        <div class="glass discover-consent-panel">
          <i data-lucide="heart" class="lock-large-icon" style="color: var(--accent-color);"></i>
          <h3>Discover Your Matched Photos</h3>
          <p>Enroll a face signature selfie to automatically match and display the photos you appear in. Processing occurs privately and locally.</p>
          <button class="btn primary-btn" onclick="displaySelfieEnrollmentModal()">Set Up Face ID</button>
        </div>
      `;
      lucide.createIcons();
      return;
    }

    let resultsHtml = '';
    if (matches.length === 0) {
      resultsHtml = `
        <div class="text-center py-12">
          <i data-lucide="heart" style="width: 48px; height: 48px; color: var(--text-muted); margin-bottom: 12px;"></i>
          <h3>No matched photos found</h3>
          <p class="text-secondary mt-2">Try uploading photos containing yourself, or update your Face ID selfie for better accuracy.</p>
          <button class="btn secondary-btn mt-4" onclick="displaySelfieEnrollmentModal()">Re-enroll Selfie</button>
        </div>
      `;
    } else {
      platformState.currentAttachments = matches; // Store for lightbox navigation
      
      resultsHtml = `
        <div class="media-masonry-grid" id="familier-matches-container">
          ${matches.map((a, index) => {
            const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
            return `
              <div class="media-card glass" onclick="displayLightbox(${index})">
                <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
                <div class="media-card-overlay">
                  <span class="media-card-title">${a.custom_title || a.original_filename}</span>
                  <div class="media-card-stats">
                    <span class="stat-val" style="color: var(--success-color); font-weight:600;"><i data-lucide="sparkles" style="display:inline; width:14px; height:14px; vertical-align:middle; margin-right:4px;"></i>Match: ${(100 - (a.distance * 100)).toFixed(0)}%</span>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    viewport.innerHTML = `
      <div class="page-header">
        <div class="page-title">
          <h1>Familier</h1>
          <p>Media items matching your enrolled Face ID signature</p>
        </div>
        <button class="btn secondary-btn" onclick="displaySelfieEnrollmentModal()"><i data-lucide="camera"></i> Update Selfie</button>
      </div>
      ${resultsHtml}
    `;
    lucide.createIcons();

  } catch (err) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Failed to query facial recognition signatures</h3></div>`;
  }
}

async function showPersonalDashboard() {
  const viewport = document.getElementById('app-viewport');
  if (!platformState.profile) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Please login to view your dashboard</h3></div>`;
    return;
  }

  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Gathering dashboard stats...</p>
    </div>
  `;

  try {
    const [bookmarks, likedPhotos] = await Promise.all([
      executeSecureApiRequest('/api/bookmarks'),
      executeSecureApiRequest('/api/likes')
    ]);
    platformState.dashboardBookmarks = bookmarks;
    platformState.dashboardLikes = likedPhotos;

    viewport.innerHTML = `
      <div class="page-header">
        <div class="page-title">
          <h1>Welcome, @${platformState.profile.handle}</h1>
          <p>Access your saved bookmarks, liked photos, and profile details</p>
        </div>
      </div>

      <div class="admin-grid" style="margin-bottom: 30px;">
        <div class="stats-card glass">
          <div class="stats-icon"><i data-lucide="user"></i></div>
          <div class="stats-info">
            <h4>Access Privilege</h4>
            <span>${platformState.profile.access_level}</span>
          </div>
        </div>
        <div class="stats-card glass">
          <div class="stats-icon"><i data-lucide="bookmark"></i></div>
          <div class="stats-info">
            <h4>Saved Bookmarks</h4>
            <span>${bookmarks.length}</span>
          </div>
        </div>
        <div class="stats-card glass">
          <div class="stats-icon"><i data-lucide="heart" style="color: var(--accent-color);"></i></div>
          <div class="stats-info">
            <h4>Liked Photos</h4>
            <span>${likedPhotos.length}</span>
          </div>
        </div>
        <div class="stats-card glass">
          <div class="stats-icon"><i data-lucide="lock"></i></div>
          <div class="stats-info">
            <h4>Face Consent</h4>
            <span>${platformState.profile.user_consent ? 'Opted In' : 'Opted Out'}</span>
          </div>
        </div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 340px; gap: 30px; margin-bottom: 40px;" class="dashboard-sections-split">
        <div>
          <div class="page-title" style="margin-bottom: 20px;">
            <h2>My Bookmarks</h2>
          </div>
          <div class="media-masonry-grid" id="dashboard-bookmarks-grid" style="margin-bottom: 40px;">
            <!-- Bookmarks -->
          </div>

          <div class="page-title" style="margin-bottom: 20px;">
            <h2>Liked Photos</h2>
          </div>
          <div class="media-masonry-grid" id="dashboard-likes-grid">
            <!-- Likes -->
          </div>
        </div>
        
        <div>
          <div class="page-title" style="margin-bottom: 20px;">
            <h2>Security Settings</h2>
          </div>
          <div class="glass" style="padding: 24px; border-radius: var(--radius-md);">
            <h3 style="font-size: 1.1rem; margin-bottom: 6px;">Change Password</h3>
            <span class="text-xs text-muted">Update your profile sign in password.</span>
            
            <form id="change-password-form" style="margin-top: 15px; display: flex; flex-direction: column; gap: 12px;">
              <div class="input-group" style="margin-bottom:0; gap:4px;">
                <label style="font-size: 0.75rem; font-weight:600; color: var(--text-secondary);">Current Password</label>
                <input type="password" id="change-old-pass" required placeholder="••••••••" style="padding: 8px 12px; font-size: 0.85rem; background: var(--bg-primary); border: 1px solid var(--glass-border); color: var(--text-primary); border-radius: 4px;">
              </div>
              <div class="input-group" style="margin-bottom:0; gap:4px;">
                <label style="font-size: 0.75rem; font-weight:600; color: var(--text-secondary);">New Password</label>
                <input type="password" id="change-new-pass" required placeholder="••••••••" style="padding: 8px 12px; font-size: 0.85rem; background: var(--bg-primary); border: 1px solid var(--glass-border); color: var(--text-primary); border-radius: 4px;">
              </div>
              <button type="submit" class="btn primary-btn w-full" style="padding: 8px 16px; font-size: 0.85rem; border-radius: 4px; margin-top: 8px;">Update Password</button>
            </form>
          </div>
        </div>
      </div>
    `;
    lucide.createIcons();

    // Bind Change Password
    const changePassForm = document.getElementById('change-password-form');
    if (changePassForm) {
      changePassForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const oldPass = document.getElementById('change-old-pass').value;
        const newPass = document.getElementById('change-new-pass').value;
        
        try {
          await executeSecureApiRequest('/api/profile/change-password', {
            method: 'POST',
            body: JSON.stringify({ old_password: oldPass, new_password: newPass })
          });
          showToast('Password changed successfully!');
          changePassForm.reset();
        } catch (err) {}
      });
    }

    // Render Bookmarks
    if (bookmarks.length === 0) {
      document.getElementById('dashboard-bookmarks-grid').innerHTML = `
        <div class="text-center py-12" style="grid-column: 1/-1;">
          <p class="text-secondary">No bookmarks saved yet. Click the bookmark icon in lightbox to save.</p>
        </div>
      `;
    } else {
      const container = document.getElementById('dashboard-bookmarks-grid');
      container.innerHTML = bookmarks.map((a, index) => {
        const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
        return `
          <div class="media-card glass" onclick="displayDashboardLightbox('bookmarks', ${index})">
            <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
            <div class="media-card-overlay">
              <span class="media-card-title">${a.custom_title || a.original_filename}</span>
            </div>
          </div>
        `;
      }).join('');
    }

    // Render Likes
    if (likedPhotos.length === 0) {
      document.getElementById('dashboard-likes-grid').innerHTML = `
        <div class="text-center py-12" style="grid-column: 1/-1;">
          <p class="text-secondary">No liked photos yet. Click the heart icon in lightbox to like photos.</p>
        </div>
      `;
    } else {
      const container = document.getElementById('dashboard-likes-grid');
      container.innerHTML = likedPhotos.map((a, index) => {
        const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
        return `
          <div class="media-card glass" onclick="displayDashboardLightbox('likes', ${index})">
            <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
            <div class="media-card-overlay">
              <span class="media-card-title">${a.custom_title || a.original_filename}</span>
            </div>
          </div>
        `;
      }).join('');
    }

  } catch (err) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Error rendering dashboard</h3></div>`;
  }
}

async function showAdminControlCenter(subpage = 'dashboard') {
  const viewport = document.getElementById('app-viewport');
  if (!platformState.profile || platformState.profile.access_level !== 'Admin') {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Access Denied. Admins only.</h3></div>`;
    return;
  }

  viewport.innerHTML = `
    <div class="admin-panel-layout" style="display: flex; gap: 30px; flex-wrap: wrap; margin-top:20px;">
      <!-- Sidebar navigation -->
      <aside class="glass" style="width: 240px; padding: 20px; border-radius: var(--radius-lg); align-self: flex-start; min-width:200px;">
        <h3 class="mb-4" style="font-family:'Outfit'; font-size:1.2rem; border-bottom:1px solid var(--glass-border); padding-bottom:8px;">Club Control</h3>
        <nav style="display: flex; flex-direction: column; gap: 8px;">
          <a href="#/admin" class="nav-link ${subpage === 'dashboard' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="layout-dashboard" style="width:16px;"></i> Dashboard</a>
          <a href="#/admin/members" class="nav-link ${subpage === 'members' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="users" style="width:16px;"></i> Member Directory</a>
          <a href="#/admin/moderation" class="nav-link ${subpage === 'moderation' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="shield-alert" style="width:16px;"></i> Moderation Queue</a>
          <a href="#/admin/settings" class="nav-link ${subpage === 'settings' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="settings" style="width:16px;"></i> Club Settings</a>
          <a href="#/admin/analytics" class="nav-link ${subpage === 'analytics' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="bar-chart-3" style="width:16px;"></i> Analytics</a>
          <a href="#/admin/audit-log" class="nav-link ${subpage === 'audit-log' ? 'active' : ''}" style="display:flex; align-items:center; gap:10px; padding: 8px 12px; border-radius:6px;"><i data-lucide="receipt" style="width:16px;"></i> Audit History</a>
        </nav>
      </aside>

      <!-- Main Admin Content -->
      <div class="admin-content-view" id="admin-subpage-viewport" style="flex: 1; min-width: 300px;">
        <div class="loader-container"><div class="spinner"></div></div>
      </div>
    </div>
  `;
  lucide.createIcons();

  if (subpage === 'dashboard') {
    await renderAdminDashboard();
  } else if (subpage === 'members') {
    await renderAdminMembers();
  } else if (subpage === 'moderation') {
    await renderAdminModeration();
  } else if (subpage === 'settings') {
    await renderAdminSettings();
  } else if (subpage === 'analytics') {
    await renderAdminAnalytics();
  } else if (subpage === 'audit-log') {
    await renderAdminAuditLog();
  }
}

async function renderAdminDashboard() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const data = await executeSecureApiRequest('/api/admin/dashboard');
    const storageUsedMB = (data.storage_used / (1024 * 1024)).toFixed(2);
    
    container.innerHTML = `
      <h2 class="mb-6" style="font-family:'Outfit';">Club Dashboard Overview</h2>
      
      <div class="admin-grid mb-8" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px;">
        <div class="stats-card glass" style="padding: 16px; border-radius: var(--radius-md); display:flex; align-items:center; gap:16px;">
          <i data-lucide="calendar" style="width: 32px; height: 32px; color: var(--accent-color);"></i>
          <div><h4 style="margin:0; font-size:0.9rem; color:var(--text-secondary);">Total Events</h4><span style="font-size:1.5rem; font-weight:700;">${data.events}</span></div>
        </div>
        <div class="stats-card glass" style="padding: 16px; border-radius: var(--radius-md); display:flex; align-items:center; gap:16px;">
          <i data-lucide="image" style="width: 32px; height: 32px; color: var(--accent-color);"></i>
          <div><h4 style="margin:0; font-size:0.9rem; color:var(--text-secondary);">Total Photos</h4><span style="font-size:1.5rem; font-weight:700;">${data.photos}</span></div>
        </div>
        <div class="stats-card glass" style="padding: 16px; border-radius: var(--radius-md); display:flex; align-items:center; gap:16px;">
          <i data-lucide="hard-drive" style="width: 32px; height: 32px; color: var(--accent-color);"></i>
          <div><h4 style="margin:0; font-size:0.9rem; color:var(--text-secondary);">Storage Used</h4><span style="font-size:1.3rem; font-weight:700;">${storageUsedMB} MB</span></div>
        </div>
        <div class="stats-card glass" style="padding: 16px; border-radius: var(--radius-md); display:flex; align-items:center; gap:16px;">
          <i data-lucide="users" style="width: 32px; height: 32px; color: var(--accent-color);"></i>
          <div><h4 style="margin:0; font-size:0.9rem; color:var(--text-secondary);">Club Members</h4><span style="font-size:1.5rem; font-weight:700;">${data.members}</span></div>
        </div>
      </div>

      <div style="display:flex; gap:20px; flex-wrap:wrap;">
        <!-- Quick actions -->
        <div class="glass" style="flex:1; min-width:250px; padding:20px; border-radius:var(--radius-md);">
          <h3 class="mb-4">Quick Operations</h3>
          <div style="display:flex; flex-direction:column; gap:12px;">
            <button class="btn primary-btn" onclick="document.getElementById('create-occasion-modal').classList.remove('hidden')"><i data-lucide="plus"></i> Create New Event</button>
            <button class="btn secondary-btn" onclick="window.location.hash='#/admin/members'"><i data-lucide="user-plus"></i> Manage Members</button>
            ${data.pending_moderation > 0 
              ? `<a href="#/admin/moderation" class="btn success-btn text-center" style="display:block; background:var(--danger-color); border-color:var(--danger-color);"><i data-lucide="shield-alert"></i> Moderate ${data.pending_moderation} Flagged Photos</a>` 
              : `<button class="btn secondary-btn" disabled><i data-lucide="check-circle-2"></i> Moderation Queue Clean</button>`}
          </div>
        </div>

        <!-- Recent Uploads -->
        <div class="glass" style="flex:2; min-width:300px; padding:20px; border-radius:var(--radius-md);">
          <h3 class="mb-4">Recent Uploads</h3>
          ${data.recent_uploads.length === 0 
            ? `<p class="text-secondary text-sm">No photos uploaded to your club events yet.</p>` 
            : `<div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(70px, 1fr)); gap:10px;">
                ${data.recent_uploads.map(a => `<img src="/uploads/${a.file_location}" style="width:70px; height:70px; object-fit:cover; border-radius:4px; cursor:pointer;" onclick="displayAdminDashboardLightbox(${a.id})">`).join('')}
              </div>`}
        </div>
      </div>
    `;
    lucide.createIcons();
    
    if (data.recent_uploads.length > 0) {
      window.__adminRecentUploads = data.recent_uploads;
    }
  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to load club statistics dashboard.</p>`;
  }
}

function displayAdminDashboardLightbox(mediaId) {
  if (window.__adminRecentUploads) {
    platformState.currentAttachments = window.__adminRecentUploads;
    const idx = platformState.currentAttachments.findIndex(a => a.id === mediaId);
    if (idx > -1) {
      platformState.currentAttachmentIndex = idx;
      displayLightbox(idx);
    }
  }
}

async function renderAdminMembers() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const data = await executeSecureApiRequest('/api/admin/members');
    
    container.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;" class="mb-6">
        <h2 style="font-family:'Outfit';">Member Directory</h2>
        <button class="btn primary-btn" id="btn-invite-member-modal"><i data-lucide="user-plus"></i> Invite Member</button>
      </div>

      <!-- Active Members Table -->
      <div class="table-panel glass mb-6" style="padding:20px; border-radius:var(--radius-md); overflow-x:auto;">
        <h3 class="mb-3">Active Club Members</h3>
        <table class="admin-table">
          <thead>
            <tr>
              <th>Profile Handle</th>
              <th>Email Address</th>
              <th>Access Level</th>
              <th>Club / Society</th>
              <th>Operations</th>
            </tr>
          </thead>
          <tbody>
            ${data.members.map(m => `
              <tr>
                <td><strong>@${m.handle}</strong></td>
                <td>${m.email_address}</td>
                <td><span class="badge">${m.access_level}</span></td>
                <td><span class="badge" style="background:rgba(255,255,255,0.05); color:var(--text-primary); border:1px solid rgba(255,255,255,0.1);">${m.group_name || 'None'}</span></td>
                <td>
                  ${m.handle === platformState.profile.handle ? '<span class="text-muted text-xs">Self</span>' : `
                    <select class="filter-select member-role-change" data-id="${m.id}" style="padding:4px 8px; font-size:0.8rem; min-width:120px; margin-right:8px; display:inline-block; width:auto; height:auto;">
                      <option value="Viewer" ${m.access_level === 'Viewer' ? 'selected' : ''}>Viewer</option>
                      <option value="Club Member" ${m.access_level === 'Club Member' ? 'selected' : ''}>Club Member</option>
                      <option value="Photographer" ${m.access_level === 'Photographer' ? 'selected' : ''}>Photographer</option>
                      <option value="Admin" ${m.access_level === 'Admin' ? 'selected' : ''}>Admin</option>
                    </select>
                    <button class="btn secondary-btn delete-member-btn" data-id="${m.id}" style="padding:4px 8px; font-size:0.8rem; color:var(--danger-color); display:inline-flex; width:auto;"><i data-lucide="trash-2" style="width:12px;"></i></button>
                  `}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <!-- Pending Invites -->
      <div class="table-panel glass" style="padding:20px; border-radius:var(--radius-md); overflow-x:auto;">
        <h3 class="mb-3">Pending Invitations</h3>
        ${data.invites.length === 0 ? `<p class="text-secondary text-sm">No pending invitations.</p>` : `
          <table class="admin-table">
            <thead>
              <tr>
                <th>Email Address</th>
                <th>Role Invited</th>
                <th>Expires At</th>
                <th>Invite Link</th>
              </tr>
            </thead>
            <tbody>
              ${data.invites.map(i => `
                <tr>
                  <td>${i.email_address}</td>
                  <td>${i.role}</td>
                  <td>${new Date(i.expires_at).toLocaleDateString()}</td>
                  <td><code class="text-xs" style="background:rgba(255,255,255,0.05); padding:4px 8px; border-radius:4px;">${window.location.origin}/#/register?invite=${i.invite_token}</code></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `}
      </div>
    `;
    lucide.createIcons();

    // Bind Role changes
    document.querySelectorAll('.member-role-change').forEach(sel => {
      sel.addEventListener('change', async function() {
        const id = this.getAttribute('data-id');
        const role = this.value;
        try {
          await executeSecureApiRequest(`/api/admin/members/${id}/role`, {
            method: 'PUT',
            body: JSON.stringify({ role })
          });
          showToast('Member role updated.');
          renderAdminMembers();
        } catch (e) {}
      });
    });

    // Bind Member Removal
    document.querySelectorAll('.delete-member-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        const id = this.getAttribute('data-id');
        if (confirm('Are you sure you want to delete this profile completely from the system? The user will lose all access and their media ownership will transfer to you.')) {
          try {
            await executeSecureApiRequest(`/api/admin/members/${id}`, {
              method: 'DELETE'
            });
            showToast('Member profile deleted.');
            renderAdminMembers();
          } catch (e) {}
        }
      });
    });

    // Bind Invite Modal
    document.getElementById('btn-invite-member-modal').addEventListener('click', () => {
      const email = prompt('Enter the email address of the user to invite:');
      if (!email) return;
      const role = prompt('Enter the role (Club Member, Photographer, Admin):', 'Club Member');
      if (!role) return;

      if (!['Club Member', 'Photographer', 'Admin'].includes(role)) {
        alert('Invalid role name.');
        return;
      }

      executeSecureApiRequest('/api/admin/invitations', {
        method: 'POST',
        body: JSON.stringify({ email_address: email, role })
      }).then(() => {
        showToast('Invitation generated successfully.');
        renderAdminMembers();
      }).catch(() => {});
    });

  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to load member directory.</p>`;
  }
}

async function renderAdminModeration() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const list = await executeSecureApiRequest('/api/admin/moderation-queue');
    container.innerHTML = `
      <h2 class="mb-6" style="font-family:'Outfit';">Content Moderation Queue</h2>
      ${list.length === 0 ? `
        <div class="glass text-center py-12" style="border-radius:var(--radius-md);">
          <i data-lucide="check-circle" style="width:48px; height:48px; color:var(--success-color); margin-bottom:12px; display:inline-block;"></i>
          <p class="text-secondary text-sm">Your moderation queue is empty. No flagged content reported.</p>
        </div>
      ` : `
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:20px;">
          ${list.map(item => `
            <div class="media-card glass" style="padding:16px; border-radius:var(--radius-md);">
              <div style="height:150px; background:#000; overflow:hidden; border-radius:4px; display:flex; align-items:center; justify-content:center; position:relative;">
                <img src="/uploads/${item.file_location}" style="max-height:100%; max-width:100%; object-fit:contain;">
              </div>
              <div style="margin-top:12px;">
                <h4 style="margin-bottom:4px; word-break:break-all; font-size:1rem;">${item.original_filename}</h4>
                <p class="text-xs text-secondary">Uploader: @${item.uploader_handle}</p>
                <div style="background:rgba(239, 68, 68, 0.1); border:1px solid rgba(239, 68, 68, 0.2); padding:8px; border-radius:4px; margin-top:10px;">
                  <span class="text-xs" style="color:var(--danger-color); font-weight:600;"><i data-lucide="flag" style="width:12px; vertical-align:middle; margin-right:4px;"></i> Flagged: ${item.flag_reason}</span>
                </div>
                <div style="display:flex; gap:10px; margin-top:14px;">
                  <button class="btn success-btn approve-flag-btn w-full" data-id="${item.id}" style="font-size:0.8rem; padding:8px;"><i data-lucide="check"></i> Clear Flag</button>
                  <button class="btn primary-btn reject-flag-btn w-full" data-id="${item.id}" style="font-size:0.8rem; padding:8px; background:var(--danger-color); border-color:var(--danger-color);"><i data-lucide="trash"></i> Delete Photo</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      `}
    `;
    lucide.createIcons();

    // Bind Approve
    document.querySelectorAll('.approve-flag-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        const id = this.getAttribute('data-id');
        try {
          await executeSecureApiRequest(`/api/admin/moderation-queue/${id}/approve`, { method: 'POST' });
          showToast('Media approved and restored.');
          renderAdminModeration();
        } catch (e) {}
      });
    });

    // Bind Delete
    document.querySelectorAll('.reject-flag-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        const id = this.getAttribute('data-id');
        if (confirm('Are you absolutely sure you want to permanently delete this media from server storage? This action is irreversible.')) {
          try {
            await executeSecureApiRequest(`/api/admin/moderation-queue/${id}/remove`, { method: 'POST' });
            showToast('Media permanently deleted.');
            renderAdminModeration();
          } catch (e) {}
        }
      });
    });

  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to load content moderation list.</p>`;
  }
}

async function renderAdminSettings() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const club = await executeSecureApiRequest(`/api/clubs/${platformState.profile.group_id}/settings`);
    const categories = await executeSecureApiRequest(`/api/clubs/${platformState.profile.group_id}/categories`);

    container.innerHTML = `
      <h2 class="mb-6" style="font-family:'Outfit';">Club Settings & Event Categories</h2>
      
      <div class="glass mb-8" style="padding:20px; border-radius:var(--radius-md);">
        <h3 class="mb-3">Customize Club Branding</h3>
        <form id="club-branding-form">
          <div class="input-group">
            <label for="settings-club-name">Club Display Name</label>
            <input type="text" id="settings-club-name" value="${club.name}" required>
          </div>
          <div class="input-group">
            <label for="settings-club-desc">Club Description</label>
            <textarea id="settings-club-desc" rows="3">${club.description || ''}</textarea>
          </div>
          <div class="input-group">
            <label for="settings-club-logo">Logo URL</label>
            <input type="text" id="settings-club-logo" value="${club.logo_url || ''}" placeholder="https://...">
          </div>
          <button type="submit" class="btn primary-btn mt-2">Save Settings</button>
        </form>
      </div>

      <div class="glass" style="padding:20px; border-radius:var(--radius-md);">
        <h3 class="mb-2">Custom Event Categories</h3>
        <p class="text-secondary text-xs mb-4">Configure custom categories that can be assigned to new occasions.</p>
        
        <form id="add-category-form" style="display:flex; gap:10px; align-items:flex-end; flex-wrap:wrap;">
          <div class="input-group" style="flex:2; margin-bottom:0; min-width:180px;">
            <label for="cat-new-name">Category Label</label>
            <input type="text" id="cat-new-name" placeholder="e.g. Award Ceremony" required>
          </div>
          <div class="input-group" style="flex:1; margin-bottom:0; min-width:80px;">
            <label for="cat-new-color">Theme Color</label>
            <input type="color" id="cat-new-color" value="#6B6B7A" style="padding: 4px; height: 38px;">
          </div>
          <button type="submit" class="btn primary-btn" style="height:38px;"><i data-lucide="plus"></i> Add</button>
        </form>

        <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:20px;">
          ${categories.length === 0 ? `<p class="text-secondary text-xs">No custom categories configured yet. Using defaults.</p>` : 
            categories.map(c => `
              <div class="glass" style="padding:6px 12px; border-radius:4px; display:flex; align-items:center; gap:10px; border-left:4px solid ${c.color}; background:rgba(255,255,255,0.02);">
                <span class="text-sm font-semibold">${c.name}</span>
                <button class="txt-btn delete-cat-btn" data-id="${c.id}" style="color:var(--danger-color); padding:0;"><i data-lucide="x" style="width:14px; height:14px;"></i></button>
              </div>
            `).join('')}
        </div>
      </div>
    `;
    lucide.createIcons();

    // Bind branding form
    document.getElementById('club-branding-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById('settings-club-name').value,
        description: document.getElementById('settings-club-desc').value,
        logo_url: document.getElementById('settings-club-logo').value
      };
      try {
        await executeSecureApiRequest(`/api/clubs/${platformState.profile.group_id}/settings`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showToast('Club branding saved.');
        renderAdminSettings();
      } catch (err) {}
    });

    // Bind category form
    document.getElementById('add-category-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        name: document.getElementById('cat-new-name').value,
        color: document.getElementById('cat-new-color').value
      };
      try {
        await executeSecureApiRequest(`/api/clubs/${platformState.profile.group_id}/categories`, {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        showToast('Category added.');
        renderAdminSettings();
      } catch (err) {}
    });

    // Bind category delete
    document.querySelectorAll('.delete-cat-btn').forEach(btn => {
      btn.addEventListener('click', async function() {
        const id = this.getAttribute('data-id');
        try {
          await executeSecureApiRequest(`/api/clubs/${platformState.profile.group_id}/categories/${id}`, {
            method: 'DELETE'
          });
          showToast('Category deleted.');
          renderAdminSettings();
        } catch (err) {}
      });
    });

  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to load settings panel.</p>`;
  }
}

async function renderAdminAnalytics() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const data = await executeSecureApiRequest('/api/admin/analytics');
    const clubStat = data.group_stats.find(g => Number(g.id) === Number(platformState.profile.group_id));
    const storageUsedMB = clubStat ? ((clubStat.storage_used || 0) / (1024 * 1024)).toFixed(2) : '0.00';

    container.innerHTML = `
      <h2 class="mb-6" style="font-family:'Outfit';">Club Analytics</h2>
      
      <div class="grid mb-6" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:20px;">
        <div class="glass card text-center" style="padding:20px; border-radius:var(--radius-md);">
          <h3>Event Volume</h3>
          <span style="font-size:2.2rem; font-weight:800; font-family:'Outfit'; color:var(--accent-color);">${data.summary.occasions}</span>
          <p class="text-xs text-secondary mt-1">Total published occasions</p>
        </div>
        <div class="glass card text-center" style="padding:20px; border-radius:var(--radius-md);">
          <h3>Photos Count</h3>
          <span style="font-size:2.2rem; font-weight:800; font-family:'Outfit'; color:var(--accent-color);">${data.summary.attachments}</span>
          <p class="text-xs text-secondary mt-1">Files uploaded</p>
        </div>
        <div class="glass card text-center" style="padding:20px; border-radius:var(--radius-md);">
          <h3>Reactions Received</h3>
          <span style="font-size:2.2rem; font-weight:800; font-family:'Outfit'; color:var(--accent-color);">${data.summary.reactions}</span>
          <p class="text-xs text-secondary mt-1">Likes on club content</p>
        </div>
        <div class="glass card text-center" style="padding:20px; border-radius:var(--radius-md);">
          <h3>Total Storage Used</h3>
          <span style="font-size:1.8rem; font-weight:800; font-family:'Outfit'; color:var(--accent-color);">${storageUsedMB} MB</span>
          <p class="text-xs text-secondary mt-1">Of 5.0 GB Quota</p>
        </div>
      </div>

      <div class="glass mb-8" style="padding:20px; border-radius:var(--radius-md);">
        <h3 class="mb-4">Club Activity Comparison</h3>
        <div class="progress-bar-container" style="width:100%; height:200px; display:flex; align-items:flex-end; gap:20px; padding-top:30px; border-bottom:1px solid var(--glass-border);">
          ${data.group_stats.map(g => {
            const used = g.storage_used || 0;
            const quota = 5368709120;
            const pct = Math.max(5, Math.min(100, (used / quota) * 100));
            return `
              <div style="flex:1; display:flex; flex-direction:column; align-items:center; gap:8px;">
                <div style="background:var(--accent-color); width:24px; height:${pct * 1.5}px; border-radius:4px 4px 0 0; box-shadow:0 0 15px rgba(255,100,100,0.3);"></div>
                <span class="text-xxs truncate" style="max-width:80px; font-weight:bold;">${g.name}</span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
    lucide.createIcons();
  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to compile analytics metrics.</p>`;
  }
}

async function renderAdminAuditLog() {
  const container = document.getElementById('admin-subpage-viewport');
  try {
    const list = await executeSecureApiRequest('/api/admin/audit-log');
    
    container.innerHTML = `
      <h2 class="mb-6" style="font-family:'Outfit';">Audit Action History</h2>
      <div class="table-panel glass" style="padding:20px; border-radius:var(--radius-md); overflow-x:auto;">
        <h3 class="mb-3">Log Operations</h3>
        ${list.length === 0 ? `<p class="text-secondary text-sm">No operations logged yet.</p>` : `
          <table class="admin-table">
            <thead>
              <tr>
                <th>Actor</th>
                <th>Operation</th>
                <th>Target Element</th>
                <th>Date & Time</th>
                <th>IP Address</th>
              </tr>
            </thead>
            <tbody>
              ${list.map(l => {
                let details = '';
                try {
                  const meta = JSON.parse(l.metadata || '{}');
                  details = Object.entries(meta).map(([k,v]) => `${k}:${v}`).join(', ');
                } catch(e){}
                return `
                  <tr>
                    <td><strong>@${l.actor_handle || 'System'}</strong></td>
                    <td><span class="badge" style="background:rgba(255,255,255,0.05);">${l.action}</span></td>
                    <td><span class="text-xs text-secondary">${l.entity_type || ''} ${l.entity_id || ''} ${details ? `(${details})` : ''}</span></td>
                    <td>${new Date(l.created_at).toLocaleString()}</td>
                    <td><code class="text-xs">${l.ip_address || 'local'}</code></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        `}
      </div>
    `;
    lucide.createIcons();
  } catch (err) {
    container.innerHTML = `<p class="text-danger">Failed to load audit logs.</p>`;
  }
}

// // Lightbox Modal functions
function displayLightbox(index) {
  platformState.currentAttachmentIndex = index;
  const attachment = platformState.currentAttachments[index];
  if (!attachment) return;

  const lightbox = document.getElementById('lightbox');
  const img = document.getElementById('lightbox-img');
  const video = document.getElementById('lightbox-video');

  const path = attachment.hosting_type === 'local' ? `/uploads/${attachment.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${attachment.file_location}`;

  if (attachment.mime_category === 'video') {
    img.classList.add('hidden');
    video.src = path;
    video.classList.remove('hidden');
  } else {
    video.classList.add('hidden');
    img.src = path;
    img.classList.remove('hidden');
  }

  // Sidebar Metadata
  document.getElementById('lightbox-uploader').innerText = `@${attachment.uploader_handle || 'photographer'}`;
  document.getElementById('lightbox-date').innerText = new Date(attachment.created_at).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });

  // Render Keywords
  let kwList = [];
  try {
    kwList = JSON.parse(attachment.keywords || '[]');
  } catch {}

  // Check if owner/admin/respective club member to render Edit & Delete buttons
  const isUploader = platformState.profile && (Number(platformState.profile.id) === Number(attachment.uploader_id));
  const isRespectiveClubMember = platformState.profile && (platformState.profile.access_level === 'Club Member' && platformState.profile.group_id === attachment.occasion_group_id);
  const isAdmin = platformState.profile && (platformState.profile.access_level === 'Admin');

  let editBtnHtml = '';
  if (isAdmin || isUploader || isRespectiveClubMember) {
    editBtnHtml = `
      <div style="display:flex; gap:8px; align-items:center; margin-top: 4px; float: right;">
        <button class="txt-btn" id="btn-edit-media" style="font-size: 0.8rem;">Edit Info</button>
        <button class="txt-btn" id="btn-delete-media" style="color: var(--danger-color); font-size: 0.8rem;">Delete</button>
      </div>
    `;
  }
  
  // Render details area dynamically
  const locationHtml = attachment.location 
    ? `<div class="lightbox-location" style="display: flex; align-items: center; gap: 4px; font-size: 0.85rem; color: var(--accent-color); font-weight: 500; margin-top: 8px;">
         <i data-lucide="map-pin" style="width: 14px; height: 14px;"></i>
         <span>${attachment.location}</span>
       </div>`
    : '';

  const descriptionHtml = attachment.description
    ? `<p class="lightbox-description" style="font-size: 0.9rem; color: var(--text-secondary); line-height: 1.5; margin-top: 8px; margin-bottom: 8px;">
         ${attachment.description}
       </p>`
    : '';

  const metaArea = document.querySelector('.attachment-meta');
  metaArea.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; width:100%; margin-bottom: 6px; gap: 10px;">
      <h3 id="lightbox-title" style="word-break: break-all; font-size: 1.15rem; max-width: 65%;">${attachment.custom_title || attachment.original_filename}</h3>
      ${editBtnHtml}
    </div>
    ${locationHtml}
    ${descriptionHtml}
    <div class="keywords-chips" id="lightbox-keywords" style="margin-top: 8px;">
      ${kwList.map(k => `<span class="chip">${k}</span>`).join('')}
    </div>
  `;

  // Bind In-Place Editor
  const editBtn = document.getElementById('btn-edit-media');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      metaArea.innerHTML = `
        <div class="input-group" style="margin-bottom:8px; width:100%;">
          <label style="font-size:0.75rem; font-weight:600;">Title</label>
          <input type="text" id="edit-media-title" value="${attachment.custom_title || attachment.original_filename}" style="padding: 6px; font-size:0.85rem; width:100%; background:var(--bg-secondary); border:1px solid var(--glass-border); border-radius:4px; color:var(--text-primary);">
        </div>
        <div class="input-group" style="margin-bottom:8px; width:100%;">
          <label style="font-size:0.75rem; font-weight:600;">Description</label>
          <textarea id="edit-media-description" rows="2" style="padding: 6px; font-size:0.85rem; width:100%; background:var(--bg-secondary); border:1px solid var(--glass-border); border-radius:4px; color:var(--text-primary); resize:vertical;">${attachment.description || ''}</textarea>
        </div>
        <div class="input-group" style="margin-bottom:8px; width:100%;">
          <label style="font-size:0.75rem; font-weight:600;">📍 Location</label>
          <input type="text" id="edit-media-location" value="${attachment.location || ''}" style="padding: 6px; font-size:0.85rem; width:100%; background:var(--bg-secondary); border:1px solid var(--glass-border); border-radius:4px; color:var(--text-primary);">
        </div>
        <div class="input-group" style="margin-bottom:12px; width:100%;">
          <label style="font-size:0.75rem; font-weight:600;">Keywords (comma separated)</label>
          <input type="text" id="edit-media-keywords" value="${kwList.join(', ')}" style="padding: 6px; font-size:0.85rem; width:100%; background:var(--bg-secondary); border:1px solid var(--glass-border); border-radius:4px; color:var(--text-primary);">
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn primary-btn" id="btn-save-media-edit" style="padding: 6px 12px; font-size:0.8rem; border-radius:4px;">Save</button>
          <button class="btn secondary-btn" id="btn-cancel-media-edit" style="padding: 6px 12px; font-size:0.8rem; border-radius:4px;">Cancel</button>
        </div>
      `;
      
      document.getElementById('btn-cancel-media-edit').addEventListener('click', () => {
        displayLightbox(platformState.currentAttachmentIndex);
      });

      document.getElementById('btn-save-media-edit').addEventListener('click', async () => {
        const newTitle = document.getElementById('edit-media-title').value;
        const newDesc = document.getElementById('edit-media-description').value;
        const newLoc = document.getElementById('edit-media-location').value;
        const newKws = document.getElementById('edit-media-keywords').value.split(',').map(s => s.trim()).filter(Boolean);
        
        try {
          const updated = await executeSecureApiRequest(`/api/attachments/${attachment.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              custom_title: newTitle,
              description: newDesc,
              location: newLoc,
              keywords: JSON.stringify(newKws)
            })
          });
          
          platformState.currentAttachments[platformState.currentAttachmentIndex].custom_title = updated.custom_title;
          platformState.currentAttachments[platformState.currentAttachmentIndex].description = updated.description;
          platformState.currentAttachments[platformState.currentAttachmentIndex].location = updated.location;
          platformState.currentAttachments[platformState.currentAttachmentIndex].keywords = updated.keywords;
          
          showToast('Media details updated successfully');
          displayLightbox(platformState.currentAttachmentIndex); // reload view
          
          // Refresh underlying grids
          if (platformState.activeRoute.startsWith('#/occasions/')) {
            loadMediaForOccasion().then(renderMediaGrid);
          } else if (platformState.activeRoute === '#/discover-me') {
            renderDiscoverMePage();
          } else if (platformState.activeRoute === '#/familier') {
            showFamilierMatches();
          } else if (platformState.activeRoute === '#/dashboard') {
            showPersonalDashboard();
          }
        } catch (err) {}
      });
    });
  }

  // Bind Delete Attachment button
  const deleteBtn = document.getElementById('btn-delete-media');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (confirm('Are you sure you want to permanently delete this photo?')) {
        try {
          await executeSecureApiRequest(`/api/attachments/${attachment.id}`, { method: 'DELETE' });
          showToast('Attachment deleted successfully');
          const video = document.getElementById('lightbox-video');
          video.pause();
          video.src = '';
          document.getElementById('lightbox').classList.add('hidden'); // Close lightbox
          
          // Refresh underlying grids
          if (platformState.activeRoute.startsWith('#/occasions/')) {
            loadMediaForOccasion().then(renderMediaGrid);
          } else if (platformState.activeRoute === '#/discover-me') {
            renderDiscoverMePage();
          } else if (platformState.activeRoute === '#/familier') {
            showFamilierMatches();
          } else if (platformState.activeRoute === '#/dashboard') {
            showPersonalDashboard();
          }
        } catch (err) {}
      }
    });
  }

  // Handle Like/Unlike & bookmark active state icons
  const likeIcon = document.getElementById('like-icon');
  const bookmarkIcon = document.getElementById('bookmark-icon');
  
  if (attachment.has_reacted) {
    likeIcon.classList.add('active');
  } else {
    likeIcon.classList.remove('active');
  }
  document.getElementById('like-count').innerText = attachment.reaction_count || 0;

  if (attachment.has_bookmarked) {
    bookmarkIcon.classList.add('active');
  } else {
    bookmarkIcon.classList.remove('active');
  }

  // Load comments
  loadCommentsForAttachment(attachment.id);

  // Load tagged users
  loadTagsForAttachment(attachment.id);

  // Trigger dropdown selector for tagging profiles if logged in
  populateTagDropdown();

  lightbox.classList.remove('hidden');
}

async function displayLightboxById(mediaId) {
  try {
    const attachment = await executeSecureApiRequest(`/api/attachments/${mediaId}`);
    platformState.currentAttachments = [attachment];
    displayLightbox(0);
  } catch (err) {}
}

function displayDashboardLightbox(type, index) {
  if (type === 'bookmarks') {
    platformState.currentAttachments = platformState.dashboardBookmarks;
  } else if (type === 'likes') {
    platformState.currentAttachments = platformState.dashboardLikes;
  }
  displayLightbox(index);
}

async function loadCommentsForAttachment(mediaId) {
  const listEl = document.getElementById('lightbox-comments-list');
  listEl.innerHTML = '<div class="small-spinner"></div>';
  try {
    const list = await executeSecureApiRequest(`/api/attachments/${mediaId}/feedbacks`);
    if (list.length === 0) {
      listEl.innerHTML = '<p class="text-center py-2 text-xs text-muted">No remarks yet</p>';
      return;
    }
    listEl.innerHTML = list.map(c => `
      <div class="comment-item">
        <div>
          <span class="comment-handle">@${c.profile_handle}:</span>
          <span class="comment-text">${c.content_text}</span>
        </div>
      </div>
    `).join('');
  } catch {
    listEl.innerHTML = '';
  }
}

async function loadTagsForAttachment(mediaId) {
  const container = document.getElementById('lightbox-tagged-list');
  container.innerHTML = '';
  try {
    const tags = await executeSecureApiRequest(`/api/attachments/${mediaId}/tags`);
    container.innerHTML = tags.map(t => `<span class="tagged-tag">@${t.handle}</span>`).join('');
  } catch {}
}

async function populateTagDropdown() {
  const select = document.getElementById('tag-friend-select');
  if (!platformState.profile) {
    document.getElementById('tag-friend-trigger').style.display = 'none';
    return;
  }
  document.getElementById('tag-friend-trigger').style.display = 'inline-block';
  
  try {
    const profiles = await executeSecureApiRequest('/api/profiles');
    select.innerHTML = '<option value="">Tag someone...</option>' + 
      profiles.map(p => `<option value="${p.id}">@${p.handle}</option>`).join('');
  } catch {}
}

// // Action buttons: Like, Bookmark, Comment, Download, Tag
// // Like / unlike attachment click
document.getElementById('btn-react-like').addEventListener('click', async () => {
  if (!platformState.profile) {
    showToast('Please login to react to photos', 'error');
    return;
  }
  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];
  try {
    const res = await executeSecureApiRequest(`/api/attachments/${att.id}/react`, { method: 'POST' });
    att.has_reacted = res.reacted;
    att.reaction_count = res.reacted ? (att.reaction_count || 0) + 1 : Math.max(0, (att.reaction_count || 0) - 1);
    
    // Refresh Lightbox Stats
    document.getElementById('like-count').innerText = att.reaction_count;
    const icon = document.getElementById('like-icon');
    if (res.reacted) icon.classList.add('active');
    else icon.classList.remove('active');
  } catch {}
});

// Bookmark toggle
document.getElementById('btn-bookmark').addEventListener('click', async () => {
  if (!platformState.profile) {
    showToast('Please login to bookmark photos', 'error');
    return;
  }
  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];
  try {
    const res = await executeSecureApiRequest(`/api/attachments/${att.id}/bookmark`, { method: 'POST' });
    att.has_bookmarked = res.bookmarked;
    
    const icon = document.getElementById('bookmark-icon');
    if (res.bookmarked) icon.classList.add('active');
    else icon.classList.remove('active');
    showToast(res.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks');
  } catch {}
});

// Post comment
document.getElementById('comment-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!platformState.profile) {
    showToast('Please login to comment', 'error');
    return;
  }
  const input = document.getElementById('comment-input');
  const text = input.value;
  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];

  try {
    const comment = await executeSecureApiRequest(`/api/attachments/${att.id}/feedbacks`, {
      method: 'POST',
      body: JSON.stringify({ content_text: text })
    });
    input.value = '';
    loadCommentsForAttachment(att.id);
    showToast('Remark posted successfully');
  } catch {}
});

// Download watermarked
document.getElementById('btn-download-watermarked').addEventListener('click', () => {
  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];
  if (!att) return;

  const url = `/api/attachments/${att.id}/download${platformState.token ? `?authorization=Bearer ${platformState.token}` : ''}`;
  
  // Trigger file download
  const link = document.createElement('a');
  link.href = url;
  link.download = `lenslocker_${att.original_filename}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
});

// Tag Profile Selector
document.getElementById('tag-friend-trigger').addEventListener('click', () => {
  document.getElementById('tag-friend-search-box').classList.toggle('hidden');
});

document.getElementById('tag-friend-select').addEventListener('change', async (e) => {
  const targetId = parseInt(e.target.value);
  if (!targetId) return;

  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];
  try {
    await executeSecureApiRequest(`/api/attachments/${att.id}/tag-profile`, {
      method: 'POST',
      body: JSON.stringify({ target_profile_id: targetId })
    });
    showToast('User tagged successfully');
    document.getElementById('tag-friend-search-box').classList.add('hidden');
    loadTagsForAttachment(att.id);
  } catch {}
});

// Share Button & QR display
document.getElementById('btn-share-attachment').addEventListener('click', () => {
  const att = platformState.currentAttachments[platformState.currentAttachmentIndex];
  const url = `${window.location.origin}/#/media/${att.id}`;
  
  document.getElementById('share-link-input').value = url;
  
  // Dynamic QR Code generated via free Google Chart QR API
  const qrContainer = document.getElementById('share-qr-container');
  qrContainer.innerHTML = `<img src="https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(url)}" alt="QR Code">`;

  document.getElementById('share-modal').classList.remove('hidden');
});

// // Lightbox Overlay navigation & close
document.getElementById('lightbox-close-btn').addEventListener('click', () => {
  const video = document.getElementById('lightbox-video');
  video.pause();
  video.src = '';
  document.getElementById('lightbox').classList.add('hidden');
});

document.getElementById('lightbox-next-btn').addEventListener('click', () => {
  if (platformState.currentAttachmentIndex < platformState.currentAttachments.length - 1) {
    displayLightbox(platformState.currentAttachmentIndex + 1);
  }
});

document.getElementById('lightbox-prev-btn').addEventListener('click', () => {
  if (platformState.currentAttachmentIndex > 0) {
    displayLightbox(platformState.currentAttachmentIndex - 1);
  }
});

// // Forms & Modals toggle listeners
// // General close triggers
document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      // Don't close if it is the auth modal and user is not authenticated
      if (backdrop.id === 'auth-modal' && !platformState.token) {
        return;
      }
      backdrop.classList.add('hidden');
      // Pause video if selfie modal is closed
      if (backdrop.id === 'selfie-modal') {
        const videoEl = document.getElementById('selfie-video');
        const stream = videoEl ? videoEl.srcObject : null;
        if (stream) {
          stream.getTracks().forEach(track => track.stop());
        }
      }
    }
  });
});

document.querySelectorAll('.modal-close-btn, #upload-cancel-btn, #btn-cancel-selfie').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.modal-backdrop').forEach(m => {
      // Don't close auth modal if user is not authenticated
      if (m.id === 'auth-modal' && !platformState.token) {
        return;
      }
      m.classList.add('hidden');
    });
    const videoEl = document.getElementById('selfie-video');
    const stream = videoEl ? videoEl.srcObject : null;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }
  });
});

// Auth form Tab Toggle
document.getElementById('tab-login-btn').addEventListener('click', () => {
  document.getElementById('tab-login-btn').classList.add('active');
  document.getElementById('tab-register-btn').classList.remove('active');
  document.getElementById('login-form').classList.remove('hidden');
  document.getElementById('register-form').classList.add('hidden');
});

document.getElementById('tab-register-btn').addEventListener('click', () => {
  document.getElementById('tab-register-btn').classList.add('active');
  document.getElementById('tab-login-btn').classList.remove('active');
  document.getElementById('register-form').classList.remove('hidden');
  document.getElementById('login-form').classList.add('hidden');
});

// Submit Login
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const identity = document.getElementById('login-identity').value.trim();
  const pass = document.getElementById('login-password').value;
  
  try {
    const res = await executeSecureApiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identity, password: pass })
    });

    platformState.token = res.token;
    platformState.profile = res.profile;
    sessionStorage.setItem('token', res.token);
    sessionStorage.setItem('profile', JSON.stringify(res.profile));

    document.getElementById('auth-modal').classList.add('hidden');
    showToast(`Welcome back, @${res.profile.handle}!`);
    
    initSockets();
    router();
  } catch (err) {}
});

// Submit Register
document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const handle = document.getElementById('reg-handle').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const pass = document.getElementById('reg-password').value;
  const role = document.getElementById('reg-role').value;
  const group = document.getElementById('reg-group').value;
  const adminKey = document.getElementById('reg-admin-key').value;

  // Client-side check: role key required if privileged role selected
  if ((role === 'Admin' || role === 'Photographer' || role === 'Club Member') && !adminKey) {
    showToast('Please enter the Role Authorization Key to register for this role.', 'error');
    return;
  }

  // Client-side check: club selection required for Club Member and Admin
  if ((role === 'Club Member' || role === 'Admin') && !group) {
    showToast('Please select an Associated Society / Club.', 'error');
    return;
  }

  try {
    const res = await executeSecureApiRequest('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        handle,
        email_address: email,
        password: pass,
        access_level: role,
        group_id: group || null,
        admin_key: adminKey
      })
    });

    platformState.token = res.token;
    platformState.profile = res.profile;
    sessionStorage.setItem('token', res.token);
    sessionStorage.setItem('profile', JSON.stringify(res.profile));

    document.getElementById('auth-modal').classList.add('hidden');
    showToast('Profile created successfully!');
    
    initSockets();
    router();
  } catch (err) {}
});

// Create Occasion Submission
document.getElementById('create-occasion-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('occ-title').value;
  const summary = document.getElementById('occ-summary').value;
  const event_date = document.getElementById('occ-date').value;
  const theme_category = document.getElementById('occ-category').value;
  const group_id = document.getElementById('occ-group-select').value;
  const restricted = document.getElementById('occ-restricted').value;
  const banner_url = document.getElementById('occ-banner-url').value;

  try {
    await executeSecureApiRequest('/api/occasions', {
      method: 'POST',
      body: JSON.stringify({
        title,
        summary,
        event_date,
        theme_category,
        group_id,
        restricted: parseInt(restricted),
        banner_url
      })
    });

    document.getElementById('create-occasion-modal').classList.add('hidden');
    showToast('Occasion launched successfully');
    
    // Reset form
    document.getElementById('create-occasion-form').reset();
    
    // Reload occasions list
    if (platformState.activeRoute === '#/occasions' || platformState.activeRoute === '#/') {
      renderOccasionsPage();
    }
  } catch (err) {}
});

// Create Gallery Submission
document.getElementById('create-gallery-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('gal-title').value;
  const summary = document.getElementById('gal-summary').value;
  const restricted = document.getElementById('gal-restricted').value;

  try {
    await executeSecureApiRequest(`/api/occasions/${platformState.currentOccasion.id}/galleries`, {
      method: 'POST',
      body: JSON.stringify({
        title,
        summary,
        restricted: parseInt(restricted)
      })
    });

    document.getElementById('create-gallery-modal').classList.add('hidden');
    showToast('Sub-gallery created successfully');
    
    document.getElementById('create-gallery-form').reset();
    
    // Refresh detail page
    router();
  } catch (err) {}
});

// // Selfie Face ID Enrollment modal capture
function displaySelfieEnrollmentModal() {
  document.getElementById('selfie-modal').classList.remove('hidden');
  startSelfieEnrollment();
}

// // Drag & Drop Bulk Uploader logic
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');

dropZone.addEventListener('click', () => fileInput.click());

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('dragover');
});

dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  handleSelectedFiles(e.dataTransfer.files);
});

fileInput.addEventListener('change', (e) => {
  handleSelectedFiles(e.target.files);
});

async function handleSelectedFiles(files) {
  if (files.length === 0) return;

  const previewGrid = document.getElementById('preview-grid');
  const uploadStartBtn = document.getElementById('upload-start-btn');
  const processingMsg = document.getElementById('upload-processing-msg');
  
  processingMsg.classList.remove('hidden');

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    
    // Skip if already in selection queue
    if (platformState.selectedUploadFiles.some(f => f.file.name === file.name && f.file.size === file.size)) {
      continue;
    }

    const fileId = 'upload_' + Math.floor(Math.random() * 1000000);
    const tempUrl = URL.createObjectURL(file);

    // Compute checksum (SHA-256) in main thread using browser SubtleCrypto
    let checksum = null;
    try {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      checksum = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (err) {
      console.warn('SubtleCrypto checksum calculation failed:', err);
    }

    // Auto smart tagging suggestion using TF.js
    let suggested = [];
    let faceEmbeddings = [];
    if (file.type.startsWith('image/')) {
      try {
        suggested = await generateAutoKeywords(file);
        faceEmbeddings = await extractFaceVectors(file);
      } catch (err) {
        console.warn('Smart keyword/face extraction error:', err);
      }
    }

    platformState.selectedUploadFiles.push({
      file,
      id: fileId,
      checksum,
      keywords: suggested,
      faceEmbeddings,
      customTitle: file.name.replace(/\.[^/.]+$/, ""), // Strip file extension as default custom title
      description: '',
      location: '',
      progress: 0,
      tempUrl
    });
  }

  processingMsg.classList.add('hidden');

  // Render Upload Previews Queue
  renderUploadPreviews();
  
  if (platformState.selectedUploadFiles.length > 0) {
    uploadStartBtn.removeAttribute('disabled');
  }
}

function renderUploadPreviews() {
  const container = document.getElementById('preview-grid');
  container.innerHTML = platformState.selectedUploadFiles.map(f => {
    const isVideo = f.file.type.startsWith('video/');
    const previewSrc = isVideo ? 'https://images.unsplash.com/photo-1536240478700-b869070f9279?q=80&w=200' : f.tempUrl;
    
    return `
      <div class="preview-card glass" id="preview-card-${f.id}">
        <img src="${previewSrc}" alt="Thumbnail" class="preview-thumbnail">
        <div class="preview-details">
          <div class="input-group" style="margin-bottom:4px; gap:2px; width: 100%;">
            <input type="text" class="preview-title-input" data-id="${f.id}" value="${f.customTitle}" placeholder="Custom Title" style="padding: 4px 8px; font-size:0.75rem; background: var(--bg-primary); border: 1px solid var(--glass-border); border-radius: 4px; width: 100%; color: var(--text-primary);">
          </div>
          <div class="input-group" style="margin-bottom:4px; gap:2px; width: 100%;">
            <input type="text" class="preview-description-input" data-id="${f.id}" value="${f.description}" placeholder="Description" style="padding: 4px 8px; font-size:0.75rem; background: var(--bg-primary); border: 1px solid var(--glass-border); border-radius: 4px; width: 100%; color: var(--text-primary);">
          </div>
          <div class="input-group" style="margin-bottom:4px; gap:2px; width: 100%;">
            <input type="text" class="preview-location-input" data-id="${f.id}" value="${f.location}" placeholder="📍 Location" style="padding: 4px 8px; font-size:0.75rem; background: var(--bg-primary); border: 1px solid var(--glass-border); border-radius: 4px; width: 100%; color: var(--text-primary);">
          </div>
          <div class="input-group" style="margin-bottom:0; gap:2px; width: 100%;">
            <input type="text" class="preview-keywords-input" data-id="${f.id}" value="${f.keywords.join(', ')}" placeholder="Manual Hashtags (comma separated)" style="padding: 4px 8px; font-size:0.75rem; background: var(--bg-primary); border: 1px solid var(--glass-border); border-radius: 4px; width: 100%; color: var(--text-primary);">
          </div>
          <div class="progress-bar-container" style="margin-top: 6px;">
            <div class="progress-bar" id="progress-bar-${f.id}"></div>
          </div>
        </div>
        <button class="txt-btn remove-preview-btn" data-id="${f.id}">&times;</button>
      </div>
    `;
  }).join('');

  // Bind key inputs and remove buttons
  document.querySelectorAll('.remove-preview-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      platformState.selectedUploadFiles = platformState.selectedUploadFiles.filter(f => f.id !== id);
      renderUploadPreviews();
      if (platformState.selectedUploadFiles.length === 0) {
        document.getElementById('upload-start-btn').setAttribute('disabled', 'true');
      }
    });
  });

  document.querySelectorAll('.preview-title-input').forEach(input => {
    input.addEventListener('input', (e) => {
      const id = input.getAttribute('data-id');
      const item = platformState.selectedUploadFiles.find(f => f.id === id);
      item.customTitle = e.target.value;
    });
  });

  document.querySelectorAll('.preview-description-input').forEach(input => {
    input.addEventListener('input', (e) => {
      const id = input.getAttribute('data-id');
      const item = platformState.selectedUploadFiles.find(f => f.id === id);
      item.description = e.target.value;
    });
  });

  document.querySelectorAll('.preview-location-input').forEach(input => {
    input.addEventListener('input', (e) => {
      const id = input.getAttribute('data-id');
      const item = platformState.selectedUploadFiles.find(f => f.id === id);
      item.location = e.target.value;
    });
  });

  document.querySelectorAll('.preview-keywords-input').forEach(input => {
    input.addEventListener('input', (e) => {
      const id = input.getAttribute('data-id');
      const item = platformState.selectedUploadFiles.find(f => f.id === id);
      item.keywords = e.target.value.split(/[\s,]+/).map(s => s.trim().replace(/^#/, '')).filter(Boolean);
    });
  });
}

// Trigger Batch Upload
document.getElementById('upload-start-btn').addEventListener('click', async () => {
  const occasionId = document.getElementById('upload-occasion-select').value;
  const galleryId = document.getElementById('upload-gallery-select').value;
  const startBtn = document.getElementById('upload-start-btn');
  const cancelBtn = document.getElementById('upload-cancel-btn');

  startBtn.setAttribute('disabled', 'true');
  cancelBtn.setAttribute('disabled', 'true');

  for (const item of platformState.selectedUploadFiles) {
    const formData = new FormData();
    formData.append('mediaFile', item.file);
    formData.append('occasion_id', occasionId);
    if (galleryId) formData.append('gallery_id', galleryId);
    formData.append('keywords', JSON.stringify(item.keywords));
    formData.append('custom_title', item.customTitle || item.file.name);
    formData.append('description', item.description || '');
    formData.append('location', item.location || '');
    if (item.checksum) formData.append('file_checksum', item.checksum);
    if (item.faceEmbeddings.length > 0) {
      formData.append('face_embeddings', JSON.stringify(item.faceEmbeddings));
    }

    try {
      const bar = document.getElementById(`progress-bar-${item.id}`);
      
      // Upload using XMLHttpRequest to monitor progress
      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/attachments/upload');
        if (platformState.token) {
          xhr.setRequestHeader('Authorization', `Bearer ${platformState.token}`);
        }
        
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable) {
            const pct = (e.loaded / e.total) * 100;
            if (bar) bar.style.width = `${pct}%`;
          }
        });

        xhr.addEventListener('load', () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            const resData = JSON.parse(xhr.responseText || '{}');
            reject(new Error(resData.error || `Upload failed with status ${xhr.status}`));
          }
        });

        xhr.addEventListener('error', () => reject(new Error('Network upload error')));
        xhr.send(formData);
      });

      // Clear preview card
      document.getElementById(`preview-card-${item.id}`)?.remove();
    } catch (err) {
      showToast(`${item.file.name}: ${err.message}`, 'error');
    }
  }

  showToast('Bulk uploading queue complete');
  
  // Reset selection list
  platformState.selectedUploadFiles = [];
  document.getElementById('upload-modal').classList.add('hidden');
  startBtn.removeAttribute('disabled');
  cancelBtn.removeAttribute('disabled');

  // Reload detail page gallery grid
  router();
});

// Bell icon dropdown toggle
document.getElementById('bell-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('bell-dropdown').classList.toggle('hidden');
});

// Mark all as read click
document.getElementById('mark-all-read-btn').addEventListener('click', async () => {
  try {
    await executeSecureApiRequest('/api/broadcasts/mark-read', { method: 'POST' });
    platformState.broadcasts.forEach(b => b.status_read = 1);
    updateBroadcastBadge();
    renderBroadcastList();
    showToast('All alerts marked read');
  } catch {}
});

// Floating Back to Top Button
const bttBtn = document.getElementById('back-to-top-btn');
window.addEventListener('scroll', () => {
  if (window.scrollY > 400) {
    bttBtn.classList.remove('hidden');
  } else {
    bttBtn.classList.add('hidden');
  }
});
bttBtn.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Document Click listener to close floating dropdowns
document.addEventListener('click', () => {
  document.getElementById('bell-dropdown')?.classList.add('hidden');
  const userDrop = document.getElementById('user-menu-dropdown');
  if (userDrop) userDrop.classList.add('hidden');
});

// Init router routing
document.getElementById('nav-logo')?.addEventListener('click', () => {
  window.location.hash = '#/occasions';
});
window.addEventListener('hashchange', router);

// Expose functions globally for dynamic HTML inline event handlers
window.displayLightbox = displayLightbox;
window.displaySelfieEnrollmentModal = displaySelfieEnrollmentModal;
window.displayAdminDashboardLightbox = displayAdminDashboardLightbox;
window.displayDashboardLightbox = displayDashboardLightbox;

// Start the app — wrapped in try-catch so nothing can prevent login from showing
try {
  initSockets();
} catch(e) { console.error('Socket init failed:', e); }

try {
  window.__appStarted = true;
  router();
} catch(e) {
  console.error('Router failed:', e);
  // Emergency fallback: show login modal
  window.__appStarted = true;
  const loader = document.querySelector('.loader-container');
  if (loader) loader.style.display = 'none';
  const modal = document.getElementById('auth-modal');
  if (modal) modal.classList.remove('hidden');
  const closeBtn = document.getElementById('auth-close-btn');
  if (closeBtn) closeBtn.style.display = 'none';
}

// // Missing Frontend View Controllers Appended Below
// // 1. Landing Page Renderer
async function renderLandingPage() {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <!-- Hero Section -->
    <div class="hero-section glass text-center" style="padding: 60px 20px; border-radius: var(--radius-lg); margin-bottom: 40px; position: relative; overflow: hidden; background: linear-gradient(135deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0.01) 100%); border: 1px solid var(--glass-border);">
      <div style="position: absolute; top: -10%; left: -10%; width: 300px; height: 300px; background: var(--accent-color); filter: blur(120px); opacity: 0.15; border-radius: 50%;"></div>
      <div style="position: absolute; bottom: -10%; right: -10%; width: 300px; height: 300px; background: #6366f1; filter: blur(120px); opacity: 0.15; border-radius: 50%;"></div>
      
      <div style="position: relative; z-index: 1;">
        <h1 style="font-size: 3rem; font-weight: 800; font-family: 'Outfit'; margin-bottom: 16px;">
          Welcome to <span class="text-gradient">LensLocker</span>
        </h1>
        <p style="color: var(--text-secondary); max-width: 600px; margin: 0 auto 30px; font-size: 1.1rem; line-height: 1.6;">
          A premium university platform to securely store, search, and relink event memories. Harness client-side AI to locate your photos instantly while preserving your absolute privacy.
        </p>
        <div style="display: flex; justify-content: center; gap: 16px; flex-wrap: wrap;">
          <a href="#/occasions" class="btn primary-btn" style="padding: 12px 28px; font-size: 1rem; border-radius: 8px; display: flex; align-items: center; gap: 8px; text-decoration: none;">
            <i data-lucide="compass"></i> Explore Occasions
          </a>
          ${platformState.profile 
            ? `<a href="#/dashboard" class="btn secondary-btn" style="padding: 12px 28px; font-size: 1rem; border-radius: 8px; display: flex; align-items: center; gap: 8px; text-decoration: none;"><i data-lucide="layout-dashboard"></i> My Dashboard</a>`
            : `<button class="btn secondary-btn" onclick="document.getElementById('auth-modal').classList.remove('hidden')" style="padding: 12px 28px; font-size: 1rem; border-radius: 8px; display: flex; align-items: center; gap: 8px;"><i data-lucide="user-plus"></i> Join Platform</button>`
          }
        </div>
      </div>
    </div>

    <!-- Features Section -->
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 24px; margin-bottom: 40px;">
      <div class="glass" style="padding: 30px; border-radius: var(--radius-md); text-align: center; border: 1px solid var(--glass-border); transition: transform 0.3s;" onmouseenter="this.style.transform='translateY(-5px)'" onmouseleave="this.style.transform='translateY(0)'">
        <div style="width: 50px; height: 50px; background: rgba(239, 68, 68, 0.1); color: var(--accent-color); border-radius: 12px; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px;">
          <i data-lucide="folders" style="width: 24px; height: 24px;"></i>
        </div>
        <h3 style="margin-bottom: 12px; font-family: 'Outfit';">Structured Occasions</h3>
        <p style="color: var(--text-secondary); font-size: 0.9rem; line-height: 1.5;">Organize media into dedicated occasions and albums based on university societies, departments, or sporting events.</p>
      </div>

      <div class="glass" style="padding: 30px; border-radius: var(--radius-md); text-align: center; border: 1px solid var(--glass-border); transition: transform 0.3s;" onmouseenter="this.style.transform='translateY(-5px)'" onmouseleave="this.style.transform='translateY(0)'">
        <div style="width: 50px; height: 50px; background: rgba(99, 102, 241, 0.1); color: #6366f1; border-radius: 12px; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px;">
          <i data-lucide="cpu" style="width: 24px; height: 24px;"></i>
        </div>
        <h3 style="margin-bottom: 12px; font-family: 'Outfit';">Client-Side AI Tagging</h3>
        <p style="color: var(--text-secondary); font-size: 0.9rem; line-height: 1.5;">Automatically generates labels and tags locally in your browser using TensorFlow.js to make all media records highly searchable.</p>
      </div>

      <div class="glass" style="padding: 30px; border-radius: var(--radius-md); text-align: center; border: 1px solid var(--glass-border); transition: transform 0.3s;" onmouseenter="this.style.transform='translateY(-5px)'" onmouseleave="this.style.transform='translateY(0)'">
        <div style="width: 50px; height: 50px; background: rgba(34, 197, 94, 0.1); color: var(--success-color); border-radius: 12px; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px;">
          <i data-lucide="eye" style="width: 24px; height: 24px;"></i>
        </div>
        <h3 style="margin-bottom: 12px; font-family: 'Outfit';">Facial Recognition Search</h3>
        <p style="color: var(--text-secondary); font-size: 0.9rem; line-height: 1.5;">Upload a single reference selfie to scan all uploaded event photos and locate yourself instantly without exposing biometric data to the cloud.</p>
      </div>
    </div>

    <!-- Recent Public Events Strip -->
    <div style="margin-bottom: 40px;">
      <div class="page-title" style="margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center;">
        <h2>Featured Public Events</h2>
        <a href="#/occasions" style="color: var(--accent-color); font-size: 0.9rem; font-weight: 600; text-decoration: none;">View All &rarr;</a>
      </div>
      <div class="occasions-grid" id="landing-events-strip">
        <div class="loader-container" style="grid-column: 1/-1;">
          <div class="small-spinner"></div>
          <p>Syncing recent events...</p>
        </div>
      </div>
    </div>
  `;
  lucide.createIcons();

  try {
    const events = await executeSecureApiRequest('/api/occasions');
    const publicEvents = events.filter(e => e.restricted === 0).slice(0, 3);
    const container = document.getElementById('landing-events-strip');
    
    if (publicEvents.length === 0) {
      container.innerHTML = `
        <div class="text-center py-12 glass" style="grid-column: 1/-1; border-radius: var(--radius-md); padding: 30px;">
          <p class="text-secondary">No public occasions have been published yet.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = publicEvents.map(o => {
      const banner = o.banner_url || 'https://images.unsplash.com/photo-1542038784456-1ea8e935640e?q=80&w=640';
      return `
        <div class="occasion-card glass" onclick="window.location.hash='#/occasions/${o.custom_slug}'" style="cursor: pointer;">
          <div class="occasion-cover-wrapper">
            <img src="${banner}" alt="${o.title}" class="occasion-cover" loading="lazy">
            <span class="restricted-badge public">
              <i data-lucide="globe" style="width: 12px; height:12px;"></i> Public
            </span>
          </div>
          <div class="occasion-details">
            <span class="occasion-category">${o.theme_category}</span>
            <h3>${o.title}</h3>
            <p class="occasion-desc">${o.summary || 'Explore the gallery of event captures.'}</p>
            <div class="occasion-meta">
              <div class="meta-item">
                <i data-lucide="calendar" style="width:14px; height:14px;"></i>
                <span>${o.event_date}</span>
              </div>
              <div class="meta-item">
                <i data-lucide="shield" style="width:14px; height:14px;"></i>
                <span>${o.group_name}</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
    lucide.createIcons();
  } catch (err) {
    const container = document.getElementById('landing-events-strip');
    if (container) {
      container.innerHTML = `
        <div class="text-center py-12 glass" style="grid-column: 1/-1; border-radius: var(--radius-md); padding: 30px;">
          <p class="text-danger">Failed to load public events strip.</p>
        </div>
      `;
    }
  }
}

// 2. Global Search Renderer
async function showSearchCatalog() {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="page-title mb-4">
      <h1>Global Search</h1>
      <p>Search across occasions, photo tags, and clubs</p>
    </div>

    <div class="glass" style="padding: 24px; border-radius: var(--radius-md); margin-bottom: 30px; border: 1px solid var(--glass-border); position: relative;">
      <div style="display: flex; gap: 12px; flex-wrap: wrap;">
        <div style="flex: 1; min-width: 250px; position: relative;">
          <input type="text" id="search-query-input" placeholder="Type keywords, categories, or handles..." autocomplete="off" style="width: 100%; padding: 12px 16px; border-radius: var(--radius-sm); background: var(--bg-primary); border: 1px solid var(--glass-border); color: var(--text-primary); font-size: 1rem;">
          <!-- Autocomplete suggestions dropdown -->
          <div id="search-autocomplete-box" class="glass hidden" style="position: absolute; top: 52px; left: 0; right: 0; z-index: 10; border-radius: var(--radius-sm); border: 1px solid var(--glass-border); max-height: 250px; overflow-y: auto; box-shadow: 0 10px 25px rgba(0,0,0,0.5);"></div>
        </div>
        
        <select id="search-type-select" style="padding: 12px; border-radius: var(--radius-sm); background: var(--bg-primary); border: 1px solid var(--glass-border); color: var(--text-primary); font-size: 0.9rem; min-width: 120px;">
          <option value="all">All Content</option>
          <option value="occasions">Occasions</option>
          <option value="attachments">Photos</option>
          <option value="groups">Clubs</option>
        </select>
        
        <button id="btn-trigger-search" class="btn primary-btn" style="padding: 12px 24px; font-size: 1rem; border-radius: 6px; display: flex; align-items: center; gap: 8px;">
          <i data-lucide="search"></i> Search
        </button>
      </div>
    </div>

    <!-- Search Results Container -->
    <div id="search-results-section" class="hidden">
      <div class="galleries-tabs" style="margin-bottom: 24px;" id="search-results-tabs">
        <button class="gallery-tab active" data-tab="all">All Matches (<span id="count-all">0</span>)</button>
        <button class="gallery-tab" data-tab="occasions">Occasions (<span id="count-occ">0</span>)</button>
        <button class="gallery-tab" data-tab="attachments">Photos (<span id="count-photos">0</span>)</button>
        <button class="gallery-tab" data-tab="groups">Clubs (<span id="count-clubs">0</span>)</button>
      </div>

      <div id="search-tab-content">
        <!-- Dyn content -->
      </div>
    </div>
  `;
  lucide.createIcons();

  const qInput = document.getElementById('search-query-input');
  const typeSelect = document.getElementById('search-type-select');
  const suggestBox = document.getElementById('search-autocomplete-box');
  const searchBtn = document.getElementById('btn-trigger-search');

  // Autocomplete logic
  let debounceTimeout = null;
  qInput.addEventListener('input', () => {
    const val = qInput.value.trim();
    clearTimeout(debounceTimeout);
    
    if (val.length < 2) {
      suggestBox.classList.add('hidden');
      return;
    }

    debounceTimeout = setTimeout(async () => {
      try {
        const list = await executeSecureApiRequest(`/api/search/suggest?q=${encodeURIComponent(val)}`);
        if (list.length === 0) {
          suggestBox.classList.add('hidden');
          return;
        }

        suggestBox.innerHTML = list.map(item => `
          <div class="autocomplete-suggestion-item" data-text="${item.text}" style="padding: 10px 16px; cursor: pointer; border-bottom: 1px solid rgba(255,255,255,0.03); display: flex; align-items: center; gap: 8px; font-size: 0.9rem;" onmouseenter="this.style.background='rgba(255,255,255,0.05)'" onmouseleave="this.style.background='none'">
            <i data-lucide="${item.type === 'occasion' ? 'compass' : 'tag'}" style="width: 14px; color: var(--accent-color);"></i>
            <span>${item.text}</span>
            <span class="text-xs text-muted" style="margin-left: auto;">${item.type}</span>
          </div>
        `).join('');
        lucide.createIcons();
        suggestBox.classList.remove('hidden');

        // Bind clicks on autocomplete items
        suggestBox.querySelectorAll('.autocomplete-suggestion-item').forEach(el => {
          el.addEventListener('click', () => {
            qInput.value = el.getAttribute('data-text');
            suggestBox.classList.add('hidden');
            performSearch();
          });
        });

      } catch (err) {}
    }, 300);
  });

  // Hide autocomplete on click outside
  document.addEventListener('click', (e) => {
    if (e.target !== qInput && e.target !== suggestBox) {
      suggestBox.classList.add('hidden');
    }
  });

  // Search execution
  const performSearch = async () => {
    const query = qInput.value.trim();
    const type = typeSelect.value;
    
    const resultsSection = document.getElementById('search-results-section');
    const contentBox = document.getElementById('search-tab-content');
    
    resultsSection.classList.remove('hidden');
    contentBox.innerHTML = `
      <div class="loader-container">
        <div class="spinner"></div>
        <p>Searching matching resources...</p>
      </div>
    `;

    try {
      const data = await executeSecureApiRequest(`/api/search?q=${encodeURIComponent(query)}&type=${type === 'all' ? '' : type}`);
      window.__searchResults = data; // Keep global copy to filter by tabs

      // Set counts
      document.getElementById('count-all').innerText = (data.occasions.length + data.attachments.length + data.groups.length);
      document.getElementById('count-occ').innerText = data.occasions.length;
      document.getElementById('count-photos').innerText = data.attachments.length;
      document.getElementById('count-clubs').innerText = data.groups.length;

      // Initial tab load (all)
      renderSearchTabContent('all');

      // Bind Tab switches
      document.querySelectorAll('#search-results-tabs .gallery-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          document.querySelectorAll('#search-results-tabs .gallery-tab').forEach(t => t.classList.remove('active'));
          tab.classList.add('active');
          renderSearchTabContent(tab.getAttribute('data-tab'));
        });
      });

    } catch (err) {
      contentBox.innerHTML = `<p class="text-danger text-center">Failed to execute search.</p>`;
    }
  };

  searchBtn.addEventListener('click', performSearch);
  qInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      suggestBox.classList.add('hidden');
      performSearch();
    }
  });
}

function renderSearchTabContent(tab = 'all') {
  const container = document.getElementById('search-tab-content');
  const data = window.__searchResults;
  if (!container || !data) return;

  let html = '';

  const renderOccasions = () => {
    if (data.occasions.length === 0) return '';
    return `
      <h3 class="mb-4">Occasions (${data.occasions.length})</h3>
      <div class="occasions-grid mb-8">
        ${data.occasions.map(o => {
          const banner = o.banner_url || 'https://images.unsplash.com/photo-1542038784456-1ea8e935640e?q=80&w=640';
          return `
            <div class="occasion-card glass" onclick="window.location.hash='#/occasions/${o.custom_slug}'" style="cursor:pointer;">
              <div class="occasion-cover-wrapper">
                <img src="${banner}" alt="${o.title}" class="occasion-cover" loading="lazy">
                <span class="restricted-badge ${o.restricted === 0 ? 'public' : ''}">
                  <i data-lucide="${o.restricted === 0 ? 'globe' : 'lock'}" style="width: 12px; height:12px;"></i>
                  ${o.restricted === 0 ? 'Public' : 'Private'}
                </span>
              </div>
              <div class="occasion-details">
                <span class="occasion-category">${o.theme_category}</span>
                <h3>${o.title}</h3>
                <p class="occasion-desc">${o.summary || 'Explore the gallery of event captures.'}</p>
                <div class="occasion-meta">
                  <div class="meta-item"><i data-lucide="calendar" style="width:14px;"></i><span>${o.event_date}</span></div>
                  <div class="meta-item"><i data-lucide="shield" style="width:14px;"></i><span>${o.group_name}</span></div>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  };

  const renderPhotos = () => {
    if (data.attachments.length === 0) return '';
    platformState.currentAttachments = data.attachments; // Store for lightbox
    return `
      <h3 class="mb-4">Photos (${data.attachments.length})</h3>
      <div class="media-masonry-grid mb-8">
        ${data.attachments.map((a, idx) => {
          const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
          return `
            <div class="media-card glass" onclick="displayLightbox(${idx})">
              <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
              <div class="media-card-overlay">
                <span class="media-card-title">${a.custom_title || a.original_filename}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  };

  const renderClubs = () => {
    if (data.groups.length === 0) return '';
    return `
      <h3 class="mb-4">Clubs (${data.groups.length})</h3>
      <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap:20px; margin-bottom: 30px;">
        ${data.groups.map(g => {
          const logo = g.logo_url || 'https://images.unsplash.com/photo-1542038784456-1ea8e935640e?q=80&w=200';
          return `
            <div class="glass" style="padding:20px; border-radius: var(--radius-md); display:flex; gap:16px; align-items:center;">
              <img src="${logo}" style="width:60px; height:60px; object-fit:cover; border-radius:50%; border:2px solid var(--accent-color);">
              <div>
                <h4 style="font-family:'Outfit'; font-size:1.1rem; margin-bottom:4px;">${g.name}</h4>
                <p class="text-xs text-secondary" style="max-height:36px; overflow:hidden;">${g.description || 'No description provided.'}</p>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  };

  if (tab === 'all') {
    if (data.occasions.length === 0 && data.attachments.length === 0 && data.groups.length === 0) {
      container.innerHTML = `<p class="text-secondary text-center py-12">No results matching your query found.</p>`;
      return;
    }
    html = renderOccasions() + renderPhotos() + renderClubs();
  } else if (tab === 'occasions') {
    html = renderOccasions() || `<p class="text-secondary text-center py-12">No matching occasions found.</p>`;
  } else if (tab === 'attachments') {
    html = renderPhotos() || `<p class="text-secondary text-center py-12">No matching photos found.</p>`;
  } else if (tab === 'groups') {
    html = renderClubs() || `<p class="text-secondary text-center py-12">No matching clubs found.</p>`;
  }

  container.innerHTML = html;
  lucide.createIcons();
}

// 3. User Profile Renderer
async function renderProfilePage(username) {
  const viewport = document.getElementById('app-viewport');
  if (!username) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Profile handle not specified.</h3></div>`;
    return;
  }

  viewport.innerHTML = `
    <div class="loader-container">
      <div class="spinner"></div>
      <p>Retrieving member profile...</p>
    </div>
  `;

  try {
    const user = await executeSecureApiRequest(`/api/users/${username}`);
    const isOwnProfile = platformState.profile && Number(platformState.profile.id) === Number(user.id);
    const avatar = user.picture_url || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?q=80&w=200';

    viewport.innerHTML = `
      <!-- Cover Header -->
      <div class="glass" style="border-radius: var(--radius-lg); overflow:hidden; margin-bottom:30px; border:1px solid var(--glass-border);">
        <div style="height:120px; background: linear-gradient(135deg, rgba(239, 68, 68, 0.4) 0%, rgba(99, 102, 241, 0.4) 100%);"></div>
        <div style="padding:24px; position:relative; display:flex; flex-wrap:wrap; gap:20px; align-items:flex-end; margin-top:-60px;">
          <div style="position:relative; width:120px; height:120px;">
            <img src="${avatar}" id="profile-avatar-img" style="width:120px; height:120px; border-radius:50%; object-fit:cover; border:4px solid var(--bg-primary); background:var(--bg-secondary);">
            ${isOwnProfile 
              ? `<button id="btn-edit-avatar-trigger" style="position:absolute; bottom:0; right:0; background:var(--accent-color); border:none; color:white; width:32px; height:32px; border-radius:50%; display:flex; align-items:center; justify-content:center; cursor:pointer; box-shadow:0 2px 10px rgba(0,0,0,0.3);"><i data-lucide="edit-2" style="width:14px; height:14px;"></i></button>`
              : ''
            }
          </div>
          <div style="flex:1; min-width:200px;">
            <h1 style="font-family:'Outfit'; margin-bottom:4px; font-size:1.8rem; display:flex; align-items:center; gap:10px;">@${user.handle}</h1>
            <p class="text-secondary text-sm">Role: <span class="badge">${user.access_level}</span></p>
            <p class="text-xs text-muted" style="margin-top:4px;">Member since ${new Date(user.created_at).toLocaleDateString([], { month: 'long', year: 'numeric' })}</p>
          </div>
          
          ${isOwnProfile 
            ? `<div style="display:flex; gap:10px;">
                <button class="btn secondary-btn" id="btn-open-pref-from-profile" style="padding:8px 16px; font-size:0.85rem;"><i data-lucide="bell"></i> Notifications</button>
                <button class="btn primary-btn" id="btn-open-face-enroll-from-profile" style="padding:8px 16px; font-size:0.85rem;"><i data-lucide="smile"></i> Face ID Setup</button>
               </div>`
            : ''
          }
        </div>
      </div>

      <!-- Main Section: Tabbed Media Grid -->
      <div>
        <div class="galleries-tabs mb-6" id="profile-media-tabs">
          <button class="gallery-tab active" data-tab="uploaded">Uploaded Photos</button>
          <button class="gallery-tab" data-tab="liked">Liked Photos</button>
          ${isOwnProfile ? `<button class="gallery-tab" data-tab="bookmarks">Bookmarks</button>` : ''}
          <button class="gallery-tab" data-tab="tagged">Tagged In</button>
        </div>

        <div class="media-masonry-grid" id="profile-media-grid">
          <!-- Dyn content -->
        </div>
      </div>

      <!-- Inplace Avatar Edit Overlay Box (Hidden by default) -->
      <div id="avatar-edit-box" class="glass hidden" style="position:fixed; top:50%; left:50%; transform:translate(-50%, -50%); z-index:100; padding:24px; border-radius:var(--radius-md); border:1px solid var(--glass-border); width:90%; max-width:400px; box-shadow:0 20px 50px rgba(0,0,0,0.5);">
        <h3 class="mb-3">Update Profile Picture</h3>
        <div class="input-group">
          <label for="edit-avatar-url-input">Avatar Image URL</label>
          <input type="text" id="edit-avatar-url-input" value="${user.picture_url || ''}" placeholder="https://unsplash.com/..." style="width:100%; padding:8px 12px; background:var(--bg-primary); border:1px solid var(--glass-border); border-radius:4px; color:var(--text-primary);">
        </div>
        <div style="display:flex; gap:10px; margin-top:16px;">
          <button class="btn primary-btn w-full" id="btn-save-avatar">Save</button>
          <button class="btn secondary-btn w-full" id="btn-cancel-avatar">Cancel</button>
        </div>
      </div>
    `;
    lucide.createIcons();

    // Bind Edit Avatar Modal triggers
    if (isOwnProfile) {
      const editBtn = document.getElementById('btn-edit-avatar-trigger');
      const box = document.getElementById('avatar-edit-box');
      const saveBtn = document.getElementById('btn-save-avatar');
      const cancelBtn = document.getElementById('btn-cancel-avatar');
      const urlInput = document.getElementById('edit-avatar-url-input');

      editBtn.addEventListener('click', () => box.classList.remove('hidden'));
      cancelBtn.addEventListener('click', () => box.classList.add('hidden'));
      saveBtn.addEventListener('click', async () => {
        try {
          await executeSecureApiRequest('/api/users/me', {
            method: 'PUT',
            body: JSON.stringify({ picture_url: urlInput.value.trim() })
          });
          showToast('Profile picture updated!');
          box.classList.add('hidden');
          router(); // Refresh entire view
        } catch (e) {}
      });

      document.getElementById('btn-open-pref-from-profile').addEventListener('click', openPreferencesModal);
      document.getElementById('btn-open-face-enroll-from-profile').addEventListener('click', displaySelfieEnrollmentModal);
    }

    // Load initial tab (uploaded)
    const loadProfileMedia = async (tabName) => {
      const grid = document.getElementById('profile-media-grid');
      grid.innerHTML = `<div class="loader-container" style="grid-column: 1/-1;"><div class="small-spinner"></div><p>Fetching photos...</p></div>`;

      try {
        const list = await executeSecureApiRequest(`/api/users/${user.handle}/media?tab=${tabName}`);
        platformState.currentAttachments = list; // Save for lightbox navigation

        if (list.length === 0) {
          grid.innerHTML = `<div class="text-center py-12" style="grid-column:1/-1;"><p class="text-secondary">No photos in this section yet.</p></div>`;
          return;
        }

        grid.innerHTML = list.map((a, idx) => {
          const path = a.hosting_type === 'local' ? `/uploads/${a.file_location}` : `https://${process.env.AWS_S3_BUCKET}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com/${a.file_location}`;
          return `
            <div class="media-card glass" onclick="displayLightbox(${idx})" style="cursor:pointer;">
              <img src="${path}" alt="${a.original_filename}" class="media-card-img" loading="lazy">
              <div class="media-card-overlay">
                <span class="media-card-title">${a.custom_title || a.original_filename}</span>
              </div>
            </div>
          `;
        }).join('');
      } catch (err) {
        grid.innerHTML = `<div class="text-center py-12" style="grid-column:1/-1;"><p class="text-danger">Failed to retrieve media grid.</p></div>`;
      }
    };

    // Bind Tabs switches
    document.querySelectorAll('#profile-media-tabs .gallery-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#profile-media-tabs .gallery-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        loadProfileMedia(tab.getAttribute('data-tab'));
      });
    });

    // Initial media load
    loadProfileMedia('uploaded');

  } catch (err) {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Error fetching profile statistics. Profile does not exist.</h3></div>`;
  }
}

// 4. Notification Preferences Modal Renderer
async function openPreferencesModal() {
  // Check if preferences modal overlay exists, if not create
  let modal = document.getElementById('preferences-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'preferences-modal';
    modal.className = 'modal-backdrop';
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
    <div class="modal-card glass scale-in" style="max-width: 450px;">
      <div class="modal-header">
        <h2>Notification Preferences</h2>
        <button class="modal-close-btn" onclick="document.getElementById('preferences-modal').classList.add('hidden')">&times;</button>
      </div>
      <div class="modal-body" id="preferences-modal-body">
        <div class="loader-container"><div class="small-spinner"></div></div>
      </div>
      <div class="modal-actions" style="margin-top:20px;">
        <button class="btn secondary-btn" onclick="document.getElementById('preferences-modal').classList.add('hidden')">Cancel</button>
        <button class="btn primary-btn" id="btn-save-preferences">Save Preferences</button>
      </div>
    </div>
  `;
  modal.classList.remove('hidden');

  try {
    const prefs = await executeSecureApiRequest('/api/users/me/preferences');
    const body = document.getElementById('preferences-modal-body');

    body.innerHTML = `
      <p class="text-sm text-secondary mb-4">Toggle how you would like to be notified about activity on your content and tags.</p>
      
      <div style="display:flex; flex-direction:column; gap:16px;">
        <!-- Likes -->
        <div class="glass" style="padding: 12px; border-radius:6px; display:flex; align-items:center; justify-content:space-between;">
          <div>
            <h4 style="font-size:0.95rem;">Photo Likes</h4>
            <span class="text-xs text-muted">When someone reacts to your uploads</span>
          </div>
          <div style="display:flex; gap:12px;">
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Email <input type="checkbox" id="pref-email-likes" ${prefs.email_likes ? 'checked' : ''}>
            </label>
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Push <input type="checkbox" id="pref-push-likes" ${prefs.push_likes ? 'checked' : ''}>
            </label>
          </div>
        </div>

        <!-- Comments -->
        <div class="glass" style="padding: 12px; border-radius:6px; display:flex; align-items:center; justify-content:space-between;">
          <div>
            <h4 style="font-size:0.95rem;">Photo Remarks</h4>
            <span class="text-xs text-muted">When someone comments on your uploads</span>
          </div>
          <div style="display:flex; gap:12px;">
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Email <input type="checkbox" id="pref-email-comments" ${prefs.email_comments ? 'checked' : ''}>
            </label>
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Push <input type="checkbox" id="pref-push-comments" ${prefs.push_comments ? 'checked' : ''}>
            </label>
          </div>
        </div>

        <!-- Tags -->
        <div class="glass" style="padding: 12px; border-radius:6px; display:flex; align-items:center; justify-content:space-between;">
          <div>
            <h4 style="font-size:0.95rem;">Facial Tagging</h4>
            <span class="text-xs text-muted">When AI/friend identifies you in a photo</span>
          </div>
          <div style="display:flex; gap:12px;">
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Email <input type="checkbox" id="pref-email-tags" ${prefs.email_tags ? 'checked' : ''}>
            </label>
            <label style="font-size:0.75rem; font-weight:bold; display:flex; align-items:center; gap:4px; cursor: pointer;">
              Push <input type="checkbox" id="pref-push-tags" ${prefs.push_tags ? 'checked' : ''}>
            </label>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-save-preferences').addEventListener('click', async () => {
      const payload = {
        email_likes: document.getElementById('pref-email-likes').checked ? 1 : 0,
        email_comments: document.getElementById('pref-email-comments').checked ? 1 : 0,
        email_tags: document.getElementById('pref-email-tags').checked ? 1 : 0,
        email_uploads: 1, // Default
        push_likes: document.getElementById('pref-push-likes').checked ? 1 : 0,
        push_comments: document.getElementById('pref-push-comments').checked ? 1 : 0,
        push_tags: document.getElementById('pref-push-tags').checked ? 1 : 0,
        push_uploads: 1  // Default
      };

      try {
        await executeSecureApiRequest('/api/users/me/preferences', {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showToast('Notification preferences saved!');
        modal.classList.add('hidden');
      } catch (err) {}
    });

  } catch (err) {
    document.getElementById('preferences-modal-body').innerHTML = `<p class="text-danger">Failed to retrieve preferences.</p>`;
  }
}

// 5. Notifications Page Renderer
async function renderNotificationsPage() {
  const viewport = document.getElementById('app-viewport');
  viewport.innerHTML = `
    <div class="page-header" style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 24px;">
      <div class="page-title">
        <h1>All Alerts & Broadcasts</h1>
        <p>A history of actions and tags concerning you</p>
      </div>
      <div style="display:flex; gap:10px;">
        <button class="btn secondary-btn" id="btn-pref-from-notifs"><i data-lucide="settings"></i> Prefs</button>
        <button class="btn primary-btn" id="btn-clear-all-notifs">Clear All</button>
      </div>
    </div>

    <div class="glass" style="padding: 24px; border-radius: var(--radius-lg); border: 1px solid var(--glass-border);">
      <div id="notifications-full-list">
        <div class="loader-container"><div class="spinner"></div></div>
      </div>
    </div>
  `;
  lucide.createIcons();

  document.getElementById('btn-pref-from-notifs').addEventListener('click', openPreferencesModal);
  document.getElementById('btn-clear-all-notifs').addEventListener('click', async () => {
    try {
      await executeSecureApiRequest('/api/broadcasts/mark-read', { method: 'POST' });
      showToast('All alerts cleared.');
      renderNotificationsPage();
    } catch (e) {}
  });

  try {
    const list = await executeSecureApiRequest('/api/broadcasts');
    const container = document.getElementById('notifications-full-list');

    if (list.length === 0) {
      container.innerHTML = `
        <div class="text-center py-12">
          <i data-lucide="bell-off" style="width: 48px; height: 48px; color: var(--text-muted); margin-bottom: 12px; display:inline-block;"></i>
          <p class="text-secondary text-sm">No notification alerts found.</p>
        </div>
      `;
      lucide.createIcons();
      return;
    }

    container.innerHTML = list.map(b => `
      <div class="broadcast-item-full glass ${b.status_read === 0 ? 'unread' : ''}" data-media-id="${b.attachment_id}" style="padding: 16px; border-radius: 6px; display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 12px; cursor: pointer; border-left: 4px solid ${b.status_read === 0 ? 'var(--accent-color)' : 'transparent'}; background: rgba(255,255,255, 0.02);" onmouseenter="this.style.background='rgba(255,255,255, 0.04)'" onmouseleave="this.style.background='rgba(255,255,255, 0.02)'">
        <div style="display:flex; gap:16px; align-items:center;">
          <div style="background: rgba(239, 68, 68, 0.1); color: var(--accent-color); width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center;">
            <i data-lucide="${b.alert_type === 'tag' ? 'smile' : (b.alert_type === 'like' ? 'heart' : 'message-square')}" style="width: 18px;"></i>
          </div>
          <div>
            <p style="font-weight: 500; font-size: 0.95rem;">${b.alert_message}</p>
            <span class="text-xs text-muted">${new Date(b.created_at).toLocaleString()}</span>
          </div>
        </div>
        <div>
          <button class="btn secondary-btn view-photo-btn" style="padding: 6px 12px; font-size: 0.8rem;">View Photo</button>
        </div>
      </div>
    `).join('');
    lucide.createIcons();

    // Bind click handlers to open lightbox
    container.querySelectorAll('.broadcast-item-full').forEach(item => {
      item.addEventListener('click', () => {
        const mediaId = item.getAttribute('data-media-id');
        displayLightboxById(parseInt(mediaId));
      });
    });

  } catch (err) {
    document.getElementById('notifications-full-list').innerHTML = `<p class="text-danger text-center">Failed to load alerts feed.</p>`;
  }
}

// 6. Super Admin Control Panel Renderer
async function renderSuperAdminPage() {
  const viewport = document.getElementById('app-viewport');
  if (!platformState.profile || platformState.profile.handle !== 'admin') {
    viewport.innerHTML = `<div class="text-center py-12"><h3>Access Denied. Super Admins only.</h3></div>`;
    return;
  }

  viewport.innerHTML = `
    <div class="page-title mb-6">
      <h1>Super Admin Control Panel</h1>
      <p>Global multi-tenant storage quotas, society groups, and system configuration</p>
    </div>

    <!-- Global Stats -->
    <div class="admin-grid mb-8" id="superadmin-stats-container">
      <div class="loader-container" style="grid-column: 1/-1;"><div class="small-spinner"></div></div>
    </div>

    <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 30px; flex-wrap: wrap;" class="dashboard-sections-split">
      <!-- Clubs Directory List -->
      <div class="table-panel glass" style="padding: 24px; border-radius: var(--radius-lg); overflow-x: auto;">
        <h3 class="mb-4">Registered Club Societies</h3>
        <table class="admin-table">
          <thead>
            <tr>
              <th>Club Name</th>
              <th>Members</th>
              <th>Photos</th>
              <th>Storage Used</th>
              <th>Quota Limit</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="superadmin-clubs-list">
            <!-- Dynamic clubs -->
          </tbody>
        </table>
      </div>

      <!-- Create New Club Form -->
      <div class="glass" style="padding: 24px; border-radius: var(--radius-lg); height: fit-content;">
        <h3 class="mb-4">Provision New Club</h3>
        <form id="create-club-form">
          <div class="input-group">
            <label for="new-club-name">Club Name</label>
            <input type="text" id="new-club-name" placeholder="e.g. Hiking Club" required>
          </div>
          <div class="input-group">
            <label for="new-club-desc">Description</label>
            <textarea id="new-club-desc" rows="3" placeholder="Description of the society..."></textarea>
          </div>
          <div class="input-group">
            <label for="new-club-quota">Storage Quota Limit (GB)</label>
            <input type="number" id="new-club-quota" value="5" min="1" step="1" required>
          </div>
          <button type="submit" class="btn primary-btn w-full mt-2">Provision Club</button>
        </form>
      </div>
    </div>

    <!-- Global Audit Log Stream -->
    <div class="table-panel glass mt-8" style="padding: 24px; border-radius: var(--radius-lg); overflow-x: auto;">
      <h3 class="mb-4">Global System Audit History</h3>
      <table class="admin-table">
        <thead>
          <tr>
            <th>Actor</th>
            <th>Club</th>
            <th>Operation</th>
            <th>Target Details</th>
            <th>Date & Time</th>
            <th>IP Address</th>
          </tr>
        </thead>
        <tbody id="superadmin-audit-logs">
          <!-- Logs -->
        </tbody>
      </table>
    </div>
  `;
  lucide.createIcons();

  // Load superadmin stats
  try {
    const stats = await executeSecureApiRequest('/api/superadmin/dashboard');
    const globalUsedMB = (stats.storage_used / (1024 * 1024)).toFixed(2);
    
    document.getElementById('superadmin-stats-container').innerHTML = `
      <div class="stats-card glass">
        <div class="stats-icon"><i data-lucide="shield"></i></div>
        <div class="stats-info">
          <h4>Active Clubs</h4>
          <span>${stats.clubs}</span>
        </div>
      </div>
      <div class="stats-card glass">
        <div class="stats-icon"><i data-lucide="users"></i></div>
        <div class="stats-info">
          <h4>Registered Profiles</h4>
          <span>${stats.users}</span>
        </div>
      </div>
      <div class="stats-card glass">
        <div class="stats-icon"><i data-lucide="image"></i></div>
        <div class="stats-info">
          <h4>Total Media Items</h4>
          <span>${stats.media}</span>
        </div>
      </div>
      <div class="stats-card glass">
        <div class="stats-icon"><i data-lucide="hard-drive"></i></div>
        <div class="stats-info">
          <h4>Global Storage</h4>
          <span>${globalUsedMB} MB</span>
        </div>
      </div>
    `;
    lucide.createIcons();
  } catch (err) {}

  // Load clubs list
  const loadClubsDirectory = async () => {
    const listBody = document.getElementById('superadmin-clubs-list');
    listBody.innerHTML = `<tr><td colspan="6" class="text-center">Loading club registry...</td></tr>`;

    try {
      const clubs = await executeSecureApiRequest('/api/superadmin/clubs');
      listBody.innerHTML = clubs.map(g => {
        const usedMB = ((g.storage_used || 0) / (1024 * 1024)).toFixed(2);
        const quotaGB = (g.storage_limit / (1024 * 1024 * 1024)).toFixed(0);
        return `
          <tr>
            <td><strong>${g.name}</strong></td>
            <td>${g.members_count} members</td>
            <td>${g.media_count} photos</td>
            <td>${usedMB} MB</td>
            <td>${quotaGB} GB</td>
            <td>
              <button class="btn secondary-btn adjust-quota-btn" data-id="${g.id}" data-name="${g.name}" data-quota="${quotaGB}" style="padding: 4px 8px; font-size: 0.8rem; display: inline-flex; width: auto;">Edit Quota</button>
            </td>
          </tr>
        `;
      }).join('');

      // Bind edit quota buttons
      document.querySelectorAll('.adjust-quota-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const clubId = btn.getAttribute('data-id');
          const name = btn.getAttribute('data-name');
          const currentQuota = btn.getAttribute('data-quota');
          const input = prompt(`Enter new storage quota for "${name}" (in GB):`, currentQuota);
          if (input === null) return;
          const quotaGB = parseInt(input);
          if (isNaN(quotaGB) || quotaGB <= 0) {
            alert('Please enter a valid positive number for quota limit.');
            return;
          }

          const quotaBytes = quotaGB * 1024 * 1024 * 1024;
          executeSecureApiRequest(`/api/superadmin/clubs/${clubId}/quota`, {
            method: 'PUT',
            body: JSON.stringify({ storage_limit: quotaBytes })
          }).then(() => {
            showToast(`Quota for ${name} updated to ${quotaGB} GB.`);
            loadClubsDirectory();
          });
        });
      });

    } catch (e) {
      listBody.innerHTML = `<tr><td colspan="6" class="text-danger text-center">Failed to fetch club registry list.</td></tr>`;
    }
  };

  loadClubsDirectory();

  // Bind Create Club Form
  document.getElementById('create-club-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('new-club-name').value;
    const desc = document.getElementById('new-club-desc').value;
    const quotaGB = parseInt(document.getElementById('new-club-quota').value);
    
    const quotaBytes = quotaGB * 1024 * 1024 * 1024;

    try {
      await executeSecureApiRequest('/api/superadmin/clubs', {
        method: 'POST',
        body: JSON.stringify({ name, description: desc, storage_limit: quotaBytes })
      });
      showToast(`Club "${name}" created successfully.`);
      document.getElementById('create-club-form').reset();
      loadClubsDirectory();
    } catch (err) {}
  });

  // Load audit logs
  try {
    const logs = await executeSecureApiRequest('/api/admin/audit-log');
    const logsBody = document.getElementById('superadmin-audit-logs');
    
    if (logs.length === 0) {
      logsBody.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No audit operations logged.</td></tr>`;
      return;
    }

    logsBody.innerHTML = logs.map(l => {
      let details = '';
      try {
        const meta = JSON.parse(l.metadata || '{}');
        details = Object.entries(meta).map(([k,v]) => `${k}:${v}`).join(', ');
      } catch(e){}
      return `
        <tr>
          <td><strong>@${l.actor_handle || 'System'}</strong></td>
          <td><span class="text-xs text-muted">${l.group_id ? `Club #${l.group_id}` : 'Global'}</span></td>
          <td><span class="badge" style="background:rgba(255,255,255,0.05);">${l.action}</span></td>
          <td><span class="text-xs text-secondary">${l.entity_type || ''} ${l.entity_id || ''} ${details ? `(${details})` : ''}</span></td>
          <td>${new Date(l.created_at).toLocaleString()}</td>
          <td><code class="text-xs">${l.ip_address || 'local'}</code></td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    document.getElementById('superadmin-audit-logs').innerHTML = `<tr><td colspan="6" class="text-danger text-center">Failed to fetch audit records.</td></tr>`;
  }
}

// Retries initialization for Lucide Icons
function tryInitLucideIcons(retries = 0) {
  if (typeof window.lucide !== 'undefined' && window.lucide.createIcons !== undefined) {
    try { lucide.createIcons(); } catch(e) { /* ignore */ }
  } else if (retries < 10) {
    setTimeout(() => tryInitLucideIcons(retries + 1), 500);
  }
}
tryInitLucideIcons();

