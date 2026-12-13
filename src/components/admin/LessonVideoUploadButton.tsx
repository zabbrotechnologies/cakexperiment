import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  UploadCloud,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Trash2,
  Film,
  X,
  Link as LinkIcon,
  Loader2
} from 'lucide-react';
import { extractVideoDuration } from '../../utils/videoDuration';
import {
  startYouTubeDirectUpload,
  pollYouTubeVideoStatus,
  extractYouTubeVideoId,
  deleteYouTubeLessonVideo,
  YouTubeUploadState
} from '../../utils/youtubeDirectUpload';

export interface YouTubeLessonVideoPayload {
  videoReference: string;
  videoProvider: 'youtube';
  youtubeVideoId: string;
  youtubePrivacyStatus: string;
  youtubeProcessingStatus: string;
  videoStatus: string;
  filename?: string;
  sizeBytes?: number;
  durationFormatted?: string;
  durationSeconds?: number;
}

interface LessonVideoUploadButtonProps {
  lessonId: string;
  lessonTitle: string;
  courseId?: string;
  courseTitle?: string;
  currentVideoReference?: string;
  videoProvider?: string;
  youtubeVideoId?: string;
  youtubeProcessingStatus?: string;
  videoStatus?: string;
  videoFilename?: string;
  videoSize?: number;
  onVideoUploaded: (payload: YouTubeLessonVideoPayload) => void;
  onVideoRemoved: () => void;
  disabled?: boolean;
}

export const LessonVideoUploadButton: React.FC<LessonVideoUploadButtonProps> = ({
  lessonId,
  lessonTitle,
  courseId,
  courseTitle,
  currentVideoReference,
  youtubeVideoId,
  youtubeProcessingStatus,
  videoStatus,
  videoFilename,
  videoSize,
  onVideoUploaded,
  onVideoRemoved,
  disabled
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [mode, setMode] = useState<'upload' | 'paste'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pasteInput, setPasteInput] = useState('');
  const [uploadState, setUploadState] = useState<YouTubeUploadState | 'idle'>('idle');
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [uploadedBytes, setUploadedBytes] = useState<number>(0);
  const [currentChunk, setCurrentChunk] = useState<number>(0);
  const [totalChunks, setTotalChunks] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isFetchingMeta, setIsFetchingMeta] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const durationPromiseRef = useRef<Promise<{ formatted: string; seconds: number } | null> | null>(null);

  const resolvedYoutubeId =
    youtubeVideoId || extractYouTubeVideoId(currentVideoReference || '') || '';
  const hasExistingVideo = Boolean(resolvedYoutubeId);

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const resetModalState = () => {
    setSelectedFile(null);
    setPasteInput('');
    setUploadState('idle');
    setProgressPercent(0);
    setUploadedBytes(0);
    setCurrentChunk(0);
    setTotalChunks(0);
    setErrorMessage(null);
  };

  const openModal = (initialMode: 'upload' | 'paste' = 'upload') => {
    resetModalState();
    setMode(initialMode);
    setModalOpen(true);
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setSelectedFile(file);
    setErrorMessage(null);
    setUploadState('idle');
    durationPromiseRef.current = extractVideoDuration(file).catch(() => null);
  };

  const handleStartDirectUpload = async () => {
    if (!selectedFile) return;

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    setErrorMessage(null);
    setProgressPercent(0);
    setUploadedBytes(0);

    try {
      const result = await startYouTubeDirectUpload({
        file: selectedFile,
        lessonId,
        courseId,
        lessonTitle,
        courseTitle,
        signal: abortController.signal,
        onProgress: (p) => {
          setUploadState(p.state);
          setProgressPercent(p.percent);
          setUploadedBytes(p.uploadedBytes);
          setCurrentChunk(p.currentChunk);
          setTotalChunks(p.totalChunks);
        }
      });

      let finalProcessing = result.processingStatus;
      let finalVideoStatus = result.videoStatus;
      let ytDurationFormatted = result.durationFormatted;
      let ytDurationSeconds = result.durationSeconds;

      // Poll YouTube processing status briefly if still processing (or duration not ready yet)
      if (finalProcessing === 'processing' || !ytDurationFormatted) {
        setUploadState('Processing video');
        for (let attempt = 0; attempt < 18; attempt++) {
          if (abortController.signal.aborted) break;
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const st = await pollYouTubeVideoStatus(result.videoId, lessonId, abortController.signal);
            finalProcessing = st.processingStatus;
            finalVideoStatus = st.videoStatus;
            if (st.durationFormatted) ytDurationFormatted = st.durationFormatted;
            if (st.durationSeconds) ytDurationSeconds = st.durationSeconds;
            if ((st.processingStatus === 'succeeded' && ytDurationFormatted) || st.processingStatus === 'failed') {
              break;
            }
          } catch {
            // Ignore transient polling error
          }
        }
      }

      if (finalProcessing === 'succeeded') {
        setUploadState('Ready to play');
      }

      const detectedMeta = durationPromiseRef.current ? await durationPromiseRef.current : null;
      const previousVideoId = resolvedYoutubeId;

      onVideoUploaded({
        videoReference: result.embedUrl,
        videoProvider: 'youtube',
        youtubeVideoId: result.videoId,
        youtubePrivacyStatus: result.privacyStatus || 'unlisted',
        youtubeProcessingStatus: finalProcessing,
        videoStatus: finalVideoStatus,
        filename: selectedFile.name,
        sizeBytes: selectedFile.size,
        durationFormatted: ytDurationFormatted || detectedMeta?.formatted,
        durationSeconds: ytDurationSeconds || detectedMeta?.seconds
      });

      if (previousVideoId && previousVideoId !== result.videoId) {
        deleteYouTubeLessonVideo({ videoId: previousVideoId, clearLesson: false }).catch(() => {
          // Best-effort cleanup of replaced video on YouTube
        });
      }

      setModalOpen(false);
    } catch (err: any) {
      if (abortController.signal.aborted || err?.message === 'Upload cancelled by user.') {
        setUploadState('idle');
        setErrorMessage('Upload cancelled. Your previous lesson video was preserved.');
      } else {
        setUploadState('Failed');
        setErrorMessage(err?.message || 'YouTube upload failed. Your previous lesson video was preserved.');
      }
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleRemoveVideo = async () => {
    if (isDeleting || disabled) return;
    setIsDeleting(true);
    try {
      const res = await deleteYouTubeLessonVideo({
        videoId: resolvedYoutubeId || undefined,
        lessonId: lessonId || undefined,
        clearLesson: true
      });
      onVideoRemoved();
      if (res.warning) {
        window.alert(res.warning);
      }
    } catch (err: any) {
      window.alert(err?.message || 'Failed to delete lesson video. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleAttachPastedLink = async () => {
    const vid = extractYouTubeVideoId(pasteInput);
    if (!vid) {
      setErrorMessage('Please enter a valid YouTube Unlisted URL (youtu.be/..., youtube.com/watch?v=..., youtube.com/embed/...) or 11-character video ID.');
      return;
    }

    setErrorMessage(null);
    setIsFetchingMeta(true);
    let durationFormatted: string | undefined;
    let durationSeconds: number | undefined;
    let privacyStatus = 'unlisted';
    let processingStatus: 'processing' | 'succeeded' | 'failed' = 'succeeded';
    let resolvedVideoStatus: 'processing' | 'ready' | 'failed' = 'ready';

    try {
      const st = await pollYouTubeVideoStatus(vid, lessonId);
      durationFormatted = st.durationFormatted;
      durationSeconds = st.durationSeconds;
      privacyStatus = st.privacyStatus || 'unlisted';
      processingStatus = st.processingStatus || 'succeeded';
      resolvedVideoStatus = st.videoStatus || 'ready';
    } catch {
      // Allow attaching link even if metadata fetch is temporarily unavailable
    } finally {
      setIsFetchingMeta(false);
    }

    const previousVideoId = resolvedYoutubeId;
    onVideoUploaded({
      videoReference: `https://www.youtube.com/embed/${vid}`,
      videoProvider: 'youtube',
      youtubeVideoId: vid,
      youtubePrivacyStatus: privacyStatus,
      youtubeProcessingStatus: processingStatus,
      videoStatus: resolvedVideoStatus,
      ...(durationFormatted ? { durationFormatted, durationSeconds } : {})
    });

    if (previousVideoId && previousVideoId !== vid) {
      deleteYouTubeLessonVideo({ videoId: previousVideoId, clearLesson: false }).catch(() => {
        // Best-effort cleanup of replaced video on YouTube
      });
    }

    setModalOpen(false);
  };

  const handleCancelUpload = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    } else {
      setModalOpen(false);
    }
  };

  const isUploading =
    uploadState === 'Preparing upload' ||
    uploadState === 'Uploading' ||
    uploadState === 'Upload interrupted' ||
    uploadState === 'Resuming upload' ||
    uploadState === 'Upload completed' ||
    uploadState === 'Processing video';

  const statusLabel =
    videoStatus === 'ready' || youtubeProcessingStatus === 'succeeded'
      ? `YouTube Ready (${resolvedYoutubeId})`
      : videoStatus === 'processing' || youtubeProcessingStatus === 'processing'
      ? `Processing (${resolvedYoutubeId})`
      : `YouTube (${resolvedYoutubeId})`;

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
        {hasExistingVideo ? (
          <>
            <span
              title={videoFilename ? `${videoFilename}${videoSize ? ` • ${formatFileSize(videoSize)}` : ''}` : resolvedYoutubeId}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                fontSize: '0.76rem',
                fontWeight: 600,
                padding: '0.3rem 0.65rem',
                borderRadius: '999px',
                backgroundColor: videoStatus === 'processing' ? '#FFF8E1' : '#E8F5E9',
                color: videoStatus === 'processing' ? '#E65100' : '#2E7D32',
                border: videoStatus === 'processing' ? '1px solid #FFE082' : '1px solid #C8E6C9',
                whiteSpace: 'nowrap'
              }}
            >
              <CheckCircle2 size={13} />
              <span>{statusLabel}</span>
            </span>

            <button
              type="button"
              disabled={disabled}
              onClick={() => openModal('upload')}
              className="btn btn-secondary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.76rem', padding: '0.28rem 0.6rem' }}
            >
              <RefreshCw size={12} /> Replace
            </button>

            <button
              type="button"
              disabled={disabled || isDeleting}
              onClick={handleRemoveVideo}
              title="Delete video from lesson and YouTube"
              style={{
                background: '#FFF5F5',
                border: '1px solid #FFCDD2',
                color: '#D32F2F',
                borderRadius: '6px',
                padding: '0.3rem 0.45rem',
                cursor: isDeleting ? 'wait' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                opacity: isDeleting ? 0.65 : 1
              }}
            >
              {isDeleting ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => openModal('upload')}
            className="btn btn-secondary btn-sm"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              fontSize: '0.78rem',
              padding: '0.32rem 0.7rem',
              borderColor: 'var(--color-berry)',
              color: 'var(--color-berry)'
            }}
          >
            <UploadCloud size={14} /> Add YouTube Video
          </button>
        )}
      </div>

      {modalOpen && createPortal(
        <div
          className="modal-overlay"
          onClick={() => !isUploading && setModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(40, 18, 26, 0.55)',
            backdropFilter: 'blur(4px)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '18px',
              width: '100%',
              maxWidth: '520px',
              padding: '1.75rem',
              boxShadow: '0 24px 60px rgba(40, 18, 26, 0.25)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '1.15rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.2rem', color: 'var(--color-plum)', fontWeight: 700 }}>
                  Attach YouTube Lesson Video
                </h3>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                  Lesson: <strong>{lessonTitle}</strong>
                </p>
              </div>
              {!isUploading && (
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: '0.2rem' }}
                >
                  <X size={18} />
                </button>
              )}
            </div>

            {/* Mode Switcher */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', backgroundColor: 'var(--color-cream)', padding: '0.35rem', borderRadius: '10px' }}>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => { setMode('upload'); setErrorMessage(null); }}
                style={{
                  padding: '0.55rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: isUploading ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                  fontSize: '0.84rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.4rem',
                  backgroundColor: mode === 'upload' ? 'var(--color-berry)' : 'transparent',
                  color: mode === 'upload' ? '#FFFFFF' : 'var(--color-plum)'
                }}
              >
                <UploadCloud size={15} /> Direct Upload
              </button>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => { setMode('paste'); setErrorMessage(null); }}
                style={{
                  padding: '0.55rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: isUploading ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                  fontSize: '0.84rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.4rem',
                  backgroundColor: mode === 'paste' ? 'var(--color-berry)' : 'transparent',
                  color: mode === 'paste' ? '#FFFFFF' : 'var(--color-plum)'
                }}
              >
                <LinkIcon size={15} /> Paste YouTube Link
              </button>
            </div>

            {errorMessage && (
              <div style={{ backgroundColor: '#FFEBEE', color: '#C62828', border: '1px solid #FFCDD2', padding: '0.75rem 1rem', borderRadius: '10px', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <AlertCircle size={16} style={{ flexShrink: 0 }} />
                <span>{errorMessage}</span>
              </div>
            )}

            {mode === 'upload' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.mov,.webm,.mkv"
                  style={{ display: 'none' }}
                  onChange={handleFileSelected}
                />

                {!selectedFile ? (
                  <div
                    onClick={() => !isUploading && fileInputRef.current?.click()}
                    style={{
                      border: '1.5px dashed rgba(163, 61, 89, 0.35)',
                      borderRadius: '12px',
                      padding: '2rem 1.25rem',
                      textAlign: 'center',
                      backgroundColor: 'var(--color-cream)',
                      cursor: 'pointer'
                    }}
                  >
                    <Film size={28} color="var(--color-berry)" style={{ marginBottom: '0.5rem' }} />
                    <div style={{ fontWeight: 600, color: 'var(--color-plum)', fontSize: '0.95rem' }}>
                      Choose Video File to Upload to YouTube (Unlisted)
                    </div>
                    <p style={{ margin: '0.3rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      MP4, MOV, WebM, or MKV • Uploads directly from browser to YouTube
                    </p>
                  </div>
                ) : (
                  <div style={{ backgroundColor: 'var(--color-cream)', padding: '0.9rem 1rem', borderRadius: '12px', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                        <Film size={18} color="var(--color-berry)" style={{ flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, color: 'var(--color-plum)', fontSize: '0.88rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {selectedFile.name}
                          </div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                            {formatFileSize(selectedFile.size)} • {selectedFile.type || 'video'} • Privacy: Unlisted
                          </div>
                        </div>
                      </div>
                      {!isUploading && (
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: '0.76rem', padding: '0.25rem 0.6rem', flexShrink: 0 }}
                        >
                          Change
                        </button>
                      )}
                    </div>

                    {uploadState !== 'idle' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.25rem' }}>
                        <div style={{ width: '100%', height: '8px', backgroundColor: '#E8DCE0', borderRadius: '999px', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${progressPercent}%`,
                              height: '100%',
                              backgroundColor: uploadState === 'Failed' ? '#D32F2F' : 'var(--color-berry)',
                              transition: 'width 0.25s ease'
                            }}
                          />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                          <span>
                            {uploadState}
                            {totalChunks > 0 && uploadState === 'Uploading' ? ` (Chunk ${currentChunk}/${totalChunks})` : ''}
                          </span>
                          <span>
                            {progressPercent}% ({formatFileSize(uploadedBytes)} / {formatFileSize(selectedFile.size)})
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem' }}>
                  <button
                    type="button"
                    onClick={handleCancelUpload}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.86rem' }}
                  >
                    {isUploading ? 'Cancel Upload' : 'Close'}
                  </button>
                  {selectedFile && !isUploading && (
                    <button
                      type="button"
                      onClick={handleStartDirectUpload}
                      className="btn btn-primary"
                      style={{ fontSize: '0.86rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                    >
                      <UploadCloud size={15} /> Start Direct Upload
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, color: 'var(--color-plum)', marginBottom: '0.4rem' }}>
                    Unlisted YouTube URL or 11-Character Video ID
                  </label>
                  <input
                    type="text"
                    value={pasteInput}
                    onChange={(e) => { setPasteInput(e.target.value); setErrorMessage(null); }}
                    placeholder="https://youtu.be/... or https://www.youtube.com/watch?v=... or dQw4w9WgXcQ"
                    className="input-field"
                  />
                  <p style={{ margin: '0.4rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    Supports <code>youtu.be/...</code>, <code>youtube.com/watch?v=...</code>, <code>youtube.com/embed/...</code>, or direct Video ID.
                  </p>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem' }}>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.86rem' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isFetchingMeta}
                    onClick={handleAttachPastedLink}
                    className="btn btn-primary"
                    style={{ fontSize: '0.86rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', opacity: isFetchingMeta ? 0.75 : 1 }}
                  >
                    {isFetchingMeta ? (
                      <>
                        <Loader2 size={15} className="spin" /> Fetching Duration...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={15} /> Attach YouTube Video
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
