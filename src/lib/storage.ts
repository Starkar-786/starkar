export const MAX_PHOTO_BYTES = 500 * 1024; // 500KB max per photo
export const MAX_VIDEO_BYTES = 10 * 1024 * 1024; // 10MB max per Reel/video
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10MB max per Song/audio
export const MAX_VIDEO_HEIGHT = 720;
export const MAX_VIDEO_WIDTH = 1280;

export const SUPABASE_UPLOADS_BUCKET = 'uploads';

export type StorageFolder =
  | 'photos'
  | 'videos'
  | 'audio'
  | 'avatars'
  | 'qr'
  | 'receipts'
  | 'starkar/photos'
  | 'starkar/videos'
  | 'starkar/audio'
  | 'starkar/avatars'
  | 'starkar/qr'
  | 'starkar/receipts';

function normalizeFolder(folder: StorageFolder): string {
  return folder.replace(/^starkar\//, '').replace(/[^a-z0-9_-]/gi, '') || 'photos';
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to compress photo.'));
      },
      mime,
      quality,
    );
  });
}

/**
 * Compresses any photo iteratively via Canvas until it is strictly <= 500KB.
 */
export async function compressPhotoUnder500KB(file: File, maxDimension = 1280): Promise<Blob> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please select a valid image file (JPEG, PNG, WebP).');
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to read image file.'));
      el.src = bitmapUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    let dimLimit = maxDimension;

    const qualitySteps = [0.85, 0.72, 0.6, 0.48, 0.36];
    let bestBlob: Blob | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      let targetW = width;
      let targetH = height;
      if (targetW > dimLimit || targetH > dimLimit) {
        if (targetW >= targetH) {
          targetH = Math.round((targetH * dimLimit) / targetW);
          targetW = dimLimit;
        } else {
          targetW = Math.round((targetW * dimLimit) / targetH);
          targetH = dimLimit;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, targetW);
      canvas.height = Math.max(1, targetH);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Image compression is unavailable in this browser.');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      for (const q of qualitySteps) {
        const blob = await canvasToBlob(canvas, 'image/jpeg', q);
        bestBlob = blob;
        if (blob.size <= MAX_PHOTO_BYTES) {
          return blob;
        }
      }
      dimLimit = Math.round(dimLimit * 0.7);
    }

    if (bestBlob && bestBlob.size <= MAX_PHOTO_BYTES) {
      return bestBlob;
    }
    throw new Error('Photo could not be compressed under 500KB. Please pick a smaller image.');
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

function readVideoMeta(file: File): Promise<{ width: number; height: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
      v.remove();
    };
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ width: 0, height: 0, duration: 0 });
    }, 4500);
    v.onloadedmetadata = () => {
      if (settled) return;
      settled = true;
      const info = {
        width: v.videoWidth || 0,
        height: v.videoHeight || 0,
        duration: Number.isFinite(v.duration) ? v.duration : 0,
      };
      cleanup();
      resolve(info);
    };
    v.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Could not read video file metadata.'));
    };
    v.src = url;
  });
}

function fitWithin720p(w: number, h: number): { width: number; height: number } {
  if (!w || !h) return { width: 720, height: 1280 };
  const isPortrait = h > w;
  const maxW = isPortrait ? MAX_VIDEO_HEIGHT : MAX_VIDEO_WIDTH;
  const maxH = isPortrait ? MAX_VIDEO_WIDTH : MAX_VIDEO_HEIGHT;
  if (w <= maxW && h <= maxH) return { width: w, height: h };
  const scale = Math.min(maxW / w, maxH / h);
  return {
    width: Math.max(2, Math.floor((w * scale) / 2) * 2),
    height: Math.max(2, Math.floor((h * scale) / 2) * 2),
  };
}

/**
 * Compresses video strictly to max 720p and max 10MB per Reel before uploading.
 */
export async function compressVideoMax720p10MB(
  file: File,
  onStatus?: (msg: string) => void,
): Promise<Blob> {
  if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|m4v|mkv|avi|3gp)$/i.test(file.name)) {
    throw new Error('Please choose a valid video file (MP4, MOV, WebM).');
  }

  onStatus?.('Checking video size & resolution…');
  let meta = { width: 0, height: 0, duration: 0 };
  try {
    meta = await readVideoMeta(file);
  } catch {
    if (file.size <= MAX_VIDEO_BYTES) {
      return file;
    }
    throw new Error('Video is larger than 10MB and could not be compressed in this browser. Please select a clip under 10MB.');
  }

  const fitted = fitWithin720p(meta.width, meta.height);
  const alreadyUnderLimit =
    file.size <= MAX_VIDEO_BYTES &&
    (meta.width === 0 || (meta.width <= fitted.width && meta.height <= fitted.height));

  if (alreadyUnderLimit) {
    return file;
  }

  if (typeof MediaRecorder === 'undefined') {
    if (file.size <= MAX_VIDEO_BYTES) return file;
    throw new Error(
      'Video is larger than 10MB. Please compress or trim it to 720p / under 10MB before uploading.',
    );
  }

  onStatus?.('Compressing video to 720p (max 10MB)…');

  const sourceUrl = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.src = sourceUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Unable to decode video for compression.'));
    });

    const canvas = document.createElement('canvas');
    canvas.width = fitted.width;
    canvas.height = fitted.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Video compression canvas unavailable.');

    const stream = canvas.captureStream(30);
    const videoWithCapture = video as HTMLVideoElement & {
      captureStream?: () => MediaStream;
      mozCaptureStream?: () => MediaStream;
    };
    try {
      const audioStream = videoWithCapture.captureStream?.() || videoWithCapture.mozCaptureStream?.();
      audioStream?.getAudioTracks().forEach((track) => stream.addTrack(track));
    } catch {
      // Proceed silently if browser blocks audio track capture during canvas re-encode
    }

    const durationSec = Math.max(1, meta.duration || 15);
    const targetBitsPerSec = Math.max(
      350_000,
      Math.min(1_800_000, Math.floor((MAX_VIDEO_BYTES * 0.78 * 8) / durationSec)),
    );

    const candidateMime = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ].find((m) => MediaRecorder.isTypeSupported(m));

    const recorder = new MediaRecorder(stream, {
      ...(candidateMime ? { mimeType: candidateMime } : {}),
      videoBitsPerSecond: targetBitsPerSec,
      audioBitsPerSecond: 64_000,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const stopPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: candidateMime || 'video/webm' });
        resolve(blob);
      };
      recorder.onerror = () => reject(new Error('Video compression failed.'));
    });

    let rafId = 0;
    const drawFrame = () => {
      if (video.paused || video.ended) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      rafId = requestAnimationFrame(drawFrame);
    };

    recorder.start(250);
    await video.play();
    drawFrame();

    await new Promise<void>((resolve) => {
      video.onended = () => resolve();
    });
    cancelAnimationFrame(rafId);
    recorder.stop();
    const compressedBlob = await stopPromise;

    if (compressedBlob.size > MAX_VIDEO_BYTES) {
      throw new Error(
        `Video is ${(compressedBlob.size / (1024 * 1024)).toFixed(1)}MB even after compression (max 10MB). Please trim the Reel shorter.`,
      );
    }
    return compressedBlob;
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

function resolveFileExtension(fileName: string, contentType: string, fallbackExt: string): string {
  const fromName = fileName.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (fromName && fromName.length <= 6) return fromName;
  if (contentType.includes('jpeg')) return 'jpg';
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  if (contentType.includes('webm')) return 'webm';
  if (contentType.includes('mp4')) return 'mp4';
  if (contentType.includes('mpeg') || contentType.includes('mp3')) return 'mp3';
  if (contentType.includes('wav')) return 'wav';
  if (contentType.includes('ogg')) return 'ogg';
  return fallbackExt;
}

export const CLOUDINARY_CLOUD_NAME = 'vg5nimjt';
export const CLOUDINARY_UPLOAD_PRESET = 'starkar_upload';
export const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`;

export async function uploadToCloudinary(
  blob: Blob | File,
  fileName: string,
  onProgress?: (pct: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', blob, fileName);
    formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', CLOUDINARY_UPLOAD_URL);

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
          onProgress(pct);
        }
      };
    }

    xhr.onload = () => {
      try {
        const text = xhr.responseText || '{}';
        const data = JSON.parse(text) as {
          secure_url?: string;
          url?: string;
          error?: { message?: string };
        };

        if (xhr.status >= 200 && xhr.status < 300) {
          const resultUrl = data.secure_url || data.url;
          if (!resultUrl) {
            reject(new Error('Cloudinary Upload Failed: No URL returned from Cloudinary.'));
            return;
          }
          const secure = resultUrl.startsWith('http://')
            ? resultUrl.replace(/^http:\/\//, 'https://')
            : resultUrl;
          onProgress?.(100);
          resolve(secure);
        } else {
          const errorMsg =
            data.error?.message ||
            xhr.statusText ||
            `HTTP ${xhr.status} error`;
          reject(new Error(`Cloudinary Upload Failed: ${errorMsg}`));
        }
      } catch {
        reject(
          new Error(
            `Cloudinary Upload Failed: Server returned invalid response (${xhr.status} ${xhr.statusText}).`,
          ),
        );
      }
    };

    xhr.onerror = () => {
      reject(new Error('Cloudinary Upload Failed: Network connection error. Please check your internet connection.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Cloudinary Upload Failed: Request timed out.'));
    };

    xhr.send(formData);
  });
}

export async function uploadPhotoToStorage(
  file: File,
  _folder: StorageFolder = 'photos',
  onProgress?: (pct: number) => void,
): Promise<string> {
  const compressed = await compressPhotoUnder500KB(file);
  const safeBase = file.name.replace(/\.[^.]+$/, '') || 'photo';
  return uploadToCloudinary(compressed, `${safeBase}.jpg`, onProgress);
}

export async function uploadBlobPhotoToStorage(
  blob: Blob,
  _folder: StorageFolder = 'photos',
  name = 'photo.jpg',
): Promise<string> {
  return uploadToCloudinary(blob, name);
}

export async function uploadVideoToStorage(
  file: File,
  onProgress?: (pct: number) => void,
  onStatus?: (msg: string) => void,
): Promise<string> {
  const compressed = await compressVideoMax720p10MB(file, onStatus);
  onStatus?.('Uploading Reel to Cloudinary…');
  const contentType = compressed.type || file.type || 'video/mp4';
  const ext = contentType.includes('webm') ? 'webm' : 'mp4';
  const safeBase = file.name.replace(/\.[^.]+$/, '') || 'reel';
  return uploadToCloudinary(compressed, `${safeBase}.${ext}`, onProgress);
}

export async function uploadAudioToStorage(
  file: File,
  onProgress?: (pct: number) => void,
): Promise<string> {
  if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|wav|ogg|aac)$/i.test(file.name)) {
    throw new Error('Upload Failed: Valid audio file select karein (MP3, M4A, WAV, OGG, AAC).');
  }
  if (file.size > MAX_AUDIO_BYTES) {
    throw new Error('Upload Failed: Audio file 10MB se bada hai.');
  }
  return uploadToCloudinary(file, file.name || 'track.mp3', onProgress);
}
