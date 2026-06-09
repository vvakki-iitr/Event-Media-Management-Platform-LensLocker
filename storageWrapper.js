import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const uploadsDir = path.join(__dirname, 'uploads');

// Ensure local uploads directory exists
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

let s3Client = null;
const isS3Configured = 
  process.env.AWS_ACCESS_KEY_ID && 
  process.env.AWS_SECRET_ACCESS_KEY && 
  process.env.AWS_S3_BUCKET;

if (isS3Configured) {
  try {
    // Dynamically import AWS SDK if configured to avoid requiring it in local mode
    const { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } = await import('@aws-sdk/client-s3');
    s3Client = new S3Client({
      region: process.env.AWS_REGION || 'ap-south-1',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
      }
    });
    console.log('AWS S3 Storage client initialized.');
  } catch (err) {
    console.warn('AWS S3 credentials set, but @aws-sdk/client-s3 could not be loaded. Falling back to local storage.');
  }
}

/**
 * Saves a file to S3 or local storage.
 * @param {string} tempPath Path of the uploaded file on local disk (from multer)
 * @param {string} filename Destination filename
 * @returns {Promise<{hosting_type: string, file_location: string}>}
 */
export async function uploadMediaToCloudOrDisk(tempPath, filename) {
  if (isS3Configured && s3Client) {
    try {
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      const fileBuffer = fs.readFileSync(tempPath);
      const s3Key = `attachments/${filename}`;

      await s3Client.send(new PutObjectCommand({
        Bucket: process.env.AWS_S3_BUCKET,
        Key: s3Key,
        Body: fileBuffer,
        ContentType: getContentType(filename)
      }));

      // Delete local temp file
      fs.unlinkSync(tempPath);

      // Return S3 URI / key
      return {
        hosting_type: 's3',
        file_location: s3Key
      };
    } catch (err) {
      console.error('Failed to upload to S3, saving locally instead:', err);
    }
  }

  // Local storage fallback
  const destPath = path.join(uploadsDir, filename);
  fs.copyFileSync(tempPath, destPath);
  fs.unlinkSync(tempPath);

  return {
    hosting_type: 'local',
    file_location: filename
  };
}

/**
 * Retrieves the local absolute path of a file, or returns a stream/buffer (or S3 key).
 * @param {string} fileLocation filename or S3 key
 * @param {string} hostingType 'local' or 's3'
 * @returns {Promise<string|Buffer>} Absolute path on local disk or buffer from S3
 */
export async function downloadMediaFromCloudOrDisk(fileLocation, hostingType) {
  if (hostingType === 's3' && s3Client) {
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const response = await s3Client.send(new GetObjectCommand({
      Bucket: process.env.AWS_S3_BUCKET,
      Key: fileLocation
    }));
    
    const chunks = [];
    for await (const chunk of response.Body) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  // Local path
  return path.join(uploadsDir, fileLocation);
}

/**
 * Deletes a file from storage.
 * @param {string} fileLocation
 * @param {string} hostingType
 */
export async function deleteMediaFromCloudOrDisk(fileLocation, hostingType) {
  if (hostingType === 's3' && s3Client) {
    try {
      const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
      await s3Client.send(new DeleteObjectCommand({
        Bucket: process.env.AWS_S3_BUCKET,
        Key: fileLocation
      }));
      return;
    } catch (err) {
      console.error('Failed to delete from S3:', err);
    }
  }

  const localPath = path.join(uploadsDir, fileLocation);
  if (fs.existsSync(localPath)) {
    fs.unlinkSync(localPath);
  }
}

function getContentType(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  return 'application/octet-stream';
}
