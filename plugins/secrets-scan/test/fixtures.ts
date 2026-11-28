/** Planted secrets, built from parts so no scanner (this plugin included) sees one in the source. */
export const PLANTED = {
  "aws-access-key": ["AKIA", "Q7XW3KP9MZ2L5RTB"].join(""),
  "github-token": ["ghp", "_", "Xk9Lm2Qp7Rt4Vw8Zb3Nc6Hd1Jf5Ga0Ys7uEe"].join(""),
  "stripe-live-key": ["sk_live", "_", "4eC39HqLyjWDarjtT1zdp7dc"].join(""),
  "slack-token": ["xoxb", "-", "123456789012-abcdefghijklmnopqrstuv"].join(""),
  "google-api-key": ["AIza", "SyD3x9Lm2Qp7Rt4Vw8Zb3Nc6Hd1Jf5Ga0Ys"].join(""),
  "connection-string": ["Wq9z4Lm2", "Rv7xKd5"].join(""),
  "generic-secret": ["Zq8vN3rT6yU1", "wE4xK9pL2mB7"].join(""),
} as const;

const KEY_BODY = [
  "MIIEowIBAAKCAQEA3Zq8vN3rT6yU1wE4xK9pL2mB7cD5fG8hJ0kLnoPqRsTuVwXyZ",
  "a1B2c3D4e5F6g7H8i9J0kLmNoPqRsTuVwXyZ0123456789abcdefghijklmnopqrst",
].join("\n");
const KEY_HEADER = ["-----BEGIN RSA PRIVATE", " KEY-----"].join("");

/** A file with every planted secret, one per line. */
export const leaky = (): string =>
  [
    `aws_access_key_id = "${PLANTED["aws-access-key"]}"`,
    `const token = "${PLANTED["github-token"]}";`,
    `STRIPE=${PLANTED["stripe-live-key"]}`,
    `SLACK_BOT=${PLANTED["slack-token"]}`,
    `maps: ${PLANTED["google-api-key"]}`,
    `DATABASE_URL=postgres://app:${PLANTED["connection-string"]}@db.internal/app`,
    `SESSION_SECRET=${PLANTED["generic-secret"]}`,
    KEY_HEADER,
    KEY_BODY,
  ].join("\n");

/** Everything of a secret a leak could take: the whole, its ends and inner runs of eight. */
export function pieces(secret: string): string[] {
  const out = [secret, secret.slice(0, 8), secret.slice(-8)];
  for (let at = 0; at + 10 <= secret.length; at += 5) out.push(secret.slice(at, at + 10));
  return out;
}

export const EVERY_SECRET = [...Object.values(PLANTED), ...KEY_BODY.split("\n")].flatMap(pieces);
