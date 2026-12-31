import type { SparklineBucketDTO } from "./helpers";

export function Sparkline({ buckets }: { buckets: SparklineBucketDTO[] }) {
  if (!buckets || buckets.every((bucket) => bucket.total === 0)) {
    return null;
  }

  const width = 180;
  const height = 36;
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  const step = width / buckets.length;
  const barWidth = Math.max(2, step - 2);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-9 w-full max-w-[180px] overflow-visible"
      role="img"
      aria-label="Calls per hour in the last 24 hours"
    >
      {buckets.map((bucket, idx) => {
        const x = idx * step;
        const totalHeight =
          bucket.total > 0
            ? Math.max(3, (bucket.total / maxTotal) * (height - 4))
            : 1.5;
        const totalY = height - totalHeight;
        const errorCount = bucket.errors + bucket.denied;
        const errorHeight =
          errorCount > 0 ? Math.max(2, (errorCount / maxTotal) * (height - 4)) : 0;
        const errorY = height - errorHeight;

        return (
          <g key={bucket.hour_utc || idx}>
            <title>
              {`${bucket.hour_utc}: ${bucket.total} calls, ${errorCount} did not work`}
            </title>
            <rect
              x={x}
              y={totalY}
              width={barWidth}
              height={totalHeight}
              rx={1}
              className={bucket.total > 0 ? "fill-primary/45" : "fill-muted"}
            />
            {errorHeight > 0 && (
              <rect
                x={x}
                y={errorY}
                width={barWidth}
                height={errorHeight}
                rx={1}
                className="fill-status-failed"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
