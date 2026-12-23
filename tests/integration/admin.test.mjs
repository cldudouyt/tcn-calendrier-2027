// Tests d'intégration Worker + D1 des actions de la page d'administration :
// publication d'une information d'inscription, refus motivés, publication par format, classement d'alerte avec note.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL ?? 'http://localhost:8799';
const TOKEN = process.env.ADMIN_TOKEN ?? 'jeton-local-de-test-0123456789';
const EVENT = 'pdl-44-2027-06-13-triathlon-de-mesquer-quimiac';
const URL_2027 = 'https://www.klikego.com/inscription/triathlon-de-mesquer-2027/triathlon/1-1';

async function admin(path, init = {}) {
  const res = await fetch(`${BASE}/api/admin${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } });
  return { status: res.status, body: await res.json() };
}
const patch = (p, summary = 'Correction administrateur de test') =>
  admin(`/events/${EVENT}`, { method: 'PATCH', body: JSON.stringify({ checkedAt: new Date().toISOString(), summary, patch: p }) });
const publicEvent = async () => (await (await fetch(`${BASE}/api/events/${EVENT}`)).json()).event;

test('refuse une publication sans fait vérifié, avec la raison', async () => {
  const r = await patch({ registrationStatus: 'ouvert', registrationUrl: URL_2027 });
  assert.equal(r.status, 422);
  assert.ok(r.body.details.some((d) => /registrationEvidence/.test(d)), JSON.stringify(r.body.details));
  assert.equal((await publicEvent()).registrationStatus ?? 'non_verifie', 'non_verifie');
});

test('publie un format complet sans rendre toute l’épreuve complète', async () => {
  const r = await patch({ formatAvailability: [{ format: 'XS', status: 'complet', evidence: 'XS : complet pour l’édition 2027', sourceUrl: URL_2027 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const e = await publicEvent();
  assert.deepEqual(e.formatAvailability.map((f) => [f.format, f.status]), [['XS', 'complet']]);
  assert.notEqual(e.registrationStatus, 'complet');
});

test('publie des inscriptions ouvertes, puis explique pourquoi la même publication est refusée', async () => {
  const p = { registrationStatus: 'ouvert', registrationUrl: URL_2027, registrationEvidence: 'Inscriptions ouvertes pour l’édition 2027' };
  const first = await patch(p);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.newStatus, 'ouvert');
  const e = await publicEvent();
  assert.equal(e.registrationStatus, 'ouvert');
  assert.equal(e.registrationUrl, URL_2027);
  const again = await patch(p, 'Même correction');
  assert.equal(again.status, 422);
  assert.ok(again.body.details.length > 0, 'raison fournie');
  const updates = (await (await fetch(`${BASE}/api/updates`)).json()).updates.filter((u) => u.eventId === EVENT);
  assert.ok(updates.some((u) => /Inscriptions ouvertes/.test(u.summary) || u.category === 'ouvert_confirme'), 'visible dans la veille');
});

test('classe une alerte avec la note de l’administrateur', async () => {
  const r = await admin('/watch/report', { method: 'POST', body: JSON.stringify({
    checkedAt: new Date().toISOString(), sources: [], changes: [],
    alerts: [{ kind: 'date_differente', eventId: EVENT, message: `Alerte de test ${Date.now()}`, sourceUrl: 'https://fftri.t2area.com/calendrier/x.html' }],
  }) });
  assert.equal(r.status, 202);
  const open = (await admin('/alerts?state=ouverte')).body.alerts.find((a) => a.event_id === EVENT && a.kind === 'date_differente');
  assert.ok(open, 'alerte créée');
  const close = await admin(`/alerts/${open.id}/close`, { method: 'POST', body: JSON.stringify({ note: 'Date du site maintenue — vérifiée sur la page du club' }) });
  assert.equal(close.status, 200);
  const done = (await admin('/alerts?state=traitee')).body.alerts.find((a) => a.id === open.id);
  assert.equal(done.note, 'Date du site maintenue — vérifiée sur la page du club');
  assert.equal((await admin(`/alerts/${open.id}/close`, { method: 'POST', body: '{}' })).status, 409);
});

test('une date d’ouverture exacte remplace la période annoncée, partout', async () => {
  const id = 'pdl-85-2027-06-05-triathlon-de-noirmoutier';
  const status = async () => (await (await fetch(`${BASE}/api/status`)).json()).statuses.find((s) => s.id === id);
  const before = await status();
  assert.equal(before.label, 'Ouverture annoncée : dans le courant de 2027');
  assert.deepEqual(before.opening, { text: 'dans le courant de 2027', exact: false });
  const r = await admin(`/events/${id}`, { method: 'PATCH', body: JSON.stringify({
    checkedAt: new Date().toISOString(), summary: 'Ouverture annoncée — test',
    patch: { registrationStatus: 'annonce', registrationEvidence: 'Ouverture des inscriptions le 11 décembre 2026 à 19 h', officialUrl: 'https://triathlonnoirmoutier.fr/evenements/inscriptions-triathlon-noirmoutier-2027/', registrationOpenAt: '2026-12-11T19:00:00+01:00', registrationOpenWindow: null },
  }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await status();
  assert.equal(after.label, 'Ouverture le 11 décembre 2026');
  assert.deepEqual(after.opening, { text: '11 décembre 2026', exact: true });
  assert.match(after.description, /11 décembre 2026/);
  const e = (await (await fetch(`${BASE}/api/events/${id}`)).json()).event;
  assert.equal(e.registrationOpenWindow, null);
  assert.equal(e.registrationUrl, null, 'la page d’annonce n’est pas une billetterie');
});

test('la veille publie d’office une ouverture certaine, et laisse le reste en attente', async () => {
  const certainId = 'pdl-44-2027-06-16-duathlon-des-dervallieres';
  const pendingId = 'pdl-44-2027-10-17-triathlon-des-roses';
  const checkedAt = new Date().toISOString();
  const change = (eventId, auto, status = 'ouvert') => ({
    eventId, checkedAt, summary: 'Test de publication automatique', autoPublish: auto,
    patch: { registrationStatus: status, registrationUrl: `https://www.klikego.com/inscription/${eventId}-2027/triathlon/1-1`, registrationEvidence: 'La page indique : « Inscriptions ouvertes » pour l’édition 2027.' },
  });
  const r = await admin('/watch/report', { method: 'POST', body: JSON.stringify({ checkedAt, sources: [], alerts: [], changes: [
    change(certainId, true),
    change(pendingId, false),
    { ...change('pdl-44-2027-10-17-triathlon-de-nantes', true, 'annonce'), patch: { registrationStatus: 'annonce', officialUrl: 'https://example.fr/nantes-2027', registrationEvidence: 'Ouverture annoncée pour 2027.' } },
  ] }) });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.autoPublished.length, 1);
  const statuses = (await (await fetch(`${BASE}/api/status`)).json()).statuses;
  assert.equal(statuses.find((s) => s.id === certainId).status, 'ouvert');
  assert.equal(statuses.find((s) => s.id === pendingId).status, 'non_verifie');
  const pending = (await admin('/changes?state=en_attente')).body.changes.map((c) => c.event_id);
  assert.ok(pending.includes(pendingId) && pending.includes('pdl-44-2027-10-17-triathlon-de-nantes'), 'les autres propositions attendent la validation');
  assert.ok(!pending.includes(certainId));
  const published = (await admin('/changes?state=publie')).body.changes.find((c) => c.event_id === certainId);
  assert.match(published.decision_note, /Publication automatique/);
});
