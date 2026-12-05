export const cleanNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 4294967295 ? value : null;
export function batteryHealth(battery) {
  if (!battery || battery.capacityRelative === true) return null;
  const design=cleanNumber(battery.designMWh), full=cleanNumber(battery.fullMWh);
  return design>0 && full>0 ? full/design*100 : null;
}
export function cpuUsage(current, previous) {
  const cores = current.map((cpu, i) => {
    const old = previous[i];
    if (!old) return 0;
    const total = Object.values(cpu.times).reduce((a,b) => a+b,0) - Object.values(old.times).reduce((a,b) => a+b,0);
    return total > 0 ? Math.max(0,Math.min(100,(1-(cpu.times.idle-old.times.idle)/total)*100)) : 0;
  });
  return {percent:cores.reduce((a,b)=>a+b,0)/(cores.length || 1), cores};
}
export function networkRates(current, previous) {
  const result = { download:null, upload:null, adapters:current?.adapters || [], totalReceived:current?.received ?? null, totalSent:current?.sent ?? null };
  if (!current || !previous) return result;
  const elapsed = (current.time - previous.time) / 1000;
  const signature = (x) => (x.adapters || []).map(a=>a.id).sort().join('|');
  if (elapsed <= 0 || elapsed > 15 || signature(current) !== signature(previous)) return result;
  if (current.received < previous.received || current.sent < previous.sent) return result;
  return {...result,download:(current.received-previous.received)/elapsed,upload:(current.sent-previous.sent)/elapsed};
}
