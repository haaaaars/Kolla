#!/usr/bin/env node
// Hämtar filmer som finns att streama på Netflix och SVT Play i Sverige
// (via TMDB:s watch providers, data från JustWatch) och berikar dem med
// IMDb-betyg från IMDb:s officiella dataset (title.ratings.tsv.gz).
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
const LANGUAGE = process.env.LANGUAGE || "sv-SE";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "site", "data", "movies.json");
const CONCURRENCY = 8;

// Tjänster vi letar efter. Matchas mot TMDB:s providernamn för regionen.
const SERVICES = [
  { id: "netflix", name: "Netflix", match: (n) => n === "netflix" },
  { id: "svt", name: "SVT Play", match: (n) => n === "svt play" || n === "svtplay" },
];

const KEY = process.env.TMDB_API_KEY;
if (!KEY) {
  console.error("Saknar TMDB_API_KEY. Skapa en gratis nyckel på https://www.themoviedb.org/settings/api");
  process.exit(1);
}
const useBearer = KEY.startsWith("eyJ");

async function tmdb(path, params = {}, attempt = 1) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (!useBearer) url.searchParams.set("api_key", KEY);
  const res = await fetch(url, {
    headers: useBearer ? { Authorization: `Bearer ${KEY}`, accept: "application/json" } : { accept: "application/json" },
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt > 5) throw new Error(`TMDB ${res.status} för ${path}`);
    const wait = Number(res.headers.get("retry-after")) * 1000 || 1000 * attempt;
    await new Promise((r) => setTimeout(r, wait));
    return tmdb(path, params, attempt + 1);
  }
  if (!res.ok) throw new Error(`TMDB ${res.status} för ${path}: ${await res.text()}`);
  return res.json();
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

async function resolveProviders() {
  const { results } = await tmdb("/watch/providers/movie", { watch_region: REGION, language: LANGUAGE });
  return SERVICES.map((s) => {
    const p = results.find((r) => s.match(r.provider_name.trim().toLowerCase()));
    if (!p) console.warn(`⚠ Hittade ingen provider för ${s.name} i ${REGION}`);
    else console.log(`${s.name}: provider_id ${p.provider_id}`);
    return { ...s, providerId: p?.provider_id, logo: p?.logo_path };
  }).filter((s) => s.providerId);
}

async function discoverAll(providerId) {
  const ids = [];
  let page = 1;
  let totalPages = 1;
  do {
    const data = await tmdb("/discover/movie", {
      watch_region: REGION,
      with_watch_providers: providerId,
      with_watch_monetization_types: "flatrate|free|ads",
      include_adult: "false",
      sort_by: "popularity.desc",
      page,
    });
    totalPages = Math.min(data.total_pages, 500); // TMDB:s maxgräns
    ids.push(...data.results.map((m) => m.id));
    page++;
  } while (page <= totalPages);
  return ids;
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
  const services = await resolveProviders();
  if (!services.length) throw new Error("Inga tjänster hittades");

  const { genres } = await tmdb("/genre/movie/list", { language: LANGUAGE });
  const genreName = new Map(genres.map((g) => [g.id, g.name]));

  // tmdbId -> Set(serviceId)
  const availability = new Map();
  for (const s of services) {
    const ids = await discoverAll(s.providerId);
    console.log(`${s.name}: ${ids.length} filmer`);
    for (const id of ids) {
      if (!availability.has(id)) availability.set(id, new Set());
      availability.get(id).add(s.id);
    }
  }

  const ids = [...availability.keys()];
  console.log(`Hämtar detaljer för ${ids.length} filmer …`);
  let done = 0;
  const details = await mapLimit(ids, CONCURRENCY, async (id) => {
    try {
      const m = await tmdb(`/movie/${id}`, { language: LANGUAGE, append_to_response: "watch/providers" });
      if (++done % 250 === 0) console.log(`  ${done}/${ids.length}`);
      return m;
    } catch (e) {
      console.warn(`  hoppar över ${id}: ${e.message}`);
      return null;
    }
  });

  // Dubbelkolla per film att den verkligen finns på tjänsten i Sverige.
  // Discover-sökningen kan ibland ge träffar med inaktuell data.
  const OFFER_TYPES = ["flatrate", "free", "ads"];
  for (const m of details) {
    if (!m) continue;
    const se = m["watch/providers"]?.results?.[REGION];
    const ids = new Set(OFFER_TYPES.flatMap((t) => (se?.[t] || []).map((p) => p.provider_id)));
    const verified = services.filter((s) => ids.has(s.providerId)).map((s) => s.id);
    availability.set(m.id, new Set(verified));
  }
  for (let i = 0; i < details.length; i++) {
    if (details[i] && availability.get(details[i].id).size === 0) details[i] = null;
  }
  for (const s of services) {
    const n = details.filter((m) => m && availability.get(m.id).has(s.id)).length;
    console.log(`${s.name} (verifierat i ${REGION}): ${n} filmer`);
  }

  const wanted = new Set(details.filter((m) => m?.imdb_id).map((m) => m.imdb_id));
  const ratings = await loadImdbRatings(wanted);

  const movies = details
    .filter(Boolean)
    .map((m) => {
      const r = m.imdb_id ? ratings.get(m.imdb_id) : undefined;
      return {
        tmdbId: m.id,
        imdbId: m.imdb_id || null,
        title: m.title,
        originalTitle: m.original_title !== m.title ? m.original_title : undefined,
        year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
        runtime: m.runtime || null,
        overview: m.overview || "",
        poster: m.poster_path || null,
        genres: (m.genres || []).map((g) => genreName.get(g.id) || g.name),
        rating: r?.rating ?? null,
        votes: r?.votes ?? 0,
        services: [...availability.get(m.id)],
      };
    })
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));

  const payload = {
    generatedAt: new Date().toISOString(),
    region: REGION,
    services: services.map(({ id, name, logo }) => ({ id, name, logo })),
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
