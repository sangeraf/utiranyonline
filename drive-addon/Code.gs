/**
 * Útirány Online — Google Drive Workspace Add-on (Apps Script Card Service)
 *
 * Configure API_BASE_URL and ADDON_API_SECRET either below or in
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
  return buildHomeCard_('A kijelölt elem nem az Útirány Online fő mappájában található.');
}

/**
 * Resolves whether a selected Drive item is:
 *  - a trip folder (parent === rootFolderId)
 *  - a day folder (grandparent === rootFolderId)
 *  - a file inside a day folder (great-grandparent === rootFolderId)
 */
function resolveSelectionContext_(itemId, mimeType) {
  const { rootFolderId } = getConfig_();
  const isFolder = mimeType === 'application/vnd.google-apps.folder';

  if (itemId === rootFolderId) {
    return { type: 'root' };
  }

  try {
    if (isFolder) {
      const folder = DriveApp.getFolderById(itemId);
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
      return { type: 'other' };
    }

    // Selected item is a file (e.g., Google Doc or photo inside a day folder)
    const file = DriveApp.getFileById(itemId);
    const fileParents = file.getParents();
    if (!fileParents.hasNext()) return { type: 'other' };
    const dayFolder = fileParents.next();
    const tripParents = dayFolder.getParents();
    if (!tripParents.hasNext()) return { type: 'other' };
    const tripFolder = tripParents.next();
    const rootParents = tripFolder.getParents();
    if (rootParents.hasNext() && rootParents.next().getId() === rootFolderId) {
      return {
        type: 'day',
        tripId: tripFolder.getId(),
        tripName: tripFolder.getName(),
        dayId: dayFolder.getId(),
        dayName: dayFolder.getName(),
      };
    }
  } catch (err) {
    Logger.log('resolveSelectionContext_ error: ' + err);
  }

  return { type: 'other' };
}

function buildHomeCard_(notice) {
  const { rootFolderId, siteUrl } = getConfig_();
  const card = CardService.newCardBuilder().setHeader(
    CardService.newCardHeader()
      .setTitle('Útirány Online')
      .setSubtitle('Válassz ki egy utazás vagy nap mappát a Drive-ban')
  );

  if (notice) {
    card.addSection(
      CardService.newCardSection().addWidget(CardService.newTextParagraph().setText(notice))
    );
  }

  const quickSection = CardService.newCardSection().setHeader('Gyors műveletek');
  quickSection.addWidget(
    CardService.newTextButton()
      .setText('Weboldal megnyitása')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(siteUrl + '/'))
  );
  quickSection.addWidget(
    CardService.newTextButton()
      .setText('Fő mappa megnyitása')
      .setOpenLink(
        CardService.newOpenLink().setUrl('https://drive.google.com/drive/folders/' + rootFolderId)
      )
  );
  card.addSection(quickSection);

  // List trip folders so actions are accessible even without selecting a folder
  try {
    const rootFolder = DriveApp.getFolderById(rootFolderId);
    const it = rootFolder.getFolders();
    const trips = [];
    while (it.hasNext()) {
      const f = it.next();
      trips.push({ id: f.getId(), name: f.getName() });
    }
    trips.sort((a, b) => a.name.localeCompare(b.name, 'hu', { numeric: true }));

    if (trips.length > 0) {
      const tripsSection = CardService.newCardSection().setHeader('Utazások (' + trips.length + ')');
      trips.slice(0, 15).forEach((t) => {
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
  } catch (err) {
    card.addSection(
      CardService.newCardSection().addWidget(
        CardService.newTextParagraph().setText('Nem sikerült beolvasni az utazásokat: ' + err)
      )
    );
  }

  return card.build();
}

function onOpenTripCardAction(e) {
  const { tripId, tripName } = e.parameters;
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(buildTripCard_(tripId, tripName)))
    .build();
}

function buildTripCard_(tripId, tripName) {
  const { siteUrl } = getConfig_();
  const tripUrl = siteUrl + '/#/utazas/' + encodeURIComponent(tripId);
  const suggestedFolderName = suggestNextDayFolderName_(tripId);
  const todayStr = formatTodayHu_();

  const card = CardService.newCardBuilder().setHeader(
    CardService.newCardHeader().setTitle(tripName).setSubtitle('Utazás mappa')
  );

  // 1. Open trip on webpage
  const openSection = CardService.newCardSection().setHeader('Megnyitás');
  openSection.addWidget(
    CardService.newTextButton()
      .setText('Utazás megnyitása a weboldalon')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(tripUrl))
  );
  card.addSection(openSection);

  // 2. Create new day folder + initialized Google Doc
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

  return card.build();
}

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

  // 1. Open post on webpage
  const openSection = CardService.newCardSection().setHeader('Bejegyzés');
  openSection.addWidget(
    CardService.newTextButton()
      .setText('Bejegyzés megnyitása a weboldalon')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOpenLink(CardService.newOpenLink().setUrl(postUrl))
  );
  card.addSection(openSection);

  // 3. Publish (Facebook Page + Email subscribers)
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

  // 2. Quick access to create another day in the same trip
  const tripSection = CardService.newCardSection().setHeader('Utazás műveletek');
  tripSection.addWidget(
    CardService.newTextButton()
      .setText('Új nap létrehozása ebben az utazásban')
      .setOnClickAction(
        CardService.newAction()
          .setFunctionName('onOpenTripCardAction')
          .setParameters({ tripId: tripId, tripName: tripName })
      )
  );
  card.addSection(tripSection);

  return card.build();
}

function onCreateDayAction(e) {
  const { tripId, tripName } = e.parameters;
  const inputs = e.formInput || {};
  const folderName = (inputs.folderName || '').trim() || suggestNextDayFolderName_(tripId);
  const postTitle = (inputs.postTitle || '').trim() || folderName;
  const postDate = (inputs.postDate || '').trim() || formatTodayHu_();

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

  const docFile = DriveApp.getFileById(doc.getId());
  docFile.moveTo(dayFolder);

  const { siteUrl } = getConfig_();
  const postUrl =
    siteUrl +
    '/#/utazas/' +
    encodeURIComponent(tripId) +
    '/nap/' +
    encodeURIComponent(dayFolder.getId());

  const resultCard = CardService.newCardBuilder()
    .setHeader(
      CardService.newCardHeader()
        .setTitle('Új nap létrehozva')
        .setSubtitle(tripName + ' / ' + folderName)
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
            .setOpenLink(CardService.newOpenLink().setUrl(doc.getUrl()))
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Nap mappa megnyitása Drive-ban')
            .setOpenLink(CardService.newOpenLink().setUrl(dayFolder.getUrl()))
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Bejegyzés megnyitása a weboldalon')
            .setOpenLink(CardService.newOpenLink().setUrl(postUrl))
        )
    )
    .build();

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(resultCard))
    .setNotification(CardService.newNotification().setText('Létrehozva: ' + folderName))
    .build();
}

function onPublishDayAction(e) {
  const { tripId, tripName, dayId, dayName } = e.parameters;
  const { apiBaseUrl, addonSecret } = getConfig_();

  if (!apiBaseUrl || apiBaseUrl.includes('<your-subdomain>') || !addonSecret) {
    return CardService.newActionResponseBuilder()
      .setNotification(
        CardService.newNotification().setText(
          'Állítsd be az API_BASE_URL és ADDON_API_SECRET értékeket a Script Properties-ben!'
        )
      )
      .build();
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
    const errText = (data && data.error) || 'Szerverhiba (' + code + ')';
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText('Hiba: ' + errText))
      .build();
  }

  const parts = [];
  if (data.fbPosted) parts.push('Facebook-poszt elküldve');
  else if (data.fbError) parts.push('Facebook hiba: ' + data.fbError);
  else if (data.fbSkipped) parts.push('Facebook nincs beállítva');

  if (!data.emailConfigured) parts.push('E-mail nincs beállítva');
  else parts.push(data.emailsSent + ' e-mail kiküldve');

  const summary = parts.join(' • ');
  const updatedCard = buildDayCard_(tripId, tripName, dayId, dayName, 'Sikeres közzététel: ' + summary);

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(updatedCard))
    .setNotification(CardService.newNotification().setText(summary))
    .build();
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
  try {
    const tripFolder = DriveApp.getFolderById(tripId);
    const it = tripFolder.getFolders();
    let count = 0;
    while (it.hasNext()) {
      it.next();
      count++;
    }
    const nextNum = String(count + 1).padStart(2, '0');
    return nextNum + '. nap';
  } catch {
    return '01. nap';
  }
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
