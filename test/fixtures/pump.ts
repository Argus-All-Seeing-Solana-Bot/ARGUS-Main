import { base58Decode } from '../../shared/solana.ts';
import { pumpCurveAddress } from '../../server/src/token-screening.ts';
import type { FakeHttp } from '../helpers.ts';

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export async function curve(
  http: FakeHttp,
  mint: string,
  reserve: bigint,
  { quote = USDC, complete = false, owner = PUMP, valid = true } = {},
) {
  const address = await pumpCurveAddress(mint);
  const data = Buffer.alloc(115);
  if (valid) Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]).copy(data);
  data.writeBigUInt64LE(90_000_000_000n, 16);
  data.writeBigUInt64LE(reserve, 32);
  data[48] = Number(complete);
  Buffer.from(base58Decode(quote)!).copy(data, 83);
  http.rawAccounts.set(address, {
    owner,
    executable: false,
    lamports: 2_000_000,
    data: [data.toString('base64'), 'base64'],
  });
  return address;
}
