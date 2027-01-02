import test from "node:test";
import assert from "node:assert/strict";
import { printerObjectNames, printerReadings, summarizePrinterJobs } from "./printer-dashboard.mjs";

test("seleciona objetos disponíveis para monitoramento", () => {
  assert.deepEqual(printerObjectNames(["print_stats", "extruder", "temperature_sensor chamber", "fan_generic aux", "filament_switch_sensor runout", "configfile", "idle_timeout"]), [
    "print_stats", "extruder", "temperature_sensor chamber", "fan_generic aux", "filament_switch_sensor runout"
  ]);
});

test("preserva leituras zero e indica sensor sem informação", () => {
  assert.deepEqual(printerReadings({
    extruder: { temperature: 0, target: 0 },
    fan: { speed: 0 },
    "filament_switch_sensor runout": { enabled: true },
    "temperature_sensor chamber": { temperature: 34.2 }
  }), [
    { label: "Bico", type: "temperature", value: 0, target: 0 },
    { label: "Ventilador da peça", type: "fan", value: 0 },
    { label: "filament switch sensor runout", type: "filament", value: null, enabled: true },
    { label: "temperature sensor chamber", type: "temperature", value: 34.2, target: null }
  ]);
});

test("totaliza apenas dados registrados do histórico", () => {
  assert.deepEqual(summarizePrinterJobs([
    { status: "completed", printSeconds: 3600, filamentMm: 1250 },
    { status: "cancelled", printSeconds: 300, filamentMm: 0 },
    { status: "error", printSeconds: null }
  ]), { count: 3, completed: 1, seconds: 3900, filamentMm: 1250 });
});
