// Client-Side AI/ML Engine for LensLocker - Resilient Version

// Safely mock lucide if CDN fails or is blocked
if (typeof window.lucide === 'undefined') {
  window.lucide = {
    createIcons: () => {
      console.warn('Lucide icon library not loaded. Icon styling skipped.');
    }
  };
}

let mobileNetModel = null;
let modelsLoaded = false;
let bootstrapRetries = 0;

// Initialize and Load face-api.js models from local server endpoint /models
// This runs silently in the background — it does NOT touch the page UI.
export async function bootstrapAiModels() {
  if (modelsLoaded) return;
  
  if (typeof faceapi === 'undefined' || typeof mobilenet === 'undefined') {
    bootstrapRetries++;
    if (bootstrapRetries > 20) { // 10 seconds of retries (20 * 500ms)
      console.warn('AI libraries failed to load from CDN. AI features disabled.');
      return;
    }
    console.warn(`AI libraries not defined in window yet (retry ${bootstrapRetries}/20). Retrying in 500ms...`);
    setTimeout(bootstrapAiModels, 500);
    return;
  }

  console.log('Bootstrapping client-side AI/ML models...');
  try {
    await faceapi.nets.ssdMobilenetv1.loadFromUri('/models');
    await faceapi.nets.faceLandmark68Net.loadFromUri('/models');
    await faceapi.nets.faceRecognitionNet.loadFromUri('/models');
    console.log('face-api.js models loaded successfully.');

    mobileNetModel = await mobilenet.load();
    console.log('MobileNet auto-tagger model loaded.');

    modelsLoaded = true;
    console.log('All AI models loaded and ready.');
  } catch (err) {
    console.error('Failed to initialize local face models:', err);
  }
}

// Start loading AI models in the background (does NOT block the page)
bootstrapAiModels();

/**
 * Suggests tags/keywords for a given photo using MobileNet classification.
 * @param {File} file
 * @returns {Promise<Array<string>>} List of suggested keywords
 */
export async function generateAutoKeywords(file) {
  return new Promise((resolve) => {
    // 5-second maximum timeout to prevent hanging the upload screen
    const timeout = setTimeout(() => {
      console.warn('MobileNet classification timed out.');
      resolve([]);
    }, 5000);

    if (typeof window === 'undefined' || !window.mobilenet || !mobileNetModel) {
      console.warn('MobileNet model is not loaded yet.');
      clearTimeout(timeout);
      return resolve([]);
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = async () => {
        try {
          const predictions = await mobileNetModel.classify(img);
          // Extract unique labels, split multi-word predictions, and normalize
          const tags = new Set();
          predictions.forEach(p => {
            const words = p.className.split(',').map(s => s.trim().toLowerCase());
            words.forEach(w => {
              if (w.length > 2 && w.length < 15) tags.add(w);
            });
          });
          clearTimeout(timeout);
          resolve(Array.from(tags).slice(0, 5));
        } catch (err) {
          console.error('MobileNet classification error:', err);
          clearTimeout(timeout);
          resolve([]);
        }
      };
      img.onerror = () => {
        console.warn('Image failed to load for keyword prediction.');
        clearTimeout(timeout);
        resolve([]);
      };
      img.src = e.target.result;
    };
    reader.onerror = () => {
      clearTimeout(timeout);
      resolve([]);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Extracts 128-dimensional face embedding arrays for all faces in an image.
 * @param {File} file
 * @returns {Promise<Array<Array<number>>>} Array of 128-float face embeddings
 */
export async function extractFaceVectors(file) {
  return new Promise((resolve) => {
    // 5-second maximum timeout to prevent hanging the upload screen
    const timeout = setTimeout(() => {
      console.warn('Face embedding extraction timed out.');
      resolve([]);
    }, 5000);

    if (typeof faceapi === 'undefined' || !modelsLoaded) {
      console.warn('face-api is not loaded or models are not ready.');
      clearTimeout(timeout);
      return resolve([]);
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = async () => {
        try {
          const detections = await faceapi.detectAllFaces(img)
            .withFaceLandmarks()
            .withFaceDescriptors();
          
          const embeddings = detections.map(d => Array.from(d.descriptor));
          clearTimeout(timeout);
          resolve(embeddings);
        } catch (err) {
          console.error('Face embedding extraction failed:', err);
          clearTimeout(timeout);
          resolve([]);
        }
      };
      img.onerror = () => {
        console.warn('Image failed to load for face embedding extraction.');
        clearTimeout(timeout);
        resolve([]);
      };
      img.src = e.target.result;
    };
    reader.onerror = () => {
      clearTimeout(timeout);
      resolve([]);
    };
    reader.readAsDataURL(file);
  });
}

// Selfie Upload Enrollment Logic
let enrolledSignature = null;

export async function startSelfieEnrollment() {
  const saveBtn = document.getElementById('btn-save-selfie');
  const canvas = document.getElementById('selfie-canvas');
  const uploadBox = document.getElementById('selfie-upload-box');
  const overlayText = document.getElementById('camera-overlay-text');
  const promptText = document.getElementById('selfie-upload-prompt');

  // Reset states
  saveBtn.classList.add('hidden');
  canvas.classList.add('hidden');
  uploadBox.classList.remove('hidden');
  enrolledSignature = null;
  overlayText.innerText = '';
  promptText.innerText = 'Click or drag an image here to extract Face ID';
}

// Helper to handle image analysis for face descriptor
async function handleSelfieFile(file) {
  const canvas = document.getElementById('selfie-canvas');
  const overlayText = document.getElementById('camera-overlay-text');
  const saveBtn = document.getElementById('btn-save-selfie');
  const uploadBox = document.getElementById('selfie-upload-box');

  if (!file || !file.type.startsWith('image/')) {
    overlayText.innerText = 'Invalid file type. Please upload an image.';
    return;
  }

  overlayText.innerText = 'Analyzing face signature (local AI models)...';
  saveBtn.classList.add('hidden');

  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = async () => {
      try {
        // Draw image to canvas to show user what was uploaded
        const context = canvas.getContext('2d');
        canvas.width = img.width;
        canvas.height = img.height;
        context.drawImage(img, 0, 0);

        canvas.classList.remove('hidden');
        uploadBox.classList.add('hidden');

        if (typeof faceapi === 'undefined' || !faceapi.nets.ssdMobilenetv1.isLoaded) {
          overlayText.innerText = 'Error: Local face models not loaded yet. Please wait a moment.';
          return;
        }

        // Detect single face with landmarks & descriptor
        const detection = await faceapi.detectSingleFace(canvas)
          .withFaceLandmarks()
          .withFaceDescriptor();

        if (!detection) {
          overlayText.innerText = 'No face detected. Please upload a clear photo of your face.';
          canvas.classList.add('hidden');
          uploadBox.classList.remove('hidden');
          return;
        }

        enrolledSignature = Array.from(detection.descriptor);
        overlayText.innerText = 'Face signature successfully extracted!';
        saveBtn.classList.remove('hidden');

      } catch (err) {
        console.error('Face extraction error:', err);
        overlayText.innerText = 'Error processing image face signature.';
        canvas.classList.add('hidden');
        uploadBox.classList.remove('hidden');
      }
    };
    img.onerror = () => {
      overlayText.innerText = 'Failed to load image file.';
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// Bind click, change and drag-drop listeners
function initSelfieUploadListeners() {
  const uploadBox = document.getElementById('selfie-upload-box');
  const fileInput = document.getElementById('selfie-file-input');

  if (!uploadBox || !fileInput) return;

  uploadBox.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handleSelfieFile(e.target.files[0]);
    }
  });

  // Drag-and-drop
  uploadBox.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadBox.style.borderColor = 'var(--accent-color)';
    uploadBox.style.background = 'rgba(255, 94, 98, 0.05)';
  });

  uploadBox.addEventListener('dragleave', (e) => {
    e.preventDefault();
    uploadBox.style.borderColor = 'rgba(255,255,255,0.15)';
    uploadBox.style.background = 'rgba(18, 20, 28, 0.7)';
  });

  uploadBox.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadBox.style.borderColor = 'rgba(255,255,255,0.15)';
    uploadBox.style.background = 'rgba(18, 20, 28, 0.7)';
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleSelfieFile(e.dataTransfer.files[0]);
    }
  });
}

// Run initialization
setTimeout(initSelfieUploadListeners, 1000);

// Bind Save Selfie Button Click
document.getElementById('btn-save-selfie').addEventListener('click', async () => {
  if (!enrolledSignature) return;

  const consent = document.getElementById('consent-checkbox').checked;
  if (!consent) {
    alert('You must provide GDPR consent to save your Face ID signature.');
    return;
  }

  try {
    const { executeSecureApiRequest, showToast, router } = await import('./appCore.js');
    
    await executeSecureApiRequest('/api/profile/selfie', {
      method: 'POST',
      body: JSON.stringify({
        face_signature: enrolledSignature,
        user_consent: 1
      })
    });

    const localProfile = JSON.parse(sessionStorage.getItem('profile'));
    localProfile.face_signature = true;
    localProfile.user_consent = 1;
    sessionStorage.setItem('profile', JSON.stringify(localProfile));

    const { state } = await import('./appCore.js');
    platformState.profile.face_signature = true;
    platformState.profile.user_consent = 1;

    document.getElementById('selfie-modal').classList.add('hidden');
    showToast('Facial signature enrolled successfully.');
    
    window.location.hash = '#/discover-me';
    router();

  } catch (err) {
    console.error('Selfie save error:', err);
  }
});
