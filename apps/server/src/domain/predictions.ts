import type { PredictionBucket } from '@krikbuzz/shared';

export type BucketIndex = 0 | 1 | 2;
export type PredictionPoints = 10 | 3 | 0;

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) {
    return '0-5';
  }
  if (runs <= 10) {
    return '6-10';
  }
  return '11+';
}

export function bucketToIndex(bucket: PredictionBucket): BucketIndex {
  switch (bucket) {
    case '0-5':
      return 0;
    case '6-10':
      return 1;
    case '11+':
      return 2;
  }
}

export function calculatePredictionPoints(
  actualRuns: number,
  predictedBucket: PredictionBucket,
): PredictionPoints {
  const actualIdx = bucketToIndex(runsToBucket(actualRuns));
  const predictedIdx = bucketToIndex(predictedBucket);
  const diff = Math.abs(actualIdx - predictedIdx);

  if (diff === 0) {
    return 10;
  }
  if (diff === 1) {
    return 3;
  }
  return 0;
}
