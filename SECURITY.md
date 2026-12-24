# Security

flare0 runs on your own computer, drives your Cloudflare and GitHub accounts, and runs Claude Code in your project folders. A flaw in it can therefore expose real accounts and a real machine, and reports are taken seriously.

## Reporting a vulnerability

Please report privately, not in a public issue. Use GitHub's **Report a vulnerability** button under the repository's Security tab. Include what you found, how to reproduce it, and what an attacker could do with it.

You should get a first reply within a week. Please give a reasonable time for a fix before publishing details.

## What is in scope

- Getting past the password, the host check or the cross-site request check
- Reading stored tokens, or getting them sent to the browser or into logs or process arguments
- Running commands or reaching files outside a project folder through the web interface when Terminal sessions are off
- Deploying over, or deleting, Cloudflare resources a project did not create

## What is expected behaviour

- Anyone who can sign in can use the connected accounts and, when `FLARE0_TERMINAL=1` is set, run commands on the machine. Access to flare0 is access to your terminal.
- With `FLARE0_NO_PASSWORD=1`, everyone on the network has that access. That setting exists for trusted home networks only.
- Local previews, and their public addresses when `FLARE0_TUNNEL=1` is set, have no password.
- Pasted API tokens are stored unencrypted in the data directory.
