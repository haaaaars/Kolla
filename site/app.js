const VOTE_STEPS = [0, 100, 1000, 5000, 10000, 50000, 100000];
const PAGE = 60;
const DEFAULT_MIN_RATING = 5;
const IMG = "https://image.tmdb.org/t/p/w342";
const BACKDROP = "https://image.tmdb.org/t/p/w1280";
const BACKDROP_SMALL = "https://image.tmdb.org/t/p/w780";

const $ = (s) => document.querySelector(s);
const form = $("#filters");
const grid = $("#grid");
const status = $("#status");
const moreBtn = $("#more");
const genresEl = $("#genres");
const clearGenresBtn = $("#clearGenres");
const heroEl = $("#hero"); // valfri: stor toppfilm överst
const topEl = $("#top"); // valfri: topp 10-lista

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
      b.style.setProperty("--h", hue(g));
      b.innerHTML = `${esc(g)}<span class="n">${n}</span>`;
      return b;
    })
  );
  clearGenresBtn.hidden = state.genres.size === 0;
}

// Färgton per genre, så att samma genre alltid får samma färg.
function hue(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}
const tier = (r) => (r == null ? "none" : r >= 7.5 ? "hi" : r >= 6.5 ? "mid" : "lo");
const tmdbWatch = (m) => `https://www.themoviedb.org/movie/${m.tmdbId}/watch?locale=SE`;
const imdbUrl = (m) => (m.imdbId ? `https://www.imdb.com/title/${m.imdbId}/` : null);
// Direktlänk till filmen hos tjänsten. Faller tillbaka på TMDB:s sida om länk saknas.
const watchUrl = (m, s) => m.links?.[s] || tmdbWatch(m);
const primary = (m) => {
  const s = state.service !== "all" && m.services.includes(state.service) ? state.service : m.services[0];
  return { service: s, url: watchUrl(m, s) };
};

function watchButtons(m) {
  return m.services
    .map((s) => `<a class="watch-btn ${esc(s)}" href="${esc(watchUrl(m, s))}" target="_blank" rel="noopener">${esc(serviceNames[s] || s)}</a>`)
    .join("");
}
function genreTags(m) {
  return m.genres.map((g) => `<span style="--h:${hue(g)}">${esc(g)}</span>`).join("");
}
function scoreHtml(m) {
  if (m.rating == null) return `<span class="no-score">Inget IMDb-betyg</span>`;
  return `${scoreLink(m, "score")}<span class="votes">${fmtVotes(m.votes)}</span>`;
}
// IMDb-betyget som länk till filmens sida på IMDb (vanlig text om IMDb-id saknas).
function scoreLink(m, cls) {
  const url = imdbUrl(m);
  const label = `${m.rating.toFixed(1)}`;
  if (!url) return `<span class="${cls}">${label}</span>`;
  return `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener" title="IMDb-betyg ${label} (${fmt.format(m.votes)} röster). Öppna på IMDb">${label}</a>`;
}

function card(m) {
  const li = document.createElement("li");
  li.className = "card";
  li.dataset.tier = tier(m.rating);
  if (m.rating != null) li.style.setProperty("--score", m.rating);
  if (m.backdrop) li.style.setProperty("--backdrop", `url("${BACKDROP_SMALL}${m.backdrop}")`);
  const p = primary(m);
  const poster = m.poster
    ? `<img src="${IMG}${esc(m.poster)}" alt="" loading="lazy" decoding="async">`
    : `<span class="noimg">${esc(m.title)}</span>`;
  li.innerHTML = `
    <div class="poster-wrap">
      <a class="poster" href="${esc(p.url)}" target="_blank" rel="noopener" aria-label="Se ${esc(m.title)} på ${esc(serviceNames[p.service] || p.service)}">
        ${poster}
        <span class="badges">${m.services.map((s) => `<span class="badge ${esc(s)}">${esc(serviceNames[s] || s)}</span>`).join("")}</span>
        <span class="play">▶ Se på ${esc(serviceNames[p.service] || p.service)}</span>
      </a>
      ${m.rating != null ? scoreLink(m, "score-badge") : ""}
    </div>
    <div class="info">
      <h2><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(m.title)}</a></h2>
      <div class="meta">
        ${scoreHtml(m)}
        ${m.year ? `<span>${m.year}</span>` : ""}
        ${m.runtime ? `<span>${m.runtime} min</span>` : ""}
      </div>
      <div class="genre-line">${genreTags(m)}</div>
      ${m.overview ? `<p class="overview">${esc(m.overview)}</p>` : ""}
      <div class="watch">${watchButtons(m)}</div>
    </div>`;
  return li;
}

// Toppfilmen byts varje dag bland de tio bästa som har bakgrundsbild.
function renderHero(list) {
  if (!heroEl) return;
  const pool = list.filter((m) => m.backdrop && m.votes >= 10000).slice(0, 10);
  if (!pool.length) {
    heroEl.hidden = true;
    return;
  }
  const day = Math.floor(Date.now() / 864e5);
  const m = pool[day % pool.length];
  heroEl.hidden = false;
  heroEl.dataset.tier = tier(m.rating);
  heroEl.style.setProperty("--backdrop", `url("${BACKDROP}${m.backdrop}")`);
  if (m.rating != null) heroEl.style.setProperty("--score", m.rating);
  const p = primary(m);
  heroEl.innerHTML = `
    <div class="hero-inner">
      <p class="hero-kicker">Dagens tips</p>
      <h2 class="hero-title">${esc(m.title)}</h2>
      <div class="meta">
        ${scoreHtml(m)}
        ${m.year ? `<span>${m.year}</span>` : ""}
        ${m.runtime ? `<span>${m.runtime} min</span>` : ""}
      </div>
      <div class="genre-line">${genreTags(m)}</div>
      ${m.overview ? `<p class="overview">${esc(m.overview)}</p>` : ""}
      <div class="watch">
        <a class="watch-btn primary ${esc(p.service)}" href="${esc(p.url)}" target="_blank" rel="noopener">▶ Se på ${esc(serviceNames[p.service] || p.service)}</a>
        ${m.services.filter((s) => s !== p.service).map((s) => `<a class="watch-btn ${esc(s)}" href="${esc(watchUrl(m, s))}" target="_blank" rel="noopener">${esc(serviceNames[s] || s)}</a>`).join("")}
      </div>
    </div>`;
}

function renderTop(list) {
  if (!topEl) return;
  const top = list.filter((m) => m.votes >= 10000).slice(0, 10);
  topEl.hidden = top.length === 0;
  const ol = topEl.querySelector("ol");
  ol.replaceChildren(
    ...top.map((m, i) => {
      const li = document.createElement("li");
      li.dataset.tier = tier(m.rating);
      const p = primary(m);
      li.innerHTML = `
        <span class="rank">${i + 1}</span>
        <a class="top-link" href="${esc(p.url)}" target="_blank" rel="noopener">
          ${m.poster ? `<img src="${IMG}${esc(m.poster)}" alt="" loading="lazy">` : `<span class="noimg"></span>`}
          <span class="top-text"><strong>${esc(m.title)}</strong><span>${m.rating?.toFixed(1) ?? "–"} · ${esc(serviceNames[p.service] || p.service)}</span></span>
        </a>`;
      return li;
    })
  );
}

function render() {
  const base = data.movies.filter(baseFilter);
  const list = base.filter(genreFilter).sort(sorters[state.sort]);
  renderGenres(base);
  const ranked = state.sort === "rating" ? list : [...list].sort(sorters.rating);
  renderHero(ranked);
  renderTop(ranked);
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

// ---- Ljust/mörkt läge (ljust är standard) ----
const themeBtn = $("#themeToggle");
function applyTheme(theme) {
  const dark = theme === "dark";
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  if (themeBtn) {
    themeBtn.querySelector(".theme-label").textContent = dark ? "Ljust läge" : "Mörkt läge";
  }
}
applyTheme(document.documentElement.dataset.theme);
themeBtn?.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("kolla-theme", next);
  } catch {}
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
