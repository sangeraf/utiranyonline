export interface Env {
  DRIVE_ROOT_FOLDER_ID: string;
  GOOGLE_CLIENT_ID: string;
  ALLOWED_ORIGIN: string;
  ADMIN_EMAILS?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
  SESSION_SECRET: string;
}

export interface UserInfo {
  email: string;
  name: string;
  picture?: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  description?: string;
  modifiedTime?: string;
  md5Checksum?: string;
  thumbnailLink?: string;
  imageMediaMetadata?: {
    time?: string;
    width?: number;
    height?: number;
  };
}

export interface MediaRef {
  id: string;
  v: string;
}

export interface TripSummary {
  id: string;
  title: string;
  dayCount: number;
  cover: MediaRef | null;
}

export interface DaySummary {
  id: string;
  folderName: string;
  title: string;
  date: string | null;
  photoCount: number;
  cover: MediaRef | null;
}

export interface PhotoItem {
  id: string;
  name: string;
  caption: string | null;
  takenAt: string | null;
  width: number | null;
  height: number | null;
  v: string;
}

export interface DayDetail {
  id: string;
  tripId: string;
  tripTitle: string;
  folderName: string;
  title: string;
  date: string | null;
  html: string;
  cover: MediaRef | null;
  photos: PhotoItem[];
  prevDay: { id: string; title: string } | null;
  nextDay: { id: string; title: string } | null;
}
