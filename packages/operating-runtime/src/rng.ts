/**
 * Keyed deterministic PRNG for YH-TwinOps v3.2.
 * Each domain (arrivals, baskets, service, incidents, deliveries) derives its
 * own 32-bit hash stream from (seed, dayIndex, domain, entityKey, occurrence),
 * ensuring extra draws in one branch never perturb other domains.
 */

export type RngDomain = 'arrivals' | 'baskets' | 'service' | 'incidents' | 'deliveries' | 'routing' | 'sim';

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface KeyedRng {
  float(dayIndex: number, domain: RngDomain, entityKey: string, occurrence?: number): number;
  int(dayIndex: number, domain: RngDomain, entityKey: string, minInclusive: number, maxInclusive: number, occurrence?: number): number;
  poisson(dayIndex: number, domain: RngDomain, entityKey: string, lambda: number, occurrence?: number): number;
  exponential(dayIndex: number, domain: RngDomain, entityKey: string, ratePerMin: number, occurrence?: number): number;
  pickWeighted<T>(
    dayIndex: number,
    domain: RngDomain,
    entityKey: string,
    items: readonly T[],
    weightOf: (item: T) => number,
    occurrence?: number,
  ): T | undefined;
}

export function createKeyedRng(seed: number): KeyedRng {
  const stream = (dayIndex: number, domain: RngDomain, entityKey: string, occurrence = 0): () => number => {
    const hashed = fnv1a32(`${seed}|${dayIndex}|${domain}|${entityKey}|${occurrence}`);
    return mulberry32(hashed);
  };

  return {
    float(dayIndex, domain, entityKey, occurrence = 0): number {
      return stream(dayIndex, domain, entityKey, occurrence)();
    },
    int(dayIndex, domain, entityKey, minInclusive, maxInclusive, occurrence = 0): number {
      if (maxInclusive <= minInclusive) return minInclusive;
      const u = stream(dayIndex, domain, entityKey, occurrence)();
      return minInclusive + Math.floor(u * (maxInclusive - minInclusive + 1));
    },
    poisson(dayIndex, domain, entityKey, lambda, occurrence = 0): number {
      if (lambda <= 0) return 0;
      const rng = stream(dayIndex, domain, entityKey, occurrence);
      // Knuth algorithm for small lambda, normal approximation for larger lambda (clamped >= 0).
      if (lambda < 30) {
        const limit = Math.exp(-lambda);
        let k = 0;
        let p = 1;
        do {
          k += 1;
          p *= Math.max(rng(), Number.EPSILON);
        } while (p > limit);
        return k - 1;
      }
      const u1 = Math.max(rng(), Number.EPSILON);
      const u2 = rng();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * z));
    },
    exponential(dayIndex, domain, entityKey, ratePerMin, occurrence = 0): number {
      if (ratePerMin <= 0) return 60;
      const u = Math.max(stream(dayIndex, domain, entityKey, occurrence)(), Number.EPSILON);
      return -Math.log(1 - Math.min(u, 1 - Number.EPSILON)) / ratePerMin;
    },
    pickWeighted(dayIndex, domain, entityKey, items, weightOf, occurrence = 0) {
      if (items.length === 0) return undefined;
      let total = 0;
      for (const item of items) {
        total += Math.max(0, weightOf(item));
      }
      if (total <= 0) return items[0];
      let threshold = stream(dayIndex, domain, entityKey, occurrence)() * total;
      for (const item of items) {
        threshold -= Math.max(0, weightOf(item));
        if (threshold <= 0) return item;
      }
      return items[items.length - 1];
    },
  };
}
