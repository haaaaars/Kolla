const VOTE_STEPS = [0, 100, 1000, 5000, 10000, 50000, 100000];
const PAGE = 60;
const DEFAULT_MIN_RATING = 5;
const IMG = "https://image.tmdb.org/t/p/w342";

const $ = (s) => document.querySelector(s);
const form = $("#filters");
const grid = $("#grid");
const status = $("#status");
const moreBtn = $("#more");
const genresEl = $("#genres");
const clearGenresBtn = $("#clearGenres");

const state = {
  q: "",
  service: "all",
  minRating: DEFAULT_MIN_RATING,
  minVotes: 0, // index i VOTE_STEPS
  sort: "rating",
  genres: new Set(),
  shown: PAGE,
};

let data = { movies: [], services: [] };
let serviceNames = {};

const fmt = new Intl.NumberFormat("sv-SE");
const fmtVotes = (n) => (n >= 1000 ? `${fmt.format(Math.round(n / 100) / 10)} k` : fmt.format(n));

// ---- URL-state ----
function readUrl() {
  const p = new URLSearchParams(location.search);
  state.q = p.get("q") || "";
  state.service = p.get("tjanst") || "all";
  state.minRating = p.has("betyg") ? clamp(Number(p.get("betyg")) || 0, 0, 9.5) : DEFAULT_MIN_RATING;
  const votes = Number(p.get("roster")) || 0;
  state.minVotes = Math.max(0, VOTE_STEPS.findLastIndex((v) => v <= votes));
  state.sort = ["rating", "votes", "year", "title"].includes(p.get("sort")) ? p.get("sort") : "rating";
  state.genres = new Set((p.get("genre") || "").split(",").filter(Boolean));
}
function writeUrl() {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.service !== "all") p.set("tjanst", state.service);
  if (state.minRating !== DEFAULT_MIN_RATING) p.set("betyg", state.minRating.toFixed(1));
  if (state.minVotes > 0) p.set("roster", VOTE_STEPS[state.minVotes]);
  if (state.sort !== "rating") p.set("sort", state.sort);
  if (state.genres.size) p.set("genre", [...state.genres].join(","));
  const qs = p.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function syncForm() {
  form.q.value = state.q;
  form.minRating.value = state.minRating;
  form.minVotes.value = state.minVotes;
  form.sort.value = state.sort;
  const radio = form.querySelector(`input[name=service][value="${CSS.escape(state.service)}"]`);
  if (radio) radio.checked = true;
  else state.service = "all";
  $("#minRatingOut").textContent = state.minRating.toFixed(1);
  $("#minVotesOut").textContent = fmt.format(VOTE_STEPS[state.minVotes]);
}

// ---- Filtrering ----
const normalize = (s) => s.toLocaleLowerCase("sv").normalize("NFD").replace(/\p{Diacritic}/gu, "");

function baseFilter(m) {
  if (state.service !== "all" && !m.services.includes(state.service)) return false;
  if (state.minRating > 0 && (m.rating == null || m.rating < state.minRating)) return false;
  if (m.votes < VOTE_STEPS[state.minVotes]) return false;
  if (state.q) {
    const q = normalize(state.q);
    if (!m._search.includes(q)) return false;
  }
  return true;
}
const genreFilter = (m) => [...state.genres].every((g) => m.genres.includes(g));

const sorters = {
  rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.votes - a.votes,
  votes: (a, b) => b.votes - a.votes,
  year: (a, b) => (b.year ?? 0) - (a.year ?? 0) || (b.rating ?? -1) - (a.rating ?? -1),
  title: (a, b) => a.title.localeCompare(b.title, "sv"),
};

// ---- Rendering ----
function renderGenres(base) {
  const counts = new Map();
  for (const m of base) {
    if (!genreFilter(m)) continue;
    for (const g of m.genres) counts.set(g, (counts.get(g) || 0) + 1);
  }
  const all = [...new Set(data.movies.flatMap((m) => m.genres))].sort((a, b) => a.localeCompare(b, "sv"));
  genresEl.replaceChildren(
    ...all.map((g) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.dataset.genre = g;
      const on = state.genres.has(g);
      b.setAttribute("aria-pressed", on);
      const n = counts.get(g) || 0;
      b.disabled = !on && n === 0;
      b.hidden = b.disabled;
      b.innerHTML = `${esc(g)}<span class="n">${n}</span>`;
      return b;
    })
  );
  clearGenresBtn.hidden = state.genres.size === 0;
}

function card(m) {
  const li = document.createElement("li");
  li.className = "card";
  const imdb = m.imdbId ? `https://www.imdb.com/title/${m.imdbId}/` : `https://www.themoviedb.org/movie/${m.tmdbId}/watch?locale=SE`;
  const badges = m.services
    .map((s) => `<span class="badge ${esc(s)}">${esc(serviceNames[s] || s)}</span>`)
    .join("");
  const poster = m.poster
    ? `<img src="${IMG}${esc(m.poster)}" alt="" loading="lazy" decoding="async">`
    : `<span class="noimg">${esc(m.title)}</span>`;
  li.innerHTML = `
    <a class="poster" href="https://www.themoviedb.org/movie/${m.tmdbId}/watch?locale=SE" target="_blank" rel="noopener" title="Var kan jag se den?">
      ${poster}<span class="badges">${badges}</span>
    </a>
    <h2>${esc(m.title)}</h2>
    <div class="meta">
      ${m.rating != null ? `<a class="score" href="${imdb}" target="_blank" rel="noopener" title="${fmt.format(m.votes)} röster på IMDb">${m.rating.toFixed(1)}</a><span>${fmtVotes(m.votes)}</span>` : `<span>Inget IMDb-betyg</span>`}
      ${m.year ? `<span>${m.year}</span>` : ""}
      ${m.runtime ? `<span>${m.runtime} min</span>` : ""}
    </div>
    <div class="genre-line">${esc(m.genres.join(" · "))}</div>`;
  if (m.overview) li.title = m.overview;
  return li;
}

function render() {
  const base = data.movies.filter(baseFilter);
  const list = base.filter(genreFilter).sort(sorters[state.sort]);
  renderGenres(base);
  grid.replaceChildren(...list.slice(0, state.shown).map(card));
  status.textContent = list.length
    ? `${fmt.format(list.length)} filmer`
    : "Inga filmer matchar filtren.";
  moreBtn.hidden = list.length <= state.shown;
  moreBtn.textContent = `Visa fler (${fmt.format(list.length - state.shown)} kvar)`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// ---- Händelser ----
function update() {
  state.shown = PAGE;
  writeUrl();
  render();
}

form.addEventListener("input", (e) => {
  const t = e.target;
  if (t.name === "q") state.q = t.value.trim();
  if (t.name === "service") state.service = t.value;
  if (t.name === "minRating") state.minRating = Number(t.value);
  if (t.name === "minVotes") state.minVotes = Number(t.value);
  if (t.name === "sort") state.sort = t.value;
  syncForm();
  update();
});
form.addEventListener("submit", (e) => e.preventDefault());

genresEl.addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  const g = b.dataset.genre;
  state.genres.has(g) ? state.genres.delete(g) : state.genres.add(g);
  update();
});
clearGenresBtn.addEventListener("click", () => {
  state.genres.clear();
  update();
});
moreBtn.addEventListener("click", () => {
  state.shown += PAGE;
  render();
});

// ---- Start ----
async function init() {
  try {
    const res = await fetch("data/movies.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
  } catch {
    status.textContent = "Ingen filmdata hittades. Kör scripts/fetch-data.mjs (se README).";
    return;
  }
  for (const m of data.movies) {
    m._search = normalize([m.title, m.originalTitle].filter(Boolean).join(" "));
  }
  serviceNames = Object.fromEntries(data.services.map((s) => [s.id, s.name]));

  const seg = $("#services");
  for (const s of data.services) {
    const label = document.createElement("label");
    label.innerHTML = `<input type="radio" name="service" value="${esc(s.id)}"><span>${esc(s.name)}</span>`;
    seg.append(label);
  }
  if (data.generatedAt) {
    $("#updated").textContent = `Uppdaterad ${new Date(data.generatedAt).toLocaleString("sv-SE", { dateStyle: "long", timeStyle: "short" })}.`;
  }

  readUrl();
  syncForm();
  render();
}
init();
