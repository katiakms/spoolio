export function salesTotal(prints) {
  return prints.reduce((sum, print) => sum + (print.sold === true && Number.isFinite(print.soldPrice) && print.soldPrice >= 0 ? print.soldPrice : 0), 0);
}

export function adjustPrintStock(filaments, previous, next) {
  const updated = filaments.map((filament) => ({ ...filament }));
  const previousFilament = previous && updated.find((filament) => filament.id === previous.filamentId);
  const missingPreviousFilament = Boolean(previous && !previousFilament);
  if (previous && next && previous.filamentId === next.filamentId && previous.billableGrams === next.billableGrams) {
    return { filaments: updated, missingPreviousFilament };
  }
  if (previousFilament) {
    if (!Number.isFinite(previous.billableGrams) || previous.billableGrams < 0 || !Number.isFinite(previousFilament.remainingKg)) {
      throw new Error("Não foi possível restaurar o estoque: o registro anterior contém valores inválidos.");
    }
    previousFilament.remainingKg += previous.billableGrams / 1000;
  }
  if (next) {
    const filament = updated.find((item) => item.id === next.filamentId);
    if (!filament) throw new Error("Selecione um filamento disponível para descontar o estoque.");
    if (!Number.isFinite(next.billableGrams) || next.billableGrams < 0 || !Number.isFinite(filament.remainingKg)) {
      throw new Error("Não foi possível ajustar o estoque: os valores informados são inválidos.");
    }
    const remaining = filament.remainingKg - next.billableGrams / 1000;
    if (remaining < -1e-9) throw new Error("Estoque insuficiente para essa impressão, incluindo as perdas.");
    filament.remainingKg = Math.max(0, remaining);
  }
  return { filaments: updated, missingPreviousFilament };
}
