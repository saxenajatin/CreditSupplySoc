import type { EmbeddedHandle } from '../scripts/embedded';

export default async function globalTeardown() {
  const handle = (globalThis as Record<string, unknown>).__CSSL_PG__ as EmbeddedHandle | undefined;
  await handle?.stop();
}
