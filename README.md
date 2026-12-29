# Car Thing Control Panel

A DeskThing app. It makes the Spotify Car Thing a USB control panel for Windows, macOS, or Linux.

## Install
1. Get `controlpanel-v1.0.0.zip`. Do not extract it.
2. In DeskThing, open the downloads page and install the zip file.
3. Start **Control Panel** and open it on the Car Thing.
4. Tap the gear on the Car Thing. The editor opens on your computer (`http://localhost:8899`).

If port 8899 is in use, the app uses the next free port. The gear always opens the correct address.
You can install the editor as an app from the browser menu.

## Controls
| Control | Function |
|---|---|
| Top buttons 1 to 4 | Select a page |
| Dial | Change the volume |
| Dial press | Mute |
| Tap a volume button | Move the dial to that volume. Tap again to go back to the main volume |
| Back and settings buttons | DeskThing functions |

DeskThing also gets actions for volume, mute, microphone mute, and the editor. You can map them to buttons in DeskThing.

## What each system supports
| | Windows | macOS | Linux |
|---|---|---|---|
| Main volume, mic mute | Yes | Yes | `pulseaudio-utils` |
| Volume for each app | Yes | No | Yes |
| Change audio output | Yes | `brew install switchaudio-osx` | Yes |
| Media keys | Yes | Accessibility permission | `playerctl` |
| Shortcuts and text | Yes | Accessibility permission | `xdotool` (X11), `ydotool` or `wtype` (Wayland) |
| Screenshot | Yes | Screen Recording permission | Yes |
| GPU load | Yes | Yes | NVIDIA, AMD |
| CPU temperature | No | No | Yes |

Windows does not let a normal app send keys to a window that runs as administrator.

## Data and security
- The config is in `~/.deskthing-control-panel/config.json`. Use Export and Import to copy it to a different computer.
- The editor can run commands. Thus it accepts connections from this computer only, and it blocks requests from other web pages.
- Import only config files that you trust. A button can run a command.
- This app must run in DeskThing on the computer that it controls. It cannot run in Docker, because a container cannot control the computer.

## Build
```
npm install
npm run build   # dist/controlpanel-v1.0.0.zip
npm test
```
A push to `main` on GitHub tests all three systems and publishes the zip file as a release.
To add an icon, add its lucide name in `scripts/icons.mjs` and run `npm run icons`.
