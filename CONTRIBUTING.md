# Contributing

Contributions that keep the CLI and library lightweight, well-typed, and dependency-minimal are welcome.

## Local development

```bash
npm install
npm run typecheck
npm run build
npm run smoke
```

## Guidelines

- Keep all exchange calls going through the typed Siebly SDKs rather than raw `fetch` calls or hardcoded API URLs.
- Preserve strict TypeScript compilation (`npm run typecheck`) with no `as unknown as` casts where SDK types already exist.
- Verify changes against live public endpoints with `npm run smoke` before opening a pull request.
