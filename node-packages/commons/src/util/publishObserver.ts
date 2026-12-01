export type PublishObserver = (info: {
  exchange: string;
  ok: boolean;
  seconds: number;
}) => void;

let publishObserver: PublishObserver | undefined;

// Lets a service (e.g. the api) observe publish outcome and latency without
// commons depending on a metrics library.
export const setPublishObserver = (observer: PublishObserver) => {
  publishObserver = observer;
};

export const observePublish = async <T>(exchange: string, publish: () => Promise<T>): Promise<T> => {
  const start = process.hrtime.bigint();
  try {
    const result = await publish();
    publishObserver?.({ exchange, ok: true, seconds: Number(process.hrtime.bigint() - start) / 1e9 });
    return result;
  } catch (error) {
    publishObserver?.({ exchange, ok: false, seconds: Number(process.hrtime.bigint() - start) / 1e9 });
    throw error;
  }
};

