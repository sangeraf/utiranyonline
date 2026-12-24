export interface UserInfo {
  email: string;
  username?: string | null;
  name: string;
  picture?: string;
  hasPassword?: boolean;
  hasGoogle?: boolean;
  googleEmail?: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  notifyNewPosts?: boolean;
  notifyCommentReplies?: boolean;
  notifyAllComments?: boolean;
  notifyAccessRequests?: boolean;
  pendingRequestsCount?: number;
}

export interface ManagedUser {
  id: number;
  email: string;
  username?: string | null;
  name: string;
  picture: string | null;
  isAllowed: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  accessRequestedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AccessRequestInfo {
  alreadyRequested: boolean;
  requestToken: string;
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

export interface PublishDayResult {
  notification: DayNotificationInfo;
  fbPosted: boolean;
  fbSkipped: boolean;
  fbError: string | null;
  emailsSent: number;
  emailsFailed: number;
  emailConfigured: boolean;
}

export interface DaySocial {
  likes: DayLikesState;
  comments: CommentItem[];
  views: ViewUser[] | null;
  notification?: DayNotificationInfo | null;
}

export interface MediaRef {
  id: string;
  v: string;
}

export interface TripSummary {
  id: string;
  title: string;
  date?: string | null;
  passengers?: string | null;
  isPastTrip?: boolean;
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

export interface TripDetail {
  id: string;
  title: string;
  date?: string | null;
  passengers?: string | null;
  isPastTrip?: boolean;
  cover: MediaRef | null;
  days: DaySummary[];
}

export interface PhotoItem {
  id: string;
  name: string;
  type?: 'image' | 'video';
  durationMs?: number | null;
  caption: string | null;
  takenAt: string | null;
  width: number | null;
  height: number | null;
  v: string;
}

export interface DayNavRef {
  id: string;
  title: string;
  date?: string | null;
}

export interface DayDetail {
  id: string;
  tripId: string;
  tripTitle: string;
  tripIsPast?: boolean;
  folderName: string;
  title: string;
  date: string | null;
  html: string;
  cover: MediaRef | null;
  photos: PhotoItem[];
  prevDay: DayNavRef | null;
  nextDay: DayNavRef | null;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill';
              locale?: string;
              width?: number;
            }
          ) => void;
          disableAutoSelect: () => void;
        };
      };
    };
  }
}
