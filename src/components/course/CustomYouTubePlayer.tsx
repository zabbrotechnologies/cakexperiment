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
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        backgroundColor: '#000000',
        overflow: 'hidden',
        userSelect: 'none'
      }}
    >
      {/* Non-interactive YouTube IFrame Host (sits above the 52px control bar so captions are never clipped) */}
      <div
        ref={hostRef}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: '52px',
          width: '100%',
          height: 'calc(100% - 52px)',
          pointerEvents: 'none'
        }}
      />

      {/* Transparent Click-to-Pause Overlay while playing (above bottom 52px bar) */}
      {isPlaying && (
        <div
          onClick={togglePlay}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: '52px',
            zIndex: 2,
            cursor: 'pointer'
          }}
        />
      )}

      {/* Paused / Idle Cover Overlay (matches iframe box above 52px bar so play button aligns with YouTube's center) */}
      {!isPlaying && (
        <div
          onClick={togglePlay}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: '52px',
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

      {/* Solid Opaque #000000 52px Bottom Control Bar (covers YouTube branding & Share/Watch Later) */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: '52px',
          backgroundColor: '#000000',
          zIndex: 4,
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem',
          padding: '0 1rem',
          color: '#FFFFFF'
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
            padding: '0.25rem'
          }}
        >
          {isPlaying ? <Pause size={18} /> : <Play size={18} fill="#FFFFFF" />}
        </button>

        <span style={{ fontSize: '0.78rem', fontVariantNumeric: 'tabular-nums', minWidth: '82px', color: '#E5E7EB' }}>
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
            padding: '0.2rem 0.4rem',
            fontSize: '0.75rem',
            cursor: 'pointer'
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
            gap: '0.25rem',
            padding: '0.2rem 0.45rem',
            fontSize: '0.72rem',
            fontWeight: 600
          }}
        >
          <Captions size={15} />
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
            padding: '0.25rem'
          }}
        >
          {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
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
            padding: '0.25rem'
          }}
        >
          {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
        </button>
      </div>
    </div>
  );
};
