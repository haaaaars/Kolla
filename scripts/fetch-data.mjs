#!/usr/bin/env node
// Hämtar filmer som finns att streama på Netflix, SVT Play och Prime Video i Sverige.
//
// - JustWatch avgör vilka filmer som finns på tjänsterna i Sverige och ger
//   direktlänken till filmen hos respektive tjänst.
// - TMDB står för genrer (på svenska), beskrivning, affisch och bakgrundsbild.
// - IMDb:s officiella dataset (title.ratings.tsv.gz) står för betygen.
//
// Kräver miljövariabeln TMDB_API_KEY (v3-nyckel eller v4 "Read Access Token").
// Skriver till site/data/movies.json.

import { writeFile, mkdir } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Alltid det svenska utbudet.
const REGION = "SE";
const LANGUAGE = "sv-SE";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "site", "data", "movies.json");
const CONCURRENCY = 8;

// Tjänster och deras JustWatch-paket (shortName). Netflix Kids räknas som Netflix.
const SERVICES = [
  { id: "netflix", name: "Netflix", packages: ["nfx", "nfk"] },
  { id: "svt", name: "SVT Play", packages: ["svt"] },
  // Bara det som ingår i Prime-abonnemanget. Hyr/köp ("amz") och
  // tilläggskanaler (t.ex. Max via Prime) är egna paket och kommer inte med.
  { id: "prime", name: "Prime Video", packages: ["prv"] },
];
const OFFER_TYPES = new Set(["FLATRATE", "FREE", "ADS"]);

const KEY = process.env.TMDB_API_KEY;
if (!KEY) {
  console.error("Saknar TMDB_API_KEY. Skapa en gratis nyckel på https://www.themoviedb.org/settings/api");
  process.exit(1);
}
const useBearer = KEY.startsWith("eyJ");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Nya försök med växande väntetid: 2, 4, 8, 16, 32, 60, 60 s (eller det servern ber om).
async function withRetry(label, fn, attempt = 1) {
  try {
    return await fn();
  } catch (e) {
    if (attempt >= 8 || e.fatal) throw e;
    const wait = e.retryAfter || Math.min(60, 2 ** attempt);
    console.warn(`  ${label}: ${e.message.slice(0, 60)} – försöker igen om ${wait} s`);
    await sleep(wait * 1000);
    return withRetry(label, fn, attempt + 1);
  }
}

function httpError(label, res, body = "") {
  const e = new Error(`${label}: HTTP ${res.status} ${body.slice(0, 200)}`);
  e.fatal = res.status < 500 && res.status !== 429;
  e.retryAfter = Number(res.headers.get("retry-after")) || 0;
  return e;
}

async function tmdb(path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (!useBearer) url.searchParams.set("api_key", KEY);
  return withRetry(path, async () => {
    const res = await fetch(url, {
      headers: useBearer ? { Authorization: `Bearer ${KEY}`, accept: "application/json" } : { accept: "application/json" },
    });
    if (!res.ok) throw httpError(`TMDB ${path}`, res, await res.text());
    return res.json();
  });
}

// JustWatch begränsar antalet anrop, så vi väntar lite mellan varje.
const JW_DELAY_MS = 400;
async function justwatch(query, variables) {
  await sleep(JW_DELAY_MS);
  return withRetry("JustWatch", async () => {
    const res = await fetch("https://apis.justwatch.com/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw httpError("JustWatch", res, await res.text());
    const json = await res.json();
    if (json.errors?.length) throw new Error(`JustWatch: ${JSON.stringify(json.errors).slice(0, 300)}`);
    return json.data;
  });
}

const TITLES_QUERY = `
query Titles($country: Country!, $language: Language!, $filter: TitleFilter, $after: String) {
  popularTitles(country: $country, filter: $filter, first: 100, after: $after, sortBy: POPULAR) {
    totalCount
    pageInfo { hasNextPage endCursor }
    edges { node {
      content(country: $country, language: $language) { title externalIds { tmdbId imdbId } }
      offers(country: $country, platform: WEB) { monetizationType standardWebURL package { shortName } }
    } }
  }
}`;

const COUNT_QUERY = `
query Count($country: Country!, $filter: TitleFilter) {
  popularTitles(country: $country, filter: $filter, first: 1) { totalCount }
}`;
// JustWatch slutar bläddra efter cirka 2 000 träffar per sökning.
const PAGE_LIMIT = 1800;
const FIRST_YEAR = 1900;
const LAST_YEAR = new Date().getFullYear() + 1;

const countTitles = async (filter) =>
  (await justwatch(COUNT_QUERY, { country: REGION, filter })).popularTitles.totalCount;

// Delar upp årsintervallet tills varje del har färre träffar än PAGE_LIMIT.
async function yearSlices(baseFilter, min = FIRST_YEAR, max = LAST_YEAR) {
  const total = await countTitles({ ...baseFilter, releaseYear: { min, max } });
  if (total === 0) return [];
  if (total <= PAGE_LIMIT || min === max) return [{ min, max, total }];
  const mid = Math.floor((min + max) / 2);
  return [...(await yearSlices(baseFilter, min, mid)), ...(await yearSlices(baseFilter, mid + 1, max))];
}

async function fetchTitles(filter, onNode) {
  let after = null;
  let count = 0;
  do {
    const data = await justwatch(TITLES_QUERY, { country: REGION, language: "sv", filter, after });
    const page = data.popularTitles;
    for (const { node } of page.edges) {
      count++;
      onNode(node);
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return count;
}

// Returnerar Map(tmdbId -> { services: Map(serviceId -> url), imdbId })
async function loadAvailability() {
  const byTmdb = new Map();
  const missingTmdb = new Set();
  for (const s of SERVICES) {
    for (const pkg of s.packages) {
      const base = { packages: [pkg], objectTypes: ["MOVIE"] };
      const total = await countTitles(base);
      // Om JustWatch inte känner igen paketnamnet ignoreras filtret och man får hela katalogen.
      if (total > 20000) throw new Error(`${pkg}: orimligt många titlar (${total}), paketfiltret verkar inte fungera`);
      const slices = await yearSlices(base);
      let fetched = 0;
      for (const slice of slices) {
        fetched += await fetchTitles({ ...base, releaseYear: { min: slice.min, max: slice.max } }, (node) => {
          const tmdbId = Number(node.content?.externalIds?.tmdbId);
          if (!tmdbId) {
            missingTmdb.add(node.content?.title);
            return;
          }
          const offer = node.offers.find((o) => o.package?.shortName === pkg && OFFER_TYPES.has(o.monetizationType));
          if (!offer) return;
          if (!byTmdb.has(tmdbId)) byTmdb.set(tmdbId, { services: new Map(), imdbId: node.content.externalIds.imdbId });
          const entry = byTmdb.get(tmdbId);
          if (!entry.services.has(s.id)) entry.services.set(s.id, offer.standardWebURL);
        });
      }
      console.log(`  ${pkg}: hämtade ${fetched} av ${total} titlar i ${slices.length} delar`);
      if (fetched < total * 0.95) throw new Error(`${pkg}: fick bara ${fetched} av ${total} titlar från JustWatch`);
    }
    const n = [...byTmdb.values()].filter((v) => v.services.has(s.id)).length;
    console.log(`${s.name}: ${n} filmer i ${REGION}`);
  }
  if (missingTmdb.size) console.log(`Hoppar över ${missingTmdb.size} titlar som saknar TMDB-id`);
  return byTmdb;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    })
  );
  return out;
}

async function loadImdbRatings(wanted) {
  console.log("Laddar ner IMDb-betyg …");
  const res = await fetch("https://datasets.imdbws.com/title.ratings.tsv.gz");
  if (!res.ok) throw new Error(`IMDb dataset ${res.status}`);
  const rl = createInterface({ input: Readable.fromWeb(res.body).pipe(createGunzip()) });
  const ratings = new Map();
  for await (const line of rl) {
    const tab = line.indexOf("\t");
    const id = line.slice(0, tab);
    if (!wanted.has(id)) continue;
    const [, rating, votes] = line.split("\t");
    ratings.set(id, { rating: Number(rating), votes: Number(votes) });
  }
  return ratings;
}

async function main() {
  const availability = await loadAvailability();

  const { genres } = await tmdb("/genre/movie/list", { language: LANGUAGE });
  const genreName = new Map(genres.map((g) => [g.id, g.name]));

  const ids = [...availability.keys()];
  console.log(`Hämtar detaljer för ${ids.length} filmer från TMDB …`);
  let done = 0;
  const details = await mapLimit(ids, CONCURRENCY, async (id) => {
    try {
      const m = await tmdb(`/movie/${id}`, { language: LANGUAGE });
      if (++done % 500 === 0) console.log(`  ${done}/${ids.length}`);
      return m;
    } catch (e) {
      console.warn(`  hoppar över ${id}: ${e.message}`);
      return null;
    }
  });

  const imdbIdOf = (m) => m.imdb_id || availability.get(m.id).imdbId || null;
  const wanted = new Set(details.filter(Boolean).map(imdbIdOf).filter(Boolean));
  const ratings = await loadImdbRatings(wanted);

  const movies = details
    .filter(Boolean)
    .map((m) => {
      const imdbId = imdbIdOf(m);
      const r = imdbId ? ratings.get(imdbId) : undefined;
      const avail = availability.get(m.id).services;
      return {
        tmdbId: m.id,
        imdbId,
        title: m.title,
        originalTitle: m.original_title !== m.title ? m.original_title : undefined,
        year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
        runtime: m.runtime || null,
        overview: m.overview || "",
        poster: m.poster_path || null,
        backdrop: m.backdrop_path || null,
        genres: (m.genres || []).map((g) => genreName.get(g.id) || g.name),
        rating: r?.rating ?? null,
        votes: r?.votes ?? 0,
        services: [...avail.keys()],
        links: Object.fromEntries(avail),
      };
    })
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));

  const payload = {
    generatedAt: new Date().toISOString(),
    region: REGION,
    services: SERVICES.map(({ id, name }) => ({ id, name })),
    movies,
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload));
  const withRating = movies.filter((m) => m.rating != null).length;
  console.log(`Klart: ${movies.length} filmer (${withRating} med IMDb-betyg) → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
