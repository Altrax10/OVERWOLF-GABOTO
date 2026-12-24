/** Measures the recorder's real cost: average FPS with the replay buffer off, then on. */

const SETTLE_MS = 4000;
const SAMPLE_MS = 20000;

/** Overwolf sends the FPS under different names between versions. */
export function readFps(event) {
  const key = Object.keys(event ?? {}).find((k) => k.toLowerCase() === 'fps');
  const value = key ? Number(event[key]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

const average = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;

/**
 * @param {{setRecorder: (on: boolean) => Promise<void>, onStep: (step: string) => void, wait?: Function}} env
 * @returns {Promise<{success: boolean, off?: number, on?: number, error?: string}>}
 */
export async function measureFps(overwolf, { setRecorder, onStep, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const bench = overwolf.benchmarking;
  let samples = [];
  const listen = (event) => { const fps = readFps(event); if (fps) samples.push(fps); };
  const sample = async (on, step) => {
    onStep(step);
    await setRecorder(on);
    await wait(SETTLE_MS);
    samples = [];
    await wait(SAMPLE_MS);
    return samples;
  };
  const started = await new Promise((resolve) => bench.requestFpsInfo(500, resolve));
  if (!started.success) return { success: false, error: started.error ?? 'Overwolf tidak memberi data FPS' };
  bench.onFpsInfoReady.addListener(listen);
  try {
    const off = await sample(false, 'off');
    const on = await sample(true, 'on');
    if (off.length < 5 || on.length < 5) return { success: false, error: 'Data FPS kurang. Tetap di dalam game selama tes.' };
    return { success: true, off: average(off), on: average(on) };
  } finally {
    bench.onFpsInfoReady.removeListener(listen);
    bench.stopRequesting();
  }
}
