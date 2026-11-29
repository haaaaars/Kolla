# Kolla

En sajt som visar vilka filmer som finns att streama på **SVT Play** och **Netflix** i Sverige. Du kan filtrera på IMDb-betyg, antal röster, genre och tjänst, och söka på titel. Filtren sparas i URL:en, så du kan dela en länk till en filtrerad vy.

## Hur det fungerar

- `scripts/fetch-data.mjs` hämtar vilka filmer som finns på respektive tjänst i Sverige från [TMDB](https://www.themoviedb.org/), som får sin data från JustWatch. Genrer och affischer kommer också från TMDB. Betygen hämtas från IMDb:s officiella dataset [`title.ratings.tsv.gz`](https://developer.imdb.com/non-commercial-datasets/). Resultatet skrivs till `site/data/movies.json`.
- `site/` är en statisk sajt med vanlig HTML, CSS och JS, utan byggsteg.
- `.github/workflows/deploy.yml` kör skriptet varje natt, vid varje push och manuellt, och publicerar sedan `site/` på GitHub Pages.

## Kom igång

1. Skapa en gratis API-nyckel på https://www.themoviedb.org/settings/api. Både v3-nyckeln och "API Read Access Token" fungerar.
2. Lägg in nyckeln som en secret med namnet `TMDB_API_KEY` i repot under *Settings → Secrets and variables → Actions*.
3. Ställ in *Settings → Pages → Source* på **GitHub Actions**.
4. Kör workflowet *Hämta data och publicera* under fliken Actions, eller pusha till `main`.

### Köra lokalt

```sh
TMDB_API_KEY=din_nyckel node scripts/fetch-data.mjs
python3 -m http.server -d site 8000   # öppna http://localhost:8000
```

Det krävs Node 20 eller senare. Skriptet har inga npm-beroenden.

## Bra att veta

- IMDb:s dataset får bara användas för personligt och icke-kommersiellt bruk.
- Hur bra täckningen för SVT Play är beror på JustWatch. Enstaka titlar kan saknas eller ligga kvar en tid efter att de försvunnit från tjänsten.
- Bara filmer ingår, inte serier.
