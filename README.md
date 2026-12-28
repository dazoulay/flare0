<p align="center">
  <img src="site/public/icon.svg" width="112" height="112" alt="The flare0 icon">
</p>

<h1 align="center">flare0</h1>

<p align="center">
  <strong>Type an idea, get a planned, built and deployed app,<br>on your own Cloudflare account, GitHub and Claude plan.</strong>
</p>

<p align="center">
  <a href="https://flare0.app/download"><strong>Download for Mac</strong></a>
  &nbsp;·&nbsp;
  <a href="https://flare0.app">Website</a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build from source</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-14%2B-111111?logo=apple&logoColor=white" alt="macOS 14 or later">
  <img src="https://img.shields.io/badge/Apple%20silicon-only-555555" alt="Apple silicon only">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/build-dark.webp">
    <img src="docs/screens/build.webp" width="860" alt="The flare0 window: a chat with Claude on the left, and the recipe app it built running in the preview on the right">
  </picture>
</p>

flare0 is a Mac app for making web apps by talking. You describe what you want, Claude plans it with you and builds it, and you watch the app run beside the conversation. When you are ready, one button puts it on the internet as a Cloudflare Worker. You never open a terminal.

- **Yours end to end.** Code lives in your private GitHub repositories, apps run on your Cloudflare account, and Claude runs on your own Claude plan. flare0 itself is free. Anything those services charge for (your Claude plan or extra usage, and Cloudflare products your apps use beyond its free allowances) you pay to them directly; flare0 adds no markup, takes no cut and has no service of its own.
- **Nothing else to install.** Everything flare0 needs is inside the app, apart from Claude Code, which the app fetches from Anthropic the first time it opens.
- **Carry on from your phone.** Flip one switch, scan a code, and keep building from anywhere while the work runs on your Mac.

> flare0 is an independent open source project. It is not affiliated with or endorsed by Cloudflare, Anthropic or GitHub.

## Install

1. [Download flare0](https://flare0.app/download). Every version is also on the [releases page](https://github.com/dazoulay/flare0/releases).
2. Open the downloaded file and drag flare0 into Applications.
3. Open flare0 and follow the welcome.

flare0 needs a Mac with Apple silicon and macOS 14 or later. The download is about 190 MB. After that it keeps itself up to date.

## What you need

flare0 works through three accounts of your own. The welcome takes you through each one, a single step per screen, and ticks it off by itself when it is done.

| Account | What it is for |
| --- | --- |
| **Claude** | Planning and building. A Claude plan, or an Anthropic API key if you prefer |
| **GitHub** | Keeping each app's code, in a private repository |
| **Cloudflare** | Running your apps on the internet |

A domain of your own is optional. One welcome step shows how to buy one on Cloudflare or connect one you already own, and you can skip it. The next offers to set up using flare0 from your phone, which you can also leave for later in Settings. The last step asks where to keep your projects (a `flare0` folder on your Desktop unless you pick another), and whether flare0 should open when your Mac starts and keep it awake while it is plugged in. Both are on unless you untick them, and all three can be changed later in Settings.

Sign-ins end by themselves now and then. When one has lapsed, flare0 says so at the top of every screen, with a button that signs you in again the same way the welcome did.

To see flare0 before signing in to anything, press **Look around first** on the first screen. It opens a pretend flare0 where nothing is real and nothing you make is kept.

## Features

- **Plan.** Claude interviews you in rounds of short questions. Each shows as a card you answer with a tap, the recommended answer first, or in your own words. Claude writes down what you agree. While questions wait, the chat rests at the top of them and the message box steps aside; **Open prompt** under them brings it back, and **Build it** is there too, whenever you like.
- **Build.** Watch each step as it happens: what Claude says and which files it reads and changes. The name of the chat above it opens your other chats, to start a new one or return to an earlier one. Attach pictures, PDFs, documents and short videos to talk about. Type `@` to point Claude at a file of the project, and `%` to bring in another of your projects. Return sends; Command and Return starts a new line. On a phone, Return starts a new line and the Send button sends. Under the message box you always see the model at work, how hard it is set to think, and how full the chat is; tap it to change the first two. New projects start on Opus at medium effort, unless you choose otherwise under **New projects** in Settings. Drag the top edge of the message box to make it taller or shorter; it stays that way.
- **Preview.** The app runs on your Mac beside the chat, at phone, tablet or full width. If it reports an error, one button hands it to Claude to fix. An app that forbids other sites from showing it in a frame, as one with a sign-in often does, still shows in its preview and can be signed in to there; the live app keeps that protection, so flare0 says to open it in a tab of its own.
- **Save and rewind.** Every change is saved and pushed to GitHub. Under each reply you can see what changed, or put the code back to that point. **Code** opens on the list of versions, and shows any file of the project: a Markdown file as the page it describes, a picture as a picture.
- **Go live.** One button deploys the app. From then on every change is deployed, and you can give it an address on your own domain.
- **Cloudflare services, set up for you.** When the app needs a database, a key-value store, file storage or AI models, Claude adds it and flare0 creates it on your Cloudflare account when the app goes live. Nothing is asked of you, and nothing happens out of sight: each one is said in the chat with a Cloudflare mark as it is added and as it is created, and **Code → Architecture** lists everything the app uses there and where it stands. A database or store of the app's name that is already on your account is used as it is, with what is stored in it, and is never deleted with the project. File storage needs R2 switched on for your account once; flare0 says so if it is not.
- **A folder that goes missing is put back.** If a project's folder is moved, deleted or loses its saved versions, flare0 says so in plain words instead of failing, and runs nothing in the meantime. One tap brings the code back from GitHub, points flare0 at where you moved the folder, or starts again from the starter project with the conversation kept. Files found in the folder are never overwritten.
- **Phone access.** A switch under **Remote access** in Settings shows a code to scan. Choose between a temporary address and a permanent one on your own domain. When flare0 on the Mac is updated, a page left open on the phone loads itself again as the new one, or says so with a **Refresh** button if you were in the middle of typing; **Refresh flare0** in Settings does the same whenever you like.
- **Move projects.** Export your projects to one file and import them in flare0 on another Mac, with their conversations. See [Move projects to another Mac](#move-projects-to-another-mac).
- **Good engineering, built in.** flare0 carries [Matt Pocock's skills](https://github.com/mattpocock/skills) and sets every new project up for them, with nothing to answer. Claude keeps a glossary and a record of the decisions that matter, shapes the code into modules that are easy to change, and follows a method when something is broken. **Ways to work**, under the message box, lists the ones you start yourself, each explained in plain words: a grilling about an idea, Wayfinder for something too big for one chat, a rough version to try first, research, writing the plan down, breaking it into steps, finding a bug, a review of the architecture, questions for someone else, and having the last answer said again more simply.
- **Architecture, security and costs.** A diagram read from the code, a review by Claude of what would make the app easier to change (it asks before changing anything), a set of automatic checks, and the last 30 days of use with an estimate of what it costs.
- **A good Mac citizen.** Lives in the menu bar when its window is closed, shows a notification when Claude has a question or has finished (switch it on under **Notifications** in Settings), opens when your Mac starts, keeps your projects in a folder you choose, keeps pasted keys in the Keychain, and updates itself.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/plan-dark.webp">
    <img src="docs/screens/plan.webp" width="300" alt="Planning an app at phone width: Claude asks a question as a card to answer with a tap">
  </picture>
  &nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/phone-dark.webp">
    <img src="docs/screens/phone.webp" width="300" alt="The phone access card: a code to scan, and a choice between a temporary and a permanent address">
  </picture>
</p>

## Use it from your phone

Open **Settings**, choose **Remote access** and switch on **Phone access**. Point your phone's camera at the code and tap the link it shows. A code lets one phone in and stops working after ten minutes; after that the phone stays signed in, and there is a password for typing the address by hand.

Under **Address** on the same card you choose between two kinds. A **temporary address** needs no setup and changes each time flare0 starts. A **permanent address** is a name on a domain in your Cloudflare account, like `flare0.yourname.com`, and never changes. A permanent address made a moment ago can take a few minutes to reach every phone: if yours says the site cannot be reached, wait a little and try again. On a permanent address, your phone also offers to put flare0 on its Home Screen and shows the steps, so it opens like any app. There, **Settings** on the phone also says when there is a newer flare0, with its number and the one your Mac has, and can install it: the Mac app closes, opens again as the new version, and the phone carries on at the same address.

Your Mac does the work, so it has to be on. While the Mac is plugged in, flare0 keeps it awake, unless you switch that off in Settings. Closing the lid still puts it to sleep.


## Move projects to another Mac

Settings is in five tabs: **General**, **Accounts**, **Remote access**, **Notifications** and **Projects**. Under **Projects**, **Export projects…** writes one file holding, for each project you tick, its conversations, what Claude remembers of it and the files attached in its chats. The file holds no password, token or key. It does hold what was said, so give it only to the person it is for.

On the other Mac, **Import projects…** opens that file and asks whose repositories on GitHub the code is in: you, or an organisation you belong to. The code itself is not in the file. It is fetched from a repository of the same name, so copy or transfer the repositories on GitHub first. Import a file only from someone you trust, since Claude carries on from the conversations in it.

An imported project is **not live here** until you say so. Nothing is deployed and nothing is pushed by importing. Open the project, look under **Hosting**, and flare0 lists what has to be in place on your Cloudflare account first: a key-value store or database the app expects, by the id it has on your account, and an address on a domain that is yours. Then press **Go live here**.

## How it works

1. **New project.** Type an idea. Leave the name blank and Claude names it; the project is created on your Mac at once, as a page with an API behind it, and its preview starts.
2. **Planning.** Claude asks, you answer, and the plan is written into the project as you go.
3. **Building.** Claude Code works in the project's folder with tools for reading and changing files and for reading web pages you point it at. It cannot run commands.
4. **Saving.** Every change is committed, and pushed to a private GitHub repository.
5. **Hosting.** A project starts on your Mac only, with nothing deployed. **Go live** deploys it as a Worker. The Hosting tab always says where the app is: *Local only*, *Live*, or *Live with changes pending*.
6. **Delete** removes every Cloudflare resource the project created and the copy on your Mac. The GitHub repository is kept.

flare0 never deploys over a Worker it did not create: if the name is taken in your account, the deploy is refused.

## Privacy and security

- flare0 has no server of its own and collects nothing. It talks to Claude, GitHub and Cloudflare from your Mac, as you. The one thing it asks flare0.app is whether there is a newer version.
- The app listens only on your own Mac until you switch phone access on. Phone access goes through a Cloudflare tunnel with a real certificate, and asks for a scanned code or the password.
- Signing in through the welcome stores no secrets in flare0. Keys you paste, and the phone access password, go in the macOS Keychain.
- Anyone you let in through phone access can use your connected accounts, so share the code and the password with nobody you would not hand your Mac to.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Uninstall

Quit flare0 and drag it from Applications to the Trash. To remove what it kept as well:

- Your projects: the folder shown in Settings, which is `flare0` on your Desktop unless you picked another
- Its settings: `~/Library/Application Support/flare0`
- Its log: `~/Library/Logs/flare0`
- Saved keys: the items whose names start with `flare0` in Keychain Access
- What macOS keeps for the window: the `app.flare0` entries in `~/Library/Caches`, `~/Library/WebKit`, `~/Library/HTTPStorages` and `~/Library/Preferences`

Your apps on Cloudflare and your code on GitHub are not touched. Claude Code, which the app fetched from Anthropic, is a separate program and stays on your Mac.

## Run it from the command line

Underneath the Mac app is a small server with no dependencies, which runs on any computer with [Node.js](https://nodejs.org) 24 or newer, `git`, and [Claude Code](https://claude.com/claude-code) installed and signed in.

```sh
git clone https://github.com/dazoulay/flare0.git
cd flare0
npm run doctor   # checks this machine
npm start        # then open http://localhost:8788
```

There is no `npm install`. To try the interface without touching any account, run `npm run demo`, which imitates Cloudflare, GitHub and Claude. Connecting accounts, reaching it from a phone, the Terminal mode and every setting are in [docs/command-line.md](docs/command-line.md).

## Build from source

On a Mac with Apple silicon and Apple's command-line tools (`xcode-select --install`; Xcode is not needed):

```sh
macos/build.sh               # makes macos/build/flare0.app
open macos/build/flare0.app
```

The app is signed for your Mac only and does not update itself. How it is put together, and how a release is made, is in [macos/README.md](macos/README.md).

## Contributing

Changes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) first.

```sh
npm test                      # every test, against imitated services
npm run demo                  # the interface with everything imitated
FLARE0_SHELL=1 npm run demo   # the same, as the Mac app shows it
```

| Folder | What is in it |
| --- | --- |
| `bin/`, `src/` | The server: projects, Claude, GitHub, Cloudflare, previews |
| `public/` | The interface: plain HTML, CSS and ES modules |
| `macos/` | The Mac app: a window and a menu bar icon around the server, in Swift |
| `site/` | [flare0.app](https://flare0.app), the page the Mac app is downloaded from |
| `test/` | Tests |

Everything outside flare0 is reached through three injected functions (`fetch`, `exec`, `launch`), which is how the demo and the tests replace it.

## Acknowledgements

The Mac app ships with [Node.js](https://nodejs.org), [git](https://git-scm.com), the [GitHub CLI](https://cli.github.com), [cloudflared](https://github.com/cloudflare/cloudflared), [Wrangler](https://github.com/cloudflare/workers-sdk) and [Sparkle](https://sparkle-project.org), each unchanged and under its own license; see [macos/NOTICES.md](macos/NOTICES.md). Planning follows the approach of Matt Pocock's `grill-with-docs` skills. The engineering skills Claude works by are [Matt Pocock's](https://github.com/mattpocock/skills), used under the MIT license.

## License and terms

The code is under the [MIT License](LICENSE). Using the app is subject to the [terms of use](TERMS.md), which the welcome asks you to agree to: what you make with flare0 is yours and your responsibility, it must not be used to harm or deceive people, any charges from Anthropic, Cloudflare or GitHub are yours to pay, and it comes with no warranty.
