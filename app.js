const STORAGE_KEY = "spoolio-data-v1";
const DEFAULTS = {
  energyPrice: 0.9,
  powerWatts: 150,
  machineHourly: 1.5,
  packaging: 5,
  margin: 40,
  wastePercent: 5
};
const emptyData = () => ({ filaments: [], prints: [], settings: { ...DEFAULTS } });
let data = loadData();
let toastTimer;
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const numberFormat = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("pt-BR");

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return emptyData();
    const parsed = JSON.parse(saved);
    if (!parsed || !Array.isArray(parsed.filaments) || !Array.isArray(parsed.prints)) throw new Error("Formato de dados inválido.");
    return {
      filaments: parsed.filaments,
      prints: parsed.prints,
      settings: { ...DEFAULTS, ...(parsed.settings || {}) }
    };
  } catch (error) {
    console.error("Não foi possível carregar os dados do Spoolio.", error);
    return emptyData();
  }
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (error) {
    console.error("Não foi possível salvar os dados do Spoolio.", error);
    showToast("Não foi possível salvar. Verifique o espaço disponível no navegador.");
    return false;
  }
  return true;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}
function money(value) { return currency.format(Number(value) || 0); }
function dateLabel(value) {
  if (!value) return "—";
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? "—" : dateFormat.format(date);
}
function gramsLabel(grams) { return `${numberFormat.format(grams)} g`; }
function findFilament(id) { return data.filaments.find((item) => item.id === id); }
function setToday() {
  const now = new Date();
  document.getElementById("today-label").textContent = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short", year: "numeric" }).format(now);
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 3000);
}

function renderEmpty(title, description, icon) {
  return `<div class="empty-state"><span class="empty-icon">${icon}</span><strong>${title}</strong><p>${description}</p></div>`;
}

function filamentRows(filaments) {
  return filaments.map((filament) => {
    const remaining = Number(filament.remainingKg) || 0;
    const weight = Number(filament.weightKg) || 0;
    const costPerGram = Number(filament.price) / weight / 1000;
    return `<tr>
      <td><div class="table-primary"><span class="material-chip">${escapeHtml((filament.name || "?").trim().charAt(0).toUpperCase())}</span><div><strong>${escapeHtml(filament.name)}</strong><small>${escapeHtml(filament.brand)}</small></div></div></td>
      <td><span class="stock-pill ${remaining < 0.1 ? "low" : ""}">${numberFormat.format(remaining)} kg</span></td>
      <td>${money(costPerGram)}/g</td><td>${money(filament.price)}</td><td>${dateLabel(filament.date)}</td>
      <td><button class="table-action" data-delete-filament="${escapeHtml(filament.id)}" aria-label="Excluir ${escapeHtml(filament.name)}">Excluir</button></td>
    </tr>`;
  }).join("");
}

function overviewFilamentRows(filaments) {
  return filaments.map((filament) => {
    const remaining = Number(filament.remainingKg) || 0;
    const costPerGram = Number(filament.price) / (Number(filament.weightKg) * 1000);
    return `<tr>
      <td><div class="table-primary"><span class="material-chip">${escapeHtml((filament.name || "?").trim().charAt(0).toUpperCase())}</span><div><strong>${escapeHtml(filament.name)}</strong><small>${escapeHtml(filament.brand)}</small></div></div></td>
      <td><span class="stock-pill ${remaining < 0.1 ? "low" : ""}">${numberFormat.format(remaining)} kg</span></td>
      <td>${money(costPerGram)}/g</td>
    </tr>`;
  }).join("");
}

function printRows(prints) {
  return prints.slice().reverse().map((print) => {
    const filament = findFilament(print.filamentId);
    return `<tr><td><div class="table-primary"><span class="material-chip">▧</span><div><strong>${escapeHtml(print.name)}</strong><small>${escapeHtml(filament ? filament.name : print.filamentName || "Filamento removido")}</small></div></div></td>
      <td>${dateLabel(print.date)}</td><td>${gramsLabel(print.grams)}</td><td>${numberFormat.format(print.hours)} h</td><td>${money(print.cost)}</td><td><strong>${money(print.salePrice)}</strong></td></tr>`;
  }).join("");
}

function render() {
  const stockKg = data.filaments.reduce((sum, item) => sum + (Number(item.remainingKg) || 0), 0);
  const totalCost = data.prints.reduce((sum, item) => sum + (Number(item.cost) || 0), 0);
  const totalRevenue = data.prints.reduce((sum, item) => sum + (Number(item.salePrice) || 0), 0);
  document.getElementById("nav-filament-count").textContent = data.filaments.length;
  document.getElementById("stat-stock").innerHTML = `${numberFormat.format(stockKg)} <small>kg</small>`;
  document.getElementById("stat-spools").textContent = `${data.filaments.length} ${data.filaments.length === 1 ? "filamento cadastrado" : "filamentos cadastrados"}`;
  document.getElementById("stat-prints").textContent = data.prints.length;
  document.getElementById("stat-revenue").textContent = money(totalRevenue);
  document.getElementById("stat-cost").textContent = money(totalCost);
  document.getElementById("overview-filaments").innerHTML = data.filaments.length
    ? `<table class="data-table"><thead><tr><th>MATERIAL</th><th>ESTOQUE</th><th>CUSTO / G</th></tr></thead><tbody>${overviewFilamentRows(data.filaments.slice(0, 4))}</tbody></table>`
    : renderEmpty("Seu estoque começa aqui", "Adicione seu primeiro rolo de filamento.", "◉");
  document.getElementById("overview-prints").innerHTML = data.prints.length
    ? `<table class="data-table"><thead><tr><th>PEÇA</th><th>DATA</th><th>MATERIAL</th><th>TEMPO</th><th>CUSTO</th><th>PREÇO SUGERIDO</th></tr></thead><tbody>${printRows(data.prints.slice(-5))}</tbody></table>`
    : renderEmpty("Nenhuma impressão por enquanto", "Quando calcular uma peça, ela aparece aqui.", "▧");

  document.getElementById("filament-summary").innerHTML = `
    <div class="summary-tile"><span>Peso disponível</span><strong>${numberFormat.format(stockKg)} kg</strong></div>
    <div class="summary-tile"><span>Tipos de filamento</span><strong>${data.filaments.length}</strong></div>
    <div class="summary-tile"><span>Valor investido em rolos</span><strong>${money(data.filaments.reduce((sum, item) => sum + (Number(item.price) || 0), 0))}</strong></div>`;
  document.getElementById("filament-table").innerHTML = data.filaments.length
    ? `<table class="data-table"><thead><tr><th>MATERIAL</th><th>ESTOQUE</th><th>CUSTO / G</th><th>PREÇO DO ROLO</th><th>COMPRA</th><th></th></tr></thead><tbody>${filamentRows(data.filaments)}</tbody></table>`
    : renderEmpty("Nenhum material cadastrado", "Adicione um filamento para acompanhar estoque e custo por grama.", "◉");
  document.getElementById("prints-table").innerHTML = data.prints.length
    ? `<table class="data-table"><thead><tr><th>PEÇA</th><th>DATA</th><th>MATERIAL</th><th>TEMPO</th><th>CUSTO</th><th>PREÇO SUGERIDO</th></tr></thead><tbody>${printRows(data.prints)}</tbody></table>`
    : renderEmpty("Seu histórico está vazio", "Registre uma impressão para ver custos e preços sugeridos.", "▧");
  populateFilaments();
  populateSettings();
}

function navigate(view) {
  const titles = { overview: "Visão geral", filaments: "Filamentos", prints: "Impressões", settings: "Parâmetros" };
  document.querySelectorAll(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${view}`));
  document.querySelectorAll(".nav-link[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  document.getElementById("breadcrumb-current").textContent = titles[view] || titles.overview;
}

function populateSettings() {
  const form = document.getElementById("settings-form");
  Object.entries(data.settings).forEach(([name, value]) => {
    if (form.elements[name]) form.elements[name].value = value;
  });
}

function populateFilaments() {
  const select = document.getElementById("print-filament");
  const previous = select.value;
  const available = data.filaments.filter((item) => Number(item.remainingKg) > 0);
  select.innerHTML = available.length
    ? `<option value="">Selecione um filamento</option>${available.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} — ${numberFormat.format(item.remainingKg)} kg</option>`).join("")}`
    : `<option value="">Cadastre um filamento com estoque disponível</option>`;
  if (available.some((item) => item.id === previous)) select.value = previous;
  document.getElementById("save-print").disabled = available.length === 0;
  document.getElementById("save-print").title = available.length ? "" : "Cadastre um filamento antes de registrar a impressão.";
}

function calculatePrint({ grams, hours, filamentId, packaging, margin }) {
  const filament = findFilament(filamentId);
  if (!filament) return null;
  const settings = data.settings;
  const billableGrams = grams * (1 + Number(settings.wastePercent) / 100);
  const material = billableGrams * Number(filament.price) / (Number(filament.weightKg) * 1000);
  const energy = hours * Number(settings.powerWatts) / 1000 * Number(settings.energyPrice);
  const machine = hours * Number(settings.machineHourly);
  const total = material + energy + machine + packaging;
  const salePrice = total / (1 - margin / 100);
  return { material, energy, machine, total, salePrice, profit: salePrice - total, billableGrams };
}

function readPrintForm() {
  const form = document.getElementById("print-form");
  const values = new FormData(form);
  return {
    name: String(values.get("name") || "").trim(),
    filamentId: String(values.get("filamentId") || ""),
    grams: Number(values.get("grams")),
    hours: Number(values.get("hours")),
    packaging: Number(values.get("packaging")),
    margin: Number(values.get("margin"))
  };
}

function updatePrintPreview() {
  const values = readPrintForm();
  const calculation = calculatePrint(values);
  const hasInputs = values.filamentId && values.grams > 0 && values.hours > 0 && Number.isFinite(values.packaging) && values.packaging >= 0 && values.margin >= 0 && values.margin < 100;
  const showValue = (id, value) => { document.getElementById(id).textContent = money(value); };
  if (!calculation || !hasInputs) {
    ["live-material", "live-energy", "live-machine", "live-packaging", "live-total", "live-price", "live-profit"].forEach((id) => showValue(id, 0));
    document.getElementById("live-cost").textContent = "Preencha os dados";
    document.getElementById("live-material-info").textContent = "";
    document.getElementById("live-energy-info").textContent = "";
    document.getElementById("live-machine-info").textContent = "";
    document.getElementById("live-margin-label").textContent = "Com margem de 0%";
    return;
  }
  showValue("live-material", calculation.material);
  showValue("live-energy", calculation.energy);
  showValue("live-machine", calculation.machine);
  showValue("live-packaging", values.packaging);
  showValue("live-total", calculation.total);
  showValue("live-price", calculation.salePrice);
  showValue("live-profit", calculation.profit);
  document.getElementById("live-cost").textContent = "Cálculo atualizado";
  document.getElementById("live-material-info").textContent = `(${numberFormat.format(calculation.billableGrams)} g com perdas)`;
  document.getElementById("live-energy-info").textContent = `(${numberFormat.format(values.hours)} h × ${data.settings.powerWatts} W)`;
  document.getElementById("live-machine-info").textContent = `(${numberFormat.format(values.hours)} h)`;
  document.getElementById("live-margin-label").textContent = `Com margem de ${numberFormat.format(values.margin)}%`;
}

function openFilamentModal() {
  const form = document.getElementById("filament-form");
  form.reset();
  form.elements.date.value = new Date().toISOString().slice(0, 10);
  document.getElementById("filament-modal").showModal();
  form.elements.name.focus();
}
function openPrintModal() {
  if (!data.filaments.some((item) => Number(item.remainingKg) > 0)) {
    showToast("Adicione um filamento com estoque antes de calcular uma impressão.");
    navigate("filaments");
    return;
  }
  const form = document.getElementById("print-form");
  form.reset();
  form.elements.packaging.value = data.settings.packaging;
  form.elements.margin.value = data.settings.margin;
  populateFilaments();
  updatePrintPreview();
  document.getElementById("print-modal").showModal();
  form.elements.name.focus();
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  if (target.dataset.view) navigate(target.dataset.view);
  if (target.dataset.navigate) navigate(target.dataset.navigate);
  if (target.dataset.action === "new-filament") openFilamentModal();
  if (target.dataset.action === "new-print") openPrintModal();
  if (target.hasAttribute("data-close")) target.closest("dialog").close();
  if (target.dataset.deleteFilament) {
    const filament = findFilament(target.dataset.deleteFilament);
    if (!filament) return;
    const used = data.prints.some((print) => print.filamentId === filament.id);
    const message = used
      ? `Excluir "${filament.name}" do estoque? Impressões já registradas serão mantidas.`
      : `Excluir "${filament.name}" do estoque?`;
    if (!window.confirm(message)) return;
    data.filaments = data.filaments.filter((item) => item.id !== filament.id);
    if (saveData()) { render(); showToast("Filamento removido do estoque."); }
  }
});

document.getElementById("filament-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const filament = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: String(values.get("name")).trim(),
    brand: String(values.get("brand")).trim(),
    date: String(values.get("date")),
    weightKg: Number(values.get("weight")),
    remainingKg: Number(values.get("weight")),
    price: Number(values.get("price"))
  };
  if (!filament.name || !filament.brand || filament.weightKg <= 0 || filament.price <= 0) return;
  data.filaments.push(filament);
  if (saveData()) {
    render();
    document.getElementById("filament-modal").close();
    showToast("Filamento adicionado ao seu estoque.");
  }
});

document.getElementById("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const next = Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, Number(values.get(key))]));
  if (Object.values(next).some((value) => !Number.isFinite(value) || value < 0) || next.margin >= 100 || next.wastePercent > 100) {
    showToast("Confira os parâmetros: margem menor que 100% e perdas até 100%.");
    return;
  }
  data.settings = next;
  if (saveData()) {
    render();
    showToast("Parâmetros salvos com sucesso.");
  }
});

document.getElementById("print-form").addEventListener("input", updatePrintPreview);
document.getElementById("print-form").addEventListener("change", updatePrintPreview);
document.getElementById("print-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = readPrintForm();
  const filament = findFilament(values.filamentId);
  if (!filament) {
    showToast("Selecione um filamento disponível.");
    return;
  }
  const calculation = calculatePrint(values);
  if (!calculation || !Number.isFinite(calculation.salePrice)) {
    showToast("Não foi possível calcular. Confira os valores informados.");
    return;
  }
  if (calculation.billableGrams > Number(filament.remainingKg) * 1000) {
    showToast(`Estoque insuficiente. Disponível: ${numberFormat.format(Number(filament.remainingKg) * 1000)} g, incluindo as perdas.`);
    return;
  }
  const print = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: values.name,
    filamentId: filament.id,
    filamentName: filament.name,
    grams: values.grams,
    hours: values.hours,
    packaging: values.packaging,
    margin: values.margin,
    date: new Date().toISOString().slice(0, 10),
    materialCost: calculation.material,
    energyCost: calculation.energy,
    machineCost: calculation.machine,
    cost: calculation.total,
    salePrice: calculation.salePrice,
    profit: calculation.profit,
    billableGrams: calculation.billableGrams
  };
  filament.remainingKg = Math.max(0, Number(filament.remainingKg) - calculation.billableGrams / 1000);
  data.prints.push(print);
  if (saveData()) {
    render();
    document.getElementById("print-modal").close();
    navigate("prints");
    showToast(`Impressão registrada. Preço sugerido: ${money(print.salePrice)}.`);
  }
});

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});

setToday();
render();
