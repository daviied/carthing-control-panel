# Car Thing Control Panel

A DeskThing app. It makes the Spotify Car Thing a USB control panel for Windows, macOS, or Linux.

## Install on Ubuntu
1. Install DeskThing and start it one time. Then quit it.
2. Get `install-ubuntu.sh` from the release and run it:
   ```
   bash install-ubuntu.sh
   ```
3. Start DeskThing, then open **Control Panel Editor** from the app menu.

The script installs the app in DeskThing, the tools for all features, and the permissions for keys and for the Car Thing. It adds two udev rules: `/etc/udev/rules.d/60-control-panel-keys.rules` and `60-car-thing.rules`. The first rule lets programs of the logged-in user send keys. Delete the file to remove this permission.

## Install on Windows and macOS
1. Get `controlpanel-v1.1.0.zip`. Do not extract it.
2. In DeskThing, open Downloads > Add App > Upload Local File and select the zip file.
3. Click **Initialize App**.
4. Tap the gear on the Car Thing to open the editor on your computer.

## Design the screen on your computer
The editor shows the same screen as the Car Thing. Changes go to the Car Thing immediately.
- Click an empty space to add a button. The first function is **Launch a program**: select a program from the list. On Ubuntu, the button gets the icon of the program.
- Drag a button to move it. Set its name, color, icon, or your own image.
- You can also open the editor from the gear on the Car Thing, or at `http://localhost:8899`. If the port is in use, the app uses the next free port.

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
| Main volume, mic mute | Yes | Yes | Install script |
| Volume for each app | Yes | No | Yes |
| Change audio output | Yes | `brew install switchaudio-osx` | Yes |
| Media keys | Yes | Accessibility permission | Install script |
| Shortcuts and text | Yes | Accessibility permission | Install script. Text: US keyboard layout only on Wayland |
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
npm run build   # dist/controlpanel-v1.1.0.zip
npm test
```
A push to `main` on GitHub tests all three systems and publishes the zip file as a release.
To add an icon, add its lucide name in `scripts/icons.mjs` and run `npm run icons`.
