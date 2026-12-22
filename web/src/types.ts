export interface UserInfo {
  email: string;
  name: string;
  picture?: string;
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

export interface TripDetail {
  id: string;
  title: string;
  cover: MediaRef | null;
  days: DaySummary[];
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
