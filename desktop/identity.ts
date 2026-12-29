import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

export interface Identity { key: string; cert: string; id: string }

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts)
  const n = body.length
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}
const seq = (...p: Buffer[]): Buffer => der(0x30, ...p)
const ECDSA_SHA256 = seq(Buffer.from('06082a8648ce3d040302', 'hex'))

/**
 * A key and a self-signed certificate for this computer. The names and dates in it have no function:
 * computers know each other by the SHA-256 of the certificate, which the user confirms once.
 */
export function createIdentity(): Identity {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const spki = createPublicKey(createPrivateKey(key)).export({ type: 'spki', format: 'der' })
  const name = seq(der(0x31, seq(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('carthing-control-panel')))))
  const serial = randomBytes(16)
  serial[0] = (serial[0] & 0x7f) | 0x40
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ECDSA_SHA256, name,
    seq(der(0x17, Buffer.from('240101000000Z')), der(0x18, Buffer.from('21240101000000Z'))), name, spki)
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)))
  return { key, cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`, id: createHash('sha256').update(cert).digest('hex') }
}
