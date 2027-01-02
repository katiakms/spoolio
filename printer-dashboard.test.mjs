import test from "node:test";
import assert from "node:assert/strict";
import { fetchPrinterFiles, printerObjectNames, printerReadings, summarizePrinterJobs } from "./printer-dashboard.mjs";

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

test("lista arquivos de subpastas e consulta os metadados de cada um", async () => {
  const requests = [];
  let initialPaths;
  const result = await fetchPrinterFiles("http://printer", async (url) => {
    requests.push(url);
    if (url.includes("/files/list")) return [{ path: "pasta/peca 1.gcode", modified: 10 }, { path: "outra.gcode", modified: 20 }];
    return { estimated_time: 300, filament_total: 1500 };
  }, (files) => { initialPaths = files.map((file) => file.path); }, () => true);
  assert.deepEqual(initialPaths, ["outra.gcode", "pasta/peca 1.gcode"]);
  assert.equal(result.files.length, 2);
  assert.equal(result.files[1].metadata.filament_total, 1500);
  assert.ok(requests.some((url) => url.includes("pasta%2Fpeca%201.gcode")));
  assert.equal(result.failed, 0);
});

test("mantém a lista e informa falhas parciais de metadados", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await fetchPrinterFiles("http://printer", async (url) => {
      if (url.includes("/files/list")) return [{ path: "a.gcode" }, { path: "b.gcode" }];
      if (url.endsWith("a.gcode")) throw new Error("Falha");
      return {};
    }, () => {}, () => true);
    assert.equal(result.files.length, 2);
    assert.equal(result.files[0].metadata, null);
    assert.equal(result.failed, 1);
  } finally {
    console.error = originalError;
  }
});

test("rejeita lista inválida sem apresentar arquivos incompletos", async () => {
  await assert.rejects(fetchPrinterFiles("http://printer", async () => [{ filename: "sem-caminho" }], () => {}, () => true), /Lista de arquivos inválida/);
});
