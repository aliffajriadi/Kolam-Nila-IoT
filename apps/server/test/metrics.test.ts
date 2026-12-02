import { describe, expect, it } from 'vitest';
import { bucketAvg, MqttStats, responseMetrics } from '../src/metrics.ts';

describe('MqttStats', () => {
  it('menghitung loss dari celah seq', () => {
    const s = new MqttStats();
    for (const seq of [10, 11, 13, 14, 17]) s.add(seq, 20);
    expect(s.summary()).toMatchObject({ sent: 8, received: 5, lost: 3, successRate: 62.5, avgDelayMs: 20 });
  });
  it('seq reset (ESP reboot) jadi segmen baru', () => {
    const s = new MqttStats();
    for (const seq of [100, 101, 102]) s.add(seq, 10);
    for (const seq of [0, 1, 3]) s.add(seq, 30);
    expect(s.summary()).toMatchObject({ sent: 7, received: 6, lost: 1, minDelayMs: 10, maxDelayMs: 30, avgDelayMs: 20 });
  });
  it('duplikat tidak dihitung', () => {
    const s = new MqttStats();
    for (const seq of [1, 2, 2, 3]) s.add(seq, 5);
    expect(s.summary()).toMatchObject({ sent: 3, received: 3, lost: 0 });
  });
  it('tanpa data', () => {
    expect(new MqttStats().summary()).toMatchObject({ sent: 0, received: 0, successRate: null, avgDelayMs: null });
  });
});

const series = (pvs: number[], step = 1000, t0 = 0) => pvs.map((pv, i) => ({ t: t0 + (i + 1) * step, pv }));

describe('responseMetrics', () => {
  it('step naik: overshoot, settling time, SSE', () => {
    // sp 28 dari 25, puncak 28.6 → overshoot 0.6/3 = 20%
    const samples = series([25.5, 26.5, 27.5, 28.3, 28.6, 28.4, 28.1, 28.0, 28.0, 28.0]);
    const r = responseMetrics({ samples, sp: 28, band: 0.01, initial: 25, startedAt: 0, endedAt: 10_000 });
    expect(r.overshootPct).toBeCloseTo(20);
    // pita ±0.28: keluar terakhir di 28.4 (t=6s) → settled di t=7s
    expect(r.settlingTimeS).toBe(7);
    expect(r.steadyStateErrorPct).toBeCloseTo(0);
    expect(r.status).toBe('stable');
    expect(r.finalValue).toBe(28);
  });
  it('step turun: overshoot ke bawah', () => {
    const samples = series([7.8, 7.4, 6.9, 7.0, 7.0]);
    const r = responseMetrics({ samples, sp: 7, band: 0.02, initial: 8, startedAt: 0, endedAt: 5000 });
    expect(r.overshootPct).toBeCloseTo(10); // 0.1 / 1
  });
  it('tidak pernah masuk pita → not_stable', () => {
    const samples = series([25, 25.5, 26, 26.5]);
    const r = responseMetrics({ samples, sp: 28, band: 0.02, initial: 25, startedAt: 0, endedAt: 4000 });
    expect(r.settlingTimeS).toBeNull();
    expect(r.status).toBe('not_stable');
    expect(r.overshootPct).toBe(0);
    expect(r.steadyStateErrorPct).toBeCloseTo((1.5 / 28) * 100);
  });
  it('uji gangguan: awal ≈ sp, titik awal = simpangan terbesar', () => {
    // suhu turun 3 (28→25) lalu kembali, sempat lewat ke 28.3
    const samples = series([28, 25, 26.5, 27.8, 28.3, 28.1, 28.0, 28.0, 28.0, 28.0]);
    const r = responseMetrics({ samples, sp: 28, band: 0.005, initial: 28, startedAt: 0, endedAt: 10_000 });
    expect(r.overshootPct).toBeCloseTo(10); // 0.3 / 3
    expect(r.settlingTimeS).toBe(6);
  });
  it('tanpa sampel', () => {
    expect(responseMetrics({ samples: [], sp: 5, band: 0.05, initial: null, startedAt: 0, endedAt: 1 }).status).toBe('not_stable');
  });
});

describe('bucketAvg', () => {
  it('rata-rata per menit, null diabaikan', () => {
    const rows = [
      { ts: new Date(0), ph: 7, suhu: null },
      { ts: new Date(30_000), ph: 8, suhu: 28 },
      { ts: new Date(60_000), ph: 6, suhu: 27 },
    ];
    expect(bucketAvg(rows, 60_000, ['ph', 'suhu'])).toEqual([
      { ts: new Date(0), ph: 7.5, suhu: 28 },
      { ts: new Date(60_000), ph: 6, suhu: 27 },
    ]);
  });
});
