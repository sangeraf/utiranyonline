import { base64UrlEncode } from './auth.ts';
import type { DriveFile } from './types.ts';

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

const textEncoder = new TextEncoder();
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';

let cachedAccessToken: { token: string; expiresAt: number; clientEmail: string } | null = null;

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function getServiceAccountAccessToken(saJson: string): Promise<string> {
  const sa = JSON.parse(saJson) as ServiceAccountKey;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Invalid GOOGLE_SERVICE_ACCOUNT_JSON: missing client_email or private_key');
  }

  const now = Math.floor(Date.now() / 1000);
  if (
    cachedAccessToken &&
    cachedAccessToken.clientEmail === sa.client_email &&
    cachedAccessToken.expiresAt - 300 > now
  ) {
    return cachedAccessToken.token;
  }

  const header = base64UrlEncode(textEncoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claimSet = base64UrlEncode(
    textEncoder.encode(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/drive.readonly',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      })
    )
  );
  const signingInput = `${header}.${claimSet}`;

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, textEncoder.encode(signingInput))
  );
  const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!tokenResp.ok) {
    const errBody = await tokenResp.text();
    throw new Error(`Google OAuth token exchange failed (${tokenResp.status}): ${errBody}`);
  }

  const data = (await tokenResp.json()) as { access_token: string; expires_in?: number };
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: now + (data.expires_in ?? 3600),
    clientEmail: sa.client_email,
  };
  return data.access_token;
}

export class DriveClient {
  private readonly accessToken: string;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Drive API error (${resp.status}): ${text}`);
    }
    return (await resp.json()) as T;
  }

  async listChildren(parentId: string, onlyFolders = false): Promise<DriveFile[]> {
    const qParts = [`'${parentId.replace(/'/g, "\\'")}' in parents`, 'trashed = false'];
    if (onlyFolders) {
      qParts.push(`mimeType = '${FOLDER_MIME}'`);
    }
    const q = qParts.join(' and ');
    const fields =
      'nextPageToken,files(id,name,mimeType,parents,description,modifiedTime,md5Checksum,thumbnailLink,imageMediaMetadata(time,width,height,rotation),videoMediaMetadata(width,height,durationMillis))';

    const all: DriveFile[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q,
        fields,
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const data = await this.fetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
        `${DRIVE_API}/files?${params.toString()}`
      );
      if (data.files) all.push(...data.files);
      pageToken = data.nextPageToken;
    } while (pageToken);

    return all;
  }

  /**
   * Batch-list children of multiple parent folders in as few Drive API requests as possible,
   * staying well under Cloudflare Workers' 50-subrequest limit.
   */
  async listChildrenOfParents(
    parentIds: string[],
    options: { onlyFolders?: boolean; excludeFolders?: boolean } = {}
  ): Promise<Map<string, DriveFile[]>> {
    const result = new Map<string, DriveFile[]>();
    const uniqueIds = Array.from(new Set(parentIds.filter(Boolean)));
    for (const id of uniqueIds) {
      result.set(id, []);
    }
    if (uniqueIds.length === 0) return result;

    const fields =
      'nextPageToken,files(id,name,mimeType,parents,description,modifiedTime,md5Checksum,thumbnailLink,imageMediaMetadata(time,width,height,rotation),videoMediaMetadata(width,height,durationMillis))';

    const CHUNK_SIZE = 40;
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
      const chunkSet = new Set(chunk);
      const parentClause = chunk
        .map((id) => `'${id.replace(/'/g, "\\'")}' in parents`)
        .join(' or ');
      const qParts = [`(${parentClause})`, 'trashed = false'];
      if (options.onlyFolders) {
        qParts.push(`mimeType = '${FOLDER_MIME}'`);
      } else if (options.excludeFolders) {
        qParts.push(`mimeType != '${FOLDER_MIME}'`);
      }
      const q = qParts.join(' and ');

      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({
          q,
          fields,
          pageSize: '1000',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);

        const data = await this.fetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
          `${DRIVE_API}/files?${params.toString()}`
        );
        for (const file of data.files || []) {
          for (const pid of file.parents || []) {
            if (chunkSet.has(pid)) {
              result.get(pid)?.push(file);
            }
          }
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
    }

    return result;
  }

  /**
   * Look up non-folder files by exact filename across Google Drive (case-insensitive in Drive v3)
   * using batched `name = '...'` queries, avoiding listing thousands of photos when resolving trip covers.
   */
  async findFilesByNames(names: string[]): Promise<DriveFile[]> {
    const uniqueNames = Array.from(
      new Set(names.map((n) => n.trim()).filter(Boolean))
    );
    if (uniqueNames.length === 0) return [];

    const fields =
      'nextPageToken,files(id,name,mimeType,parents,modifiedTime,md5Checksum)';
    const all: DriveFile[] = [];
    const CHUNK_SIZE = 25;

    for (let i = 0; i < uniqueNames.length; i += CHUNK_SIZE) {
      const chunk = uniqueNames.slice(i, i + CHUNK_SIZE);
      const nameClause = chunk
        .map((n) => `name = '${n.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)
        .join(' or ');
      const q = `(${nameClause}) and trashed = false and mimeType != '${FOLDER_MIME}'`;

      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({
          q,
          fields,
          pageSize: '1000',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);

        const data = await this.fetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
          `${DRIVE_API}/files?${params.toString()}`
        );
        if (data.files) all.push(...data.files);
        pageToken = data.nextPageToken;
      } while (pageToken);
    }

    return all;
  }

  async getFileMeta(fileId: string): Promise<DriveFile> {
    const params = new URLSearchParams({
      fields: 'id,name,mimeType,description,modifiedTime,md5Checksum,thumbnailLink,parents',
      supportsAllDrives: 'true',
    });
    return this.fetchJson<DriveFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`
    );
  }

  async getFileText(file: Pick<DriveFile, 'id' | 'mimeType'>): Promise<string> {
    const url =
      file.mimeType === GOOGLE_DOC_MIME
        ? `${DRIVE_API}/files/${encodeURIComponent(file.id)}/export?mimeType=text%2Fplain`
        : `${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!resp.ok) {
      throw new Error(`Failed to download text file ${file.id} (${resp.status})`);
    }
    return (await resp.text()).replace(/^\uFEFF/, '');
  }

  async fetchMedia(
    fileId: string,
    size: 'thumb' | 'full',
    rangeHeader?: string | null
  ): Promise<Response> {
    const meta = await this.getFileMeta(fileId);
    const isImage = meta.mimeType.startsWith('image/');
    const isVideo = meta.mimeType.startsWith('video/');
    if (!isImage && !isVideo) {
      return new Response('Unsupported media type', { status: 400 });
    }

    if (size === 'thumb') {
      if (meta.thumbnailLink) {
        const thumbUrl = meta.thumbnailLink.replace(/=s\d+$/, '=s900');
        const thumbResp = await fetch(thumbUrl, {
          headers: { Authorization: `Bearer ${this.accessToken}` },
        });
        if (thumbResp.ok) {
          return thumbResp;
        }
      }
      if (isVideo) {
        return new Response('Video thumbnail not available', { status: 404 });
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }

    return fetch(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      { headers }
    );
  }
}

export function isFolder(file: DriveFile): boolean {
  return file.mimeType === FOLDER_MIME;
}

export function isImageFile(file: DriveFile): boolean {
  return file.mimeType.startsWith('image/');
}

export function isVideoFile(file: DriveFile): boolean {
  return file.mimeType.startsWith('video/');
}

export function isMediaFile(file: DriveFile): boolean {
  return isImageFile(file) || isVideoFile(file);
}

export function isGoogleDoc(file: DriveFile): boolean {
  return file.mimeType === GOOGLE_DOC_MIME;
}

export function isTxtFile(file: DriveFile): boolean {
  return file.mimeType === 'text/plain' || file.name.toLowerCase().endsWith('.txt');
}

export function isTextPostFile(file: DriveFile): boolean {
  return isGoogleDoc(file) || isTxtFile(file);
}

export function isCoverImage(file: DriveFile): boolean {
  return isImageFile(file) && /^cover\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
}

export function compareHuNatural(a: string, b: string): number {
  return a.localeCompare(b, 'hu', { numeric: true, sensitivity: 'base' });
}

/**
 * Sorts photos alphabetically A-Z by filename (natural order).
 */
export function sortPhotos(photos: DriveFile[]): DriveFile[] {
  return [...photos].sort((a, b) => compareHuNatural(a.name, b.name));
}

export function mediaVersion(file: DriveFile): string {
  return (file.md5Checksum || file.modifiedTime || '1').slice(0, 16);
}
