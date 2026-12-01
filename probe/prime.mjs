const mk = (first) => `query($c: Country!, $f: TitleFilter){ popularTitles(country:$c, filter:$f, first: ${first}){ totalCount pageInfo { hasNextPage } edges { node { content(country:$c, language:"sv"){ title externalIds { tmdbId } } offers(country:$c, platform:WEB, filter: { packages: ["prv","nfx"], monetizationTypes: [FLATRATE, FREE, ADS] }){ monetizationType standardWebURL package { shortName } } } } } }`;
for (const first of [100, 250, 500, 1000, 2000]) {
  const t0 = Date.now();
  const r = await fetch("https://apis.justwatch.com/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: mk(first), variables: { c: "SE", f: { packages: ["prv"], objectTypes: ["MOVIE"] } } }) });
  const t = await r.text(); let info = t.slice(0, 300);
  try { const j = JSON.parse(t); if (j.data) { const e = j.data.popularTitles.edges; info = `edges=${e.length} next=${j.data.popularTitles.pageInfo.hasNextPage} offersEx=${JSON.stringify(e[0]?.node.offers)} bytes=${t.length}`; } else info = JSON.stringify(j.errors).slice(0, 300); } catch {}
  console.log(`first=${first}`, r.status, `${Date.now() - t0}ms`, info);
  await new Promise(r => setTimeout(r, 1500));
}
