# Open the office on your phone

`deir share` opens your local office on your phone: scan a QR code and approve your agents' work from the
couch. No Deir server is needed. Sharing is off until you start it, and it stops when you do.

## Start sharing

In a terminal on your computer (not in an agent session):

```sh
deir share
```

The office then also listens on this computer's address on your network, over HTTPS only, on port 4419
(`--port <n>` for another). The terminal prints a QR code. Open the camera on your phone, scan it, and
open the link. The phone is now paired and opens the dashboard.

The same QR code is on the dashboard's **/share** page (for example `http://deir.localhost:4417/share`):
**Show a pairing code** makes a fresh one. Each code works once, within 5 minutes. In the terminal, press
Enter for a new one.

Stop sharing with Ctrl+C, with `deir share stop` from another terminal, or with **Stop sharing** on the
/share page. The office is then back on `127.0.0.1` only.

| Command | What it does |
| --- | --- |
| `deir share [--port 4419] [--address <ip>] [--no-tailscale]` | Share until you stop it. `--address` picks one address when the computer has several. |
| `deir share stop` | Stop sharing. |
| `deir share list [--json]` | Whether you are sharing, and the paired phones. |
| `deir share revoke <id>` | Unpair a phone at once. |

## The certificate warning

The phone talks to your computer over HTTPS with a certificate Deir makes on your computer. Your phone
does not know it, so the first visit shows a warning. You can tap through it on a network you trust, or
install the Deir share certificate authority on the phone once and never see the warning again. Its file
is `~/.deir/share/tls/ca.crt` (the terminal prints the path); send it to the phone and install it:

- iPhone: open the file, install the profile in Settings, then turn it on in Settings, General, About,
  Certificate Trust Settings.
- Android: Settings, Security, Encryption and credentials, Install a certificate, CA certificate.

This certificate authority can only vouch for private network addresses (`10.x`, `172.16-31.x`,
`192.168.x`, `100.64-127.x`), never for a website.

## What a phone can do

A paired phone sees the dashboard: organizations, projects, the office, approvals, communications,
budgets and skills, live. It can approve or reject what waits on you. Everything else stays on the
computer: adding projects, changing staff, flows, budgets or skills, cleaning up sessions, linking to a
server, and managing sharing and phones. Those buttons answer "not available from a phone".

## Paired phones

`deir share list` and the /share page show each phone: its name, when it paired, when and from where it
was last seen. A phone stays paired when you stop sharing, and works again the next time you share. It
is unpaired when you revoke it, or after 30 days without use. When a phone pairs, the terminal says so:
if it was not yours, revoke it.

## Safety

- Only you start sharing. Agents cannot: `deir share` refuses agent sessions, and the guard blocks it.
- The office's own link (with its token) never leaves your computer; a phone has a token of its own, kept
  in a cookie the page cannot read, and stored on your computer as a hash only.
- The pairing code is in the part of the link after `#`, which the browser never sends over the network.
- Pair on a network you trust (home, not a cafe), or install the certificate authority first: someone
  who controls the Wi-Fi could otherwise catch the code if you tap through the warning.

## From anywhere

Away from your Wi-Fi, the phone cannot reach your computer by itself. If you use
[Tailscale](https://tailscale.com) on both the computer and the phone, `deir share` finds it (it looks for
the Tailscale network address; it runs nothing) and shows a second QR code for that address, which works
wherever both devices are online. `--no-tailscale` leaves it out.
