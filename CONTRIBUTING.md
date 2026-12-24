# Contributing to flare0

Thanks for helping. flare0 is deliberately small, and changes that keep it that way are the easiest to accept.

## Getting set up

```sh
git clone https://github.com/dazoulay/flare0.git
cd flare0
npm test        # everything runs against simulated services; no accounts needed
npm run demo    # the interface with Cloudflare, GitHub and Claude simulated
```

You need Node.js 24 or newer and `git`. There are no dependencies to install.

## Ground rules

- **No dependencies and no build step.** The server uses Node's standard library; the interface is plain ES modules. A change that needs a package should say why nothing built in will do.
- **Reach the outside world through the injected functions.** Network calls go through `fetch`, commands through `exec`, long-running processes through `launch`. That is what lets `src/demo.js` stand in for Cloudflare, GitHub, Wrangler and Claude. New outside calls need a matching fake there.
- **Test behaviour, not internals.** Add or update a test in `test/` for anything a user could notice. `npm test` must pass.
- **Change the database with a migration.** Append a function to `MIGRATIONS` in `src/db.js`; never edit one that has shipped.
- **Keep secrets out of the browser and out of process arguments.** Follow the existing patterns in `src/settings.js`, `src/git.js` and `src/terminal.js`.
- **Write for the person using it.** Interface text is plain language, with no jargon where a simple word will do.

## Sending a change

1. Open an issue first for anything larger than a fix, so the approach can be agreed before you build it.
2. Keep each pull request to one change, with a description of what it does and how you checked it.
3. Update the README when behaviour or configuration changes.

flare0 is under the [Elastic License 2.0](LICENSE). By sending a change you agree that it is released under that license.

## Reporting security problems

Please do not open a public issue. See [SECURITY.md](SECURITY.md).
