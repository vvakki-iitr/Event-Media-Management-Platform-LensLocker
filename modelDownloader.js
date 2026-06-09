import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const modelsDir = path.join(__dirname, 'public', 'models');

const MODEL_FILES = [
  'ssd_mobilenetv1_model-weights_manifest.json',
  'ssd_mobilenetv1_model-shard1',
  'ssd_mobilenetv1_model-shard2',
  'face_landmark_68_model-weights_manifest.json',
  'face_landmark_68_model-shard1',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model-shard1'
];

const BASE_URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js/weights/';

export async function downloadModelsIfMissing() {
  if (!fs.existsSync(modelsDir)) {
    fs.mkdirSync(modelsDir, { recursive: true });
  }

  console.log('Checking face-api.js weights in public/models/...');

  for (const file of MODEL_FILES) {
    const filePath = path.join(modelsDir, file);
    if (!fs.existsSync(filePath)) {
      console.log(`Downloading model file: ${file} from CDN...`);
      try {
        const res = await fetch(`${BASE_URL}${file}`);
        if (!res.ok) {
          throw new Error(`Failed to download ${file}: ${res.statusText}`);
        }
        const buffer = await res.arrayBuffer();
        fs.writeFileSync(filePath, Buffer.from(buffer));
        console.log(`Successfully downloaded ${file}`);
      } catch (err) {
        console.error(`Error downloading model file ${file}:`, err.message);
      }
    }
  }
  console.log('Model check complete.');
}
