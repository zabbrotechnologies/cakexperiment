import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, Captions } from 'lucide-react';

interface CustomYouTubePlayerProps {
  videoId: string;
  title?: string;
}

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoadPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise<void>((resolve) => {
    const existingCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (existingCallback) existingCallback();
      resolve();
    };

    const existingScript = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });

  return ytApiLoadPromise;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const CustomYouTubePlayer: React.FC<CustomYouTubePlayerProps> = ({ videoId, title }) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<any>(null);

  const [isReady, setIsReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const captionsEnabledRef = useRef(false);

  useEffect(() => {
    let destroyed = false;
    setIsReady(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    loadYouTubeIframeApi().then(() => {
      if (destroyed || !hostRef.current || !window.YT?.Player) return;

      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {}
        playerRef.current = null;
      }

      playerRef.current = new window.YT.Player(hostRef.current, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          controls: 0,
          disablekb: 1,
          fs: 0,
          rel: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          playsinline: 1,
          cc_load_policy: 0,
          origin: window.location.origin
        },
        events: {
          onReady: (e: any) => {
            if (destroyed) return;
            setIsReady(true);
            try {
              const dur = e.target.getDuration();
              if (dur) setDuration(dur);
              setIsMuted(Boolean(e.target.isMuted?.()));
              if (captionsEnabledRef.current) {
                e.target.loadModule?.('captions');
              } else {
                e.target.unloadModule?.('captions');
              }
            } catch {}
          },
          onApiChange: (e: any) => {
            if (destroyed) return;
            try {
              if (captionsEnabledRef.current) {
                const tracks = e.target.getOption?.('captions', 'tracklist');
                if (Array.isArray(tracks) && tracks.length > 0) {
                  const preferred = tracks.find((t: any) => t.languageCode?.startsWith('en')) || tracks[0];
                  e.target.setOption?.('captions', 'track', { languageCode: preferred.languageCode });
                }
              }
            } catch {}
          },
          onStateChange: (e: any) => {
            if (destroyed || !window.YT?.PlayerState) return;
            const st = e.data;
            if (st === window.YT.PlayerState.PLAYING) {
              setIsPlaying(true);
              try {
                const dur = e.target.getDuration();
                if (dur) setDuration(dur);
              } catch {}
            } else if (
              st === window.YT.PlayerState.PAUSED ||
              st === window.YT.PlayerState.ENDED ||
              st === window.YT.PlayerState.CUED
            ) {
              setIsPlaying(false);
            }
          }
        }
      });
    });

    return () => {
      destroyed = true;
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {}
        playerRef.current = null;
      }
    };
  }, [videoId]);

  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      try {
        const t = playerRef.current?.getCurrentTime?.() || 0;
        const d = playerRef.current?.getDuration?.() || 0;
        setCurrentTime(t);
        if (d) setDuration(d);
      } catch {}
    }, 250);
    return () => clearInterval(interval);
  }, [isPlaying]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = () => {
    if (!playerRef.current || !isReady) return;
    try {
      if (isPlaying) {
        playerRef.current.pauseVideo();
      } else {
        playerRef.current.playVideo();
      }
    } catch {}
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextTime = Number(e.target.value);
    setCurrentTime(nextTime);
    try {
      playerRef.current?.seekTo?.(nextTime, true);
    } catch {}
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    try {
      playerRef.current?.setPlaybackRate?.(rate);
    } catch {}
  };

  const toggleMute = () => {
    if (!playerRef.current) return;
    try {
      if (isMuted) {
        playerRef.current.unMute();
        setIsMuted(false);
      } else {
        playerRef.current.mute();
        setIsMuted(true);
      }
    } catch {}
  };

  const toggleCaptions = () => {
    const next = !captionsEnabled;
    captionsEnabledRef.current = next;
    setCaptionsEnabled(next);
    const player = playerRef.current;
    if (!player || !isReady) return;
    try {
      if (next) {
        player.loadModule?.('captions');
        const tracks = player.getOption?.('captions', 'tracklist');
        if (Array.isArray(tracks) && tracks.length > 0) {
          const preferred = tracks.find((t: any) => t.languageCode?.startsWith('en')) || tracks[0];
          player.setOption?.('captions', 'track', { languageCode: preferred.languageCode });
        }
      } else {
        player.setOption?.('captions', 'track', {});
        player.unloadModule?.('captions');
      }
    } catch {}
  };

  const toggleFullscreen = async () => {
    if (!wrapperRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await wrapperRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

  return (
    <div
      ref={wrapperRef}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={title || 'Course Video Player'}
      style={{
        position: 'relative',
        width: '100%',
        height: isFullscreen ? '100%' : 'auto',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#000000',
        overflow: 'hidden',
        userSelect: 'none'
      }}
    >
      {/* 16:9 Video Stage (full-width edge-to-edge; captions & center play button stay 100% aligned) */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          ...(isFullscreen ? { flex: 1, minHeight: 0 } : { paddingTop: '56.25%' }),
          backgroundColor: '#000000',
          overflow: 'hidden'
        }}
      >
        {/* Non-interactive YouTube IFrame Host */}
        <div
          ref={hostRef}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none'
          }}
        />

        {/* Transparent Click-to-Pause Overlay while playing */}
        {isPlaying && (
          <div
            onClick={togglePlay}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 2,
              cursor: 'pointer'
            }}
          />
        )}

        {/* Paused / Idle Cover Overlay */}
        {!isPlaying && (
          <div
            onClick={togglePlay}
            style={{
              position: 'absolute',
              inset: 0,
              backgroundColor: 'transparent',
              zIndex: 3,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: isReady ? 'pointer' : 'default'
            }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              disabled={!isReady}
              aria-label="Play video"
              style={{
                width: '68px',
                height: '68px',
                borderRadius: '50%',
                border: 'none',
                backgroundColor: '#A95768',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: isReady ? 'pointer' : 'wait',
                boxShadow: '0 8px 28px rgba(0, 0, 0, 0.5)',
                opacity: isReady ? 1 : 0.75
              }}
            >
              <Play size={28} fill="#FFFFFF" color="#FFFFFF" style={{ marginLeft: '3px' }} />
            </button>
          </div>
        )}
      </div>

      {/* Solid Opaque #000000 Bottom Control Bar (sits below 16:9 stage so captions are never clipped & fits 360px mobile) */}
      <div
        style={{
          width: '100%',
          height: '46px',
          backgroundColor: '#000000',
          zIndex: 4,
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem',
          padding: '0 0.6rem',
          color: '#FFFFFF',
          boxSizing: 'border-box',
          flexShrink: 0
        }}
      >
        <button
          type="button"
          onClick={togglePlay}
          disabled={!isReady}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          style={{
            background: 'none',
            border: 'none',
            color: '#FFFFFF',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            padding: '0.2rem',
            flexShrink: 0
          }}
        >
          {isPlaying ? <Pause size={17} /> : <Play size={17} fill="#FFFFFF" />}
        </button>

        <span
          style={{
            fontSize: '0.72rem',
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            color: '#E5E7EB',
            flexShrink: 0
          }}
        >
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>

        <input
          type="range"
          min={0}
          max={duration || 100}
          step={0.5}
          value={Math.min(currentTime, duration || 100)}
          onChange={handleSeek}
          aria-label="Seek video"
          style={{
            flex: 1,
            minWidth: 0,
            width: '100%',
            accentColor: '#A95768',
            cursor: 'pointer',
            height: '4px'
          }}
        />

        <select
          value={playbackRate}
          onChange={(e) => handleSpeedChange(Number(e.target.value))}
          aria-label="Playback speed"
          style={{
            backgroundColor: '#1F1F1F',
            color: '#FFFFFF',
            border: '1px solid #3F3F46',
            borderRadius: '6px',
            padding: '0.18rem 0.25rem',
            fontSize: '0.72rem',
            cursor: 'pointer',
            flexShrink: 0
          }}
        >
          <option value={1}>1x</option>
          <option value={1.25}>1.25x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>

        <button
          type="button"
          onClick={toggleCaptions}
          disabled={!isReady}
          aria-label={captionsEnabled ? 'Turn off captions' : 'Turn on captions'}
          aria-pressed={captionsEnabled}
          title={captionsEnabled ? 'Captions On' : 'Captions Off'}
          style={{
            backgroundColor: captionsEnabled ? '#A95768' : 'transparent',
            border: captionsEnabled ? '1px solid #A95768' : '1px solid #3F3F46',
            borderRadius: '6px',
            color: '#FFFFFF',
            cursor: isReady ? 'pointer' : 'default',
            display: 'flex',
            alignItems: 'center',
            gap: '0.2rem',
            padding: '0.18rem 0.35rem',
            fontSize: '0.68rem',
            fontWeight: 600,
            flexShrink: 0
          }}
        >
          <Captions size={14} />
          <span>CC</span>
        </button>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          style={{
            background: 'none',
            border: 'none',
            color: '#FFFFFF',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            padding: '0.2rem',
            flexShrink: 0
          }}
        >
          {isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>

        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          style={{
            background: 'none',
            border: 'none',
            color: '#FFFFFF',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            padding: '0.2rem',
            flexShrink: 0
          }}
        >
          {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
        </button>
      </div>
    </div>
  );
};
