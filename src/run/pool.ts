export async function pool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  let done = 0;
  const workers: Promise<void>[] = [];
  const n = Math.max(1, Math.min(concurrency, items.length));
  for (let w = 0; w < n; w++) {
    workers.push((async () => {
      while (true) {
        const k = i++;
        if (k >= items.length) return;
        out[k] = await fn(items[k], k);
        done++;
        onProgress?.(done, items.length);
      }
    })());
  }
  await Promise.all(workers);
  return out;
}
