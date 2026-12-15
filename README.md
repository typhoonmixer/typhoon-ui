# Typhoon UI

The Typhoon site: the landing at `/` and the app at `/app/`, built together from `landing/`.

```bash
npm ci --prefix landing
npm ci --prefix app
npm run build --prefix landing
```

The build writes the landing into `landing/dist/` and the app into `landing/dist/app/`.
