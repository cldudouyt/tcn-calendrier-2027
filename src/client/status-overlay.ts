// Met à jour les badges et indicateurs avec les statuts validés côté serveur (API /api/status).
// Sans API (aperçu statique, panne), la page conserve les valeurs du build.
import type { FormatAvailability } from '../lib/types';
interface ApiStatus { formatAvailability?: FormatAvailability[]; id: string; status: string; label: string; description?: string; opening?: { text: string; exact: boolean } | null; tone: 'success' | 'warning' | 'neutral' | 'dark' }
const TONE_CLASS: Record<ApiStatus['tone'], string> = { success: 'badge-success', warning: 'badge-warning', dark: 'badge-dark', neutral: '' };

const badges = document.querySelectorAll<HTMLElement>('[data-status-for]');
const formats = document.querySelectorAll<HTMLElement>('[data-format-availability-for]');
const kpis = document.querySelectorAll<HTMLElement>('[data-kpi]');
const openings = document.querySelectorAll<HTMLElement>('[data-opening-for]');
if (badges.length || kpis.length || formats.length || openings.length) {
  fetch('/api/status', { headers: { accept: 'application/json' }, cache: 'no-store' })
    .then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? (r.json() as Promise<{ statuses: ApiStatus[] }>) : null))
    .then((body) => {
      if (!body) return;
      const byId = new Map(body.statuses.map((s) => [s.id, s]));
      badges.forEach((el) => {
        const s = byId.get(el.dataset.statusFor ?? '');
        if (!s) return;
        el.dataset.status = s.status;
        el.textContent = s.label;
        if (s.description) el.title = s.description;
        el.classList.remove('badge-success', 'badge-warning', 'badge-dark');
        if (TONE_CLASS[s.tone]) el.classList.add(TONE_CLASS[s.tone]);
      });
      // Ouverture annoncée (page Veille) : date ou période publiée, masquée si le statut n'est plus « annoncé ».
      openings.forEach((el) => {
        const s = byId.get(el.dataset.openingFor ?? '');
        if (!s || s.opening === undefined) return;
        const text = el.querySelector<HTMLElement>('[data-opening-text]');
        if (text && s.opening) text.textContent = s.opening.exact ? `le ${s.opening.text}` : `${s.opening.text} (jour non précisé)`;
        el.hidden = !s.opening;
      });
      formats.forEach((el) => {
        const s = byId.get(el.dataset.formatAvailabilityFor ?? '');
        if (!s || !Array.isArray(s.formatAvailability)) return;
        el.textContent = s.formatAvailability.map(f => f.format + ' : ' + (f.status === 'complet' ? 'Complet' : f.status === 'ouvert' ? 'Inscriptions ouvertes' : 'À vérifier')).join(' · ');
        el.hidden = !s.formatAvailability.length;
      });
      const count = (status: string): number => body.statuses.filter((s) => s.status === status).length;
      const values: Record<string, number> = { total: body.statuses.length, open: count('ouvert'), announced: count('annonce'), toConfirm: count('non_verifie') };
      // Tableau « État actuel » de la veille : un compteur par statut (data-kpi="status-<statut>").
      for (const s of new Set(body.statuses.map((x) => x.status))) values[`status-${s}`] = count(s);
      kpis.forEach((el) => { if (el.dataset.kpi?.startsWith('status-') && values[el.dataset.kpi] === undefined) values[el.dataset.kpi] = 0; });
      kpis.forEach((el) => { const v = values[el.dataset.kpi ?? '']; if (v !== undefined) el.textContent = String(v); });
    })
    .catch(() => { /* API indisponible */ });
}
