import { type Page } from './types.js';

export type PageFetcher<T> = (cursor: string | undefined) => Promise<Page<T>>;

/** Hard ceiling for `autoPagingToArray`, so a missing `limit` can't load a whole account into memory. */
const MAX_TO_ARRAY = 10_000;

/**
 * What every `list()` method returns. It is two things at once:
 *
 * - **A promise of the first page**: `const page = await klyziopay.payments.list({ limit: 10 })`
 *   gives `{ data, hasMore, nextCursor }`.
 * - **An async iterable of every item on every page**: `for await (const payment of klyziopay.payments.list())`
 *   fetches the next page only when the current one is used up.
 *
 * The first page is requested once, lazily (on the first `await` or iteration), and shared.
 */
export class ListPromise<T> implements PromiseLike<Page<T>>, AsyncIterable<T> {
  private first: Promise<Page<T>> | undefined;

  constructor(
    private readonly fetchPage: PageFetcher<T>,
    private readonly startCursor: string | undefined,
  ) {}

  private firstPage(): Promise<Page<T>> {
    this.first ??= this.fetchPage(this.startCursor);
    return this.first;
  }

  then<TResult1 = Page<T>, TResult2 = never>(
    onfulfilled?: ((value: Page<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.firstPage().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<Page<T> | TResult> {
    return this.firstPage().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<Page<T>> {
    return this.firstPage().finally(onfinally);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    let page = await this.firstPage();
    for (;;) {
      for (const item of page.data) yield item;
      if (!page.hasMore || page.nextCursor === null) return;
      page = await this.fetchPage(page.nextCursor);
    }
  }

  /**
   * Calls `handler` for every item on every page, in order. Return `false` from the handler to stop.
   */
  async autoPagingEach(handler: (item: T) => void | boolean | Promise<void | boolean>): Promise<void> {
    for await (const item of this) {
      if ((await handler(item)) === false) return;
    }
  }

  /** Collects items across pages into one array, up to `limit` (required, at most 10 000). */
  async autoPagingToArray(options: { limit: number }): Promise<T[]> {
    const limit = options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TO_ARRAY) {
      throw new RangeError(`autoPagingToArray: limit must be an integer from 1 to ${MAX_TO_ARRAY}.`);
    }
    const items: T[] = [];
    for await (const item of this) {
      items.push(item);
      if (items.length >= limit) break;
    }
    return items;
  }
}
