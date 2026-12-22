export interface Env {
  DRIVE_ROOT_FOLDER_ID: string;
  GOOGLE_CLIENT_ID: string;
  FACEBOOK_APP_ID?: string;
  FACEBOOK_APP_SECRET?: string;
  FACEBOOK_PAGE_ID?: string;
  FACEBOOK_PAGE_ACCESS_TOKEN?: string;
  EMAIL_WEBHOOK_URL?: string;
  EMAIL_WEBHOOK_SECRET?: string;
  SITE_URL?: string;
  ALLOWED_ORIGIN: string;
  ADMIN_EMAILS?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
  SESSION_SECRET: string;
  DB?: D1Database;
}

export interface UserInfo {
  email: string;
  name: string;
  picture?: string;
}

export interface FacebookUserInfo {
  facebookId: string;
  email: string | null;
  name: string;
  picture?: string;
}

export interface AuthUser extends UserInfo {
  id: number;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  hasGoogle: boolean;
  hasFacebook: boolean;
  facebookName: string | null;
  notifyNewPosts: boolean;
  notifyCommentReplies: boolean;
  notifyAllComments: boolean;
}

export interface ManagedUser {
  id: number;
  email: string;
  name: string;
  picture: string | null;
  isAllowed: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  hasGoogle: boolean;
  hasFacebook: boolean;
  facebookName: string | null;
  accessRequestedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface LikeUser {
  id: number;
  name: string;
  picture: string | null;
}

export interface DayLikesState {
  count: number;
  likedByMe: boolean;
  users: LikeUser[];
}

export interface CommentReplyPreview {
  id: number;
  userName: string;
  body: string;
}

export interface CommentItem {
  id: number;
  dayId: string;
  userId: number;
  userName: string;
  userPicture: string | null;
  body: string;
  replyTo: CommentReplyPreview | null;
  createdAt: string;
  updatedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface ViewUser {
  id: number;
  name: string;
  email: string;
  picture: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface UserCommentItem {
  id: number;
  dayId: string;
  tripId: string | null;
  tripTitle: string | null;
  dayTitle: string | null;
  body: string;
  replyTo: CommentReplyPreview | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface DayNotificationInfo {
  publishedAt: string;
  fbPostId: string | null;
  emailsSent: number;
}

export interface DaySocial {
  likes: DayLikesState;
  comments: CommentItem[];
  views: ViewUser[] | null;
  notification?: DayNotificationInfo | null;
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
  seen?: boolean;
}

export interface DaySummary {
  id: string;
  folderName: string;
  title: string;
  date: string | null;
  photoCount: number;
  cover: MediaRef | null;
  seen?: boolean;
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
