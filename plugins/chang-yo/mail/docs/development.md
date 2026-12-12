# Development and reproduction

This community package is derived from [Dela-Agent-Project/mail-miniapp](https://github.com/Dela-Agent-Project/mail-miniapp) at commit `02973fa92602854c5a723a08f41927569c26e6a8` (v0.1.0). Version 0.1.1 adds bilingual documentation, catalog metadata, and packaging support for those files. Application code and dependency versions are unchanged. The build emits escaped protocol strings and normalizes license-document whitespace so Git checks pass without changing string values or disabling checks. Dela attribution is retained in `NOTICE`.

The source project is `sources/chang-yo/mail` in this repository. The installable package is `plugins/chang-yo/mail`; it runs independently of the source directory. Use the Node version in `.node-version` and install locked dependencies:

```sh
cd sources/chang-yo/mail
npm ci
npm run check
npm run build
npm run package
npm run verify:package
```

`check` runs TypeScript, import-boundary checks, Oxlint, Oxfmt, and backend tests. The tests create synthetic accounts and TLS IMAP / SMTP servers on loopback. `tests/localhost-key.pem` is an intentionally public test-only key, paired with the localhost certificate; it must never be used for a real service. Only the test child process trusts that certificate. Production certificate verification stays enabled. HTML tests parse documents in Node without running a browser.

The existing two local `jsx-a11y/prefer-tag-over-role` exceptions preserve the rich-text `contentEditable` textbox and the keyboard-adjustable separator. Their rationale is documented at the call sites; all other lint rules remain active.

`build` generates the client assets and bundled Node implementation. `package` generates the icon and dependency notices and writes `packages/mail` inside the source project. `verify:package` starts that built entry and exercises assets, HTTP, MCP, and IMAP/SMTP against local test servers. No test uses real credentials or sends real email.

For a community update, increase both source manifest versions and the lockfile version, regenerate `packages/mail`, and replace `plugins/chang-yo/mail` with that output, including hidden files. Run `npm run check` at the community repository root too. Keep the generated package and source together in the same commit. Do not edit generated bundles by hand or commit dependency directories, local output, caches, or credentials.

The source's `.github/workflows` files preserve the development repository's CI/CD configuration; nested workflows do not run in this community repository. Community CI is defined by the repository's root `.github/workflows/ci.yml` and checks plugin contracts and validator tests. The linked upstream Check and Release runs cover the original runtime. For functional changes, run the source checks above and complete the real-mail [acceptance checklist](acceptance.md) before submitting.

UI files are maintained as independent copies of Dela. Compare upstream changes component by component, retaining this app's HTTP integration, account isolation, send receipts, and HTML sanitization. Update ImapFlow and Nodemailer through their public APIs rather than duplicating mail protocols.
