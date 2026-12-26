export const PROTOCOL: string;
export function handshake(token: string): Promise<{
  hello: { a: string };
  answer(challenge: unknown): Promise<{ proof: string } | undefined>;
}>;
