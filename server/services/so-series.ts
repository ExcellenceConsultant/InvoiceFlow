const DEFAULT_BASE_URL = "https://hoteltiptopplaza.in/KitchenXpress";

export class SoSeriesError extends Error {
  constructor(message: string, public readonly status = 503) {
    super(message);
    this.name = "SoSeriesError";
  }
}

export function normalizeSoNumber(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new SoSeriesError("A valid SO number is required.", 400);
  }
  const match = String(value).trim().match(/^(?:SO-?)?(\d+)$/i);
  const number = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new SoSeriesError("SO number must contain SO followed by a positive whole number.", 400);
  }
  return `SO${number}`;
}

function sequenceValue(value: string): number {
  try {
    return Number(normalizeSoNumber(value).slice(2));
  } catch {
    // Historical non-series references do not participate in the numeric sequence.
    return 0;
  }
}

// Incoming `salesOrder` is the shared SO number, NOT the customer PO reference.
export function incomingSoNumber(order: Record<string, unknown>): string | undefined {
  const supplied = [order.salesOrder, order.orderNumber]
    .filter((value) => value !== undefined && value !== null && value !== "")
    .map(normalizeSoNumber);
  if (new Set(supplied).size > 1) {
    throw new SoSeriesError("salesOrder and orderNumber must identify the same SO number.", 400);
  }
  return supplied[0];
}

export function incomingPurchaseOrder(order: Record<string, unknown>): string | undefined {
  const value = order.purchaseOrder ?? order.purchaseOrderNo;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new SoSeriesError("purchaseOrder must be a string.", 400);
  }
  return value;
}

export interface SeriesSyncResult {
  success: boolean;
  message?: string;
}

export class SoSeriesService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly getLocalNumbers: () => Promise<string[]>,
    private readonly request: typeof fetch = fetch,
    private readonly baseUrl = process.env.SO_SERIES_BASE_URL || DEFAULT_BASE_URL,
  ) {}

  private async call(method: "GET" | "POST", seriesNumber?: string): Promise<any> {
    try {
      const response = await this.request(
        `${this.baseUrl.replace(/\/+$/, "")}/v1/api/so-series`,
        {
          method,
          headers: { Accept: "application/json", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
          ...(method === "POST" ? { body: JSON.stringify({ seriesNumber }) } : {}),
          signal: AbortSignal.timeout(10000),
        },
      );
      const body = await response.json();
      if (!response.ok || body?.success !== true) {
        throw new Error(`SO series API rejected ${method} (HTTP ${response.status}).`);
      }
      return body;
    } catch (error) {
      console.error("SO series API request failed:", error instanceof Error ? error.message : "Unknown error");
      throw new SoSeriesError(
        "The shared SO numbering service is unavailable. Please try again; do not create a duplicate order.",
      );
    }
  }

  async getLatest(): Promise<{ lastNumber: number; nextNumber: number; lastSeries: string; nextSeries: string }> {
    const { data } = await this.call("GET");
    let nextSeries: string | undefined;
    try {
      nextSeries = normalizeSoNumber(data?.nextSeries);
    } catch {
      // Invalid upstream data is a service failure, not a bad user request.
    }
    if (!data || data.prefix !== "SO" ||
        !Number.isSafeInteger(data.lastNumber) || data.lastNumber < 0 ||
        !Number.isSafeInteger(data.nextNumber) || data.nextNumber !== data.lastNumber + 1 ||
        data.nextNumber < 1 || nextSeries !== `SO${data.nextNumber}`) {
      throw new SoSeriesError("The shared SO numbering service returned an invalid series. No order was created.");
    }
    return {
      lastNumber: data.lastNumber,
      nextNumber: data.nextNumber,
      lastSeries: data.lastSeries,
      nextSeries: `SO${data.nextNumber}`,
    };
  }

  // Never send force or move the external counter backwards. A third-party
  // order may already have advanced the series beyond the number being synced.
  async sync(number: string): Promise<SeriesSyncResult> {
    const seriesNumber = normalizeSoNumber(number);
    try {
      const latest = await this.getLatest();
      if (latest.lastNumber >= sequenceValue(seriesNumber)) return { success: true };
      await this.call("POST", seriesNumber);
      return { success: true };
    } catch {
      try {
        const latest = await this.getLatest();
        if (latest.lastNumber >= sequenceValue(seriesNumber)) return { success: true };
      } catch {
        // A saved order must not be reported as failed just because sync failed.
      }
      return {
        success: false,
        message: `${seriesNumber} was saved, but the shared SO series could not be updated. Retry series sync; do not recreate the order.`,
      };
    }
  }

  // Serializes all new internal and external orders within this app instance.
  // The remote GET/POST contract cannot guarantee cross-app atomic allocation.
  create<T>(
    persist: (number: string) => Promise<T>,
    suppliedNumber?: string,
  ): Promise<{ order: T; seriesSync: SeriesSyncResult }> {
    const work = this.queue.then(async () => {
      const localNumbers = await this.getLocalNumbers();
      let number: string;
      if (suppliedNumber) {
        number = normalizeSoNumber(suppliedNumber);
      } else {
        const latest = await this.getLatest();
        const maxLocal = localNumbers.reduce((max, value) => Math.max(max, sequenceValue(value)), 0);
        number = normalizeSoNumber(Math.max(latest.nextNumber, maxLocal + 1));
      }
      if (localNumbers.some((value) => sequenceValue(value) === sequenceValue(number))) {
        throw new SoSeriesError(`Sales order ${number} already exists. Use the existing order or send an update with its externalId.`, 409);
      }
      const order = await persist(number);
      const seriesSync = await this.sync(number);
      return { order, seriesSync };
    });
    this.queue = work.catch(() => {});
    return work;
  }
}
