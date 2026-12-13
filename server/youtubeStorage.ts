import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import { getDb } from './neonDb.ts';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/userinfo.email'
].join(' ');

let schemaPromise: Promise<void> | null = null;

export async function ensureYouTubeSchema(): Promise<void> {
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    const sql = getDb();
    await sql`
      CREATE TABLE IF NOT EXISTS youtube_storage (
        id TEXT PRIMARY KEY DEFAULT 'default',
        connected_email TEXT,
        channel_id TEXT,
        channel_title TEXT,
        refresh_token TEXT,
        access_token TEXT,
        token_expiry TIMESTAMPTZ,
        is_connected BOOLEAN DEFAULT FALSE,
        last_verified_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS video_provider TEXT DEFAULT 'youtube';`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS youtube_video_id TEXT;`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS youtube_privacy_status TEXT;`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS youtube_processing_status TEXT;`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS video_status TEXT;`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ;`;
    await sql`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`;
  })().catch((err) => {
    schemaPromise = null;
    throw err;
  });
  return schemaPromise;
}

function getYouTubeClientCredentials() {
  const clientId = (process.env.YOUTUBE_CLIENT_ID || '').trim().replace(/^["']|["']$/g, '');
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET || '').trim().replace(/^["']|["']$/g, '');
  if (!clientId || !clientSecret) {
    throw new Error('YouTube OAuth credentials (YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET) are not configured.');
  }
  return { clientId, clientSecret };
}

function getYouTubeRedirectUri(req: IncomingMessage): string {
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
  if (host.includes('localhost') || host.includes('127.0.0.1')) {
    return 'http://localhost:5173/api/admin/storage/youtube/callback';
  }
  const envUri = (process.env.YOUTUBE_REDIRECT_URl_LINK || process.env.YOUTUBE_REDIRECT_URI || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (envUri) return envUri;
  if (host) {
    return `https://${host}/api/admin/storage/youtube/callback`;
  }
  const appBase = (process.env.APP_BASE_URL || 'https://www.thecakexperiment.com').replace(/\/$/, '');
  return `${appBase}/api/admin/storage/youtube/callback`;
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const list: Record<string, string> = {};
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach((cookie) => {
    const [rawName, ...rest] = cookie.split('=');
    const name = rawName?.trim();
    if (!name) return;
    list[name] = decodeURIComponent(rest.join('=').trim());
  });
  return list;
}

function createSignedOAuthState(secret: string): { state: string; nonce: string } {
  const nonce = crypto.randomBytes(24).toString('hex');
  const payload = JSON.stringify({ n: nonce, t: Date.now() });
  const b64 = Buffer.from(payload).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  return { state: `${b64}.${sig}`, nonce };
}

function verifySignedOAuthState(stateStr: string, secret: string, cookieNonce?: string | null): boolean {
  if (!stateStr || !stateStr.includes('.')) return false;
  const [b64, sig] = stateStr.split('.');
  if (!b64 || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  try {
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return false;
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (typeof payload.t !== 'number' || Date.now() - payload.t > 10 * 60 * 1000) return false;
    if (cookieNonce && cookieNonce !== payload.n) return false;
    return true;
  } catch {
    return false;
  }
}

async function getValidYouTubeAccessToken(): Promise<string> {
  await ensureYouTubeSchema();
  const sql = getDb();
  const rows = await sql`
    SELECT refresh_token, access_token, token_expiry, is_connected
    FROM youtube_storage
    WHERE id = 'default'
    LIMIT 1;
  `;

  if (rows.length === 0 || !rows[0].refresh_token || !rows[0].is_connected) {
    throw new Error('YouTube account is not connected. Please authorize YouTube in Admin Settings.');
  }

  const record = rows[0];
  const expiry = record.token_expiry ? new Date(record.token_expiry).getTime() : 0;
  if (record.access_token && expiry - Date.now() > 5 * 60 * 1000) {
    return record.access_token;
  }

  const { clientId, clientSecret } = getYouTubeClientCredentials();
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: record.refresh_token,
      grant_type: 'refresh_token'
    }).toString()
  });

  if (!res.ok) {
    const errText = await res.text();
    await sql`
      UPDATE youtube_storage
      SET is_connected = FALSE, updated_at = NOW()
      WHERE id = 'default';
    `;
    throw new Error(`Failed to refresh YouTube token (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  const newExpiry = new Date(Date.now() + (data.expires_in || 3600) * 1000);
  await sql`
    UPDATE youtube_storage
    SET access_token = ${data.access_token},
        token_expiry = ${newExpiry.toISOString()},
        last_verified_at = NOW(),
        updated_at = NOW()
    WHERE id = 'default';
  `;
  return data.access_token;
}

export async function handleYouTubeAuth(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { clientId, clientSecret } = getYouTubeClientCredentials();
  const redirectUri = getYouTubeRedirectUri(req);
  const { state, nonce } = createSignedOAuthState(clientSecret);

  const isProd = process.env.NODE_ENV === 'production' || Boolean(req.headers.host && !req.headers.host.includes('localhost'));
  const cookieFlags = isProd ? '; Secure' : '';

  const authUrl = new URL(GOOGLE_AUTH_URL);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', YOUTUBE_SCOPES);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', state);

  res.statusCode = 302;
  res.setHeader('Location', authUrl.toString());
  res.setHeader(
    'Set-Cookie',
    `cakexperiment_yt_oauth_state=${nonce}; HttpOnly; Path=/; SameSite=Lax; Max-Age=600${cookieFlags}`
  );
  res.end();
}

export async function handleYouTubeCallback(
  rawUrl: string,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const parsedUrl = new URL(rawUrl, 'http://localhost');
  const code = parsedUrl.searchParams.get('code');
  const state = parsedUrl.searchParams.get('state');
  const error = parsedUrl.searchParams.get('error');

  if (error || !code || !state) {
    const msg = error || 'Missing authorization code';
    res.statusCode = 302;
    res.setHeader('Location', `/admin/settings?youtube=error&message=${encodeURIComponent(msg)}`);
    res.end();
    return;
  }

  try {
    const { clientId, clientSecret } = getYouTubeClientCredentials();
    const cookies = parseCookies(req);
    const cookieNonce = cookies['cakexperiment_yt_oauth_state'];

    if (!verifySignedOAuthState(state, clientSecret, cookieNonce)) {
      res.statusCode = 302;
      res.setHeader('Location', '/admin/settings?youtube=error&message=Invalid+or+expired+OAuth+state');
      res.end();
      return;
    }

    const redirectUri = getYouTubeRedirectUri(req);
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      }).toString()
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`Token exchange failed (${tokenRes.status}): ${errText}`);
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    // Fetch Google user email
    let connectedEmail = '';
    try {
      const userRes = await fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${tokens.access_token}` }
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        connectedEmail = userJson.email || '';
      }
    } catch {}

    // Fetch YouTube channel metadata
    let channelId = '';
    let channelTitle = '';
    try {
      const chRes = await fetch(`${YOUTUBE_API_BASE}/channels?part=snippet&mine=true`, {
        headers: { Authorization: `Bearer ${tokens.access_token}` }
      });
      if (chRes.ok) {
        const chJson = (await chRes.json()) as { items?: Array<{ id: string; snippet?: { title?: string } }> };
        if (Array.isArray(chJson.items) && chJson.items.length > 0) {
          channelId = chJson.items[0].id || '';
          channelTitle = chJson.items[0].snippet?.title || '';
        }
      }
    } catch {}

    await ensureYouTubeSchema();
    const sql = getDb();
    const expiry = new Date(Date.now() + (tokens.expires_in || 3600) * 1000);

    await sql`
      INSERT INTO youtube_storage (
        id, connected_email, channel_id, channel_title,
        refresh_token, access_token, token_expiry,
        is_connected, last_verified_at, created_at, updated_at
      ) VALUES (
        'default', ${connectedEmail}, ${channelId}, ${channelTitle},
        ${tokens.refresh_token || ''}, ${tokens.access_token}, ${expiry.toISOString()},
        TRUE, NOW(), NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        connected_email = EXCLUDED.connected_email,
        channel_id = EXCLUDED.channel_id,
        channel_title = EXCLUDED.channel_title,
        refresh_token = CASE WHEN EXCLUDED.refresh_token != '' THEN EXCLUDED.refresh_token ELSE youtube_storage.refresh_token END,
        access_token = EXCLUDED.access_token,
        token_expiry = EXCLUDED.token_expiry,
        is_connected = TRUE,
        last_verified_at = NOW(),
        updated_at = NOW();
    `;

    res.statusCode = 302;
    res.setHeader(
      'Set-Cookie',
      'cakexperiment_yt_oauth_state=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'
    );
    res.setHeader('Location', '/admin/settings?youtube=connected');
    res.end();
  } catch (err: any) {
    res.statusCode = 302;
    res.setHeader('Location', `/admin/settings?youtube=error&message=${encodeURIComponent(err?.message || 'YouTube connection failed')}`);
    res.end();
  }
}

export async function handleYouTubeStatus(res: ServerResponse): Promise<void> {
  await ensureYouTubeSchema();
  const sql = getDb();
  const rows = await sql`
    SELECT connected_email, channel_id, channel_title, is_connected, last_verified_at
    FROM youtube_storage
    WHERE id = 'default'
    LIMIT 1;
  `;

  if (rows.length === 0 || !rows[0].is_connected) {
    res.statusCode = 200;
    res.end(JSON.stringify({
      connected: false,
      email: null,
      channelId: null,
      channelTitle: null,
      lastVerifiedAt: null
    }));
    return;
  }

  const r = rows[0];
  res.statusCode = 200;
  res.end(JSON.stringify({
    connected: Boolean(r.is_connected),
    email: r.connected_email || null,
    channelId: r.channel_id || null,
    channelTitle: r.channel_title || null,
    lastVerifiedAt: r.last_verified_at || null
  }));
}

export async function handleYouTubeDisconnect(res: ServerResponse): Promise<void> {
  await ensureYouTubeSchema();
  const sql = getDb();
  await sql`
    UPDATE youtube_storage
    SET refresh_token = NULL,
        access_token = NULL,
        token_expiry = NULL,
        is_connected = FALSE,
        updated_at = NOW()
    WHERE id = 'default';
  `;
  res.statusCode = 200;
  res.end(JSON.stringify({ success: true, connected: false }));
}

export async function handleCreateYouTubeUploadSession(
  body: any,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const { filename, fileSize, mimeType, lessonId, courseId, lessonTitle, courseTitle } = body || {};
  if (!filename || !fileSize || !lessonId) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Missing required fields: filename, fileSize, lessonId.' }));
    return;
  }

  const validMimes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/ogg'];
  const ext = String(filename).split('.').pop()?.toLowerCase() || '';
  const validExts = ['mp4', 'webm', 'mov', 'mkv', 'ogg'];
  if (!validMimes.includes(mimeType) && !validExts.includes(ext)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Unsupported video format. Allowed: MP4, WebM, MOV, MKV.' }));
    return;
  }

  const accessToken = await getValidYouTubeAccessToken();
  const baseName = String(filename).replace(/\.[^/.]+$/, '').trim();
  const videoTitle = (lessonTitle && courseTitle)
    ? `${courseTitle} — ${lessonTitle}`.slice(0, 100)
    : (lessonTitle || baseName || `Lesson ${lessonId}`).slice(0, 100);

  const metadata = {
    snippet: {
      title: videoTitle,
      description: `Cakexperiment Academy Masterclass Lesson (${courseId || 'course'} / ${lessonId})`,
      categoryId: '27' // Education
    },
    status: {
      privacyStatus: 'unlisted',
      selfDeclaredMadeForKids: false
    }
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Upload-Content-Length': String(fileSize),
    'X-Upload-Content-Type': mimeType || 'video/mp4'
  };
  if (typeof req.headers.origin === 'string' && req.headers.origin) {
    headers['Origin'] = req.headers.origin;
  }

  const initRes = await fetch(
    `${YOUTUBE_UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(metadata)
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    if (errText.includes('uploadLimitExceeded')) {
      res.statusCode = 400;
      res.end(JSON.stringify({
        error: 'YouTube daily upload limit reached for this channel. Verify your channel in YouTube Studio (Settings → Channel → Feature eligibility) or wait 24 hours. You can also use the "Paste YouTube Link" tab to attach an existing video.'
      }));
      return;
    }
    res.statusCode = 502;
    res.end(JSON.stringify({ error: `YouTube upload session failed (${initRes.status}): ${errText}` }));
    return;
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'YouTube did not return a resumable upload Location URL.' }));
    return;
  }

  res.statusCode = 200;
  res.end(JSON.stringify({
    success: true,
    uploadUrl,
    videoTitle,
    privacyStatus: 'unlisted'
  }));
}

function parseIsoDuration(iso?: string): { durationSeconds?: number; durationFormatted?: string } {
  if (!iso || typeof iso !== 'string') return {};
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return {};
  const hours = Number(match[1] || 0);
  const mins = Number(match[2] || 0);
  const secs = Number(match[3] || 0);
  const total = hours * 3600 + mins * 60 + secs;
  if (!Number.isFinite(total) || total <= 0) return {};
  const formatted =
    hours > 0
      ? `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return { durationSeconds: total, durationFormatted: formatted };
}

async function fetchYouTubeVideoDetails(videoId: string) {
  const accessToken = await getValidYouTubeAccessToken();
  const ytRes = await fetch(
    `${YOUTUBE_API_BASE}/videos?part=status,processingDetails,contentDetails&id=${encodeURIComponent(videoId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!ytRes.ok) {
    const errText = await ytRes.text();
    throw new Error(`YouTube video lookup failed (${ytRes.status}): ${errText}`);
  }
  const ytJson = (await ytRes.json()) as {
    items?: Array<{
      id: string;
      status?: { privacyStatus?: string; uploadStatus?: string };
      processingDetails?: { processingStatus?: string };
      contentDetails?: { duration?: string };
    }>;
  };
  const item = ytJson.items?.[0];
  if (!item) {
    throw new Error(`YouTube video ${videoId} not found.`);
  }
  const privacyStatus = item.status?.privacyStatus || 'unlisted';
  const rawProc = item.processingDetails?.processingStatus || (item.status?.uploadStatus === 'processed' ? 'succeeded' : 'processing');
  const processingStatus: 'processing' | 'succeeded' | 'failed' =
    rawProc === 'succeeded' ? 'succeeded' :
    rawProc === 'failed' || rawProc === 'terminated' ? 'failed' : 'processing';
  const videoStatus = processingStatus === 'succeeded' ? 'ready' : processingStatus === 'failed' ? 'failed' : 'processing';
  const { durationSeconds, durationFormatted } = parseIsoDuration(item.contentDetails?.duration);
  return { privacyStatus, processingStatus, videoStatus, durationSeconds, durationFormatted };
}

export async function handleCompleteYouTubeUpload(body: any, res: ServerResponse): Promise<void> {
  const { videoId, lessonId, filename, fileSize, mimeType } = body || {};
  if (!videoId || !lessonId) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Missing required fields: videoId, lessonId.' }));
    return;
  }

  const { privacyStatus, processingStatus, videoStatus, durationSeconds, durationFormatted } = await fetchYouTubeVideoDetails(String(videoId));
  const embedUrl = `https://www.youtube.com/embed/${videoId}`;

  await ensureYouTubeSchema();
  const sql = getDb();
  await sql`
    UPDATE lessons
    SET video_provider = 'youtube',
        youtube_video_id = ${String(videoId)},
        youtube_privacy_status = ${privacyStatus},
        youtube_processing_status = ${processingStatus},
        video_status = ${videoStatus},
        video_reference = ${embedUrl},
        duration = COALESCE(${durationFormatted || null}, duration),
        video_filename = COALESCE(${filename || null}, video_filename),
        video_size = COALESCE(${fileSize ? Number(fileSize) : null}, video_size),
        video_mime = COALESCE(${mimeType || null}, video_mime),
        uploaded_at = NOW(),
        updated_at = NOW()
    WHERE id = ${String(lessonId)};
  `;

  res.statusCode = 200;
  res.end(JSON.stringify({
    success: true,
    videoId: String(videoId),
    privacyStatus,
    processingStatus,
    videoStatus,
    embedUrl,
    ...(durationSeconds ? { durationSeconds } : {}),
    ...(durationFormatted ? { durationFormatted } : {})
  }));
}

export async function handleYouTubeVideoStatus(parsedUrl: URL, res: ServerResponse): Promise<void> {
  const videoId = parsedUrl.searchParams.get('videoId');
  const lessonId = parsedUrl.searchParams.get('lessonId');
  if (!videoId) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Missing videoId query parameter.' }));
    return;
  }

  const { privacyStatus, processingStatus, videoStatus, durationSeconds, durationFormatted } = await fetchYouTubeVideoDetails(videoId);
  if (lessonId && (processingStatus === 'succeeded' || processingStatus === 'failed' || durationFormatted)) {
    await ensureYouTubeSchema();
    const sql = getDb();
    await sql`
      UPDATE lessons
      SET youtube_privacy_status = ${privacyStatus},
          youtube_processing_status = ${processingStatus},
          video_status = ${videoStatus},
          duration = COALESCE(${durationFormatted || null}, duration),
          updated_at = NOW()
      WHERE id = ${lessonId} AND youtube_video_id = ${videoId};
    `;
  }

  res.statusCode = 200;
  res.end(JSON.stringify({
    videoId,
    privacyStatus,
    processingStatus,
    videoStatus,
    ...(durationSeconds ? { durationSeconds } : {}),
    ...(durationFormatted ? { durationFormatted } : {})
  }));
}

export async function handleDeleteYouTubeVideo(body: any, res: ServerResponse): Promise<void> {
  const { videoId, lessonId, clearLesson = true } = body || {};
  const cleanVideoId = typeof videoId === 'string' ? videoId.trim() : '';
  const cleanLessonId = typeof lessonId === 'string' ? lessonId.trim() : '';

  if (!cleanVideoId && !cleanLessonId) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Provide videoId or lessonId to delete.' }));
    return;
  }

  let deletedFromYouTube = false;
  let alreadyMissing = false;
  let requiresReauth = false;
  let warning: string | undefined;

  if (cleanVideoId) {
    try {
      const accessToken = await getValidYouTubeAccessToken();
      const ytRes = await fetch(
        `${YOUTUBE_API_BASE}/videos?id=${encodeURIComponent(cleanVideoId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );

      if (ytRes.status === 204 || ytRes.ok) {
        deletedFromYouTube = true;
      } else if (ytRes.status === 404) {
        deletedFromYouTube = true;
        alreadyMissing = true;
      } else {
        const errText = await ytRes.text();
        if (ytRes.status === 403 && (errText.includes('insufficientPermissions') || errText.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || errText.includes('forbidden'))) {
          requiresReauth = true;
          warning = 'Removed from lesson, but YouTube requires re-authorization to delete videos directly. Go to Admin Settings → Authorize YouTube Account once to enable YouTube video deletion.';
        } else {
          warning = `Removed from lesson, but YouTube delete returned (${ytRes.status}): ${errText.slice(0, 200)}`;
        }
      }
    } catch (err: any) {
      warning = `Removed from lesson, but could not delete on YouTube: ${err?.message || 'Unknown error'}`;
    }
  }

  if (cleanLessonId && clearLesson !== false) {
    await ensureYouTubeSchema();
    const sql = getDb();
    await sql`
      UPDATE lessons
      SET video_reference = '',
          video_provider = NULL,
          youtube_video_id = NULL,
          youtube_privacy_status = NULL,
          youtube_processing_status = NULL,
          video_status = NULL,
          video_filename = NULL,
          video_size = NULL,
          video_mime = NULL,
          updated_at = NOW()
      WHERE id = ${cleanLessonId};
    `;
  }

  res.statusCode = 200;
  res.end(JSON.stringify({
    success: true,
    deletedFromYouTube,
    alreadyMissing,
    requiresReauth,
    clearedLesson: Boolean(cleanLessonId && clearLesson !== false),
    ...(warning ? { warning } : {})
  }));
}
