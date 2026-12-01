const q = `query($c: Country!, $f: TitleFilter){ popularTitles(country:$c, filter:$f, first: 3){ totalCount edges { node { content(country:$c, language:"sv"){ title } offers(country:$c, platform:WEB){ monetizationType standardWebURL package { shortName clearName } } } } } }`;
const run = async (label, f) => {
  const r = await fetch("https://apis.justwatch.com/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: q, variables: { c: "SE", f } }) });
  const t = await r.text(); console.log(label, r.status, t.slice(0, 600).replace(/\s+/g, " "));
  await new Promise(r => setTimeout(r, 1500));
};
await run("svt", { packages: ["svt"], objectTypes: ["MOVIE"] });
await run("prv", { packages: ["prv"], objectTypes: ["MOVIE"] });
await run("prv år", { packages: ["prv"], objectTypes: ["MOVIE"], releaseYear: { min: 2000, max: 2010 } });
await run("amz", { packages: ["amz"], objectTypes: ["MOVIE"] });
await run("prv igen", { packages: ["prv"], objectTypes: ["MOVIE"] });
await run("nfx", { packages: ["nfx"], objectTypes: ["MOVIE"] });
