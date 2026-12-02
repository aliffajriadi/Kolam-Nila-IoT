// Perhitungan metrik pengujian (fungsi murni, diuji di test/metrics.test.ts).

export interface MqttSummary {
  sent: number;
  received: number;
  lost: number;
  successRate: number | null;
  avgDelayMs: number | null;
  minDelayMs: number | null;
  maxDelayMs: number | null;
}

/**
 * Uji komunikasi MQTT dari pesan `sensor`.
 * - Paket terkirim dihitung dari seq: (seq terbesar − seq pertama + 1) per segmen.
 * - ESP reboot → seq kembali ke 0, jadi seq yang turun dianggap segmen baru.
 * - seq sama dengan sebelumnya dianggap duplikat (tidak dihitung dua kali).
 * QoS 0 di atas TCP tidak mengubah urutan, jadi cukup bandingkan dengan seq terakhir.
 */
export class MqttStats {
  segments: { first: number; last: number; received: number }[] = [];
  private delaySum = 0;
  private delayCount = 0;
  private min: number | null = null;
  private max: number | null = null;

  add(seq: number, delayMs: number) {
    const seg = this.segments.at(-1);
    if (seg && seq === seg.last) return;
    if (!seg || seq < seg.last) this.segments.push({ first: seq, last: seq, received: 1 });
    else {
      seg.last = seq;
      seg.received++;
    }
    this.delaySum += delayMs;
    this.delayCount++;
    this.min = this.min === null ? delayMs : Math.min(this.min, delayMs);
    this.max = this.max === null ? delayMs : Math.max(this.max, delayMs);
  }

  summary(): MqttSummary {
    const sent = this.segments.reduce((s, g) => s + g.last - g.first + 1, 0);
    const received = this.segments.reduce((s, g) => s + g.received, 0);
    return {
      sent,
      received,
      lost: sent - received,
      successRate: sent ? (received / sent) * 100 : null,
      avgDelayMs: this.delayCount ? this.delaySum / this.delayCount : null,
      minDelayMs: this.min,
      maxDelayMs: this.max,
    };
  }
}

export interface ResponseInput {
  samples: { t: number; pv: number }[]; // t = epoch ms, urut naik
  sp: number;
  band: number; // misal 0.05 → toleransi ±5% dari sp
  initial: number | null;
  startedAt: number;
  endedAt: number;
}

export interface ResponseResult {
  finalValue: number | null;
  overshootPct: number | null;
  settlingTimeS: number | null;
  steadyStateErrorPct: number | null;
  status: 'stable' | 'not_stable';
}

/**
 * Metrik respon kontrol:
 * - Overshoot % = (puncak yang melewati sp searah respon − sp) / |sp − awal| × 100, minimal 0.
 *   "Awal" = nilai pv saat uji dimulai. Pada uji gangguan (pv awal sudah ≈ sp, lalu diganggu),
 *   titik awal respon diambil dari simpangan terbesar terhadap sp, dan puncak dicari setelahnya.
 * - Settling time = waktu sejak mulai sampai pv masuk dan TETAP di dalam sp ± band·|sp| hingga akhir.
 * - Steady-state error % = |sp − rata-rata pv pada 10% akhir sesi| / |sp| × 100.
 * - Stabil jika settling time ditemukan.
 */
export function responseMetrics(input: ResponseInput): ResponseResult {
  const { samples, sp, band, startedAt, endedAt } = input;
  if (!samples.length) {
    return { finalValue: null, overshootPct: null, settlingTimeS: null, steadyStateErrorPct: null, status: 'not_stable' };
  }
  const tol = band * Math.abs(sp);

  // Titik awal respon
  let refIdx = 0;
  let ref = input.initial ?? samples[0].pv;
  if (Math.abs(sp - ref) <= tol) {
    samples.forEach((s, i) => {
      if (Math.abs(s.pv - sp) > Math.abs(samples[refIdx].pv - sp)) refIdx = i;
    });
    ref = samples[refIdx].pv;
  }

  // Overshoot: puncak setelah titik awal yang melewati sp ke arah respon
  let overshootPct = 0;
  const dir = Math.sign(sp - ref);
  if (dir !== 0) {
    let beyond = 0;
    for (const s of samples.slice(refIdx)) beyond = Math.max(beyond, (s.pv - sp) * dir);
    overshootPct = (beyond / Math.abs(sp - ref)) * 100;
  }

  // Settling time: sampel terakhir yang keluar pita; settled di sampel sesudahnya
  let lastOut = -1;
  samples.forEach((s, i) => {
    if (Math.abs(s.pv - sp) > tol) lastOut = i;
  });
  const settlingTimeS = lastOut === samples.length - 1 ? null : (samples[lastOut + 1].t - startedAt) / 1000;

  // Steady-state error dari 10% akhir durasi sesi
  const tailFrom = endedAt - 0.1 * (endedAt - startedAt);
  const tail = samples.filter((s) => s.t >= tailFrom);
  const tailSamples = tail.length ? tail : [samples.at(-1)!];
  const avg = tailSamples.reduce((a, s) => a + s.pv, 0) / tailSamples.length;
  const steadyStateErrorPct = sp !== 0 ? (Math.abs(sp - avg) / Math.abs(sp)) * 100 : null;

  return {
    finalValue: samples.at(-1)!.pv,
    overshootPct,
    settlingTimeS,
    steadyStateErrorPct,
    status: settlingTimeS !== null ? 'stable' : 'not_stable',
  };
}

/** Rata-rata per bucket waktu (untuk interval 1m/5m/1h). */
export function bucketAvg<T extends { ts: Date }>(
  rows: T[],
  bucketMs: number,
  fields: (keyof T & string)[],
  groupBy?: keyof T & string,
) {
  const buckets = new Map<string, { ts: number; group: unknown; sum: number[]; n: number[] }>();
  for (const r of rows) {
    const start = Math.floor(r.ts.getTime() / bucketMs) * bucketMs;
    const group = groupBy ? r[groupBy] : undefined;
    const key = `${String(group)}|${start}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { ts: start, group, sum: fields.map(() => 0), n: fields.map(() => 0) }));
    fields.forEach((f, i) => {
      const v = r[f];
      if (typeof v === 'number') {
        b.sum[i] += v;
        b.n[i]++;
      }
    });
  }
  return [...buckets.values()].map((b) => ({
    ts: new Date(b.ts),
    ...(groupBy ? { [groupBy]: b.group } : {}),
    ...Object.fromEntries(fields.map((f, i) => [f, b.n[i] ? b.sum[i] / b.n[i] : null])),
  }));
}
