import { parseDayText } from '../../shared/parser';
import type { DayDetail, TripDetail, TripSummary, UserInfo } from './types';

function svgCard(label: string, bg1: string, bg2: string, accent: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="1200" height="800" fill="url(#g)"/>
    <circle cx="930" cy="210" r="90" fill="${accent}" opacity="0.85"/>
    <path d="M0 590 Q 300 410 620 530 T 1200 470 L 1200 800 L 0 800 Z" fill="#1f2421" opacity="0.22"/>
    <path d="M0 660 Q 360 520 740 620 T 1200 580 L 1200 800 L 0 800 Z" fill="#1f2421" opacity="0.35"/>
    <text x="72" y="725" font-family="Georgia, serif" font-size="44" fill="#ffffff" opacity="0.92">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const DEMO_IMAGES: Record<string, string> = {
  'rome-cover': svgCard('Róma • 2026', '#d68c65', '#6b493d', '#f5d08a'),
  'rome-1': svgCard('Colosseum reggel', '#c97b53', '#523b34', '#f7d996'),
  'rome-2': svgCard('Forum Romanum', '#b88a5b', '#4d4637', '#f0dec0'),
  'rome-3': svgCard('Trastevere este', '#4e5d78', '#23283b', '#f2b880'),
  'rome-4': svgCard('Vatikán kupola', '#5d859c', '#2e4659', '#f7e5b7'),
  'alps-cover': svgCard('Dolomitok • 2025', '#4b7b72', '#1e3834', '#f0d8a8'),
  'alps-1': svgCard('Tre Cime', '#3e6e68', '#1a2e2c', '#f5e1b8'),
};

export const DEMO_USER: UserInfo = {
  email: 'demo@utirany.online',
  username: 'demo',
  name: 'Demó Utazó',
  hasPassword: true,
  hasGoogle: true,
  googleEmail: 'demo@utirany.online',
  isAdmin: true,
  isSuperAdmin: true,
  notifyNewPosts: true,
  notifyCommentReplies: true,
  notifyAllComments: false,
  notifyAccessRequests: true,
  pendingRequestsCount: 1,
};

const romeDay1Parsed = parseDayText(`
date: 2026. július 12.
cover: IMG_01.jpg

# Első nap Rómában

Reggel érkeztünk meg a Termini pályaudvarra. **Nagyon meleg** volt, de az egész város *elképesztően hangulatos*. __Ezt a napot sokáig emlegetni fogjuk.__

## Délelőtt

### Colosseum és a Forum

Sikerült időben bejutni, még mielőtt megjött a legnagyobb tömeg.

- Belépőt érdemes előre online foglalni
- Kulacsot mindenképp vinni kell, sok a **hideg vizű** ivókút
- Kényelmes cipő kötelező a macskakövek miatt

## Este Trasteverében

1. Séta a Tiberis partján naplementekor
2. Vacsora egy kis *családi* trattoriában
3. Pisztácia fagyi a téren
`);

const romeDay2Parsed = parseDayText(`
date: 2026. július 13.
cover: IMG_04.jpg

# Vatikán és kilátás a kupolából

Korán keltünk, hogy megmásszuk a Szent Péter-bazilika kupoláját. A kilátás **minden lépcsőfokot** megért.
`);

const alpsDay1Parsed = parseDayText(`
date: 2025. augusztus 20.
cover: IMG_10.jpg

# Túra a Tre Cime körül

Friss hegyi levegő, kristálytiszta ég és *végtelen* panoráma.
`);

export const DEMO_TRIPS: TripSummary[] = [
  { id: 'trip-rome', title: '2026-07 Róma', dayCount: 2, cover: { id: 'rome-cover', v: '1' } },
  { id: 'trip-alps', title: '2025-08 Dolomitok', dayCount: 1, cover: { id: 'alps-cover', v: '1' } },
];

export const DEMO_TRIP_DETAILS: Record<string, TripDetail> = {
  'trip-rome': {
    id: 'trip-rome',
    title: '2026-07 Róma',
    cover: { id: 'rome-cover', v: '1' },
    days: [
      {
        id: 'day-rome-1',
        folderName: '01 - Róma',
        title: romeDay1Parsed.title || '01 - Róma',
        date: romeDay1Parsed.date,
        photoCount: 3,
        cover: { id: 'rome-1', v: '1' },
      },
      {
        id: 'day-rome-2',
        folderName: '02 - Vatikán',
        title: romeDay2Parsed.title || '02 - Vatikán',
        date: romeDay2Parsed.date,
        photoCount: 1,
        cover: { id: 'rome-4', v: '1' },
      },
    ],
  },
  'trip-alps': {
    id: 'trip-alps',
    title: '2025-08 Dolomitok',
    cover: { id: 'alps-cover', v: '1' },
    days: [
      {
        id: 'day-alps-1',
        folderName: '01 - Tre Cime',
        title: alpsDay1Parsed.title || '01 - Tre Cime',
        date: alpsDay1Parsed.date,
        photoCount: 1,
        cover: { id: 'alps-1', v: '1' },
      },
    ],
  },
};

export const DEMO_DAY_DETAILS: Record<string, DayDetail> = {
  'day-rome-1': {
    id: 'day-rome-1',
    tripId: 'trip-rome',
    tripTitle: '2026-07 Róma',
    folderName: '01 - Róma',
    title: romeDay1Parsed.title || '01 - Róma',
    date: romeDay1Parsed.date,
    html: romeDay1Parsed.html,
    cover: { id: 'rome-1', v: '1' },
    photos: [
      {
        id: 'rome-1',
        name: 'IMG_01.jpg',
        caption: 'Reggeli fények a Colosseum falain',
        takenAt: '2026:07:12 08:45:00',
        width: 1200,
        height: 800,
        v: '1',
      },
      {
        id: 'rome-2',
        name: 'IMG_02.jpg',
        caption: 'Séta az ókori oszlopok között a Forum Romanumon',
        takenAt: '2026:07:12 11:10:00',
        width: 1200,
        height: 800,
        v: '1',
      },
      {
        id: 'rome-3',
        name: 'IMG_03.jpg',
        caption: null,
        takenAt: '2026:07:12 20:30:00',
        width: 1200,
        height: 800,
        v: '1',
      },
    ],
    prevDay: null,
    nextDay: {
      id: 'day-rome-2',
      title: romeDay2Parsed.title || '02 - Vatikán',
      date: romeDay2Parsed.date,
    },
  },
  'day-rome-2': {
    id: 'day-rome-2',
    tripId: 'trip-rome',
    tripTitle: '2026-07 Róma',
    folderName: '02 - Vatikán',
    title: romeDay2Parsed.title || '02 - Vatikán',
    date: romeDay2Parsed.date,
    html: romeDay2Parsed.html,
    cover: { id: 'rome-4', v: '1' },
    photos: [
      {
        id: 'rome-4',
        name: 'IMG_04.jpg',
        caption: 'A Szent Péter tér a kupolából nézve',
        takenAt: '2026:07:13 09:20:00',
        width: 1200,
        height: 800,
        v: '1',
      },
    ],
    prevDay: {
      id: 'day-rome-1',
      title: romeDay1Parsed.title || '01 - Róma',
      date: romeDay1Parsed.date,
    },
    nextDay: null,
  },
  'day-alps-1': {
    id: 'day-alps-1',
    tripId: 'trip-alps',
    tripTitle: '2025-08 Dolomitok',
    folderName: '01 - Tre Cime',
    title: alpsDay1Parsed.title || '01 - Tre Cime',
    date: alpsDay1Parsed.date,
    html: alpsDay1Parsed.html,
    cover: { id: 'alps-1', v: '1' },
    photos: [
      {
        id: 'alps-1',
        name: 'IMG_10.jpg',
        caption: 'Kilátás a hüttéből ebéd közben',
        takenAt: '2025:08:20 12:40:00',
        width: 1200,
        height: 800,
        v: '1',
      },
    ],
    prevDay: null,
    nextDay: null,
  },
};
