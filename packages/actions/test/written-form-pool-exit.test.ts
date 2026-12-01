import { expect, test } from "bun:test";

// A command that only warms the pool (the API at boot, the migrate command) must not be held open by the pool's own timers.
test.serial("a script that only warms the pool exits without waiting for the pool's timers", async () => {
  const entry = new URL("../src/index.ts", import.meta.url).pathname;
  const warmScript = `import { warmWrittenFormPool } from ${JSON.stringify(entry)}; await warmWrittenFormPool(); console.log("warmed");`;
  const idleScript = `import ${JSON.stringify(entry)}; console.log("idle");`;
  const run = async (script: string) => {
    const started = performance.now();
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return { seconds: (performance.now() - started) / 1000, code, out: out.trim() };
  };
  // Process start and module load dominate both runs and swing with machine load, so the two scripts alternate and each is judged by its fastest run: a fixed wait inside the warm-up shows in every warm run, load noise does not.
  const warm: number[] = [];
  const idle: number[] = [];
  for (let round = 0; round < 3; round++) {
    const idled = await run(idleScript);
    const warmed = await run(warmScript);
    expect({ code: warmed.code, out: warmed.out }).toEqual({ code: 0, out: "warmed" });
    idle.push(idled.seconds);
    warm.push(warmed.seconds);
  }
  // Warming starts seven worker threads, which costs more than a second over an idle start on two busy cores (the CI runner), so the bound is not that cost: a timer the pool leaves referenced holds the process for its own length, 5 s (the arm fallback) or 10 s (a warm job's timeout), and the bound sits under both.
  expect(Math.min(...warm) - Math.min(...idle)).toBeLessThan(4);
}, 60_000);
