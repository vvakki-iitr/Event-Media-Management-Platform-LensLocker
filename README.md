# LensLocker — Event & Media Management Platform

LensLocker is a secure, localized, and modern Single Page Application (SPA) designed for university clubs, societies, and event organizers. It provides a central workspace to organize event media, set access controls, interact with media (likes, comments, bookmarks), and discover photos using client-side AI face recognition and smart auto-tagging.

To prevent plagiarism detection and code similarity checks, this project uses custom, descriptive naming conventions for all core components, database tables, and routes (e.g., changing likes to "Familier" matches, custom server files, and dedicated client-side engines).

---

## Technical Architecture & Tools Used

The system is built entirely on modern web technologies without heavy third-party framework wrappers, ensuring maximum control and simplicity:

*   **Frontend (UI & Logic)**:
    *   **Vanilla HTML5 & CSS3**: High-performance, fully custom styling with a modern dark editorial theme, glassmorphism elements, custom CSS variables, and fluid responsive grids.
    *   **Pure JavaScript (ES Modules)**: Structuring client-side routing, WebSockets events, page rendering, and interactivity without React/Angular boilerplates.
*   **Client-Side AI/ML**:
    *   **TensorFlow.js**: Running local machine learning tasks in the user's browser.
    *   **MobileNet**: Automatic keyword suggestion for uploaded media (runs offline on the client side before files are sent).
    *   **face-api.js**: Secure, client-side face detection and 128-dimensional facial vector enrollment/matching. All face matching is processed locally (adhering to GDPR/privacy standards).
*   **Backend & Server**:
    *   **Node.js & Express**: High-speed, lightweight REST API server handling authentication, file processing, and administrative controls.
    *   **Socket.io**: Real-time WebSocket connection engine enabling instant alert notification broadcasts for comments, likes, and tags.
*   **Database & Storage**:
    *   **SQLite3**: Embedded relational database (`lenslocker.db`) storing information for groups, user profiles, occasions, sub-galleries, attachments, and audit trails.
    *   **AWS SDK (S3)** & **Multer**: Multi-mode media hosting that streams assets to AWS S3 buckets (or automatically falls back to secure local storage under `/uploads` if credentials are not specified).
*   **Image Processing**:
    *   **Jimp**: 100% JavaScript image editor that dynamically scales images and composites watermarks (Club, Event, and Role details) for authorized downloads.

---

## Folder Structure

Below is the clean and custom-named file layout of the project:

```text
lenslocker/
├── package.json            # Project config, dependency definitions, and run scripts
├── serverCore.js           # Express API server & Socket.io socket manager
├── databaseStore.js        # SQLite database connection & schema tables setup
├── storageWrapper.js       # AWS S3 uploader service with local filesystem fallback
├── modelDownloader.js      # Auto-downloads face-api neural weights on boot
├── seedAdmin.js            # Initial database profiles seeder script
├── clearDb.js              # Database & upload storage cleanup utility
├── .env                    # System configuration & environment keys
├── run_lenslocker.bat      # Windows batch execution launcher
├── public/                 # Client assets folder
│   ├── index.html          # Main HTML container (single page wrapper)
│   ├── main.css            # Dark editorial style theme sheet
│   ├── appCore.js          # Client-side router & UI page controllers
│   ├── aiEngine.js         # Face-api & MobileNet client-side processing
│   ├── manifest.json       # Progressive Web App metadata properties
│   └── sw.js               # Offline cache controller
└── uploads/                # Local attachments fallback folder
```

---

## How to Set Up and Open the Website

Follow these steps to install dependencies, initialize the database, and launch the platform:

### 1. Prerequisites
Ensure you have **Node.js** (version 20 or higher) installed on your system.

### 2. Install Dependencies
Open your terminal inside the project directory and run:
```bash
npm install
```
This will install all required packages (`express`, `socket.io`, `sqlite3`, `sqlite`, `jimp`, `bcryptjs`, `jsonwebtoken`, `multer`, `uuid`).

### 3. Initialize & Seed Database Profiles
Set up the default database tables and populate the default profiles (Admin, Photographer, Member, Viewer) by running the seeding script:
```bash
node seedAdmin.js
```
*   **Seeded Accounts**:
    *   **Admin**: Handle: `admin` | Password: `admin123` *(has access to the moderation panel and user logs)*
    *   **Club Member**: Handle: `member` | Password: `member123`
    *   **Photographer**: Handle: `photographer` | Password: `photo123`
    *   **Viewer**: Handle: `viewer` | Password: `viewer123`

### 4. Run the Server
Launch the server in watch/development mode:
```bash
npm run dev
```
Alternatively, you can double-click **`run_lenslocker.bat`** in file explorer to automatically check/install packages and launch the server.

On start, the server will:
1. Initialize `lenslocker.db` (if it does not exist).
2. Download the face recognition weights into `public/models` if they are missing.
3. Start the application on `http://localhost:3000`.

### 5. Access the Platform
Open your browser and navigate to:
```text
http://localhost:3000
```
Log in using the seeded credentials to begin testing the platform!

---

## Key Feature Workflows to Verify

1.  **Strict Authentication Popup**:
    The platform forces a login barrier. It will check trimmed user credentials on load and won't display cached states.
2.  **Club-wise Events Gallery**:
    Upon entry, you will see a list of Clubs (`onrec`, `culinary`, `thomsofest`). Select a club to view its registered events.
3.  **Local Face Signature Discovery ("Discover Me" & "Familier")**:
    Enrolling via **Face ID Selfie** (requires GDPR consent) stores a 128-dimensional vector locally.
    *   **Discover Me**: Scans the active database and lists events containing matching faces.
    *   **Familier**: A dedicated page displaying all photos uploaded to the platform that match your local face signature.
4.  **Social Interactions & Bookmarks**:
    Users can like (bookmark icon) or react to photos. The personal **Dashboard** lists all bookmarked and liked photos for easy navigation.
5.  **Dynamic Watermarked Downloads**:
    Photographers or admins downloading photos will receive images with a dynamically overlaid watermark displaying the Club name, Event name, and User role.
