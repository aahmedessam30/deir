# Deir on your phone

The dashboard installs as an app on a phone or a computer, can notify you when something waits on you, and
shows which of your linked laptops are online. Everything here is in **Settings**.

## What needs what

| | Local mode (`deir office`) | Server mode behind HTTPS |
| --- | --- | --- |
| Install as an app | On this computer, and on phones paired with `deir share` | On any phone or computer |
| Notifications | Push to each paired phone you turn on; from an open Deir tab on this computer | Push to each phone or browser you turn on, with the app closed |
| Laptops online | Not shown | A dot per linked laptop, and one in the top bar for yours |

In local mode the office listens on this computer only, until you share it with your phone: see
[Open the office on your phone](share.md). Browsers only install apps and take push notifications on HTTPS
sites (or `localhost`), and only when they trust the site's certificate.

## Install the app

Open your Deir server's address on the phone and sign in, then:

- **Android (Chrome):** Settings, Phone app, **Install Deir**. Or open Chrome's menu and choose **Install app**
  (or **Add to Home screen**).
- **iPhone and iPad (Safari):** tap **Share**, then **Add to Home Screen**. Open Deir from the Home Screen
  from then on.
- **Computer (Chrome or Edge):** the install button in the address bar, or **Install Deir** in Settings.

The app keeps only the dashboard itself (its page, scripts, styles and icons) on the device, so it opens
quickly. It never keeps your data: every project, approval and message is read from the server each time.

## Notifications

Deir notifies you about two things:

- **Waits on you:** a new approval request, or work an agent handed to a person.
- **Blocked:** an agent reported that it is blocked, or a handoff failed.

A notification names the project and the feature, never the text of the request. Tapping it opens the
Approvals page or the project.

**Server mode.** In Settings, Notifications, turn on **Notify this device**, allow notifications when the
browser asks, then **Send a test notification**. Turn it on once on each phone or browser that should
notify you. You get the approvals you may decide, and the rest for the projects you can see.

On iPhone and iPad, push works only for Deir opened from the Home Screen (iOS 16.4 or newer): install it
first, open it from there, then turn notifications on.

The server makes its push keys the first time it starts in server mode and keeps them in its own database
in `DEIR_HOME`. To post a notification it contacts only the browser push services (Google, Mozilla, Apple
and Microsoft), and the content is encrypted for your device.

**Local mode, on a phone.** Pair the phone with `deir share --keep` (see
[Notifications on your phone](share.md#notifications-on-your-phone)), add Deir to its Home Screen, open it
from there, then in Settings, Notifications, turn on **Notify this device**. The office on your computer
makes its own push keys the first time a phone asks, keeps them in `DEIR_HOME`, and sends to the phone's
push service while the computer is on and online, wherever the phone is. Settings on the computer lists the
paired phones, whether each has notifications on, and **Send a test notification** for each.

**Local mode, on this computer.** Turn on **Notify me from this tab**. Notifications then show while a Deir
tab is open in that browser and you are looking at another tab or window. Closing the last Deir tab stops
them.

## Laptops online

On a Deir server, Settings lists each linked laptop with a dot: filled green when the server heard from it
in the last two minutes, an empty ring when not. The top bar shows the same for your own laptops. A laptop is
heard from when it talks to the server with its device token; while its Deir service runs, a linked laptop
sends a heartbeat (its token, nothing else) once a minute. Link a laptop under Settings, Devices.
