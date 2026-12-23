// Tests de bout en bout (navigateur réel). Lancer le site puis : npm run test:e2e
//   BASE_URL=http://localhost:4321 (astro preview, par défaut) ou l'URL de « wrangler dev ».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:4321';
const reports = JSON.parse(readFileSync(new URL('../../data/veille-inscriptions.json', import.meta.url), 'utf8'));
// Statuts attendus : ceux que le site sert réellement (fichier de veille du dépôt + publications faites depuis /admin/,
// stockées dans D1). Sans API (astro preview), on retombe sur le seul fichier du dépôt.
const fromFile = new Map(reports.flatMap((r) => r.changes.map((c) => [c.eventId, c.patch.registrationStatus])));
const fromSite = await fetch(`${BASE}/api/status`)
  .then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : null))
  .then((b) => (b?.statuses ? new Map(b.statuses.filter((x) => x.status !== 'non_verifie').map((x) => [x.id, x.status])) : null))
  .catch(() => null);
const published = fromSite ?? fromFile;
const openCount = [...published.values()].filter((status) => status === 'ouvert').length;
const announcedCount = [...published.values()].filter((status) => status === 'annonce').length;
const closedCount = [...published.values()].filter(status => ['complet', 'ferme', 'annule'].includes(status)).length;
// Épreuves à venir (heure de Paris) : les épreuves passées sont masquées par défaut.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const allEvents = JSON.parse(readFileSync(new URL('../../data.json', import.meta.url), 'utf8'));
const upcomingCount = allEvents.filter((e) => e.date >= today).length;
const pastEvent = allEvents.filter((e) => e.date < today).sort((a, b) => b.date.localeCompare(a.date))[0];
const conflictingCount = [...published.values()].filter(status => status === 'a_confirmer').length;
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(path, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, locale: 'fr-FR' });
  const page = await context.newPage();
  await page.goto(BASE + path, { waitUntil: 'load' });
  return page;
}
const visibleCards = (page) => page.locator('#view-liste .event-card:visible').count();

test('accueil : 78 rendez-vous et indicateurs calculés', async () => {
  const page = await open('/');
  assert.match(await page.locator('h1').innerText(), /TRIATHLON\s+PAYS DE LA LOIRE 2027/i);
  // Indicateurs mis à jour après le chargement avec les statuts publiés : on attend qu'ils soient appliqués.
  await page.waitForFunction((v) => document.querySelector('[data-kpi="open"]')?.textContent === String(v), openCount, { timeout: 10000 });
  assert.equal(await page.locator('[data-kpi="total"]').innerText(), '78');
  assert.equal(await page.locator('[data-kpi="open"]').innerText(), String(openCount));
  assert.equal(await page.locator('[data-kpi="toConfirm"]').innerText(), String(78 - published.size));
  assert.match(await page.locator('main').innerText(), /novembre 2026 → novembre 2027/i);
  await page.close();
});

test('charte : couleurs et polices du site Quiberon', async () => {
  const page = await open('/');
  await page.evaluate(() => document.fonts.ready);
  const css = await page.evaluate(() => ({
    bg: getComputedStyle(document.body).backgroundColor,
    ink: getComputedStyle(document.body).color,
    h1: getComputedStyle(document.querySelector('h1')).fontFamily,
    body: getComputedStyle(document.body).fontFamily,
    nav: getComputedStyle(document.querySelector('.nav a')).fontFamily,
    btn: getComputedStyle(document.querySelector('.btn-primary')).backgroundColor,
    kpi: getComputedStyle(document.querySelector('.kpi-value')).color,
    loaded: ['400 16px "Anton"', '400 16px "Barlow"', '700 16px "Barlow Semi Condensed"'].map((f) => document.fonts.check(f)),
  }));
  assert.equal(css.bg, 'rgb(244, 243, 240)');   // #F4F3F0
  assert.equal(css.ink, 'rgb(28, 30, 34)');     // #1C1E22
  assert.equal(css.btn, 'rgb(214, 64, 0)');     // #D64000
  assert.equal(css.kpi, 'rgb(233, 83, 14)');    // #E9530E
  assert.match(css.h1, /Anton/);
  assert.match(css.body, /Barlow/);
  assert.match(css.nav, /Barlow Semi Condensed/);
  assert.deepEqual(css.loaded, [true, true, true]);
  await page.close();
});

test('calendrier : 78 entrées, répartition 20/10/15/13/20, aucun statut inventé', async () => {
  const page = await open('/calendrier/?passees=1');
  assert.equal(await visibleCards(page), 78);
  await page.locator('#filter-details summary').click(); // filtres repliés par défaut
  assert.equal(await page.locator('#result-count').innerText(), '78');
  for (const [dep, n] of [['44', 20], ['49', 10], ['53', 15], ['72', 13], ['85', 20]]) {
    await page.locator(`input[name="dep"][value="${dep}"]`).check({ force: true });
    assert.equal(await visibleCards(page), n, `département ${dep}`);
    await page.locator(`input[name="dep"][value="${dep}"]`).uncheck({ force: true });
  }
  // Les badges sont mis à jour après le chargement avec les statuts publiés : on attend qu'ils soient appliqués.
  await page.waitForFunction((n) => document.querySelectorAll('.event-card .badge-success').length === n, openCount, { timeout: 10000 });
  assert.equal(await page.locator('.event-card .badge-success').count(), openCount);
  assert.equal(await page.locator('.event-card [data-status="ferme"]').count(), [...published.values()].filter((status) => status === 'ferme').length);
  assert.equal(await page.locator('.event-card [data-status="non_verifie"]').count(), 78 - published.size);
  await page.close();
});

test('calendrier : le filtre « inscriptions ouvertes » suit les statuts publiés (admin compris)', async () => {
  const page = await open('/calendrier/?status=ouvert&passees=1');
  await page.waitForFunction((n) => document.getElementById('result-count')?.textContent === String(n), openCount, { timeout: 10000 });
  const shown = await page.locator('#view-liste .event-card:visible').evaluateAll((cards) => cards.map((c) => c.getAttribute('data-event-id')));
  const expected = [...published.entries()].filter(([, status]) => status === 'ouvert').map(([id]) => id).sort();
  assert.deepEqual(shown.sort(), expected);
  await page.close();
});

test('calendrier : filtres cumulables, recherche, URL partageable, vue mois', async () => {
  const page = await open('/calendrier/?passees=1');
  await page.locator('#filter-details summary').click();
  await page.locator('input[name="dep"][value="44"]').check({ force: true });
  await page.locator('input[name="kind"][value="Bike & Run"]').check({ force: true });
  assert.equal(await visibleCards(page), 4);
  assert.match(page.url(), /dep=44/);
  assert.match(page.url(), /kind=Bike/);
  assert.match(await page.locator('a[data-keep-filters="/carte/"]').getAttribute('href'), /^\/carte\/\?.*dep=44/);

  const shared = await open(new URL(page.url()).pathname + new URL(page.url()).search);
  assert.equal(await visibleCards(shared), 4);
  assert.equal(await shared.locator('input[name="dep"][value="44"]').isChecked(), true);
  await shared.close();

  await page.locator('#filters-reset').click();
  // « Réinitialiser » revient à l'affichage par défaut : épreuves à venir seulement.
  await page.waitForFunction((n) => document.getElementById('result-count').textContent === String(n), upcomingCount);
  await page.fill('#q', 'coueron');
  assert.equal(await visibleCards(page), 1);
  await page.fill('#q', 'zzzz');
  assert.equal(await page.locator('#no-result').isVisible(), true);
  await page.fill('#q', '');

  await page.locator('[data-view="mois"]').click();
  assert.equal(await page.locator('#view-mois').isVisible(), true);
  assert.equal(await page.locator('#view-mois section').count(), 13);
  assert.equal(await page.locator('#view-mois li[data-event-id]:visible').count(), upcomingCount);
  assert.match(page.url(), /vue=mois/);
  await page.close();
});

test('épreuves passées : masquées par défaut, affichables, fiche conservée', async () => {
  const page = await open('/calendrier/');
  assert.equal(await page.locator('#result-count').innerText(), String(upcomingCount));
  assert.match(await page.locator('#result-label').innerText(), /à venir/);
  if (pastEvent) {
    assert.equal(await page.locator(`#view-liste [data-event-id="${pastEvent.id}"]`).isVisible(), false);
    await page.locator('input[name="passees"]').check({ force: true });
    assert.equal(await page.locator('#result-count').innerText(), '78');
    assert.match(page.url(), /passees=1/);
    assert.equal(await page.locator(`#view-liste [data-event-id="${pastEvent.id}"]`).isVisible(), true);
    const fiche = await open(`/epreuves/${pastEvent.id}/`);
    assert.equal(await fiche.locator('#past-notice').isVisible(), true);
    await fiche.close();
  }
  const home = await open('/');
  const dates = await home.locator('#upcoming-list > li:visible').evaluateAll((els) => els.map((el) => el.dataset.eventDate));
  assert.equal(dates.length, Math.min(4, upcomingCount));
  assert.ok(dates.every((d) => d >= today), `accueil : ${dates.join(', ')}`);
  const future = await open('/epreuves/pdl-85-2027-06-27-ironman-les-sables-dolonne/');
  assert.equal(await future.locator('#past-notice').isVisible(), false);
  await Promise.all([page.close(), home.close(), future.close()]);
});

test('filtre « avec vélo » présent (§5) mais désactivé tant qu’aucune règle n’est confirmée', async () => {
  const page = await open('/calendrier/');
  const velo = page.locator('input[name="access"][value="velo"]');
  assert.equal(await velo.count(), 1);
  assert.equal(await velo.isDisabled(), true);
  assert.match(await velo.locator('xpath=..').textContent(), /aucune règle confirmée/);
  await page.close();
});

test('calendrier : week-end regroupé, entrées distinctes', async () => {
  const page = await open('/calendrier/?q=baule');
  assert.equal(await visibleCards(page), 2);
  assert.match(await page.locator('.weekend-multi:visible .weekend-label').first().innerText(), /WEEK-END DU SAMEDI 25 SEPTEMBRE 2027 AU DIMANCHE 26 SEPTEMBRE 2027/i);
  await page.close();
});

test('carte : positions indicatives, repères et filtres synchronisés avec la liste', async () => {
  const page = await open('/carte/?dep=85&passees=1');
  assert.match(await page.locator('.notice').first().innerText(), /Positions indicatives/);
  assert.equal(await page.locator('#result-count').innerText(), '20');
  assert.equal(await page.locator('input[name="dep"][value="85"]').isChecked(), true);
  await page.waitForSelector('.leaflet-marker-icon');
  const shown = await page.evaluate(() => [...document.querySelectorAll('.leaflet-marker-icon')].reduce((n, el) => n + (el.querySelector('.cluster') ? Number(el.querySelector('.cluster').textContent) : 1), 0));
  assert.ok(shown > 0 && shown <= 20, `repères affichés : ${shown}`);
  assert.match(await page.locator('.leaflet-control-attribution').innerText(), /OpenStreetMap/);
  assert.match(await page.locator('a[data-keep-filters="/calendrier/"]').getAttribute('href'), /dep=85/);
  // Sélection d'un repère au clavier ou au doigt : la fenêtre rappelle le caractère indicatif.
  await page.locator('input[name="dep"][value="85"]').uncheck({ force: true });
  await page.fill('#q', 'Cholet');
  await page.locator('.leaflet-marker-icon').first().click();
  const popup = await page.locator('.leaflet-popup-content').innerText();
  assert.match(popup, /Position indicative/);
  assert.match(popup, /Triathlon de Cholet/);
  // Statut attendu : celui qui est publié pour Cholet (relevés du dépôt, publications admin), jamais supposé.
  const cholet = published.get('pdl-49-2027-09-19-triathlon-de-cholet') ?? 'non_verifie';
  const expectedLabel = { non_verifie: /Inscriptions non vérifiées/, annonce: /Ouverture/, ouvert: /Inscriptions ouvertes|Ouvert en partie/, complet: /Complet/, ferme: /Inscriptions fermées/, annule: /Épreuve annulée/, a_confirmer: /Sources contradictoires/ }[cholet];
  assert.match(popup, expectedLabel);
  assert.match(popup, /Train direct/);
  assert.equal(await page.locator('.leaflet-popup-content a').getAttribute('href'), '/epreuves/pdl-49-2027-09-19-triathlon-de-cholet/');
  await page.close();
});

test('carte : statut d’inscription visible sur les repères et filtrable en un geste', async () => {
  const page = await open('/carte/?passees=1');
  await page.waitForSelector('.leaflet-marker-icon');
  const n = (g) => page.locator(`.status-pill[data-status-group="${g}"] [data-n]`).innerText();
  // Les compteurs sont mis à jour après le chargement avec les statuts publiés : on attend qu'ils soient appliqués.
  await page.waitForFunction((v) => document.querySelector('.status-pill[data-status-group="ouvert"] [data-n]')?.textContent === String(v), openCount, { timeout: 10000 });
  assert.deepEqual([await n('ouvert'), await n('annonce'), await n('non_verifie'), await n('clos')], [openCount, announcedCount, 78 - published.size, closedCount].map(String));
  // Aucun statut inventé : tous les repères isolés portent le symbole « non vérifié ».
  assert.ok(await page.locator('.leaflet-marker-icon .pin-wrap .pin + .st-non_verifie').count() > 0);
  assert.match(await page.locator('.leaflet-marker-icon:has(.pin + .st-non_verifie)').first().getAttribute('title'), /inscriptions non vérifiées, position indicative/);

  await page.locator('.status-pill[data-status-group="ouvert"]').click();
  assert.equal(await page.locator('#result-count').innerText(), String(openCount));
  assert.match(page.url(), /status=ouvert/);
  assert.equal(await page.locator('.status-pill[data-status-group="ouvert"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await n('non_verifie'), String(78 - published.size));
  await page.locator('.status-pill[data-status-group="ouvert"]').click();
  assert.equal(await page.locator('#result-count').innerText(), '78');
  await page.close();

  // Avec des statuts publiés (API simulée), les repères et regroupements les reflètent.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route('**/api/status', async (route) => {
    const ids = { 'pdl-49-2027-09-19-triathlon-de-cholet': ['ouvert', 'Inscriptions ouvertes'], 'pdl-85-2027-05-02-planete-racing-aquarun': ['annonce', 'Ouverture annoncée'], 'pdl-72-2027-03-07-duathlon-du-mans': ['complet', 'Complet'] };
    const statuses = [...published.keys()].map((id) => ({ id, status: 'non_verifie', label: 'Inscriptions non vérifiées', tone: 'neutral' }));
    statuses.push(...Object.entries(ids).map(([id, [status, label]]) => ({ id, status, label, tone: 'neutral' })));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ statuses }) });
  });
  const live = await context.newPage();
  await live.goto(BASE + '/carte/?passees=1');
  await live.waitForFunction(() => document.querySelector('.status-pill[data-status-group="ouvert"] [data-n]').textContent === '1');
  const m = (g) => live.locator(`.status-pill[data-status-group="${g}"] [data-n]`).innerText();
  assert.deepEqual([await m('ouvert'), await m('annonce'), await m('non_verifie'), await m('clos')], ['1', '1', '75', '1']);
  await live.locator('.status-pill[data-status-group="ouvert"]').click();
  assert.equal(await live.locator('#result-count').innerText(), '1');
  await live.locator('.leaflet-marker-icon').first().click();
  assert.match(await live.locator('.leaflet-popup-content').innerText(), /Triathlon de Cholet[\s\S]*Inscriptions ouvertes/);
  await context.close();
});

test('carte : les formats complets de Sud Vendée sont lisibles sans défiler', async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 412, height: 839 }]) {
    const mobile = viewport.width < 600;
    const context = await browser.newContext({ viewport, locale: 'fr-FR', isMobile: mobile, hasTouch: mobile });
    try {
      await context.route('**/api/status', (route) => route.fulfill({ json: { statuses: [
        { id: 'pdl-85-2027-09-25-triathlon-sud-vendee', status: 'ouvert', label: 'Ouvert en partie · L complet' },
        { id: 'pdl-85-2027-09-26-triathlon-sud-vendee', status: 'ouvert', label: 'Ouvert en partie · S, M complets' },
      ] } }));
      const page = await context.newPage();
      await page.goto(BASE + '/carte/?q=Sud+Vend%C3%A9e&passees=1', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('.status-pill[data-status-group="ouvert"] [data-n]')?.textContent === '2');
      await page.evaluate(() => document.fonts.ready);
      const marker = page.locator('.leaflet-marker-icon').first();
      if (mobile) await marker.tap();
      else await marker.click();
      const labels = await page.locator('.leaflet-popup-content li strong').evaluateAll((nodes) => nodes.map((node) => {
        const popup = node.closest('.leaflet-popup-content').getBoundingClientRect();
        const label = node.getBoundingClientRect();
        return [node.textContent, label.top >= popup.top && label.bottom <= popup.bottom];
      }));
      assert.deepEqual(labels, [['Ouvert en partie · L complet', true], ['Ouvert en partie · S, M complets', true]],
        `statuts non coupés à ${viewport.width}px`);
    } finally {
      await context.close();
    }
  }
});

test('fiche : transports séparant commune, départ et vélo, sans rien garantir', async () => {
  const page = await open('/epreuves/pdl-44-2027-06-13-triathlon-de-mesquer-quimiac/');
  const text = await page.locator('main').innerText();
  for (const expected of [/dimanche 13 juin 2027/, /Atteindre la commune/i, /Dernier kilomètre jusqu’au départ exact/i, /Atteindre le départ avec un vélo/i,
    /Emport du vélo non confirmé/i, /Horaires à vérifier/, /dernier retour possible le jour même/i, /indicatif/i, /pas un horaire 2027 validé/, /position indicative/i,
    /Train puis bus ou vélo/i, /réservation des places vélo dans les TER Aléop de mai à septembre 2027, ce qui concerne cette date/,
    /Lien d’inscription non vérifié/i, /Aucun tarif sourcé/i, /Jamais vérifié/]) assert.match(text, expected);
  assert.equal(await page.locator('a:has-text("S’inscrire")').count(), 0);
  assert.doesNotMatch(text, /\d+\s?(€|EUR)|\d+\s?min\b|\d{1,2}\s?h\s?\d{2}/); // ni tarif, ni durée, ni horaire

  // Lecture rapide : une réponse, trois étapes, une liste de vérifications (plus de liste numérotée de 7 blocs).
  assert.equal(await page.locator('section.transport .transport-legs > div').count(), 3);
  assert.equal(await page.locator('section.transport .steps').count(), 0);
  await page.close();

  const winter = await open('/epreuves/pdl-44-2027-01-10-bike-run-de-saint-nazaire/');
  const tw = await winter.locator('section.transport').innerText();
  assert.match(tw, /vérifiez les règles d’emport du vélo pour votre TER à cette date/);
  assert.doesNotMatch(tw, /ce qui concerne cette date/);
  await winter.close();

  const unknown = await open('/epreuves/pdl-85-2027-03-28-duathlon-de-lagglomeration-des-sables-dolonne/');
  const t2 = await unknown.locator('main').innerText();
  assert.match(t2, /Itinéraire à préciser — non garanti/);
  assert.match(t2, /Points à recouper/);
  assert.match(t2, /Non localisé/);
  await unknown.close();
});

test('veille : le tableau « État actuel » compte les statuts publiés (admin compris)', async () => {
  const page = await open('/veille/');
  const count = (s) => [...published.values()].filter((x) => x === s).length;
  await page.waitForFunction((n) => document.querySelector('[data-kpi="status-ouvert"]')?.textContent === String(n), count('ouvert'), { timeout: 10000 });
  for (const s of ['ouvert', 'annonce', 'a_confirmer', 'complet', 'ferme', 'annule']) {
    assert.equal(await page.locator(`[data-kpi="status-${s}"]`).innerText(), String(count(s)), s);
  }
  assert.equal(await page.locator('[data-kpi="status-non_verifie"]').innerText(), String(78 - published.size));
  await page.close();
});

test('veille, documents et hors région', async () => {
  const veille = await open('/veille/');
  assert.ok(await veille.locator('#last-check time').getAttribute('datetime'));
  assert.match(await veille.locator('#timeline').innerText(), /Relevé initial/);
  assert.match(await veille.locator('main').innerText(), /ChatGPT/);
  assert.match(await veille.locator('#timeline').innerText(), /Triathlon de La Roche-sur-Yon/);
  assert.ok(await veille.getByRole('link', { name: 'S’inscrire' }).count() > 0);
  await veille.close();

  const docs = await open('/documents/');
  const href = await docs.locator('a.btn-primary').getAttribute('href');
  const res = await docs.evaluate(async (url) => { const r = await fetch(url, { method: 'HEAD' }); return { status: r.status, type: r.headers.get('content-type') }; }, href);
  assert.equal(res.status, 200);
  assert.match(res.type, /pdf/);
  assert.match(await docs.locator('main').innerText(), /13 novembre 2026/);
  await docs.close();

  const hr = await open('/hors-region/');
  assert.equal(await hr.locator('#hors-region-list > li').count(), 11);
  assert.match(await hr.locator('main').innerText(), /pas comptés/);
  await hr.close();
});

test('mobile : pas de défilement horizontal, cibles tactiles, carte utilisable', async () => {
  for (const path of ['/', '/calendrier/', '/calendrier/?vue=mois', '/carte/', '/veille/', '/documents/', '/hors-region/', '/epreuves/pdl-85-2027-06-27-ironman-les-sables-dolonne/']) {
    const page = await open(path, { width: 360, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `${path} déborde de ${overflow}px`);
    const small = await page.evaluate(() => [...document.querySelectorAll('.btn, .nav a, .tabs button, .chip span, .filters summary')]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 40).map((el) => el.textContent.trim()));
    assert.deepEqual(small, [], `${path} : cibles tactiles trop petites`);
    await page.close();
  }
  const map = await open('/carte/', { width: 360, height: 740 });
  await map.waitForSelector('.leaflet-marker-icon');
  assert.ok((await map.locator('#map').boundingBox()).height >= 380);
  await map.close();
});

test('clavier : lien d’évitement, focus visible, filtres actionnables', async () => {
  const page = await open('/calendrier/?passees=1');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'skip');
  await page.locator('#q').focus();
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  assert.notEqual(outline, 'none');
  await page.locator('#filter-details summary').focus();
  if (!(await page.locator('#filter-details').evaluate((d) => d.open))) await page.keyboard.press('Enter');
  await page.locator('input[name="dep"][value="72"]').focus();
  await page.keyboard.press('Space');
  assert.equal(await visibleCards(page), 13);
  await page.close();
});

test('administration : page non référencée, hors navigation, contenu masqué sans jeton', async () => {
  const page = await open('/admin/');
  assert.equal(await page.getAttribute('meta[name="robots"]', 'content'), 'noindex, nofollow');
  assert.equal(await page.locator('#admin-content').isHidden(), true);
  assert.equal(await page.locator('#token').getAttribute('type'), 'password');
  await page.fill('#token', 'court');
  await page.click('#login button[type=submit]');
  assert.match(await page.locator('#admin-status').innerText(), /trop court/);
  const home = await open('/');
  assert.equal(await home.locator('a[href="/admin/"]').count(), 0);
  await page.close();
  await home.close();
});


test('signalement : parcours mobile depuis une fiche, accusés « reçu » et « déjà signalé »', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  const answers = [
    { result: 'recu', message: 'Merci, votre signalement est reçu.' },
    { result: 'deja_signale', message: 'Ce signalement a déjà été reçu.' },
  ];
  const sent = [];
  await context.route('**/api/reports', async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(answers.shift()) });
  });
  const page = await context.newPage();
  await page.goto(BASE + '/epreuves/pdl-85-2027-09-26-triathlon-sud-vendee/');
  await page.locator('#report-shortcut').click();
  assert.equal(await page.locator('#report-details').evaluate((d) => d.open), true);
  await page.locator('#report-form input[value="complet"]').check({ force: true });
  assert.equal(await page.locator('#report-format').isVisible(), true);
  await page.selectOption('#report-format-select', 'S');
  await page.fill('#report-url', 'pas une adresse');
  await page.click('#report-submit');
  assert.match(await page.locator('#report-result').innerText(), /lien complet/);
  await page.fill('#report-url', 'https://triathlonsudvendee.fr/epreuve/open-distance-s/');
  await page.click('#report-submit');
  await page.waitForFunction(() => document.getElementById('report-result').textContent.startsWith('Reçu'));
  assert.doesNotMatch(await page.locator('#report-result').innerText(), /confirmé/i);
  assert.deepEqual(sent[0], { eventId: 'pdl-85-2027-09-26-triathlon-sud-vendee', type: 'complet', format: 'S', url: 'https://triathlonsudvendee.fr/epreuve/open-distance-s/', website: '' });

  await page.locator('#report-form input[value="inscriptions_ouvertes"]').check({ force: true });
  assert.equal(await page.locator('#report-format').isVisible(), false);
  await page.fill('#report-url', 'https://triathlonsudvendee.fr/inscriptions/');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('report-result').textContent.startsWith('Déjà signalé'));
  assert.equal(sent[1].format, '');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `débordement ${overflow}px`);
  const small = await page.evaluate(() => [...document.querySelectorAll('#signaler .btn, #signaler .chip span')].filter((el) => el.offsetParent && el.getBoundingClientRect().height < 40).length);
  assert.equal(small, 0);
  await context.close();

  if (pastEvent) {
    const past = await open(`/epreuves/${pastEvent.id}/`);
    assert.equal(await past.locator('#signaler').isVisible(), false);
    await past.close();
  }
});


test('fiche : changement D1 actualise statut, preuve, formats et lien d’inscription', async () => {
  const id = 'pdl-44-2027-04-04-duathlon-nozeen';
  const base = allEvents.find((e) => e.id === id);
  assert.ok(base);
  const url = 'https://www.klikego.com/inscription/duathlon-nozeen-2027';
  const event = {
    ...base, registrationStatus: 'ouvert', registrationEvidence: 'Inscriptions 2027 ouvertes, confirmation de l’organisateur.',
    registrationUrl: url, officialUrl: 'https://organisateur.example/duathlon',
    lastCheckedAt: '2026-11-14T14:30:00+01:00',
    formatAvailability: [{ format: 'S', status: 'complet', evidence: 'S complet', sourceUrl: url }],
  };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR' });
  await context.route('**/api/events/' + id, (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ event }),
  }));
  const page = await context.newPage();
  await page.goto(BASE + '/epreuves/' + id + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#registration-actions a.btn-primary') !== null);
  assert.equal(await page.locator('#registration-actions a.btn-primary').getAttribute('href'), url);
  assert.match(await page.locator('#registration-facts').innerText(), /Ouvert en partie.*S complet/s);
  assert.match(await page.locator('#registration-facts').innerText(), /Inscriptions 2027 ouvertes, confirmation de l’organisateur/);
  assert.match(await page.locator('#registration-facts').innerText(), /14 novembre 2026/);
  assert.match(await page.locator('#registration-availability').innerText(), /S : Complet/);
  assert.equal(await page.locator('#registration-actions a').count(), 2);
  await context.close();
});

test('fiche : un complet publié dans D1 retire le lien d’inscription', async () => {
  const id = 'pdl-44-2027-04-04-duathlon-nozeen';
  const base = allEvents.find((e) => e.id === id);
  assert.ok(base);
  const event = {
    ...base, registrationStatus: 'complet', registrationEvidence: 'Toutes les places 2027 ont été attribuées.',
    registrationUrl: 'https://www.klikego.com/inscription/duathlon-nozeen-2027',
    officialUrl: 'https://organisateur.example/duathlon', lastCheckedAt: '2026-11-14T14:30:00+01:00',
  };
  const context = await browser.newContext();
  await context.route('**/api/events/' + id, (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ event }),
  }));
  const page = await context.newPage();
  await page.goto(BASE + '/epreuves/' + id + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#registration-facts')?.textContent?.includes('Toutes les places 2027'));
  assert.match(await page.locator('#registration-facts').innerText(), /Complet/);
  assert.equal(await page.locator('#registration-actions a.btn-primary').count(), 0);
  assert.equal(await page.locator('#registration-actions [aria-disabled="true"]').count(), 1);
  await context.close();
});
