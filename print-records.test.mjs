import test from "node:test";
import assert from "node:assert/strict";
import { adjustPrintStock, salesTotal } from "./print-records.mjs";

test("recalcula estoque ao editar, trocar filamento e excluir uma impressão", () => {
  const filaments = [{ id: "a", remainingKg: 0.8 }, { id: "b", remainingKg: 0.5 }];
  const old = { filamentId: "a", billableGrams: 200 };
  assert.equal(adjustPrintStock(filaments, old, { filamentId: "a", billableGrams: 300 }).filaments[0].remainingKg, 0.7);
  const changed = adjustPrintStock(filaments, old, { filamentId: "b", billableGrams: 100 }).filaments;
  assert.equal(changed[0].remainingKg, 1);
  assert.equal(changed[1].remainingKg, 0.4);
  assert.equal(adjustPrintStock(filaments, old, null).filaments[0].remainingKg, 1);
  assert.equal(filaments[0].remainingKg, 0.8);
});

test("impede estoque insuficiente e permite exclusão com filamento removido", () => {
  assert.throws(() => adjustPrintStock([{ id: "a", remainingKg: 0.1 }], null, { filamentId: "a", billableGrams: 101 }), /Estoque insuficiente/);
  const removed = { filamentId: "removido", billableGrams: 100 };
  assert.equal(adjustPrintStock([], removed, null).missingPreviousFilament, true);
  assert.equal(adjustPrintStock([], removed, { ...removed }).missingPreviousFilament, true);
  const replacement = adjustPrintStock([{ id: "b", remainingKg: 0.5 }], removed, { filamentId: "b", billableGrams: 100 });
  assert.equal(replacement.missingPreviousFilament, true);
  assert.equal(replacement.filaments[0].remainingKg, 0.4);
});

test("faturamento inclui somente valor cobrado em impressões vendidas", () => {
  assert.equal(salesTotal([{ salePrice: 100 }, { sold: false, soldPrice: 30 }, { sold: true, soldPrice: 45 }, { sold: true, soldPrice: 0 }]), 45);
});
