const OBJECTS = new Set(["webhooks", "print_stats", "virtual_sdcard", "display_status", "toolhead", "gcode_move", "extruder", "heater_bed", "fan"]);
const PREFIXES = ["extruder", "temperature_sensor ", "temperature_fan ", "heater_generic ", "fan_generic ", "heater_fan ", "controller_fan ", "filament_switch_sensor ", "filament_motion_sensor "];

export function printerObjectNames(objects) {
  return objects.filter((name) => typeof name === "string" && (OBJECTS.has(name) || PREFIXES.some((prefix) => name.startsWith(prefix))));
}

export function summarizePrinterJobs(jobs) {
  return {
    count: jobs.length,
    completed: jobs.filter((job) => job.status === "completed").length,
    seconds: jobs.reduce((sum, job) => sum + (Number.isFinite(job.printSeconds) ? job.printSeconds : 0), 0),
    filamentMm: jobs.reduce((sum, job) => sum + (Number.isFinite(job.filamentMm) ? job.filamentMm : 0), 0)
  };
}

export function printerReadings(status) {
  const readings = [];
  for (const [name, object] of Object.entries(status)) {
    if (!object || typeof object !== "object") continue;
    const label = name === "extruder" ? "Bico" : name === "heater_bed" ? "Mesa" : name === "fan" ? "Ventilador da peça" : name.replace(/_/g, " ");
    if (Number.isFinite(object.temperature)) {
      readings.push({ label, type: "temperature", value: object.temperature, target: Number.isFinite(object.target) ? object.target : null });
    }
    if (Number.isFinite(object.speed) && (name === "fan" || /^(temperature_fan|fan_generic|heater_fan|controller_fan) /.test(name))) {
      readings.push({ label, type: "fan", value: object.speed });
    }
    if (/^filament_(switch|motion)_sensor /.test(name)) {
      readings.push({ label, type: "filament", value: typeof object.filament_detected === "boolean" ? object.filament_detected : null, enabled: object.enabled });
    }
  }
  return readings;
}
