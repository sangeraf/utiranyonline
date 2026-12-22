import { CONFIG } from './config';

interface FbLoginResponse {
  status?: string;
  authResponse?: {
    accessToken?: string;
  };
}

interface FbSdk {
  init: (opts: {
    appId: string;
    cookie: boolean;
    xfbml: boolean;
    version: string;
  }) => void;
  login: (cb: (resp: FbLoginResponse) => void, opts: { scope: string }) => void;
}

declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

let sdkLoadPromise: Promise<FbSdk> | null = null;

function loadFacebookSdk(): Promise<FbSdk> {
  if (!CONFIG.facebookAppId) {
    return Promise.reject(new Error('A Facebook bejelentkezés nincs konfigurálva.'));
  }
  if (window.FB) {
    return Promise.resolve(window.FB);
  }
  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise<FbSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (!window.FB) {
        reject(new Error('A Facebook SDK nem töltődött be.'));
        return;
      }
      window.FB.init({
        appId: CONFIG.facebookAppId,
        cookie: false,
        xfbml: false,
        version: 'v21.0',
      });
      resolve(window.FB);
    };

    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/hu_HU/sdk.js';
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(new Error('Nem sikerült betölteni a Facebook SDK-t.'));
    };
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

export async function requestFacebookAccessToken(): Promise<string> {
  if (CONFIG.demoMode) {
    return 'demo-facebook-token';
  }
  const fb = await loadFacebookSdk();
  return new Promise<string>((resolve, reject) => {
    fb.login(
      (resp) => {
        const token = resp?.authResponse?.accessToken;
        if (token) {
          resolve(token);
        } else {
          reject(new Error('A Facebook bejelentkezés meg lett szakítva.'));
        }
      },
      { scope: 'public_profile,email' }
    );
  });
}
