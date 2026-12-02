import { describe, expect, it } from 'vitest';
import { AckPayload, CmdPayload, CommandBody, KontrolPayload, parseTopic, SensorPayload, StatusPayload, classify, DEFAULT_THRESHOLDS } from '../src/index.ts';

describe('schema payload', () => {
  it('sensor valid, boleh null', () => {
    expect(SensorPayload.safeParse({ seq: 1, ts: 1764688800123, ph: 7.42, suhu: null, do: 5.6 }).success).toBe(true);
  });
  it('sensor tanpa seq / ts negatif ditolak', () => {
    expect(SensorPayload.safeParse({ ts: 1, ph: 7, suhu: 28, do: 5 }).success).toBe(false);
    expect(SensorPayload.safeParse({ seq: 1, ts: -5, ph: 7, suhu: 28, do: 5 }).success).toBe(false);
    expect(SensorPayload.safeParse({ seq: 1, ts: 1, ph: '7', suhu: 28, do: 5 }).success).toBe(false);
  });
  it('kontrol: param dan mode harus dari enum', () => {
    const loop = { param: 'ph', sp: 7.5, pv: 7.4, e: 0.1, de: 0, kp: 1, ki: 0, kd: 0, u: 20 };
    expect(KontrolPayload.safeParse({ seq: 1, ts: 1, mode: 'auto', metode: 'pid', loops: [loop] }).success).toBe(true);
    expect(KontrolPayload.safeParse({ seq: 1, ts: 1, mode: 'otomatis', metode: 'pid', loops: [loop] }).success).toBe(false);
    expect(KontrolPayload.safeParse({ seq: 1, ts: 1, mode: 'auto', metode: 'pid', loops: [{ ...loop, u: 150 }] }).success).toBe(false);
  });
  it('status online dan Last Will', () => {
    expect(StatusPayload.safeParse({ online: true, ts: 1, fw: '1.0.0', rssi: -58 }).success).toBe(true);
    expect(StatusPayload.safeParse({ online: false }).success).toBe(true);
    expect(StatusPayload.safeParse({ online: true }).success).toBe(false); // online wajib ada ts
  });
  it('ack: msg default kosong', () => {
    expect(AckPayload.parse({ id: 'x', ok: true, ts: 1 }).msg).toBe('');
  });
  it('command body sesuai type', () => {
    expect(CommandBody.safeParse({ type: 'set_mode', data: { mode: 'manual' } }).success).toBe(true);
    expect(CommandBody.safeParse({ type: 'set_mode', data: { mode: 'x' } }).success).toBe(false);
    expect(CommandBody.safeParse({ type: 'override', data: { aktuator: 'aerator', value: 46 } }).success).toBe(true);
    expect(CommandBody.safeParse({ type: 'override', data: { aktuator: 'heater', value: 46 } }).success).toBe(false);
    expect(CommandBody.safeParse({ type: 'reboot', data: {} }).success).toBe(true);
    expect(CommandBody.safeParse({ type: 'hapus_semua', data: {} }).success).toBe(false);
    expect(CmdPayload.safeParse({ id: 'a', ts: 1, type: 'set_setpoint', data: { param: 'do', sp: 5 } }).success).toBe(true);
  });
  it('parseTopic', () => {
    expect(parseTopic('kolam/01/sensor')).toEqual({ deviceId: '01', kind: 'sensor' });
    expect(parseTopic('kolam/01/lain')).toBeNull();
    expect(parseTopic('kolam/01/sensor/x')).toBeNull();
  });
  it('classify aman/waspada/bahaya', () => {
    const t = DEFAULT_THRESHOLDS.ph;
    expect(classify(7.5, t)).toBe('aman');
    expect(classify(6.8, t)).toBe('waspada');
    expect(classify(6.2, t)).toBe('bahaya');
    expect(classify(null, t)).toBeNull();
  });
});
