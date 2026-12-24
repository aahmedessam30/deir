# Open the office on your phone

`deir share` opens your local office on your phone: scan a QR code and approve your agents' work from the
couch. No Deir server is needed. Sharing is off until you start it, and it stops when you do.

## Start sharing

The easy way is [Tailscale](https://tailscale.com/download): a private network for your own devices. It
works at home and away, the phone shows no certificate warning, and notifications work on iPhone too.

1. Install Tailscale on this computer and on the phone, and sign in with the same account on both.
2. In a terminal on your computer (not in an agent session), run:

```sh
deir share
```

The first time, Deir asks once whether it may run `tailscale cert` for a proper certificate. The terminal
then shows one QR code. Open the camera on your phone, scan it, and open the link. The phone is now paired
and opens the dashboard. On iPhone, add it to the Home Screen and open it from there.

![deir share in a terminal: one QR code, Tailscale, recommended](assets/share-terminal.png)

If Tailscale is not installed or not connected, `deir share` shares nothing and says what to do.

**Home Wi-Fi only.** `deir share --lan` shares on this computer's address on your home network instead.
The page opens after a certificate warning, but iPhone notifications need the Deir certificate installed
and trusted on the phone first (see below). On Windows, the network must be set to Private for the phone
to reach the computer.

Deir listens over HTTPS only, on port 4419 (`--port <n>` for another).

The same QR code is on the dashboard's **/share** page (for example `http://deir.localhost:4417/share`):
**Show a pairing code** makes a fresh one. Each code works once, within 5 minutes. In the terminal, press
Enter for a new one.

Stop sharing with Ctrl+C, with `deir share stop` from another terminal, or with **Stop sharing** on the
/share page. The office is then back on `127.0.0.1` only.

| Command | What it does |
| --- | --- |
| `deir share [--lan] [--port 4419] [--address <ip>]` | Share until you stop it: over Tailscale, or the home network with `--lan`. `--address` picks one address when the computer has several. |
| `deir share --keep [--port 4419] [--no-tailscale]` | The office shares by itself whenever it runs, until `deir share stop`. Prints a pairing code. |
| `deir share stop` | Stop sharing (and stop keeping it on). |
| `deir share list [--json]` | Whether you are sharing, and the paired phones. |
| `deir share revoke <id>` | Unpair a phone at once. |
| `deir share tailscale [status\|reset]` | Whether Deir may run your Tailscale for a certificate; `reset` makes the next `deir share` ask again. |

## Keep sharing

`deir share` shares while it runs in a terminal. With `deir share --keep`, the running office (`deir
office`, or the background service) shares by itself every time it starts, on the same port, until
`deir share stop` or **Stop sharing** on the /share page. Pair a phone once; it then keeps working, and a
tapped notification opens Deir, without running `deir share` again. A `deir share` in a terminal goes
first while it runs.

The phone reaches the office at this computer's address on your network. If that address changes (a new
Wi-Fi, or the router hands out another one), the office moves to the new address within half a minute,
and the /share page and Settings say so. Notifications still arrive, but a phone that added Deir to its Home
Screen from the old address opens the old one: remove Deir from the Home Screen and scan a new code. To
avoid this, reserve the computer's address in your router (often called a DHCP reservation, under the
router's LAN or DHCP settings), or use the Tailscale code, whose name never changes.

## Notifications on your phone

The phone must trust the address it adds Deir from: a phone that showed the certificate warning and was
tapped through cannot turn notifications on. Two ways in:

- **Tailscale (recommended, and the way for iPhone).** Install Tailscale on the computer and the phone, turn
  on HTTPS certificates for your tailnet in the Tailscale admin console, and let Deir run `tailscale cert`
  when `deir share --keep` asks (see [A proper certificate on Tailscale](#a-proper-certificate-on-tailscale)).
  No certificate to install on the phone, the address never changes, and a tapped notification opens Deir
  at home and away.
- **Home Wi-Fi (`--lan`).** Works only at home, and only after the Deir share certificate authority is installed and
  trusted on the phone (see [The certificate warning](#the-certificate-warning)). Reserve the computer's
  address in your router so it stays the same.

Then:

1. On the computer: `deir share --keep`, and scan the code with the phone's camera.
2. Add Deir to the Home Screen: on iPhone, **Share** in Safari, then **Add to Home Screen**; on Android, the
   Chrome menu, then **Install app**.
3. Open Deir from the Home Screen. In Settings, Notifications, turn on **Notify this device** and allow
   notifications.
4. On the computer, Settings, Phones: **Send a test notification**.

A notification names the project and the feature, never the text of the request. A notification that
reaches the phone counts as using it, so a phone that only receives notifications stays paired. A phone that
is revoked, or unpaired after 30 days without use, gets no more notifications.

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
budgets and skills, live. It can also:

- search from the top bar, with "Show all" for a longer list;
- read who is a member of an organization or a project;
- see the runtimes your agents run in (Settings, Runtimes, and Profile, Where your agents run);
- switch the dashboard's language (English or Arabic), which the agents follow too, and the theme,
  which is kept on the phone itself;
- approve or reject what waits on you, and turn notifications on for itself;
- install a project's skills on a branch with a pull request (the owner or an admin; never in place, and
  not in a repo that keeps Deir's files out of git).

Everything else stays on the computer: adding projects, changing staff, flows, budgets, skills or
members, the other settings (the agents' names and signatures, session rules, skill sources), your
profile, cleaning up sessions, linking to a server, and managing sharing and phones. Those buttons
answer "not available from a phone".

## Paired phones

`deir share list` and the /share page show each phone: its name, when it paired, when and from where it
was last seen. A phone stays paired when you stop sharing, and works again the next time you share. It
is unpaired when you revoke it, or after 30 days without use (a notification that reaches it counts as
use). When a phone pairs, the terminal says so: if it was not yours, revoke it.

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

### A proper certificate on Tailscale

Tailscale can issue a real certificate for your computer's tailnet name (`laptop.your-tailnet.ts.net`)
when HTTPS certificates are turned on for your tailnet in the Tailscale admin console. The first time
`deir share` finds the `tailscale` command on your PATH, it asks whether it may run it (`tailscale
status` and `tailscale cert`); the default is no. Your answer is remembered. With yes, the Tailscale QR
code uses that name and certificate, so the phone shows no warning there. If the command is missing or
fails, `deir share` goes on with its own certificate, as before. Deir never downloads or installs
Tailscale.

`deir share tailscale` shows the remembered answer, and `deir share tailscale reset` forgets it so the
next `deir share` asks again. `deir share --no-tailscale` skips Tailscale for that run, without asking.
