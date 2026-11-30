const gql = async (query, variables) => {
  const r = await fetch("https://apis.justwatch.com/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const t = await r.text(); console.log("status", r.status); return JSON.parse(t);
};
const pk = await gql(`query($c: Country!){ packages(country:$c, platform:WEB){ packageId clearName technicalName shortName } }`, { c: "SE" });
console.log(JSON.stringify(pk).slice(0, 300));
const want = (pk.data?.packages || []).filter(p => /netflix|svt/i.test(p.clearName));
console.log("packages", JSON.stringify(want));
const q = `query($c: Country!, $l: Language!, $f: TitleFilter, $after: String){
  popularTitles(country:$c, filter:$f, first: 100, after:$after, sortBy: ALPHABETICAL){
    totalCount pageInfo { hasNextPage endCursor }
    edges { node { objectType content(country:$c, language:$l){ title originalReleaseYear externalIds { imdbId tmdbId } }
      offers(country:$c, platform: WEB){ monetizationType standardWebURL package { packageId clearName technicalName } } } } } }`;
for (const p of want) {
  const res = await gql(q, { c: "SE", l: "sv", f: { packages: [p.technicalName], objectTypes: ["MOVIE"] } });
  if (res.errors) console.log("errors", JSON.stringify(res.errors).slice(0, 800));
  const pt = res.data?.popularTitles; console.log(p.clearName, "total", pt?.totalCount, "next", pt?.pageInfo?.hasNextPage);
  for (const e of (pt?.edges || []).slice(0, 3)) console.log(JSON.stringify({ c: e.node.content, o: e.node.offers.filter(o => o.package.packageId === p.packageId) }));
}
