/**
 * Útirány Online — Google Drive Workspace Add-on + Open-Folder Bookmarklet Web App
 *
 * Configure API_BASE_URL and ADDON_API_SECRET in:
 * Project Settings -> Script Properties (API_BASE_URL, ADDON_API_SECRET).
 */
const DEFAULT_CONFIG = {
  DRIVE_ROOT_FOLDER_ID: '15-708ozT45xAoa5y4eCjsH4wJqIxbYhs',
  SITE_URL: 'https://sangeraf.github.io/utiranyonline',
  API_BASE_URL: 'https://utiranyonline-api.<your-subdomain>.workers.dev',
  ADDON_API_SECRET: '',
};

function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  return {
    rootFolderId: props.getProperty('DRIVE_ROOT_FOLDER_ID') || DEFAULT_CONFIG.DRIVE_ROOT_FOLDER_ID,
    siteUrl: (props.getProperty('SITE_URL') || DEFAULT_CONFIG.SITE_URL).replace(/\/+$/, ''),
    apiBaseUrl: (props.getProperty('API_BASE_URL') || DEFAULT_CONFIG.API_BASE_URL).replace(
      /\/+$/,
      ''
    ),
    addonSecret: props.getProperty('ADDON_API_SECRET') || DEFAULT_CONFIG.ADDON_API_SECRET,
  };
}

// =============================================================================
// Google Workspace Add-on Triggers (Card Service)
// =============================================================================

function onHomepage() {
  return buildHomeCard_();
}

function onDriveItemsSelected(e) {
  const items = (e && e.drive && e.drive.selectedItems) || [];
  if (items.length === 0) {
    return buildHomeCard_();
  }

  const item = items[0];
  const ctx = resolveSelectionContext_(item.id, item.mimeType);

  if (ctx.type === 'day') {
    return buildDayCard_(ctx.tripId, ctx.tripName, ctx.dayId, ctx.dayName);
  }
  if (ctx.type === 'trip') {
    return buildTripCard_(ctx.tripId, ctx.tripName);
  }
  if (ctx.type === 'root') {
    return buildHomeCard_();
  }
  return buildHomeCard_('A kijelölt elem nem az Útirány Online fő mappájában található.');
}

function onOpenTripCardAction(e) {
  const { tripId, tripName } = e.parameters;
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(buildTripCard_(tripId, tripName)))
    .build();
}

function onOpenDayCardAction(e) {
  const { tripId, tripName, dayId, dayName } = e.parameters;
  return CardService.newActionResponseBuilder()
    .setNavigation(
      CardService.newNavigation().pushCard(buildDayCard_(tripId, tripName, dayId, dayName))
    )
    .build();
}

/**
 * Root: Open -> home page | Publish -> none | New day -> none
 */
function buildHomeCard_(notice) {
  const { rootFolderId, siteUrl } = getConfig_();
  const card = CardService.newCardBuilder().setHeader(
    CardService.newCardHeader()
      .setTitle('Útirány Online')
      .setSubtitle('Fő mappa')
  );

  if (notice) {
    card.addSection(
      CardService.newCardSection().addWidget(CardService.newTextParagraph().setText(notice))
    );
  }

  const openSection = CardService.newCardSection().setHeader('Megnyitás');
  openSection.addWidget(
    CardService.newTextButton()
      .setText('Weboldal megnyitása')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(siteUrl + '/'))
  );
  card.addSection(openSection);

  // Browse Trip folders inside Root
  const trips = listSubfoldersSorted_(rootFolderId);
  if (trips.length > 0) {
    const tripsSection = CardService.newCardSection().setHeader('Utazások (' + trips.length + ')');
    trips.slice(0, 20).forEach((t) => {
      tripsSection.addWidget(
        CardService.newDecoratedText()
          .setText(t.name)
          .setOnClickAction(
            CardService.newAction()
              .setFunctionName('onOpenTripCardAction')
              .setParameters({ tripId: t.id, tripName: t.name })
          )
      );
    });
    card.addSection(tripsSection);
  }

  return card.build();
}

/**
 * Trip folder: Open -> trip page | Publish -> none | New day -> new day
 */
function buildTripCard_(tripId, tripName) {
  const { siteUrl } = getConfig_();
  const tripUrl = siteUrl + '/#/utazas/' + encodeURIComponent(tripId);
  const suggestedFolderName = suggestNextDayFolderName_(tripId);
  const todayStr = formatTodayHu_();

  const card = CardService.newCardBuilder().setHeader(
    CardService.newCardHeader().setTitle(tripName).setSubtitle('Utazás mappa')
  );

  // Open: trip page
  const openSection = CardService.newCardSection().setHeader('Megnyitás');
  openSection.addWidget(
    CardService.newTextButton()
      .setText('Utazás megnyitása a weboldalon')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(tripUrl))
  );
  card.addSection(openSection);

  // New day: create day folder + initialized Google Doc
  const createSection = CardService.newCardSection().setHeader('Új nap létrehozása');
  createSection.addWidget(
    CardService.newTextInput()
      .setFieldName('folderName')
      .setTitle('Mappa neve')
      .setValue(suggestedFolderName)
  );
  createSection.addWidget(
    CardService.newTextInput()
      .setFieldName('postTitle')
      .setTitle('Bejegyzés címe (#)')
      .setValue(suggestedFolderName)
  );
  createSection.addWidget(
    CardService.newTextInput()
      .setFieldName('postDate')
      .setTitle('Dátum (date:)')
      .setValue(todayStr)
  );
  createSection.addWidget(
    CardService.newTextButton()
      .setText('Új nap mappa + Doc létrehozása')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOnClickAction(
        CardService.newAction()
          .setFunctionName('onCreateDayAction')
          .setParameters({ tripId: tripId, tripName: tripName })
      )
  );
  card.addSection(createSection);

  // Browse Day folders inside this Trip
  const days = listSubfoldersSorted_(tripId);
  if (days.length > 0) {
    const daysSection = CardService.newCardSection().setHeader('Napok (' + days.length + ')');
    days.slice(0, 30).forEach((d) => {
      daysSection.addWidget(
        CardService.newDecoratedText()
          .setText(d.name)
          .setOnClickAction(
            CardService.newAction()
              .setFunctionName('onOpenDayCardAction')
              .setParameters({
                tripId: tripId,
                tripName: tripName,
                dayId: d.id,
                dayName: d.name,
              })
          )
      );
    });
    card.addSection(daysSection);
  }

  return card.build();
}

/**
 * Day folder: Open -> post page | Publish -> publish | New day -> none
 */
function buildDayCard_(tripId, tripName, dayId, dayName, statusMessage) {
  const { siteUrl } = getConfig_();
  const postUrl =
    siteUrl + '/#/utazas/' + encodeURIComponent(tripId) + '/nap/' + encodeURIComponent(dayId);

  const card = CardService.newCardBuilder().setHeader(
    CardService.newCardHeader().setTitle(dayName).setSubtitle(tripName)
  );

  if (statusMessage) {
    card.addSection(
      CardService.newCardSection().addWidget(CardService.newTextParagraph().setText(statusMessage))
    );
  }

  // Open: post page
  const openSection = CardService.newCardSection().setHeader('Megnyitás');
  openSection.addWidget(
    CardService.newTextButton()
      .setText('Bejegyzés megnyitása a weboldalon')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(postUrl))
  );
  card.addSection(openSection);

  // Publish: Facebook Page + Email subscribers
  const publishSection = CardService.newCardSection().setHeader('Közzététel (Facebook + E-mail)');
  const pubStatus = fetchDayPublishStatus_(dayId);

  if (pubStatus.error) {
    publishSection.addWidget(
      CardService.newTextParagraph().setText('Állapot ellenőrzés: ' + pubStatus.error)
    );
  }

  if (pubStatus.published && pubStatus.notification) {
    const info = pubStatus.notification;
    publishSection.addWidget(
      CardService.newTextParagraph().setText(
        'Már közzétéve (' +
          info.publishedAt +
          ')\n• ' +
          info.emailsSent +
          ' e-mail kiküldve' +
          (info.fbPostId ? '\n• Facebook-poszt elküldve' : '')
      )
    );
  } else {
    publishSection.addWidget(
      CardService.newTextParagraph().setText(
        'Posztolja a bejegyzés linkjét a Facebook-oldalra és kiküldi az e-mail értesítéseket a feliratkozóknak.'
      )
    );
    publishSection.addWidget(
      CardService.newTextButton()
        .setText('Közzététel és értesítés küldése')
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setOnClickAction(
          CardService.newAction()
            .setFunctionName('onPublishDayAction')
            .setParameters({
              tripId: tripId,
              tripName: tripName,
              dayId: dayId,
              dayName: dayName,
            })
        )
    );
  }
  card.addSection(publishSection);

  return card.build();
}

function onCreateDayAction(e) {
  const { tripId, tripName } = e.parameters;
  const inputs = e.formInput || {};
  const created = createDayInTrip_(tripId, inputs.folderName, inputs.postTitle, inputs.postDate);

  const resultCard = CardService.newCardBuilder()
    .setHeader(
      CardService.newCardHeader()
        .setTitle('Új nap létrehozva')
        .setSubtitle(tripName + ' / ' + created.folderName)
    )
    .addSection(
      CardService.newCardSection()
        .addWidget(
          CardService.newTextParagraph().setText(
            'A mappa és a sablon Google Dokumentum elkészült.'
          )
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Google Dokumentum megnyitása')
            .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
            .setOpenLink(CardService.newOpenLink().setUrl(created.docUrl))
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Nap mappa megnyitása Drive-ban')
            .setOpenLink(CardService.newOpenLink().setUrl(created.folderUrl))
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Bejegyzés megnyitása a weboldalon')
            .setOpenLink(CardService.newOpenLink().setUrl(created.postUrl))
        )
    )
    .build();

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(resultCard))
    .setNotification(CardService.newNotification().setText('Létrehozva: ' + created.folderName))
    .build();
}

function onPublishDayAction(e) {
  const { tripId, tripName, dayId, dayName } = e.parameters;
  const res = publishDay_(tripId, dayId);

  if (!res.ok) {
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText('Hiba: ' + res.error))
      .build();
  }

  const updatedCard = buildDayCard_(
    tripId,
    tripName,
    dayId,
    dayName,
    'Sikeres közzététel: ' + res.summary
  );

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(updatedCard))
    .setNotification(CardService.newNotification().setText(res.summary))
    .build();
}

// =============================================================================
// Open-Folder Bookmarklet Web App (doGet + google.script.run endpoints)
// Deploy as Web App: Execute as "Me", Who has access "Only myself"
// =============================================================================

function doGet(e) {
  const folderId = (e && e.parameter && e.parameter.folderId) || '';
  const { siteUrl } = getConfig_();
  const ctx = folderId ? resolveFolderContext_(folderId) : { type: 'other' };

  let title = 'Útirány Online';
  let subtitle = 'Ismeretlen mappa';
  let bodyHtml = '';

  if (ctx.type === 'root') {
    subtitle = 'Fő mappa';
    bodyHtml =
      '<a class="btn primary" target="_blank" rel="noopener" href="' +
      escapeHtml_(siteUrl + '/') +
      '">Weboldal megnyitása</a>';
  } else if (ctx.type === 'trip') {
    title = ctx.tripName;
    subtitle = 'Utazás mappa';
    const tripUrl = siteUrl + '/#/utazas/' + encodeURIComponent(ctx.tripId);
    const suggested = suggestNextDayFolderName_(ctx.tripId);
    const todayStr = formatTodayHu_();
    bodyHtml =
      '<a class="btn primary" target="_blank" rel="noopener" href="' +
      escapeHtml_(tripUrl) +
      '">Utazás megnyitása</a>' +
      '<hr>' +
      '<h3>Új nap létrehozása</h3>' +
      '<label>Mappa neve<input id="folderName" value="' +
      escapeHtml_(suggested) +
      '"></label>' +
      '<label>Bejegyzés címe (#)<input id="postTitle" value="' +
      escapeHtml_(suggested) +
      '"></label>' +
      '<label>Dátum (date:)<input id="postDate" value="' +
      escapeHtml_(todayStr) +
      '"></label>' +
      '<button id="createBtn" class="btn accent" onclick="handleCreate()">Új nap mappa + Doc létrehozása</button>' +
      '<div id="status" class="status"></div>' +
      '<script>' +
      'function handleCreate(){' +
      '  var btn=document.getElementById("createBtn");' +
      '  var st=document.getElementById("status");' +
      '  btn.disabled=true; st.textContent="Létrehozás...";' +
      '  google.script.run' +
      '    .withSuccessHandler(function(r){' +
      '      btn.disabled=false;' +
      '      st.innerHTML="Létrehozva: <b>"+r.folderName+"</b><br>"+' +
      '        "<a target=\\"_blank\\" href=\\""+r.docUrl+"\\">Google Doc</a> • "+' +
      '        "<a target=\\"_blank\\" href=\\""+r.folderUrl+"\\">Drive mappa</a> • "+' +
      '        "<a target=\\"_blank\\" href=\\""+r.postUrl+"\\">Weboldal</a>";' +
      '    })' +
      '    .withFailureHandler(function(err){btn.disabled=false;st.textContent="Hiba: "+err.message;})' +
      '    .webCreateDay(' +
      JSON.stringify(ctx.tripId) +
      ',document.getElementById("folderName").value,document.getElementById("postTitle").value,document.getElementById("postDate").value);' +
      '}' +
      '</script>';
  } else if (ctx.type === 'day') {
    title = ctx.dayName;
    subtitle = ctx.tripName;
    const postUrl =
      siteUrl +
      '/#/utazas/' +
      encodeURIComponent(ctx.tripId) +
      '/nap/' +
      encodeURIComponent(ctx.dayId);
    const pubStatus = fetchDayPublishStatus_(ctx.dayId);
    let pubBlock = '';
    if (pubStatus.published && pubStatus.notification) {
      const info = pubStatus.notification;
      pubBlock =
        '<div class="status ok">Már közzétéve (' +
        escapeHtml_(info.publishedAt) +
        ') • ' +
        escapeHtml_(String(info.emailsSent)) +
        ' e-mail' +
        (info.fbPostId ? ' • Facebook OK' : '') +
        '</div>';
    } else {
      pubBlock =
        (pubStatus.error
          ? '<div class="status err">' + escapeHtml_(pubStatus.error) + '</div>'
          : '') +
        '<button id="pubBtn" class="btn accent" onclick="handlePublish()">Közzététel és értesítés küldése</button>' +
        '<div id="status" class="status"></div>' +
        '<script>' +
        'function handlePublish(){' +
        '  if(!confirm("Biztosan közzéteszed ezt a bejegyzést Facebookon és e-mailben?")) return;' +
        '  var btn=document.getElementById("pubBtn");' +
        '  var st=document.getElementById("status");' +
        '  btn.disabled=true; st.textContent="Közzététel folyamatban...";' +
        '  google.script.run' +
        '    .withSuccessHandler(function(r){' +
        '      if(r.ok){st.className="status ok";st.textContent="Sikeres közzététel: "+r.summary;}' +
        '      else{btn.disabled=false;st.className="status err";st.textContent="Hiba: "+r.error;}' +
        '    })' +
        '    .withFailureHandler(function(err){btn.disabled=false;st.className="status err";st.textContent="Hiba: "+err.message;})' +
        '    .webPublishDay(' +
        JSON.stringify(ctx.tripId) +
        ',' +
        JSON.stringify(ctx.dayId) +
        ');' +
        '}' +
        '</script>';
    }
    bodyHtml =
      '<a class="btn primary" target="_blank" rel="noopener" href="' +
      escapeHtml_(postUrl) +
      '">Bejegyzés megnyitása</a>' +
      '<hr>' +
      '<h3>Közzététel (Facebook + E-mail)</h3>' +
      pubBlock;
  } else {
    bodyHtml =
      '<p>Ez a mappa nem az Útirány Online fő mappájában van (vagy nem Drive mappából nyitottad meg).</p>' +
      '<a class="btn primary" target="_blank" rel="noopener" href="' +
      escapeHtml_(siteUrl + '/') +
      '">Weboldal megnyitása</a>';
  }

  const html =
    '<!doctype html><html lang="hu"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Útirány Online</title>' +
    '<style>' +
    'body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:18px;background:#f7f5f0;color:#1f2933}' +
    '.card{background:#fff;border-radius:12px;padding:18px;box-shadow:0 2px 10px rgba(0,0,0,.08);max-width:380px;margin:0 auto}' +
    'h2{margin:0 0 4px;font-size:18px;color:#2d5a4c} .sub{color:#616e7c;font-size:13px;margin-bottom:14px}' +
    'h3{margin:10px 0 8px;font-size:14px;color:#3e4c59} hr{border:none;border-top:1px solid #e4e7eb;margin:14px 0}' +
    'label{display:block;font-size:12px;color:#52606d;margin-bottom:8px}' +
    'input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #cbd2d9;border-radius:8px;margin-top:3px;font-size:14px}' +
    '.btn{display:block;width:100%;box-sizing:border-box;text-align:center;text-decoration:none;border:none;border-radius:8px;padding:10px 14px;font-size:14px;font-weight:600;cursor:pointer}' +
    '.btn.primary{background:#2d5a4c;color:#fff} .btn.accent{background:#c97a40;color:#fff;margin-top:6px}' +
    '.btn:disabled{opacity:.6;cursor:default}' +
    '.status{margin-top:10px;font-size:13px;line-height:1.45} .status.ok{color:#1b6b45} .status.err{color:#b42318}' +
    '</style></head><body><div class="card">' +
    '<h2>' +
    escapeHtml_(title) +
    '</h2><div class="sub">' +
    escapeHtml_(subtitle) +
    '</div>' +
    bodyHtml +
    '</div></body></html>';

  return HtmlService.createHtmlOutput(html).setTitle('Útirány Online');
}

function webCreateDay(tripId, folderName, postTitle, postDate) {
  return createDayInTrip_(tripId, folderName, postTitle, postDate);
}

function webPublishDay(tripId, dayId) {
  return publishDay_(tripId, dayId);
}

// =============================================================================
// Shared Drive & Worker Helpers
// =============================================================================

function resolveFolderContext_(folderId) {
  const { rootFolderId } = getConfig_();
  if (!folderId) return { type: 'other' };
  if (folderId === rootFolderId) return { type: 'root' };

  try {
    const folder = DriveApp.getFolderById(folderId);
    const parents = folder.getParents();
    if (!parents.hasNext()) return { type: 'other' };
    const parent = parents.next();

    if (parent.getId() === rootFolderId) {
      return { type: 'trip', tripId: folder.getId(), tripName: folder.getName() };
    }

    const grandParents = parent.getParents();
    if (grandParents.hasNext() && grandParents.next().getId() === rootFolderId) {
      return {
        type: 'day',
        tripId: parent.getId(),
        tripName: parent.getName(),
        dayId: folder.getId(),
        dayName: folder.getName(),
      };
    }
  } catch (err) {
    Logger.log('resolveFolderContext_ error: ' + err);
  }
  return { type: 'other' };
}

function resolveSelectionContext_(itemId, mimeType) {
  const isFolder = mimeType === 'application/vnd.google-apps.folder';
  if (isFolder) {
    return resolveFolderContext_(itemId);
  }

  // If a file inside a day folder is selected, resolve its parent day folder
  try {
    const file = DriveApp.getFileById(itemId);
    const parents = file.getParents();
    if (parents.hasNext()) {
      return resolveFolderContext_(parents.next().getId());
    }
  } catch (err) {
    Logger.log('resolveSelectionContext_ error: ' + err);
  }
  return { type: 'other' };
}

function listSubfoldersSorted_(parentId) {
  try {
    const folder = DriveApp.getFolderById(parentId);
    const it = folder.getFolders();
    const list = [];
    while (it.hasNext()) {
      const f = it.next();
      list.push({ id: f.getId(), name: f.getName() });
    }
    list.sort((a, b) => a.name.localeCompare(b.name, 'hu', { numeric: true }));
    return list;
  } catch {
    return [];
  }
}

function createDayInTrip_(tripId, rawFolderName, rawPostTitle, rawPostDate) {
  const folderName = (rawFolderName || '').trim() || suggestNextDayFolderName_(tripId);
  const postTitle = (rawPostTitle || '').trim() || folderName;
  const postDate = (rawPostDate || '').trim() || formatTodayHu_();

  const tripFolder = DriveApp.getFolderById(tripId);
  const dayFolder = tripFolder.createFolder(folderName);

  const doc = DocumentApp.create(postTitle);
  const body = doc.getBody();
  body.setText(
    'date: ' +
      postDate +
      '\n' +
      'cover: \n\n' +
      '# ' +
      postTitle +
      '\n\n' +
      'Ide írd a nap történetét...\n\n' +
      '## Délelőtt\n\n'
  );
  doc.saveAndClose();

  DriveApp.getFileById(doc.getId()).moveTo(dayFolder);

  const { siteUrl } = getConfig_();
  return {
    dayId: dayFolder.getId(),
    folderName: folderName,
    docUrl: doc.getUrl(),
    folderUrl: dayFolder.getUrl(),
    postUrl:
      siteUrl +
      '/#/utazas/' +
      encodeURIComponent(tripId) +
      '/nap/' +
      encodeURIComponent(dayFolder.getId()),
  };
}

function publishDay_(tripId, dayId) {
  const { apiBaseUrl, addonSecret } = getConfig_();
  if (!apiBaseUrl || apiBaseUrl.includes('<your-subdomain>') || !addonSecret) {
    return {
      ok: false,
      error: 'Állítsd be az API_BASE_URL és ADDON_API_SECRET értékeket a Script Properties-ben!',
    };
  }

  const url =
    apiBaseUrl +
    '/api/addon/trips/' +
    encodeURIComponent(tripId) +
    '/days/' +
    encodeURIComponent(dayId) +
    '/publish';

  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    headers: { Authorization: 'Bearer ' + addonSecret },
    muteHttpExceptions: true,
  });

  const code = resp.getResponseCode();
  const data = safeJsonParse_(resp.getContentText());

  if (code < 200 || code >= 300) {
    return { ok: false, error: (data && data.error) || 'Szerverhiba (' + code + ')' };
  }

  const parts = [];
  if (data.fbPosted) parts.push('Facebook-poszt elküldve');
  else if (data.fbError) parts.push('Facebook hiba: ' + data.fbError);
  else if (data.fbSkipped) parts.push('Facebook nincs beállítva');

  if (!data.emailConfigured) parts.push('E-mail nincs beállítva');
  else parts.push(data.emailsSent + ' e-mail kiküldve');

  return { ok: true, summary: parts.join(' • '), data: data };
}

function fetchDayPublishStatus_(dayId) {
  const { apiBaseUrl, addonSecret } = getConfig_();
  if (!apiBaseUrl || apiBaseUrl.includes('<your-subdomain>') || !addonSecret) {
    return {
      published: false,
      notification: null,
      error: 'API_BASE_URL / ADDON_API_SECRET nincs még beállítva.',
    };
  }
  try {
    const resp = UrlFetchApp.fetch(
      apiBaseUrl + '/api/addon/days/' + encodeURIComponent(dayId) + '/status',
      {
        method: 'get',
        headers: { Authorization: 'Bearer ' + addonSecret },
        muteHttpExceptions: true,
      }
    );
    const code = resp.getResponseCode();
    const data = safeJsonParse_(resp.getContentText());
    if (code >= 200 && code < 300 && data) {
      return { published: Boolean(data.published), notification: data.notification || null };
    }
    return {
      published: false,
      notification: null,
      error: (data && data.error) || 'HTTP ' + code,
    };
  } catch (err) {
    return { published: false, notification: null, error: String(err) };
  }
}

function suggestNextDayFolderName_(tripId) {
  const days = listSubfoldersSorted_(tripId);
  const nextNum = String(days.length + 1).padStart(2, '0');
  return nextNum + '. nap';
}

function formatTodayHu_() {
  return Utilities.formatDate(new Date(), 'Europe/Budapest', 'yyyy. MM. dd.');
}

function safeJsonParse_(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
