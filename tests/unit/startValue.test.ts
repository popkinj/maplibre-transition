import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { init } from '../../src/index';

/**
 * Where a transition starts from, given what the feature already looks like.
 *
 * An explicit first value is taken literally. The only thing that may be put in
 * front of it is a value the feature is really showing because it has been
 * animated before (its live feature state). The layer's paint fallback is not
 * that: it is only for resolving a leading `null`.
 */

/** Just enough of a MapLibre map: paint properties and feature state. */
function fakeMap(paint: Record<string, any>) {
  const state: Record<string, any> = {};
  return {
    paint,
    state,
    writes: [] as any[],
    on() {},
    getLayer: () => ({ source: 's' }),
    getPaintProperty: (_layer: string, name: string) => paint[name],
    setPaintProperty: (_layer: string, name: string, value: any) => {
      paint[name] = value;
    },
    getFeatureState: ({ id }: any) => ({ ...(state[id] ?? {}) }),
    setFeatureState({ id }: any, values: any) {
      state[id] = { ...(state[id] ?? {}), ...values };
      (this as any).writes.push({ ...values });
    },
  } as any;
}

const feature = { id: 1, source: 's', layer: { id: 'l' } };

describe('start value', () => {
  let now = 0;
  let frames: FrameRequestCallback[] = [];

  /** Run frames up to `t` ms, `step` ms apart. */
  const advance = (t: number, step = 10) => {
    while (now < t) {
      now += step;
      const due = frames;
      frames = [];
      due.forEach((cb) => cb(now));
    }
  };

  beforeEach(() => {
    now = 0;
    frames = [];
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const values = (map: any, name: string) =>
    map.writes.filter((w: any) => name in w).map((w: any) => w[name]);

  describe('explicit, on a feature that has never been animated', () => {
    it('starts there, not at the layer’s paint value', () => {
      const map = fakeMap({ 'fill-opacity': 0.5 });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'fill-opacity': [1, 0.3] } });
      expect(map.state[1]['fill-opacity']).toBe(1);

      advance(120);
      const seen = values(map, 'fill-opacity');
      // Straight down from 1 to 0.3: a detour through 0.5 would climb first.
      for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThanOrEqual(seen[i - 1]);
      expect(seen.at(-1)).toBe(0.3);
    });

    it('ignores the fallback of a coalesce the caller wrote themselves', () => {
      // The state is a share of a data-driven opacity; the outer fallback (0) is
      // not in the state's units at all.
      const map = fakeMap({
        'fill-opacity': ['coalesce', ['*', ['get', 'o'], ['coalesce', ['feature-state', 'fill-opacity'], 1]], 0],
      });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'fill-opacity': [1, 0.3] } });
      expect(map.state[1]['fill-opacity']).toBe(1);
      advance(120);
      expect(Math.min(...values(map, 'fill-opacity'))).toBe(0.3);
    });

    it('holds the start value, not the layer’s, while it waits out a delay', () => {
      const map = fakeMap({ 'circle-radius': 8 });
      init(map);
      map.transition(feature, { duration: 100, delay: 200, paint: { 'circle-radius': [0, 20] } });
      advance(190);
      expect(map.state[1]['circle-radius']).toBe(0);
      advance(320);
      expect(map.state[1]['circle-radius']).toBe(20);
      expect(Math.max(...values(map, 'circle-radius').slice(0, -1))).toBeLessThan(20);
    });

    it('paces a breakpoint array by its own stops only', () => {
      const map = fakeMap({ 'circle-radius': 8 });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'circle-radius': [0, 10, 20] } });
      advance(50);
      expect(map.state[1]['circle-radius']).toBeCloseTo(10); // halfway is the middle stop
    });

    it('starts a colour there too', () => {
      const map = fakeMap({ 'circle-color': '#00ff00' });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'circle-color': ['#ff0000', '#0000ff'] } });
      advance(50);
      expect(map.state[1]['circle-color'].replace(/\s/g, '')).toBe('rgb(128,0,128)'); // no green
    });

    it('still leaves the layer’s own paint value as everyone else’s fallback', () => {
      const map = fakeMap({ 'circle-radius': 8 });
      init(map);
      map.transition(feature, { paint: { 'circle-radius': [0, 20] } });
      expect(map.paint['circle-radius']).toEqual(['coalesce', ['feature-state', 'circle-radius'], 8]);
    });
  });

  describe('null', () => {
    it('is the layer’s paint value for a feature that has never been animated', () => {
      const map = fakeMap({ 'circle-radius': 8 });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'circle-radius': [null, 20] } });
      expect(map.state[1]['circle-radius']).toBe(8);
      advance(50);
      expect(map.state[1]['circle-radius']).toBeCloseTo(14);
    });

    it('is the live value for one that has', () => {
      const map = fakeMap({ 'circle-radius': 8 });
      init(map);
      map.transition(feature, { duration: 100, paint: { 'circle-radius': [null, 20] } });
      advance(50);
      map.transition(feature, { duration: 100, paint: { 'circle-radius': [null, 8] } });
      advance(100);
      expect(map.state[1]['circle-radius']).toBeCloseTo(11); // halfway back from 14
    });
  });

  it('ends exactly on the target, whatever the clock reads when it is called', () => {
    // (start + duration - start) / duration can come out just under 1
    for (let i = 0; i < 500; i++) {
      now = 1000 + i * 7.3137;
      const map = fakeMap({ 'circle-radius': 3 });
      init(map);
      map.transition(feature, { duration: 300, delay: i * 0.77, paint: { 'circle-radius': [null, 12] } });
      advance(now + 1000, 100);
      expect(map.state[1]['circle-radius']).toBe(12);
    }
  });

  it('explicit, mid-flight: the live value goes in front, as documented', () => {
    const map = fakeMap({ 'circle-radius': 8 });
    init(map);
    map.transition(feature, { duration: 100, paint: { 'circle-radius': [null, 20] } });
    advance(50); // at 14
    map.transition(feature, { duration: 100, paint: { 'circle-radius': [0, 60] } });
    expect(map.state[1]['circle-radius']).toBeCloseTo(14); // no jump
    advance(100);
    expect(map.state[1]['circle-radius']).toBeCloseTo(0); // [14, 0, 60] dives first
  });
});
