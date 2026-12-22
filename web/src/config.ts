export const CONFIG = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, ''),
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
  facebookAppId: (import.meta.env.VITE_FACEBOOK_APP_ID || '').trim(),
  facebookEnabled: import.meta.env.VITE_ENABLE_FACEBOOK === 'true',
  demoMode: import.meta.env.VITE_DEMO_MODE === 'true',
};
