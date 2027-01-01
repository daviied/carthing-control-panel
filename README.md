# Car Thing Control Panel

Makes the Spotify Car Thing a USB control panel for your computer. On Ubuntu and Windows it is a complete desktop app and does not need DeskThing.

## Install on Ubuntu (22.04 or later, 64-bit Intel or AMD)
The Car Thing must already have firmware with USB access (ADB). If DeskThing works on it, it is ready.

1. Quit DeskThing and turn off its automatic start.
2. Get the `.deb` file from the release.
3. In the folder of the file, run:
   ```
   sudo apt install ./carthing-control-panel-*.deb
   ```
   This also installs all tools and permissions that the features need.
4. Open **Car Thing Control Panel** from the app menu, and connect the Car Thing.

The app stays in the tray and starts at login. Your buttons from the DeskThing version stay.

### How it uses the Car Thing
The app copies one web page into the memory of the Car Thing and mounts it over the DeskThing page. It does not write to the disk of the Car Thing. **Quit** in the tray, or a restart of the Car Thing, brings DeskThing back.

To remove the app: `sudo apt remove carthing-control-panel`.

## Install on Windows (10 or 11)
1. Quit DeskThing.
2. Run `carthing-control-panel-*-setup.exe` from the release. The file has no paid signature, so Windows can show a warning: click **More info > Run anyway**.
3. Connect the Car Thing. This is not necessary if you use it only from a different computer.

## Show Windows on a Car Thing that is connected to Ubuntu
Both computers must have the same version of this app and be in the same network. The other direction works also.
1. On the **Windows** computer: open **Other computers** and turn on **Allow other computers**. If Windows Firewall asks, allow **Private networks**.
2. On the **Ubuntu** computer (with the Car Thing): open **Other computers** and click **Search**, or type the address that Windows shows. Click **Connect**.
3. Both computers show a code. If the codes are the same, click **Approve** on Windows.

The Car Thing now shows and controls Windows. Design its buttons in the app on Windows. To change back, use the tray menu on Ubuntu: **The Car Thing shows > This computer**.

The connection uses TCP and UDP port 8898 and is always encrypted. If it fails, make sure that the Windows network type is **Private**.

## Install on macOS
The panel runs as an app in DeskThing there.
1. Get the `controlpanel-v*.zip` file. Do not extract it.
2. In DeskThing, open Downloads > Add App > Upload Local File and select the zip file.
3. Click **Initialize App**.
4. Tap the gear on the Car Thing to open the editor on your computer.

## Design the screen on your computer
The editor shows the same screen as the Car Thing. Changes go to the Car Thing immediately.
- Click an empty space to add a button. The first function is **Launch a program**: select a program from the list. The button gets the icon of the program.
- **Flags** starts the program with extra flags, for example `--new-window https://example.com`. Put text with spaces in quotes.
- Drag a button to move it. Set its name, color, icon, or your own image.
- The editor is also at `http://localhost:8899`. If the port is in use, the app uses the next free port.

## Watch a video on the Car Thing

On the music screen, tap **Watch here**. Tap the picture for pause, seek, the speed, and **Other window**. The sound stays on the computer, because the Car Thing has no speaker.

There are two methods. The app selects the best one.

**From a browser tab** (Chrome, Edge, Brave, or Chromium). You can open a different tab, and the video continues on the Car Thing. This needs the extension one time:

1. In the editor, open **Video from a browser tab** and click **Make the extension folder**.
2. In the browser, open `chrome://extensions` and set **Developer mode** to on.
3. Click **Load unpacked** and select the folder **Car Thing browser extension**. Keep this folder. App updates also update it.

The extension asks for access to all sites, because a video can be on each site. It looks for videos only after you tap **Watch here** or **Other window**. If you use automatic projects, it also tells the app which Claude chat or GitHub repository is in the open tab. It sends data only to this app on your computer.

**From a window** (all other programs, and Firefox). The app copies the window and cuts out the part that moves.

- Keep the window open. It can be behind other windows, but not minimized, and the tab with the video must be in front.
- If you scroll the page, tap **Whole window** and then **Only the video** to search again.
- Ubuntu with Wayland asks you to select the window on the computer each time.

**Speed:** tap the **fps** button to select 20, 30, or 60 pictures each second. It shows the real speed and the limit. 60 uses a smaller picture. If the real speed stays low, use a lower limit.

Services with copy protection, such as Netflix, can show a black picture.

## Claude chats

Read a Claude chat on the Car Thing while Claude writes.

1. In the editor, open **Claude chats**, click **Open Claude**, and sign in. If Google refuses the sign-in in that window, use your email address.
2. Open a chat in that window, and select **Add this chat to the Car Thing** in its menu. Or paste the link of a chat. Links to Claude Code sessions (`claude.ai/code/…`) work also.
3. Give a button the action **Car Thing: open a Claude chat**. Select one chat, or the list of chats.

The Car Thing shows only the text that you and Claude wrote. The tasks of Claude show only as one line at the end while it works. Move the text with a finger: at the top, the app loads older text. **Short** shows only the last answer of Claude to each of your messages. This is not a new summary: the app only hides the text between. The picture button shows the web page as it is. The view follows new text until you scroll up. The orange button goes back to the end.

- The Car Thing cannot send messages.
- The app opens the normal web page of Claude, because there is no official interface for these chats. A change to the site can break this function.
- The sign-in stays in the data folder of this app on your computer, as in a web browser. A person who can use the Car Thing can read the chats in the list.

## GitHub builds

1. Add a button and select a preset **GitHub build**: a press shows the progress on the Car Thing, or opens the repository on the computer.
2. Type the repository as `owner/name`, or paste its web address. For one branch only, type `owner/name@branch`.

The button shows **Passed** (green), **Failed** (red), **Running** or **Waiting** (orange). It shows one result for all GitHub Actions workflows of the newest commit. The progress view shows each job, its current step, and the time. It compares the time with the last good build. Hold the button for the second function: the repository page, or the list of builds.

Public repositories work without a token, but GitHub permits only 60 requests each hour, so the status can be some minutes old. For private repositories and a faster status, open **GitHub builds** in the editor and add a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with the permission **Actions: Read-only**. The app keeps it in `github.json` in its data folder, not in the exported configuration.

## Automatic projects

Set the type of a page to **Project page (automatic)**. It shows the Claude chat and the GitHub build of the projects that you work on now, with the newest first. Your own buttons can also use `auto1` (the newest project) to `auto6`: see the presets **Newest project**.

The app finds projects in these places:

- **GitHub:** repositories with a new push. This needs the token from **GitHub builds**.
- **Claude Code on this computer:** the folders of its sessions. The app reads only the folder name from the session files.
- **The browser:** the Claude chat or your own GitHub repository in the open tab. This needs the browser extension.

Claude Code on the web writes the link of its session in each commit. The app reads the newest commit, and connects that chat to the repository. Thus no command in Claude is necessary.

A project goes away after one day without use (or 3 or 7 days). To change this, to keep a project, or to remove one, open **Projects** in the editor. All of this is off until a page or a button uses it.

## Cameras (UniFi Protect)

1. On the UniFi console, make a local user for this app ("Restrict to local access only") with access to Protect: view, and PTZ control.
2. In the editor, open **UniFi Protect cameras**. Type the address of the console, the user name, and the password.
3. Change the type of a page to **Camera page**, or give a button the action **Car Thing: open a camera**.

Tap a camera to make it large. A PTZ camera also shows arrows, zoom, home, and its presets. The camera moves while you hold an arrow or a zoom button. If the camera moves in the wrong direction, use **Reverse** in the editor.

The app shows pictures, not video: some each second for a large camera, and one every few seconds on the camera page. The password is in `protect.json` next to the config, and not in the exported config. The app remembers the certificate of the console, and does not sign in if it changes. Ubiquiti has no official interface for PTZ arrows, so an update of Protect can stop this function.

## UniFi Network

Buttons can control UniFi Network on the same console as the cameras. Connect it in the editor in **UniFi console**. The local user needs access to Network with full management, because a user that can only view cannot change things. If you connected the cameras before, give the same user this access. To test it, click **Check access**.

Use the preset **UniFi: turn something on or off, or restart**, and select an item:

| Item | Press | Shows |
|---|---|---|
| WiFi | On or off | On / Off, and the number of its clients |
| Client | Block, or allow again | Online / Offline / Blocked |
| UniFi device | Restart | Online / Offline / Restarting |
| PoE port | Power on or off. Hold: off and on again | On / Off |
| QoS policy | On or off, or set a new speed limit | On / Off, and its speed limit |
| Firewall policy, traffic rule, traffic route, port forward | On or off | On / Off |

**QoS:** set the type of a page to **QoS page (automatic)** to see all QoS policies with their limits. A tap turns a policy on or off. To change a limit, give a button the function **Set the speed limit**. For two speeds on one button, use **Different actions for the next press**. The app can change a limit only if the policy has that limit in UniFi already, and it cannot make new policies.

Other presets show the Internet status, its speed and latency, and the number of clients. A restart and a port need two taps.

The app does not block the computer that it runs on, and does not turn off the WiFi or the port that this computer uses. It knows this only for its own network card: a port between two switches, or the port of an access point, can also cut the connection.

Ubiquiti has no official interface for all of this, so an update of UniFi can stop a function. The console decides what a WiFi change does: it can disconnect other WiFi networks of an access point for some seconds.

## Stock prices (Yahoo Finance)

Use the preset **Stock price** and type a symbol, such as `AAPL`, `^GSPC`, or `BTC-USD`. The button shows the price, the change today, and a small chart. A tap opens the page on Yahoo Finance. Text and rules can use `$(stock:AAPL)` and `$(stock_change:AAPL)`. The app reads each symbol one time each minute while the Car Thing or the editor shows the panel. Yahoo has no official interface, so this can stop, and prices can be late.

## Updates
The app looks for a new version at the start and then each 6 hours. Open **Updates** in the editor, or use the tray menu, to look now.
- **Windows** installs an update automatically when nobody uses the computer or the Car Thing for 5 minutes.
- **Ubuntu** downloads an update automatically and tells you. Click the message and type your password to install it.
- Turn off **Update automatically** to decide each time.

The app reads the releases of this repository, and no key is necessary while it is public. If it is private, the **Updates** section asks for a GitHub key and shows how to make one: a fine-grained token, only for this repository, with read-only **Contents**. The app checks the SHA-256 of each download before it installs it.

## Button settings
The display and the actions of a button are separate. For example, a button can show the CPU load and open a website.
- **Preset**: fills in all settings for a common button. Change them after that.
- **Display**: text, icon, color, and one live value. The text can contain live values, for example `CPU $(cpu)`. **Shows > Command output of this button** runs your command again and again and shows its output.
- **Press**: a list of actions, with waits. Add more steps to do different things on the next press.
- **Hold**: actions for a press of half a second or more.
- **Rules**: change the color, background, text, or icon when a live value matches. Example: if `CPU load` is above `80`, use red.
- **Macros**: a list of actions with a name, below the preview. Many buttons can use the same macro. **Record keys** saves the keys that you press, with their timing. The action **Run a macro** runs it once, many times, or in a loop until the next press. **Stop all macros** stops everything. A rule can show that a loop runs.
- **Variables**: the action **Set a variable** keeps your own value, for example `recording = yes`. Show it as `$(my:recording)`, or use it in rules. Variables are empty after a restart of the app.

Buttons from older versions convert automatically. A copy of the old config is in `config.json.v1`.

## Controls
| Control | Function |
|---|---|
| Top buttons 1 to 4 | Select a page |
| Two top buttons together | Open one of up to six more pages. Select the pair beside the page type in the editor |
| Dial | Change the main volume. On a mixer page: change the selected volume |
| Dial press | Mute the same volume |
| Hold a button | Its Hold actions |
| Tap a volume on a mixer page | The dial controls it until you tap it again or leave the page |
| Tap a volume button on a different page | Open the mixer page with this volume selected |
| Fifth top button | Desktop app: music screen. DeskThing: its settings |
| Dial press on the music screen | Play or pause |
| Back button | Desktop app: close the music screen, or go to page 1 |

In DeskThing, the panel also adds actions for volume, mute, microphone mute, and the editor. You can map them to buttons in DeskThing.

## What each system supports
| | Windows | macOS | Linux |
|---|---|---|---|
| Main volume, mic mute | Yes | Yes | Yes |
| Volume for each app | Yes | No | Yes |
| Change audio output | Yes | `brew install switchaudio-osx` | Yes |
| Media keys | Yes | Accessibility permission | Yes |
| Shortcuts and text | Yes | Accessibility permission | Yes. Text: US keyboard layout only on Wayland |
| Screenshot | Yes | Screen Recording permission | Yes |
| Music screen | Yes | No | Yes |
| GPU load | Yes | Yes | NVIDIA, AMD |
| CPU temperature | No | No | Yes |

Windows does not let a normal app send keys to a window that runs as administrator.

## Data and security
- The config is in `~/.deskthing-control-panel/config.json`. Use Export and Import to copy it to a different computer.
- The editor can run commands. Thus it accepts connections from this computer only, and it blocks requests from other web pages.
- Import only config files that you trust. A button can run a command, and a command display runs without a press.
- The Car Thing connects to the app with a secret token, so other web pages cannot use the panel.
- On Ubuntu, a udev rule lets programs of the logged-in user send keys.
- The app cannot run in Docker, because a container cannot control the computer.

## Build
```
npm install
npm start                 # run the desktop app
npm run package:desktop   # dist-desktop/release/: .deb on Linux, setup.exe on Windows
npm run build             # dist/controlpanel-v*.zip for DeskThing
npm test                  # after "build"
```
A push to `main` on GitHub tests everything and publishes a release.
To add an icon, add its lucide name in `scripts/icons.mjs` and run `npm run icons`.
