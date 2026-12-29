// Puts the app zip file into the Ubuntu script, so the user needs only one file.
import { readFileSync, writeFileSync } from 'node:fs'
const { version } = JSON.parse(readFileSync('deskthing/manifest.json', 'utf8'))
const zip = readFileSync(`dist/controlpanel-v${version}.zip`).toString('base64').replace(/.{76}/g, '$&\n')
writeFileSync('dist/install-ubuntu.sh', `${readFileSync('scripts/install-ubuntu.sh', 'utf8')}__ZIP__\n${zip}\n`, { mode: 0o755 })
