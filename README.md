# flare0

**Type an idea, get a planned, built and deployed app, on your own Cloudflare account, GitHub and Claude plan.**

flare0 is a small web app you run on your own computer and use from your phone or desktop. You describe what you want, Claude plans it with you and builds it, and you watch the app run beside the conversation. When you are ready, one button deploys it as a Cloudflare Worker. You pay Cloudflare, GitHub and Anthropic directly; flare0 adds no markup and has no service of its own.

- **Yours end to end.** Code lives in your private GitHub repositories, apps run on your Cloudflare account, and Claude runs through the Claude Code you already have.
- **Nothing to install.** No npm dependencies and no build step: Node.js and a handful of command-line tools.
- **Phone first, desktop ready.** A one-handed interface on a phone; on a wide screen, projects on the left and a live preview beside the chat, at phone, tablet or full width.

> flare0 is an independent open source project. It is not affiliated with or endorsed by Cloudflare, Anthropic or GitHub.

## Quick start

You need [Node.js](https://nodejs.org) 24 or newer, `git`, and [Claude Code](https://claude.com/claude-code) installed and signed in.

```sh
git clone https://github.com/dazoulay/flare0.git
cd flare0
npm run doctor                # checks this machine and says how to fix anything missing
npm start                     # then open http://localhost:8788
```

There is no `npm install`. To try the interface without touching any account, run `npm run demo`, which simulates Cloudflare, GitHub and Claude.

That is enough to create a project, plan it, build it and see it running locally. Saving to GitHub and deploying to Cloudflare are optional and can be connected later.

## Connect your accounts

Open **Settings** in flare0. Each connection is optional and can be added at any time; projects that were waiting are saved, and deployed if they are live, as soon as the account they need is connected.

| Account | Easiest way | Alternative |
| --- | --- | --- |
| **Claude** | Your Claude subscription, through the `claude` command already signed in | An Anthropic API key |
| **GitHub** | The [GitHub CLI](https://cli.github.com), signed in with `gh auth login` | A personal access token that can create private repositories and push to them |
| **Cloudflare** | Wrangler, signed in with `npx wrangler login` | An API token from the "Edit Cloudflare Workers" template, plus **D1: Edit** and **Account Analytics: Read** (for custom domains, add a Zone policy for those domains with **Workers Routes: Edit**) |

With the "easiest way" options nothing secret is stored: flare0 asks the tool for its sign-in each time it is needed.

## Use it from your phone

By default flare0 only listens on the computer it runs on. There are two ways to reach it from another device.

**Anywhere, through a tunnel.** Needs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and a password:

```sh
FLARE0_PASSWORD='something long' FLARE0_TUNNEL=1 npm start
```

flare0 prints a `https://….trycloudflare.com` address with a real certificate. Each local preview gets a public address of its own the same way, so the app you are building opens on the same phone. The addresses change every time you start, and preview addresses have no password, only an unguessable name.

**On your own network.**

```sh
HOST=0.0.0.0 FLARE0_PASSWORD='something long' npm start
```

Then open `http://<this computer's address>:8788` on the phone. Local previews listen on the same network and have no password.

## How it works

1. **New project.** Type an idea. Leave the name blank and Claude names it in one to three hyphenated words; a taken name gets `-2`, `-3` and so on. The project is created on this machine at once, as a page with an API behind it, and a local preview starts (`wrangler dev`, ports from 8800).
2. **Planning.** With an idea, Claude interviews you in rounds of short questions, each with a recommended answer, and keeps a glossary (`CONTEXT.md`) and decision records (`docs/adr/`) as you go. It uses Matt Pocock's `grill-with-docs` skills when they are installed and a built-in summary of them otherwise. Press **Build it** whenever you like.
3. **Building.** Claude Code runs headless in the project folder with file tools and the ability to read web pages you point it at, so it cannot run commands. You watch each step as it happens: what Claude says and which files it reads and edits. You can attach files to a prompt (pictures, PDFs, documents, short videos) with the + button, by dropping them on the page or by pasting, and discuss them with Claude. Claude cannot watch a video, so it is sent with a few still frames taken from it. If the running app reports an error, a banner offers to hand it to Claude to fix. Each project can use its own model. **Chats** starts a fresh conversation when a long one has drifted, and lets you return to any earlier one, which Claude resumes with its memory of it.
4. **Saving.** Every change is committed automatically, and pushed to a private GitHub repository once GitHub is connected. Under each reply, **View changes** shows what it changed and **Rewind to here** puts the code back to that point, as a new change on top so nothing is lost. The **Code** tab lists the files to read.
5. **Hosting.** A project starts in **dev mode**: built and previewed on this machine, with nothing deployed. **Go live** deploys it as a Worker, and from then on every change is deployed. The Hosting tab always says where the app is, *Local only*, *Live*, or *Live with changes pending* when the code has moved on since the last deploy, and where the code is kept. There you can also give the live app an address on a domain of your own that is on your Cloudflare account; Wrangler sets up the DNS record and certificate.
6. **Architecture.** A diagram and inventory read from the code itself: the Worker, its pages, API routes, storage and tables.
7. **Security.** A set of automatic checks of the code. They are pattern matches, not an audit.
8. **Costs.** For a deployed app, the last 30 days of requests, errors and CPU time, with an estimate at Workers paid rates.
9. **Terminal.** Build has two modes, Chat (the default) and Terminal. Terminal opens the full interactive Claude Code interface on the project's own conversation, running in `tmux` and drawn at your screen's width. When the session ends, what was said in it joins the Chat thread and its changes are saved. It also shows the command to continue the same conversation from a terminal on the computer. Needs `tmux`.
10. **Delete** removes every Cloudflare resource the project created and the local copy. The GitHub repository is kept.

flare0 never deploys over a Worker it did not create: if the name is taken in your account, the deploy is refused.

## Configuration

Everything is set with environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8788` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on. Anything else requires a password |
| `FLARE0_PASSWORD` | none | Password for the web interface |
| `FLARE0_TUNNEL_NAME` | none | Run a named Cloudflare tunnel you created with `cloudflared tunnel create`, to use your own domain instead of a random address. Needs a password, like `FLARE0_TUNNEL` |
| `FLARE0_DOMAINS` | every domain on the account | Comma-separated domains to offer for app addresses, the first one suggested, such as `apps.example,example.com` |
| `FLARE0_USER` | none | A username to ask for along with the password |
| `FLARE0_NO_PASSWORD` | off | Set to `1` to listen on a network with no password. Anyone on that network can then use flare0 |
| `FLARE0_TUNNEL` | off | Set to `1` to open a Cloudflare quick tunnel with a public HTTPS address. Requires a password, unless `FLARE0_NO_PASSWORD=1` is also set, which lets in anyone who has the link |
| `FLARE0_TERMINAL` | off | Set to `1` to allow Terminal sessions from other devices (always allowed on this machine) |
| `FLARE0_TOOLS` | none | Extra Claude Code tools the chat may use, comma-separated, such as `mcp__chrome-devtools` to let it open pages in a browser you have set up in Claude Code. Anyone who can sign in to flare0 can then use them |
| `FLARE0_REPO_PREFIX` | `flare0-` | Put in front of each project's name to form its GitHub repository name. Set it empty for no prefix |
| `FLARE0_DATA_DIR` | `~/.flare0` | Database and project working copies |

## Security

flare0 drives real accounts and writes code on your computer, so treat access to it like access to your terminal.

- It listens only on `127.0.0.1` unless you say otherwise, and refuses to listen on a network without a password unless you set `FLARE0_NO_PASSWORD=1`.
- Sign-in uses an HttpOnly, SameSite cookie; ten wrong passwords lock sign-in for fifteen minutes; requests from other sites are refused.
- A Terminal session is a real Claude Code that can run commands with whatever permissions your Claude Code settings give it. It is off for other devices unless you set `FLARE0_TERMINAL=1`.
- Pasted API tokens are stored unencrypted in the SQLite database in the data directory and are never sent back to the browser. Signing in with Wrangler and the GitHub CLI stores none.
- Put flare0 behind a real certificate (the tunnel, or a reverse proxy) before using it outside a network you trust.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Using a Claude subscription

flare0 has no AI client of its own and never sees your Claude login. Each prompt runs the Claude Code command already signed in on your machine (`claude -p`, resuming the project's conversation), exactly as you could from a terminal. That makes it a remote control for your own tool on your own computer. A service that runs Claude for other people needs API keys instead.

## Development

```sh
npm test        # node:test suites, run against simulated services
npm run demo    # the interface with everything simulated
```

```
bin/flare0.js        Starts the server: reads the environment, optional tunnel, shutdown
src/server.js          HTTP API, sign-in and static files
src/projects.js        The project lifecycle: create, plan, build, save, deploy, delete
src/claude.js          Runs Claude Code headless; the planning and building instructions
src/settings.js        Connections to Cloudflare, GitHub and Claude
src/doctor.js          The setup check behind `flare0 doctor`
src/cloudflare.js      Cloudflare REST and analytics calls
src/costs.js           Cost estimate from usage
src/github.js, git.js  Repository creation and local git
src/preview.js         Local previews with wrangler dev, and their public addresses
src/terminal.js        Terminal sessions: interactive Claude Code inside tmux
src/transcript.js      Reads Claude Code's record of a conversation back into the Chat thread
src/inspect.js         Architecture inventory and security checks
src/templates.js       The files a new project starts with
src/db.js              SQLite storage and its numbered migrations
src/demo.js            Simulated Cloudflare, GitHub, Wrangler and Claude, for the demo and tests
public/                The interface: index.html, style.css and ES modules under js/
test/                  Tests
macos/                 The Mac app: a window and a menu bar icon around the same server, in Swift
site/                  flare0.app, the page the Mac app is downloaded from
```

### The Mac app

flare0 is also a Mac app for people who do not use a terminal: this same server with a Node of its own and every tool it drives inside the app, in its own window. On first opening it downloads Claude Code and walks through signing in to Claude, GitHub and Cloudflare. It can be reached from a phone by scanning a code, keeps pasted keys in the Keychain, and updates itself. It has not been released yet. To build it on an Apple silicon Mac with Apple's command-line tools (`xcode-select --install`; Xcode is not needed):

```sh
macos/build.sh                  # makes macos/build/flare0.app, signed for this Mac only
open macos/build/flare0.app
```

How it is put together, and how a release is made, is in [macos/README.md](macos/README.md). The words used for its parts are in [CONTEXT.md](CONTEXT.md) and the decisions behind it in [docs/adr](docs/adr). The page it is downloaded from is the Worker in [`site/`](site).

Everything outside flare0 is reached through three injected functions (`fetch`, `exec`, `launch`), which is how the demo and the tests replace it. See [CONTRIBUTING.md](CONTRIBUTING.md) before sending a change.

## License

[MIT](LICENSE)
