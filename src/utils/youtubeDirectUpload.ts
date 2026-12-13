export type YouTubeUploadState =
  | 'Preparing upload'
  | 'Uploading'
  | 'Upload interrupted'
  | 'Resuming upload'
  | 'Upload completed'
  | 'Processing video'
  | 'Ready to play'
  | 'Failed';

export interface YouTubeUploadProgress {
  state: YouTubeUploadState;
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  currentChunk: number;
  totalChunks: number;
}

export interface StartYouTubeUploadOptions {
  file: File;
  lessonId: string;
  courseId?: string;
  lessonTitle?: string;
  courseTitle?: string;
  signal?: AbortSignal;
  onProgress?: (progress: YouTubeUploadProgress) => void;
}

export interface YouTubeUploadResult {
  videoId: string;
  embedUrl: string;
  privacyStatus: string;
  processingStatus: 'processing' | 'succeeded' | 'failed';
  videoStatus: 'processing' | 'ready' | 'failed';
  durationSeconds?: number;
  durationFormatted?: string;
}

export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const vParam = url.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const parts = url.pathname.split('/').filter(Boolean);
      const markerIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'live' || p === 'v');
      if (markerIdx !== -1 && parts[markerIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[markerIdx + 1])) {
        return parts[markerIdx + 1];
      }
    }
  } catch {
    const match = trimmed.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }

  return null;
}

function getAuthHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('cakexperiment_auth_token') : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function queryUploadedOffset(
  uploadUrl: string,
  totalBytes: number,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Range', `bytes */${totalBytes}`);

    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status === 308) {
        const range = xhr.getResponseHeader('Range') || xhr.getResponseHeader('range');
        if (range) {
          const match = range.match(/bytes=0-(\d+)/i);
          if (match) {
            resolve(Number(match[1]) + 1);
            return;
          }
        }
        resolve(0);
        return;
      }
      if (xhr.status === 200 || xhr.status === 201) {
        resolve(totalBytes);
        return;
      }
      reject(new Error(`Unable to query YouTube upload offset (${xhr.status})`));
    };
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network error while checking YouTube upload offset.'));
    };
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Upload cancelled by user.'));
    };
    xhr.send();
  });
}

function putChunkXhr(
  uploadUrl: string,
  chunkBlob: Blob,
  start: number,
  endExclusive: number,
  totalBytes: number,
  mimeType: string,
  signal: AbortSignal | undefined,
  onChunkProgress: (loadedInChunk: number) => void
): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', mimeType || 'video/mp4');
    xhr.setRequestHeader('Content-Range', `bytes ${start}-${endExclusive - 1}/${totalBytes}`);

    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onChunkProgress(evt.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ status: xhr.status, responseText: xhr.responseText || '' });
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network connection interrupted during YouTube chunk upload.'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Upload cancelled by user.'));
    };

    xhr.send(chunkBlob);
  });
}

export async function startYouTubeDirectUpload(
  options: StartYouTubeUploadOptions
): Promise<YouTubeUploadResult> {
  const { file, lessonId, courseId, lessonTitle, courseTitle, signal, onProgress } = options;
  const chunkSize = 8 * 1024 * 1024; // 8 MB chunks directly to YouTube
  const totalBytes = file.size;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
  const mimeType = file.type || 'video/mp4';

  const emit = (state: YouTubeUploadState, uploadedBytes: number, currentChunk: number) => {
    onProgress?.({
      state,
      uploadedBytes,
      totalBytes,
      percent: totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 0,
      currentChunk,
      totalChunks
    });
  };

  emit('Preparing upload', 0, 0);

  // Step 1: Ask backend to create a YouTube resumable upload URL
  const initRes = await fetch('/api/admin/storage/youtube/create-upload-session', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify({
      filename: file.name,
      fileSize: totalBytes,
      mimeType,
      lessonId,
      courseId: courseId || 'course',
      lessonTitle: lessonTitle || '',
      courseTitle: courseTitle || ''
    }),
    signal
  });

  if (!initRes.ok) {
    const errJson = await initRes.json().catch(() => ({}));
    throw new Error(errJson.error || `Failed to start YouTube upload session (${initRes.status})`);
  }

  const { uploadUrl } = (await initRes.json()) as { uploadUrl: string };
  if (!uploadUrl) {
    throw new Error('Server did not return a YouTube resumable upload URL.');
  }

  // Step 2: Stream 8 MB chunks directly from browser -> YouTube via XMLHttpRequest
  let offset = 0;
  let uploadedVideoId = '';
  let attempts = 0;

  while (offset < totalBytes && !uploadedVideoId) {
    if (signal?.aborted) {
      throw new Error('Upload cancelled by user.');
    }

    const end = Math.min(offset + chunkSize, totalBytes);
    const chunkBlob = file.slice(offset, end);
    const currentChunk = Math.min(totalChunks, Math.floor(offset / chunkSize) + 1);

    emit(attempts > 0 ? 'Resuming upload' : 'Uploading', offset, currentChunk);

    try {
      const res = await putChunkXhr(
        uploadUrl,
        chunkBlob,
        offset,
        end,
        totalBytes,
        mimeType,
        signal,
        (loadedInChunk) => {
          emit('Uploading', Math.min(totalBytes, offset + loadedInChunk), currentChunk);
        }
      );

      if (res.status === 308) {
        attempts = 0;
        offset = end;
        emit('Uploading', offset, currentChunk);
        continue;
      }

      if (res.status === 200 || res.status === 201) {
        const parsed = JSON.parse(res.responseText || '{}');
        uploadedVideoId = parsed.id || '';
        if (!uploadedVideoId) {
          throw new Error('YouTube upload completed but did not return a video ID.');
        }
        offset = totalBytes;
        emit('Upload completed', totalBytes, totalChunks);
        break;
      }

      throw new Error(`YouTube rejected chunk (${res.status}): ${res.responseText.slice(0, 200)}`);
    } catch (err: any) {
      if (signal?.aborted || err?.message === 'Upload cancelled by user.') {
        throw err;
      }
      attempts += 1;
      if (attempts > 3) {
        emit('Failed', offset, currentChunk);
        throw err;
      }
      emit('Upload interrupted', offset, currentChunk);
      await new Promise((r) => setTimeout(r, 900 * attempts));
      // Query YouTube for exact persisted byte offset before resuming
      try {
        offset = await queryUploadedOffset(uploadUrl, totalBytes, signal);
      } catch {
        // Keep current offset and retry
      }
    }
  }

  // Step 3: Notify backend to verify status and update lesson metadata
  emit('Processing video', totalBytes, totalChunks);
  const completeRes = await fetch('/api/admin/storage/youtube/complete-upload', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify({
      videoId: uploadedVideoId,
      lessonId,
      filename: file.name,
      fileSize: totalBytes,
      mimeType
    }),
    signal
  });

  if (!completeRes.ok) {
    const errJson = await completeRes.json().catch(() => ({}));
    throw new Error(errJson.error || `Failed to finalize YouTube upload (${completeRes.status})`);
  }

  const completed = (await completeRes.json()) as YouTubeUploadResult;
  if (completed.videoStatus === 'ready') {
    emit('Ready to play', totalBytes, totalChunks);
  }
  return completed;
}

export async function pollYouTubeVideoStatus(
  videoId: string,
  lessonId?: string,
  signal?: AbortSignal
): Promise<{
  videoId: string;
  privacyStatus: string;
  processingStatus: 'processing' | 'succeeded' | 'failed';
  videoStatus: 'processing' | 'ready' | 'failed';
  durationSeconds?: number;
  durationFormatted?: string;
}> {
  const params = new URLSearchParams({ videoId });
  if (lessonId) params.set('lessonId', lessonId);

  const res = await fetch(`/api/admin/storage/youtube/video-status?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    headers: getAuthHeaders(),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Status check failed (${res.status})`);
  }

  return res.json();
}

export async function deleteYouTubeLessonVideo(options: {
  videoId?: string;
  lessonId?: string;
  clearLesson?: boolean;
}): Promise<{
  success: boolean;
  deletedFromYouTube: boolean;
  alreadyMissing?: boolean;
  requiresReauth?: boolean;
  clearedLesson?: boolean;
  warning?: string;
}> {
  const res = await fetch('/api/admin/storage/youtube/delete-video', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(options)
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || `Delete video failed (${res.status})`);
  }

  return res.json();
}
