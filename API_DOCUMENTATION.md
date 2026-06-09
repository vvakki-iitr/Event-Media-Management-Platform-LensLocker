# LensLocker — API & Real-time Integration Documentation

This document describes the REST API endpoints and real-time WebSocket event payloads for the **LensLocker** Event & Media platform.

All request and response payloads are in **JSON** format. Protected endpoints require a JSON Web Token (JWT) sent via the `Authorization: Bearer <token>` header.

---

## 1. Authentication Endpoints

### Get Societies & Groups
`GET /api/groups`
* **Access**: Public
* **Description**: Returns all seeded student groups (e.g. Photography Society) to populate registration lists.

### Register Profile
`POST /api/auth/register`
* **Access**: Public
* **Body**:
  ```json
  {
    "handle": "john_doe",
    "email_address": "john@university.edu",
    "password": "mypassword123",
    "access_level": "Club Member",
    "group_id": 1
  }
  ```
* **Response**: `201 Created`
  ```json
  {
    "token": "eyJhbGciOi...",
    "profile": {
      "id": 5,
      "handle": "john_doe",
      "email_address": "john@university.edu",
      "access_level": "Club Member",
      "group_id": 1,
      "user_consent": 0
    }
  }
  ```

### Sign In
`POST /api/auth/login`
* **Access**: Public
* **Body**:
  ```json
  {
    "identity": "john_doe",
    "password": "mypassword123"
  }
  ```

### Current User Details
`GET /api/auth/me`
* **Access**: Protected
* **Response**: Details of the currently authenticated profile.

---

## 2. Occasion & Gallery Endpoints

### List Occasions
`GET /api/occasions`
* **Access**: Public (Guests see public events; club members see private events of their own club; Admins see all).

### Create Occasion
`POST /api/occasions`
* **Access**: Protected (Admins, or Photographers in their associated club).
* **Body**:
  ```json
  {
    "title": "Annual Fest 2026",
    "summary": "Cultural fest celebrations and exhibitions.",
    "event_date": "2026-06-12",
    "theme_category": "Cultural Fest",
    "group_id": 1,
    "restricted": 0,
    "banner_url": "https://url-to-cover.jpg"
  }
  ```

### Delete Occasion
`DELETE /api/occasions/:id`
* **Access**: Protected (Admin only).
* **Description**: Deletes the occasion, all associated sub-galleries, file records, and physical media files on disk/S3.

### Create Gallery (Sub-album)
`POST /api/occasions/:id/galleries`
* **Access**: Protected (Admin / Associated Photographer).

---

## 3. Media & Uploads Endpoints

### Upload Media Attachment
`POST /api/attachments/upload`
* **Access**: Protected (Admin / Associated Photographer).
* **Content-Type**: `multipart/form-data`
* **Fields**:
  * `mediaFile`: Binary file stream (Image/Video).
  * `occasion_id`: Integer.
  * `gallery_id` (Optional): Integer.
  * `custom_title` (Optional): String name to assign to the file.
  * `keywords` (Optional): JSON string array of tags (e.g. `["sports", "action"]`).
  * `file_checksum` (Optional): File hash for duplicate detection.
  * `face_embeddings` (Optional): JSON array of 128-float vectors extracted client-side.

### List Media Attachments
`GET /api/occasions/:id/attachments`
* **Access**: Optional Authenticated (Subject to occasion visibility).
* **Query Params**:
  * `gallery_id` (Optional): Filter by sub-album.
  * `keyword` (Optional): Filter by tag.
  * `search` (Optional): Fuzzy filter by filename or uploader.

### Edit Media Metadata
`PUT /api/attachments/:id`
* **Access**: Protected (Admin or original uploader).
* **Body**:
  ```json
  {
    "custom_title": "Action Shot Finals",
    "keywords": ["winner", "race"]
  }
  ```

### Delete Media
`DELETE /api/attachments/:id`
* **Access**: Protected (Admin or original uploader).

---

## 4. Social Features

### React / Like Media
`POST /api/attachments/:id/react`
* **Access**: Protected.
* **Description**: Toggle reaction. Returns `{ "reacted": true/false }`.

### Write Feedback (Comment)
`POST /api/attachments/:id/feedbacks`
* **Access**: Protected.
* **Body**: `{ "content_text": "Beautiful framing!" }`

### Tag User
`POST /api/attachments/:id/tag-profile`
* **Access**: Protected.
* **Body**: `{ "target_profile_id": 3 }`

---

## 5. Local AI & Discover Me

### Enroll Face signature
`POST /api/profile/selfie`
* **Access**: Protected.
* **Body**:
  ```json
  {
    "face_signature": [0.012, -0.098, ... 128 floats],
    "user_consent": 1
  }
  ```

### Discover My Photos
`GET /api/profile/discover`
* **Access**: Protected.
* **Description**: Compares the user's enrolled Face signature against all facial anchors in the database using Euclidean distance. Returns matches where distance is < 0.6.

---

## 6. Real-time Events (Socket.io)

### Client Authentication
On connection, client must emit:
```js
socket.emit('authenticate', token);
```

### Server Real-time Broadcasts
Server emits `'new_broadcast'` to the target user's channel:
```json
{
  "id": 14,
  "alert_type": "like",
  "attachment_id": 5,
  "alert_message": "admin liked your photo in \"Sports Day 2026\".",
  "status_read": 0,
  "created_at": "2026-06-09T11:20:00Z",
  "notifier_handle": "admin",
  "notifier_picture": null
}
```
