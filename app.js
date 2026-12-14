'use strict';
/* Kompte mobile : mêmes données que l'application PC, via Supabase.
   Les calculs (échéances, solde) reprennent exactement ceux de kompte.py. */

const SUPABASE_URL = 'https://fidtxsobgeadwjgvucho.supabase.co';
const SUPABASE_KEY = 'sb_publishable_SMR6vAvqlnPqPkxTJxBdiQ_P6KboZZE'; // clé publique (protégée par RLS)
const POLL_MS = 15000;
const PAGE = 1000;

const TABLES = {
  comptes: ['id', 'id,name'],
  savings_accounts: ['id', 'id,compte_id,name,opening_cents'],
  items: ['id', 'id,compte_id,title,kind,category,total_cents,first_date,installments,frequency,created_at,vers_compte_id'],
  fixed_groups: ['id', 'id,compte_id,title,category,kind,day_of_month,vers_compte_id'],
  notes: ['id', 'id,compte_id,title,body,item_id,group_id,created_at,updated_at'],
  fixed_versions: ['id', 'id,group_id,amount_cents,start_month,end_month,day_of_month'],
  fixed_overrides: ['group_id', 'group_id,month,amount_cents'],
  savings_transfers: ['item_id', 'item_id,account_id'],
  fixed_savings_transfers: ['group_id', 'group_id,account_id'],
};

const DEFAULT_COLORS = {
  Revenus: '#4ADE80', Logement: '#6478D8', Factures: '#EAB308', Alimentation: '#F97316',
  Transport: '#A855F7', 'Véhicule': '#94A3B8', Loisirs: '#22D3EE', Shopping: '#EC4899',
  Abonnements: '#818CF8', 'Santé': '#FB7185', Animaux: '#D4A373', Vacances: '#2DD4BF',
  Cadeaux: '#F472B6', 'Épargne': '#10B981', Divers: '#9CA3AF',
};
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août',
                'septembre', 'octobre', 'novembre', 'décembre'];

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const state = {
  all: null,        // tables + kv (réglages partagés), tous comptes confondus
  data: null,       // les mêmes, réduites au compte ouvert
  compte: null,     // numéro du compte ouvert (null : écran d'accueil)
  version: null,
  tab: 'menu',
  selected: todayIso().slice(0, 7),
  current: null,    // mois en cours à la dernière actualisation de l'écran
  query: '',
  cats: [],         // catégories choisies dans le filtre des transactions
  catsOpen: false,
  cardOnly: false,  // Opérations : seulement les achats de la carte à débit différé, par relevé
  opsFuture: false, // Opérations : montrer aussi les opérations à venir (par défaut : seulement celles déjà passées)
  opsAsc: false,    // Opérations : ordre des dates (false : plus récentes d'abord)
  loading: false,
  syncError: false,
  email: '',
  checked: false,  // données en ligne lues au moins une fois depuis l'ouverture
};

const $ = (sel) => document.querySelector(sel);

// ------------------------------------------------ préférences de ce téléphone
// Thème, page d'ouverture et petites aides : propres à chaque téléphone (rien en ligne).
function prefs() {
  try { return { theme: 'dark', start: 'menu', help: true, ...JSON.parse(localStorage.getItem('kompte-prefs') || '{}') }; }
  catch (e) { return { theme: 'dark', start: 'menu', help: true }; }
}
function setPref(key, value) {
  try { localStorage.setItem('kompte-prefs', JSON.stringify({ ...prefs(), [key]: value })); } catch (e) { /* navigation privée */ }
}
const THEME_BAR = { dark: '#0b0b0d', rose: '#ffe3f0', halloween: '#1a0f24', noel: '#0f3d2a', ocean: '#0a2540',
  tropical: '#e8fbef', cyber: '#07060f', chinois: '#2a0707', automne: '#1f140c' };

// ------------------------------------------------------------- calendrier du thème « Saison »
const dayKey = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** Dimanche de Pâques (calcul grégorien de Meeus/Jones/Butcher). */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
/** Nouvel An chinois (date du 1er jour, animal de l'année). Au-delà de 2037 : à compléter. */
const CNY = {
  2026: ['02-17', 'du Cheval'], 2027: ['02-06', 'de la Chèvre'], 2028: ['01-26', 'du Singe'], 2029: ['02-13', 'du Coq'],
  2030: ['02-03', 'du Chien'], 2031: ['01-23', 'du Cochon'], 2032: ['02-11', 'du Rat'], 2033: ['01-31', 'du Buffle'],
  2034: ['02-19', 'du Tigre'], 2035: ['02-08', 'du Lapin'], 2036: ['01-28', 'du Dragon'], 2037: ['02-15', 'du Serpent'],
};
function cnyDate(y) { const c = CNY[y]; return c ? new Date(y, +c[0].slice(0, 2) - 1, +c[0].slice(3)) : null; }
/** n-ième dimanche d'un mois (n = -1 : le dernier). */
function nthSunday(y, month, n) {
  if (n < 0) { const d = new Date(y, month + 1, 0); return plusDays(d, -d.getDay()); }
  const d = new Date(y, month, 1); return plusDays(d, (7 - d.getDay()) % 7 + 7 * (n - 1));
}
/** Période de l'année (couleurs + dessins). */
function seasonFor(now) {
  const y = now.getFullYear(), m = now.getMonth(), day = now.getDate(), d = new Date(y, m, day);
  const cny = cnyDate(y), e = easter(y);
  if (cny && d >= plusDays(cny, -1) && d <= plusDays(cny, 7)) return { palette: 'chinois', deco: 'chinois', label: `Nouvel An chinois 🏮` };
  if (d >= plusDays(e, -7) && d <= plusDays(e, 1)) return { palette: 'tropical', deco: 'paques', label: 'Pâques 🐣' };
  if (m === 0) return { palette: 'cyber', deco: 'cyber', label: 'Nouvel An néon ⚡' };
  if (m === 1) return { palette: 'rose', deco: 'valentin', label: 'Saint-Valentin 💘' };
  if (m >= 2 && m <= 4) return { palette: 'tropical', deco: 'printemps', label: 'Printemps 🌸' };
  if (m === 5) return { palette: 'tropical', deco: 'tropical', label: 'Tropical 🌴' };
  if (m === 6 || m === 7) return { palette: 'ocean', deco: 'ocean', label: 'Vacances à la mer 🌊' };
  if (m === 8) return day < 22 ? { palette: 'tropical', deco: 'tropical', label: 'Été indien 🌴' }
    : { palette: 'automne', deco: 'automne', label: 'Automne 🍂' };
  if (m === 9) return { palette: 'halloween', deco: 'halloween', label: 'Halloween 🎃' };
  return { palette: 'noel', deco: 'noel', label: 'Noël 🎄' };
}
/** Fêtes d'une journée (traditionnelles et civiles). sober = commémoration : ni blague ni pluie d'emojis. */
function fetesFor(d) {
  const y = d.getFullYear(), e = easter(y), k = dayKey(d), out = [];
  const add = (cond, f) => { if (cond) out.push(f); };
  const cny = cnyDate(y);
  add(cny && sameDay(d, cny), { emoji: '🧧', title: `Nouvel An chinois : année ${CNY[y] && CNY[y][1]}`, hello: 'Bonne année', rain: ['🧧', '🏮', '🧨'],
    jokes: ['Les enveloppes rouges, c’est pour recevoir de l’argent. Pas pour en dépenser 🧧'] });
  const fixed = {
    '01-01': { emoji: '🎆', title: 'Jour de l’An', hello: 'Bonne année', rain: ['🎉', '🥂', '✨'], jokes: ['Bonne année ! Que ton solde soit plus vert que ton sapin de l’an dernier 🎉'] },
    '01-06': { emoji: '👑', title: 'Épiphanie : la galette des rois', rain: ['👑', '🥧'], jokes: ['Si tu as la fève, c’est toi qui paies la prochaine galette 👑'] },
    '02-02': { emoji: '🥞', title: 'Chandeleur', rain: ['🥞'], jokes: ['Fais sauter ta crêpe une pièce à la main : ça porte bonheur… à ton épargne 🥞'] },
    '02-14': { emoji: '💘', title: 'Saint-Valentin', hello: 'Joyeuse Saint-Valentin', rain: ['💖', '🌹'], jokes: ['Le plus romantique aujourd’hui : un budget resto respecté 💘'] },
    '03-08': { emoji: '💜', title: 'Journée internationale des droits des femmes', sober: true },
    '03-17': { emoji: '☘️', title: 'Saint-Patrick', rain: ['☘️', '🍀'], jokes: ['Un trèfle à quatre feuilles ne remplace pas un budget 🍀'] },
    '04-01': { emoji: '🐟', title: 'Poisson d’avril', rain: ['🐟', '🐠'], jokes: ['Ton solde a doublé ! … Poisson d’avril 🐟'] },
    '05-01': { emoji: '💐', title: 'Fête du Travail : un brin de muguet', rain: ['💐'], jokes: ['Aujourd’hui, même ton porte-monnaie fait le pont.'] },
    '05-08': { emoji: '🕊️', title: 'Victoire du 8 mai 1945', sober: true },
    '06-21': { emoji: '🎶', title: 'Fête de la musique', rain: ['🎵', '🎶', '🎸'], jokes: ['Ce soir, la musique est gratuite. La bière, non 🎸'] },
    '07-14': { emoji: '🎆', title: 'Fête nationale', rain: ['🎆', '🎇'], jokes: ['Le feu d’artifice est gratuit, le pique-nique un peu moins 🎆'] },
    '08-15': { emoji: '☀️', title: 'Assomption', sober: true },
    '10-31': { emoji: '🎃', title: 'Halloween', rain: ['🍬', '🎃', '👻'], jokes: ['Ce soir, des enfants viennent réclamer des bonbons. Ta banque, elle, réclame toute l’année 👻'] },
    '11-01': { emoji: '🕯️', title: 'Toussaint', sober: true },
    '11-11': { emoji: '🕊️', title: 'Armistice du 11 novembre 1918', sober: true },
    '12-06': { emoji: '🍊', title: 'Saint-Nicolas', rain: ['🍊', '🍫'], jokes: ['Saint Nicolas apporte des oranges. Ton salaire, lui, arrive le 27 🍊'] },
    '12-24': { emoji: '🌟', title: 'Réveillon de Noël', rain: ['🎁', '⭐'], jokes: ['Ce soir, on ne regarde pas le solde. Demain non plus 🎁'] },
    '12-25': { emoji: '🎁', title: 'Noël', hello: 'Joyeux Noël', rain: ['🎁', '🎄', '⭐'], jokes: ['Joyeux Noël ! Le plus beau cadeau : zéro découvert 🎄'] },
    '12-31': { emoji: '🥂', title: 'Saint-Sylvestre', rain: ['🥂', '🎉', '✨'], jokes: ['Dernière dépense de l’année : choisis-la bien 🥂'] },
  };
  if (fixed[k]) out.push(fixed[k]);
  add(sameDay(d, plusDays(e, -47)), { emoji: '🎭', title: 'Mardi gras', rain: ['🎭', '🥳'], jokes: ['Les beignets, c’est aujourd’hui. Les économies, c’est demain 🎭'] });
  add(sameDay(d, e), { emoji: '🐣', title: 'Pâques', hello: 'Joyeuses Pâques', rain: ['🥚', '🍫', '🐣'], jokes: ['La chasse aux œufs est ouverte. La chasse aux promos aussi 🥚'] });
  add(sameDay(d, plusDays(e, 1)), { emoji: '🐰', title: 'Lundi de Pâques', rain: ['🥚', '🍫'], jokes: ['Il reste du chocolat ? Non ? Ton budget dit merci 🍫'] });
  add(sameDay(d, plusDays(e, 39)), { emoji: '☁️', title: 'Ascension', jokes: ['Pont de l’Ascension : ton budget week-end va-t-il décoller aussi ? ☁️'] });
  add(sameDay(d, plusDays(e, 49)), { emoji: '🕊️', title: 'Pentecôte', sober: true });
  add(sameDay(d, plusDays(e, 50)), { emoji: '🕊️', title: 'Lundi de Pentecôte', sober: true });
  add(sameDay(d, nthSunday(y, 2, 1)), { emoji: '👵', title: 'Fête des grands-mères', rain: ['💐', '🍰'], jokes: ['Un coup de fil à mamie, c’est gratuit et ça vaut de l’or 👵'] });
  let mothers = nthSunday(y, 4, -1); if (sameDay(mothers, plusDays(e, 49))) mothers = nthSunday(y, 5, 1);
  add(sameDay(d, mothers), { emoji: '💐', title: 'Fête des mères', rain: ['💐', '💖'], jokes: ['Le plus beau cadeau pour maman : lui dire que tu tiens ton budget 💐'] });
  add(sameDay(d, nthSunday(y, 5, 3)), { emoji: '👔', title: 'Fête des pères', rain: ['👔', '🛠️'], jokes: ['Papa a toujours dit : « l’argent ne pousse pas sur les arbres » 👔'] });
  return out;
}
/** Thème choisi : « Sombre » et « Rose & argent » sont fixes ; tout le reste (anciens thèmes compris) = Saison. */
function themeChoice() { const t = prefs().theme; return t === 'dark' || t === 'rose' ? t : 'season'; }
function look() {
  const t = themeChoice();
  if (t !== 'season') return { palette: t, deco: null, label: '', fetes: [] };
  const now = new Date();
  return { ...seasonFor(now), fetes: fetesFor(now), day: dayKey(now) };
}
function applyTheme() {
  const l = look();
  document.documentElement.dataset.theme = l.palette;
  try { localStorage.setItem('kompte-palette', l.palette); } catch (e) { /* navigation privée */ }
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = THEME_BAR[l.palette] || THEME_BAR.dark;
  const deco = $('#deco');
  if (deco) {
    deco.dataset.key = `${l.deco || ''}|${l.day || ''}`;
    const fete = l.fetes.find((f) => f.rain);
    deco.innerHTML = (DECO[l.deco] ? DECO[l.deco]() : '') + (fete ? emojiRain(fete.rain) : '');
  }
}
/** Pluie d'emojis du jour de fête. */
function emojiRain(list) {
  return Array.from({ length: 16 }, (_, i) => `<i class="erain" style="left:${(i * 41 + 3) % 100}%;animation-delay:-${(i * 1.3) % 10}s;`
    + `animation-duration:${8 + (i % 4) * 2}s;font-size:${16 + (i % 3) * 6}px">${list[i % list.length]}</i>`).join('');
}
// Le jour change pendant que l'appli reste ouverte : le décor suit.
setInterval(() => {
  const d = $('#deco'), l = look();
  if (d && (d.dataset.key || '') !== `${l.deco || ''}|${l.day || ''}`) { applyTheme(); if (state.all) render(); }
}, 60000);

// ------------------------------------------- thèmes de fête : petits dessins
// Dessins maison en SVG, posés par-dessus la page mais jamais cliquables (pointer-events: none).
const SVG = {
  pumpkin: `<svg viewBox="0 0 64 56"><path d="M30 10c0-5 3-8 7-9l2 3c-3 1-5 3-5 6z" fill="#4f7a2a"/>
    <ellipse cx="18" cy="32" rx="14" ry="20" fill="#e06a12"/><ellipse cx="46" cy="32" rx="14" ry="20" fill="#e06a12"/>
    <ellipse cx="32" cy="32" rx="15" ry="22" fill="#f7821b"/>
    <path d="M20 26l7-6 3 8zM44 26l-7-6-3 8z" fill="#3a1600"/>
    <path d="M17 38q15 12 30 0l-4 2-3-3-3 4-4-4-3 4-3-4-3 3z" fill="#3a1600"/></svg>`,
  bat: `<svg viewBox="0 0 80 36"><path d="M40 12c-3 0-4-4-4-6 2 1 3 2 4 2s2-1 4-2c0 2-1 6-4 6zM36 12C28 4 14 2 2 8c6 2 9 6 9 12 4-3 9-3 12 1 2-4 7-5 10-2 1-3 2-6 3-7zM44 12c8-8 22-10 34-4-6 2-9 6-9 12-4-3-9-3-12 1-2-4-7-5-10-2-1-3-2-6-3-7z" fill="#7a45a8"/>
    <circle cx="38.5" cy="9" r=".9" fill="#ffd23f"/><circle cx="41.5" cy="9" r=".9" fill="#ffd23f"/></svg>`,
  ghost: `<svg viewBox="0 0 50 62"><path d="M25 2C12 2 4 12 4 26v32l7-6 7 6 7-6 7 6 7-6 7 6V26C46 12 38 2 25 2z" fill="#f4f0ff"/>
    <ellipse cx="18" cy="24" rx="3.5" ry="5" fill="#2a1638"/><ellipse cx="32" cy="24" rx="3.5" ry="5" fill="#2a1638"/>
    <ellipse cx="25" cy="36" rx="4" ry="5" fill="#2a1638"/><circle cx="12" cy="31" r="3" fill="#ffb3c7" opacity=".6"/><circle cx="38" cy="31" r="3" fill="#ffb3c7" opacity=".6"/></svg>`,
  spider: `<svg viewBox="0 0 40 80"><line x1="20" y1="0" x2="20" y2="52" stroke="#b9a8d4" stroke-width="1"/>
    <g stroke="#1b0f26" stroke-width="2.4" fill="none" stroke-linecap="round"><path d="M14 58l-9-6-3 6M14 62l-11 0-2 6M14 66l-9 6 0 6M26 58l9-6 3 6M26 62l11 0 2 6M26 66l9 6 0 6"/></g>
    <ellipse cx="20" cy="62" rx="8" ry="9" fill="#1b0f26"/><circle cx="17" cy="60" r="2" fill="#fff"/><circle cx="23" cy="60" r="2" fill="#fff"/>
    <circle cx="17.4" cy="60.5" r="1" fill="#000"/><circle cx="23.4" cy="60.5" r="1" fill="#000"/></svg>`,
  tree: `<svg viewBox="0 0 60 80"><rect x="25" y="64" width="10" height="12" fill="#7a4a24"/>
    <path d="M30 6l-16 24h8l-14 18h9L4 66h52L43 48h9L38 30h8z" fill="#1f8a4c"/>
    <path d="M30 0l2.4 5 5.4.6-4 3.6 1.2 5.3L30 11.8l-5 2.7 1.2-5.3-4-3.6 5.4-.6z" fill="#ffd23f"/>
    <circle cx="24" cy="30" r="2.6" fill="#e23b3b"/><circle cx="36" cy="40" r="2.6" fill="#ffd23f"/><circle cx="20" cy="52" r="2.6" fill="#4fa3ff"/>
    <circle cx="40" cy="56" r="2.6" fill="#e23b3b"/><circle cx="30" cy="22" r="2.2" fill="#4fa3ff"/></svg>`,
  snowman: `<svg viewBox="0 0 56 80"><circle cx="28" cy="58" r="18" fill="#fff"/><circle cx="28" cy="30" r="13" fill="#fff"/>
    <rect x="17" y="12" width="22" height="4" fill="#222"/><rect x="20" y="0" width="16" height="13" fill="#222"/><rect x="20" y="9" width="16" height="3" fill="#e23b3b"/>
    <circle cx="23" cy="27" r="1.6" fill="#222"/><circle cx="33" cy="27" r="1.6" fill="#222"/><path d="M28 30l9 2-9 1z" fill="#f7821b"/>
    <path d="M22 35q6 4 12 0" stroke="#222" stroke-width="1.4" fill="none"/>
    <path d="M15 42h26l-3 5H18z" fill="#e23b3b"/><path d="M36 44l5 12-5-1z" fill="#e23b3b"/>
    <circle cx="28" cy="54" r="1.8" fill="#222"/><circle cx="28" cy="62" r="1.8" fill="#222"/></svg>`,
  gift: `<svg viewBox="0 0 50 50"><rect x="5" y="18" width="40" height="30" rx="3" fill="#e23b3b"/><rect x="2" y="12" width="46" height="9" rx="2" fill="#c42828"/>
    <rect x="21" y="12" width="8" height="36" fill="#ffd23f"/><path d="M25 12C18 2 8 4 12 10c2 3 9 2 13 2zM25 12c7-10 17-8 13-2-2 3-9 2-13 2z" fill="#ffd23f"/></svg>`,
  holly: `<svg viewBox="0 0 60 36"><path d="M30 18C22 6 10 4 2 8c4 2 4 6 2 9 5-1 7 2 7 6 4-3 8-2 10 1 1-3 4-5 9-6z" fill="#1f8a4c"/>
    <path d="M30 18c8-12 20-14 28-10-4 2-4 6-2 9-5-1-7 2-7 6-4-3-8-2-10 1-1-3-4-5-9-6z" fill="#27a35b"/>
    <circle cx="26" cy="20" r="4" fill="#e23b3b"/><circle cx="34" cy="20" r="4" fill="#e23b3b"/><circle cx="30" cy="25" r="4" fill="#c42828"/></svg>`,

  // Bleu océan
  fish: `<svg viewBox="0 0 60 34"><path d="M44 17l15-12v24z" fill="#ff8a1e"/><ellipse cx="26" cy="17" rx="22" ry="13" fill="#ff8a1e"/>
    <path d="M14 6q4 11 0 22M28 4q4 13 0 26" stroke="#fff" stroke-width="4" fill="none"/>
    <path d="M14 6q4 11 0 22M28 4q4 13 0 26" stroke="#1b1b1b" stroke-width="1" fill="none" opacity=".5"/>
    <circle cx="9" cy="14" r="2.6" fill="#fff"/><circle cx="8.6" cy="14" r="1.4" fill="#111"/></svg>`,
  bluefish: `<svg viewBox="0 0 60 34"><path d="M44 17l15-11v22z" fill="#ffd23f"/><ellipse cx="26" cy="17" rx="22" ry="12" fill="#2f6fe0"/>
    <path d="M10 17q14-9 30 0q-16 6-30 0z" fill="#16357a"/><circle cx="9" cy="14" r="2.4" fill="#fff"/><circle cx="8.6" cy="14" r="1.2" fill="#111"/></svg>`,
  jelly: `<svg viewBox="0 0 40 70"><path d="M4 22a16 16 0 0 1 32 0q-4 4-8 0-4 4-8 0-4 4-8 0-4 4-8 0z" fill="#ff8fd8" opacity=".85"/>
    <g stroke="#ffb8ea" stroke-width="2" fill="none" stroke-linecap="round" opacity=".8">
    <path d="M10 24q-4 10 0 20t0 20"/><path d="M17 25q4 10 0 20t0 18"/><path d="M24 25q-4 10 0 20t0 18"/><path d="M31 24q4 10 0 20t0 20"/></g>
    <circle cx="15" cy="14" r="1.6" fill="#5a1d4d"/><circle cx="25" cy="14" r="1.6" fill="#5a1d4d"/><path d="M17 18q3 2 6 0" stroke="#5a1d4d" fill="none"/></svg>`,
  turtle: `<svg viewBox="0 0 70 44"><ellipse cx="58" cy="22" rx="9" ry="7" fill="#7cc76b"/><circle cx="61" cy="20" r="1.5" fill="#123"/>
    <ellipse cx="20" cy="8" rx="9" ry="4" fill="#7cc76b" transform="rotate(-25 20 8)"/><ellipse cx="20" cy="36" rx="9" ry="4" fill="#7cc76b" transform="rotate(25 20 36)"/>
    <ellipse cx="44" cy="8" rx="7" ry="3.5" fill="#7cc76b" transform="rotate(30 44 8)"/><ellipse cx="44" cy="36" rx="7" ry="3.5" fill="#7cc76b" transform="rotate(-30 44 36)"/>
    <ellipse cx="32" cy="22" rx="20" ry="15" fill="#3f8a3a"/><path d="M32 9v26M14 22h36M22 12l20 20M42 12L22 32" stroke="#2c6328" stroke-width="2"/></svg>`,
  whale: `<svg viewBox="0 0 80 50"><path d="M30 4q-3-4-6 0M30 4q3-4 6 0M30 4v6" stroke="#9fe4ff" stroke-width="2" fill="none" stroke-linecap="round"/>
    <path d="M6 30q0-18 28-18 22 0 30 14l12-10-3 14 3 12-12-8Q56 46 32 46 6 46 6 30z" fill="#3b8ad9"/>
    <path d="M10 34q22 12 50-2-6 14-26 14Q14 46 10 34z" fill="#cfeaff"/><circle cx="20" cy="26" r="2.2" fill="#0b2440"/><path d="M14 32q4 3 9 1" stroke="#0b2440" fill="none"/></svg>`,
  octopus: `<svg viewBox="0 0 60 60"><g fill="#a35cff"><path d="M14 30q-10 10-6 22 4-2 6-10 2 10 8 14 2-8 2-16z"/><path d="M46 30q10 10 6 22-4-2-6-10-2 10-8 14-2-8-2-16z"/>
    <path d="M24 34q-2 14 4 22 4-10 2-22z"/><path d="M36 34q2 14-4 22-4-10-2-22z"/><circle cx="30" cy="22" r="18"/></g>
    <circle cx="23" cy="22" r="4" fill="#fff"/><circle cx="37" cy="22" r="4" fill="#fff"/><circle cx="24" cy="23" r="2" fill="#222"/><circle cx="38" cy="23" r="2" fill="#222"/>
    <path d="M25 31q5 4 10 0" stroke="#4b1f80" stroke-width="2" fill="none"/></svg>`,
  // Vert tropical
  parrot: `<svg viewBox="0 0 70 50"><path d="M30 22L6 40l8-2-6 8 14-8z" fill="#2f6fe0"/><path d="M34 24L16 46l14-8z" fill="#ffd23f"/>
    <ellipse cx="40" cy="24" rx="16" ry="11" fill="#e8322f"/><circle cx="54" cy="16" r="9" fill="#e8322f"/>
    <path d="M61 13q8 2 5 10-3-3-6-3z" fill="#f2c94c"/><circle cx="56" cy="13" r="3" fill="#fff"/><circle cx="56.5" cy="13" r="1.5" fill="#111"/>
    <path d="M36 18q10-14 22-8-8 4-14 14z" fill="#28a745"/></svg>`,
  toucan: `<svg viewBox="0 0 70 60"><path d="M20 44l-6 14 10-8z" fill="#1d1d1d"/><ellipse cx="24" cy="32" rx="14" ry="18" fill="#1d1d1d"/>
    <ellipse cx="28" cy="22" rx="8" ry="9" fill="#fff4c2"/><circle cx="30" cy="16" r="3" fill="#3fa9f5"/><circle cx="30" cy="16" r="1.4" fill="#111"/>
    <path d="M34 12q30-4 34 8-14 4-34 4z" fill="#ff8a1e"/><path d="M34 18q20 0 34 2-14 4-34 4z" fill="#e8322f"/><path d="M62 15q5 2 6 5" stroke="#111" fill="none"/>
    <path d="M22 50h10" stroke="#5aa02c" stroke-width="3"/></svg>`,
  monkey: `<svg viewBox="0 0 50 90"><path d="M25 0v30" stroke="#5a8f2b" stroke-width="3"/><path d="M25 2q6 6 0 12q-6 6 0 12" stroke="#7cc76b" stroke-width="1.5" fill="none"/>
    <path d="M25 30q-6 0-6 8" stroke="#8a5a32" stroke-width="5" fill="none" stroke-linecap="round"/>
    <circle cx="9" cy="48" r="6" fill="#8a5a32"/><circle cx="41" cy="48" r="6" fill="#8a5a32"/><circle cx="9" cy="48" r="3" fill="#e8c39e"/><circle cx="41" cy="48" r="3" fill="#e8c39e"/>
    <circle cx="25" cy="48" r="15" fill="#8a5a32"/><ellipse cx="25" cy="52" rx="10" ry="9" fill="#e8c39e"/><circle cx="20" cy="45" r="2.2" fill="#222"/><circle cx="30" cy="45" r="2.2" fill="#222"/>
    <path d="M20 55q5 4 10 0" stroke="#5a3a1e" stroke-width="1.8" fill="none"/><ellipse cx="25" cy="76" rx="10" ry="12" fill="#8a5a32"/>
    <path d="M33 82q12 2 8-10" stroke="#8a5a32" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
  butterfly: `<svg viewBox="0 0 40 30"><g class="wing"><path d="M20 15C12 0 0 2 4 12c-4 8 8 12 16 3z" fill="#ff5fa2"/><path d="M20 15C28 0 40 2 36 12c4 8-8 12-16 3z" fill="#ffb02e"/></g>
    <ellipse cx="20" cy="16" rx="1.6" ry="8" fill="#3a2a1a"/><path d="M19 8q-3-5-6-5M21 8q3-5 6-5" stroke="#3a2a1a" fill="none"/></svg>`,
  palm: `<svg viewBox="0 0 60 80"><path d="M30 78q-4-30 2-52" stroke="#9a6b3c" stroke-width="5" fill="none"/>
    <g fill="#1f9e57"><path d="M32 26Q14 10 2 22q14-4 30 4z"/><path d="M32 26Q48 8 58 20q-14-2-26 6z"/><path d="M32 26Q20 32 10 48q4-14 22-22z"/>
    <path d="M32 26Q46 32 52 46q-8-12-20-20z"/><path d="M32 26Q30 8 40 2q-8 10-8 24z"/></g>
    <circle cx="29" cy="29" r="3" fill="#7a4a24"/><circle cx="34" cy="30" r="3" fill="#7a4a24"/></svg>`,
  // Cyberpunk (néons, éclairs, hologrammes : dessins maison, aucun élément d'un jeu existant)
  bolt: `<svg viewBox="0 0 40 90"><path d="M24 0L8 40h12L6 90l28-54H20L32 0z" fill="#f5ff3b" stroke="#fff" stroke-width="1.5"/></svg>`,
  boltc: `<svg viewBox="0 0 40 90"><path d="M24 0L8 40h12L6 90l28-54H20L32 0z" fill="#00f0ff" stroke="#fff" stroke-width="1.5"/></svg>`,
  globe: `<svg viewBox="0 0 60 60"><g fill="none" stroke="#00f0ff" stroke-width="1.4"><circle cx="30" cy="30" r="24"/>
    <ellipse cx="30" cy="30" rx="10" ry="24"/><ellipse cx="30" cy="30" rx="18" ry="24"/><path d="M6 30h48M10 18h40M10 42h40"/></g>
    <path d="M14 56h32" stroke="#ff2bd6" stroke-width="2"/><path d="M18 56l12-6 12 6" fill="rgba(255,43,214,.25)" stroke="#ff2bd6"/></svg>`,
  holocat: `<svg viewBox="0 0 50 50"><g fill="none" stroke="#ff2bd6" stroke-width="1.6" stroke-linejoin="round">
    <path d="M10 22L12 6l9 9h8l9-9 2 16q2 16-15 18Q8 38 10 22z"/><path d="M18 24l3 2M29 26l3-2"/><path d="M23 30l2 2 2-2"/>
    <path d="M6 28h8M6 32h8M36 28h8M36 32h8"/></g><path d="M8 46h34" stroke="#00f0ff" stroke-width="2"/></svg>`,
  drone: `<svg viewBox="0 0 60 40"><path d="M6 8h18M36 8h18" stroke="#00f0ff" stroke-width="2"/><path d="M15 8v6M45 8v6" stroke="#9a96c4" stroke-width="2"/>
    <rect x="12" y="14" width="36" height="12" rx="6" fill="#1d1940" stroke="#ff2bd6" stroke-width="1.5"/><circle cx="30" cy="20" r="3.5" fill="#ff2bd6"/>
    <path d="M24 26l-6 12h24l-6-12" fill="rgba(0,240,255,.18)"/></svg>`,

  // Saint-Valentin et Pâques
  heart: `<svg viewBox="0 0 40 36"><path d="M20 34C4 22 0 14 4 7c4-7 13-6 16 1 3-7 12-8 16-1 4 7 0 15-16 27z" fill="#ff3d7f"/>
    <path d="M9 9q2-3 6-2" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".7"/></svg>`,
  letter: `<svg viewBox="0 0 60 42"><rect x="2" y="4" width="56" height="36" rx="4" fill="#fff" stroke="#f2c4dc" stroke-width="2"/>
    <path d="M4 6l26 20L56 6" stroke="#f2a6cb" stroke-width="2.4" fill="none"/>
    <path d="M30 34c-8-6-10-10-8-13 2-3 6-3 8 0 2-3 6-3 8 0 2 3 0 7-8 13z" fill="#e5428e"/></svg>`,
  egg: `<svg viewBox="0 0 40 50"><ellipse cx="20" cy="28" rx="17" ry="21" fill="#ffd1e6"/>
    <path d="M4 24q8-6 16 0t16 0" stroke="#9b7bff" stroke-width="4" fill="none"/><path d="M4 36q8 6 16 0t16 0" stroke="#4fc3f7" stroke-width="4" fill="none"/>
    <circle cx="12" cy="30" r="2" fill="#ffb02e"/><circle cx="20" cy="30" r="2" fill="#ffb02e"/><circle cx="28" cy="30" r="2" fill="#ffb02e"/></svg>`,
  egg2: `<svg viewBox="0 0 40 50"><ellipse cx="20" cy="28" rx="17" ry="21" fill="#c8f0d2"/>
    <path d="M5 22l5 5 5-5 5 5 5-5 5 5 5-5" stroke="#ff6b5a" stroke-width="3" fill="none"/><circle cx="14" cy="36" r="3" fill="#ffd23f"/><circle cx="27" cy="38" r="3" fill="#9b7bff"/></svg>`,
  chick: `<svg viewBox="0 0 50 50"><path d="M6 30l10-4-6 10z" fill="#ffd23f"/><circle cx="26" cy="30" r="16" fill="#ffe14d"/><circle cx="31" cy="18" r="10" fill="#ffe14d"/>
    <path d="M24 8q2-6 6-4-2 1-1 5" fill="#ffe14d"/><circle cx="34" cy="16" r="2" fill="#222"/><path d="M40 19l7 2-7 2z" fill="#ff8a1e"/>
    <path d="M14 46h28" stroke="#9fcf6b" stroke-width="3"/><path d="M14 32q8-6 14 2-8 4-14-2z" fill="#ffd23f"/>
    <path d="M10 44q10-12 30 0" stroke="#fff" stroke-width="3" fill="none"/><path d="M8 42l4-6 4 6 4-6 4 6 4-6 4 6 4-6 4 6" stroke="#fff" fill="#fff8e7" stroke-width="1"/></svg>`,
  bunny: `<svg viewBox="0 0 50 80"><ellipse cx="17" cy="20" rx="6" ry="18" fill="#f3f0f5"/><ellipse cx="33" cy="20" rx="6" ry="18" fill="#f3f0f5"/>
    <ellipse cx="17" cy="20" rx="3" ry="13" fill="#ffc4dd"/><ellipse cx="33" cy="20" rx="3" ry="13" fill="#ffc4dd"/>
    <circle cx="25" cy="50" r="18" fill="#f3f0f5"/><circle cx="19" cy="46" r="2.4" fill="#222"/><circle cx="31" cy="46" r="2.4" fill="#222"/>
    <ellipse cx="25" cy="53" rx="3" ry="2" fill="#ff8fb8"/><path d="M25 55v3M21 60q4 3 8 0" stroke="#444" stroke-width="1.4" fill="none"/>
    <circle cx="14" cy="54" r="3" fill="#ffc4dd" opacity=".6"/><circle cx="36" cy="54" r="3" fill="#ffc4dd" opacity=".6"/></svg>`,
  firework: `<svg viewBox="0 0 60 60"><g stroke-width="2.4" stroke-linecap="round">
    <path d="M30 30L30 4M30 30L30 56M30 30L4 30M30 30L56 30M30 30L12 12M30 30L48 48M30 30L48 12M30 30L12 48" stroke="#ff2bd6"/>
    <path d="M30 30L22 6M30 30L38 54M30 30L6 38M30 30L54 22" stroke="#00f0ff"/></g><circle cx="30" cy="30" r="3" fill="#f5ff3b"/></svg>`,

  // Printemps, automne, Nouvel An chinois
  petal: `<svg viewBox="0 0 20 14"><path d="M1 7C4 0 14-1 19 7 14 15 4 14 1 7z" fill="#ffc1dc"/><path d="M3 7h14" stroke="#ff9cc8" stroke-width=".8"/></svg>`,
  sprout: `<svg viewBox="0 0 30 20"><path d="M2 10C8 0 24 0 28 10 24 20 8 20 2 10z" fill="#7cc76b"/><path d="M2 10h26M10 10l5-5M16 10l5-4M10 10l5 5M16 10l5 4" stroke="#4f9a3f" stroke-width="1"/></svg>`,
  tulips: `<svg viewBox="0 0 60 60"><g stroke="#3f8a3a" stroke-width="2.4"><path d="M18 50V26M30 50V20M42 50V28"/></g>
    <path d="M18 34q-8-4-8-12 6 2 8 8M42 36q8-4 8-12-6 2-8 8" fill="#5bb04a"/>
    <path d="M12 16q0 12 6 12t6-12l-3 4-3-6-3 6z" fill="#ff5f8f"/><path d="M24 10q0 12 6 12t6-12l-3 4-3-6-3 6z" fill="#ffd23f"/>
    <path d="M36 18q0 12 6 12t6-12l-3 4-3-6-3 6z" fill="#b07cff"/><path d="M8 50h44l-4 8H12z" fill="#c86a3b"/></svg>`,
  bee: `<svg viewBox="0 0 40 30"><ellipse cx="14" cy="8" rx="7" ry="5" fill="#e9f6ff" opacity=".9"/><ellipse cx="24" cy="7" rx="7" ry="5" fill="#e9f6ff" opacity=".9"/>
    <ellipse cx="20" cy="18" rx="13" ry="9" fill="#ffd23f"/><path d="M14 10v16M21 9v18" stroke="#2b2b2b" stroke-width="3"/>
    <circle cx="31" cy="16" r="1.6" fill="#222"/><path d="M6 18l-4 1 4 1z" fill="#2b2b2b"/></svg>`,
  leaf: (c) => `<svg viewBox="0 0 30 30"><path d="M15 2l3 7 7-3-2 8 6 2-7 5 2 6-7-2-2 5-2-5-7 2 2-6-7-5 6-2-2-8 7 3z" fill="${c}"/>
    <path d="M15 8v20" stroke="rgba(0,0,0,.25)" stroke-width="1.2"/></svg>`,
  mushroom: `<svg viewBox="0 0 50 50"><path d="M18 26h14l2 20H16z" fill="#f4e6cc"/><path d="M4 28C4 10 46 10 46 28z" fill="#d6402c"/>
    <circle cx="16" cy="20" r="3" fill="#fff"/><circle cx="30" cy="16" r="3.5" fill="#fff"/><circle cx="38" cy="24" r="2.4" fill="#fff"/>
    <circle cx="21" cy="34" r="1.4" fill="#222"/><circle cx="29" cy="34" r="1.4" fill="#222"/><path d="M22 39q3 2 6 0" stroke="#222" fill="none"/></svg>`,
  hedgehog: `<svg viewBox="0 0 60 40"><path d="M6 30q0-24 30-24 20 0 22 16l-4 2 4 4-6 2 3 4H8z" fill="#7a5233"/>
    <path d="M12 12l4 6M20 8l3 7M30 6l1 7M40 8l-2 7M48 13l-4 5" stroke="#5a3a1e" stroke-width="2"/>
    <path d="M2 30q2-10 12-10 6 0 8 8z" fill="#e8c39e"/><circle cx="10" cy="24" r="1.6" fill="#222"/><circle cx="2.6" cy="28" r="1.8" fill="#222"/></svg>`,
  lantern: `<svg viewBox="0 0 40 70"><path d="M20 0v10" stroke="#ffcc33" stroke-width="1.5"/><rect x="12" y="10" width="16" height="5" rx="1" fill="#ffcc33"/>
    <ellipse cx="20" cy="32" rx="16" ry="18" fill="#e3242b"/><path d="M20 14v36M11 16q-6 16 0 32M29 16q6 16 0 32" stroke="#a5121a" stroke-width="1.4" fill="none"/>
    <rect x="12" y="49" width="16" height="5" rx="1" fill="#ffcc33"/><path d="M16 54v12M20 54v14M24 54v12" stroke="#ffcc33" stroke-width="1.5"/></svg>`,
  envelope: `<svg viewBox="0 0 40 54"><rect x="2" y="2" width="36" height="50" rx="3" fill="#e3242b"/><path d="M2 14l18 10 18-10" stroke="#a5121a" stroke-width="1.6" fill="none"/>
    <circle cx="20" cy="34" r="8" fill="#ffcc33"/><path d="M16 34h8M20 30v8" stroke="#a5121a" stroke-width="1.6"/></svg>`,
  dragon: `<svg viewBox="0 0 60 60"><path d="M4 34q6-22 30-22 18 0 24 14l-8 2 6 6-10 2 2 8-14-4q-14 6-24 2z" fill="#e3242b"/>
    <path d="M30 12l4-10 4 10M40 14l6-8 1 10" fill="#ffcc33"/><circle cx="38" cy="24" r="4" fill="#fff"/><circle cx="39" cy="24" r="2" fill="#222"/>
    <path d="M8 30q-6-2-6-8M10 36q-8 2-10 8" stroke="#ffcc33" stroke-width="2" fill="none" stroke-linecap="round"/>
    <path d="M14 40q10 4 20 0" stroke="#fff" stroke-width="2" fill="none"/><path d="M16 22q6-4 12 0" stroke="#ffcc33" stroke-width="2" fill="none"/></svg>`,
};
const DECO = {
  halloween: () => `
    ${[8, 26, 47, 71, 88].map((x, i) => `<i class="drop" style="left:${x}%;animation-delay:-${i * 1.3}s;animation-duration:${4 + i % 3}s"></i>`).join('')}
    <span class="d-spider">${SVG.spider}</span>
    <span class="d-bat b1">${SVG.bat}</span><span class="d-bat b2">${SVG.bat}</span><span class="d-bat b3">${SVG.bat}</span>
    <span class="d-ghost">${SVG.ghost}</span>`,
  noel: () => `
    ${Array.from({ length: 30 }, (_, i) => `<i class="flake" style="left:${(i * 37) % 100}%;animation-delay:-${(i * 1.7) % 12}s;`
      + `animation-duration:${9 + (i % 5) * 2}s;font-size:${10 + (i % 4) * 4}px">❄</i>`).join('')}
    <span class="d-holly">${SVG.holly}</span>
    <span class="d-snowman">${SVG.snowman}</span>`,
  ocean: () => `
    ${Array.from({ length: 14 }, (_, i) => `<i class="bubble" style="left:${(i * 29 + 5) % 100}%;animation-delay:-${(i * 1.9) % 11}s;`
      + `animation-duration:${8 + (i % 4) * 2}s;width:${5 + (i % 3) * 4}px;height:${5 + (i % 3) * 4}px"></i>`).join('')}
    <span class="d-swim f1">${SVG.fish}</span><span class="d-swim f2 back">${SVG.bluefish}</span>
    <span class="d-swim f3">${SVG.turtle}</span>
    <span class="d-jelly">${SVG.jelly}</span>`,
  tropical: () => `
    <span class="d-monkey">${SVG.monkey}</span>
    <span class="d-flyby p1">${SVG.parrot}</span>
    <span class="d-butterfly b1">${SVG.butterfly}</span><span class="d-butterfly b2">${SVG.butterfly}</span><span class="d-butterfly b3">${SVG.butterfly}</span>`,
  cyber: () => `
    <i class="scan"></i>
    <span class="d-bolt z1">${SVG.bolt}</span><span class="d-bolt z2">${SVG.boltc}</span><span class="d-bolt z3">${SVG.bolt}</span>
    <span class="d-drone">${SVG.drone}</span>
    <span class="d-fw w1">${SVG.firework}</span><span class="d-fw w2">${SVG.firework}</span><span class="d-fw w3">${SVG.firework}</span>`,
  valentin: () => `
    ${Array.from({ length: 12 }, (_, i) => `<span class="d-heart" style="left:${(i * 31 + 7) % 100}%;animation-delay:-${(i * 2.1) % 13}s;`
      + `animation-duration:${10 + (i % 4) * 2}s;width:${12 + (i % 3) * 7}px">${SVG.heart}</span>`).join('')}`,
  paques: () => `
    <span class="d-bunny">${SVG.bunny}</span>
    <span class="d-butterfly b1">${SVG.butterfly}</span><span class="d-butterfly b2">${SVG.butterfly}</span>
    <span class="d-hop">${SVG.chick}</span>`,
  printemps: () => `
    ${Array.from({ length: 16 }, (_, i) => `<span class="fall" style="left:${(i * 37 + 4) % 100}%;animation-delay:-${(i * 1.6) % 14}s;`
      + `animation-duration:${10 + (i % 4) * 3}s;width:${i % 3 ? 14 : 20}px">${i % 3 ? SVG.petal : SVG.sprout}</span>`).join('')}
    <span class="d-butterfly b1">${SVG.butterfly}</span><span class="d-butterfly b3">${SVG.butterfly}</span>`,
  automne: () => `
    ${Array.from({ length: 16 }, (_, i) => `<span class="fall" style="left:${(i * 37 + 4) % 100}%;animation-delay:-${(i * 1.6) % 14}s;`
      + `animation-duration:${10 + (i % 4) * 3}s;width:${16 + (i % 3) * 6}px">${SVG.leaf(['#ff8c2e', '#d6402c', '#ffc23d', '#a8552a'][i % 4])}</span>`).join('')}
    <span class="d-jelly hog">${SVG.hedgehog}</span>`,
  chinois: () => `
    <span class="d-lantern l1">${SVG.lantern}</span><span class="d-lantern l2">${SVG.lantern}</span>
    <span class="d-dragon">${SVG.dragon}</span>
    <span class="d-fw w1">${SVG.firework}</span><span class="d-fw w2">${SVG.firework}</span>`,
};
/** Petite scène dessinée à droite du « Bonjour » de l'accueil (dans la page : ne cache jamais rien). */
const SCENE = {
  halloween: () => `<span class="scene"><span class="s-big wobble">${SVG.pumpkin}</span><span class="s-small float">${SVG.ghost}</span></span>`,
  noel: () => `<span class="scene"><span class="s-big">${SVG.tree}</span><span class="s-small wobble">${SVG.gift}</span></span>`,
  ocean: () => `<span class="scene"><span class="s-big float">${SVG.whale}</span><span class="s-small wobble">${SVG.octopus}</span></span>`,
  tropical: () => `<span class="scene"><span class="s-big">${SVG.palm}</span><span class="s-small wobble">${SVG.toucan}</span></span>`,
  cyber: () => `<span class="scene"><span class="s-big holo spin">${SVG.globe}</span><span class="s-small holo">${SVG.holocat}</span></span>`,
  valentin: () => `<span class="scene"><span class="s-big wobble">${SVG.letter}</span><span class="s-small beat">${SVG.heart}</span></span>`,
  paques: () => `<span class="scene"><span class="s-small wobble">${SVG.egg}</span><span class="s-big">${SVG.chick}</span><span class="s-small float">${SVG.egg2}</span></span>`,
  printemps: () => `<span class="scene"><span class="s-big">${SVG.tulips}</span><span class="s-small float">${SVG.bee}</span></span>`,
  automne: () => `<span class="scene"><span class="s-big wobble">${SVG.mushroom}</span><span class="s-small">${SVG.hedgehog}</span></span>`,
  chinois: () => `<span class="scene"><span class="s-big wobble">${SVG.lantern}</span><span class="s-small float">${SVG.envelope}</span></span>`,
};
/** Petites blagues de l'accueil, selon le thème (une au hasard à chaque affichage). */
const JOKES = {
  halloween: [
    'Ton relevé de compte fait plus peur qu’un fantôme 👻',
    'Les citrouilles ont un budget. Pourquoi pas toi ? 🎃',
    'Attention : certaines dépenses reviennent d’entre les morts (les abonnements).',
    'Une chauve-souris a vu tes achats en ligne. Elle ne dira rien. 🦇',
    'Bonbon ou facture ? Malheureusement, c’est facture.',
    'Ce mois-ci, le seul truc hanté, c’est ta carte bancaire.',
  ],
  noel: [
    'Le Père Noël a vu ton compte. Il hésite pour le cadeau 🎅',
    'Rappel : les lutins ne remboursent pas les découverts.',
    'Vin chaud : 4 €. Ta tête en voyant le solde : gratuit.',
    'Cette année, offre-toi le plus beau cadeau : un budget respecté 🎁',
    'Le bonhomme de neige fond, ton épargne ne devrait pas ⛄',
    'Ho ho ho… oh non, les cadeaux sont débités.',
  ],
  cyber: [
    'Bonne résolution n°1 : regarder son solde AVANT de payer ⚡',
    'Nouvelle année, nouveau budget… même carte bancaire.',
    'Mise à jour du système : épargne passée en mode turbo 🤖',
    'Les soldes de janvier ne sont pas une raison. Enfin presque.',
  ],
  valentin: [
    'L’amour n’a pas de prix. Le resto du 14, si 💘',
    'Cupidon vise le cœur, ta banque vise le découvert.',
    'Un bon couple, c’est comme un bon budget : on fait les comptes à deux.',
    'Roses : 40 €. Son sourire : inestimable. Ton solde : à vérifier.',
  ],
  paques: [
    'Ne mets pas tous tes œufs dans le même panier… ni tout ton salaire dans le chocolat 🍫',
    'Les cloches passent, les prélèvements aussi 🔔',
    'La chasse aux œufs est plus facile que la chasse aux économies 🐣',
    'Le lapin de Pâques ne rembourse pas les chocolats.',
  ],
  tropical: [
    'Cocktail en terrasse : 12 €. Le regard du toucan : désapprobateur 🦜',
    'Même le singe garde une banane de côté. Et toi ? 🐒',
    'Ton budget bronze tranquille. Ne le laisse pas cramer ☀️',
  ],
  ocean: [
    'Ton budget vacances nage encore… pour l’instant 🐠',
    'La mer est salée, l’addition du resto de plage aussi.',
    'Garde la tête hors de l’eau : vérifie ton solde avant la glace à 6 € 🍦',
  ],
  printemps: [
    'Le printemps arrive : fais le ménage… dans tes abonnements aussi 🌸',
    'Les fleurs poussent, ton épargne aussi (on y croit) 🌷',
    'Une abeille butine sans rien dépenser. Inspire-toi 🐝',
  ],
  automne: [
    'Les feuilles tombent, pas ton budget 🍂',
    'Le hérisson fait des réserves pour l’hiver. Et toi ? 🦔',
    'Rentrée : les fournitures sont parties, les feuilles aussi 🍁',
  ],
  chinois: [
    'Nouvel An chinois : nouvelle année, deuxième chance pour les bonnes résolutions 🧧',
    'Le dragon garde son trésor. Garde le tien 🐉',
    'Les lanternes montent au ciel, pas tes dépenses 🏮',
  ],
};
function themeHello(theme, evening) {
  if (theme === 'halloween') return evening ? 'Bouhsoir' : 'Bouhjour';
  if (theme === 'noel') return 'Ho ho ho';
  if (theme === 'valentin') return evening ? 'Bonsoir mon cœur' : 'Bonjour mon cœur';
  if (theme === 'cyber' && new Date().getMonth() === 0) return 'Bonne année';
  if (theme === 'ocean') return 'Ahoy';
  if (theme === 'tropical') return 'Aloha';
  if (theme === 'chinois') return 'Xīn nián kuài lè';
  return evening ? 'Bonsoir' : 'Bonjour';
}

/** Pages : nom affiché et petite aide en haut (masquable dans Réglages). */
const PAGES = {
  menu: { label: 'Accueil' },
  dashboard: { label: 'Mon mois', help: 'Ton mois en un coup d’œil. Touche une case pour voir le détail, ‹ › pour changer de mois.' },
  transactions: { label: 'Opérations', help: 'Les dépenses et rentrées déjà passées du mois (📅 À venir pour voir les suivantes). Touche une ligne pour la modifier ; cherche un mot, filtre par catégorie ou change l’ordre des dates.' },
  fixed: { label: 'Montants fixes', help: 'Ce qui revient chaque mois (salaire, loyer, abonnements…). Touche une ligne pour la modifier, changer un seul mois ou l’arrêter.' },
  savings: { label: 'Épargne', help: 'Tes comptes d’épargne. « + Verser » ou « − Retirer » pour bouger de l’argent ; les poches le répartissent par projet.' },
  cash: { label: 'Suivi des espèces', help: 'Un retrait = une dépense « Retrait » (comptée dans ton mois). Ce que tu paies en liquide = catégorie « En espèce » : hors solde, ça baisse seulement ton porte-monnaie.' },
  check: { label: 'Vérifier', help: 'Recopie le solde de ta banque (et l’en-cours de la carte) pour savoir où en sera le compte à la fin du mois. Ou importe les relevés (compte et carte, OFX, CSV ou QIF) : Kompte montre ce qui manque ; une opération pas encore passée à la banque se classe « ⏳ Pas encore prélevé ». S’il reste un écart : « J’ai trouvé l’erreur » pour la corriger, ou « Pas trouvé : ajuster » (ajustement + note pour la prochaine fois). « 😄 Résumé de la semaine » prépare un message drôle à partager.' },
  account: { label: 'Réglages', help: 'Les choix « Sur ce téléphone » ne changent que ce téléphone ; les autres sont partagés avec le PC.' },
};
const view = $('#view');

// ------------------------------------------------------------------ outils
function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pad(n) { return String(n).padStart(2, '0'); }
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function monthShift(iso, offset) {
  const y = +iso.slice(0, 4), mo = +iso.slice(5, 7), d = +iso.slice(8, 10);
  const total = y * 12 + mo - 1 + offset;
  const ny = Math.floor(total / 12), nm = total - ny * 12 + 1;
  return `${String(ny).padStart(4, '0')}-${pad(nm)}-${pad(Math.min(d, daysInMonth(ny, nm)))}`;
}
function nextMonth(ym) { return monthShift(ym + '-01', 1).slice(0, 7); }
function dueInMonth(ym, day) {
  const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  return `${ym}-${pad(Math.min(day, daysInMonth(y, m)))}`;
}
function frDate(iso) { return `${iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`; }
function monthLabel(ym) { const m = MONTHS[+ym.slice(5, 7) - 1]; return m[0].toUpperCase() + m.slice(1) + ' ' + ym.slice(0, 4); }
function euro(c) {
  const a = Math.abs(c);
  const whole = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${c < 0 ? '-' : ''}${whole},${pad(a % 100)} €`;
}
function amountText(c) { return `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)},${pad(Math.abs(c) % 100)}`; }
function utcStamp() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

/** Identifiant unique côté téléphone (le PC utilise les mêmes). */
let lastId = 0;
function newId() {
  lastId = Math.max(lastId + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000));
  return lastId;
}

/** Même règle que parse_amount() du PC : 1234,56 · 1 234,56 · 1.234,56 · 12 €. Renvoie des centimes. */
function parseAmount(value) {
  let text = String(value).trim();
  for (const junk of ['€', ' ', ' ', ' ', "'", '’']) text = text.split(junk).join('');
  if (!/^[+-]?[0-9.,]*[0-9][0-9.,]*$/.test(text)) throw new Error('Montant invalide.');
  let sign = '';
  if ('+-'.includes(text[0])) { sign = text[0]; text = text.slice(1); }
  const count = (c) => text.split(c).length - 1;
  let sep;
  if (text.includes(',') && text.includes('.')) {
    sep = text.lastIndexOf(',') > text.lastIndexOf('.') ? ',' : '.';
    text = text.split(sep === ',' ? '.' : ',').join('');
  } else if (count(',') > 1) { text = text.split(',').join(''); sep = null; }
  else if (count('.') > 1) { text = text.split('.').join(''); sep = null; }
  else if (/^\d{1,3}\.\d{3}$/.test(text)) { text = text.replace('.', ''); sep = null; } // « 1.500 » = mille cinq cents
  else sep = text.includes(',') ? ',' : text.includes('.') ? '.' : null;
  let whole = text, decimals = '';
  if (sep) {
    const i = text.indexOf(sep);
    whole = text.slice(0, i); decimals = text.slice(i + 1);
    if (decimals.includes(sep) || !/^\d+$/.test(decimals) || (whole && !/^\d+$/.test(whole))) throw new Error('Montant invalide.');
    if (decimals.length > 2) throw new Error('Maximum 2 chiffres après la virgule.');
  }
  whole = whole || '0';
  if (!/^\d+$/.test(whole) || whole.replace(/^0+/, '').length > 8) throw new Error('Montant invalide.');
  const cents = parseInt(whole, 10) * 100 + (decimals ? parseInt(decimals.padEnd(2, '0'), 10) : 0);
  if (cents >= 100000000 * 100) throw new Error('Montant invalide.');
  return sign === '-' ? -cents : cents;
}
function positiveCents(value) {
  let c;
  try { c = parseAmount(value); } catch (e) {
    if (e.message.includes('virgule')) throw e;
    throw new Error('Saisis un montant positif valide.');
  }
  if (c <= 0) throw new Error('Saisis un montant positif valide.');
  return c;
}

// --------------------------------------------------------------- catégories
function categories() {
  const saved = state.data && state.data.kv.categories;
  const list = [];
  if (saved && Array.isArray(saved.categories)) {
    const hasFlag = saved.categories.some((c) => c && typeof c === 'object' && 'savings' in c);
    for (const c of saved.categories) {
      const name = String(c.name || '').trim();
      if (!name || list.some((x) => x.name === name) || !/^#[0-9a-fA-F]{6}$/.test(String(c.color))) continue;
      const savings = hasFlag ? !!c.savings : name === 'Épargne';
      list.push({ name, color: c.color, icon: c.icon || 'Divers', savings, cushion: !savings && !!c.cushion,
                  subs: cleanSubs(c.subs) || DEFAULT_SUBS[name] || [] });
    }
  }
  if (list.length) return list;
  return Object.entries(DEFAULT_COLORS).map(([name, color]) => ({ name, color, icon: name, savings: name === 'Épargne',
                                                                  cushion: false, subs: DEFAULT_SUBS[name] || [] }));
}
function category(name) {
  return categories().find((c) => c.name === name) || { name, color: '#9CA3AF', icon: 'Divers', savings: false, cushion: false, subs: [] };
}
function iconSlug(icon) { return icon.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function catIcon(name) {
  const c = category(name);
  return `<span class="cat" style="--c:${c.color};--i:url('icons/cat/${iconSlug(c.icon)}.png')"></span>`;
}
// ------------------------------------------- carte à débit différé (= kompte.py)
// Un achat carte peut être prélevé jusqu'à ~2 mois après sa date.
const DEFERRED_LOOKBACK = 70;
let cardCache = { raw: undefined, map: {} };
/** {compte: {enabled, cutoff, debit, items: Set}} lu dans le réglage partagé « card ». */
function cardSettings() {
  const raw = state.all && state.all.kv.card;
  if (raw === cardCache.raw) return cardCache.map;
  const map = {};
  if (raw && typeof raw === 'object') {
    for (const [compte, c] of Object.entries(raw)) {
      if (!c || typeof c !== 'object') continue;
      const cutoff = Number(c.cutoff), debit = Number(c.debit);
      if (!Number.isInteger(cutoff) || !Number.isInteger(debit) || cutoff < 1 || cutoff > 28 || debit < 1 || debit > 31) continue;
      map[compte] = { enabled: c.enabled !== false, cutoff, debit,
                      items: new Set((Array.isArray(c.items) ? c.items : []).map(Number)),
                      groups: cardGroups(c.groups) };
    }
  }
  cardCache = { raw, map };
  return map;
}
/** Montants fixes payés par la carte : {numéro: mois (AAAA-MM, mois civil de l'échéance) à partir duquel} (= card_groups du PC). */
function cardGroups(raw) {
  const map = new Map();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, since] of Object.entries(raw)) if (/^\d{4}-\d{2}$/.test(since) && Number(id)) map.set(Number(id), since);
  }
  return map;
}
/** Réglage de la carte du compte, ou null s'il n'a pas de carte à débit différé. */
function cardConf(compteId) {
  const c = cardSettings()[compteId];
  return c && c.enabled ? c : null;
}
/** Vrai pour une dépense payée avec la carte à débit différé de son compte. */
function isCard(row) {
  // Achat, ou remboursement reçu sur la carte (revenu) : les deux passent au prochain prélèvement de la carte.
  if (row.kind !== 'Dépense' && row.kind !== 'Revenu') return false;
  const c = cardConf(row.compte_id);
  if (!c) return false;
  // Montant fixe payé par la carte (abonnement…) : id négatif = -numéro du montant fixe (= is_card du PC).
  if (row.id < 0) {
    const since = c.groups.get(-row.id); // seulement les échéances à partir du mois où il est passé sur la carte
    return !!since && (row.month || '') >= since && !row.received && row.vers_compte_id == null;
  }
  return c.items.has(row.id);
}
/** Dernier jour du relevé carte qui contient cette date (le jour d'arrêté). */
function cardCycleEnd(c, due) {
  const end = dueInMonth(due.slice(0, 7), c.cutoff);
  return due <= end ? end : dueInMonth(nextMonth(due.slice(0, 7)), c.cutoff);
}
/** Premier jour de prélèvement après l'arrêté du relevé. */
function cardDebit(c, due) {
  const end = cardCycleEnd(c, due);
  const debit = dueInMonth(end.slice(0, 7), c.debit);
  return debit > end ? debit : dueInMonth(nextMonth(end.slice(0, 7)), c.debit);
}
function deferredActive() {
  return Object.values(cardSettings()).some((c) => c.enabled && (c.items.size || c.groups.size));
}

/** Date où l'opération touche le solde : son échéance, ou pour un achat carte la date de prélèvement de son relevé. */
function debitDate(row, due) {
  return isCard(row) ? cardDebit(cardConf(row.compte_id), due) : due;
}

/** Échéances qui touchent le solde sur [start, end). */
function balanceEvents(start, end) {
  if (start >= end) return [];
  const first = deferredActive() ? addDays(start, -DEFERRED_LOOKBACK) : start;
  return occurrences(first, end).filter((e) => {
    const debit = debitDate(e.row, e.due);
    return start <= debit && debit < end;
  });
}

/** Opérations déjà passées mais pas encore prélevées : [[date du prélèvement, somme signée]]. */
function pendingByDate() {
  if (!deferredActive()) return [];
  const tomorrow = addDays(todayIso(), 1);
  const totals = {};
  for (const e of occurrences(addDays(todayIso(), -DEFERRED_LOOKBACK), tomorrow)) {
    const debit = debitDate(e.row, e.due);
    if (debit >= tomorrow) totals[debit] = (totals[debit] || 0) + signed(e);
  }
  return Object.entries(totals).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
function pendingDebits() { return pendingByDate().reduce((sum, [, v]) => sum + v, 0); }

/** Mois (AAAA-MM) où compte une opération : celui de sa date ; pour un achat carte à débit différé, le mois qui porte
    le nom du mois de son prélèvement (prélevé le 30 novembre → Novembre, même si la période finit le 26) (= month_of du PC). */
function monthOf(row, due) {
  return isCard(row) ? debitDate(row, due).slice(0, 7) : periodOf(due);
}
/** Opérations d'un mois (= Store.month_events du PC). */
function monthEvents(ym) {
  const [start, end] = monthPeriod(ym);
  if (!deferredActive()) return occurrences(start, end);
  const calStart = `${ym}-01`, calEnd = `${nextMonth(ym)}-01`;
  const from = addDays(start < calStart ? start : calStart, -DEFERRED_LOOKBACK);
  return occurrences(from, end > calEnd ? end : calEnd).filter((e) => monthOf(e.row, e.due) === ym);
}
/** Opérations du mois en cours (ou d'avant) pas encore passées sur le compte : dépenses prévues, prélèvement carte du mois
    (même s'il tombe après la fin de la période). Pas les achats carte qui comptent pour le mois suivant (= still_to_come). */
function stillToCome() {
  const ym = currentMonth();
  const tomorrow = addDays(todayIso(), 1);
  const from = deferredActive() ? addDays(todayIso(), -DEFERRED_LOOKBACK) : tomorrow;
  return occurrences(from, monthPeriod(ym)[1])
    .filter((e) => debitDate(e.row, e.due) >= tomorrow && monthOf(e.row, e.due) <= ym);
}
/** Revenus du mois en cours pas encore reçus : pas comptés dans le disponible, affichés à part ({total, events}). */
function stillToReceive() {
  const today = todayIso(); // un remboursement déjà reçu sur la carte compte déjà dans le disponible
  const events = stillToCome().filter((e) => e.row.kind === 'Revenu' && !(isCard(e.row) && e.due <= today))
    .sort((a, b) => (a.due < b.due ? -1 : 1));
  return { total: events.reduce((t, e) => t + e.amount, 0), events };
}
/** Ligne sous le disponible : « + 600,67 € à recevoir (Loyer, le 1er décembre) : pas compté, attend d'être reçu ». */
function toReceiveLine() {
  const { total, events } = stillToReceive();
  if (!total) return '';
  const what = events.length === 1 ? `${esc(events[0].row.title)}, le ${frDate(events[0].due)}` : `${events.length} revenus, dès le ${frDate(events[0].due)}`;
  return `<em class="to-receive">+ ${euro(total)} à recevoir (${what}) : pas compté, attend d’être reçu</em>`;
}
/** Argent réellement disponible jusqu'à la fin de la période en cours : solde − dépenses du mois pas encore passées
    (prélèvement carte du mois compris) (= available_money du PC). */
function rawAvailable(balance) {
  let planned = 0;
  const today = todayIso();
  for (const e of stillToCome()) {
    if (e.row.kind === 'Dépense') planned += e.amount;
    else if (isCard(e.row) && e.due <= today) planned -= e.amount; // remboursement déjà reçu sur la carte : sûr
  }
  return [balance - planned, addDays(monthPeriod(currentMonth())[1], -1)];
}
/** Disponible moins le coussin, qui ne le fait jamais passer sous zéro (voir cushionKept). */
function availableMoney(balance) {
  const [raw, until] = rawAvailable(balance);
  const free = raw - cushionKept(raw);
  return [free - roundupKept(free), until];
}
/** Coussin réellement de côté : jamais plus que ce qui reste vraiment (s'il manque de l'argent, le coussin a servi). */
function cushionKept(raw) { return Math.min(reserveTotal(), Math.max(0, raw)); }
/** Coussin du compte ouvert, ajusté au vrai reste ; null si aucune catégorie coussin n'a de budget. */
function cushionNow() {
  if (!reserveRows().length) return null;
  const balance = getBalance();
  return balance === null ? reserveTotal() : cushionKept(rawAvailable(balance)[0]);
}
function cushionMessage(cents) {
  return cents < 2000 ? 'Il est pas trop confort là' : cents < 5000 ? 'Tu vas dormir tranquillement'
    : cents < 10000 ? 'À l’aise Blaise' : 'T’as mis des liasses dedans ?!';
}

// ------------------------------------------ arrondi à l'euro supérieur (= kompte.py, clé « roundup »)
// Chaque paiement d'une dépense ponctuelle est arrondi à l'euro supérieur (9,80 € → 0,20 €) ; la différence va dans
// la poche « C'est l'arrondi que voilà ! », retirée du disponible jusqu'au virement vers un compte épargne.
const ROUNDUP_NAME = 'C\'est l\'arrondi que voilà !';
const ROUNDUP_REMIND_DAYS = 3; // virement proposé les 3 derniers jours de la période
const intOrNull = (v) => (v === null || v === undefined || typeof v === 'boolean' || !Number.isInteger(Number(v)) || v === '' ? null : Number(v));
/** {compte: {enabled, since, account, pocket, transfers}} nettoyé (= read_roundup). */
function roundupSettings() {
  const raw = state.all && state.all.kv.roundup;
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [compte, c] of Object.entries(raw)) {
    if (!c || typeof c !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.since || ''))) continue;
    out[compte] = { enabled: c.enabled !== false, since: c.since, account: intOrNull(c.account), pocket: intOrNull(c.pocket),
                    virtual: c.virtual === true,
                    transfers: (Array.isArray(c.transfers) ? c.transfers : []).map(intOrNull).filter((t) => t !== null) };
  }
  return out;
}
function roundupConf(compteId = state.compte) {
  const c = roundupSettings()[compteId];
  return c && c.enabled ? c : null;
}
async function saveRoundup(compteId, conf) {
  const raw = state.all.kv.roundup && typeof state.all.kv.roundup === 'object' ? state.all.kv.roundup : {};
  const value = { ...raw, [compteId]: conf };
  state.all.kv.roundup = value;
  await check(sb.from('kv_settings').upsert({ key: 'roundup', value }, { onConflict: 'user_id,key' }));
}
/** Ce qu'il manque pour arriver à l'euro supérieur : 980 → 20, 1000 → 0. */
function roundupCents(amount) { return ((-amount % 100) + 100) % 100; }
/** Paiement arrondi : dépense ponctuelle du compte, hors épargne, virements entre comptes et virements d'arrondi. */
function isRoundupPayment(row, compteId, transfers) {
  return row.id > 0 && row.kind === 'Dépense' && row.frequency === 'Unique' && row.compte_id === compteId
    && (row.vers_compte_id === null || row.vers_compte_id === undefined) && !isSavings(row.category, row.kind)
    && !transfers.has(row.id);
}
/** Poche d'arrondi du compte ouvert : arrondis des paiements passés depuis l'activation, moins les virements
    d'arrondi déjà faits (jamais négative). null si l'arrondi n'est pas activé. */
function roundupPocket() {
  const c = roundupConf();
  if (!c) return null;
  const today = todayIso();
  const transfers = new Set(c.transfers);
  let total = 0;
  if (c.since <= today) {
    for (const e of occurrences(c.since, addDays(today, 1))) {
      if (isRoundupPayment(e.row, state.compte, transfers)) total += roundupCents(e.amount);
    }
  }
  const done = state.all.items.filter((i) => transfers.has(i.id)).reduce((t, i) => t + i.total_cents, 0);
  return Math.max(0, total - done);
}
/** Arrondis mis de côté, retirés du disponible comme le coussin (jamais plus que ce qui reste). */
function roundupKept(free) { return Math.min(roundupPocket() || 0, Math.max(0, free)); }
/** Arrondis retirés du disponible du compte ouvert (pour l'explication sous le disponible). */
function roundupNow() {
  const balance = getBalance();
  if (balance === null || !roundupConf()) return 0;
  const raw = rawAvailable(balance)[0];
  return roundupKept(raw - cushionKept(raw));
}
/** Vrai les derniers jours de la période quand la poche n'est pas vide (rappel du virement). */
/** Part de la poche couverte par l'argent réel (après le coussin) : le plus qu'on peut virer.
    Toute la poche sans solde saisi ; null si l'arrondi n'est pas activé (= roundup_covered). */
function roundupCovered() {
  const pocket = roundupPocket();
  if (pocket === null || getBalance() === null) return pocket;
  return roundupNow();
}
function roundupReminder(pocket) {
  const c = roundupConf();
  if (c && c.virtual) return false; // épargne virtuelle : rien à virer
  return !!pocket && todayIso() >= addDays(monthPeriod(currentMonth())[1], -ROUNDUP_REMIND_DAYS);
}

/** Report du mois dernier, détaillé (= carry_parts du PC) : solde actuel − opérations du mois déjà passées
    + ce qui reste à payer des mois d'avant (prélèvement carte du mois dernier pas encore passé, signé). */
function carryParts(balance) {
  const today = todayIso();
  let passed = 0, older = 0;
  for (const e of monthEvents(currentMonth())) if (debitDate(e.row, e.due) <= today) passed += signed(e);
  for (const e of stillToCome()) if (monthOf(e.row, e.due) < currentMonth()) older += signed(e);
  return { balance, passed, older, total: balance - passed + older };
}
/** Compte en banque une fois prélevés tous les achats carte déjà faits (tous relevés) : {amount, date du dernier
    prélèvement}, ou null s'il n'y a rien en attente (= bank_after_card du PC). */
function bankAfterCard(balance) {
  const pending = pendingByDate().filter(([, v]) => v);
  if (balance === null || !pending.length) return null;
  return { amount: balance + pending.reduce((t, [, v]) => t + v, 0), date: pending[pending.length - 1][0] };
}
/** Aperçu du mois suivant dès qu'un achat carte fait déjà partie de ses dépenses (= next_month_preview du PC) :
    fin du mois en cours prévue + revenus du mois suivant − ses dépenses connues (achats carte déjà faits compris). */
function nextMonthPreview(balance) {
  if (balance === null || !deferredActive()) return null;
  const today = todayIso();
  const ym = nextMonth(currentMonth());
  const { income, out, events } = summary(ym);
  const cardEvents = events.filter((e) => isCard(e.row) && e.due <= today);
  if (!cardEvents.length) return null;
  const p = { ym, end: balance, fixedIn: 0, otherIn: 0, card: 0, fixedOut: 0, otherOut: 0, cardEvents, debit: '' };
  for (const e of stillToCome()) p.end += signed(e);
  for (const e of events) {
    if (isCard(e.row) && e.due <= today) p.card -= signed(e); // remboursement carte : baisse le prélèvement
    else if (e.row.kind === 'Revenu') { if (e.row.id < 0) p.fixedIn += e.amount; else p.otherIn += e.amount; }
    else if (e.row.id < 0) p.fixedOut += e.amount;
    else p.otherOut += e.amount;
  }
  for (const e of cardEvents) { const d = debitDate(e.row, e.due); if (d > p.debit) p.debit = d; }
  p.rest = p.end + income - out;
  return p;
}
function nextMonthCard(balance) {
  const p = nextMonthPreview(balance);
  if (!p) return '';
  const start = monthPeriod(p.ym)[0];
  return `<button type="button" class="roundup-card next-card" id="next-month">
      <span class="ru-ico">📅</span>
      <span class="ru-body"><small>${monthLabel(p.ym)} · dès le ${+start.slice(8, 10)} ${MONTHS[+start.slice(5, 7) - 1]}</small>
        <b style="color:var(${p.rest >= 0 ? '--green' : '--red'})">Il te restera ${euro(p.rest)}</b>
        <em>Déjà engagé sur la carte : ${euro(p.card)} · touche pour le détail</em></span>
    </button>`;
}
function nextMonthSheet() {
  const p = nextMonthPreview(getBalance());
  if (!p) return;
  const line = (label, value, color, strong = false) => `<div class="calc-line${strong ? ' total' : ''}"><span>${label}</span>
      <b style="color:var(${color})">${value > 0 && !strong ? '+' : value < 0 ? '−' : ''}${euro(Math.abs(value))}</b></div>`;
  const last = addDays(monthPeriod(currentMonth())[1], -1);
  openSheet(`
    <h3>${monthLabel(p.ym)} : ce qu’il te restera</h3>
    ${(() => { const t = periodText(p.ym); return t ? `<p class="hint" style="text-align:center;margin-top:0">${t}</p>` : ''; })()}
    <div class="calc">
      <div class="calc-line"><span>Fin du mois en cours (le ${frDate(last)}, tout payé)</span>
        <b style="color:var(--text)">${euro(p.end)}</b></div>
      ${line('Revenus fixes', p.fixedIn, '--green')}
      ${p.otherIn ? line('Autres revenus prévus', p.otherIn, '--green') : ''}
      ${line(`Achats carte déjà faits (prélevés le ${frDate(p.debit)})`, -p.card, '--red')}
      ${line('Dépenses fixes', -p.fixedOut, '--red')}
      ${p.otherOut ? line('Autres dépenses prévues', -p.otherOut, '--red') : ''}
      ${line('Il te restera', p.rest, p.rest >= 0 ? '--green' : '--red', true)}
    </div>
    <p class="hint">Avant les dépenses de tous les jours de ce mois-là (budgets), le coussin et les arrondis.
      Chaque achat carte fait d’ici là le fait baisser.</p>
    <details class="calc-more"><summary>Voir les ${p.cardEvents.length} achat${p.cardEvents.length > 1 ? 's' : ''} carte</summary>
      <div class="list">${[...p.cardEvents].sort(byDate).map(eventRow).join('')}</div></details>
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="primary" data-close>Fermer</button></div>`, async () => {});
}

/** Ce qui restait à la fin du mois dernier, une fois payé tout ce qui le concerne. null pendant le premier mois
    dans Kompte (= carry_over du PC). */
function carryOver(balance) {
  if (noCarry()) return null;
  return carryParts(balance).total;
}

/** Case « C'est l'arrondi que voilà ! » (accueil et Mon mois) ; rien si l'arrondi n'est pas activé. */
function roundupCard() {
  const pocket = roundupCovered(); // seulement ce que l'argent réel couvre (après le coussin)
  if (pocket === null) return '';
  if (roundupConf().virtual) {
    return `<button type="button" class="roundup-card" id="roundup">
      <span class="ru-ico">🪙</span>
      <span class="ru-body"><small>Épargne virtuelle · arrondis</small><b>${euro(pocket)}</b>
        <em>Mis de côté automatiquement : l’argent reste sur le compte, pas de virement à faire</em></span>
    </button>`;
  }
  const remind = roundupReminder(pocket);
  return `<button type="button" class="roundup-card ${remind ? 'remind' : ''}" id="roundup">
      <span class="ru-ico">🪙</span>
      <span class="ru-body"><small>${esc(ROUNDUP_NAME)}</small><b>${euro(pocket)}</b>
        <em>${remind ? 'Fin du mois : touche ici pour virer tes arrondis vers l’épargne !'
          : pocket ? 'Arrondis à l’euro supérieur, mis de côté · touche pour les virer' : 'Chaque dépense sera arrondie à l’euro supérieur'}</em></span>
    </button>`;
}
/** Vire la poche d'arrondi : une dépense Épargne datée d'aujourd'hui vers le compte épargne choisi (= roundup_dialog). */
function roundupSheet() {
  const amount = roundupCovered() || 0;
  if (amount <= 0) { toast('Rien à virer pour l’instant.'); return; }
  if (!state.data.savings_accounts.length) { toast('Crée d’abord un compte épargne (onglet Épargne).'); return; }
  const c = roundupConf();
  openSheet(`
    <h3>Virer mes arrondis</h3>
    <p class="roundup-amount">${euro(amount)}<small>« ${esc(ROUNDUP_NAME)} »</small></p>
    <input type="hidden" id="f-amount" value="${esc(amountText(amount))}">
    <label class="field" for="f-account">Compte épargne destinataire</label>
    <select class="input" id="f-account">${accountOptions(c.account)}</select>
    ${pocketField(c.pocket)}
    <p class="hint">Kompte ajoute une dépense Épargne datée d’aujourd’hui, retirée de la poche.
      Pense à faire le même virement dans l’appli de ta banque.</p>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Virer</button>
    </div>`, async (form) => {
    const accountId = Number(form.querySelector('#f-account').value) || null;
    if (accountId === null) throw new Error('Choisis le compte épargne.');
    const cat = categories().find((x) => x.savings);
    if (!cat) throw new Error('Aucune catégorie n’est reliée à un compte épargne.');
    const split = chosenPocket(form, amount);
    const id = newId();
    await check(sb.from('items').insert({ id, compte_id: state.compte, title: ROUNDUP_NAME, kind: 'Dépense', category: cat.name,
                                          total_cents: amount, first_date: todayIso(), installments: 1, frequency: 'Unique',
                                          vers_compte_id: null, created_at: utcStamp() }));
    await check(sb.from('savings_transfers').insert({ item_id: id, account_id: accountId }));
    if (split !== null) await setPocketOf('items', id, split);
    const keys = split ? Object.keys(split) : [];
    const now = roundupSettings()[state.compte] || c;
    await saveRoundup(state.compte, { ...now, account: accountId, pocket: keys.length === 1 ? Number(keys[0]) : null,
                                      transfers: [...now.transfers, id] });
  });
  wirePocket($('#sheet-form'));
}

// ----------------------------------------------- « File ton salaire ! » (= kompte.py)
/** Jour où la paie est demandée : le début du mois, ou 3 jours après s'il tombe un samedi ou un dimanche. */
function payReminderDay(first) {
  const weekday = new Date(`${first}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6 ? addDays(first, 3) : first;
}
/** Revenus fixes du compte ouvert versés le jour où commence son mois (la paie), pour ce mois civil. */
function salaryGroups(month) {
  const D = state.data, day = monthStart();
  const out = [];
  for (const g of D.fixed_groups) {
    if (g.kind !== 'Revenu' || g.received) continue;
    const v = D.fixed_versions.filter((x) => x.group_id === g.id && x.start_month <= month && (!x.end_month || x.end_month > month))
      .sort((a, b) => (a.start_month < b.start_month ? 1 : -1))[0];
    if (!v || v.day_of_month !== day) continue;
    const o = D.fixed_overrides.find((x) => x.group_id === g.id && x.month === month);
    out.push({ group: g, amount: o ? o.amount_cents : v.amount_cents });
  }
  return out;
}
/** La demande de paie à afficher maintenant, ou null. */
function payReminder() {
  // Seulement après une actualisation : le cache peut ignorer une paie renseignée sur le PC.
  if (!state.checked) return null;
  const ym = currentMonth();
  if (((state.all.kv.pay || {})[state.compte]) === ym || state.paySnoozed === `${state.compte}|${ym}`) return null;
  const first = monthPeriod(ym)[0];
  if (todayIso() < payReminderDay(first)) return null;
  const groups = salaryGroups(first.slice(0, 7));
  return groups.length ? { ym, first, month: first.slice(0, 7), groups } : null;
}
function paySheet(reminder) {
  state.paySnoozed = `${state.compte}|${reminder.ym}`; // « Plus tard » : à la prochaine ouverture
  openSheet(`
    <h3>File ton salaire !</h3>
    <p class="hint" style="text-align:center">Combien as-tu reçu pour ta paie du ${+reminder.first.slice(8, 10)} ${MONTHS[+reminder.first.slice(5, 7) - 1]} ?<br>
      Le montant remplace celui prévu, pour ce mois seulement.</p>
    ${reminder.groups.map((x, i) => `<label class="field" for="p-${i}">${esc(x.group.title)} (€)</label>
      <input class="input big" id="p-${i}" inputmode="decimal" autocomplete="off" value="${amountText(x.amount)}">`).join('')}
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Plus tard</button>
      <button type="submit" class="primary">Valider</button>
    </div>`, async (form) => {
    const values = reminder.groups.map((x, i) => [x.group, positiveCents(form.querySelector(`#p-${i}`).value)]);
    for (const [g, amount] of values) {
      await check(sb.from('fixed_overrides').upsert({ group_id: g.id, month: reminder.month, amount_cents: amount },
                                                     { onConflict: 'group_id,month' }));
    }
    const value = { ...(state.all.kv.pay || {}), [state.compte]: reminder.ym };
    await check(sb.from('kv_settings').upsert({ key: 'pay', value }, { onConflict: 'user_id,key' }));
    state.all.kv.pay = value;
  });
}

// ------------------------------------------------ catégories et sous-catégories (= kompte.py)
// Une catégorie : {name, color, icon, savings, subs: [{id, name}]} dans le réglage partagé « categories ».
// Une opération garde l'id de sa sous-catégorie dans « meal_tags » {transaction: id} (nom d'origine : les repas).
const DEFAULT_SUBS = { Alimentation: [{ id: 'midi', name: 'Repas du midi' }, { id: 'resto', name: 'Restaurant' }] };
const ICONS = [...Object.keys(DEFAULT_COLORS).filter((n) => n !== 'Divers'), 'Coussin', 'Divers'];
function cleanSubs(subs) {
  if (!Array.isArray(subs)) return null;
  const seen = new Set();
  return subs.filter((s) => s && typeof s.name === 'string' && s.name.trim() && s.id !== undefined && s.id !== null)
    .map((s) => ({ id: String(s.id), name: s.name.trim() }))
    .filter((s) => !seen.has(s.id) && seen.add(s.id));
}
function subsOf(categoryName) { return category(categoryName).subs || []; }
/** Sous-catégorie d'une opération (seulement si elle existe encore dans sa catégorie), sinon null. */
/** (Une échéance fixe a un numéro négatif : sa sous-catégorie est celle du montant fixe, réglage « fixed_subs ».) */
function subOf(row) {
  if (!row) return null;
  const tags = state.all && state.all.kv[row.id < 0 ? 'fixed_subs' : 'meal_tags'];
  const id = tags && typeof tags === 'object' ? tags[Math.abs(row.id)] : null;
  return id === null || id === undefined ? null : subsOf(row.category).find((s) => s.id === String(id)) || null;
}
/** Sous-catégorie d'une transaction, ou d'un montant fixe (fixed = true, numéro du montant fixe). */
async function setSub(itemId, subId, fixed = false) {
  const key = fixed ? 'fixed_subs' : 'meal_tags';
  const raw = state.all.kv[key] && typeof state.all.kv[key] === 'object' ? state.all.kv[key] : {};
  if ((raw[itemId] === undefined ? null : String(raw[itemId])) === subId) return;
  const value = { ...raw };
  if (subId) value[itemId] = subId; else delete value[itemId];
  state.all.kv[key] = value;
  await check(sb.from('kv_settings').upsert({ key, value }, { onConflict: 'user_id,key' }));
}
/** Enregistre la liste complète des catégories (partagée par tous les comptes et le PC). */
async function saveCategories(list) {
  const raw = state.all.kv.categories && typeof state.all.kv.categories === 'object' ? state.all.kv.categories : {};
  const value = { ...raw, categories: list.map((c) => ({ name: c.name, color: c.color, icon: c.icon, savings: !!c.savings,
                                                           cushion: !c.savings && !!c.cushion, subs: c.subs || [] })) };
  state.all.kv.categories = value;
  await check(sb.from('kv_settings').upsert({ key: 'categories', value }, { onConflict: 'user_id,key' }));
}

function categoriesSection() {
  return `<label class="field">Catégories (communes à tous les comptes)</label>
    <div class="list">${categories().map((c) => `<button type="button" class="row" data-category="${esc(c.name)}">
        ${catIcon(c.name)}
        <span class="body"><span class="title" style="color:${c.color}">${esc(c.name)}</span>
          <span class="sub">${c.subs.length ? esc(c.subs.map((s) => s.name).join(' · ')) : 'Pas de sous-catégorie'}${c.savings ? ' · épargne' : ''}</span></span>
      </button>`).join('')}</div>
    <button type="button" class="secondary wide" id="add-category" style="margin-top:8px">+ Nouvelle catégorie</button>`;
}

function subRow(s) {
  return `<div class="pocket-edit sub-edit" data-sub="${s ? esc(s.id) : ''}">
      <input class="input" placeholder="Nom (ex. Restaurant)" autocomplete="off" value="${s ? esc(s.name) : ''}">
      <button type="button" aria-label="Supprimer la sous-catégorie">✕</button>
    </div>`;
}

function categorySheet(original = null) {
  const c = original ? category(original) : { name: '', color: '#22D3EE', icon: 'Divers', savings: false, cushion: false, subs: [] };
  openSheet(`
    <h3>${original ? 'Modifier la catégorie' : 'Nouvelle catégorie'}</h3>
    <label class="field" for="c-name">Nom</label>
    <input class="input" id="c-name" autocomplete="off" value="${esc(c.name)}">
    <label class="field" for="c-icon">Pictogramme</label>
    <select class="input" id="c-icon">${ICONS.map((i) => `<option ${i === c.icon ? 'selected' : ''}>${esc(i)}</option>`).join('')}</select>
    <label class="field" for="c-color">Couleur</label>
    <input class="input color" id="c-color" type="color" value="${c.color.toLowerCase()}">
    <label class="check"><input type="checkbox" id="c-savings" ${c.savings ? 'checked' : ''}> Virements vers un compte épargne</label>
    <label class="check"><input type="checkbox" id="c-cushion" ${c.cushion ? 'checked' : ''}> 🛟 Coussin : son budget non dépensé reste sur le compte, mis de côté</label>
    <label class="field">Sous-catégories</label>
    <p class="hint">Facultatives : à choisir sur une opération de cette catégorie (ex. Restaurant). Elles peuvent avoir un budget.</p>
    <div id="c-subs">${c.subs.map(subRow).join('')}</div>
    <button type="button" class="secondary wide" id="c-add-sub" style="margin-top:8px">+ Ajouter une sous-catégorie</button>
    <p class="error-text"></p>
    <div class="actions">
      ${original ? '<button type="button" class="secondary danger" id="c-delete">Supprimer</button>' : ''}
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const name = form.querySelector('#c-name').value.trim();
    if (!name) throw new Error('Donne un nom à la catégorie.');
    const list = categories();
    if (name !== original && list.some((x) => x.name === name)) throw new Error('Ce nom existe déjà.');
    const subs = [...form.querySelectorAll('.sub-edit')].map((row) => {
      const subName = row.querySelector('input').value.trim();
      if (!subName) throw new Error('Donne un nom à chaque sous-catégorie (ou supprime-la).');
      return { id: row.dataset.sub || String(newId()), name: subName };
    });
    const entry = { name, color: form.querySelector('#c-color').value.toUpperCase(), icon: form.querySelector('#c-icon').value,
                    savings: form.querySelector('#c-savings').checked,
                    cushion: !form.querySelector('#c-savings').checked && form.querySelector('#c-cushion').checked, subs };
    const next = original ? list.map((x) => (x.name === original ? entry : x)) : [...list, entry];
    if (original && name !== original) {
      // Renommage : l'historique suit (transactions, montants fixes de tous les comptes, budgets).
      await check(sb.from('items').update({ category: name }).eq('category', original));
      await check(sb.from('fixed_groups').update({ category: name }).eq('category', original));
      const budgets = state.all.kv.budgets && typeof state.all.kv.budgets === 'object' ? state.all.kv.budgets : null;
      if (budgets) {
        const renamed = Object.fromEntries(Object.entries(budgets).map(([compte, mine]) => [compte,
          mine && typeof mine === 'object' ? Object.fromEntries(Object.entries(mine).map(([k, v]) =>
            [k === original ? name : k.startsWith(`${original}|`) ? name + k.slice(original.length) : k, v])) : mine]));
        state.all.kv.budgets = renamed;
        await check(sb.from('kv_settings').upsert({ key: 'budgets', value: renamed }, { onConflict: 'user_id,key' }));
      }
    }
    await saveCategories(next);
  });
  const form = $('#sheet-form');
  const savingsBox = form.querySelector('#c-savings'), cushionBox = form.querySelector('#c-cushion');
  // Épargne (virement vers un autre compte) et coussin (l'argent reste ici) ne vont pas ensemble.
  savingsBox.addEventListener('change', () => { if (savingsBox.checked) cushionBox.checked = false; });
  cushionBox.addEventListener('change', () => { if (cushionBox.checked) savingsBox.checked = false; });
  if (!original) {
    // Une catégorie nommée « Coussin » prend d'elle-même son pictogramme et la bouée.
    form.querySelector('#c-name').addEventListener('input', (e) => {
      if (e.target.value.trim().toLowerCase() !== 'coussin') return;
      form.querySelector('#c-icon').value = 'Coussin';
      cushionBox.checked = true;
      savingsBox.checked = false;
    });
  }
  const box = form.querySelector('#c-subs');
  box.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) b.closest('.sub-edit').remove(); });
  form.querySelector('#c-add-sub').addEventListener('click', () => {
    box.insertAdjacentHTML('beforeend', subRow(null));
    box.lastElementChild.querySelector('input').focus();
  });
  if (original) {
    form.querySelector('#c-delete').addEventListener('click', async () => {
      const list = categories();
      const used = state.all.items.some((i) => i.category === original) || state.all.fixed_groups.some((g) => g.category === original);
      if (list.length <= 1) { form.querySelector('.error-text').textContent = 'Il faut garder au moins une catégorie.'; return; }
      if (used) {
        form.querySelector('.error-text').textContent = 'Cette catégorie contient des opérations. Change-les de catégorie avant de la supprimer.';
        return;
      }
      if (!confirm(`Supprimer « ${original} » ?`)) return;
      try {
        await saveCategories(list.filter((x) => x.name !== original));
        closeSheet();
        await refresh(true);
      } catch (e) {
        form.querySelector('.error-text').textContent = e.message;
      }
    });
  }
}

// ------------------------------------------------- budgets par catégorie (= kompte.py)
// Réglage partagé « budgets » : {compte: {catégorie: montant mensuel}} ; « Catégorie|id » vise une sous-catégorie.
// Dépensé = dépenses du mois déjà passées.
// Historique : chaque budget est une liste [[mois de début, montant]] (0 = plus de budget) ; une modification
// vaut à partir du mois en cours, les mois passés gardent le leur. Ancien format (un nombre) = depuis BUDGETS_SINCE.
// Report : ce qui n'est pas dépensé s'ajoute au mois suivant (cumulé) ; un dépassement n'est pas retiré.
const BUDGETS_SINCE = '2026-11';
function budgetVersions(compte) {
  const raw = state.all && state.all.kv.budgets;
  const mine = raw && typeof raw === 'object' && raw[compte] && typeof raw[compte] === 'object' ? raw[compte] : {};
  const out = {};
  for (const [key, v] of Object.entries(mine)) {
    const list = Number.isInteger(v) ? [[BUDGETS_SINCE, v]] : Array.isArray(v) ? v.filter((x) => Array.isArray(x)
      && typeof x[0] === 'string' && /^\d{4}-\d{2}$/.test(x[0]) && Number.isInteger(x[1]) && x[1] >= 0) : [];
    if (list.length) out[key] = [...list].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }
  return out;
}
/** Budget de base d'un mois (0 si aucun). */
function budgetAt(versions, ym) {
  let amount = 0;
  for (const [start, cents] of versions) if (start <= ym) amount = cents;
  return amount;
}
/** Budgets en vigueur pour ce mois : {clé: montant}. */
function budgetsOf(compte, ym = currentMonth()) {
  return Object.fromEntries(Object.entries(budgetVersions(compte)).map(([k, v]) => [k, budgetAt(v, ym)]).filter(([, c]) => c > 0));
}
function budgetLabel(key) {
  const i = key.indexOf('|');
  if (i < 0) return key;
  const sub = subsOf(key.slice(0, i)).find((s) => s.id === key.slice(i + 1));
  return sub ? sub.name : key.slice(i + 1);
}
/** Catégories qui peuvent avoir un budget : toutes sauf Revenus, et leurs sous-catégories. */
function budgetKeys() {
  const keys = [];
  for (const c of categories()) {
    if (c.name === 'Revenus' || isCashCat(c.name) || c.name === LIBRE) continue; // « En espèce » : Suivi des espèces ; « Libre » : automatique
    keys.push(c.name, ...c.subs.map((s) => `${c.name}|${s.id}`));
  }
  return keys;
}
/** Dépenses déjà passées d'un mois (toutes si all), par catégorie et « catégorie|sous-catégorie ». */
function budgetSpent(ym, all = false) {
  const today = todayIso();
  const spent = {};
  for (const e of summary(ym).events) {
    if (e.row.kind !== 'Dépense' || (!all && e.due > today)) continue;
    spent[e.row.category] = (spent[e.row.category] || 0) + e.amount;
    const sub = subOf(e.row);
    if (sub) {
      const key = `${e.row.category}|${sub.id}`;
      spent[key] = (spent[key] || 0) + e.amount;
    }
  }
  return spent;
}
/** Report cumulé du non dépensé avant ce mois, depuis le premier mois du budget (jamais avant BUDGETS_SINCE). */
function budgetCarry(key, list, ym, spentOf) {
  let carry = 0;
  let m = list[0][0] > BUDGETS_SINCE ? list[0][0] : BUDGETS_SINCE;
  while (m < ym) {
    const b = budgetAt(list, m);
    carry = b ? Math.max(0, b + carry - (spentOf(m)[key] || 0)) : 0;
    m = nextMonth(m);
  }
  return carry;
}
/** Ce qui restait en début de mois pour les budgets (= budget_room du PC) : report du mois dernier + revenus fixes
    − dépenses fixes du mois. Les fixes d'une catégorie budgétée (keys) sont déjà dans son budget. */
function budgetRoom(ym, keys) {
  const balance = getBalance();
  const carry = (balance !== null && ym === currentMonth() ? carryOver(balance) : 0) || 0;
  let fixedIn = 0, fixedOut = 0;
  for (const e of summary(ym).events) {
    if (e.row.id >= 0) continue;
    if (e.row.kind === 'Revenu') { fixedIn += e.amount; continue; }
    const sub = subOf(e.row);
    if (keys.has(e.row.category) || (sub && keys.has(`${e.row.category}|${sub.id}`))) continue;
    fixedOut += e.amount;
  }
  return { carry, fixedIn, fixedOut, room: carry + fixedIn - fixedOut };
}
/** Total des budgets du mois (report compris) pour des montants {clé: base} (= budget_total du PC) ;
    un sous-budget ne compte que si sa catégorie n'a pas de budget. */
function budgetTotal(ym, values) {
  const versions = budgetVersions(state.compte);
  const spentCache = {};
  const spentOf = (m) => (spentCache[m] = spentCache[m] || budgetSpent(m));
  let total = 0;
  for (const [key, base] of Object.entries(values)) {
    if (base <= 0 || isLibreKey(key) || (key.includes('|') && (values[key.split('|')[0]] || 0) > 0)) continue;
    total += base + (versions[key] ? budgetCarry(key, versions[key], ym, spentOf) : 0);
  }
  return total;
}
/** [{key, label, base, carry, budget (= base + report), spent}] pour le mois choisi, dans l'ordre des catégories,
    tels qu'ils ont été définis (sans l'ajustement au reste du compte, voir budgetRows). */
function budgetRowsBase(ym) {
  let allSpent = null; // dépenses du mois passées ET prévues (champ all : ce qui compte pour le reste)
  const versions = budgetVersions(state.compte);
  const order = budgetKeys();
  const spentCache = {};
  const spentOf = (m) => (spentCache[m] = spentCache[m] || budgetSpent(m));
  const rows = [];
  for (const key of Object.keys(versions).filter((k) => order.includes(k) && !isLibreKey(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
    const list = versions[key];
    const base = budgetAt(list, ym);
    if (!base) continue;
    const carry = budgetCarry(key, list, ym, spentOf);
    rows.push({ key, label: budgetLabel(key), base, carry, budget: base + carry, spent: spentOf(ym)[key] || 0,
                all: (allSpent = allSpent || budgetSpent(ym, true))[key] || 0 });
  }
  return rows;
}
// Budget « Libre » et ajustement au reste du compte (en continu, mois en cours seulement, = budget_adjust du PC).
// Reste à dépenser d'un budget = budget − toutes ses dépenses du mois (passées et prévues : les prévues sont déjà retirées du
// disponible). Le disponible (après coussin et arrondis) paie d'abord ces restes ; le surplus va au budget « Libre »
// (catégorie partagée, automatique). S'il manque de l'argent, « Libre » est à zéro et chaque reste baisse au prorata.
// Les budgets enregistrés ne changent pas : dès que l'argent revient, ils remontent. Coussins 🛟 jamais ajustés.
const LIBRE = 'Libre';
function isLibreKey(key) { return key === LIBRE || key.startsWith(`${LIBRE}|`); }
function libreCategory() { return categories().find((c) => c.name === LIBRE) || null; }
/** {free, need, factor, extra} du mois en cours ; null sans solde saisi, pour un autre mois ou sans catégorie « Libre ». */
function budgetAdjust(ym, rows = budgetRowsBase(ym)) {
  if (ym !== currentMonth() || !libreCategory()) return null;
  const balance = getBalance();
  if (balance === null) return null;
  const cushions = reserveKeys();
  const all = budgetSpent(ym, true);
  const keys = new Set(rows.map((r) => r.key));
  let need = 0;
  for (const r of rows) {
    if (cushions.has(r.key) || cushions.has(r.key.split('|')[0])) continue;
    if (r.key.includes('|') && keys.has(r.key.split('|')[0])) continue; // déjà dans sa catégorie
    need += Math.max(0, r.budget - (all[r.key] || 0));
  }
  const free = availableMoney(balance)[0];
  if (free >= need) return { free, need, factor: 1, extra: free - need, all };
  return { free, need, factor: need > 0 ? Math.max(0, free) / need : 0, extra: 0, all };
}
/** Budgets du mois, ajustés au reste du compte pour le mois en cours (planned = budget défini, adjusted = vrai si baissé),
    plus la ligne « Libre » (auto) à la fin. */
function budgetRows(ym) {
  const rows = budgetRowsBase(ym);
  const adj = budgetAdjust(ym, rows);
  if (!adj) return budgetCapSubs(ym, rows);
  const cushions = reserveKeys();
  const out = budgetCapSubs(ym, rows.map((r) => {
    if (adj.factor >= 1 || cushions.has(r.key) || cushions.has(r.key.split('|')[0])) return r;
    const rest = Math.max(0, r.budget - (adj.all[r.key] || 0));
    const cut = rest - Math.floor(rest * adj.factor); // arrondi vers le bas : jamais plus que le disponible
    return cut > 0 ? { ...r, planned: r.budget, budget: r.budget - cut, adjusted: true } : r;
  }));
  const spent = budgetSpent(ym)[LIBRE] || 0;
  out.push({ key: LIBRE, label: LIBRE, base: 0, carry: 0, budget: (adj.all[LIBRE] || 0) + adj.extra, spent, all: adj.all[LIBRE] || 0, auto: true, adj });
  return out;
}
/** Sous-budgets cohérents avec leur catégorie (v104) : la somme des restes des sous-catégories ne dépasse jamais le reste de
    la catégorie (sinon chaque reste baisse au prorata, arrondi vers le bas ; capped = vrai, planned = budget d'avant).
    La ligne de la catégorie reçoit outside = {spent, all, names} : ses dépenses hors des sous-catégories budgétées
    (sous-catégories sans budget, opérations sans sous-catégorie). */
function budgetCapSubs(ym, rows) {
  const all = budgetSpent(ym, true);
  const spent = budgetSpent(ym);
  const out = rows.map((r) => ({ ...r }));
  for (const parent of out.filter((r) => !r.key.includes('|'))) {
    const subs = out.filter((r) => r.key.startsWith(`${parent.key}|`));
    if (!subs.length) continue;
    const budgeted = new Set(subs.map((r) => r.key));
    const outAll = (all[parent.key] || 0) - subs.reduce((t, r) => t + (all[r.key] || 0), 0);
    const outSpent = (spent[parent.key] || 0) - subs.reduce((t, r) => t + (spent[r.key] || 0), 0);
    if (outAll > 0) {
      const names = subsOf(parent.key).filter((s) => !budgeted.has(`${parent.key}|${s.id}`) && all[`${parent.key}|${s.id}`] > 0).map((s) => s.name);
      const tagged = subsOf(parent.key).reduce((t, s) => t + (all[`${parent.key}|${s.id}`] || 0), 0);
      if ((all[parent.key] || 0) - tagged > 0) names.push('sans sous-catégorie');
      parent.outside = { spent: Math.max(0, outSpent), all: outAll, names };
    }
    const room = Math.max(0, parent.budget - (all[parent.key] || 0));
    const rests = subs.map((r) => Math.max(0, r.budget - (all[r.key] || 0)));
    const total = rests.reduce((t, x) => t + x, 0);
    if (total <= room) continue;
    const factor = total > 0 ? room / total : 0;
    subs.forEach((r, i) => {
      const cut = rests[i] - Math.floor(rests[i] * factor);
      if (cut <= 0) return;
      if (r.planned === undefined) r.planned = r.budget;
      r.budget -= cut;
      r.capped = true;
    });
  }
  return out;
}
/** Crée la catégorie partagée « Libre » si elle n'existe pas (vrai si créée). */
async function ensureLibreCategory() {
  if (!state.all || libreCategory()) return false;
  await saveCategories([...categories(), { name: LIBRE, color: '#A3E635', icon: 'Divers', savings: false, cushion: false, subs: [] }]);
  return true;
}

// Coussin : le budget d'une catégorie « coussin » 🛟 (case de la catégorie). Ce qui en reste ce mois-ci (budget + report
// − toutes ses dépenses du mois, passées et prévues) est retiré du disponible ; l'argent reste sur le compte.
function reserveKeys() {
  return new Set(categories().filter((c) => c.cushion).map((c) => c.name));
}
/** [{key, label, budget, kept}] des coussins du mois en cours (une sous-catégorie ne compte pas deux fois avec sa catégorie). */
function reserveRows() {
  const keys = reserveKeys();
  if (!keys.size) return [];
  const ym = currentMonth();
  const all = budgetSpent(ym, true);
  return budgetRowsBase(ym).filter((r) => keys.has(r.key) && !(r.key.includes('|') && keys.has(r.key.split('|')[0])))
    .map((r) => ({ ...r, kept: Math.max(0, r.budget - (all[r.key] || 0)) }));
}
function reserveTotal() { return reserveRows().reduce((t, r) => t + r.kept, 0); }
/** Barre de budget : verte, orange à partir de 80 %, rouge au-delà du budget. */
function budgetBar(spent, budget) {
  const ratio = budget > 0 ? spent / budget : 0;
  const color = ratio > 1 ? '--red' : ratio >= 0.8 ? '--orange' : '--green';
  return `<div class="bar"><span style="width:${Math.min(100, Math.round(ratio * 100))}%;background:var(${color})"></span></div>`;
}
/** Case du tableau de bord : les sous-budgets ne comptent pas dans le total (déjà dans Alimentation). */
function budgetTile(ym) {
  const keys = reserveKeys();
  const all = budgetRows(ym);
  const rows = all.filter((r) => !keys.has(r.key));
  const kept = ym === currentMonth() ? cushionNow() || 0 : 0;
  const cushion = kept ? `<span class="carry cushion">🛟 Coussin : ${euro(kept)} de côté</span>` : '';
  if (!rows.length && all.length) {
    return `<button type="button" class="metric wide" id="budgets"><small>Budgets du mois ›</small>
      <b style="font-size:15px">${kept ? `Coussin : ${euro(kept)} de côté` : 'Coussin'}</b></button>`;
  }
  if (!rows.length) {
    return `<button type="button" class="metric wide" id="budgets"><small>Budgets du mois ›</small>
      <b style="font-size:15px">Définir mes budgets par catégorie</b></button>`;
  }
  const main = rows.filter((r) => !r.key.includes('|'));
  const spent = main.reduce((t, r) => t + r.spent, 0);
  // Reste = budget − dépenses passées ET prévues (les prévues sont déjà retirées du disponible), jamais négatif par budget.
  // Avec « Libre », il est égal au disponible.
  const rest = main.reduce((t, r) => t + Math.max(0, r.budget - r.all), 0);
  // Total = déjà dépensé + reste : les prélèvements prévus, déjà retirés du disponible, sont affichés à part.
  const budget = spent + rest;
  const planned = main.reduce((t, r) => t + Math.max(0, r.all - r.spent), 0);
  // Une catégorie dépassée compte une seule fois, même si sa sous-catégorie l'est aussi (ou seule la sous-catégorie).
  const over = new Set(rows.filter((r) => r.all > r.budget).map((r) => r.key.split('|')[0])).size;
  return `<button type="button" class="metric wide" id="budgets">
      <small>Budgets du mois ›</small>
      <b>${euro(spent)} <span class="of">sur ${euro(budget)}</span></b>
      ${budgetBar(spent, budget)}
      <span class="carry" style="color:var(--muted)">Reste ${euro(rest)} à dépenser${planned ? ` · + ${euro(planned)} de prélèvements prévus, déjà retirés` : ''}</span>
      ${over ? `<span class="carry" style="color:var(--red)">${over} budget${over > 1 ? 's' : ''} dépassé${over > 1 ? 's' : ''}</span>` : ''}
      ${cushion}
    </button>`;
}

function budgetsSheet() {
  const ym = state.selected;
  const rows = budgetRows(ym);
  // Ligne « Hors sous-budgets » après la dernière sous-catégorie de sa catégorie.
  const outsideLine = (r) => {
    const parentKey = r.key.split('|')[0];
    if (!r.key.includes('|')) return '';
    const next = rows[rows.indexOf(r) + 1];
    if (next && next.key.startsWith(`${parentKey}|`)) return '';
    const parent = rows.find((x) => x.key === parentKey);
    const o = parent && parent.outside;
    if (!o) return '';
    const planned = o.all - o.spent;
    return `<div class="budget sub outside">
        <div class="pocket-line"><span>↳ Hors sous-budgets</span><span class="b-out">${euro(o.all)}</span></div>
        <small class="b-spent">${o.names.length ? esc(o.names.join(', ')) : 'Sans budget à elles'}${planned > 0 ? ` · dont ${euro(planned)} prévu${planned >= 2 ? 's' : ''}` : ''} · pris sur ${esc(parent.label)}</small>
      </div>`;
  };
  const keys = reserveKeys();
  const lines = rows.map((r) => {
    const rest = r.budget - r.all;
    const planned = r.all - r.spent;
    // v107 : barre et « Reste » de la même couleur, calculées sur passées + prévues (comme le reste).
    const ratio = r.budget > 0 ? r.all / r.budget : r.all > 0 ? 2 : 0;
    const tone = ratio > 1 ? 'over' : ratio >= 0.8 ? 'low' : '';
    return `<div class="budget ${r.key.includes('|') ? 'sub' : ''}">
        <div class="pocket-line"><span>${r.key.includes('|') ? '↳ ' + esc(r.label) : catIcon(r.key) + esc(r.label)}${keys.has(r.key) ? ' <span class="tag-cushion">🛟 de côté</span>' : ''}</span>
          <span class="b-rest ${tone}">${rest < 0 ? `Dépassé de ${euro(-rest)}` : `Reste ${euro(rest)}`}</span></div>
        ${budgetBar(r.all, r.budget)}
        <small class="b-spent">${euro(r.spent)} dépensés sur ${euro(r.budget)}${planned > 0 ? ` · ${euro(planned)} prévu${planned >= 2 ? 's' : ''}` : ''}</small>
        ${r.adjusted || r.capped ? `<small class="b-adjust">Baissé de ${euro(r.planned - r.budget)} (${r.capped
          ? `limite de ${esc(budgetLabel(r.key.split('|')[0]))}` : 'reste du compte'})</small>` : ''}
        ${r.auto ? `<small class="b-adjust">${libreText(r.adj)}</small>` : ''}
      </div>${outsideLine(r)}`;
  }).join('');
  openSheet(`
    <h3>Budgets · ${monthLabel(ym)}</h3>
    <details class="b-help"><summary>Comment lire cette page ?</summary>
      <p class="hint">En gros, à droite : ce qu’il te reste à dépenser dans chaque budget (dépenses passées et prévues déjà retirées).
      En dessous : ce qui est déjà dépensé. Ce qui n'est pas dépensé s'ajoute au mois suivant (report, compté dans le budget).${ym === currentMonth() && libreCategory()
        ? '<br>Les budgets suivent le reste du compte : le surplus va dans « Libre » ; s’il manque de l’argent, « Libre » est vidé puis chaque budget baisse (« Baissé de … »).' : ''}</p></details>
    ${lines || '<p class="empty">Aucun budget défini.</p>'}
    <button type="button" class="primary wide" id="b-edit" style="margin-top:14px">${rows.length ? 'Modifier les budgets' : 'Définir mes budgets'}</button>
    <div class="actions"><button type="button" class="secondary" data-close>Fermer</button></div>`, async () => {});
  $('#sheet-form').querySelector('#b-edit').addEventListener('click', budgetEditSheet);
}

/** Explication de la ligne « Libre ». */
function libreText(adj) {
  if (adj.extra > 0) return `Automatique : ce qui reste (${euro(adj.free)}) après tes autres budgets (${euro(adj.need)})`;
  if (adj.need <= 0) return 'Automatique : rien ne reste pour l’instant';
  return adj.free > 0 ? `Automatique : il manque ${euro(adj.need - adj.free)} pour tes budgets, ils ont baissé`
    : 'Automatique : plus rien de disponible, les budgets ont baissé à ce qui est déjà dépensé';
}
function budgetEditSheet() {
  const now = currentMonth();
  const budgets = budgetsOf(state.compte, now);
  const keys = reserveKeys();
  const fields = budgetKeys().map((key) => `<div class="pocket-split ${key.includes('|') ? 'sub' : ''}">
      <span>${key.includes('|') ? '↳ ' + esc(budgetLabel(key)) : catIcon(key) + esc(key)}${keys.has(key) ? ' <span class="tag-cushion">🛟 coussin</span>' : ''}</span>
      <input class="input" inputmode="decimal" autocomplete="off" placeholder="—" data-budget="${esc(key)}"
        value="${budgets[key] ? amountText(budgets[key]) : ''}"></div>`).join('');
  openSheet(`
    <h3>Mes budgets mensuels</h3>
    <p class="hint" style="text-align:center">Un montant par mois pour ${esc(compteName(state.compte))}. Laisse vide : pas de budget.<br>
      Les changements valent à partir de ${monthLabel(now).toLowerCase()} ; les mois passés gardent leurs budgets.</p>
    ${fields}
    ${libreCategory() ? `<div class="pocket-split"><span>${catIcon(LIBRE)}${LIBRE}</span><span class="hint">automatique</span></div>` : ''}
    <p class="hint budget-room" id="b-room" style="text-align:center"></p>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const checked = budgetRoomCheck(form, now);
    if (!checked) budgetValues(form); // montant illisible : son message d'erreur
    const { over, room } = checked;
    if (over > 0) {
      throw new Error(`Tes budgets dépassent de ${euro(over)} ce qui restait en début de mois (${euro(room.room)} = report du mois dernier `
        + `${euro(room.carry)} + revenus fixes ${euro(room.fixedIn)} − dépenses fixes ${euro(room.fixedOut)}).`);
    }
    const mine = budgetVersions(state.compte);
    for (const input of form.querySelectorAll('input[data-budget]')) {
      const key = input.dataset.budget;
      const cents = input.value.trim() ? positiveCents(input.value) : 0;
      const list = mine[key] || [];
      if (budgetAt(list, now) === cents) continue;
      // Nouveau montant à partir de ce mois : les mois d'avant restent intacts.
      mine[key] = [...list.filter(([start]) => start < now), [now, cents]];
    }
    const raw = state.all.kv.budgets && typeof state.all.kv.budgets === 'object' ? state.all.kv.budgets : {};
    const value = { ...raw, [state.compte]: mine };
    state.all.kv.budgets = value;
    await check(sb.from('kv_settings').upsert({ key: 'budgets', value }, { onConflict: 'user_id,key' }));
  });
  const form = $('#sheet-form');
  form.querySelectorAll('input[data-budget]').forEach((input) => input.addEventListener('input', () => budgetRoomCheck(form, now)));
  budgetRoomCheck(form, now);
}
function budgetValues(form) {
  return Object.fromEntries([...form.querySelectorAll('input[data-budget]')]
    .map((input) => [input.dataset.budget, input.value.trim() ? positiveCents(input.value) : 0]));
}
/** Plafond des budgets : ce qui restait en début de mois. Met à jour la ligne #b-room ; null si un montant est illisible. */
function budgetRoomCheck(form, ym) {
  const line = form.querySelector('#b-room');
  let values;
  try { values = budgetValues(form); } catch (e) { return null; }
  const room = budgetRoom(ym, new Set(Object.keys(values).filter((k) => values[k] > 0)));
  const total = budgetTotal(ym, values);
  const over = total - room.room;
  if (line) {
    line.innerHTML = `Budgets : <b>${euro(total)}</b> sur ${euro(room.room)} restant en début de mois`
      + (over > 0 ? `<br>Dépassement de ${euro(over)} : baisse un budget.` : '');
    line.style.color = `var(${over > 0 ? '--red' : '--muted'})`;
  }
  return { over, room };
}

// ------------------------------------------------ export Excel d'un mois (= export_month du PC)
// Fichier .xlsx écrit à la main (XML + zip sans compression) : aucune bibliothèque à charger.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/** Archive zip (méthode « stockée ») : [[nom, texte]] → Uint8Array. */
function zipFiles(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBytes = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true); dir.setUint16(8, 0x0800, true);
    dir.setUint32(16, crc, true); dir.setUint32(20, data.length, true); dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true); dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((t, p) => t + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Cellule : {t: texte} | {n: nombre, s: style} | {d: 'AAAA-MM-JJ'} ; styles 1 = gras, 2 = €, 3 = date, 4 = € gras. */
function sheetXml(rows, widths) {
  const col = (i) => { let s = ''; for (i += 1; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
  const cell = (c, r, i) => {
    if (c === null || c === undefined || c === '') return '';
    const ref = `${col(i)}${r}`;
    if (typeof c !== 'object') c = { t: c };
    if (c.d) return `<c r="${ref}" s="3"><v>${Math.round((Date.UTC(+c.d.slice(0, 4), +c.d.slice(5, 7) - 1, +c.d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000)}</v></c>`;
    if (c.n !== undefined) return `<c r="${ref}" s="${c.s || 2}"><v>${(c.n / 100).toFixed(2)}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${c.s ? ` s="${c.s}"` : ''}><is><t xml:space="preserve">${xmlEsc(c.t)}</t></is></c>`;
  };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((c, i) => cell(c, r + 1, i)).join('')}</row>`).join('')}</sheetData>
</worksheet>`;
}
function workbookFiles(sheets) {
  const ns = 'http://schemas.openxmlformats.org/';
  return [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${ns}officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${ns}spreadsheetml/2006/main" xmlns:r="${ns}officeDocument/2006/relationships"><sheets>
${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${ns}package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
<Relationship Id="rId${sheets.length + 1}" Type="${ns}officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${ns}spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s.rows, s.widths)]),
  ];
}

/** Les trois feuilles d'un mois : opérations, résumé, budgets (mêmes contenus que le PC). */
function monthSheets(ym) {
  const { income, out, events } = summary(ym);
  const B = (t) => ({ t, s: 1 });
  const ops = [[B('Date'), B('Description'), B('Catégorie'), B('Sous-catégorie'), B('Type'), B('Montant'), B('Détails')]];
  for (const e of [...events].sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0))) {
    const r = e.row;
    const details = [];
    if (r.id < 0) details.push('montant fixe');
    if (isCard(r)) details.push('carte');
    if (debitDate(r, e.due) !== e.due) details.push(`débit le ${frDate(debitDate(r, e.due))}`);
    if (transferNote(r)) details.push(transferNote(r));
    const sub = subOf(r);
    ops.push([{ d: e.due }, r.title, r.category, sub ? sub.name : '', r.kind, { n: signed(e) }, details.join(' · ')]);
  }
  const byCat = {};
  for (const e of events) if (e.row.kind === 'Dépense') byCat[e.row.category] = (byCat[e.row.category] || 0) + e.amount;
  const resume = [[B('Compte'), compteName(state.compte)], [B('Mois'), monthLabel(ym)],
    [B('Période'), periodText(ym) || 'Du 1er au dernier jour du mois'], [],
    [B('Revenus'), { n: income }], [B('Dépenses'), { n: out }], [B('Bilan du mois'), { n: income - out, s: 4 }], [],
    [B('Dépenses par catégorie'), B('Montant')],
    ...Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => [c, { n: v }])];
  const budgets = [[B('Budget'), B('Base'), B('Report'), B('Budget du mois'), B('Dépensé'), B('Reste')],
    ...budgetRows(ym).map((r) => [r.key.includes('|') ? `${r.key.split('|')[0]} › ${r.label}` : r.label,
      { n: r.base }, { n: r.carry }, { n: r.budget }, { n: r.spent }, { n: r.budget - r.spent }])];
  return [{ name: 'Opérations', rows: ops, widths: [12, 30, 16, 18, 10, 14, 34] },
          { name: 'Résumé', rows: resume, widths: [26, 34] },
          { name: 'Budgets', rows: budgets, widths: [30, 13, 13, 16, 13, 13] }];
}
function monthWorkbook(ym) { return zipFiles(workbookFiles(monthSheets(ym))); }

function exportSheet() {
  const now = currentMonth();
  const months = Array.from({ length: 25 }, (_, i) => monthShift(`${now}-01`, -i).slice(0, 7));
  openSheet(`
    <h3>Exporter un mois en Excel</h3>
    <p class="hint" style="text-align:center">Pour ${esc(compteName(state.compte))} : toutes les opérations du mois,
      un résumé (revenus, dépenses, catégories) et les budgets.</p>
    <label class="field" for="x-month">Mois</label>
    <select class="input" id="x-month">${months.map((m) => `<option value="${m}">${monthLabel(m)}</option>`).join('')}</select>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Créer le fichier</button>
    </div>`, async (form) => {
    const ym = form.querySelector('#x-month').value;
    const name = `Kompte ${compteName(state.compte)} ${ym}.xlsx`.replace(/[\\/:*?"<>|]/g, '-');
    const file = new File([monthWorkbook(ym)], name,
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await saveFile(file);
  });
}

/** iPhone / iPad (y compris un iPad qui se présente comme un Mac). */
function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
/** Donne un fichier à l'utilisateur. iPhone : feuille de partage (« Enregistrer dans Fichiers », Mail…).
    Android et ordinateur : téléchargement, car Chrome refuse de partager un fichier Excel (« Permission denied »).
    Si le partage est refusé, on télécharge quand même. */
async function saveFile(file) {
  if (isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // partage annulé par l'utilisateur
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(isIOS() ? 'Fichier prêt : touche « Partager » pour l’enregistrer.' : 'Fichier enregistré dans Téléchargements.');
}

// ------------------------------------------------- vérification avec la banque
// Lecture d'un relevé téléchargé sur le site de la banque (OFX, QIF ou CSV), puis rapprochement automatique
// avec les opérations de Kompte : même montant, dates à 4 jours près. Rien n'est enregistré par l'import.
const checkState = { compte: null, files: [], error: '', bank: '', bankDay: '', card: '', notYet: {} };
/** Jour du solde de la banque saisi (= check_bank_day du PC) : celui du relevé repris, sinon aujourd'hui. */
const checkBankDay = () => (checkState.bankDay && checkState.bankDay < todayIso() ? checkState.bankDay : todayIso());
/** Clé d'une ligne de Kompte dans Vérifier (= check_key du PC) : total carte « card|date », sinon « id|date ». */
const checkKey = (l) => (l.card ? `card|${l.date}` : `${l.row.id}|${l.date}`);
/** Lignes classées « pas encore passé à la banque » (= not_yet_lines du PC) : déjà passées pour Kompte (date ≤ aujourd'hui). */
function notYetLines() {
  const today = todayIso();
  return Object.values(checkState.notYet).filter((l) => l.date <= today).sort(byBankDate);
}
/** Somme signée des lignes « pas encore passé » datées au plus tard ce jour-là (dépense : négatif). */
function notYetSum(day = todayIso()) {
  return notYetLines().filter((l) => l.date <= day).reduce((t, l) => t + l.cents, 0);
}

/** Texte d'un fichier : UTF-8, sinon Windows-1252 (cas courant des banques françaises). */
async function readBankFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (e) { return new TextDecoder('windows-1252').decode(bytes); }
}
/** « -1 234,56 », « 1234.56 », « 12,5 € » → centimes (null si illisible). */
function bankCents(text) {
  if (text === undefined || text === null) return null;
  let s = String(text).replace(/[\s  €]/g, '').replace(/^\+/, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}
/** « 06/11/2026 », « 06/11/26 », « 2026-11-06 », « 20261106 » → « 2026-11-06 » (null si illisible). */
function bankDate(text) {
  const s = String(text || '').trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return null;
}
function parseOfx(text) {
  const tag = (block, name) => { const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
  const ops = [];
  for (const block of text.split(/<STMTTRN>/i).slice(1)) {
    const body = block.split(/<\/STMTTRN>/i)[0];
    const date = bankDate(tag(body, 'DTPOSTED')), cents = bankCents(tag(body, 'TRNAMT'));
    const label = [tag(body, 'NAME'), tag(body, 'MEMO')].filter(Boolean).join(' · ');
    if (date && cents !== null) ops.push({ date, cents, label: label || 'Opération' });
  }
  let balance = null;
  const ledger = text.split(/<LEDGERBAL>/i)[1];
  if (ledger) {
    const cents = bankCents(tag(ledger, 'BALAMT')), date = bankDate(tag(ledger, 'DTASOF'));
    if (cents !== null) balance = { cents, date };
  }
  return { ops, balance, card: /<CCSTMTRS>|<CCACCTFROM>/i.test(text) };
}
function parseQif(text) {
  const ops = [];
  let cur = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const code = line[0], value = line.slice(1).trim();
    if (code === 'D') cur.date = bankDate(value.replace(/'/g, '/'));
    else if (code === 'T' || code === 'U') cur.cents = bankCents(value);
    else if (code === 'P') cur.label = value;
    else if (code === 'M' && !cur.label) cur.label = value;
    else if (code === '^') {
      if (cur.date && cur.cents !== null && cur.cents !== undefined) ops.push({ date: cur.date, cents: cur.cents, label: cur.label || 'Opération' });
      cur = {};
    }
  }
  return { ops, balance: null };
}
function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const delim = [';', '\t', ','].map((d) => [d, (lines.slice(0, 15).join('\n').match(new RegExp(d === '\t' ? '\t' : `\\${d}`, 'g')) || []).length])
    .sort((a, b) => b[1] - a[1])[0][0];
  const split = (line) => {
    const out = []; let cell = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (quoted && line[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
      else if (ch === delim && !quoted) { out.push(cell.trim()); cell = ''; }
      else cell += ch;
    }
    out.push(cell.trim());
    return out;
  };
  const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const headerAt = lines.findIndex((l) => /date/.test(norm(l)) && /(montant|debit|credit)/.test(norm(l)));
  if (headerAt < 0) return { ops: [], balance: null };
  const head = split(lines[headerAt]).map(norm);
  const find = (...words) => head.findIndex((h) => words.some((w) => h.includes(w)));
  const iDate = head.findIndex((h) => h.includes('date') && h.includes('op')) >= 0 ? head.findIndex((h) => h.includes('date') && h.includes('op')) : find('date');
  const iLabel = find('libelle', 'operation', 'description', 'intitule');
  const iAmount = find('montant');
  const iDebit = find('debit'), iCredit = find('credit');
  const ops = [];
  for (const line of lines.slice(headerAt + 1)) {
    const cells = split(line);
    const date = bankDate(cells[iDate]);
    if (!date) continue;
    let cents = iAmount >= 0 ? bankCents(cells[iAmount]) : null;
    if (cents === null && (iDebit >= 0 || iCredit >= 0)) {
      const debit = bankCents(cells[iDebit]), credit = bankCents(cells[iCredit]);
      if (debit) cents = -Math.abs(debit); else if (credit) cents = Math.abs(credit);
    }
    if (cents === null || cents === 0) continue;
    ops.push({ date, cents, label: (iLabel >= 0 ? cells[iLabel] : '').replace(/\s+/g, ' ') || 'Opération' });
  }
  return { ops, balance: null };
}
function parseBankFile(text) {
  let parsed;
  if (/<OFX>|<STMTTRN>/i.test(text)) parsed = parseOfx(text);
  else if (/^!Type:/im.test(text)) parsed = { ...parseQif(text), card: /^!Type:\s*CCard/im.test(text) };
  else parsed = parseCsv(text);
  parsed.card = !!parsed.card;
  // Sans balise explicite : un relevé dont presque toutes les lignes sont des paiements carte est celui de la carte.
  const cardLike = parsed.ops.filter((o) => /\b(CB|CARTE|PAIEMENT PAR CARTE)\b/i.test(o.label)).length;
  if (!parsed.card && parsed.ops.length >= 3 && cardLike >= 0.9 * parsed.ops.length) parsed.card = true;
  return parsed;
}

/** Solde attendu par Kompte à la fin d'un jour donné (ce qui a déjà touché le compte). */
function balanceAt(day) {
  const now = getBalance();
  if (now === null) return null;
  const today = todayIso();
  if (day >= today) return now;
  let after = 0;
  for (const e of balanceEvents(addDays(day, 1), addDays(today, 1))) after += signed(e);
  return now - after;
}
// Mots sans valeur pour reconnaître une opération (ajoutés par la banque) = BANK_NOISE du PC.
const BANK_NOISE = new Set(['cb', 'carte', 'paiement', 'par', 'prlv', 'prelevement', 'sepa', 'vir', 'virement', 'achat', 'de', 'du',
  'des', 'la', 'le', 'les', 'et', 'en', 'au', 'aux', 'fr', 'france', 'sa', 'sas', 'sarl', 'www', 'com',
  'facture', 'recu', 'emis', 'faveur', 'ref', 'operation']);
/** Mots significatifs d'un libellé : minuscules, sans accent ni chiffre (= label_words du PC). */
function labelWords(text) {
  const plain = String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return new Set((plain.match(/[a-z]+/g) || []).filter((w) => w.length >= 3 && !BANK_NOISE.has(w)));
}
/** Nombre de mots du libellé Kompte retrouvés dans celui de la banque (début de mot accepté dès 4 lettres). */
function labelScore(bank, kompte) {
  const words = [...labelWords(bank)];
  let n = 0;
  for (const w of labelWords(kompte)) {
    if (words.some((x) => x === w || (w.length >= 4 && x.length >= 4 && (x.startsWith(w) || w.startsWith(x))))) n += 1;
  }
  return n;
}
/** Associe chaque opération du relevé à une ligne de Kompte (= _pair du PC), en trois passes :
    1. même montant, dates à 4 jours près (le libellé départage, puis la date la plus proche) ;
    2. même montant et libellé ressemblant, jusqu'à 31 jours d'écart (note 'date') ;
    3. libellé ressemblant, dates à 4 jours près, montant différent (amountDiff).
    Les lignes de secours (spare) ne servent qu'aux passes 1 et 2. */
function pairBank(ops, lines, spare = []) {
  const dayDiff = (a, b) => Math.round(Math.abs((Date.parse(a) - Date.parse(b)) / 86400000));
  const best = (pool, free, op, maxGap, same = true, needLabel = false) => {
    let found = -1, foundKey = null;
    for (const i of free) {
      const line = pool[i];
      if (same && line.cents !== op.cents) continue;
      if (!same && (line.cents === op.cents || (line.cents < 0) !== (op.cents < 0))) continue;
      const g = dayDiff(line.date, op.date);
      if (g > maxGap) continue;
      let score = labelScore(op.label, line.label);
      if (line.card && /\b(carte|cb)\b/i.test(op.label)) score += 1; // prélèvement mensuel de la carte
      if (needLabel && !score) continue;
      const key = [-score, g, Math.abs(line.cents - op.cents)];
      const less = foundKey === null || key[0] < foundKey[0] || (key[0] === foundKey[0] && (key[1] < foundKey[1]
        || (key[1] === foundKey[1] && key[2] < foundKey[2])));
      if (less) { found = i; foundKey = key; }
    }
    return found;
  };
  const free = new Set(lines.map((_, i) => i)), freeSpare = new Set(spare.map((_, i) => i));
  const matched = [], rescued = [], amountDiff = [], bankOnly = [];
  let waiting = [...ops].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const [maxGap, needLabel, note] of [[4, false, null], [31, true, 'date']]) {
    const left = [];
    for (const op of waiting) {
      let i = best(lines, free, op, maxGap, true, needLabel);
      if (i >= 0) { free.delete(i); matched.push({ bank: op, kompte: lines[i], note }); continue; }
      i = best(spare, freeSpare, op, maxGap, true, needLabel);
      if (i >= 0) { freeSpare.delete(i); rescued.push({ bank: op, kompte: spare[i], note }); } else left.push(op);
    }
    waiting = left;
  }
  for (const op of waiting) {
    const i = best(lines, free, op, 4, false, true);
    if (i >= 0) { free.delete(i); amountDiff.push({ bank: op, kompte: lines[i] }); } else bankOnly.push(op);
  }
  return { matched, rescued, amountDiff, bankOnly, free };
}
const byBankDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
/** Rapproche les relevés et Kompte (= match_bank du PC). Relevé du compte : les achats carte d'un même prélèvement
    forment une seule ligne, comme à la banque. Relevé de la carte à débit différé : achat par achat, à la date de l'achat ;
    une dépense non cochée « carte » peut y être retrouvée (unmarked). */
function matchBank(ops, cardOps = []) {
  const result = { account: null, card: null };
  let paidByCard = new Set();
  if (cardOps.length) {
    const dates = cardOps.map((o) => o.date).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const lines = [], spare = [];
    for (const e of occurrences(addDays(from, -32), addDays(to, 32))) {
      const line = { date: e.due, cents: signed(e), label: e.row.title, row: e.row };
      if (isCard(e.row)) lines.push(line);
      else if (e.row.id > 0 && !e.row.received && e.row.vers_compte_id == null && !isSavings(e.row.category, e.row.kind)) spare.push(line);
    }
    const p = pairBank(cardOps, lines, spare);
    paidByCard = new Set(p.rescued.map((u) => `${u.kompte.row.id}|${u.kompte.date}`));
    result.card = { from, to, matched: p.matched, unmarked: p.rescued, amountDiff: p.amountDiff, bankOnly: p.bankOnly,
      kompteOnly: [...p.free].map((i) => lines[i]).filter((l) => l.date >= from && l.date <= to).sort(byBankDate) };
  }
  if (ops.length) {
    const dates = ops.map((o) => o.date).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const lines = [], cards = {};
    for (const e of balanceEvents(addDays(from, -32), addDays(to, 32))) {
      const debit = debitDate(e.row, e.due);
      if (isCard(e.row)) {
        const c = cards[debit] = cards[debit] || { date: debit, cents: 0, label: `Relevé carte du ${frDate(debit)}`, card: true };
        c.cents += signed(e);
      } else if (!paidByCard.has(`${e.row.id}|${e.due}`)) {
        lines.push({ date: debit, cents: signed(e), label: e.row.title, row: e.row });
      }
    }
    lines.push(...Object.values(cards));
    const p = pairBank(ops, lines);
    const left = [...p.free].map((i) => lines[i]).filter((l) => l.date >= from && l.date <= to).sort(byBankDate);
    // Retrouvée à la banque entre-temps : la marque « pas encore passé » ne sert plus.
    const found = new Set([...p.matched, ...p.amountDiff].map((m) => checkKey(m.kompte)));
    for (const key of Object.keys(checkState.notYet)) if (found.has(key)) delete checkState.notYet[key];
    result.account = { from, to, matched: p.matched, amountDiff: p.amountDiff, bankOnly: p.bankOnly,
      kompteOnly: left.filter((l) => !checkState.notYet[checkKey(l)]),
      notYet: left.filter((l) => checkState.notYet[checkKey(l)]) };
  }
  return result;
}

/** État du compte la veille du début du mois prochain (= bank_projection du PC), d'après le solde de la banque
    aujourd'hui et l'en-cours de la carte à débit différé (positif ; null = celui de Kompte). */
function bankProjection(bank, card = null, bankDay = null) {
  const today = todayIso(), tomorrow = addDays(today, 1);
  // Jour du solde de la banque (relevé de la veille, par ex.) : ce qui se passe après dans Kompte est encore à venir pour elle.
  const day = bankDay && bankDay < today ? bankDay : today;
  const periodEnd = monthPeriod(currentMonth())[1];
  let plannedIn = 0, plannedOut = 0;
  for (const e of balanceEvents(addDays(day, 1), periodEnd)) {
    // Achat carte déjà fait mais pas encore prélevé : compté dans l'en-cours carte.
    if (isCard(e.row) && e.due <= today && debitDate(e.row, e.due) > today) continue;
    if (e.row.kind === 'Revenu') plannedIn += e.amount; else plannedOut += e.amount;
  }
  const pending = pendingByDate().map(([d, v]) => [d, v]);
  const cardKompte = -pending.reduce((s, [, v]) => s + v, 0);
  const conf = cardConf(state.compte);
  let gapCard = null;
  if (card !== null && conf) {
    gapCard = card - cardKompte;
    if (pending.length) pending[0][1] -= gapCard;
    else if (card) pending.push([cardDebit(conf, today), -card]);
  }
  const cardIn = pending.filter(([d]) => d < periodEnd).reduce((s, [, v]) => s + v, 0);
  const cardAfter = pending.filter(([d, v]) => d >= periodEnd && v);
  const notYet = notYetSum(day); // passé pour Kompte, pas encore à la banque : encore à venir pour elle
  const end = bank + plannedIn - plannedOut + cardIn + notYet;
  const balance = getBalance();
  let kompteEnd = null;
  if (balance !== null) {
    kompteEnd = balance + pendingByDate().filter(([d]) => d < periodEnd).reduce((s, [, v]) => s + v, 0);
    for (const e of balanceEvents(tomorrow, periodEnd)) {
      if (isCard(e.row) && e.due <= today) continue;
      kompteEnd += signed(e);
    }
  }
  const kompteAt = balance === null ? null : balanceAt(day); // Kompte le jour du solde de la banque
  return { day: addDays(periodEnd, -1), bankDay: day, end, bank, plannedIn, plannedOut, cardIn, cardAfter, kompteEnd, notYet,
           kompteBalance: kompteAt, gapBalance: kompteAt === null ? null : bank - (kompteAt - notYet), gapCard, cardKompte };
}

function checkLine(date, label, cents, extra = '') {
  return `<div class="row static"><span class="body"><span class="title">${esc(label)}</span>
      <span class="sub">${frDate(date)}${extra}</span></span>
      <span class="amount ${cents >= 0 ? 'plus' : 'minus'}">${cents >= 0 ? '+' : ''}${euro(cents)}</span></div>`;
}
const signedEuro = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${euro(Math.abs(v))}`;

function projectionHtml() {
  const st = checkState;
  if (!st.bank) return '';
  let bank, card = null;
  try {
    bank = parseAmount(st.bank);
    if (st.card && cardConf(state.compte)) card = Math.abs(parseAmount(st.card));
  } catch (e) { return '<p class="error-text">Montant non compris.</p>'; }
  const p = bankProjection(bank, card, checkBankDay());
  const late = p.bankDay < todayIso();
  const detail = [`Solde à la banque ${late ? `le ${frDate(p.bankDay)}` : 'aujourd’hui'} : ${euro(p.bank)}`];
  if (p.plannedIn || p.plannedOut) detail.push(`${late ? `Dans Kompte depuis le ${frDate(addDays(p.bankDay, 1))} et prévu d’ici là` : 'Prévu dans Kompte d’ici là'} : +${euro(p.plannedIn)} de revenus, −${euro(p.plannedOut)} de dépenses`);
  if (roundupConf() && roundupConf().virtual && roundupPocket()) {
    detail.push(`Épargne virtuelle (arrondis) : ${euro(roundupPocket())}, restés sur le compte : la banque les compte, c’est normal`);
  }
  if (p.notYet) {
    const n = notYetLines().length;
    detail.push(`Pas encore passé à la banque (${n} opération${n > 1 ? 's' : ''}) : ${signedEuro(p.notYet)}`);
  }
  if (p.cardIn) detail.push(`Carte à débit différé prélevée avant : ${signedEuro(p.cardIn)}`);
  for (const [d, v] of p.cardAfter) detail.push(`Puis carte prélevée le ${frDate(d)} : ${signedEuro(v)} → ${euro(p.end + v)} (avant les opérations du nouveau mois)`);
  let cardLine = '';
  if (cardConf(state.compte)) {
    // Carte à débit différé : en-cours de la banque comparé à la somme des achats pas encore prélevés de Kompte.
    if (p.gapCard === null) cardLine = `<p class="hint">💳 <b>Carte : Kompte compte ${euro(p.cardKompte)} d’achats pas encore prélevés.</b> Tape l’en-cours affiché par la banque pour comparer.</p>`;
    else if (!p.gapCard) cardLine = `<p class="hint"><b style="color:var(--green)">💳 Carte : même en-cours que la banque (${euro(p.cardKompte)}) ✔</b></p>`;
    else cardLine = `<p class="hint"><b style="color:var(--orange)">💳 Carte : la banque compte ${euro(p.cardKompte + p.gapCard)}, Kompte ${euro(p.cardKompte)} → écart de ${signedEuro(p.gapCard)}.</b> `
      + (p.gapCard > 0 ? 'Un achat carte manque peut-être dans Kompte (ou n’est pas coché « carte »).' : 'Un achat carte est peut-être en trop dans Kompte.') + '</p>';
  }
  let compare;
  if (p.kompteEnd === null) compare = '<p class="hint">Renseigne le solde du compte sur l’accueil pour comparer avec Kompte.</p>';
  else {
    const gap = p.end - p.kompteEnd;
    if (!gap) compare = '<p class="hint"><b style="color:var(--green)">✔ Kompte prévoit exactement la même chose.</b></p>';
    else {
      const hints = [];
      if (p.gapBalance) hints.push(`${late ? `Solde du ${frDate(p.bankDay)}` : 'Solde du jour'} : la banque affiche ${euro(p.bank)}, Kompte ${euro(p.kompteBalance - p.notYet)}${p.notYet ? ' (sans ce qui n’est pas encore passé)' : ''} (${signedEuro(p.gapBalance)}). `
        + (p.gapBalance < 0 ? 'Une dépense manque peut-être dans Kompte.' : 'Un revenu manque peut-être, ou une dépense a été notée en trop.'));
      if (p.gapCard) hints.push(`En-cours carte : ${signedEuro(p.gapCard)} (voir ci-dessus).`);
      hints.push('Importe les relevés ci-dessous pour retrouver l’opération.');
      compare = `<p class="hint"><b style="color:var(--orange)">Kompte prévoit ${euro(p.kompteEnd)} : écart de ${signedEuro(gap)}</b><br>${hints.map(esc).join('<br>')}</p>`;
    }
  }
  return `<div class="check-projection">
      <p class="check-end ${p.end >= 0 ? 'good' : 'bad'}">Le ${frDate(p.day)} au soir : <b>${euro(p.end)}</b></p>
      <p class="hint">${detail.map(esc).join('<br>')}</p>${cardLine}${compare}${adjustHtml(p)}</div>`;
}

// ------------------------------------------------ ajuster Kompte après la vérification (= adjust_* du PC)
const ADJUST_TITLE = 'Ajustement vérification';
/** Écarts à corriger (= adjust_gaps du PC) : compte (banque − Kompte aujourd'hui, « pas encore passé » compris)
    et carte (en-cours banque − Kompte). [{part, gap, kind, amount, card, auto}] ; auto = ajustement automatique possible. */
function adjustGaps(p) {
  const out = [];
  if (p.kompteBalance !== null && p.gapBalance) {
    out.push({ part: 'account', gap: p.gapBalance, kind: p.gapBalance < 0 ? 'Dépense' : 'Revenu',
               amount: Math.abs(p.gapBalance), card: false, auto: true });
  }
  if (p.gapCard) {
    // Achat carte manquant : dépense cochée carte. Achat en trop : à corriger à la main (pas de revenu sur la carte).
    out.push({ part: 'card', gap: p.gapCard, kind: 'Dépense', amount: Math.abs(p.gapCard), card: true, auto: p.gapCard > 0 });
  }
  return out;
}
/** Garde-fou avant d'ajuster (= adjust_suspects du PC) : opérations de Kompte des 3 derniers jours (hors carte, pas déjà
    « pas encore passé ») dont la somme fait exactement l'écart du compte : sans doute pas encore passées à la banque.
    Le plus petit groupe possible (16 opérations au plus, les plus récentes). [] si rien ne colle. */
function adjustSuspects(g) {
  if (g.part !== 'account') return [];
  const today = checkBankDay(); // jour du solde de la banque
  const cands = balanceEvents(addDays(today, -3), addDays(today, 1))
    .filter((e) => !isCard(e.row) && debitDate(e.row, e.due) <= today)
    .map((e) => ({ date: debitDate(e.row, e.due), cents: signed(e), label: e.row.title, row: e.row }))
    .filter((l) => !checkState.notYet[checkKey(l)])
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.label < b.label ? -1 : a.label > b.label ? 1 : a.cents - b.cents))
    .slice(0, 16);
  let best = null;
  for (let mask = 1; mask < (1 << cands.length); mask += 1) {
    let sum = 0, size = 0;
    for (let i = 0; i < cands.length; i += 1) if (mask & (1 << i)) { sum += cands[i].cents; size += 1; }
    if (sum === -g.gap && (!best || size < best.size)) best = { mask, size };
  }
  return best ? cands.filter((_, i) => best.mask & (1 << i)) : [];
}
/** « Ongles (−75,00 €, 01 décembre 2026) + … » */
function suspectsText(list) {
  return list.map((l) => `${l.label} (${signedEuro(l.cents)}, ${frDate(l.date)})`).join(' + ');
}
/** Catégorie de l'ajustement automatique : « Divers », sinon la dernière catégorie ordinaire. */
function adjustCategory() {
  const plain = categories().filter((c) => !c.savings && !isCashCat(c.name));
  return (plain.find((c) => c.name === 'Divers') || plain[plain.length - 1] || { name: 'Divers' }).name;
}
function adjustHtml(p) {
  const gaps = adjustGaps(p);
  if (!gaps.length) return '';
  return `<div class="check-adjust"><h3 class="check-title">Ajuster Kompte</h3>${gaps.map((g) => `
      <p class="hint"><b>${g.part === 'card' ? '💳 Écart de la carte' : '🏦 Écart du compte'} : ${signedEuro(g.gap)}</b>
        ${g.part === 'card' ? (g.gap > 0 ? '(un achat carte manque dans Kompte)' : '(un achat carte est en trop dans Kompte)')
          : g.gap < 0 ? '(la banque a moins que Kompte : une dépense manque, ou un revenu est en trop)'
          : '(la banque a plus que Kompte : un revenu manque, ou une dépense est en trop)'}</p>
      ${(() => { const sus = adjustSuspects(g); return sus.length ? `<p class="hint"><b style="color:var(--orange)">💡 ${esc(suspectsText(sus))}
        = exactement l’écart.</b> Pas encore passé${sus.length > 1 ? 's' : ''} à la banque ?</p>
        <div class="actions adjust-actions"><button type="button" class="primary" data-adjust-notyet>⏳ Classer « pas encore prélevé »</button></div>` : ''; })()}
      <div class="actions adjust-actions">
        <button type="button" class="secondary" data-adjust-found="${g.part}">🔎 J’ai trouvé l’erreur</button>
        ${g.auto ? `<button type="button" class="secondary" data-adjust-auto="${g.part}">🤷 Pas trouvé : ajuster</button>` : ''}
      </div>`).join('')}</div>`;
}
/** Projection en cours de Vérifier (null si le solde de la banque n'est pas saisi ou illisible). */
function currentProjection() {
  if (!checkState.bank) return null;
  try {
    const card = checkState.card && cardConf(state.compte) ? Math.abs(parseAmount(checkState.card)) : null;
    return bankProjection(parseAmount(checkState.bank), card, checkBankDay());
  } catch (e) { return null; }
}
/** « J'ai trouvé l'erreur » : ajouter l'opération oubliée (préremplie) ou corriger une opération (Opérations). */
function adjustFoundSheet(g) {
  openSheet(`
    <h3>J’ai trouvé l’erreur</h3>
    <p class="hint" style="text-align:center;margin-top:0">${g.part === 'card' ? 'Écart de la carte' : 'Écart du compte'} : ${signedEuro(g.gap)}</p>
    <div class="actions" style="flex-direction:column">
      <button type="button" class="primary" data-adjust-add="${g.part}">➕ Ajouter l’opération oubliée</button>
      <button type="button" class="secondary" data-adjust-ops>✏️ Corriger ou supprimer une opération</button>
    </div>
    <p class="hint">Ajouter : ${g.kind === 'Dépense' ? 'une dépense' : 'un revenu'} de ${euro(g.amount)}${g.card ? ' payée par carte' : ''}, ${checkBankDay() < todayIso() ? `datée du ${frDate(checkBankDay())}, jour du solde de la banque` : 'datée d’aujourd’hui'} (modifiable).
      Corriger : ouvre les Opérations du mois pour retrouver celle qui est fausse ou en double.</p>
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="secondary" data-close>Annuler</button></div>`, async () => {});
}
/** « Je n'ai pas trouvé » : ajoute « Ajustement vérification » aujourd'hui et une note pour la prochaine fois. */
function adjustAutoSheet(g, p) {
  const cat = adjustCategory();
  const today = checkBankDay(); // l'écart est celui du jour du solde de la banque
  const signed = g.kind === 'Dépense' ? -g.amount : g.amount;
  const sus = adjustSuspects(g);
  openSheet(`
    <h3>Ajuster automatiquement</h3>
    ${sus.length ? `<p class="hint"><b style="color:var(--orange)">⚠️ Attends ! ${esc(suspectsText(sus))} font exactement l’écart.</b>
      ${sus.length > 1 ? 'Elles ne sont' : 'Elle n’est'} sans doute pas encore passée${sus.length > 1 ? 's' : ''} à la banque :
      ajuster les compterait deux fois quand ${sus.length > 1 ? 'elles passeront' : 'elle passera'}.</p>
    <div class="actions"><button type="button" class="primary" data-adjust-notyet>⏳ Classer « pas encore prélevé »</button></div>` : ''}
    <p class="hint">Kompte ajoute <b>« ${ADJUST_TITLE} »</b> : ${g.kind === 'Dépense' ? 'dépense' : 'revenu'} de <b>${euro(g.amount)}</b>
      (${esc(cat)}${g.card ? ', payée par carte' : ''}) ${today < todayIso() ? `datée du ${frDate(today)}, jour du solde de la banque` : 'datée d’aujourd’hui'}, et une note pour la prochaine vérification.</p>
    <label class="field" for="adj-note">Note (facultatif)</label>
    <textarea class="input" id="adj-note" rows="3" placeholder="Piste à revoir, opération suspecte…"></textarea>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="${sus.length ? 'secondary' : 'primary'}">${sus.length ? 'Ajuster quand même' : 'Ajuster'}</button>
    </div>`, async (form) => {
    const id = newId();
    await check(sb.from('items').insert({ id, compte_id: state.compte, title: ADJUST_TITLE, kind: g.kind, category: cat,
                                          total_cents: g.amount, first_date: today, installments: 1, frequency: 'Unique',
                                          vers_compte_id: null, created_at: utcStamp() }));
    const value = cardWithItem(id, g.card);
    if (value) await saveCard(value);
    const extra = form.querySelector('#adj-note').value.trim();
    const body = adjustNoteBody(g, p, signed) + (extra ? `\n${extra}` : '');
    const stamp = utcStamp();
    await check(sb.from('notes').insert({ id: newId(), compte_id: state.compte, title: `Vérification du ${frDate(today)}`, body,
                                          item_id: id, group_id: null, created_at: stamp, updated_at: stamp }));
  });
}
/** Texte de la note d'ajustement (= adjust_note_body du PC). */
function adjustNoteBody(g, p, signed) {
  const where = g.part === 'card'
    ? `en-cours carte : banque ${euro(p.cardKompte + p.gapCard)}, Kompte ${euro(p.cardKompte)}`
    : `banque ${euro(p.bank)}, Kompte ${euro(p.kompteBalance - p.notYet)}`;
  return `Écart de ${signedEuro(g.gap)} non trouvé (${where}). Ajusté automatiquement par « ${ADJUST_TITLE} » `
    + `(${signedEuro(signed)}). À revoir à la prochaine vérification.`;
}
/** Notes des vérifications précédentes du compte (les 3 dernières). */
function checkNotes() {
  return state.data.notes.filter((n) => /^Vérification du /.test(n.title || ''))
    .sort((a, b) => ((a.updated_at || '') < (b.updated_at || '') ? 1 : -1)).slice(0, 3);
}

// ------------------------------------------------ message « résumé de la semaine » (= week_* du PC)
const WEEK_JOKES = [["📣 Flash spécial du Ministère des Finances du Canapé !", "Fin de la transmission. Le ministre retourne sous son plaid."], ["🧾 Bonjour, ici ton compte en banque. Oui, il parle maintenant.", "Il retourne se taire jusqu’à la semaine prochaine. Promis."], ["🕵️ Rapport de l’inspecteur Kompte : l’enquête de la semaine est bouclée.", "Affaire classée. L’inspecteur va manger une gaufre (budgétée)."], ["🌦️ La météo de ton porte-monnaie, présentée par Kompte.", "Prochain bulletin dans une semaine. Prévoir un parapluie à euros."], ["🎙️ En direct du stade de la Banque de France (bon, de ton téléphone), voici le bilan !", "C’était Kompte au micro. À vous les studios !"], ["🐌 Pas de panique : ton résumé hebdo arrive, lentement mais sûrement.", "L’escargot comptable te salue et repart à 0,03 km/h."], ["🍕 Résumé de la semaine, découpé en parts égales :", "Aucune pizza n’a été maltraitée pendant ce calcul."], ["🧙 Le grand sorcier des chiffres a consulté sa boule de cristal (un tableur).", "La boule de cristal demande une mise à jour. Comme nous tous."], ["📦 Ta livraison hebdomadaire de vérité est arrivée. Signature non requise.", "Pas de frais de port. C’est toujours ça de gagné."], ["🦸 Super-Kompte a vérifié chaque centime. Sans cape : trop cher.", "Super-Kompte s’envole… vers le canapé."], ["📚 Nouveau chapitre de la grande saga « Où est passé mon argent ? »", "Suite au prochain épisode. Le scénariste est payé en arrondis."], ["🧘 Inspire… expire… voici tes comptes.", "Namasté. Et range doucement ta carte bleue."], ["🎁 Bonne nouvelle : ce message est gratuit. Voici le reste :", "Ce message n’est ni repris ni échangé."], ["🐿️ L’écureuil épargnant fait son rapport de noisettes.", "L’écureuil retourne cacher ses noisettes. Dans un livret, pas dans le jardin."], ["🚀 Houston, voici les chiffres de la mission « Semaine ».", "Houston, terminé. Aucun euro n’a été perdu dans l’espace."], ["🧑‍🍳 Recette de la semaine : un salaire, une pincée de dépenses, on laisse mijoter.", "À consommer avec modération, comme la carte bleue."], ["📰 EXCLUSIF : les comptes de la semaine enfin dévoilés !", "Journal garanti sans fausse nouvelle : les vrais chiffres suffisent."], ["🎲 On lance les dés… ah non, c’est de la comptabilité, c’est plus fiable.", "Merci d’avoir joué. La partie reprend lundi."], ["🐩 Le caniche a marché sur le clavier et a écrit ce résumé. Il est plutôt doué (et bien coiffé).", "Le caniche réclame une augmentation, payable en croquettes et en séances de toilettage."], ["🏰 Oyez, oyez ! Le trésorier royal présente l’état du trésor.", "Le trésorier se retire. Le dragon reprend la garde du coffre."], ["📱 Notification importante (pour une fois) :", "Tu peux reprendre le cours normal de ta vie."], ["🏋️ Séance de sport financier : aujourd’hui, on soulève des chiffres.", "Étirements conseillés avant d’ouvrir l’appli de la banque."], ["🎈 Ding ding ! C’est l’heure du point hebdo, et il est tout chaud.", "Point hebdo terminé. Tu peux applaudir, c’est gratuit."], ["🤖 Bip boup. Analyse terminée. Humains, voici vos sous.", "Bip. Le robot retourne compter les moutons (0,00 € par mouton)."]];
const WEEK_CAVEATS = ["⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le ticket froissé au fond de la poche compte aussi 😉).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (oui, le petit café aussi ☕).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (Kompte est fort, mais pas devin 🔮).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (la baguette de ce matin, elle, n’a pas oublié de coûter 🥖).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le distributeur de friandises a une très bonne mémoire 🍫).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (même la dépense « juste 2 € » est une vraie dépense 🙃).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (les tickets de caisse ne se rangent pas tout seuls dans Kompte 🧾).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (l’escargot comptable ne lit pas dans les pensées 🐌).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (une dépense oubliée, c’est une surprise… rarement bonne 🎁).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le parking aussi, il compte 🅿️).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (la carte bleue, elle, se souvient de tout 💳).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (les petits achats en ligne de minuit comptent aussi 🌙).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le resto entre copains n’est pas un mirage 🍝).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (si un achat a eu lieu et que personne ne l’a noté, il compte quand même 🌳).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le plein d’essence n’est pas un don de l’État ⛽).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (les courses « vite fait » finissent rarement vite faites 🛒).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le caniche ne paie pas encore son toilettage lui-même 🐩).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (la pharmacie ne fait pas encore crédit gratuit 💊).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le robot vérifie les chiffres, pas les poches de ton manteau 🤖).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (un cadeau oublié reste un cadeau payé 🎀).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (l’appli de livraison, elle, n’a rien oublié 🛵).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le marché du dimanche compte aussi, même payé en souriant 🥕).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le trésorier royal déteste les dépenses fantômes 👻).", "⚠️ Sous réserve que tu n’aies pas oublié de noter des dépenses ces 3 derniers jours (le pourboire aussi, même tout petit 🪙)."];
const WEEK_MOODS = {"good": ["😎 Verdict : ça respire ! Tu peux même regarder une vitrine sans transpirer.", "🌈 Verdict : le compte est de bonne humeur. Profites-en, sans tout fêter d’un coup.", "🥳 Verdict : belle semaine ! Le compte t’envoie un pouce levé."], "tight": ["😬 Verdict : c’est serré comme un jean après les fêtes. On reste sage jusqu’à la paie.", "🧮 Verdict : chaque euro compte, littéralement. Mode pâtes au beurre conseillé.", "🐢 Verdict : on avance doucement, mais on avance. Pas d’achat surprise d’ici la paie."], "red": ["🚨 Verdict : le compte est dans le rouge, comme une tomate gênée. On lève le pied !", "🧯 Verdict : petit incendie budgétaire, rien qu’on ne puisse éteindre. On serre la ceinture.", "🥶 Verdict : le compte a un peu froid. On évite les achats jusqu’à la paie."]};
/** La semaine (7 derniers jours, aujourd'hui compris) : dépenses, revenus, plus grosse dépense, catégorie, espèces. */
function weekStats() {
  const today = todayIso(), from = addDays(today, -6), end = addDays(today, 1);
  let out = 0, nOut = 0, inc = 0, nIn = 0;
  const cats = new Map(), spent = [];
  for (const e of occurrences(from, end)) {
    if (e.row.kind === 'Revenu') { inc += e.amount; nIn += 1; continue; }
    out += e.amount; nOut += 1; spent.push(e);
    cats.set(e.row.category, (cats.get(e.row.category) || 0) + e.amount);
  }
  spent.sort((a, b) => b.amount - a.amount || (a.due < b.due ? 1 : a.due > b.due ? -1 : 0) || (a.row.title < b.row.title ? -1 : 1));
  const top = [...cats].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || null;
  const cash = cashCategory() ? cashMoves(from, end).filter((e) => e.row.kind !== 'Revenu').reduce((t, e) => t + e.amount, 0) : 0;
  return { from, to: today, out, nOut, inc, nIn, big: spent.length ? { title: spent[0].row.title, amount: spent[0].amount } : null,
           top, cash };
}
/** Espèces : porte-monnaie (si le suivi a commencé) et reste du budget espèces du mois ; null sans suivi. */
function weekCash() {
  if (!cashCategory()) return null;
  const c = cashData();
  const { monthSpent, budgetTotal } = cashMonth(c);
  if (!c.start && !budgetTotal) return null;
  return { wallet: c.start ? cashState().inWallet : null, budget: budgetTotal, rest: budgetTotal - monthSpent };
}
/** Le message, prêt à copier. pick : numéro du style (0 à 23). */
function weekMessage(pick) {
  const L = [];
  const joke = WEEK_JOKES[pick % WEEK_JOKES.length];
  const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  const what = (list) => (list.length === 1 ? `${list[0].row.title}, le ${frDate(list[0].due)}`
    : `${list.length} opérations, dès le ${frDate(list[0].due)}`);
  const balance = getBalance();
  const cash = weekCash();
  const wallet = cash && cash.wallet !== null ? cash.wallet : null;
  // Retrait prévu : déjà retiré du disponible, il ira dans le porte-monnaie (seulement avec le suivi des espèces).
  const retraits = cash ? stillToCome().filter((e) => e.row.kind !== 'Revenu' && !e.row.received && isRetrait(e.row.category))
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.row.title < b.row.title ? -1 : 1)) : [];
  const retrait = retraits.reduce((t, e) => t + e.amount, 0);
  const receive = stillToReceive();
  let r = null;
  if (balance !== null) {
    const [free, until] = availableMoney(balance);
    const raw = rawAvailable(balance)[0];
    r = { free, until, planned: balance - raw, cushion: cushionNow() || 0, round: roundupNow() };
    // Tout compris : compte + espèces, toutes les dépenses prévues d'ici la fin du mois payées, revenus prévus reçus.
    r.total = balance - r.planned + retrait + (wallet || 0) + receive.total;
  }
  // 1. L'essentiel, en évidence.
  const bar = '━━━━━━━━━━━━━━━━━━';
  L.push(joke[0], '', bar, `💰 *CE QU’IL RESTE* · ${compteName(state.compte)}`);
  L.push(balance === null ? '🏦 Sur le compte : solde pas encore saisi dans Kompte' : `🏦 Sur le compte : *${euro(balance)}*`);
  if (wallet !== null) {
    const next = !retrait ? '' : retraits.length === 1 ? ` (+ ${euro(retrait)} à retirer le ${frDate(retraits[0].due)})`
      : ` (+ ${euro(retrait)} de retraits prévus)`;
    L.push(`💶 En espèces : *${euro(wallet)}*${next}`);
  }
  if (r) {
    L.push(`${r.free >= 0 ? '✅' : '🔴'} Disponible jusqu’au ${frDate(r.until)} : *${euro(r.free)}*`);
    if (r.cushion) L.push(`🛟 Coussin mis de côté : *${euro(r.cushion)}*`);
    L.push(`🧮 En tout, prélèvements et revenus prévus compris : *${euro(r.total)}*`);
  }
  L.push(bar, WEEK_CAVEATS[pick % WEEK_CAVEATS.length]);
  // 2. La semaine.
  const w = weekStats();
  L.push('', `📅 La semaine du ${frDate(w.from)} au ${frDate(w.to)}`);
  L.push(`• ${plural(w.nOut, 'dépense')} pour ${euro(w.out)}${w.nIn ? `, ${plural(w.nIn, 'revenu')} pour ${euro(w.inc)}` : ''}`);
  if (w.big) L.push(`• Plus grosse dépense : ${w.big.title} (${euro(w.big.amount)})`);
  if (w.top && w.nOut > 1) L.push(`• Catégorie championne : ${w.top[0]} (${euro(w.top[1])})`);
  if (w.cash) L.push(`• Payé en espèces : ${euro(w.cash)}`);
  // 3. La vérification.
  L.push('', '🏦 Vérification');
  const p = currentProjection();
  if (!p) L.push('• Pas faite cette fois-ci (le solde de la banque n’a pas été saisi).');
  else {
    if (p.kompteBalance === null) L.push(`• Banque : ${euro(p.bank)}`);
    else if (!p.gapBalance) L.push(`• Banque : ${euro(p.bank)} · Kompte : pile pareil ✔`);
    else L.push(`• Banque : ${euro(p.bank)} · Kompte : ${euro(p.kompteBalance - p.notYet)} → écart de ${signedEuro(p.gapBalance)}`);
    if (p.gapCard !== null) L.push(p.gapCard ? `• Carte : écart de ${signedEuro(p.gapCard)}` : '• Carte : même en-cours que la banque ✔');
    const ny = notYetLines().length;
    if (ny) L.push(`• ${plural(ny, 'opération')} pas encore passée${ny > 1 ? 's' : ''} à la banque (${signedEuro(p.notYet)})`);
  }
  const today = todayIso();
  const adj = state.data.items.filter((i) => i.title === ADJUST_TITLE && i.first_date === today)
    .reduce((t, i) => t + (i.kind === 'Revenu' ? i.total_cents : -i.total_cents), 0);
  if (adj) L.push(`• Ajusté aujourd’hui : ${signedEuro(adj)} (note laissée pour la prochaine fois)`);
  if (checkState.files.length) {
    const m = checkResult().account;
    if (m) L.push(`• Relevé : ${plural(m.matched.length, 'opération')} retrouvée${m.matched.length > 1 ? 's' : ''}, ${m.bankOnly.length} oubliée${m.bankOnly.length > 1 ? 's' : ''} dans Kompte, ${m.kompteOnly.length} pas à la banque`);
  }
  // 4. Le détail du reste.
  const detail = [];
  if (r) {
    if (r.planned) detail.push(`• Dépenses encore prévues d’ici le ${frDate(r.until)} : ${euro(r.planned)}`);
    if (r.round) detail.push(`• ${roundupConf() && roundupConf().virtual ? 'Épargne virtuelle (arrondis)' : 'Arrondis de côté'} : ${euro(r.round)}`);
  }
  if (cash && cash.budget) detail.push(cash.rest >= 0 ? `• Budget espèces du mois : reste ${euro(cash.rest)}` : `• Budget espèces du mois : dépassé de ${euro(-cash.rest)}`);
  if (retrait) detail.push(`• Retrait prévu : ${euro(retrait)} (${what(retraits)}) : déjà enlevé du disponible, il ira dans les espèces`);
  if (receive.total) {
    detail.push(`• Revenus à recevoir : +${euro(receive.total)} (${what(receive.events)}) : pas comptés dans le disponible`);
  }
  if (r) detail.push(`→ En tout = compte${wallet !== null ? ' + espèces' : ''} − dépenses prévues${retrait ? ' (le retrait reste dans les espèces)' : ''}${receive.total ? ' + revenus à recevoir' : ''}`);
  if (detail.length) L.push('', '🔎 Le détail', ...detail);
  const mood = !r ? 'tight' : r.free >= 10000 ? 'good' : r.free >= 0 ? 'tight' : 'red';
  L.push('', WEEK_MOODS[mood][pick % 3], joke[1]);
  return L.join('\n');
}
/** Style suivant, jamais le même que la dernière fois (gardé sur ce téléphone). */
function nextJoke() {
  let last = -1;
  try { last = Number(localStorage.getItem('kompte-joke')); } catch (e) { /* rien */ }
  let pick = Math.floor(Math.random() * WEEK_JOKES.length);
  if (pick === last) pick = (pick + 1) % WEEK_JOKES.length;
  try { localStorage.setItem('kompte-joke', String(pick)); } catch (e) { /* rien */ }
  return pick;
}
function weekSheet() {
  const text = weekMessage(nextJoke());
  openSheet(`
    <h3>Résumé de la semaine</h3>
    <textarea class="input" id="week-text" rows="16">${esc(text)}</textarea>
    <p class="hint">Modifiable avant de le copier. « Autre blague » change le ton.</p>
    <p class="error-text"></p>
    <div class="actions" style="flex-wrap:wrap">
      <button type="button" class="secondary" id="week-again">🎲 Autre blague</button>
      ${navigator.share ? '<button type="button" class="secondary" id="week-share">Partager</button>' : ''}
      <button type="button" class="primary" id="week-copy">📋 Copier</button>
      <button type="button" class="secondary" data-close>Fermer</button>
    </div>`, async () => {});
}

/** Opérations d'un relevé qui concernent le mois en cours (= bank_scope du PC) : les banques envoient souvent deux mois.
    Compte : datées dans la période du mois. Carte : relevés entiers dont un achat ou le prélèvement tombe dans la période. */
function bankScope(ops, card = false) {
  const [start, end] = monthPeriod(currentMonth());
  const conf = cardConf(state.compte);
  if (!card || !conf) return ops.filter((o) => start <= o.date && o.date < end);
  const cycles = new Set(ops.map((o) => [o.date, cardDebit(conf, o.date)])
    .filter(([d, debit]) => (start <= d && d < end) || (start <= debit && debit < end)).map(([, debit]) => debit));
  return ops.filter((o) => cycles.has(cardDebit(conf, o.date)));
}
/** Par relevé de la carte : total des achats à la banque et dans Kompte (achats déjà faits) = card_cycle_totals du PC. */
function cardCycleTotals(cardOps) {
  const conf = cardConf(state.compte);
  if (!conf || !cardOps.length) return [];
  const totals = {};
  for (const o of cardOps) { const d = cardDebit(conf, o.date); (totals[d] = totals[d] || [0, 0])[0] -= o.cents; }
  const dates = cardOps.map((o) => o.date).sort(), today = todayIso();
  for (const e of occurrences(addDays(dates[0], -40), addDays(dates[dates.length - 1], 40))) {
    const d = isCard(e.row) && e.due <= today ? cardDebit(conf, e.due) : null;
    if (d && totals[d]) totals[d][1] -= signed(e);
  }
  return Object.keys(totals).sort().map((d) => [d, totals[d][0], totals[d][1]]);
}

/** Ligne de Kompte dans Vérifier : ouvrable si c'est une transaction (pas un montant fixe ni un total carte). */
function kompteLine(l, extra) {
  const amount = `<span class="amount ${l.cents >= 0 ? 'plus' : 'minus'}">${l.cents >= 0 ? '+' : ''}${euro(l.cents)}</span>`;
  return l.row && l.row.id > 0
    ? `<button type="button" class="row" data-item="${l.row.id}" data-due="${l.date}"><span class="body"><span class="title">${esc(l.label)}</span><span class="sub">${frDate(l.date)}${extra}</span></span>${amount}</button>`
    : checkLine(l.date, l.label, l.cents, extra);
}
/** Ligne de Kompte avec un bouton (Vérifier) : ouvrable si c'est une transaction ou un montant fixe. */
function checkRow(l, extra, button) {
  const amount = `<span class="amount ${l.cents >= 0 ? 'plus' : 'minus'}">${l.cents >= 0 ? '+' : ''}${euro(l.cents)}</span>`;
  const body = `<span class="body"><span class="title">${esc(l.label)}</span><span class="sub">${frDate(l.date)}${extra}</span></span>`;
  const open = l.row && l.row.id > 0 ? ` data-item="${l.row.id}" data-due="${l.date}"` : '';
  return `<div class="row${open ? '' : ' static'}"${open}>${body}${amount}${button}</div>`;
}
function checkSection(r, kind, cardOps = []) {
  const card = kind === 'card';
  const n = r.matched.length + (r.unmarked ? r.unmarked.length : 0);
  const moved = r.matched.filter((m) => m.note === 'date');
  let gapLine = '';
  const files = checkState.files.filter((f) => f.card === card && f.balance);
  if (!card && files.length && getBalance() !== null) {
    const bal = files.map((f) => f.balance).sort((a, b) => ((a.date || '') < (b.date || '') ? 1 : -1))[0];
    const day = bal.date || todayIso();
    const gap = bal.cents - (balanceAt(day) - notYetSum(day));
    gapLine = `<span class="${gap ? 'bad' : 'good'}">${gap ? `Écart de solde au ${frDate(day)} : ${gap > 0 ? '+' : ''}${euro(gap)}` : 'Solde identique à la banque ✔'}</span>`;
  }
  const cycles = card ? cardCycleTotals(cardOps).map(([d, bank, kompte]) => {
    const gap = bank - kompte;
    return `<span class="${gap ? 'warn' : 'good'}"><b>Prélèvement du ${frDate(d)} : banque ${euro(bank)} · Kompte ${euro(kompte)}${gap ? ` → écart de ${signedEuro(gap)}` : ' ✔'}</b></span>`;
  }).join('') : '';
  return `
      <div class="check-summary">
        <span><b>${card ? '💳 Relevé de la carte' : '🏦 Relevé du compte'}</b> · du ${frDate(r.from)} au ${frDate(r.to)}</span>
        <span>✔ ${n} opération${n > 1 ? 's' : ''} retrouvée${n > 1 ? 's' : ''}</span>
        ${moved.length ? `<span class="warn">📅 dont ${moved.length} à une autre date dans Kompte (même montant et libellé)</span>` : ''}
        ${r.amountDiff.length ? `<span class="warn">≠ ${r.amountDiff.length} avec un montant différent</span>` : ''}
        <span class="${r.bankOnly.length ? 'warn' : ''}">➕ ${r.bankOnly.length} à la banque, pas dans Kompte</span>
        <span class="${r.kompteOnly.length ? 'warn' : ''}">⚠ ${r.kompteOnly.length} dans Kompte, pas à la banque</span>
        ${r.notYet && r.notYet.length ? `<span>⏳ ${r.notYet.length} pas encore passée${r.notYet.length > 1 ? 's' : ''} à la banque (${signedEuro(r.notYet.reduce((t, l) => t + l.cents, 0))})</span>` : ''}
        ${r.unmarked && r.unmarked.length ? `<span class="warn">💳 ${r.unmarked.length} payée${r.unmarked.length > 1 ? 's' : ''} par carte, pas cochée « carte » dans Kompte</span>` : ''}
        ${cycles}
        ${gapLine}
      </div>
      ${r.unmarked && r.unmarked.length ? `<h3 class="check-title">Payé par carte, pas coché « carte »</h3>
        <p class="note">Sans la coche, Kompte l’enlève du solde le jour de l’achat au lieu du jour du prélèvement.</p>
        <div class="list">${r.unmarked.map((m, i) => `<div class="row static"><span class="body"><span class="title">${esc(m.kompte.label)}</span>
          <span class="sub">${frDate(m.kompte.date)} · banque : ${esc(m.bank.label)}</span></span>
          <span class="amount minus">${euro(m.kompte.cents)}</span>
          <button type="button" class="mini" data-bank-mark="${i}">💳 Cocher</button></div>`).join('')}</div>` : ''}
      ${r.amountDiff.length ? `<h3 class="check-title">Même opération, montant différent</h3>
        <p class="note">Libellé et date proches, mais pas le même montant : touche-la pour corriger Kompte.</p>
        <div class="list wrap-sub">${r.amountDiff.map((m) => kompteLine(m.kompte, ` · banque : <b>${m.bank.cents >= 0 ? '+' : ''}${euro(m.bank.cents)}</b> (écart ${m.bank.cents - m.kompte.cents > 0 ? '+' : ''}${euro(m.bank.cents - m.kompte.cents)}) le ${frDate(m.bank.date)} · ${esc(m.bank.label)}`)).join('')}</div>` : ''}
      ${moved.length ? `<h3 class="check-title">Retrouvées à une autre date</h3>
        <p class="note">Même montant et libellé ressemblant, mais pas la même date : touche-la pour corriger la date dans Kompte si besoin.</p>
        <div class="list wrap-sub">${moved.map((m) => kompteLine(m.kompte, ` · banque : <b>le ${frDate(m.bank.date)}</b> · ${esc(m.bank.label)}`)).join('')}</div>` : ''}
      ${r.bankOnly.length ? `<h3 class="check-title">À la banque, pas dans Kompte</h3>
        <div class="list">${r.bankOnly.map((o, i) => `<div class="row static"><span class="body"><span class="title">${esc(o.label)}</span>
          <span class="sub">${frDate(o.date)}</span></span>
          <span class="amount ${o.cents >= 0 ? 'plus' : 'minus'}">${o.cents >= 0 ? '+' : ''}${euro(o.cents)}</span>
          <button type="button" class="mini" data-bank-add="${kind}:${i}">+ Ajouter</button></div>`).join('')}</div>` : ''}
      ${r.kompteOnly.length ? `<h3 class="check-title">Dans Kompte, pas à la banque</h3>
        <p class="note">Oubli, doublon, ou opération pas encore passée à la banque : touche-la pour la vérifier.</p>
        <div class="list">${r.kompteOnly.map((l) => {
          const extra = l.row && l.row.id > 0 ? (card ? ' · achat carte' : '')
            : l.card ? ' · achats carte (importe le relevé de la carte pour le détail)' : ' · montant fixe';
          const mark = !card && l.date <= todayIso()
            ? `<button type="button" class="mini" data-not-yet="${esc(checkKey(l))}">⏳ Pas encore ${l.cents < 0 ? 'prélevé' : 'reçu'}</button>` : '';
          return checkRow(l, extra, mark);
        }).join('')}</div>` : ''}
      ${r.notYet && r.notYet.length ? `<h3 class="check-title">Pas encore passé à la banque</h3>
        <p class="note">Compté comme à venir dans la vérification (écart de solde, fin du mois). Rien n’est changé dans Kompte.</p>
        <div class="list">${r.notYet.map((l) => checkRow(l, l.row && l.row.id > 0 ? '' : l.card ? ' · achats carte' : ' · montant fixe',
          `<button type="button" class="mini" data-not-yet-undo="${esc(checkKey(l))}">Annuler</button>`)).join('')}</div>` : ''}
      ${r.matched.length ? `<details class="check-ok"><summary>Voir les ${r.matched.length} opérations retrouvées</summary>
        <div class="list">${r.matched.map((m) => checkLine(m.bank.date, m.kompte.label, m.bank.cents, ` · banque : ${esc(m.bank.label)}`)).join('')}</div></details>` : ''}`;
}
/** Opérations des relevés gardées : celles du mois en cours, sauf si « Tout voir ». */
function checkOps() {
  const ops = checkState.files.filter((f) => !f.card).flatMap((f) => f.ops);
  const cardOps = checkState.files.filter((f) => f.card).flatMap((f) => f.ops);
  if (checkState.allMonths) return { ops, cardOps, hidden: 0 };
  const kept = bankScope(ops), keptCard = bankScope(cardOps, true);
  return { ops: kept, cardOps: keptCard, hidden: ops.length + cardOps.length - kept.length - keptCard.length };
}
function checkResult() {
  const { ops, cardOps } = checkOps();
  return matchBank(ops, cardOps);
}

function renderCheck() {
  if (checkState.compte !== state.compte) Object.assign(checkState, { compte: state.compte, files: [], error: '', bank: '', bankDay: '', card: '', allMonths: false, notYet: {} });
  const st = checkState;
  const conf = cardConf(state.compte);
  let result = '';
  if (st.error) result = `<p class="error-text" style="text-align:center">${esc(st.error)}</p>`;
  if (st.files.length) {
    const { ops, cardOps, hidden } = checkOps();
    if (hidden || st.allMonths) {
      const [start, end] = monthPeriod(currentMonth());
      result += `<p class="hint">${st.allMonths ? 'Toutes les opérations des relevés.'
        : `Seulement le mois en cours (du ${frDate(start)} au ${frDate(addDays(end, -1))}) : ${hidden} opération${hidden > 1 ? 's' : ''} des mois précédents ignorée${hidden > 1 ? 's' : ''}.`}
        <button type="button" class="chip" id="c-all">${st.allMonths ? 'Mois en cours seulement' : 'Tout voir'}</button></p>`;
    }
    if (!ops.length && !cardOps.length) result += '<p class="empty">Aucune opération du mois en cours dans ces relevés.</p>';
    else {
      const r = matchBank(ops, cardOps);
      if (r.account) result += checkSection(r.account, 'account');
      if (r.card) result += checkSection(r.card, 'card', cardOps);
    }
  }
  const files = st.files.map((f, i) => {
    const dates = f.ops.map((o) => o.date).sort();
    return `<div class="row static check-file"><span class="body"><span class="title">${f.card ? '💳' : '🏦'} ${esc(f.name)}</span>
      <span class="sub">${f.card ? 'Relevé de la carte' : 'Relevé du compte'} · ${f.ops.length} opérations · du ${frDate(dates[0])} au ${frDate(dates[dates.length - 1])}</span></span>
      ${conf ? `<button type="button" class="mini" data-bank-flip="${i}">${f.card ? 'C’est le compte' : 'C’est la carte'}</button>` : ''}
      <button type="button" class="mini" data-bank-drop="${i}" aria-label="Retirer">✕</button></div>`;
  }).join('');
  view.innerHTML = `
    <h2>Vérifier avec la banque</h2>
    ${checkNotes().length ? `<label class="field">📝 Notes des vérifications précédentes</label>
    <div class="list">${checkNotes().map((n) => `<button type="button" class="row" data-note="${n.id}"><span class="body"><span class="title">${esc(n.title)}</span>
      <span class="sub">${esc(n.body)}</span></span></button>`).join('')}</div>` : ''}
    <label class="field">Où en sera ton compte à la fin du mois ?</label>
    <p class="hint">Recopie ce que ta banque affiche (ou importe ton relevé : son solde est repris avec sa date) : Kompte y ajoute les opérations prévues jusqu’au début du mois prochain.</p>
    <label class="field" for="c-balance">Solde du compte (€)</label>
    <input class="input big" id="c-balance" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${esc(st.bank)}">
    <label class="field" for="c-bank-day">Ce solde est celui du</label>
    <input class="input" type="date" id="c-bank-day" max="${todayIso()}" value="${checkBankDay()}">
    ${checkBankDay() < todayIso() ? `<p class="hint">Solde du ${frDate(checkBankDay())} : les opérations de Kompte d’après cette date
      (jusqu’à aujourd’hui) sont comptées comme pas encore passées à la banque.</p>` : ''}
    ${conf ? `<label class="field" for="c-card">En-cours carte à débit différé (€)</label>
    <input class="input big" id="c-card" inputmode="decimal" autocomplete="off" placeholder="achats pas encore prélevés" value="${esc(st.card)}">` : ''}
    <button type="button" class="primary wide" id="c-compare">Calculer</button>
    <div id="c-projection">${projectionHtml()}</div>
    <button type="button" class="secondary wide" id="c-week">😄 Résumé de la semaine (message à partager)</button>
    <label class="field">Importer les relevés de la banque</label>
    <p class="hint">Sur le site de ta banque, télécharge tes opérations (format OFX de préférence, sinon CSV ou QIF),
      puis choisis le fichier ici.${conf ? ' Avec la carte à débit différé, importe aussi le relevé de la carte : ses achats sont retrouvés un par un, et le prélèvement mensuel sur le relevé du compte.' : ''}
      Rien n’est enregistré par l’import.</p>
    <label class="secondary wide file-btn">Choisir des fichiers…
      <input type="file" id="c-file" multiple accept=".ofx,.qfx,.qif,.csv,.txt,application/x-ofx,text/csv" hidden></label>
    ${files ? `<div class="list">${files}</div>` : ''}
    ${result}`;
}

/** Fin du mois : solde (et en-cours carte) tapés par l'utilisateur. */
function compareBalance() {
  checkState.bank = ($('#c-balance') || { value: '' }).value.trim();
  const day = ($('#c-bank-day') || { value: '' }).value;
  checkState.bankDay = /^\d{4}-\d{2}-\d{2}$/.test(day) && day < todayIso() ? day : '';
  checkState.card = ($('#c-card') || { value: '' }).value.trim();
  const out = $('#c-projection');
  if (out) out.innerHTML = projectionHtml();
}

/** Solde du relevé repris dans « fin du mois » s'il date d'hier ou d'aujourd'hui (= _prefill_check du PC). */
function prefillCheck(parsed) {
  const bal = parsed.balance;
  if (!bal || (bal.date || '') < addDays(todayIso(), -1)) return;
  const key = parsed.card ? 'card' : 'bank';
  if (!checkState[key]) {
    checkState[key] = amountText(parsed.card ? Math.abs(bal.cents) : bal.cents);
    // Solde du compte daté du relevé (souvent la veille) : les opérations de Kompte d'après comptent comme à venir.
    if (!parsed.card) checkState.bankDay = bal.date < todayIso() ? bal.date : '';
  }
}

async function importBankFiles(list) {
  checkState.error = '';
  const conf = cardConf(state.compte);
  for (const file of list) {
    try {
      const parsed = parseBankFile(await readBankFile(file));
      if (!parsed.ops.length) {
        checkState.error = `${file.name} : aucune opération trouvée. Essaie le format OFX, ou envoie-moi un exemple.`;
        continue;
      }
      checkState.files = checkState.files.filter((f) => f.name !== file.name);
      checkState.files.push({ name: file.name, ops: parsed.ops, balance: parsed.balance, card: !!conf && parsed.card });
      prefillCheck(parsed);
    } catch (e) {
      checkState.error = `${file.name} : fichier illisible.`;
    }
  }
  render();
}

/** Enregistre le réglage « card » (partagé avec le PC). */
async function saveCard(value) {
  state.all.kv.card = value;
  await check(sb.from('kv_settings').upsert({ key: 'card', value }, { onConflict: 'user_id,key' }));
}
/** Le réglage « card » avec cette transaction marquée (ou non) comme payée par carte. */
function cardWithItem(itemId, paid) {
  const raw = (state.all.kv.card && typeof state.all.kv.card === 'object') ? state.all.kv.card : {};
  const mine = raw[state.compte];
  if (!mine) return null;
  const items = new Set((mine.items || []).map(Number));
  if (items.has(itemId) === paid) return null;
  if (paid) items.add(itemId); else items.delete(itemId);
  return { ...raw, [state.compte]: { ...mine, items: [...items].sort((a, b) => a - b) } };
}
/** Le réglage « card » avec ce montant fixe payé par carte à partir du mois since (AAAA-MM), ou plus du tout (since null)
    (= set_card_group du PC). */
function cardWithGroup(groupId, since) {
  const raw = (state.all.kv.card && typeof state.all.kv.card === 'object') ? state.all.kv.card : {};
  const mine = raw[state.compte];
  if (!mine) return null;
  const groups = Object.fromEntries(cardGroups(mine.groups));
  if ((groups[groupId] || null) === since) return null;
  if (since) groups[groupId] = since; else delete groups[groupId];
  return { ...raw, [state.compte]: { ...mine, groups } };
}

/** Résultat d'une ligne de note finissant par « = » : mêmes règles que quick_calc() du PC. */
function quickCalc(line) {
  const match = line.match(/([0-9€.,()+\-*/xX×÷%\s]+)=\s*$/);
  if (!match) return null;
  const text = match[1].replace(/[\s€]/g, '').replace(/,/g, '.').replace(/[xX×]/g, '*').replace(/÷/g, '/')
    .replace(/^[*/+.%)]+/, '');
  if (!/[0-9)%][+\-*/]/.test(text)) return null;
  const tokens = text.match(/\d+\.?\d*|\.\d+|[-+*/()%]/g) || [];
  if (tokens.join('') !== text) return null;
  let at = 0;
  const peek = () => tokens[at];
  const fail = () => { throw new Error('calcul'); };
  const factor = () => {
    const token = peek();
    let value;
    if (token === '-') { at += 1; return -factor(); }
    if (token === '(') {
      at += 1;
      value = expression();
      if (tokens[at++] !== ')') fail();
    } else if (token === undefined || '+*/)%'.includes(token)) fail();
    else { value = parseFloat(token); at += 1; }
    while (peek() === '%') { at += 1; value /= 100; }
    return value;
  };
  const term = () => {
    let value = factor();
    while (peek() === '*' || peek() === '/') {
      const op = tokens[at++];
      const right = factor();
      if (op === '/' && right === 0) fail();
      value = op === '*' ? value * right : value / right;
    }
    return value;
  };
  function expression() {
    let value = term();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[at++];
      value = op === '+' ? value + term() : value - term();
    }
    return value;
  }
  let value;
  try { value = expression(); } catch (e) { return null; }
  if (at !== tokens.length || !(Math.abs(value) < 1e15)) return null;
  const cents = Math.floor(Math.abs(value) * 100 + 0.5);
  const sign = value < 0 && cents ? '-' : '';
  return `${sign}${Math.floor(cents / 100)}${cents % 100 ? `,${pad(cents % 100)}` : ''}`;
}

/** Opération sur un compte épargne : une dépense y verse de l'argent, un revenu en retire. */
function isSavings(cat, kind) { return (kind === 'Dépense' || kind === 'Revenu') && category(cat).savings; }

// ----------------------------------------------------- calculs (= kompte.py)
/** Échéances fixes cochées « Fait » avant leur date (réglage partagé « fixed_done ») : {"montant fixe|AAAA-MM": date}. */
function fixedDone() {
  const raw = state.all && state.all.kv.fixed_done;
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (/^\d+\|\d{4}-\d{2}$/.test(key) && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) out[key] = value;
  }
  return out;
}
/** Coche ou décoche « Fait » (date = aujourd'hui) pour l'échéance d'un montant fixe ce mois civil-là. */
async function setFixedDone(groupId, month, done) {
  const value = { ...fixedDone() };
  const key = `${groupId}|${month}`;
  if (done) value[key] = todayIso(); else delete value[key];
  state.all.kv.fixed_done = value;
  await check(sb.from('kv_settings').upsert({ key: 'fixed_done', value }, { onConflict: 'user_id,key' }));
}

/** Échéances des montants fixes sur [start, end). Une échéance cochée « Fait » avant sa date prend la date où elle a été
    faite (due) : elle touche le solde ce jour-là et n'est plus « à venir » ; planned garde la date prévue. */
function fixedEvents(start, end) {
  const D = state.data;
  const overrides = new Map(D.fixed_overrides.map((o) => [`${o.group_id}|${o.month}`, o.amount_cents]));
  const doneMap = fixedDone();
  const groups = new Map(D.fixed_groups.map((g) => [g.id, g]));
  const out = [];
  for (const v of D.fixed_versions) {
    const g = groups.get(v.group_id);
    if (!g) continue;
    let ym = start.slice(0, 7) > v.start_month ? start.slice(0, 7) : v.start_month;
    // Deux mois de plus : une échéance prévue après « end » peut avoir été faite avant.
    let last = nextMonth(nextMonth(nextMonth(end.slice(0, 7))));
    if (v.end_month && v.end_month < last) last = v.end_month;
    while (ym < last) {
      const planned = dueInMonth(ym, v.day_of_month);
      const done = doneMap[`${g.id}|${ym}`];
      const due = done && done < planned ? done : planned;
      if (start <= due && due < end) {
        const override = overrides.has(`${g.id}|${ym}`) ? overrides.get(`${g.id}|${ym}`) : null;
        const value = override === null ? v.amount_cents : override;
        if (value > 0) {
          out.push({ row: { id: -g.id, title: g.title, category: g.category, kind: g.kind, frequency: 'Mensuelle',
                            installments: 1, base_amount: v.amount_cents, override, received: g.received,
                            compte_id: g.compte_id, vers_compte_id: g.vers_compte_id, month: ym }, due, planned, amount: value });
        }
      }
      ym = nextMonth(ym);
    }
  }
  return out;
}

function occurrences(start, end, withCash = false) {
  const results = [];
  for (const row of state.data.items) {
    if (!withCash && isCashCat(row.category)) continue; // « En espèce » : hors solde (voir Suivi des espèces)
    const base = row.first_date;
    if (!(base < end)) continue;
    if (row.frequency !== 'Unique') {
      const interval = { Mensuelle: 1, Trimestrielle: 3, Annuelle: 12 }[row.frequency];
      const months = (+start.slice(0, 4) - +base.slice(0, 4)) * 12 + (+start.slice(5, 7) - +base.slice(5, 7));
      let n = Math.max(0, Math.floor(months / interval) - 1);
      for (;;) {
        const due = monthShift(base, n * interval);
        if (due >= end) break;
        if (due >= start && due >= base) results.push({ row, due, amount: row.total_cents });
        n += 1;
      }
    } else {
      const count = row.installments;
      const q = Math.floor(row.total_cents / count), rem = row.total_cents % count;
      for (let n = 0; n < count; n++) {
        const due = monthShift(base, n);
        if (due >= end) break;
        if (start <= due) results.push({ row, due, amount: q + (n < rem ? 1 : 0) });
      }
    }
  }
  results.push(...fixedEvents(start, end).filter((e) => withCash || !isCashCat(e.row.category)));
  return results.sort((a, b) => (a.due < b.due ? 1 : a.due > b.due ? -1 : b.row.id - a.row.id));
}

// ---------------------------------------------------- début du mois (= kompte.py)
/** Jour où commence le mois du compte ouvert. */
function monthStart() {
  const raw = state.all && state.all.kv.month_start;
  const day = raw && typeof raw === 'object' ? raw[state.compte] : 1;
  return Number.isInteger(day) && day >= 1 && day <= 28 ? day : 1;
}

/** Période [début, fin) du mois : elle porte le nom du mois où elle a le plus de jours
    (jusqu'au 16, celui où elle commence ; ensuite, celui où elle finit). */
function monthPeriod(ym, day = monthStart()) {
  const base = day <= 16 ? ym : monthShift(`${ym}-01`, -1).slice(0, 7);
  const first = `${base}-${pad(day)}`;
  return [first, monthShift(first, 1)];
}

/** Le mois (AAAA-MM) dont la période contient cette date. */
function periodOf(iso, day = monthStart()) {
  const ym = iso.slice(0, 7);
  if (+iso.slice(8, 10) >= day) return day <= 16 ? ym : nextMonth(ym);
  return day > 16 ? ym : monthShift(`${ym}-01`, -1).slice(0, 7);
}

function currentMonth() { return periodOf(todayIso()); }

/** Premier mois saisi dans Kompte pour le compte ouvert (AAAA-MM), null si non réglé (= first_month du PC). */
function firstMonth() {
  const raw = state.all && state.all.kv.first_month;
  const ym = raw && typeof raw === 'object' ? raw[state.compte] : null;
  return typeof ym === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) ? ym : null;
}
/** Mois en cours = premier mois dans Kompte (ou avant) : pas de report, le mois d'avant n'a pas été saisi. */
function noCarry() {
  const first = firstMonth();
  return first !== null && currentMonth() <= first;
}
// Bulle « i » de la case Bilan du mois (même texte que BILAN_INFO du PC, au nom du menu près).
const BILAN_INFO = `<b>Bilan du mois</b><br>Revenus du mois − toutes ses dépenses (passées et à venir).
  Positif : le mois rapporte plus qu’il ne coûte.<br><br>
  <b>Report du mois dernier</b><br>Ce qui restait au début du mois : solde actuel − opérations du mois déjà
  passées − prélèvement carte du mois dernier pas encore passé. Pour information : jamais ajouté au disponible.<br>
  Report + bilan = ce qui restera à la fin du mois.<br><br>
  <b>Carte à débit différé</b><br>Un achat carte compte dans le mois de son prélèvement : prélevé fin novembre → Novembre.<br><br>
  Détail du calcul : touche la case.`;
const FIRST_MONTH_INFO = `Premier mois dans Kompte : pas de report. À régler seulement si le début de ce mois n’a pas été saisi
  (le report serait faux). Tout est saisi depuis le premier jour du mois ? Laisser « Pas réglé » : le report est juste et lu
  avec le bilan. Réglage : Réglages › Partagé avec le PC.`;

/** « Du 14 novembre au 13 décembre », ou rien pour un mois normal. */
function periodText(ym, day = monthStart()) {
  if (day <= 1) return '';
  const [first, after] = monthPeriod(ym, day);
  const last = addDays(after, -1);
  return `Du ${+first.slice(8, 10)} ${MONTHS[+first.slice(5, 7) - 1]} au ${+last.slice(8, 10)} ${MONTHS[+last.slice(5, 7) - 1]}`;
}
function periodHint() {
  const text = periodText(state.selected);
  return text ? `<p class="hint" style="text-align:center;margin:-6px 0 10px">${text}</p>` : '';
}

/** Opérations du mois : un achat carte à débit différé compte dans le mois de son prélèvement (= summary du PC). */
function summary(ym) {
  const events = monthEvents(ym);
  const today = todayIso();
  let income = 0, out = 0, paid = 0;
  for (const e of events) {
    if (e.row.kind === 'Revenu') income += e.amount;
    else { out += e.amount; if (e.due <= today) paid += e.amount; }
  }
  return { income, out, paid, events };
}

const signed = (e) => (e.row.kind === 'Revenu' ? e.amount : -e.amount);

/** Soldes de référence par compte. Avant la v0.14, un seul solde : celui du premier compte. */
function balances() {
  const raw = state.all && state.all.kv.balance;
  if (!raw || typeof raw !== 'object') return {};
  if ('balance_cents' in raw) return state.all.comptes.length ? { [state.all.comptes[0].id]: raw } : {};
  return raw;
}

function balanceReference() {
  const b = balances()[state.compte];
  if (!b || typeof b !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(b.as_of || '') || !Number.isInteger(+b.balance_cents)) return null;
  return b;
}

function getBalance() {
  const data = balanceReference();
  if (!data) return null;
  const anchor = data.as_of, today = todayIso();
  if (anchor > today) return +data.balance_cents;
  const current = new Map();
  for (const e of balanceEvents(anchor, addDays(today, 1))) current.set(`${e.row.id}|${e.due}`, signed(e));
  let delta = 0;
  const baseline = data.baseline_events;
  if (baseline && typeof baseline === 'object' && !Array.isArray(baseline)) {
    for (const v of current.values()) delta += v;
    for (const [key, value] of Object.entries(baseline)) {
      const d = key.split('|').pop();
      if (d <= today) delta -= parseInt(value, 10);
    }
  } else {
    for (const [key, value] of current) if (key.split('|').pop() > anchor) delta += value;
  }
  return +data.balance_cents + delta;
}

// ------------------------------------------------------------ données
async function check(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message || 'Erreur réseau');
  return data;
}

async function remoteVersion() {
  const rows = await check(sb.from('sync_state').select('version'));
  return rows.length ? rows[0].version : 0;
}

async function fetchTable(table) {
  const [order, cols] = TABLES[table];
  let rows = [];
  for (let from = 0; ; from += PAGE) {
    const batch = await check(sb.from(table).select(cols).order(order).range(from, from + PAGE - 1));
    rows = rows.concat(batch);
    if (batch.length < PAGE) return rows;
  }
}

/** Le contenu d'un seul compte : les calculs ci-dessus ne voient que lui. */
function scoped(compte) {
  const A = state.all;
  // Un virement n'est qu'une ligne : reçu ici, il change de sens.
  const seen = (r) => (r.compte_id === compte ? r
    : { ...r, received: true, kind: r.kind === 'Revenu' ? 'Dépense' : 'Revenu' });
  const mine = (r) => r.compte_id === compte || r.vers_compte_id === compte;
  const items = A.items.filter(mine).map(seen);
  const groups = A.fixed_groups.filter(mine).map(seen);
  const itemIds = new Set(items.map((r) => r.id));
  const groupIds = new Set(groups.map((r) => r.id));
  return {
    ...A,
    items,
    fixed_groups: groups,
    notes: A.notes.filter((r) => r.compte_id === compte),
    savings_accounts: A.savings_accounts.filter((r) => r.compte_id === compte),
    fixed_versions: A.fixed_versions.filter((r) => groupIds.has(r.group_id)),
    fixed_overrides: A.fixed_overrides.filter((r) => groupIds.has(r.group_id)),
    savings_transfers: A.savings_transfers.filter((r) => itemIds.has(r.item_id)),
    fixed_savings_transfers: (A.fixed_savings_transfers || []).filter((r) => groupIds.has(r.group_id)),
  };
}

function openCompte(compte) {
  state.compte = compte;
  if (compte !== null && !state.all.comptes.some((c) => c.id === compte)) state.compte = null;
  state.data = scoped(state.compte);
}

/** Solde et disponible d'un compte (calculés comme sur son tableau de bord), pour l'écran des comptes. */
function compteOverview(compte) {
  const [data, current] = [state.data, state.compte];
  state.data = scoped(compte);
  state.compte = compte;
  try {
    const balance = getBalance();
    return { balance, free: balance === null ? null : availableMoney(balance), kept: cushionNow() };
  } finally { state.data = data; state.compte = current; }
}

// ------------------------------------------- « Combien il me reste ? » (Siri, supabase/combien_reste.sql)
// Le téléphone dépose dans le réglage « siri » le disponible et les budgets de chaque compte, calculés comme à
// l'écran. La fonction SQL lit ce résumé et y retire elle-même les dépenses ajoutées depuis (id > max_item).
/** JSON aux clés triées : Supabase renvoie les objets dans un autre ordre, la comparaison doit l'ignorer. */
function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function siriSummary() {
  const out = { max_item: state.all.items.reduce((m, i) => Math.max(m, i.id), 0) };
  const [data, current] = [state.data, state.compte];
  try {
    for (const c of state.all.comptes) {
      state.compte = c.id;
      state.data = scoped(c.id);
      const ym = currentMonth();
      const [start, end] = monthPeriod(ym);
      const entry = { day: todayIso(), start, end,
                      budgets: budgetRows(ym).map((r) => ({ key: r.key, label: r.label, budget: r.budget, spent: r.spent })) };
      const balance = getBalance();
      if (balance !== null) [entry.available, entry.until] = availableMoney(balance);
      out[c.id] = entry;
    }
  } finally {
    state.data = data;
    state.compte = current;
  }
  return out;
}
/** Met le résumé à jour en ligne s'il a changé (une fois par jour au plus, sauf nouvelle opération). */
async function saveSiriSummary() {
  if (!state.all || !state.all.comptes.length) return;
  const value = siriSummary();
  if (stableJson(value) === stableJson(state.all.kv.siri)) return;
  state.all.kv.siri = value;
  await check(sb.from('kv_settings').upsert({ key: 'siri', value }, { onConflict: 'user_id,key' }));
}

async function loadAll() {
  const version = await remoteVersion();
  const names = Object.keys(TABLES);
  const [kvRows, ...tables] = await Promise.all([check(sb.from('kv_settings').select('key,value')),
                                                 ...names.map(fetchTable)]);
  const data = { kv: {} };
  names.forEach((name, i) => { data[name] = tables[i]; });
  for (const r of kvRows) data.kv[r.key] = r.value;
  state.all = data;
  openCompte(state.compte);
  state.version = version;
  try { localStorage.setItem('kompte-cache', JSON.stringify({ data, version, email: state.email })); } catch (e) { /* stockage indisponible */ }
}

async function refresh(force = false) {
  if (state.loading) return;
  state.loading = true;
  setSync('Synchronisation…');
  try {
    if (force || state.all === null || (await remoteVersion()) !== state.version) {
      await loadAll();
      render();
    }
    state.syncError = false;
    try { await saveSiriSummary(); } catch (e) { /* facultatif : ne bloque jamais la synchro */ }
    if (!state.checked) { state.checked = true; if (['dashboard', 'menu'].includes(state.tab)) render(); }
    const now = new Date();
    setSync(`À jour · ${pad(now.getHours())}:${pad(now.getMinutes())}`);
  } catch (e) {
    state.syncError = true;
    setSync('Hors ligne', true);
    if (!state.checked) { state.checked = true; if (state.all && ['dashboard', 'menu'].includes(state.tab)) render(); }
  } finally {
    state.loading = false;
  }
}

function setSync(text, error = false) {
  const el = $('#sync');
  el.textContent = text;
  el.classList.toggle('error', error);
}

// ------------------------------------------------------------- affichage
function render() {
  if (!state.all) { view.innerHTML = '<p class="empty">Chargement…</p>'; return; }
  const home = state.compte === null;
  $('#tabs').hidden = home;
  $('#switch').hidden = home;
  $('#fab').hidden = true;
  // Le logo ramène toujours à l'accueil : ailleurs, il le dit (« ‹ Accueil »).
  const atMenu = home || state.tab === 'menu';
  $('#home-text').textContent = atMenu ? 'KOMPTE' : '‹ Accueil';
  $('#home').classList.toggle('back', !atMenu);
  if (home) { renderHome(); armBack(); return; }
  // Le mois en cours suit la date et le réglage : l'affichage bascule tout seul.
  const current = currentMonth();
  if (state.current !== current) {
    if (state.selected === state.current) state.selected = current;
    state.current = current;
  }
  $('#switch').textContent = state.all.comptes.find((c) => c.id === state.compte).name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  $('#fab').hidden = true; // v107 : bouton « Ajouter » dans la page Mon mois (le + flottant cachait la case Budgets)
  if (state.tab === 'menu') renderMenu();
  else if (state.tab === 'transactions') renderTransactions();
  else if (state.tab === 'fixed') renderFixed();
  else if (state.tab === 'savings') renderSavings();
  else if (state.tab === 'cash') renderCash();
  else if (state.tab === 'check') renderCheck();
  else if (state.tab === 'account') renderAccount();
  else renderDashboard();
  pageHelp();
  armBack();
}

/** Petite aide en haut de la page (sous le titre s'il y en a un). */
function pageHelp() {
  const page = PAGES[state.tab];
  if (!page || !page.help || !prefs().help) return;
  const html = `<p class="page-help">💡 ${esc(page.help)}</p>`;
  const first = view.firstElementChild;
  if (first && first.tagName === 'H2') first.insertAdjacentHTML('afterend', html);
  else view.insertAdjacentHTML('afterbegin', html);
}

/** Accueil d'un compte : ce qui reste, un gros bouton pour ajouter, et une tuile par page. */
function renderMenu() {
  const balance = getBalance();
  const free = balance === null ? null : availableMoney(balance);
  const hour = new Date().getHours();
  const lk = look(), theme = lk.deco, fetes = lk.fetes;
  const evening = hour >= 18 || hour < 5;
  const sober = fetes.some((f) => f.sober);
  const hello = (fetes.find((f) => f.hello) || {}).hello || themeHello(sober ? null : theme, evening);
  const fj = fetes.find((f) => f.jokes);
  const jokes = sober ? null : fj ? fj.jokes : JOKES[theme];
  const joke = (fetes.length ? fetes.map((f) => `<p class="fete${f.sober ? ' sober' : ''}"><span class="e">${f.emoji}</span><span>Aujourd’hui : <b>${esc(f.title)}</b></span></p>`).join('') : '')
    + (jokes ? `<p class="joke">${esc(jokes[Math.floor(Math.random() * jokes.length)])}</p>` : '');
  const summaryCard = balance === null
    ? `<button type="button" class="hero menu-hero" data-go="dashboard"><small>SOLDE ACTUEL</small>
        <strong>— €</strong><span>Touche ici puis sur la case du solde pour saisir ton solde bancaire.</span></button>`
    : free
      ? `<button type="button" class="hero menu-hero" data-go="dashboard"><small>IL TE RESTE JUSQU’AU ${+free[1].slice(8, 10)} ${MONTHS[+free[1].slice(5, 7) - 1].toUpperCase()}</small>
          <strong style="color:var(${free[0] >= 0 ? '--green' : '--red'})">${euro(free[0])}</strong>
          <span>${stillToReceive().total ? `+ ${euro(stillToReceive().total)} à recevoir, pas compté · ` : ''}Solde en banque : ${euro(balance)}${bankAfterCard(balance) ? ` · après les prélèvements carte : ${euro(bankAfterCard(balance).amount)}` : ''} · touche pour le détail ›</span></button>`
      : `<button type="button" class="hero menu-hero" data-go="dashboard"><small>SOLDE ACTUEL</small>
          <strong>${euro(balance)}</strong><span>Touche pour le détail du mois ›</span></button>`;
  const notes = state.data.notes.length;
  // Mon mois, Opérations et Épargne sont dans la barre du bas : pas de tuile en double (v107).
  const tiles = [
    ['fixed', '🔁', 'Montants fixes', 'Loyer, salaire, abonnements', 'peach'],
    ['cash', '💶', 'Suivi des espèces', 'Retraits et porte-monnaie', 'peach'],
    ['sheet:budgets', '🎯', 'Budgets', 'Combien dépenser par catégorie', 'sky'],
    ['sheet:spending', '🍩', 'Répartition', 'Où part mon argent', 'rose'],
    ['sheet:notes', '📝', notes ? `Notes (${notes})` : 'Notes', 'Pense-bêtes et calculs', 'lemon'],
    ['check', '🏦', 'Vérifier', 'Comparer avec la banque', 'silver'],
  ];
  if (state.all.comptes.length > 1) tiles.push(['switch', '👛', 'Changer de compte', 'Voir tous les comptes', 'lilac']);
  view.innerHTML = `
    <div class="menu-head">${state.all.comptes.length > 1
      // v107 : toucher la photo (ou l'initiale) du compte = changer de compte.
      ? `<button type="button" class="menu-avatar" data-go="switch" aria-label="Changer de compte">${logoImg(state.compte, 'big')
        || `<span class="logo big empty">${esc(compteName(state.compte).trim().slice(0, 1).toUpperCase())}</span>`}<span class="swap">⇄</span></button>`
      : logoImg(state.compte, 'big')}<p class="menu-hello">${hello} !<small>${esc(compteName(state.compte))}${state.all.comptes.length > 1 ? ' · touche la photo pour changer' : ''}</small></p>${SCENE[theme] ? SCENE[theme]() : ''}</div>
    ${joke}
    ${summaryCard}
    ${nextMonthCard(balance)}
    <button type="button" class="primary wide menu-add" id="m-add">＋ Ajouter une dépense ou une rentrée</button>
    <div class="tiles">${tiles.map(([go, icon, title, text, color]) => `
      <button type="button" class="tile t-${color}" data-go="${go}">
        <span class="ico">${icon}</span><span class="tx"><b>${esc(title)}</b><span class="d">${esc(text)}</span></span>
      </button>`).join('')}</div>
    ${roundupCard()}
    ${cashHomeCard()}
    ${prefs().help ? '<p class="note" style="text-align:center">Pour revenir ici : touche le logo en haut à gauche, ou 🏠 en bas.</p>' : ''}`;
  const reminder = $('#sheet').hidden ? payReminder() : null;
  if (reminder) paySheet(reminder);
  ensureCashSetup().then((done) => { if (done) refresh(true); }).catch(() => { /* réessaie au prochain affichage */ });
  ensureLibreCategory().then((done) => { if (done) refresh(true); }).catch(() => { /* réessaie au prochain affichage */ });
}


// ------------------------------------------------------------------ espèces
// « Suivi des espèces ». Un retrait = une dépense de catégorie « Retrait » (comptée dans le mois et le solde).
// Une dépense payée en liquide = une transaction de catégorie « En espèce » (sous-catégories partagées, budgets propres) :
// elle est HORS SOLDE : occurrences() l'écarte de tous les totaux, elle ne fait que baisser le porte-monnaie.
// (Ainsi elle se saisit comme les autres : bouton Ajouter, commande vocale.) Un revenu « En espèce » remplit le porte-monnaie.
// Réglage partagé « cash » (ignoré par le PC) = { [compteId]: { start, ops: [{id, date, cents, kind: 'adjust'}],
//   links: [id] (anciens retraits d'avant « start »), budgets: { subId: centimes par mois }, migrated } }.
// (Avant la v65, les dépenses en liquide étaient dans ops (kind 'spend') : converties une fois en transactions.)
const CASH_CAT = 'En espèce';
const CASH_SUBS = [{ id: 'boulangerie', name: 'Boulangerie' }, { id: 'marche', name: 'Marché' }, { id: 'cafe', name: 'Café & resto' },
                   { id: 'pourboires', name: 'Pourboires' }, { id: 'divers', name: 'Divers' }];
const plainName = (name) => String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const isRetrait = (name) => /^retraits?$/.test(plainName(name));
const isCashCat = (name) => /^(en )?especes?$/.test(plainName(name));
function cashCategory() { return categories().find((c) => isCashCat(c.name)) || null; }
function cashData() {
  const raw = state.all.kv.cash && typeof state.all.kv.cash === 'object' ? state.all.kv.cash : {};
  const c = raw[state.compte] && typeof raw[state.compte] === 'object' ? raw[state.compte] : {};
  const cat = cashCategory();
  const clean = (obj) => { const out = {}; if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (Number.isInteger(v) && v > 0) out[k] = v; return out; };
  const budgets = clean(c.budgets);
  // Historique des budgets espèces : {AAAA-MM (mois Kompte): budgets} ; un mois prend la dernière entrée jusqu'à lui.
  const budgetHist = {};
  if (c.budgetHist && typeof c.budgetHist === 'object') for (const [m, v] of Object.entries(c.budgetHist)) if (/^\d{4}-\d{2}$/.test(m)) budgetHist[m] = clean(v);
  return { start: /^\d{4}-\d{2}-\d{2}$/.test(c.start) ? c.start : null,
           subs: cat ? cat.subs : cleanSubs(c.subs) || CASH_SUBS.map((x) => ({ ...x })),
           ops: Array.isArray(c.ops) ? c.ops.filter((o) => o && Number.isInteger(o.cents) && /^\d{4}-\d{2}-\d{2}$/.test(o.date)) : [],
           links: Array.isArray(c.links) ? [...new Set(c.links.filter(Number.isInteger))] : [],
           budgets, budgetHist, migrated: !!c.migrated, oldSubs: cleanSubs(c.subs) };
}
async function saveCash(c) {
  const raw = state.all.kv.cash && typeof state.all.kv.cash === 'object' ? state.all.kv.cash : {};
  const value = { ...raw, [state.compte]: { start: c.start || todayIso(), ops: c.ops, links: c.links || [], budgets: c.budgets || {},
                                            budgetHist: c.budgetHist || {}, migrated: !!c.migrated, ...(c.oldSubs ? { subs: c.oldSubs } : {}) } };
  state.all.kv.cash = value;
  await check(sb.from('kv_settings').upsert({ key: 'cash', value }, { onConflict: 'user_id,key' }));
}
/** Crée la catégorie partagée « En espèce » (avec les sous-catégories du suivi) et convertit les anciennes dépenses en liquide. */
let cashSetupBusy = false;
async function ensureCashSetup() {
  if (cashSetupBusy || !state.all || state.compte === null) return false;
  const c = cashData();
  const spends = c.ops.filter((o) => o.kind === 'spend');
  if (cashCategory() && (c.migrated || !spends.length)) return false;
  cashSetupBusy = true;
  try {
    if (!cashCategory()) {
      await saveCategories([...categories(), { name: CASH_CAT, color: '#34D399', icon: 'Divers', savings: false, cushion: false,
                                               subs: c.oldSubs || CASH_SUBS.map((x) => ({ ...x })) }]);
    }
    for (const o of spends) {
      const id = newId();
      const subName = (c.oldSubs || CASH_SUBS).find((x) => x.id === o.sub);
      await check(sb.from('items').insert({ id, compte_id: state.compte, title: o.note || (subName ? subName.name : 'Espèces'), kind: 'Dépense',
                                            category: CASH_CAT, total_cents: o.cents, first_date: o.date, installments: 1,
                                            frequency: 'Unique', vers_compte_id: null, created_at: utcStamp() }));
      if (o.sub) await setSub(id, o.sub);
    }
    const fresh = cashData();
    fresh.ops = fresh.ops.filter((o) => o.kind !== 'spend');
    fresh.migrated = true;
    await saveCash(fresh);
    return true;
  } finally { cashSetupBusy = false; }
}
function retraitCategory() { return categories().find((c) => isRetrait(c.name)) || null; }
/** Retraits du compte jusqu'à aujourd'hui : dépenses « Retrait » depuis le début du suivi, et anciens retraits cochés. */
function cashRetraits(start, links = []) {
  const end = addDays(todayIso(), 1);
  const linked = new Set(links);
  let from = start;
  for (const r of state.data.items) if (linked.has(r.id) && r.first_date < from) from = r.first_date;
  return occurrences(from, end).filter((e) => e.row.kind !== 'Revenu' && !e.row.received && isRetrait(e.row.category)
    && (e.due >= start || (e.row.id > 0 && linked.has(e.row.id))));
}
/** Opérations « En espèce » (hors solde) entre deux dates. */
function cashMoves(start, end) { return occurrences(start, end, true).filter((e) => isCashCat(e.row.category)); }
function cashState() {
  const c = cashData();
  const start = c.start || todayIso();
  const today = todayIso();
  const retraits = cashRetraits(start, c.links);
  const moves = cashMoves(start, addDays(today, 1));
  const ops = c.ops.filter((o) => o.kind === 'adjust' && o.date >= start && o.date <= today);
  const inWallet = retraits.reduce((s, e) => s + e.amount, 0) + ops.reduce((s, o) => s + o.cents, 0)
    + moves.reduce((s, e) => s + (e.row.kind === 'Revenu' ? e.amount : -e.amount), 0);
  return { c, start, retraits, moves, ops, inWallet };
}

/** Dépenses en espèces du mois Kompte en cours (début du mois du compte, ex. 27 → 26), par sous-catégorie, et budgets
 *  (onglet Espèces + case de l'accueil). */
function cashMonth(c = cashData()) {
  const ym = currentMonth();
  const [from, to] = monthPeriod(ym);
  const { spent: spentMonth, bySub, adjusted } = cashSpentOf(ym, c);
  const monthSpent = spentMonth.reduce((s, e) => s + e.amount, 0) + adjusted;
  const subName = (id) => { const x = c.subs.find((s) => s.id === id); return x ? x.name : 'Sans sous-catégorie'; };
  const own = cashBudgetsFor(c, ym), carry = cashCarry(c, ym);
  // Budget du mois = budget saisi + report (reste, ou dépassement, des mois d'avant), par sous-catégorie.
  const budgets = {};
  for (const s of c.subs) {
    const v = (own[s.id] || 0) + (carry[s.id] || 0);
    if (own[s.id] || carry[s.id]) budgets[s.id] = v;
  }
  const keys = [...new Set([...c.subs.map((s) => s.id).filter((id) => bySub.has(id) || id in budgets), ...bySub.keys()])];
  const budgetTotal = Object.values(budgets).reduce((s, v) => s + v, 0);
  const carryTotal = Object.entries(carry).filter(([id]) => id in budgets).reduce((s, [, v]) => s + v, 0);
  return { ym, from, to, spentMonth, monthSpent, bySub, keys, budgetTotal, subName, budgets, own, carry, carryTotal };
}
/** Dépenses en espèces d'un mois Kompte et leur total par sous-catégorie. Une correction « Recompter » d'un budget
    (op adjust avec sub) compte comme une dépense de ce budget (argent manquant) ou un retour (argent en plus) : adjusted. */
function cashSpentOf(ym, c = cashData()) {
  const [from, to] = monthPeriod(ym);
  const spent = cashMoves(from, to).filter((e) => e.row.kind !== 'Revenu');
  const bySub = new Map();
  for (const e of spent) { const sub = subOf(e.row); const k = sub ? sub.id : ''; bySub.set(k, (bySub.get(k) || 0) + e.amount); }
  let adjusted = 0;
  for (const o of c.ops) {
    if (o.kind !== 'adjust' || typeof o.sub !== 'string' || o.date < from || o.date >= to) continue;
    bySub.set(o.sub, (bySub.get(o.sub) || 0) - o.cents);
    adjusted -= o.cents;
  }
  return { spent, bySub, adjusted };
}
/** Budgets espèces saisis pour un mois : dernière entrée de l'historique jusqu'à ce mois, sinon les budgets actuels. */
function cashBudgetsFor(c, ym) {
  const months = Object.keys(c.budgetHist).filter((m) => m <= ym).sort();
  return months.length ? c.budgetHist[months[months.length - 1]] : c.budgets;
}
/** Premier mois dont le reste est reporté : novembre 2026 (demande de Max), ou le mois où le suivi a commencé s'il est après. */
const CASH_CARRY_FROM = '2026-11';
/** Report des budgets espèces jusqu'au mois ym (exclu), par sous-catégorie : il s'accumule de mois en mois,
    reste positif ajouté, dépassement retiré. Une sous-catégorie sans budget ni report n'en a pas. */
function cashCarry(c, ym) {
  let m = c.start && periodOf(c.start) > CASH_CARRY_FROM ? periodOf(c.start) : CASH_CARRY_FROM;
  const carry = {};
  for (let guard = 0; m < ym && guard < 240; guard++, m = nextMonth(m)) {
    const own = cashBudgetsFor(c, m);
    const { bySub } = cashSpentOf(m, c);
    for (const s of c.subs) {
      const prev = carry[s.id] || 0;
      if (!own[s.id] && !prev) continue;
      carry[s.id] = prev + (own[s.id] || 0) - (bySub.get(s.id) || 0);
    }
  }
  return carry;
}
/** Case « Espèces » de l'accueil : reste du budget espèces du mois et reste par sous-catégorie ; touche → onglet Espèces. */
function cashHomeCard() {
  if (!cashCategory()) return '';
  const c = cashData();
  const { ym, monthSpent, bySub, budgetTotal, subName, budgets } = cashMonth(c);
  if (!Object.keys(budgets).length && !c.start) return '';
  const wallet = cashState().inWallet;
  if (!Object.keys(budgets).length) {
    return `<button type="button" class="roundup-card cash-card" data-go="cash">
      <span class="ru-ico">💶</span>
      <span class="ru-body"><small>Espèces · dans ton porte-monnaie</small>
        <b style="color:var(${wallet >= 0 ? '--green' : '--red'})">${euro(wallet)}</b>
        <em>Dépensé ce mois-ci : ${euro(monthSpent)} · touche pour le détail ›</em></span>
    </button>`;
  }
  const rest = budgetTotal - monthSpent;
  const subs = c.subs.filter((s) => s.id in budgets).map((s) => {
    const r = budgets[s.id] - (bySub.get(s.id) || 0);
    return `<span class="${r < 0 ? 'over' : ''}">${esc(subName(s.id))} <b>${r < 0 ? `dépassé de ${euro(-r)}` : euro(r)}</b></span>`;
  }).join('');
  return `<button type="button" class="roundup-card cash-card" data-go="cash">
      <span class="ru-ico">💶</span>
      <span class="ru-body"><small>Espèces · ${MONTHS[+ym.slice(5, 7) - 1]}</small>
        <b style="color:var(${rest >= 0 ? '--green' : '--red'})">${rest >= 0 ? `Il te reste ${euro(rest)}` : `Dépassé de ${euro(-rest)}`}</b>
        <span class="cash-rests">${subs}</span>
        <em>Porte-monnaie : ${euro(wallet)} · touche pour le détail ›</em></span>
    </button>`;
}

function renderCash() {
  const { c, start, retraits, moves, ops, inWallet } = cashState();
  const { ym, from, to, monthSpent, bySub, keys, budgetTotal, subName, budgets, carry, carryTotal } = cashMonth(c);
  const monthOut = retraits.filter((e) => e.due >= from && e.due < to).reduce((s, e) => s + e.amount, 0);
  const lines = keys.map((id) => {
    const spent = bySub.get(id) || 0, budget = budgets[id] || 0, has = id in budgets;
    const ratio = budget > 0 ? spent / budget : monthSpent ? spent / monthSpent : 0;
    const over = has && spent > budget;
    const report = has && carry[id] ? `<em class="carry-line">dont report ${carry[id] > 0 ? '+' : '−'}${euro(Math.abs(carry[id]))}</em>` : '';
    return `<div class="cash-split${over ? ' over' : ''}"><span>${esc(subName(id))}</span>
      <span class="bar"><i style="width:${Math.min(100, Math.round(ratio * 100))}%"></i></span>
      <b>${has ? `<span class="rest-main">${over ? `Dépassé de ${euro(spent - budget)}` : `Reste ${euro(budget - spent)}`}</span><em class="spent-line">${euro(spent)} / ${euro(budget)}</em>` : euro(spent)}${report}${has ? `<button type="button" class="recount-sub" data-recount-sub="${esc(id)}">🔄 Recompter</button>` : ''}</b></div>`;
  }).join('');
  const history = [
    ...retraits.map((e) => ({ date: e.due, html: `<button type="button" class="row" data-item="${e.row.id}" data-due="${e.due}">
        ${catIcon(e.row.category)}<span class="body"><span class="title">${esc(e.row.title)}</span><span class="sub">Retrait${e.row.id < 0 ? ' fixe' : e.due < start ? ' ancien' : ''} · ${frDate(e.due)}</span></span>
        <span class="amount plus">+${euro(e.amount)}</span></button>` })),
    ...moves.map((e) => { const plus = e.row.kind === 'Revenu'; const sub = subOf(e.row);
      return { date: e.due, html: `<button type="button" class="row" data-item="${e.row.id}" data-due="${e.due}">
        ${catIcon(e.row.category)}<span class="body"><span class="title">${esc(e.row.title)}</span>
        <span class="sub">${sub ? esc(sub.name) : 'En espèce'} · ${frDate(e.due)}</span></span>
        <span class="amount ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${euro(e.amount)}</span></button>` }; }),
    ...ops.map((o) => ({ date: o.date, html: `<button type="button" class="row" data-cash-op="${esc(o.id)}">
        <span class="cash-ico">🔄</span><span class="body"><span class="title">Recompté${typeof o.sub === 'string' ? ` · ${esc(subName(o.sub))}` : ''}</span><span class="sub">Correction · ${frDate(o.date)}</span></span>
        <span class="amount ${o.cents >= 0 ? 'plus' : 'minus'}">${o.cents >= 0 ? '+' : '−'}${euro(Math.abs(o.cents))}</span></button>` })),
  ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 80).map((h) => h.html).join('');
  const oldCount = retraits.filter((e) => e.due < start).length;
  view.innerHTML = `
    <h2>Suivi des espèces</h2>
    <div class="hero cash-hero"><small>DANS TON PORTE-MONNAIE</small>
      <strong style="${inWallet < 0 ? 'color:var(--red)' : ''}">${euro(inWallet)}</strong>
      <span>Suivi depuis le ${frDate(start)}${c.start ? '' : ' (aujourd’hui)'}</span></div>
    ${retraitCategory() ? '' : `<div class="cash-warn">Pour suivre tes retraits, il faut une catégorie « Retrait » (pense à y mettre aussi ton retrait fixe du mois).
      <button type="button" class="primary wide" id="c-make-cat">Créer la catégorie « Retrait »</button></div>`}
    <button type="button" class="primary wide" id="c-spend">＋ Dépense en espèces</button>
    <div class="cash-btns">
      <button type="button" class="secondary" id="c-retrait">🏧 Ajouter un retrait</button>
      <button type="button" class="secondary" id="c-recount">🔄 Recompter</button>
    </div>
    <button type="button" class="secondary wide" id="c-link" style="margin-bottom:12px">🔗 Ajouter d’anciens retraits${oldCount ? ` (${oldCount})` : ''}</button>
    <div class="metrics">
      <div class="metric"><small>Retiré ce mois-ci</small><b style="color:var(--green)">${euro(monthOut)}</b></div>
      <div class="metric"><small>Dépensé en espèces</small><b style="color:var(--red)">${euro(monthSpent)}</b>
        ${Object.keys(budgets).length ? `<span class="carry">Budget : ${euro(budgetTotal)}${carryTotal ? ` (dont report ${carryTotal > 0 ? '+' : '−'}${euro(Math.abs(carryTotal))})` : ''}</span>` : ''}</div>
    </div>
    <h2>Budgets et dépenses du mois</h2>
    <p class="note cash-period">${monthLabel(ym)} : du ${frDate(from)} au ${frDate(addDays(to, -1))}</p>
    ${lines || '<p class="empty">Aucune dépense en espèces ce mois-ci.</p>'}
    <div class="cash-btns">
      <button type="button" class="secondary" id="c-budgets">🎯 Budgets espèces</button>
      <button type="button" class="secondary" id="c-subs">Sous-catégories (${c.subs.length})</button>
    </div>
    <h2>Historique</h2>
    <div class="list">${history || '<p class="empty">Rien pour l’instant. Ajoute un retrait ou une dépense en espèces.</p>'}</div>
    <p class="note">Les dépenses « En espèce » ne s’ajoutent pas à ton mois ni à ton solde : c’est le retrait qui y compte déjà.
      Elles se saisissent aussi depuis « Ajouter » ou la commande vocale, catégorie « En espèce ».</p>`;
  ensureCashSetup().then((done) => { if (done) refresh(true); }).catch((e) => alertCash(e.message));
}

/** Budgets mensuels par sous-catégorie « En espèce » (propres au suivi des espèces). Le reste du mois d'avant (ou son
    dépassement) s'ajoute au budget saisi ; changer un budget vaut à partir du mois en cours (historique budgetHist). */
function cashBudgetsSheet() {
  const c = cashData();
  const { ym, carry } = cashMonth(c);
  const own = cashBudgetsFor(c, ym);
  const carryText = (id) => (carry[id] ? `<p class="hint">+ report du mois d’avant : ${carry[id] > 0 ? '+' : '−'}${euro(Math.abs(carry[id]))}</p>` : '');
  openSheet(`
    <h3>Budgets espèces</h3>
    <p class="hint">Combien dépenser en liquide chaque mois, par sous-catégorie, à partir de ${monthLabel(ym)}. Laisse vide pour ne pas fixer de budget.
      Ce qui reste à la fin du mois s’ajoute au mois suivant (un dépassement est retiré).</p>
    ${c.subs.map((s) => `<label class="field" for="kb-${esc(s.id)}">${esc(s.name)}</label>
      <input class="input" id="kb-${esc(s.id)}" data-kbudget="${esc(s.id)}" inputmode="decimal" autocomplete="off" value="${own[s.id] ? amountText(own[s.id]) : ''}">
      ${carryText(s.id)}`).join('')}
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const fresh = cashData();
    const budgets = {};
    for (const input of form.querySelectorAll('[data-kbudget]')) {
      const text = input.value.trim();
      if (!text) continue;
      const cents = parseAmount(text);
      if (cents < 0) throw new Error('Un budget ne peut pas être négatif.');
      if (cents > 0) budgets[input.dataset.kbudget] = cents;
    }
    // Les mois passés gardent leur budget : on fige l'ancien (s'il n'y avait pas d'historique) et on note le nouveau pour ce mois.
    const hist = { ...fresh.budgetHist };
    if (!Object.keys(hist).length) hist[CASH_CARRY_FROM] = { ...fresh.budgets };
    hist[ym] = budgets;
    fresh.budgetHist = hist;
    fresh.budgets = budgets;
    await saveCash(fresh);
  });
}
async function deleteCashOp(op, form) {
  if (!confirm('Supprimer cette ligne ?')) return;
  try {
    const fresh = cashData();
    fresh.ops = fresh.ops.filter((o) => o.id !== op.id);
    await saveCash(fresh);
    closeSheet();
    await refresh(true);
  } catch (e) { form.querySelector('.error-text').textContent = e.message; }
}
function cashRecountSheet(op = null) {
  const { start, inWallet } = cashState();
  openSheet(`
    <h3>${op ? 'Correction du porte-monnaie' : 'Recompter mon porte-monnaie'}</h3>
    ${op ? `<p class="hint">Correction de ${op.cents >= 0 ? '+' : '−'}${euro(Math.abs(op.cents))} le ${frDate(op.date)}.</p>`
      : `<p class="hint">Kompte pense qu’il y a <b>${euro(inWallet)}</b>. Compte tes billets et pièces : Kompte corrige la différence.</p>
    <label class="field" for="k-real">Ce que tu as vraiment (€)</label>
    <input class="input big" id="k-real" inputmode="decimal" autocomplete="off">
    <label class="field" for="k-start">Suivre les retraits à partir du</label>
    <input class="input" id="k-start" type="date" value="${start}">
    <p class="hint">Les retraits plus anciens sont ignorés (l’argent a déjà été dépensé).</p>`}
    <p class="error-text"></p>
    <div class="actions">
      ${op ? '<button type="button" class="secondary danger" id="k-delete">Supprimer</button>' : '<button type="button" class="secondary" data-close>Annuler</button>'}
      <button type="submit" class="primary">${op ? 'Fermer' : 'Enregistrer'}</button>
    </div>`, async (form) => {
    if (op) return;
    const fresh = cashData();
    const newStart = form.querySelector('#k-start').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newStart) || newStart > todayIso()) throw new Error('Date de début invalide.');
    const text = form.querySelector('#k-real').value.trim();
    fresh.start = newStart;
    if (text) {
      const real = parseAmount(text);
      if (real < 0) throw new Error('Le porte-monnaie ne peut pas être négatif.');
      // Ce que Kompte calcule avec la nouvelle date de début, puis la correction pour tomber juste.
      const today = todayIso();
      const computed = cashRetraits(newStart, fresh.links).reduce((s, e) => s + e.amount, 0)
        + fresh.ops.filter((o) => o.kind === 'adjust' && o.date >= newStart && o.date <= today).reduce((s, o) => s + o.cents, 0)
        + cashMoves(newStart, addDays(today, 1)).reduce((s, e) => s + (e.row.kind === 'Revenu' ? e.amount : -e.amount), 0);
      if (real !== computed) fresh.ops = [...fresh.ops, { id: String(newId()), date: today, cents: real - computed, kind: 'adjust' }];
    }
    await saveCash(fresh);
  });
  const form = $('#sheet-form');
  const del = form.querySelector('#k-delete');
  if (del) del.addEventListener('click', () => deleteCashOp(op, form));
}
/** Recompter un budget espèces (une enveloppe) : ce qu'il reste vraiment ; l'écart corrige le reste du budget
    (donc son report) et le porte-monnaie (op adjust avec sub, datée d'aujourd'hui). */
function cashSubRecountSheet(subId) {
  const c = cashData();
  const { budgets, bySub, subName } = cashMonth(c);
  if (!(subId in budgets)) return;
  const rest = budgets[subId] - (bySub.get(subId) || 0);
  openSheet(`
    <h3>Recompter « ${esc(subName(subId))} »</h3>
    <p class="hint">Kompte pense qu’il reste <b>${euro(rest)}</b> dans ce budget. Compte ce qu’il y a vraiment dans l’enveloppe :
      Kompte corrige l’écart sur ce budget et sur le porte-monnaie.</p>
    <label class="field" for="k-sub-real">Ce qu’il reste vraiment (€)</label>
    <input class="input big" id="k-sub-real" inputmode="decimal" autocomplete="off">
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const text = form.querySelector('#k-sub-real').value.trim();
    if (!text) throw new Error('Indique ce qu’il reste dans l’enveloppe.');
    const real = parseAmount(text);
    if (real < 0) throw new Error('Une enveloppe ne peut pas être négative.');
    const fresh = cashData();
    const now = cashMonth(fresh);
    const diff = real - (now.budgets[subId] - (now.bySub.get(subId) || 0));
    if (!diff) return;
    fresh.ops = [...fresh.ops, { id: String(newId()), date: todayIso(), cents: diff, kind: 'adjust', sub: subId }];
    await saveCash(fresh);
  });
}
/** Sous-catégories de la catégorie partagée « En espèce » (les mêmes que dans « Ajouter » et sur le PC). */
function cashSubsSheet() {
  const c = cashData();
  const line = (x) => `<div class="sub-line"><input class="input" data-kname="${esc(x.id)}" value="${esc(x.name)}" autocomplete="off">
      <button type="button" class="icon-btn" data-kdel aria-label="Supprimer">✕</button></div>`;
  openSheet(`
    <h3>Sous-catégories « En espèce »</h3>
    <p class="hint">Les mêmes que dans « Ajouter » (catégorie « En espèce »). Une dépense dont la sous-catégorie est supprimée reste, « sans sous-catégorie ».</p>
    <div id="k-subs">${c.subs.map(line).join('')}</div>
    <button type="button" class="secondary wide" id="k-add-sub" style="margin-top:8px">+ Ajouter une sous-catégorie</button>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const subs = [...form.querySelectorAll('[data-kname]')].map((i) => ({ id: i.dataset.kname, name: i.value.trim() })).filter((x) => x.name);
    const names = subs.map((x) => x.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new Error('Deux sous-catégories ont le même nom.');
    await ensureCashSetup();
    const cat = cashCategory();
    if (!cat) throw new Error('Catégorie « En espèce » introuvable.');
    await saveCategories(categories().map((x) => (x.name === cat.name ? { ...x, subs } : x)));
  });
  const form = $('#sheet-form');
  form.querySelector('#k-subs').addEventListener('click', (e) => { const b = e.target.closest('[data-kdel]'); if (b) b.parentElement.remove(); });
  form.querySelector('#k-add-sub').addEventListener('click', () => {
    form.querySelector('#k-subs').insertAdjacentHTML('beforeend', line({ id: String(newId()), name: '' }));
    form.querySelector('#k-subs .sub-line:last-child input').focus();
  });
}

/** Anciens retraits : dépenses de catégorie « Retrait » datées d'avant le début du suivi, à compter quand même. */
function cashLinkSheet() {
  const c = cashData();
  const { start } = cashState();
  const linked = new Set(c.links);
  const list = state.data.items.filter((r) => r.kind !== 'Revenu' && isRetrait(r.category) && r.first_date < start)
    .sort((a, b) => (a.first_date < b.first_date ? 1 : a.first_date > b.first_date ? -1 : b.id - a.id)).slice(0, 80);
  const fixed = [...new Map(fixedEvents(addDays(todayIso(), -92), addDays(todayIso(), 1))
    .filter((e) => e.row.kind !== 'Revenu' && !e.row.received && isRetrait(e.row.category)).map((e) => [e.row.id, e.row.title])).values()];
  const rows = list.map((r) => `<label class="link-line">
      <input type="checkbox" data-link="${r.id}" ${linked.has(r.id) ? 'checked' : ''}>
      <span class="body"><span class="title">${esc(r.title)}</span><span class="sub">${frDate(r.first_date)} · ${esc(r.category)}</span></span>
      <span class="amount minus">−${euro(r.total_cents)}</span></label>`).join('');
  openSheet(`
    <h3>Anciens retraits</h3>
    <p class="hint">Seules les dépenses de catégorie « Retrait » comptent. Celles depuis le début du suivi
      (${frDate(start)}) sont déjà dans ton porte-monnaie ; coche ici les plus anciennes dont il te reste du liquide.</p>
    ${fixed.length ? `<p class="hint">Retrait fixe compté chaque mois depuis le ${frDate(start)} : ${fixed.map(esc).join(', ')}.</p>` : ''}
    <div class="link-list">${rows || '<p class="empty">Aucun retrait plus ancien que le début du suivi.</p>'}</div>
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const fresh = cashData();
    // Les liens hors catégorie « Retrait » ne servent plus : on les retire.
    fresh.links = [...form.querySelectorAll('[data-link]:checked')].map((i) => Number(i.dataset.link));
    await saveCash(fresh);
  });
}
/** Clics de l'onglet Espèces ; renvoie true si le clic est traité. */
function cashClick(t) {
  if (t.closest('#c-spend')) {
    ensureCashSetup().then(() => {
      const cat = cashCategory();
      transactionSheet(null, { category: cat ? cat.name : CASH_CAT, heading: 'Dépense en espèces', cashOnly: true });
    }).catch((e) => alertCash(e.message));
    return true;
  }
  if (t.closest('#c-budgets')) { cashBudgetsSheet(); return true; }
  if (t.closest('#c-recount')) { cashRecountSheet(); return true; }
  const subRecount = t.closest('[data-recount-sub]');
  if (subRecount) { cashSubRecountSheet(subRecount.dataset.recountSub); return true; }
  if (t.closest('#c-subs')) { cashSubsSheet(); return true; }
  if (t.closest('#c-link')) { cashLinkSheet(); return true; }
  if (t.closest('#c-retrait')) {
    const cat = retraitCategory();
    if (!cat) { alertCash('Crée d’abord la catégorie « Retrait » (bouton plus haut).'); return true; }
    transactionSheet(null, { category: cat.name, title: 'Retrait', heading: 'Retrait au distributeur' });
    return true;
  }
  if (t.closest('#c-make-cat')) {
    saveCategories([...categories(), { name: 'Retrait', color: '#94A3B8', icon: 'Divers', savings: false, cushion: false, subs: [] }])
      .then(() => refresh(true)).catch((e) => alertCash(e.message));
    return true;
  }
  const row = t.closest('[data-cash-op]');
  if (row) {
    const op = cashData().ops.find((o) => o.id === row.dataset.cashOp);
    if (op) cashRecountSheet(op);
    return true;
  }
  return false;
}
function alertCash(message) {
  const box = view.querySelector('.cash-hero');
  if (box) box.insertAdjacentHTML('afterend', `<p class="error-text">${esc(message)}</p>`);
}

// ----------------------------------------------- bouton « retour » du téléphone
// Un retour ferme la fenêtre ouverte, sinon revient à l'accueil du compte, puis à la liste des comptes.
let backArmed = false;
function canGoBack() { return !!state.email && (!$('#sheet').hidden || state.compte !== null); }
function armBack() {
  if (backArmed || !canGoBack()) return;
  try { history.pushState({ kompte: 1 }, ''); backArmed = true; } catch (e) { /* rien */ }
}
window.addEventListener('popstate', () => {
  backArmed = false;
  if (!$('#sheet').hidden) closeSheet();
  else if (state.compte !== null && state.tab !== 'menu') { state.tab = 'menu'; window.scrollTo(0, 0); render(); }
  else if (state.compte !== null) { openCompte(null); render(); }
  armBack();
});

function renderHome() {
  const comptes = state.all.comptes;
  window.scrollTo(0, 0);
  if (!comptes.length) {
    view.innerHTML = `
      <h2>Comptes</h2>
      <p class="note" style="margin-top:0">Ouvre d'abord Kompte sur le PC et connecte-toi dans Paramètres › Synchronisation :
        tes données et ton premier compte arriveront ici tout seuls.</p>
      <div class="actions"><button type="button" class="secondary" id="logout">Se déconnecter</button></div>`;
    return;
  }
  const rows = comptes.map((c) => {
    const { balance, free, kept } = compteOverview(c.id);
    // À droite : « Reste au 26 nov. » au-dessus du disponible en gros ; le solde bancaire passe sous le nom.
    const shown = free ? free[0] : balance;
    const amount = shown === null ? '' : `<span class="amount ${shown >= 0 ? 'plus' : 'minus'}">${euro(shown)}</span>`;
    const value = free
      ? `<span class="dispo"><small>Reste au ${+free[1].slice(8, 10)} ${MONTHS[+free[1].slice(5, 7) - 1]}</small>${amount}</span>`
      : amount;
    const cushion = kept === null || kept === undefined ? '' : `<span class="cushion-line">
        <span class="cat" style="--c:#2EC4CF;--i:url('icons/cat/coussin.png')"></span>
        <span><b>Coussin : ${euro(kept)} !</b> ${cushionMessage(kept)}</span></span>`;
    const sub = free ? `<span class="sub">Solde <span class="solde">${euro(balance)}</span></span>`
      : balance === null ? '<span class="sub">Solde non renseigné</span>' : '';
    return `<button type="button" class="row" data-compte="${c.id}">
        ${logoImg(c.id)}<span class="body"><span class="title">${esc(c.name)}</span>${sub}</span>${value}${cushion}
      </button>`;
  }).join('');
  view.innerHTML = `
    <h2>Choisis un compte</h2>
    ${prefs().help ? '<p class="page-help">💡 Touche un compte pour l’ouvrir. Le montant à droite est ce qui reste à dépenser.</p>' : ''}
    <div class="list">${rows}</div>
    <button type="button" class="primary wide" id="add-compte" style="margin-top:14px">+ Nouveau compte</button>
    <p class="note">Renommer ou supprimer un compte se fait sur le PC.</p>`;
}

function compteSheet() {
  openSheet(`
    <h3>Nouveau compte</h3>
    <label class="field" for="c-name">Nom (compte principal, compte commun…)</label>
    <input class="input" id="c-name" autocomplete="off">
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const name = form.querySelector('#c-name').value.trim();
    if (!name) throw new Error('Le nom est obligatoire.');
    const same = (c) => c.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr');
    if (state.all.comptes.some(same)) throw new Error('Un compte porte déjà ce nom.');
    await check(sb.from('comptes').insert({ id: newId(), name }));
  });
  setTimeout(() => $('#sheet-form').querySelector('#c-name').focus(), 120);
}

// ------------------------------------------------------- logo des comptes
// Réglage partagé « account_logos » : {compte: 'data:image/jpeg;base64,…'}, carré de 128 px affiché en rond
// (mêmes règles que logo_data_url() sur le PC).
const LOGO_SIZE = 128;
function compteLogo(id) {
  const raw = state.all && state.all.kv.account_logos;
  const url = raw && typeof raw === 'object' ? raw[id] : null;
  return typeof url === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : null;
}
function logoImg(id, cls = '') {
  const url = compteLogo(id);
  return url ? `<img class="logo ${cls}" src="${url}" alt="">` : '';
}
/** Image choisie → carré centré de 128 px en JPEG (transparence sur fond blanc). */
function logoFromFile(file) {
  return new Promise((resolve, reject) => {
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(src);
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      if (!side) { reject(new Error('Image vide.')); return; }
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = LOGO_SIZE;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, LOGO_SIZE, LOGO_SIZE);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, LOGO_SIZE, LOGO_SIZE);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('Image illisible.')); };
    img.src = src;
  });
}
async function saveLogo(compteId, url) {
  const raw = state.all.kv.account_logos && typeof state.all.kv.account_logos === 'object' ? state.all.kv.account_logos : {};
  const value = { ...raw };
  if (url) value[compteId] = url; else delete value[compteId];
  state.all.kv.account_logos = value;
  render();
  try {
    await check(sb.from('kv_settings').upsert({ key: 'account_logos', value }, { onConflict: 'user_id,key' }));
    toast(url ? 'Logo enregistré.' : 'Logo retiré.');
  } catch (e) {
    toast('Enregistrement impossible : réessaie.');
    refresh(true);
  }
}
function logoSettings() {
  const name = compteName(state.compte);
  const url = compteLogo(state.compte);
  return `<label class="field">Logo du compte</label>
    <div class="logo-pick">
      ${url ? logoImg(state.compte, 'big') : `<span class="logo big empty">${esc((name[0] || '?').toUpperCase())}</span>`}
      <label class="secondary btn-file">Choisir une image…<input type="file" id="logo-file" accept="image/*" hidden></label>
      ${url ? '<button type="button" class="secondary" id="logo-remove">Retirer</button>' : ''}
    </div>
    <p class="hint">Une image à toi pour reconnaître « ${esc(name)} » : recadrée en carré au centre, affichée en rond ici et sur le PC.</p>`;
}

function compteName(id) {
  const c = state.all.comptes.find((x) => x.id === id);
  return c ? c.name : '?';
}

/** « vers X » ou « depuis X » pour un virement entre comptes, sinon vide. */
function transferNote(r) {
  if (r.received) return `depuis ${compteName(r.compte_id)}`;
  return r.vers_compte_id ? `vers ${compteName(r.vers_compte_id)}` : '';
}

/** Titre d'un jour dans une liste d'opérations (v107) : « Aujourd’hui », « Hier », « Samedi 12 décembre ». */
const WEEKDAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
function dayLabel(iso) {
  const today = todayIso();
  if (iso === today) return 'Aujourd’hui';
  if (iso === addDays(today, -1)) return 'Hier';
  if (iso === addDays(today, 1)) return 'Demain';
  const wd = WEEKDAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
  return `${wd} ${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}${iso.slice(0, 4) !== today.slice(0, 4) ? ` ${iso.slice(0, 4)}` : ''}`;
}
/** Opérations regroupées par jour (dans l'ordre donné), avec le total du jour. */
function byDay(events, rowFn) {
  let html = '', i = 0;
  while (i < events.length) {
    const day = events[i].due;
    let j = i, net = 0;
    while (j < events.length && events[j].due === day) { net += (events[j].row.kind === 'Revenu' ? 1 : -1) * events[j].amount; j += 1; }
    html += `<p class="day-head"><span>${dayLabel(day)}</span><span>${net > 0 ? '+' : net < 0 ? '−' : ''}${euro(Math.abs(net))}</span></p>`
      + events.slice(i, j).map(rowFn).join('');
    i = j;
  }
  return html;
}

function eventRow(e, noDate = false) {
  const r = e.row;
  let when = noDate === true ? '' : frDate(e.due);
  if (transferNote(r)) when += ` · ${transferNote(r)}`;
  if (r.id < 0) {
    when += ' · fixe';
    if (r.override !== null && r.override !== undefined) when += ' (modifié ce mois)';
  }
  if (subOf(r)) when += ` · ${subOf(r).name}`;
  when = when.replace(/^ · /, '');
  const plus = r.kind === 'Revenu';
  return `<button type="button" class="row" data-item="${r.id}" data-due="${e.due}">
      ${catIcon(r.category)}
      <span class="body"><span class="title">${esc(r.title)}</span>
        <span class="sub">${noDate === true ? esc([r.category, when].filter(Boolean).join(' · '))
          : `${when ? `${esc(when)} · ` : ''}${esc(r.category)}`}</span></span>
      <span class="amount ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${euro(e.amount)}</span>
    </button>`;
}

function renderDashboard() {
  const balance = getBalance();
  const ref = balanceReference();
  const free = balance === null ? null : availableMoney(balance);
  const bank = bankAfterCard(balance);
  const carry = balance === null || state.selected !== currentMonth() ? null : carryOver(balance);
  const first = state.selected === currentMonth() && noCarry();
  const ym = state.selected;
  const { income, out, paid, events } = summary(ym);
  const isToday = ym === currentMonth();
  const today = todayIso();
  // Seulement ce qui a déjà eu lieu, les 10 plus récentes, à leur date d'achat (le détail est dans Opérations).
  const done = occurrences(...monthPeriod(ym)).filter((e) => e.due <= today).slice(0, 10);
  const metric = (label, value, color, id = '') =>
    `<${id ? `button type="button" id="${id}"` : 'div'} class="metric"><small>${label}</small><b style="color:${color}">${euro(value)}</b></${id ? 'button' : 'div'}>`;
  view.innerHTML = `
    <button type="button" class="hero" id="balance">
      <small>SOLDE ACTUEL</small>
      <strong>${balance === null ? '— €' : euro(balance)}</strong>
      <span>${ref ? `Depuis le ${frDate(ref.as_of)} · appui long pour modifier` : 'Touche ici pour saisir ton solde bancaire actuel'}</span>
      ${balance !== null ? pendingByDate().slice(0, 3).filter(([, v]) => v).map(([d, v]) =>
        `<span class="pending">À prélever le ${frDate(d)} : ${euro(-v)}</span>`).join('') : ''}
      ${free ? `<span class="free">Disponible jusqu’au ${+free[1].slice(8, 10)} ${MONTHS[+free[1].slice(5, 7) - 1]}
        <b style="color:var(${free[0] >= 0 ? '--green' : '--red'})">${euro(free[0])}</b>
        <em>solde − dépenses du mois pas encore passées (prélèvement carte du mois compris)${cushionNow() ? ` − coussin mis de côté (${euro(cushionNow())})` : ''}${roundupNow() ? ` − arrondis mis de côté (${euro(roundupNow())})` : ''}</em>${toReceiveLine()}</span>` : ''}
      ${bank ? `<span class="free">Compte en banque après les prélèvements carte
        <b style="color:var(${bank.amount >= 0 ? '--green' : '--red'})">${euro(bank.amount)}</b>
        <em>le ${frDate(bank.date)}, une fois prélevés tous les achats carte déjà faits</em></span>` : ''}
    </button>
    ${isToday ? nextMonthCard(balance) : ''}
    <button type="button" class="primary wide menu-add" id="d-add">＋ Ajouter une dépense ou une rentrée</button>
    <div class="monthbar">
      <button type="button" class="icon-btn" data-month="-1" aria-label="Mois précédent">‹</button>
      <span class="label">${monthLabel(ym)}</span>
      <button type="button" class="icon-btn" data-month="1" aria-label="Mois suivant">›</button>
    </div>
    ${periodHint()}
    ${isToday ? '' : '<p style="text-align:center;margin:-6px 0 10px"><button type="button" class="chip" id="today">Revenir à aujourd’hui</button></p>'}
    <div class="metrics">
      ${metric('Revenus prévus ›', bilanParts(ym).fixedIn, 'var(--green)', 'incomes')}
      ${metric('Dépenses prévues ›', out - paid, out - paid > 0 ? 'var(--red)' : 'var(--muted)', 'upcoming')}
      ${metric('Déjà dépensé ›', paid, 'var(--text)', 'spending')}
      <button type="button" class="metric has-info" id="bilan"><small>Bilan du mois ›</small><b style="color:var(--blue)">${euro(income - out)}</b>
        ${first ? '<span class="carry" style="color:var(--muted)">Pas de report : 1er mois dans Kompte</span>'
          : carry === null ? '' : `<span class="carry" style="color:var(${carry >= 0 ? '--green' : '--red'})">Report du mois dernier : ${carry > 0 ? '+' : ''}${euro(carry)}</span>`}
        <span class="info-dot" id="bilan-i" role="button" aria-label="Explication du bilan et du report">i</span></button>
      <p class="info-pop" id="bilan-info" hidden>${BILAN_INFO}${first ? `<br><br>${FIRST_MONTH_INFO}` : ''}</p>
      ${budgetTile(ym)}
    </div>
    ${isToday ? roundupCard() : ''}
    <button type="button" class="notes-btn" id="notes">Notes${state.data.notes.length ? ` (${state.data.notes.length})` : ''}</button>
    <h2>Dernières opérations</h2>
    <div class="list">${byDay(done, (e) => eventRow(e, true)) || '<p class="empty">Aucune opération passée ce mois-ci.</p>'}</div>
    ${done.length ? '<p class="note">Toutes les opérations du mois : onglet Opérations.</p>' : ''}`;
  const reminder = $('#sheet').hidden ? payReminder() : null;
  if (reminder) paySheet(reminder);
}

// ------------------------------------------------------------------- notes
function fixedAmount(g) {
  const ym = todayIso().slice(0, 7);
  const versions = state.data.fixed_versions.filter((v) => v.group_id === g.id)
    .sort((a, b) => (a.start_month < b.start_month ? 1 : -1));
  const version = versions.find((v) => v.start_month <= ym && (!v.end_month || v.end_month > ym)) || versions[0];
  return version ? version.amount_cents : 0;
}

/** Ce qu'une note peut accompagner : mêmes règles que note_targets() du PC. */
function noteTargets() {
  const items = [...state.data.items].sort((a, b) => (a.first_date < b.first_date ? 1 : a.first_date > b.first_date ? -1 : b.id - a.id));
  return [
    ...items.map((r) => ({ key: `i${r.id}`, title: r.title, kind: r.kind, amount: r.total_cents, detail: frDate(r.first_date) })),
    ...state.data.fixed_groups.map((g) => ({ key: `g${g.id}`, title: g.title, kind: g.kind, amount: fixedAmount(g), detail: 'montant fixe' })),
  ];
}
const noteKey = (n) => (n.item_id !== null ? `i${n.item_id}` : n.group_id !== null ? `g${n.group_id}` : '');
const signedText = (t) => `${t.kind === 'Revenu' ? '+' : '−'}${euro(t.amount)}`;

function notesSheet() {
  const notes = [...state.data.notes].sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.id - a.id));
  const targets = noteTargets();
  const rows = notes.map((n) => {
    const link = targets.find((t) => t.key === noteKey(n));
    const preview = n.body.split(/\s+/).filter(Boolean).join(' ');
    // Colonne de droite uniquement pour une note associée : sinon, rien du tout.
    return `<button type="button" class="row" data-note="${n.id}">
        <span class="body"><span class="title">${esc(n.title || 'Note sans titre')}</span>
          ${preview ? `<span class="sub">${esc(preview)}</span>` : ''}</span>
        ${link ? `<span class="note-link"><span>${esc(link.title)}</span>
          <span class="amount ${link.kind === 'Revenu' ? 'plus' : 'minus'}">${signedText(link)}</span></span>` : ''}
      </button>`;
  }).join('');
  openSheet(`
    <h3>Notes</h3>
    <button type="button" class="primary wide" id="add-note">+ Nouvelle note</button>
    <div class="list">${rows || '<p class="empty">Aucune note pour ce compte.</p>'}</div>
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="secondary" data-close>Fermer</button></div>`, async () => {});
}

function noteSheet(note) {
  const key = note ? noteKey(note) : '';
  const options = noteTargets().map((t) =>
    `<option value="${t.key}" ${t.key === key ? 'selected' : ''}>${esc(`${t.title} · ${t.detail} · ${signedText(t)}`)}</option>`).join('');
  openSheet(`
    <h3>${note ? 'Modifier la note' : 'Nouvelle note'}</h3>
    <label class="field" for="n-title">Titre</label>
    <input class="input" id="n-title" autocomplete="off" value="${note ? esc(note.title) : ''}">
    <label class="field" for="n-body">Texte</label>
    <textarea class="input" id="n-body" rows="7">${note ? esc(note.body) : ''}</textarea>
    <p class="hint">Calcul rapide : écris par exemple 12,50 + 30 = et le résultat s'ajoute tout seul.</p>
    <label class="field" for="n-link">Associer une transaction ou un montant fixe (facultatif)</label>
    <select class="input" id="n-link"><option value="">Aucun</option>${options}</select>
    <p class="error-text"></p>
    <div class="actions">
      ${note ? '<button type="button" class="secondary danger" id="n-delete">Supprimer</button>' : ''}
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const title = form.querySelector('#n-title').value.trim();
    const body = form.querySelector('#n-body').value.trim();
    if (!title && !body) throw new Error('Écris un titre ou un texte.');
    const link = form.querySelector('#n-link').value;
    const fields = { title, body, updated_at: utcStamp(),
                     item_id: link[0] === 'i' ? Number(link.slice(1)) : null,
                     group_id: link[0] === 'g' ? Number(link.slice(1)) : null };
    if (note) await check(sb.from('notes').update(fields).eq('id', note.id));
    else await check(sb.from('notes').insert({ id: newId(), compte_id: state.compte, created_at: fields.updated_at, ...fields }));
  });
  const form = $('#sheet-form');
  const del = form.querySelector('#n-delete');
  if (del) {
    del.addEventListener('click', async () => {
      if (!confirm('Supprimer cette note ?')) return;
      try {
        await check(sb.from('notes').delete().eq('id', note.id));
        closeSheet();
        await refresh(true);
      } catch (e) {
        form.querySelector('.error-text').textContent = e.message;
      }
    });
  }
}

/** Dépenses qui restent à payer dans le mois (touche sur « Dépenses prévues »). */
function upcomingSheet() {
  const today = todayIso();
  const events = summary(state.selected).events.filter((e) => e.row.kind === 'Dépense' && e.due > today).reverse();
  const total = events.reduce((sum, e) => sum + e.amount, 0);
  openSheet(`
    <h3>Dépenses prévues</h3>
    <p class="hint" style="text-align:center;margin-top:0">${monthLabel(state.selected)} · encore ${euro(total)} à payer</p>
    <div class="list" style="margin-top:12px">${events.map(eventRow).join('') || '<p class="empty">Plus aucune dépense prévue ce mois-ci.</p>'}</div>
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="primary" data-close>Fermer</button></div>`, async () => {});
}

/** Détail du bilan d'un mois (= bilan_parts du PC). Revenus fixes = échéances de montants fixes (virements fixes reçus
    compris) ; autres revenus = remboursements, retraits d'épargne, revenus ponctuels. Report : seulement le mois en cours. */
function bilanParts(ym) {
  const today = todayIso();
  const { events } = summary(ym);
  const p = { fixedIn: 0, otherIn: 0, paidOut: 0, futureOut: 0, fixed: [], others: [], carry: null };
  for (const e of events) {
    if (e.row.kind === 'Revenu') {
      if (e.row.id < 0) { p.fixedIn += e.amount; p.fixed.push(e); } else { p.otherIn += e.amount; p.others.push(e); }
    } else if (e.due <= today) p.paidOut += e.amount;
    else p.futureOut += e.amount;
  }
  p.bilan = p.fixedIn + p.otherIn - p.paidOut - p.futureOut;
  p.first = ym === currentMonth() && noCarry();
  const balance = getBalance();
  if (balance !== null && ym === currentMonth() && !p.first) {
    p.carry = carryParts(balance);
  }
  return p;
}
const byDate = (a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0);

/** Revenus fixes du mois choisi (salaire, virements fixes reçus…), les autres revenus sont dans le bilan. */
function incomeSheet() {
  const today = todayIso();
  const p = bilanParts(state.selected);
  const list = [...p.fixed].sort(byDate);
  const received = list.filter((e) => e.due <= today).reduce((t, e) => t + e.amount, 0);
  openSheet(`
    <h3>Revenus prévus</h3>
    <p class="hint" style="text-align:center;margin-top:0">${monthLabel(state.selected)} · ${euro(p.fixedIn)} de revenus fixes
      ${received && received < p.fixedIn ? `· ${euro(received)} déjà reçus` : ''}</p>
    ${periodHint()}
    <div class="list" style="margin-top:12px">${list.map(eventRow).join('') || '<p class="empty">Aucun revenu fixe ce mois-ci.</p>'}</div>
    ${p.otherIn ? `<p class="hint" style="margin-top:12px">Autres revenus ce mois-ci (remboursements, retraits d’épargne…) :
      ${euro(p.otherIn)}. Ils comptent dans le bilan du mois.</p>` : ''}
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="primary" data-close>Fermer</button></div>`, async () => {});
}

/** Le calcul du bilan du mois, ligne par ligne, et celui du report du mois dernier. */
function bilanSheet() {
  const ym = state.selected;
  const p = bilanParts(ym);
  const line = (label, value, color, strong = false, plain = false) => `<div class="calc-line${strong ? ' total' : ''}"><span>${label}</span>
      <b style="color:var(${color})">${value > 0 && !strong && !plain ? '+' : value < 0 ? '−' : ''}${euro(Math.abs(value))}</b></div>`;
  const others = p.others.length ? `<details class="calc-more"><summary>Voir les ${p.others.length} autre${p.others.length > 1 ? 's' : ''} revenu${p.others.length > 1 ? 's' : ''}</summary>
      <div class="list">${[...p.others].sort(byDate).map(eventRow).join('')}</div></details>` : '';
  const c = p.carry;
  openSheet(`
    <h3>Bilan du mois</h3>
    <p class="hint" style="text-align:center;margin-top:0">${monthLabel(ym)}</p>
    ${periodHint()}
    <div class="calc">
      ${line('Revenus fixes', p.fixedIn, '--green')}
      ${p.otherIn ? line('Autres revenus (remboursements…)', p.otherIn, '--green') : ''}
      ${line('Dépenses déjà passées', -p.paidOut, '--red')}
      ${line('Dépenses à venir', -p.futureOut, '--red')}
      ${line('Bilan du mois', p.bilan, '--blue', true)}
    </div>
    ${others}
    <p class="hint">Revenus du mois moins toutes ses dépenses (passées et prévues). Positif : le mois rapporte plus qu’il ne coûte.</p>
    ${p.first ? `<h4 class="calc-title">Report du mois dernier</h4><p class="hint">${FIRST_MONTH_INFO}</p>` : ''}
    ${c ? `<h4 class="calc-title">Report du mois dernier</h4>
    <div class="calc">
      ${line('Solde actuel', c.balance, '--text', false, true)}
      ${line('Déjà passé pour ce mois-ci (retiré)', -c.passed, c.passed >= 0 ? '--red' : '--green')}
      ${c.older ? line('Prélèvement carte du mois dernier pas encore passé', c.older, '--red') : ''}
      ${line('Report du mois dernier', c.total, c.total >= 0 ? '--green' : '--red', true)}
    </div>
    <p class="hint">Ce qui restait au début du mois, une fois payé tout ce qui concerne le mois dernier (son prélèvement
      carte compris). Affiché pour information, il n’est pas ajouté au disponible.</p>` : ''}
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="primary" data-close>Fermer</button></div>`, async () => {});
}

// ------------------------------------------------ répartition des dépenses du mois (graphique en anneau)
/** [{name, color, total, subs: [{name, total}], events}] du plus gros au plus petit. paidOnly : seulement le déjà passé. */
function spendingByCategory(ym, paidOnly) {
  const today = todayIso();
  const map = new Map();
  for (const e of summary(ym).events) {
    if (e.row.kind !== 'Dépense' || (paidOnly && e.due > today)) continue;
    const name = e.row.category;
    if (!map.has(name)) map.set(name, { name, color: category(name).color, total: 0, subs: new Map(), events: [] });
    const c = map.get(name);
    c.total += e.amount;
    c.events.push(e);
    const sub = subOf(e.row);
    const subName = sub ? sub.name : 'Sans sous-catégorie';
    c.subs.set(subName, (c.subs.get(subName) || 0) + e.amount);
  }
  return [...map.values()].sort((a, b) => b.total - a.total).map((c) => ({
    ...c, subs: [...c.subs].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total) }));
}
/** Anneau SVG (cercle de périmètre 100 : chaque part = son pourcentage). */
function donutSvg(parts, total, selected) {
  let at = 0;
  const arcs = parts.map((p) => {
    const pct = (p.total / total) * 100;
    const arc = `<circle cx="21" cy="21" r="15.9155" fill="none" stroke="${p.color}" stroke-width="6"
      stroke-dasharray="${Math.max(0, pct - (parts.length > 1 ? 0.4 : 0)).toFixed(3)} ${(100 - pct + (parts.length > 1 ? 0.4 : 0)).toFixed(3)}"
      stroke-dashoffset="${(25 - at).toFixed(3)}" opacity="${selected && selected !== p.name ? 0.25 : 1}"/>`;
    at += pct;
    return arc;
  }).join('');
  const shown = selected ? parts.find((p) => p.name === selected) : null;
  return `<svg class="donut" viewBox="0 0 42 42" role="img" aria-label="Répartition des dépenses">
      <circle cx="21" cy="21" r="15.9155" fill="none" stroke="var(--input)" stroke-width="6"/>${arcs}
      <text x="21" y="20" class="donut-sub">${esc(shown ? shown.name : 'Dépenses')}</text>
      <text x="21" y="25" class="donut-total">${euro(shown ? shown.total : total)}</text>
    </svg>`;
}
let pieView = { paid: true, cat: null };
function spendingSheet(paidOnly = false, selected = null) {
  const ym = state.selected;
  const parts = spendingByCategory(ym, paidOnly);
  const total = parts.reduce((t, p) => t + p.total, 0);
  if (selected && !parts.some((p) => p.name === selected)) selected = null;
  const pct = (v) => (total ? `${Math.round((v / total) * 100)} %` : '');
  const rows = parts.map((p) => {
    const open = p.name === selected;
    const detail = !open ? '' : `<div class="pie-detail">
        ${p.subs.length > 1 || p.subs[0].name !== 'Sans sous-catégorie' ? p.subs.map((s) =>
          `<div class="pie-sub"><span>${esc(s.name)}</span><span>${euro(s.total)} · ${Math.round((s.total / p.total) * 100)} %</span></div>`).join('') : ''}
        <div class="list">${[...p.events].reverse().map(eventRow).join('')}</div>
      </div>`;
    return `<button type="button" class="row pie-row${open ? ' open' : ''}" data-pie-cat="${esc(p.name)}">
        ${catIcon(p.name)}
        <span class="body"><span class="title">${esc(p.name)}</span>
          <span class="sub">${p.events.length} opération${p.events.length > 1 ? 's' : ''} · ${pct(p.total)}</span></span>
        <span class="amount minus">${euro(p.total)}</span>
      </button>${detail}`;
  }).join('');
  openSheet(`
    <h3>Répartition des dépenses</h3>
    <p class="hint" style="text-align:center;margin-top:0">${monthLabel(ym)}</p>
    <div class="segmented pie-mode">
      <button type="button" data-pie-mode="all" class="${paidOnly ? '' : 'on'}">Tout le mois</button>
      <button type="button" data-pie-mode="paid" class="${paidOnly ? 'on' : ''}">Déjà dépensé</button>
    </div>
    ${total ? `${donutSvg(parts, total, selected)}
      <p class="hint" style="text-align:center">Touche une catégorie pour voir son détail.</p>
      <div class="list">${rows}</div>` : '<p class="empty">Aucune dépense pour ce mois.</p>'}
    <p class="error-text"></p>
    <div class="actions"><button type="button" class="primary" data-close>Fermer</button></div>`, async () => {});
  // État de la fenêtre gardé à part : un attribut posé sur le formulaire y resterait pour les fenêtres suivantes
  // (un clic dans une transaction était alors pris pour un clic sur une catégorie du graphique).
  pieView = { paid: paidOnly, cat: selected };
}

/** Toutes les opérations du mois choisi (année puis mois, chacun avec ses flèches). Lecture seule. */
function renderTransactions() {
  const ym = state.selected;
  const { events } = summary(ym);
  // Toutes les catégories, y compris celles créées à la main ou supprimées depuis.
  const known = categories().map((c) => c.name);
  const extra = [...new Set(events.map((e) => e.row.category))].filter((n) => !known.includes(n)).sort((a, b) => a.localeCompare(b, 'fr'));
  const names = [...known, ...extra];
  state.cats = state.cats.filter((n) => names.includes(n));
  const chosen = state.cats;
  const needle = state.query.toLowerCase();
  const today = todayIso();
  const matching = events.filter((e) => (!chosen.length || chosen.includes(e.row.category))
    && (!needle || e.row.title.toLowerCase().includes(needle)
    || e.row.category.toLowerCase().includes(needle) || amountText(e.amount).includes(needle.replace('.', ','))));
  // Par défaut : seulement les opérations déjà passées (date ≤ aujourd'hui) ; « À venir » montre les autres.
  const futureCount = matching.filter((e) => e.due > today).length;
  const shown = opsOrder(state.opsFuture ? matching : matching.filter((e) => e.due <= today));
  const income = shown.reduce((sum, e) => sum + (e.row.kind === 'Revenu' ? e.amount : 0), 0);
  const out = shown.reduce((sum, e) => sum + (e.row.kind === 'Revenu' ? 0 : e.amount), 0);
  const filterLabel = !chosen.length ? 'Catégories : toutes'
    : chosen.length === 1 ? `Catégorie : ${esc(chosen[0])}` : `Catégories : ${chosen.length} choisies`;
  const filterGrid = !state.catsOpen ? '' : `<div class="cats filter-cats">${names.map((n) => {
    const c = category(n);
    return `<button type="button" data-filter-cat="${esc(n)}" class="${chosen.includes(n) ? 'on' : ''}" style="--c:${c.color}">
       ${catIcon(n)}<span>${esc(n)}</span></button>`;
  }).join('')}</div>`;
  const rowOf = (e) => {
    const r = e.row;
    const plus = r.kind === 'Revenu';
    let details = r.category; // la date est dans le titre du jour (v107)
    if (transferNote(r)) details += ` · ${transferNote(r)}`;
    if (isCard(r)) details += ' · carte';
    if (subOf(r)) details += ` · ${subOf(r).name}`;
    if (debitDate(r, e.due) !== e.due) details += ` · débit le ${frDate(debitDate(r, e.due))}`;
    if (r.id < 0) details += ' · fixe';
    else if (r.installments > 1) {
      const index = (+e.due.slice(0, 4) - +r.first_date.slice(0, 4)) * 12 + (+e.due.slice(5, 7) - +r.first_date.slice(5, 7));
      details += ` · ${index + 1}/${r.installments}`;
    } else if (r.frequency !== 'Unique') details += ` · ${r.frequency.toLowerCase()}`;
    return `<button type="button" class="row" data-item="${r.id}" data-due="${e.due}">
        ${catIcon(r.category)}
        <span class="body"><span class="title">${esc(r.title)}</span><span class="sub">${esc(details)}</span></span>
        <span class="amount ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${euro(e.amount)}</span>
      </button>`;
  };
  const rows = byDay(shown, rowOf);
  const month = MONTHS[+ym.slice(5, 7) - 1];
  const cardMode = state.cardOnly && !!cardConf(state.compte);
  const statements = cardMode ? cardStatements(ym, chosen, needle) : [];
  const cardCount = statements.reduce((n, st) => n + st.rows.length, 0);
  view.innerHTML = `
    <div class="monthbar year">
      <button type="button" class="icon-btn" data-month="-12" aria-label="Année précédente">‹</button>
      <span class="label">${ym.slice(0, 4)}</span>
      <button type="button" class="icon-btn" data-month="12" aria-label="Année suivante">›</button>
    </div>
    <div class="monthbar">
      <button type="button" class="icon-btn" data-month="-1" aria-label="Mois précédent">‹</button>
      <span class="label">${month[0].toUpperCase() + month.slice(1)}</span>
      <button type="button" class="icon-btn" data-month="1" aria-label="Mois suivant">›</button>
    </div>
    ${periodHint()}
    ${cardMode ? `<div class="totals"><span>💳 ${cardCount} achat${cardCount > 1 ? 's' : ''}</span>
      <span class="minus">−${euro(statements.reduce((t, st) => t + st.total, 0))}</span></div>`
    : `<div class="totals"><span class="plus">+${euro(income)}</span><span class="minus">−${euro(out)}</span>
      <span>= ${euro(income - out)}</span></div>`}
    <input class="search" id="search" type="search" placeholder="Rechercher dans le mois…" value="${esc(state.query)}">
    <div class="filter-bar">
      <button type="button" class="filter-btn" id="cat-filter">${filterLabel} ${state.catsOpen ? '▲' : '▼'}</button>
      ${chosen.length ? '<button type="button" class="chip" id="cat-reset">Tout afficher</button>' : ''}
      ${cardConf(state.compte) ? `<button type="button" class="filter-btn${cardMode ? ' on' : ''}" id="card-only">💳 Carte</button>` : ''}
    </div>
    ${filterGrid}
    ${cardMode ? '' : `<div class="filter-bar ops-bar">
      <button type="button" class="filter-btn" id="ops-sort">${state.opsAsc ? '↑ Plus anciennes d’abord' : '↓ Plus récentes d’abord'}</button>
      ${futureCount || state.opsFuture ? `<button type="button" class="filter-btn${state.opsFuture ? ' on' : ''}" id="ops-future">📅 À venir${futureCount ? ` (${futureCount})` : ''}</button>` : ''}
    </div>`}
    ${cardMode ? cardStatementsHtml(statements)
    : `<div class="list">${rows || `<p class="empty">${state.query || chosen.length ? 'Aucune opération trouvée.'
      : futureCount && !state.opsFuture ? `Aucune opération passée. ${futureCount} à venir : touche « 📅 À venir ».` : 'Aucune opération ce mois-ci.'}</p>`}</div>
    ${cashRowsOfMonth(ym)}`}`;
}
/** Trie des opérations par date selon le choix de l'onglet Opérations (occurrences() les rend des plus récentes aux plus anciennes). */
/** Ouvre un onglet ; arriver sur Opérations remet le mois Kompte en cours et cache les opérations à venir. */
function openTab(name) {
  if (name === 'transactions' && state.tab !== 'transactions') { state.selected = currentMonth(); state.opsFuture = false; }
  state.tab = name; window.scrollTo(0, 0); render();
}
function opsOrder(list) {
  return state.opsAsc ? [...list].reverse() : list;
}
/** Achats de la carte à débit différé regroupés par relevé (= card_statements du PC) : relevés dont un achat ou le
    prélèvement tombe dans la période du mois, avec tous leurs achats. [{start, end, debit, rows: [e], total}]. */
function cardStatements(ym, chosen = [], needle = '') {
  const conf = cardConf(state.compte);
  if (!conf) return [];
  const [start, end] = monthPeriod(ym);
  const groups = {}, shown = new Set();
  for (const e of occurrences(addDays(start, -DEFERRED_LOOKBACK), addDays(end, 40))) {
    if (!isCard(e.row)) continue;
    const debit = cardDebit(conf, e.due);
    if ((start <= e.due && e.due < end) || (start <= debit && debit < end)) shown.add(debit); // relevé affiché en entier
    if (chosen.length && !chosen.includes(e.row.category)) continue;
    if (needle && !(e.row.title.toLowerCase().includes(needle) || e.row.category.toLowerCase().includes(needle)
      || amountText(e.amount).includes(needle.replace('.', ',')))) continue;
    const cycleEnd = cardCycleEnd(conf, e.due);
    const first = addDays(dueInMonth(monthShift(cycleEnd, -1).slice(0, 7), conf.cutoff), 1);
    const g = groups[debit] = groups[debit] || { start: first, end: cycleEnd, debit, rows: [], total: 0 };
    g.rows.push(e);
    g.total -= signed(e); // remboursement : en moins
  }
  return Object.keys(groups).sort().filter((k) => shown.has(k)).map((k) => groups[k]);
}
function cardStatementsHtml(list) {
  if (!list.length) return '<p class="empty">Aucun achat carte ce mois-ci.</p>';
  const today = todayIso();
  return list.map((st) => `<div class="card-head"><span>Relevé du ${frDate(st.start)} au ${frDate(st.end)}</span>
      <span class="${st.total > 0 ? 'minus' : 'plus'}">${st.total > 0 ? '−' : '+'}${euro(Math.abs(st.total))}</span></div>
    <p class="hint">${st.debit <= today ? 'Prélevé' : 'Sera prélevé'} le ${frDate(st.debit)} · ${st.rows.length} achat${st.rows.length > 1 ? 's' : ''}</p>
    <div class="list">${[...st.rows].sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)).map((e) => {
      const sub = subOf(e.row);
      return `<button type="button" class="row" data-item="${e.row.id}" data-due="${e.due}">${catIcon(e.row.category)}
        <span class="body"><span class="title">${esc(e.row.title)}</span><span class="sub">${esc(e.row.category)} · ${frDate(e.due)}${sub ? ` · ${esc(sub.name)}` : ''}</span></span>
        <span class="amount ${e.row.kind === 'Revenu' ? 'plus">+' : 'minus">−'}${euro(e.amount)}</span></button>`;
    }).join('')}</div>`).join('');
}
/** Dépenses « En espèce » du mois, hors totaux (le retrait y compte déjà). */
function cashRowsOfMonth(ym) {
  const today = todayIso();
  const list = opsOrder(occurrences(...monthPeriod(ym), true)
    .filter((e) => isCashCat(e.row.category) && (state.opsFuture || e.due <= today)));
  if (!list.length) return '';
  return `<h2>Payé en espèces <small class="muted-s">(hors solde)</small></h2><div class="list">${list.map((e) => {
    const plus = e.row.kind === 'Revenu', sub = subOf(e.row);
    return `<button type="button" class="row cash-row" data-item="${e.row.id}" data-due="${e.due}">${catIcon(e.row.category)}
      <span class="body"><span class="title">${esc(e.row.title)}</span><span class="sub">${sub ? esc(sub.name) : 'En espèce'} · ${frDate(e.due)}</span></span>
      <span class="amount ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${euro(e.amount)}</span></button>`;
  }).join('')}</div>`;
}

/** Montants fixes : toucher une ligne pour la modifier, changer un seul mois, l'arrêter ou la supprimer. */
function renderFixed() {
  const ym = todayIso().slice(0, 7);
  // Même ordre que sur le PC ; un montant fixe tout neuf arrive en tête.
  const order = (state.all.kv.fixed_order || {})[state.compte];
  const rank = new Map((Array.isArray(order) ? order : []).map((id, i) => [id, i]));
  const place = (g) => (rank.has(g.id) ? rank.get(g.id) : -1);
  const groups = [...state.data.fixed_groups].sort((a, b) => place(a) - place(b) || b.id - a.id);
  // Case « Fait » : dépenses fixes du mois Kompte en cours pas encore passées (ou déjà cochées, pour décocher).
  const today = todayIso(), doneMap = fixedDone();
  const due = new Map();
  for (const e of fixedEvents(...monthPeriod(currentMonth()))) {
    const key = `${-e.row.id}|${e.planned.slice(0, 7)}`;
    if (e.row.kind === 'Dépense' && !isCard(e.row) && (e.planned > today || doneMap[key]) && !due.has(-e.row.id)) due.set(-e.row.id, { e, key, done: doneMap[key] });
  }
  const day = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
  const doneLine = (g) => {
    const x = due.get(g.id);
    if (!x) return '';
    return x.done
      ? `<span class="done-line"><span class="done-box on" data-done="${x.key}" data-on="1">☑ Fait</span> le ${day(x.done)} · prévu le ${day(x.e.planned)}</span>`
      : `<span class="done-line"><span class="done-box" data-done="${x.key}">☐ Fait</span> avant le ${day(x.e.planned)}</span>`;
  };
  const rows = groups.map((g) => {
    const version = state.data.fixed_versions.filter((v) => v.group_id === g.id && v.start_month <= ym
      && (!v.end_month || v.end_month > ym)).sort((a, b) => (a.start_month < b.start_month ? 1 : -1))[0];
    const plus = g.kind === 'Revenu';
    return `<button type="button" class="row" data-fixed="${g.id}">
        ${catIcon(g.category)}
        <span class="body"><span class="title">${esc(g.title)}</span>
          <span class="sub">${esc(g.category)}${subOf({ id: -g.id, category: g.category }) ? ` · ${esc(subOf({ id: -g.id, category: g.category }).name)}` : ''}${transferNote(g) ? ` · ${esc(transferNote(g))}` : ''}${version ? ` · le ${version.day_of_month} du mois` : ''}</span>${doneLine(g)}</span>
        ${version ? `<span class="amount ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${euro(version.amount_cents)}</span>`
    : '<span class="sub">Pas actif ce mois-ci</span>'}
      </button>`;
  }).join('');
  view.innerHTML = `
    <h2>Montants fixes</h2>
    <button type="button" class="primary wide" id="add-fixed">+ Ajouter un montant fixe</button>
    <div class="list">${rows || '<p class="empty">Aucun montant fixe enregistré.</p>'}</div>
    <p class="note">Touche un montant fixe pour le modifier, changer un seul mois ou l'arrêter.
      « ☐ Fait » : le paiement ou le retrait est déjà fait avant sa date ; il est retiré du solde aujourd'hui.</p>`;
}

// ------------------------------------------------------ épargne (= accounts_page du PC)
// Poches d'épargne (= kompte.py) : réglage partagé « savings_pockets »
// {accounts: {compte épargne: [{id, name, start}]}, items: {transaction: poche}, groups: {montant fixe: poche}}.
// Une poche = son montant de départ + les virements qui lui sont attribués ; le reste du compte est « Non réparti ».
function pocketsData() {
  const raw = state.all && state.all.kv.savings_pockets;
  const ok = raw && typeof raw === 'object';
  const part = (key) => (ok && raw[key] && typeof raw[key] === 'object' && !Array.isArray(raw[key]) ? raw[key] : {});
  return { accounts: part('accounts'), items: part('items'), groups: part('groups') };
}
function pocketsOf(accountId) {
  const list = pocketsData().accounts[accountId];
  return Array.isArray(list) ? list.filter((p) => p && Number.isFinite(Number(p.id)) && typeof p.name === 'string')
    .map((p) => ({ id: Number(p.id), name: p.name, start: Number.isInteger(p.start) ? p.start : 0 })) : [];
}
/** Répartition d'un virement (transaction 'items' ou montant fixe 'groups') dans les poches du compte :
    [[poche, montant signé]]. Réglage = une poche (tout le virement) ou {poche: montant} ; si les montants
    dépassent le virement (mois fixe plus petit), ils sont réduits en proportion. Le reste est non réparti. */
function pocketParts(kind, id, accountId, cents) {
  const value = pocketsData()[kind][id];
  const valid = new Set(pocketsOf(accountId).map((p) => p.id));
  if (typeof value === 'number' || (typeof value === 'string' && value !== '')) {
    return valid.has(Number(value)) ? [[Number(value), cents]] : [];
  }
  if (!value || typeof value !== 'object') return [];
  const parts = Object.entries(value).map(([p, c]) => [Number(p), c])
    .filter(([p, c]) => valid.has(p) && Number.isInteger(c) && c > 0);
  const sum = parts.reduce((t, [, c]) => t + c, 0);
  const whole = Math.abs(cents);
  const sign = cents < 0 ? -1 : 1;
  return parts.map(([p, c]) => [p, sign * (sum > whole ? Math.floor((c * whole) / sum) : c)]);
}
async function savePockets(value) {
  const raw = state.all.kv.savings_pockets && typeof state.all.kv.savings_pockets === 'object' ? state.all.kv.savings_pockets : {};
  const full = { ...raw, ...value };
  state.all.kv.savings_pockets = full;
  await check(sb.from('kv_settings').upsert({ key: 'savings_pockets', value: full }, { onConflict: 'user_id,key' }));
}
/** Enregistre la répartition d'un virement : null (non réparti) ou {poche: montant}. */
async function setPocketOf(kind, id, split) {
  const d = pocketsData();
  const current = d[kind][id] === undefined ? null : d[kind][id];
  if (JSON.stringify(current) === JSON.stringify(split)) return;
  const map = { ...d[kind] };
  if (split === null) delete map[id]; else map[id] = split;
  await savePockets({ [kind]: map });
}

/** Virements d'un compte épargne jusqu'à aujourd'hui : [{kind, id, cents}]. */
function accountMoves(accountId) {
  const through = todayIso();
  const moves = [];
  for (const t of state.data.savings_transfers) {
    if (t.account_id !== accountId) continue;
    const item = state.all.items.find((i) => i.id === t.item_id);
    if (item && item.first_date <= through) {
      moves.push({ kind: 'items', id: item.id, cents: item.kind === 'Dépense' ? item.total_cents : -item.total_cents });
    }
  }
  const groups = new Set(state.data.fixed_savings_transfers.filter((t) => t.account_id === accountId).map((t) => t.group_id));
  if (groups.size) {
    for (const e of fixedEvents('0000-01-01', addDays(through, 1))) {
      if (groups.has(-e.row.id)) moves.push({ kind: 'groups', id: -e.row.id, cents: e.row.kind === 'Dépense' ? e.amount : -e.amount });
    }
  }
  return moves;
}
/** Solde d'un compte épargne (= Store.account_balance) : solde initial + virements jusqu'à aujourd'hui. */
function accountBalance(accountId) {
  const account = state.data.savings_accounts.find((a) => a.id === accountId);
  if (!account) return 0;
  return accountMoves(accountId).reduce((sum, m) => sum + m.cents, account.opening_cents) + virtualRoundup(accountId);
}
/** Épargne virtuelle (= virtual_roundup du PC) : la poche d'arrondi du compte, comptée sur le compte épargne choisi
    sans aucun virement (l'argent reste sur le compte courant). 0 sinon. */
function virtualRoundup(accountId) {
  const c = roundupConf();
  return c && c.virtual && c.account === accountId ? roundupPocket() || 0 : 0;
}
/** Total réel du compte, chaque poche et le non réparti (= Store.account_split). */
function accountSplit(accountId) {
  const total = accountBalance(accountId);
  const pockets = pocketsOf(accountId).map((p) => ({ ...p, cents: p.start }));
  const byId = new Map(pockets.map((p) => [p.id, p]));
  for (const m of accountMoves(accountId)) {
    for (const [pocket, cents] of pocketParts(m.kind, m.id, accountId, m.cents)) byId.get(pocket).cents += cents;
  }
  return { total, pockets, rest: total - pockets.reduce((sum, p) => sum + p.cents, 0) };
}

/** Répartition entre les poches, sous le compte épargne d'un virement (caché si le compte n'a pas de poche). */
function pocketField(initial) {
  return `<div id="f-pocket-box" data-initial="${esc(JSON.stringify(initial === undefined ? null : initial))}" hidden>
      <label class="field" id="f-pocket-label">Répartir dans les poches</label>
      <div id="f-pocket-rows"></div>
      <p class="hint" id="f-pocket-rest"></p>
    </div>`;
}
function wirePocket(form) {
  const account = form.querySelector('#f-account');
  const box = form.querySelector('#f-pocket-box');
  if (!account || !box) return;
  const amountInput = form.querySelector('#f-amount') || form.querySelector('#x-amount');
  const rows = box.querySelector('#f-pocket-rows');
  const restLine = box.querySelector('#f-pocket-rest');
  const amountNow = () => { try { return parseAmount(amountInput.value); } catch (e) { return null; } };
  const showRest = () => {
    const amount = amountNow();
    let used = 0;
    for (const input of rows.querySelectorAll('input')) { try { used += input.value.trim() ? parseAmount(input.value) : 0; } catch (e) { /* saisie en cours */ } }
    if (amount === null) { restLine.textContent = ''; return; }
    const rest = amount - used;
    const out = (form.querySelector('#f-kind .on') || {}).dataset?.kind === 'Revenu';
    restLine.textContent = rest >= 0 ? `${out ? 'Pris dans le non réparti' : 'Non réparti'} : ${euro(rest)}`
      : `Les poches dépassent le montant de ${euro(-rest)}`;
    restLine.style.color = rest >= 0 ? '' : 'var(--red)';
  };
  const fill = () => {
    const list = pocketsOf(Number(account.value));
    let initial = null;
    try { initial = JSON.parse(box.dataset.initial || 'null'); } catch (e) { initial = null; }
    const amounts = {};
    if (typeof initial === 'number' || typeof initial === 'string') amounts[Number(initial)] = amountInput.value.trim(); // ancien réglage : tout le virement
    else if (initial && typeof initial === 'object') for (const [p, c] of Object.entries(initial)) amounts[Number(p)] = amountText(c);
    box.hidden = !list.length;
    rows.innerHTML = list.map((p) => `<div class="pocket-split"><span>${esc(p.name)}</span>
        <input class="input" inputmode="decimal" autocomplete="off" placeholder="0,00" data-pocket="${p.id}" value="${esc(amounts[p.id] || '')}"></div>`).join('');
    showRest();
  };
  account.addEventListener('change', () => { box.dataset.initial = 'null'; fill(); });
  rows.addEventListener('input', showRest);
  if (amountInput) amountInput.addEventListener('input', showRest);
  form.addEventListener('pocket-kind', showRest);
  fill();
}
/** Répartition choisie : null (tout en non réparti) ou {poche: montant} ; refuse plus que le virement. */
function chosenPocket(form, amount) {
  const box = form.querySelector('#f-pocket-box');
  if (!box || box.hidden) return null;
  const split = {};
  let used = 0;
  for (const input of box.querySelectorAll('input[data-pocket]')) {
    if (!input.value.trim()) continue;
    const cents = parseAmount(input.value);
    if (cents < 0) throw new Error('Un montant de poche ne peut pas être négatif.');
    if (cents > 0) { split[input.dataset.pocket] = cents; used += cents; }
  }
  if (used > amount) throw new Error(`Les poches (${euro(used)}) dépassent le montant du virement (${euro(amount)}).`);
  return used ? split : null;
}

/** Une ligne de poche avec sa barre de remplissage (part du total réel du compte). */
function pocketLine(name, cents, total, cls = '') {
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((cents * 100) / total))) : 0;
  return `<div class="pocket ${cls} ${cents < 0 ? 'minus' : ''}">
      <div class="pocket-line"><span>${esc(name)}<span class="pct">${pct} %</span></span><span>${euro(cents)}</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
    </div>`;
}

function renderSavings() {
  const accounts = [...state.data.savings_accounts].sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  const cards = accounts.map((a) => {
    const split = accountSplit(a.id);
    const lines = split.pockets.length
      ? split.pockets.map((p) => pocketLine(p.name, p.cents, split.total)).join('') + pocketLine('Non réparti', split.rest, split.total, 'rest')
      : '';
    return `<div class="saving">
        <button type="button" class="saving-head" data-saving="${a.id}">
          ${catIcon('Épargne')}<span class="title">${esc(a.name)}</span><span class="amount">${euro(split.total)}</span>
        </button>
        ${lines}
        <div class="actions saving-actions">
          <button type="button" class="secondary" data-deposit="${a.id}">+ Verser</button>
          <button type="button" class="secondary" data-withdraw="${a.id}">− Retirer</button>
        </div>
      </div>`;
  }).join('');
  view.innerHTML = `
    <h2>Épargne</h2>
    <button type="button" class="primary wide" id="add-saving">+ Ajouter un compte épargne</button>
    <div class="list">${cards || '<p class="empty">Aucun compte épargne. Ajoute un compte pour y affecter tes virements.</p>'}</div>
    <p class="note">Le montant à droite est le solde réel du compte. Touche un compte pour le diviser en poches.
      « Verser » ajoute de l'argent (une dépense sur ton compte courant), « Retirer » en reprend (un revenu) ;
      dans les deux cas tu choisis les poches concernées. Les opérations futures comptent seulement à leur date.</p>`;
}

function pocketRow(p) {
  return `<div class="pocket-edit" data-pocket="${p ? p.id : ''}">
      <input class="input" placeholder="Nom (ex. Vacances)" autocomplete="off" value="${p ? esc(p.name) : ''}">
      <input class="input" inputmode="decimal" placeholder="Départ €" autocomplete="off" value="${p ? amountText(p.start) : '0'}">
      <button type="button" aria-label="Supprimer la poche">✕</button>
    </div>`;
}

function savingSheet(account = null) {
  const pockets = account ? pocketsOf(account.id) : [];
  openSheet(`
    <h3>${account ? 'Modifier le compte' : 'Nouveau compte épargne'}</h3>
    <label class="field" for="a-name">Nom du compte</label>
    <input class="input" id="a-name" autocomplete="off" value="${account ? esc(account.name) : ''}">
    <label class="field" for="a-opening">Solde initial (€)</label>
    <input class="input big" id="a-opening" inputmode="decimal" autocomplete="off" value="${account ? amountText(account.opening_cents) : '0'}">
    <p class="hint">Ce qu'il y avait sur le compte avant les virements enregistrés dans Kompte.</p>
    <label class="field">Poches</label>
    <p class="hint">Divise le compte pour voir où va ton épargne. Le départ est ce que la poche contient déjà ;
      ensuite chaque virement choisi pour elle s'y ajoute. Le reste du compte apparaît en « Non réparti ».</p>
    <div id="a-pockets">${pockets.map(pocketRow).join('')}</div>
    <button type="button" class="secondary wide" id="a-add-pocket" style="margin-top:8px">+ Ajouter une poche</button>
    <p class="error-text"></p>
    <div class="actions">
      ${account ? '<button type="button" class="secondary danger" id="a-delete">Supprimer</button>' : ''}
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const name = form.querySelector('#a-name').value.trim();
    if (!name) throw new Error('Le nom est obligatoire.');
    const opening = parseAmount(form.querySelector('#a-opening').value);
    const list = [...form.querySelectorAll('.pocket-edit')].map((row) => {
      const [label, start] = row.querySelectorAll('input');
      const pocketName = label.value.trim();
      if (!pocketName) throw new Error('Donne un nom à chaque poche (ou supprime-la).');
      return { id: Number(row.dataset.pocket) || newId(), name: pocketName, start: parseAmount(start.value) };
    });
    const accountId = account ? account.id : newId();
    if (account) await check(sb.from('savings_accounts').update({ name, opening_cents: opening }).eq('id', accountId));
    else await check(sb.from('savings_accounts').insert({ id: accountId, compte_id: state.compte, name, opening_cents: opening }));
    // Une poche supprimée rend ses virements au « Non réparti ».
    const d = pocketsData();
    const kept = new Set(list.map((p) => p.id));
    const removed = new Set(pockets.filter((p) => !kept.has(p.id)).map((p) => p.id));
    const clean = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => {
      if (v && typeof v === 'object') {
        const left = Object.fromEntries(Object.entries(v).filter(([p]) => !removed.has(Number(p))));
        return [k, Object.keys(left).length ? left : null];
      }
      return [k, removed.has(Number(v)) ? null : v];
    }).filter(([, v]) => v !== null));
    const accounts = { ...d.accounts };
    if (list.length) accounts[accountId] = list; else delete accounts[accountId];
    if (list.length || pockets.length) await savePockets({ accounts, items: clean(d.items), groups: clean(d.groups) });
  });
  const form = $('#sheet-form');
  const box = form.querySelector('#a-pockets');
  box.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) b.closest('.pocket-edit').remove(); });
  form.querySelector('#a-add-pocket').addEventListener('click', () => {
    box.insertAdjacentHTML('beforeend', pocketRow(null));
    box.lastElementChild.querySelector('input').focus();
  });
  if (account) {
    form.querySelector('#a-delete').addEventListener('click', async () => {
      const used = state.data.savings_transfers.some((t) => t.account_id === account.id)
        || state.data.fixed_savings_transfers.some((t) => t.account_id === account.id);
      if (used) {
        form.querySelector('.error-text').textContent = 'Ce compte possède des virements. Supprime ou réaffecte-les avant de supprimer le compte.';
        return;
      }
      if (!confirm(`Supprimer le compte épargne « ${account.name} » ?`)) return;
      try {
        await check(sb.from('savings_accounts').delete().eq('id', account.id));
        const accounts = { ...pocketsData().accounts };
        if (accounts[account.id]) { delete accounts[account.id]; await savePockets({ accounts }); }
        closeSheet();
        await refresh(true);
      } catch (e) {
        form.querySelector('.error-text').textContent = 'Suppression impossible : ce compte possède peut-être des virements.';
      }
    });
  }
  if (!account) setTimeout(() => form.querySelector('#a-name').focus(), 120);
}

function renderAccount() {
  const saved = cardSettings()[state.compte];
  const card = saved || { enabled: false, cutoff: 19, debit: 31 };
  view.innerHTML = `
    <h2>Réglages</h2>
    <p class="note" style="margin-top:0">Connecté avec ${esc(state.email)}.<br>
      Les modifications faites ici apparaissent sur le PC en quelques secondes, et inversement.</p>
    ${phoneSettings()}
    <h2>Partagé avec le PC</h2>
    ${logoSettings()}
    <label class="field" for="month-start">Début du mois pour ${esc(compteName(state.compte))}</label>
    <select class="input" id="month-start">
      ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${d === monthStart() ? 'selected' : ''}>Le ${d === 1 ? '1er' : d}</option>`).join('')}
    </select>
    <p class="hint">${monthLabel(currentMonth())} : ${(periodText(currentMonth()) || 'Du 1er au dernier jour du mois').replace('Du', 'du')}.
      Le mois porte le nom de celui où il a le plus de jours.</p>
    <label class="field" for="first-month">Premier mois dans Kompte</label>
    <select class="input" id="first-month">
      <option value="" ${firstMonth() ? '' : 'selected'}>Pas réglé</option>
      ${Array.from({ length: 36 }, (_, i) => monthShift(`${currentMonth()}-01`, -i).slice(0, 7)).map((m) =>
        `<option value="${m}" ${m === firstMonth() ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}
    </select>
    <p class="hint">À régler seulement si le début de ton premier mois n’a pas été saisi : ce mois-là, pas de « Report du mois
      dernier » (il serait faux) et le plafond des budgets ne le compte pas. Tout est saisi depuis le premier jour du mois ?
      Laisse « Pas réglé » : le report est juste, et report + bilan = ce qui restera à la fin du mois.</p>
    <label class="field" for="card-cutoff">Carte à débit différé</label>
    <select class="input" id="card-enabled">
      <option value="0" ${card.enabled ? '' : 'selected'}>Pas de carte à débit différé</option>
      <option value="1" ${card.enabled ? 'selected' : ''}>Oui, j'ai une carte à débit différé</option>
    </select>
    ${card.enabled ? `<div class="row2">
      <select class="input" id="card-cutoff" style="margin-top:8px">
        ${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${d === card.cutoff ? 'selected' : ''}>Arrêté le ${d}</option>`).join('')}
      </select>
      <select class="input" id="card-debit" style="margin-top:8px">
        ${Array.from({ length: 31 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${d === card.debit ? 'selected' : ''}>Prélevé le ${d === 31 ? 'dernier jour' : d}</option>`).join('')}
      </select></div>
      <p class="hint">Relevé en cours : achats du ${frDate(addDays(monthShift(cardCycleEnd(card, todayIso()), -1), 1))}
        au ${frDate(cardCycleEnd(card, todayIso()))}, prélevés le ${frDate(cardDebit(card, cardCycleEnd(card, todayIso())))}.
        Coche « Payé par carte » sur chaque achat.</p>` : ''}
    <label class="field" for="roundup-enabled">Arrondi à l’euro supérieur</label>
    <select class="input" id="roundup-enabled">
      <option value="0" ${roundupConf() ? '' : 'selected'}>Pas d’arrondi</option>
      <option value="1" ${roundupConf() ? 'selected' : ''}>Oui, arrondir mes dépenses</option>
    </select>
    <p class="hint">9,80 € → 10 € : les 0,20 € vont dans la poche « ${esc(ROUNDUP_NAME)} ». L’argent reste sur le compte
      mais n’est plus compté dans ce qui reste ; en fin de mois, Kompte propose de le virer vers un compte épargne.${roundupConf()
      ? `<br>Depuis le ${frDate(roundupConf().since)} · dans la poche aujourd’hui : ${euro(roundupCovered())}` : ''}</p>
    ${roundupConf() ? `<label class="field" for="roundup-mode">Où vont les arrondis ?</label>
    <select class="input" id="roundup-mode">
      <option value="real" ${roundupConf().virtual ? '' : 'selected'}>Vers un vrai compte épargne (virement à faire)</option>
      <option value="virtual" ${roundupConf().virtual ? 'selected' : ''}>Épargne virtuelle (automatique, sans virement)</option>
    </select>
    ${roundupConf().virtual ? `<select class="input" id="roundup-account" style="margin-top:8px">
      <option value="">Ne l’afficher sur aucun compte épargne</option>
      ${state.data.savings_accounts.map((a) => `<option value="${a.id}" ${a.id === roundupConf().account ? 'selected' : ''}>Afficher sur « ${esc(a.name)} »</option>`).join('')}
    </select>
    <p class="hint">Épargne virtuelle : les arrondis restent sur le compte (la banque les compte), mis de côté du disponible
      automatiquement et comptés sur le compte épargne choisi. Rien à virer, rien à vérifier en plus.</p>` : ''}` : ''}
    ${categoriesSection()}
    <label class="field">Historique</label>
    <button type="button" class="secondary wide" id="export-month">Exporter un mois en Excel</button>
    <div class="actions">
      <button type="button" class="secondary" id="password-change">Changer le mot de passe</button>
      <button type="button" class="secondary" id="logout">Se déconnecter</button>
    </div>`;
}

function phoneSettings() {
  const p = prefs();
  const choice = themeChoice();
  const theme = (id, label) => `<button type="button" class="theme-card ${choice === id ? 'on' : ''}" data-theme-pick="${id}">
      <span class="sw sw-${id}"></span>${label}</button>`;
  const now = seasonFor(new Date());
  return `
    <h2>Sur ce téléphone</h2>
    <label class="field">Couleurs</label>
    <div class="themes">${theme('dark', 'Sombre')}${theme('rose', 'Rose &amp; argent')}${theme('season', `Saison<small>${now.label}</small>`)}</div>
    <p class="hint">« Saison » change tout seul : janvier Nouvel An, Nouvel An chinois (une semaine), février Saint-Valentin,
      mars–mai Printemps, Pâques (la semaine avant), juin Tropical, juillet–août Vacances à la mer, septembre Été indien puis
      Automne (dès le 22), octobre Halloween, novembre–décembre Noël. Les jours de fête (Chandeleur, 14 juillet, fête des mères…)
      ont en plus leur petite surprise sur l’accueil.</p>
    <label class="field" for="start-page">À l’ouverture d’un compte</label>
    <select class="input" id="start-page">
      <option value="menu" ${p.start === 'menu' ? 'selected' : ''}>Afficher l’accueil (les tuiles)</option>
      <option value="dashboard" ${p.start === 'dashboard' ? 'selected' : ''}>Aller directement à « Mon mois »</option>
    </select>
    <label class="check"><input type="checkbox" id="show-help" ${p.help ? 'checked' : ''}> Afficher les petites aides 💡 en haut des pages</label>`;
}

function renderLogin(message = '') {
  $('#tabs').hidden = true;
  $('#fab').hidden = true;
  $('#switch').hidden = true;
  setSync('');
  view.innerHTML = `
    <form class="login" id="login" novalidate>
      <h1>Connexion</h1>
      <p>Utilise le même compte que dans Kompte sur le PC (Paramètres › Synchronisation).</p>
      <label class="field" for="email">E-mail</label>
      <input class="input" id="email" type="email" autocomplete="username" required>
      <label class="field" for="password">Mot de passe</label>
      <input class="input" id="password" type="password" autocomplete="current-password" required>
      <p class="error-text" id="login-error">${esc(message)}</p>
      <div class="actions"><button class="primary" type="submit">Se connecter</button></div>
    </form>`;
}

// --------------------------------------------------------- fenêtres de saisie
function openSheet(html, onSubmit) {
  const form = $('#sheet-form');
  form.innerHTML = html;
  $('#sheet').hidden = false;
  armBack();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const error = form.querySelector('.error-text');
    const submit = form.querySelector('.primary');
    error.textContent = '';
    submit.disabled = true;
    try {
      await onSubmit(form);
      closeSheet();
      await refresh(true);
    } catch (e) {
      error.textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  };
}
function closeSheet() {
  const form = $('#sheet-form');
  $('#sheet').hidden = true;
  form.innerHTML = '';
  // Une fenêtre ne laisse rien derrière elle sur le formulaire partagé (attributs data-*).
  for (const key of Object.keys(form.dataset)) delete form.dataset[key];
}

function categoryPicker(selected, only = false, frequent = false) {
  // only : une seule catégorie affichée (dépense saisie depuis Suivi des espèces).
  // frequent (v107, formulaire de transaction) : les 6 catégories les plus utilisées du compte (120 derniers jours,
  // + la catégorie choisie) d'abord, les autres repliées sous « Autres catégories ». Rien ne disparaît.
  const one = only ? categories().filter((c) => c.name === selected) : [];
  const list = one.length ? one : categories();
  const btn = (c) => `<button type="button" data-cat="${esc(c.name)}" class="${c.name === selected ? 'on' : ''}" style="--c:${c.color}">
       ${catIcon(c.name)}<span>${esc(c.name)}</span></button>`;
  if (!frequent || one.length || list.length <= 8) return `<div class="cats" id="cats">${list.map(btn).join('')}</div>`;
  const since = addDays(todayIso(), -120);
  const uses = {};
  for (const it of state.data.items) if (it.first_date >= since) uses[it.category] = (uses[it.category] || 0) + 1;
  const ranked = list.filter((c) => uses[c.name]).sort((a, b) => uses[b.name] - uses[a.name]).slice(0, 6);
  const sel = list.find((c) => c.name === selected);
  if (sel && !ranked.includes(sel)) ranked.push(sel);
  const top = list.filter((c) => ranked.includes(c)); // ordre habituel des catégories, plus facile à retrouver
  const rest = list.filter((c) => !ranked.includes(c));
  if (!top.length || !rest.length) return `<div class="cats" id="cats">${list.map(btn).join('')}</div>`;
  return `<div class="cats" id="cats">${top.map(btn).join('')}
    <button type="button" class="cats-more" data-more aria-expanded="false">Autres catégories (${rest.length}) ▾</button>
    <div class="cats cats-rest" hidden>${rest.map(btn).join('')}</div></div>`;
}

function accountOptions(selectedId) {
  const accounts = [...state.data.savings_accounts].sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  return accounts.map((a) => `<option value="${a.id}" ${a.id === selectedId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')
    || '<option value="">Aucun compte</option>';
}

/** Choix de l'autre compte d'un virement (rien s'il n'y a qu'un compte). */
function targetField(selectedId) {
  const others = state.all.comptes.filter((c) => c.id !== state.compte);
  if (!others.length) return '';
  return `<label class="field" for="f-target">Virement avec un autre compte</label>
    <select class="input" id="f-target">
      <option value="">Aucun</option>
      ${others.map((c) => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>
    <p class="hint">Une dépense ici sera un revenu sur l'autre compte, et inversement.</p>`;
}

/** Numéro de l'autre compte choisi. Un virement épargne reste sur son compte. */
function chosenTarget(form, accountId) {
  const select = form.querySelector('#f-target');
  const target = select ? Number(select.value) || null : null;
  if (target !== null && accountId !== null) throw new Error('Un virement épargne ne peut pas aller aussi vers un autre compte.');
  return target;
}

/** Boutons Type et Catégorie ; le compte épargne n'apparaît que pour un virement. */
function wirePickers(form, split = false) {
  const refreshAccount = () => {
    const k = form.querySelector('#f-kind .on').dataset.kind;
    const c = form.querySelector('#cats .on').dataset.cat;
    form.querySelector('#f-account-box').hidden = !(isSavings(c, k) && !split);
    // Un revenu dans l'épargne = un retrait : l'argent quitte le compte épargne.
    const out = k === 'Revenu';
    form.querySelector('#f-account-label').textContent = out ? 'Retirer du compte épargne' : 'Compte épargne destinataire';
    const pocketLabel = form.querySelector('#f-pocket-label');
    if (pocketLabel) pocketLabel.textContent = out ? 'Prendre dans les poches' : 'Répartir dans les poches';
    form.dispatchEvent(new Event('pocket-kind'));
    const subBox = form.querySelector('#f-sub-box');
    if (subBox && subBox.dataset.cat !== c) {
      // Sous-catégories de la catégorie choisie ; on garde le choix si on revient sur la même.
      const keep = subBox.dataset.cat === undefined ? subBox.dataset.initial : '';
      subBox.dataset.cat = c;
      const subs = subsOf(c);
      subBox.hidden = !subs.length;
      subBox.querySelector('#f-sub').innerHTML = subs.map((x) =>
        `<button type="button" data-sub="${esc(x.id)}" class="${x.id === keep ? 'on' : ''}">${esc(x.name)}</button>`).join('');
    }
  };
  const subButtons = form.querySelector('#f-sub');
  if (subButtons) {
    subButtons.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sub]');
      if (!b) return;
      const on = !b.classList.contains('on'); // toucher à nouveau : décocher
      subButtons.querySelectorAll('button').forEach((x) => x.classList.toggle('on', on && x === b));
    });
  }
  wirePocket(form);
  form.querySelector('#f-kind').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-kind]');
    if (!b || b.disabled) return;
    form.querySelectorAll('#f-kind button').forEach((x) => x.classList.toggle('on', x === b));
    // Carte à débit différé : cochée d'office pour une dépense, jamais pour un revenu (un remboursement se coche à la main).
    const card = form.querySelector('#f-card'), cardText = form.querySelector('#f-card-text');
    if (card && card.dataset.auto === '1') card.checked = b.dataset.kind === 'Dépense';
    if (cardText) cardText.textContent = b.dataset.kind === 'Revenu' ? 'Remboursé sur la carte (débit différé)' : 'Payé par carte (débit différé)';
    refreshAccount();
  });
  const cardBox = form.querySelector('#f-card');
  if (cardBox) cardBox.addEventListener('change', () => { cardBox.dataset.auto = '0'; });
  form.querySelector('#cats').addEventListener('click', (e) => {
    const more = e.target.closest('[data-more]');
    if (more) {
      const rest = form.querySelector('#cats .cats-rest');
      rest.hidden = !rest.hidden;
      more.setAttribute('aria-expanded', String(!rest.hidden));
      more.textContent = rest.hidden ? more.textContent.replace('▴', '▾') : more.textContent.replace('▾', '▴');
      return;
    }
    const b = e.target.closest('button[data-cat]');
    if (!b) return;
    form.querySelectorAll('#cats button[data-cat]').forEach((x) => x.classList.toggle('on', x === b));
    refreshAccount();
  });
  refreshAccount();
}

/** Case « Payer en plusieurs fois » du formulaire de transaction : nombre de mensualités et aperçu des échéances
    (mêmes montants que occurrences() : les premières prennent les centimes en trop). Dépenses seulement, hors épargne. */
function wireSplit(form, split) {
  const box = form.querySelector('#f-split'), boxLine = form.querySelector('#f-split-box');
  const countBox = form.querySelector('#f-count-box'), count = form.querySelector('#f-count');
  const hint = form.querySelector('#f-split-hint'), dateLabel = form.querySelector('#f-date-label');
  const refresh = () => {
    const k = form.querySelector('#f-kind .on').dataset.kind;
    const c = form.querySelector('#cats .on').dataset.cat;
    boxLine.hidden = !split && (k !== 'Dépense' || isSavings(c, k));
    const on = box.checked && !boxLine.hidden;
    countBox.hidden = !on;
    dateLabel.textContent = on ? 'Date du premier paiement' : 'Date';
    form.querySelector('#f-amount-label').textContent = on ? 'Montant total (€)' : 'Montant (€)';
    const n = Number(count.value.trim());
    form.querySelectorAll('#f-count-quick button').forEach((b) => b.classList.toggle('on', +b.dataset.count === n));
    if (!on) return;
    let total = null;
    try { total = positiveCents(form.querySelector('#f-amount').value); } catch (e) { total = null; }
    const first = form.querySelector('#f-date').value;
    if (!Number.isInteger(n) || n < 2 || n > 120) { hint.textContent = 'Entre 2 et 120 mensualités.'; return; }
    if (!total || !/^\d{4}-\d{2}-\d{2}$/.test(first)) { hint.textContent = 'Saisis le montant total et la date du premier paiement.'; return; }
    if (n > total) { hint.textContent = 'Montant trop faible pour ce nombre de mensualités.'; return; }
    const q = Math.floor(total / n), rem = total % n;
    const last = monthShift(first, n - 1);
    hint.textContent = rem
      ? `${n} mensualités : ${euro(q + 1)} le ${frDate(first)}${rem > 1 ? ` (${rem} premières)` : ''}, puis ${euro(q)}, chaque mois jusqu’au ${frDate(last)}. Le montant saisi est le total.`
      : `${n} × ${euro(q)}, du ${frDate(first)} au ${frDate(last)}, même jour chaque mois. Le montant saisi est le total.`;
  };
  form.querySelector('#f-count-quick').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-count]');
    if (!b) return;
    count.value = b.dataset.count;
    refresh();
  });
  box.addEventListener('change', refresh);
  for (const id of ['#f-count', '#f-amount', '#f-date']) form.querySelector(id).addEventListener('input', refresh);
  form.querySelector('#f-date').addEventListener('change', refresh);
  form.querySelector('#f-kind').addEventListener('click', () => setTimeout(refresh));
  form.querySelector('#cats').addEventListener('click', () => setTimeout(refresh));
  refresh();
}

// --------------------------------------------- montants fixes (mêmes règles que kompte.py)
function fixedHistory(groupId) {
  return state.data.fixed_versions.filter((v) => v.group_id === groupId)
    .sort((a, b) => (a.start_month < b.start_month ? -1 : 1));
}
function fixedVersionAt(groupId, ym) {
  return fixedHistory(groupId).filter((v) => v.start_month <= ym && (!v.end_month || v.end_month > ym)).pop() || null;
}
/** Mois de fin si le montant fixe a été arrêté, sinon null. */
function fixedStoppedSince(groupId) {
  const rows = fixedHistory(groupId);
  return rows.length && rows.every((v) => v.end_month) ? rows.map((v) => v.end_month).sort().pop() : null;
}
function fixedOverride(groupId, ym) {
  const o = state.data.fixed_overrides.find((x) => x.group_id === groupId && x.month === ym);
  return o ? o.amount_cents : null;
}
function fixedGroup(id) { return state.data.fixed_groups.find((g) => g.id === id); }

/** Crée ou modifie un montant fixe (= Store.save_fixed) : le nom, le type et la catégorie valent pour tous
    les mois ; le montant et le jour seulement à partir de « start », et seulement s'ils changent vraiment. */
async function saveFixed(group, f) {
  let groupId;
  if (!group) {
    groupId = newId();
    await check(sb.from('fixed_groups').insert({ id: groupId, compte_id: state.compte, vers_compte_id: f.target, title: f.title,
                                                 category: f.category, kind: f.kind, day_of_month: f.day }));
    await check(sb.from('fixed_versions').insert({ id: newId(), group_id: groupId, amount_cents: f.amount,
                                                   start_month: f.start, end_month: null, day_of_month: f.day }));
  } else {
    groupId = group.id;
    await check(sb.from('fixed_groups').update({ title: f.title, category: f.category, kind: f.kind, day_of_month: f.day,
                                                 vers_compte_id: f.target }).eq('id', groupId));
    const current = fixedVersionAt(groupId, f.start);
    const stopped = fixedStoppedSince(groupId);
    const unchanged = current && current.amount_cents === f.amount && current.day_of_month === f.day
      && (stopped === null || stopped > f.start);
    if (!unchanged) {
      // Nouveau montant à partir de ce mois : les mois d'avant restent intacts.
      await check(sb.from('fixed_versions').delete().eq('group_id', groupId).gte('start_month', f.start));
      await check(sb.from('fixed_versions').update({ end_month: f.start }).eq('group_id', groupId).lt('start_month', f.start)
        .or(`end_month.is.null,end_month.gt.${f.start}`));
      await check(sb.from('fixed_versions').insert({ id: newId(), group_id: groupId, amount_cents: f.amount,
                                                     start_month: f.start, end_month: null, day_of_month: f.day }));
    }
  }
  await check(sb.from('fixed_savings_transfers').delete().eq('group_id', groupId));
  if (f.accountId !== null) await check(sb.from('fixed_savings_transfers').insert({ group_id: groupId, account_id: f.accountId }));
  await setPocketOf('groups', groupId, f.accountId === null ? null : f.pocket);
  await setSub(groupId, f.sub || null, true);
  if (f.card !== undefined) {
    // Cochée : carte à partir du mois choisi (déjà sur la carte avant : on garde le premier mois). Décochée : plus du tout.
    const before = (cardConf(state.compte) || { groups: new Map() }).groups.get(groupId);
    const value = cardWithGroup(groupId, f.card ? (before && before < f.start ? before : f.start) : null);
    if (value) await saveCard(value);
  }
}

function fixedSheet(group = null) {
  const names = categories().map((c) => c.name);
  const ym = todayIso().slice(0, 7);
  const current = group ? (fixedVersionAt(group.id, ym) || fixedHistory(group.id).pop() || null) : null;
  const transfer = group ? state.data.fixed_savings_transfers.find((t) => t.group_id === group.id) : null;
  const kind = group ? group.kind : 'Dépense';
  const stopped = group ? fixedStoppedSince(group.id) : null;
  openSheet(`
    <h3>${group ? 'Modifier le montant fixe' : 'Nouveau montant fixe'}</h3>
    ${stopped ? `<p class="hint" style="text-align:center">Arrêté depuis ${monthLabel(stopped).toLowerCase()} : enregistrer un montant le relance.</p>` : ''}
    <label class="field" for="x-amount">Montant mensuel (€)</label>
    <input class="input big" id="x-amount" inputmode="decimal" autocomplete="off" value="${current ? amountText(current.amount_cents) : ''}">
    <label class="field" for="x-title">Description</label>
    <input class="input" id="x-title" autocomplete="off" value="${group ? esc(group.title) : ''}">
    <label class="field">Type</label>
    <div class="segmented" id="f-kind">
      <button type="button" data-kind="Dépense" class="${kind === 'Dépense' ? 'on' : ''}">Dépense</button>
      <button type="button" data-kind="Revenu" class="${kind === 'Revenu' ? 'on' : ''}">Revenu</button>
    </div>
    <label class="field">Catégorie</label>
    ${categoryPicker(group ? group.category : (names.includes('Factures') ? 'Factures' : names[0]))}
    <div id="f-account-box" hidden>
      <label class="field" for="f-account" id="f-account-label">Compte épargne destinataire</label>
      <select class="input" id="f-account">${accountOptions(transfer ? transfer.account_id : null)}</select>
      ${pocketField(group ? pocketsData().groups[group.id] : null)}
    </div>
    ${targetField(group ? group.vers_compte_id : null)}
    ${cardConf(state.compte) ? `<label class="check" id="f-card-box"><input type="checkbox" id="f-card" data-auto="0"
      ${group && cardConf(state.compte).groups.has(group.id) ? 'checked' : ''}>
      <span id="f-card-text">${(group ? group.kind : 'Dépense') === 'Revenu' ? 'Remboursé sur la carte (débit différé)' : 'Payé par carte (débit différé)'}</span></label>
    <p class="hint">Carte à débit différé : à partir du mois choisi plus bas, chaque échéance passe au prélèvement de la carte,
      pas le jour même. Les mois d’avant ne changent pas.</p>` : ''}
    <div id="f-sub-box" data-initial="${group && subOf({ id: -group.id, category: group.category }) ? esc(subOf({ id: -group.id, category: group.category }).id) : ''}" hidden>
      <label class="field">Sous-catégorie (facultatif)</label>
      <div class="segmented sub" id="f-sub"></div>
    </div>
    <label class="field" for="x-day">Jour du mois (1 à 31)</label>
    <input class="input" id="x-day" inputmode="numeric" value="${current ? current.day_of_month : 1}">
    <label class="field" for="x-start">${group ? 'Nouveau montant et jour à partir de' : 'À partir de'}</label>
    <input class="input" id="x-start" type="date" value="${ym}-01">
    ${group ? `<p class="hint">Le nom, le type et la catégorie valent pour tous les mois. Le montant et le jour changent à partir
      de cette date : les mois d'avant et les mois modifiés un par un sont conservés.</p>
      <div class="actions">
        <button type="button" class="secondary" id="x-month">Un seul mois…</button>
        <button type="button" class="secondary" id="x-stop">Arrêter…</button>
      </div>` : ''}
    <p class="error-text"></p>
    <div class="actions">
      ${group ? '<button type="button" class="secondary danger" id="x-delete">Supprimer</button>' : ''}
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const title = form.querySelector('#x-title').value.trim();
    if (!title) throw new Error('Saisis une description.');
    const amount = positiveCents(form.querySelector('#x-amount').value);
    const start = form.querySelector('#x-start').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('Date invalide.');
    const day = Number(form.querySelector('#x-day').value.trim());
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Jour du mois : entre 1 et 31.');
    const chosenKind = form.querySelector('#f-kind .on').dataset.kind;
    const cat = form.querySelector('#cats .on').dataset.cat;
    let accountId = null;
    if (isSavings(cat, chosenKind)) {
      accountId = Number(form.querySelector('#f-account').value) || null;
      if (accountId === null) throw new Error('Crée d\'abord un compte épargne (onglet Épargne).');
    }
    const target = chosenTarget(form, accountId);
    const subOn = form.querySelector('#f-sub .on');
    const cardBox = form.querySelector('#f-card');
    await saveFixed(group, { title, category: cat, kind: chosenKind, amount, start: start.slice(0, 7), day, accountId, target,
                             pocket: accountId === null ? null : chosenPocket(form, amount), sub: subOn ? subOn.dataset.sub : null,
                             card: cardBox ? cardBox.checked && accountId === null && target === null : undefined });
  });
  const form = $('#sheet-form');
  wirePickers(form);
  if (group) {
    form.querySelector('#x-month').addEventListener('click', () => fixedMonthSheet(group, ym));
    form.querySelector('#x-stop').addEventListener('click', () => stopFixedSheet(group));
    form.querySelector('#x-delete').addEventListener('click', async () => {
      if (!confirm(`Supprimer « ${group.title} » et TOUT son historique ?\n\nLes mois passés disparaissent aussi et le solde `
                   + 'est recalculé. Pour ne plus le compter à partir d\'un mois, utilise plutôt « Arrêter ».')) return;
      try {
        await check(sb.from('fixed_groups').delete().eq('id', group.id));
        await setPocketOf('groups', group.id, null);
        await setSub(group.id, null, true);
        closeSheet();
        await refresh(true);
      } catch (e) {
        form.querySelector('.error-text').textContent = e.message;
      }
    });
  }
  setTimeout(() => form.querySelector('#x-amount').focus(), 120);
}

/** Changer le montant d'un seul mois (= fixed_month_dialog du PC). */
function fixedMonthSheet(group, ym) {
  const version = fixedVersionAt(group.id, ym);
  const override = fixedOverride(group.id, ym);
  const usual = version ? version.amount_cents : null;
  const shown = override !== null ? override : usual;
  let info = 'Ce montant fixe n’est pas actif ce mois-là.';
  if (version) {
    const due = frDate(dueInMonth(ym, version.day_of_month));
    info = override === null ? `Montant habituel : ${euro(usual)} · échéance le ${due}`
      : `Ce mois : ${override === 0 ? 'pas de paiement' : `modifié à ${euro(override)}`}<br>Montant habituel : ${euro(usual)} · échéance le ${due}`;
  }
  openSheet(`
    <h3>${esc(group.title)}</h3>
    <p class="hint" style="text-align:center">Change le montant d'un seul mois : les autres mois ne bougent pas.</p>
    <div class="monthbar">
      <button type="button" class="icon-btn" id="m-prev" aria-label="Mois précédent">‹</button>
      <span class="label">${monthLabel(ym)}</span>
      <button type="button" class="icon-btn" id="m-next" aria-label="Mois suivant">›</button>
    </div>
    <label class="field" for="m-amount">Montant pour ce mois (€)</label>
    <input class="input big" id="m-amount" inputmode="decimal" autocomplete="off" value="${shown === null ? '' : amountText(shown)}" ${version ? '' : 'disabled'}>
    <p class="hint" style="text-align:center${override !== null ? ';color:var(--orange)' : ''}">${info}</p>
    ${version ? `<div class="actions">
      <button type="button" class="secondary" id="m-skip">Pas de paiement ce mois</button>
      ${override !== null ? `<button type="button" class="secondary" id="m-reset">Rétablir ${euro(usual)}</button>` : ''}
    </div>` : ''}
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" id="m-all">Tous les mois…</button>
      <button type="submit" class="primary" ${version ? '' : 'disabled'}>Enregistrer ce mois</button>
    </div>`, async (form) => {
    const raw = form.querySelector('#m-amount').value.trim();
    const value = raw === '' || /^0+([,.]0*)?$/.test(raw) ? 0 : positiveCents(raw);
    await setFixedMonth(group, ym, value === usual ? null : value);
  });
  const form = $('#sheet-form');
  form.querySelector('#m-prev').addEventListener('click', () => fixedMonthSheet(group, monthShift(`${ym}-01`, -1).slice(0, 7)));
  form.querySelector('#m-next').addEventListener('click', () => fixedMonthSheet(group, monthShift(`${ym}-01`, 1).slice(0, 7)));
  form.querySelector('#m-all').addEventListener('click', () => fixedSheet(group));
  const quick = async (value) => {
    try {
      await setFixedMonth(group, ym, value);
      closeSheet();
      await refresh(true);
    } catch (e) {
      form.querySelector('.error-text').textContent = e.message;
    }
  };
  const skip = form.querySelector('#m-skip'); if (skip) skip.addEventListener('click', () => quick(0));
  const reset = form.querySelector('#m-reset'); if (reset) reset.addEventListener('click', () => quick(null));
}
/** Montant d'un seul mois (0 = pas de paiement) ; null rétablit le montant habituel. */
async function setFixedMonth(group, ym, value) {
  if (value === null) await check(sb.from('fixed_overrides').delete().eq('group_id', group.id).eq('month', ym));
  else await check(sb.from('fixed_overrides').upsert({ group_id: group.id, month: ym, amount_cents: value }, { onConflict: 'group_id,month' }));
}

/** Arrêter un montant fixe à partir d'un mois (= Store.stop_fixed) : les mois d'avant sont conservés. */
function stopFixedSheet(group) {
  const next = nextMonth(todayIso().slice(0, 7));
  openSheet(`
    <h3>Arrêter « ${esc(group.title)} »</h3>
    <p class="hint" style="text-align:center">Les mois précédents sont conservés (historique et solde).<br>
      Plus aucune échéance à partir du mois choisi.</p>
    <label class="field" for="s-start">Plus d'échéance à partir du</label>
    <input class="input" id="s-start" type="date" value="${next}-01">
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Arrêter</button>
    </div>`, async (form) => {
    const start = form.querySelector('#s-start').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new Error('Date invalide.');
    const ym = start.slice(0, 7);
    if (!confirm(`Plus d'échéance à partir de ${monthLabel(ym).toLowerCase()} ?`)) throw new Error('Arrêt annulé.');
    await check(sb.from('fixed_versions').delete().eq('group_id', group.id).gte('start_month', ym));
    await check(sb.from('fixed_versions').update({ end_month: ym }).eq('group_id', group.id).or(`end_month.is.null,end_month.gt.${ym}`));
    await check(sb.from('fixed_overrides').delete().eq('group_id', group.id).gte('month', ym));
  });
}

/** preset (nouvelle transaction) : {kind, category, account, title, amount, date, heading, card} — ex. verser ou retirer depuis l'onglet Épargne. */
function transactionSheet(item, preset = null) {
  const editing = !!item;
  const split = editing && item.installments > 1;
  // Paiement en plusieurs fois : dépense ponctuelle découpée en mensualités (même jour chaque mois, = kompte.py).
  // Dépense en espèces (bouton de Suivi des espèces) : seule la catégorie « En espèce », ni carte ni mensualités.
  const cashOnly = !editing && !!(preset && preset.cashOnly);
  const canSplit = !cashOnly && (!editing || item.frequency === 'Unique');
  const transfer = editing ? state.data.savings_transfers.find((t) => t.item_id === item.id)
    : (preset && preset.account ? { account_id: preset.account } : null);
  const kind = editing ? item.kind : (preset && preset.kind) || 'Dépense';
  const cat = editing ? item.category : (preset && preset.category)
    || (categories().find((c) => c.name === 'Alimentation') || categories()[0]).name;
  const html = `
    <h3>${editing ? 'Modifier la transaction' : (preset && preset.heading) || 'Nouvelle transaction'}</h3>
    <label class="field" for="f-amount" id="f-amount-label">${split ? 'Montant total (€)' : 'Montant (€)'}</label>
    <input class="input big" id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${editing ? amountText(item.total_cents) : preset && preset.amount ? amountText(preset.amount) : ''}">
    <label class="field" for="f-title">Description</label>
    <input class="input" id="f-title" autocomplete="off" placeholder="Ex. : Courses Leclerc" value="${editing ? esc(item.title) : esc((preset && preset.title) || '')}">
    <label class="field">Type</label>
    <div class="segmented" id="f-kind">
      <button type="button" data-kind="Dépense" class="${kind === 'Dépense' ? 'on' : ''}" ${split ? 'disabled' : ''}>Dépense</button>
      <button type="button" data-kind="Revenu" class="${kind === 'Revenu' ? 'on' : ''}" ${split ? 'disabled' : ''}>Revenu</button>
    </div>
    <label class="field">Catégorie</label>
    ${categoryPicker(cat, cashOnly, true)}
    <div id="f-account-box" hidden>
      <label class="field" for="f-account" id="f-account-label">Compte épargne destinataire</label>
      <select class="input" id="f-account">${accountOptions(transfer ? transfer.account_id : null)}</select>
      ${pocketField(editing ? pocketsData().items[item.id] : null)}
    </div>
    <div id="f-sub-box" data-initial="${editing && subOf(item) ? esc(subOf(item).id) : ''}" hidden>
      <label class="field">Sous-catégorie (facultatif)</label>
      <div class="segmented sub" id="f-sub"></div>
    </div>
    ${targetField(editing ? item.vers_compte_id : null)}
    ${cardConf(state.compte) && !cashOnly ? `<label class="check" id="f-card-box"><input type="checkbox" id="f-card" data-auto="${editing || (preset && preset.card !== undefined) ? 0 : 1}"
      ${(editing ? cardConf(state.compte).items.has(item.id) : preset && preset.card !== undefined ? preset.card : kind === 'Dépense') ? 'checked' : ''}>
      <span id="f-card-text">${kind === 'Revenu' ? 'Remboursé sur la carte (débit différé)' : 'Payé par carte (débit différé)'}</span></label>` : ''}
    ${canSplit ? `<label class="check" id="f-split-box"><input type="checkbox" id="f-split" ${split ? 'checked' : ''}>
      <span>Payer en plusieurs fois</span></label>` : ''}
    <label class="field" for="f-date" id="f-date-label">${split ? 'Date du premier paiement' : 'Date'}</label>
    <input class="input" id="f-date" type="date" value="${editing ? item.first_date : (preset && preset.date) || todayIso()}">
    ${canSplit ? `<div id="f-count-box" ${split ? '' : 'hidden'}>
      <label class="field" for="f-count">Nombre de mensualités</label>
      <div class="segmented" id="f-count-quick">${[2, 3, 4, 10].map((k) => `<button type="button" data-count="${k}">${k} fois</button>`).join('')}</div>
      <input class="input" id="f-count" inputmode="numeric" value="${split ? item.installments : 3}">
      <p class="hint" id="f-split-hint"></p>
    </div>` : ''}
    ${editing && item.frequency !== 'Unique' ? `<p class="hint">Répétition : ${esc(item.frequency)}</p>` : ''}
    <p class="error-text"></p>
    <div class="actions">
      ${editing ? '<button type="button" class="secondary danger hold" id="f-delete" title="Appui long pour supprimer">Supprimer</button>' : ''}
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`;

  openSheet(html, async (form) => {
    const title = form.querySelector('#f-title').value.trim();
    const total = positiveCents(form.querySelector('#f-amount').value);
    if (!title) throw new Error(editing ? 'La description est obligatoire.' : 'Saisis une description.');
    const due = form.querySelector('#f-date').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('Date invalide.');
    const kindValue = form.querySelector('#f-kind .on').dataset.kind;
    const catValue = form.querySelector('#cats .on').dataset.cat;
    let n = 1;
    const splitBox = form.querySelector('#f-split');
    if (splitBox && splitBox.checked && !form.querySelector('#f-split-box').hidden) {
      n = Number(form.querySelector('#f-count').value.trim());
      if (!Number.isInteger(n)) throw new Error('Nombre de mensualités : saisis un nombre entier.');
      if (n < 2 || n > 120) throw new Error('Nombre de mensualités : entre 2 et 120.');
      if (n > total) throw new Error('Montant trop faible pour ce nombre de mensualités.');
      if (kindValue !== 'Dépense' && !split) throw new Error('Seule une dépense peut être payée en plusieurs fois.');
    }
    let accountId = null;
    if (isSavings(catValue, kindValue)) {
      if (n > 1) throw new Error('Les virements épargne ne peuvent pas être fractionnés.');
      accountId = Number(form.querySelector('#f-account').value) || null;
      if (accountId === null) throw new Error('Crée d\'abord un compte épargne (onglet Épargne).');
    }
    const fields = { title, kind: kindValue, category: catValue, total_cents: total, first_date: due,
                     vers_compte_id: chosenTarget(form, accountId) };
    const cardBox = form.querySelector('#f-card');
    const paidByCard = !!cardBox && cardBox.checked && accountId === null && fields.vers_compte_id === null;
    const pocketSplit = accountId === null ? null : chosenPocket(form, total); // vérifiée avant d'enregistrer
    const subOn = form.querySelector('#f-sub .on');
    const sub = subOn ? subOn.dataset.sub : null;
    if (editing) {
      await check(sb.from('items').update({ ...fields, installments: n, frequency: item.frequency }).eq('id', item.id));
      await check(sb.from('savings_transfers').delete().eq('item_id', item.id));
      if (accountId !== null) await check(sb.from('savings_transfers').insert({ item_id: item.id, account_id: accountId }));
      await setPocketOf('items', item.id, pocketSplit);
      await setSub(item.id, sub);
      await check(sb.from('confirmations').delete().eq('item_id', item.id));
      if (cardBox) { const value = cardWithItem(item.id, paidByCard); if (value) await saveCard(value); }
    } else {
      const id = newId();
      await check(sb.from('items').insert({ id, compte_id: state.compte, ...fields, installments: n, frequency: 'Unique', created_at: utcStamp() }));
      if (accountId !== null) await check(sb.from('savings_transfers').insert({ item_id: id, account_id: accountId }));
      if (pocketSplit !== null) await setPocketOf('items', id, pocketSplit);
      if (sub) await setSub(id, sub);
      if (paidByCard) { const value = cardWithItem(id, true); if (value) await saveCard(value); }
    }
  });

  const form = $('#sheet-form');
  wirePickers(form, split);
  if (canSplit) wireSplit(form, split);
  const del = form.querySelector('#f-delete');
  if (del) {
    // Appui long obligatoire (évite de supprimer par erreur) : l'appui long remplace la confirmation.
    holdButton(del, 'Appuie longuement sur « Supprimer » pour supprimer.', async () => {
      try {
        await check(sb.from('items').delete().eq('id', item.id));
        await setPocketOf('items', item.id, null);
        await setSub(item.id, null);
        const value = cardWithItem(item.id, false);
        if (value) await saveCard(value);
        closeSheet();
        await refresh(true);
      } catch (e) {
        form.querySelector('.error-text').textContent = e.message;
      }
    });
  }
  if (!editing) setTimeout(() => form.querySelector('#f-amount').focus(), 120);
}

function balanceSheet() {
  const ref = balanceReference();
  openSheet(`
    <h3>Solde de référence</h3>
    <p class="hint" style="text-align:center">Indique ton solde à une date précise.<br>
      Les opérations suivantes actualiseront automatiquement le solde.</p>
    <label class="field" for="b-amount">Montant (€)</label>
    <input class="input big" id="b-amount" inputmode="decimal" autocomplete="off" value="${ref ? amountText(+ref.balance_cents) : ''}">
    <label class="field" for="b-date">Date du solde de référence</label>
    <input class="input" id="b-date" type="date" max="${todayIso()}" value="${ref ? ref.as_of : todayIso()}">
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Enregistrer</button>
    </div>`, async (form) => {
    const amount = parseAmount(form.querySelector('#b-amount').value);
    const anchor = form.querySelector('#b-date').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) throw new Error('Date invalide.');
    if (anchor > todayIso()) throw new Error('La date de référence ne peut pas être dans le futur.');
    await loadAll(); // photographie à partir des données les plus récentes
    const baseline = {};
    for (const e of balanceEvents(anchor, addDays(todayIso(), 1))) baseline[`${e.row.id}|${e.due}`] = signed(e);
    const value = { ...balances(), [state.compte]: { balance_cents: amount, as_of: anchor, baseline_events: baseline, version: 3 } };
    await check(sb.from('kv_settings').upsert({ key: 'balance', value }, { onConflict: 'user_id,key' }));
  });
}

function passwordSheet() {
  openSheet(`
    <h3>Changer le mot de passe</h3>
    <p class="hint" style="text-align:center">Valable aussi sur le PC.</p>
    <label class="field" for="p-current">Mot de passe actuel</label>
    <input class="input" id="p-current" type="password" autocomplete="current-password">
    <label class="field" for="p-new">Nouveau mot de passe</label>
    <input class="input" id="p-new" type="password" autocomplete="new-password">
    <label class="field" for="p-confirm">Confirmer le nouveau mot de passe</label>
    <input class="input" id="p-confirm" type="password" autocomplete="new-password">
    <p class="error-text"></p>
    <div class="actions">
      <button type="button" class="secondary" data-close>Annuler</button>
      <button type="submit" class="primary">Changer</button>
    </div>`, async (form) => {
    const current = form.querySelector('#p-current').value;
    const password = form.querySelector('#p-new').value;
    if (!current || !password) throw new Error('Remplis tous les champs.');
    if (password.length < 6) throw new Error('Le nouveau mot de passe doit faire au moins 6 caractères.');
    if (password !== form.querySelector('#p-confirm').value) throw new Error('Les deux nouveaux mots de passe ne correspondent pas.');
    const { error: authError } = await sb.auth.signInWithPassword({ email: state.email, password: current });
    if (authError) throw new Error('Le mot de passe actuel est incorrect.');
    const { error } = await sb.auth.updateUser({ password });
    if (error) {
      const text = (error.message || '').toLowerCase();
      if (text.includes('different')) throw new Error("Le nouveau mot de passe doit être différent de l'ancien.");
      if (text.includes('least') || text.includes('weak')) throw new Error('Mot de passe trop faible : au moins 6 caractères.');
      throw new Error(error.message);
    }
    toast('Mot de passe changé.');
  });
}

let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// ------------------------------------------------------------- événements
/** Bouton à appui long (0,8 s) : la barre se remplit, un doigt qui glisse ou lâche trop tôt annule ;
 *  un simple toucher affiche `hint`. */
function holdButton(btn, hint, action) {
  const hold = { timer: null, x: 0, y: 0, done: false };
  const stop = () => { clearTimeout(hold.timer); hold.timer = null; btn.classList.remove('holding'); };
  btn.addEventListener('pointerdown', (event) => {
    stop();
    hold.done = false;
    hold.x = event.clientX;
    hold.y = event.clientY;
    btn.classList.add('holding');
    hold.timer = setTimeout(() => {
      stop();
      hold.done = true;
      if (navigator.vibrate) navigator.vibrate(30);
      action();
    }, 800);
  });
  btn.addEventListener('pointermove', (event) => {
    if (hold.timer && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) stop();
  });
  for (const name of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(name, () => { if (hold.timer) stop(); });
  btn.addEventListener('contextmenu', (event) => event.preventDefault());
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    if (hold.done) { hold.done = false; return; }
    toast(hint);
  });
}

/** Appui long (0,6 s) sur la case « Solde actuel » pour modifier le solde ; un doigt qui glisse annule. */
const balanceHold = { timer: null, x: 0, y: 0, opened: false };
function stopBalanceHold() {
  clearTimeout(balanceHold.timer);
  balanceHold.timer = null;
  const hero = $('#balance');
  if (hero) hero.classList.remove('holding');
}
document.addEventListener('pointerdown', (event) => {
  const hero = event.target.closest('#balance');
  if (!hero || !balanceReference()) return;
  stopBalanceHold();
  balanceHold.opened = false;
  balanceHold.x = event.clientX;
  balanceHold.y = event.clientY;
  hero.classList.add('holding');
  balanceHold.timer = setTimeout(() => {
    stopBalanceHold();
    balanceHold.opened = true;
    if (navigator.vibrate) navigator.vibrate(30);
    balanceSheet();
  }, 600);
});
document.addEventListener('pointermove', (event) => {
  if (balanceHold.timer && Math.hypot(event.clientX - balanceHold.x, event.clientY - balanceHold.y) > 10) stopBalanceHold();
});
for (const name of ['pointerup', 'pointercancel']) document.addEventListener(name, () => { if (balanceHold.timer) stopBalanceHold(); });
document.addEventListener('contextmenu', (event) => { if (event.target.closest('#balance')) event.preventDefault(); });

document.addEventListener('click', async (event) => {
  const t = event.target;
  if (t.closest('[data-close]')) { closeSheet(); return; }
  const tab = t.closest('#tabs button');
  if (tab) { openTab(tab.dataset.tab); return; }
  if (t.closest('#home')) {
    if (state.compte === null) return;
    state.tab = 'menu'; window.scrollTo(0, 0); render(); return;
  }
  if (t.closest('#m-add, #d-add')) { transactionSheet(null); return; }
  if (cashClick(t)) return;
  if (t.closest('#roundup')) {
    if (roundupConf() && roundupConf().virtual) { toast('Épargne virtuelle : les arrondis restent sur le compte, rien à virer.'); return; }
    roundupSheet();
    return;
  }
  const go = t.closest('[data-go]');
  if (go) {
    const target = go.dataset.go;
    if (target === 'sheet:budgets') { state.selected = currentMonth(); budgetsSheet(); return; }
    if (target === 'sheet:spending') { state.selected = currentMonth(); spendingSheet(true); return; }
    if (target === 'sheet:notes') { notesSheet(); return; }
    if (target === 'switch') { openCompte(null); render(); return; }
    openTab(target); return;
  }
  const themePick = t.closest('[data-theme-pick]');
  if (themePick) { setPref('theme', themePick.dataset.themePick); applyTheme(); render(); return; }
  if (t.closest('#fab')) { transactionSheet(null); return; }
  if (t.closest('#sync')) { refresh(true); return; }
  if (t.closest('#switch')) { openCompte(null); render(); return; }
  if (t.closest('#add-compte')) { compteSheet(); return; }
  const compte = t.closest('[data-compte]');
  if (compte) {
    openCompte(Number(compte.dataset.compte));
    state.tab = prefs().start === 'dashboard' ? 'dashboard' : 'menu';
    state.selected = currentMonth();
    state.current = state.selected;
    state.query = '';
    state.cats = [];
    render();
    return;
  }
  if (t.closest('#balance')) {
    // Solde déjà saisi : seul un appui long l'ouvre (évite les fausses manipulations).
    if (balanceHold.opened) { balanceHold.opened = false; return; }
    if (balanceReference()) { toast('Appuie longuement sur le solde pour le modifier.'); return; }
    balanceSheet();
    return;
  }
  if (t.closest('#upcoming')) { upcomingSheet(); return; }
  if (t.closest('#incomes')) { incomeSheet(); return; }
  if (t.closest('#bilan-i')) { const pop = $('#bilan-info'); if (pop) pop.hidden = !pop.hidden; return; }
  if (t.closest('#bilan-info')) { t.closest('#bilan-info').hidden = true; return; }
  if (t.closest('#bilan')) { bilanSheet(); return; }
  if (t.closest('#next-month')) { nextMonthSheet(); return; }
  if (t.closest('#spending')) { spendingSheet(true); return; }
  const pieMode = t.closest('[data-pie-mode]');
  if (pieMode) { spendingSheet(pieMode.dataset.pieMode === 'paid', pieView.cat); return; }
  const pieCat = t.closest('[data-pie-cat]');
  if (pieCat) {
    const name = pieCat.dataset.pieCat;
    const top = $('#sheet').querySelector('.sheet-panel');
    const scroll = top.scrollTop;
    spendingSheet(pieView.paid, pieView.cat === name ? null : name);
    top.scrollTop = scroll;
    return;
  }
  if (t.closest('#budgets')) { budgetsSheet(); return; }
  if (t.closest('#notes')) { notesSheet(); return; }
  if (t.closest('#add-note')) { noteSheet(null); return; }
  const noteRow = t.closest('[data-note]');
  if (noteRow) {
    const note = state.data.notes.find((n) => n.id === Number(noteRow.dataset.note));
    if (note) noteSheet(note);
    return;
  }
  if (t.closest('#cat-filter')) { state.catsOpen = !state.catsOpen; render(); return; }
  if (t.closest('#cat-reset')) { state.cats = []; render(); return; }
  if (t.closest('#card-only')) { state.cardOnly = !state.cardOnly; render(); return; }
  if (t.closest('#ops-sort')) { state.opsAsc = !state.opsAsc; render(); return; }
  if (t.closest('#ops-future')) { state.opsFuture = !state.opsFuture; render(); return; }
  const filterCat = t.closest('[data-filter-cat]');
  if (filterCat) {
    const name = filterCat.dataset.filterCat;
    state.cats = state.cats.includes(name) ? state.cats.filter((n) => n !== name) : [...state.cats, name];
    render();
    return;
  }
  if (t.closest('#today')) { state.selected = currentMonth(); render(); return; }
  if (t.closest('#add-fixed')) { fixedSheet(); return; }
  if (t.closest('#add-saving')) { savingSheet(); return; }
  if (t.closest('#add-category')) { categorySheet(); return; }
  if (t.closest('#export-month')) { exportSheet(); return; }
  if (t.closest('#logo-remove')) { saveLogo(state.compte, null); return; }
  if (t.closest('#c-compare')) { compareBalance(); return; }
  if (t.closest('#c-week')) { compareBalance(); weekSheet(); return; }
  if (t.closest('#week-again')) { const box = $('#week-text'); if (box) box.value = weekMessage(nextJoke()); return; }
  if (t.closest('#week-copy')) {
    const box = $('#week-text');
    try { await navigator.clipboard.writeText(box.value); toast('Message copié !'); }
    catch (e) { box.select(); toast('Sélectionné : copie-le avec le menu du téléphone.'); }
    return;
  }
  if (t.closest('#week-share')) {
    try { await navigator.share({ text: $('#week-text').value }); } catch (e) { /* annulé */ }
    return;
  }
  if (t.closest('#c-all')) { checkState.allMonths = !checkState.allMonths; render(); return; }
  const bankAdd = t.closest('[data-bank-add]');
  if (bankAdd) {
    const [kind, index] = bankAdd.dataset.bankAdd.split(':');
    const part = checkResult()[kind];
    const op = part && part.bankOnly[Number(index)];
    if (op) {
      transactionSheet(null, { kind: op.cents < 0 ? 'Dépense' : 'Revenu', amount: Math.abs(op.cents), date: op.date,
                               title: op.label.slice(0, 60), heading: 'Ajouter depuis la banque',
                               card: kind === 'card' && op.cents < 0 });
    }
    return;
  }
  const bankMark = t.closest('[data-bank-mark]');
  if (bankMark) {
    const part = checkResult().card;
    const m = part && part.unmarked[Number(bankMark.dataset.bankMark)];
    const value = m && cardWithItem(m.kompte.row.id, true);
    if (value) { try { await saveCard(value); } catch (e) { toast(e.message); } render(); }
    return;
  }
  const bankFlip = t.closest('[data-bank-flip]');
  if (bankFlip) { const f = checkState.files[Number(bankFlip.dataset.bankFlip)]; if (f) f.card = !f.card; render(); return; }
  const bankDrop = t.closest('[data-bank-drop]');
  if (bankDrop) {
    checkState.files.splice(Number(bankDrop.dataset.bankDrop), 1);
    if (!checkState.files.length) checkState.notYet = {};
    render();
    return;
  }
  const notYet = t.closest('[data-not-yet]');
  if (notYet) {
    const part = checkResult().account;
    const l = part && part.kompteOnly.find((x) => checkKey(x) === notYet.dataset.notYet);
    if (l) checkState.notYet[checkKey(l)] = { date: l.date, cents: l.cents, label: l.label, row: l.row, card: l.card };
    render();
    return;
  }
  const adjFound = t.closest('[data-adjust-found]');
  if (adjFound) {
    const p = currentProjection();
    const g = p && adjustGaps(p).find((x) => x.part === adjFound.dataset.adjustFound);
    if (g) adjustFoundSheet(g);
    return;
  }
  const adjAuto = t.closest('[data-adjust-auto]');
  if (adjAuto) {
    const p = currentProjection();
    const g = p && adjustGaps(p).find((x) => x.part === adjAuto.dataset.adjustAuto && x.auto);
    if (g) adjustAutoSheet(g, p);
    return;
  }
  const adjAdd = t.closest('[data-adjust-add]');
  if (adjAdd) {
    const p = currentProjection();
    const g = p && adjustGaps(p).find((x) => x.part === adjAdd.dataset.adjustAdd);
    if (g) transactionSheet(null, { kind: g.kind, amount: g.amount, date: checkBankDay(), title: '', card: g.card,
                                    heading: 'Ajouter l’opération oubliée' });
    return;
  }
  if (t.closest('[data-adjust-ops]')) { closeSheet(); openTab('transactions'); return; }
  if (t.closest('[data-adjust-notyet]')) {
    const p = currentProjection();
    const g = p && adjustGaps(p).find((x) => x.part === 'account');
    for (const l of g ? adjustSuspects(g) : []) checkState.notYet[checkKey(l)] = { ...l, card: false };
    if (!$('#sheet').hidden) closeSheet();
    render();
    return;
  }
  const notYetUndo = t.closest('[data-not-yet-undo]');
  if (notYetUndo) { delete checkState.notYet[notYetUndo.dataset.notYetUndo]; render(); return; }
  const catRow = t.closest('[data-category]');
  if (catRow) { categorySheet(catRow.dataset.category); return; }
  const move = t.closest('[data-deposit], [data-withdraw]');
  if (move) {
    const out = !!move.dataset.withdraw;
    const accountId = Number(move.dataset.withdraw || move.dataset.deposit);
    const savingsCat = (categories().find((c) => c.savings) || { name: 'Épargne' }).name;
    transactionSheet(null, { kind: out ? 'Revenu' : 'Dépense', category: savingsCat, account: accountId,
                             title: out ? 'Retrait épargne' : 'Virement épargne',
                             heading: out ? 'Retirer de l’épargne' : 'Verser sur l’épargne' });
    return;
  }
  const savingRow = t.closest('[data-saving]');
  if (savingRow) {
    const account = state.data.savings_accounts.find((a) => a.id === Number(savingRow.dataset.saving));
    if (account) savingSheet(account);
    return;
  }
  const doneBox = t.closest('[data-done]');
  if (doneBox) {
    const [groupId, month] = doneBox.dataset.done.split('|');
    const on = !doneBox.dataset.on;
    try {
      await setFixedDone(Number(groupId), month, on);
      toast(on ? 'Fait : retiré du solde aujourd’hui.' : 'Remis à sa date prévue.');
    } catch (err) { toast(err.message); }
    render();
    return;
  }
  const fixedRow = t.closest('[data-fixed]');
  if (fixedRow) {
    const group = fixedGroup(Number(fixedRow.dataset.fixed));
    if (group && group.received) { toast(`Ce virement se modifie depuis ${compteName(group.compte_id)}.`); return; }
    if (group) fixedSheet(group);
    return;
  }
  if (t.closest('#password-change')) { passwordSheet(); return; }
  if (t.closest('#logout')) {
    if (!confirm('Se déconnecter de Kompte sur ce téléphone ?')) return;
    await sb.auth.signOut();
    try { localStorage.removeItem('kompte-cache'); } catch (e) { /* rien */ }
    state.all = null;
    state.data = null;
    state.compte = null;
    state.email = '';
    renderLogin();
    return;
  }
  const month = t.closest('[data-month]');
  if (month) { state.selected = monthShift(state.selected + '-01', +month.dataset.month).slice(0, 7); render(); return; }
  const row = t.closest('[data-item]');
  if (row) {
    const id = Number(row.dataset.item);
    if (id < 0) {
      const group = fixedGroup(-id);
      if (group && group.received) { toast(`Ce virement se modifie depuis ${compteName(group.compte_id)}.`); return; }
      if (group) fixedMonthSheet(group, (row.dataset.due || todayIso()).slice(0, 7));
      return;
    }
    const item = state.data.items.find((i) => i.id === id);
    if (item && item.received) { toast(`Ce virement se modifie depuis ${compteName(item.compte_id)}.`); return; }
    if (item) transactionSheet(item);
  }
});

// Le début du mois s'applique tout de suite, puis part en ligne.
document.addEventListener('change', async (event) => {
  if (event.target.id === 'c-file' && event.target.files && event.target.files.length) { importBankFiles([...event.target.files]); return; }
  if (event.target.id === 'logo-file' && event.target.files && event.target.files[0]) {
    const compteId = state.compte;
    try { await saveLogo(compteId, await logoFromFile(event.target.files[0])); } catch (e) { toast(e.message); }
    return;
  }
  if (event.target.id === 'start-page') { setPref('start', event.target.value); return; }
  if (event.target.id === 'show-help') { setPref('help', event.target.checked); render(); return; }
  if (['card-enabled', 'card-cutoff', 'card-debit'].includes(event.target.id)) {
    const raw = (state.all.kv.card && typeof state.all.kv.card === 'object') ? state.all.kv.card : {};
    const mine = raw[state.compte] || { enabled: false, cutoff: 19, debit: 31, items: [] };
    const field = { 'card-enabled': 'enabled', 'card-cutoff': 'cutoff', 'card-debit': 'debit' }[event.target.id];
    const v = field === 'enabled' ? event.target.value === '1' : Number(event.target.value);
    const value = { ...raw, [state.compte]: { ...mine, [field]: v } };
    state.all.kv.card = value;
    render();
    try {
      await saveCard(value);
    } catch (e) {
      toast('Enregistrement impossible : réessaie.');
      refresh(true);
    }
    return;
  }
  if (event.target.id === 'roundup-enabled') {
    const now = roundupSettings()[state.compte];
    const conf = { ...(now || { since: monthPeriod(currentMonth())[0], account: null, pocket: null, transfers: [] }),
                   enabled: event.target.value === '1' };
    const before = state.all.kv.roundup;
    try {
      await saveRoundup(state.compte, conf);
    } catch (e) {
      state.all.kv.roundup = before;
      toast('Enregistrement impossible : réessaie.');
    }
    render();
    return;
  }
  if (event.target.id === 'roundup-mode' || event.target.id === 'roundup-account') {
    const now = roundupSettings()[state.compte];
    if (!now) return;
    const conf = event.target.id === 'roundup-mode' ? { ...now, virtual: event.target.value === 'virtual' }
      : { ...now, account: event.target.value ? Number(event.target.value) : null };
    const before = state.all.kv.roundup;
    try {
      await saveRoundup(state.compte, conf);
    } catch (e) {
      state.all.kv.roundup = before;
      toast('Enregistrement impossible : réessaie.');
    }
    render();
    return;
  }
  if (event.target.id === 'first-month') {
    const value = { ...(state.all.kv.first_month || {}) };
    if (event.target.value) value[state.compte] = event.target.value; else delete value[state.compte];
    state.all.kv.first_month = value;
    render();
    try {
      await check(sb.from('kv_settings').upsert({ key: 'first_month', value }, { onConflict: 'user_id,key' }));
    } catch (e) {
      toast('Enregistrement impossible : réessaie.');
      refresh(true);
    }
    return;
  }
  if (event.target.id !== 'month-start') return;
  const value = { ...(state.all.kv.month_start || {}), [state.compte]: Number(event.target.value) };
  state.all.kv.month_start = value;
  render();
  try {
    await check(sb.from('kv_settings').upsert({ key: 'month_start', value }, { onConflict: 'user_id,key' }));
  } catch (e) {
    toast('Enregistrement impossible : réessaie.');
    refresh(true);
  }
});

let searchTimer = null;
// Notes : « 12,50 + 30 = » reçoit son résultat dès que le = est tapé.
document.addEventListener('input', (event) => {
  const box = event.target;
  if (box.id !== 'n-body' || (event.inputType || '').startsWith('delete')) return;
  const caret = box.selectionStart;
  const line = box.value.slice(box.value.lastIndexOf('\n', caret - 1) + 1, caret);
  if (!line.endsWith('=')) return;
  const result = quickCalc(line);
  if (result !== null) box.setRangeText(` ${result}`, caret, caret, 'end');
});

document.addEventListener('input', (event) => {
  if (event.target.id !== 'search') return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = event.target.value.trim();
    const pos = event.target.selectionStart;
    render();
    const input = $('#search');
    input.focus();
    input.setSelectionRange(pos, pos);
  }, 300);
});

document.addEventListener('submit', async (event) => {
  if (event.target.id !== 'login') return;
  event.preventDefault();
  const email = $('#email').value.trim();
  const password = $('#password').value;
  const error = $('#login-error');
  if (!email || !password) { error.textContent = 'Saisis ton e-mail et ton mot de passe.'; return; }
  error.textContent = '';
  const { data, error: authError } = await sb.auth.signInWithPassword({ email, password });
  if (authError) {
    error.textContent = /invalid/i.test(authError.message) ? 'E-mail ou mot de passe incorrect.' : authError.message;
    return;
  }
  state.tab = 'dashboard';
  startApp(data.session);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.email) refresh();
});

function startApp(session) {
  state.email = session.user.email;
  render();
  refresh(state.all === null);
}

async function boot() {
  applyTheme();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const { data } = await sb.auth.getSession();
  if (!data.session) { renderLogin(); return; }
  try {
    const cache = JSON.parse(localStorage.getItem('kompte-cache') || 'null');
    if (cache && cache.email === data.session.user.email && cache.data.comptes) {
      state.all = cache.data;
      openCompte(null);
      state.version = cache.version;
    }
  } catch (e) { /* cache illisible : on recharge */ }
  startApp(data.session);
}

setInterval(() => { if (document.visibilityState === 'visible' && state.email) refresh(); }, POLL_MS);
boot();
