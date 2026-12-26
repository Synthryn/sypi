/** This thread's CPU time in ms: a loaded machine stretches the wall clock, not the work. */
export function cpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
