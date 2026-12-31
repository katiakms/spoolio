import { createUserWithEmailAndPassword, getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { collection, doc, getDoc, getDocs, getFirestore, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import firebaseConfig from "./firebase-config.js";

const DEFAULTS = {
  energyPrice: 0.9,
  powerWatts: 150,
  machineHourly: 1.5,
  packaging: 5,
  margin: 40,
  wastePercent: 5
};
const JOB_STATUS = {
  completed: "Concluída",
  cancelled: "Cancelada",
  error: "Erro",
  in_progress: "Em andamento",
  interrupted: "Interrompida",
  klippy_shutdown: "Interrompida",
  klippy_disconnect: "Interrompida"
};
const emptyData = () => ({ filaments: [], prints: [], printerJobs: [], printerAddress: "", settings: { ...DEFAULTS } });
const cloneData = (value) => JSON.parse(JSON.stringify(value));
const authScreen = document.getElementById("auth-screen");
const authForm = document.getElementById("auth-form");
const authStatus = document.getElementById("auth-status");
const firebaseSetup = document.getElementById("firebase-setup");
const hasFirebaseConfig = ["apiKey", "authDomain", "projectId", "appId"].every((key) => typeof firebaseConfig[key] === "string" && firebaseConfig[key].trim());
let auth = null;
let db = null;
let data = emptyData();
let currentUser = null;
let creatingAccount = false;
const persistedByUser = new Map();
const saveQueues = new Map();
let toastTimer;
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const numberFormat = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("pt-BR");

if (hasFirebaseConfig) {
  const firebaseApp = initializeApp(firebaseConfig);
  auth = getAuth(firebaseApp);
  db = getFirestore(firebaseApp);
  firebaseSetup.hidden = true;
  authForm.hidden = false;
} else {
  setAuthStatus("A configuração do Firebase está incompleta. Confira firebase-config.js.");
}

function setAuthStatus(message) {
  authStatus.textContent = message;
}

function friendlyAuthError(error) {
  const messages = {
    "auth/email-already-in-use": "Este e-mail já está cadastrado. Entre na sua conta.",
    "auth/invalid-credential": "E-mail ou senha incorretos.",
    "auth/invalid-email": "Informe um e-mail válido.",
    "auth/network-request-failed": "Sem conexão. Verifique a internet e tente novamente.",
    "auth/operation-not-allowed": "Ative o provedor E-mail/senha em Authentication no Firebase.",
    "auth/too-many-requests": "Muitas tentativas. Aguarde um pouco e tente novamente.",
    "auth/weak-password": "A senha precisa ter pelo menos 6 caracteres."
  };
  return messages[error.code] || `Não foi possível autenticar. (${error.code || "erro desconhecido"})`;
}

async function loadUserData(user) {
  const userPath = ["users", user.uid];
  const [filamentsSnapshot, printsSnapshot, jobsSnapshot, settingsSnapshot, printerSnapshot] = await Promise.all([
    getDocs(collection(db, ...userPath, "filaments")),
    getDocs(collection(db, ...userPath, "prints")),
    getDocs(collection(db, ...userPath, "printerJobs")),
    getDoc(doc(db, ...userPath, "settings", "current")),
    getDoc(doc(db, ...userPath, "settings", "printer"))
  ]);
  const loaded = {
    filaments: filamentsSnapshot.docs.map((item) => ({ ...item.data(), id: item.id })),
    prints: printsSnapshot.docs.map((item) => ({ ...item.data(), id: item.id })),
    printerJobs: jobsSnapshot.docs.map((item) => ({ ...item.data(), id: item.id })),
    printerAddress: printerSnapshot.exists() ? printerSnapshot.data().address : "",
    settings: { ...DEFAULTS, ...(settingsSnapshot.exists() ? settingsSnapshot.data() : {}) }
  };
  data = loaded;
  persistedByUser.set(user.uid, cloneData(loaded));
}

async function persistSnapshot(uid, snapshot) {
  const previous = persistedByUser.get(uid) || emptyData();
  const operations = [];
  for (const key of ["filaments", "prints", "printerJobs"]) {
    const collectionRef = collection(db, "users", uid, key);
    const oldItems = new Map(previous[key].map((item) => [item.id, item]));
    const newItems = new Map(snapshot[key].map((item) => [item.id, item]));
    for (const [id, item] of newItems) {
      if (JSON.stringify(item) !== JSON.stringify(oldItems.get(id))) {
        operations.push({ ref: doc(collectionRef, id), value: item });
      }
    }
    for (const id of oldItems.keys()) {
      if (!newItems.has(id)) operations.push({ ref: doc(collectionRef, id), value: null });
    }
  }
  if (JSON.stringify(snapshot.settings) !== JSON.stringify(previous.settings)) {
    operations.push({ ref: doc(db, "users", uid, "settings", "current"), value: snapshot.settings });
  }
  if (snapshot.printerAddress !== previous.printerAddress) {
    operations.push({ ref: doc(db, "users", uid, "settings", "printer"), value: { address: snapshot.printerAddress } });
  }
  for (let index = 0; index < operations.length; index += 450) {
    const batch = writeBatch(db);
    operations.slice(index, index + 450).forEach(({ ref, value }) => {
      if (value === null) batch.delete(ref);
      else batch.set(ref, value);
    });
    await batch.commit();
  }
  persistedByUser.set(uid, cloneData(snapshot));
}

async function saveData(submitButton) {
  if (!currentUser) {
    showToast("Entre na sua conta antes de salvar.");
    return false;
  }
  if (submitButton) submitButton.disabled = true;
  const uid = currentUser.uid;
  const snapshot = cloneData(data);
  const previousSave = saveQueues.get(uid) || Promise.resolve();
  const save = previousSave.then(() => persistSnapshot(uid, snapshot));
  saveQueues.set(uid, save.then(() => undefined, () => undefined));
  try {
    await save;
  } catch (error) {
    console.error("Não foi possível salvar os dados no Firebase.", error);
    showToast("Não foi possível salvar no Firebase. Verifique a conexão e as regras do Firestore.");
    return false;
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
  return true;
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!auth || !authForm.reportValidity()) return;
  const values = new FormData(authForm);
  const email = String(values.get("email") || "").trim();
  const password = String(values.get("password") || "");
  const submit = document.getElementById("auth-submit");
  const toggle = document.getElementById("auth-toggle");
  const isCreatingAccount = creatingAccount;
  submit.disabled = true;
  toggle.disabled = true;
  submit.textContent = isCreatingAccount ? "Criando conta..." : "Entrando...";
  setAuthStatus(isCreatingAccount ? "Criando sua conta..." : "Validando seu login...");
  try {
    if (isCreatingAccount) await createUserWithEmailAndPassword(auth, email, password);
    else await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    console.error("Falha na autenticação do Firebase.", error);
    setAuthStatus(friendlyAuthError(error));
  } finally {
    submit.disabled = false;
    toggle.disabled = false;
    submit.textContent = isCreatingAccount ? "Criar conta" : "Entrar";
  }
});

document.getElementById("auth-toggle").addEventListener("click", () => {
  creatingAccount = !creatingAccount;
  document.getElementById("auth-title").textContent = creatingAccount ? "Crie sua conta" : "Entre na sua oficina";
  document.getElementById("auth-description").textContent = creatingAccount
    ? "Sua conta salva seus materiais e impressões."
    : "Acesse suas impressões e materiais salvos.";
  document.getElementById("auth-submit").textContent = creatingAccount ? "Criar conta" : "Entrar";
  document.getElementById("auth-toggle").textContent = creatingAccount ? "Já tenho uma conta" : "Criar uma conta";
  authForm.elements.password.autocomplete = creatingAccount ? "new-password" : "current-password";
  setAuthStatus("");
});

document.getElementById("sign-out").addEventListener("click", async () => {
  try {
    await signOut(auth);
  } catch (error) {
    console.error("Não foi possível sair da conta Firebase.", error);
    showToast("Não foi possível sair da conta. Tente novamente.");
  }
});

if (auth) {
  onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    if (!user) {
      data = emptyData();
      authScreen.hidden = false;
      document.querySelector(".app-shell").hidden = true;
      setAuthStatus("");
      return;
    }
    setAuthStatus("Carregando seus dados...");
    try {
      await loadUserData(user);
      if (currentUser?.uid !== user.uid) return;
      document.getElementById("profile-email").textContent = user.email || "";
      render();
      setAuthStatus("");
      authScreen.hidden = true;
      document.querySelector(".app-shell").hidden = false;
    } catch (error) {
      console.error("Não foi possível carregar os dados do Firebase.", error);
      authScreen.hidden = false;
      document.querySelector(".app-shell").hidden = true;
      setAuthStatus("Não foi possível carregar seus dados. Confira as regras do Firestore e atualize a página.");
    }
  });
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
function filamentDetails(filament) { return [filament.brand, filament.notes].filter(Boolean).join(" · "); }
function findFilament(id) { return data.filaments.find((item) => item.id === id); }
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
      <td><div class="table-primary"><span class="material-chip">${escapeHtml((filament.name || "?").trim().charAt(0).toUpperCase())}</span><div><strong>${escapeHtml(filament.name)}</strong>      <small>${escapeHtml(filamentDetails(filament))}</small></div></div></td>
      <td><span class="stock-pill ${remaining < 0.1 ? "low" : ""}">${numberFormat.format(remaining)} kg</span></td>
            <td>${money(costPerGram)}/g</td><td>${money(filament.price)}</td><td>${filament.date ? dateLabel(filament.date) : "DD/MM/YYYY"}</td>
      <td><button class="table-action" data-delete-filament="${escapeHtml(filament.id)}" aria-label="Excluir ${escapeHtml(filament.name)}">Excluir</button></td>
    </tr>`;
  }).join("");
}

function overviewFilamentRows(filaments) {
  return filaments.map((filament) => {
    const remaining = Number(filament.remainingKg) || 0;
    const costPerGram = Number(filament.price) / (Number(filament.weightKg) * 1000);
    return `<tr>
      <td><div class="table-primary"><span class="material-chip">${escapeHtml((filament.name || "?").trim().charAt(0).toUpperCase())}</span><div><strong>${escapeHtml(filament.name)}</strong>      <small>${escapeHtml(filamentDetails(filament))}</small></div></div></td>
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
  renderPrinterJobs();
  document.getElementById("printer-form").elements.address.value = data.printerAddress;
  populateFilaments();
  populateSettings();
}

function renderPrinterJobs() {
  const jobs = data.printerJobs.slice().sort((a, b) => b.startTime - a.startTime);
  const rows = jobs.map((job) => {
    const temps = [job.nozzleTemp, job.bedTemp].map((temp) => temp ? `${numberFormat.format(temp)} °C` : "—").join(" / ");
    const used = job.grams === null ? "" : `≈ ${gramsLabel(job.grams)} · `;
    return `<tr>
      <td><strong>${escapeHtml(job.filename)}</strong></td>
      <td>${escapeHtml(JOB_STATUS[job.status] || job.status)}</td>
      <td>${dateFormat.format(new Date(job.startTime * 1000))}</td>
      <td>${numberFormat.format(job.printSeconds / 60)} min</td>
      <td>${used}${numberFormat.format(job.filamentMm / 1000)} m ${escapeHtml(job.filamentType)}</td>
      <td>${temps}</td>
    </tr>`;
  }).join("");
  document.getElementById("printer-table").innerHTML = jobs.length
    ? `<table class="data-table"><thead><tr><th>ARQUIVO</th><th>STATUS</th><th>DATA</th><th>TEMPO</th><th>FILAMENTO</th><th>BICO / MESA</th></tr></thead><tbody>${rows}</tbody></table>`
    : renderEmpty("Nada sincronizado ainda", "Informe o endereço da impressora e sincronize.", "▧");
}

function toPrinterJob(job) {
  const metadata = job.metadata || {};
  const filamentMm = Number(job.filament_used) || 0;
  const totalMm = Number(metadata.filament_total) || 0;
  const totalGrams = Number(metadata.filament_weight_total) || 0;
  return {
    // job_id restarts if the printer history is cleared, so it is not unique on its own.
    id: `${Math.round(job.start_time)}-${job.job_id}`,
    filename: String(job.filename || ""),
    status: String(job.status || ""),
    startTime: Number(job.start_time) || 0,
    printSeconds: Number(job.print_duration) || 0,
    filamentMm,
    grams: totalMm > 0 && totalGrams > 0 ? filamentMm * totalGrams / totalMm : null,
    filamentType: String(metadata.filament_type || ""),
    nozzleTemp: Number(metadata.first_layer_extr_temp) || 0,
    bedTemp: Number(metadata.first_layer_bed_temp) || 0
  };
}

async function fetchPrinterJobs(origin) {
  const jobs = [];
  const pageSize = 100;
  for (let start = 0; ; start += pageSize) {
    const options = { signal: AbortSignal.timeout(30000) };
    // Lets Chrome/Edge ask for local network access instead of blocking HTTP from an HTTPS page.
    if (location.protocol === "https:") options.targetAddressSpace = "local";
    const response = await fetch(`${origin}/server/history/list?limit=${pageSize}&start=${start}&order=desc`, options);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const page = (await response.json()).result.jobs;
    jobs.push(...page.map(toPrinterJob));
    if (page.length < pageSize) return jobs;
  }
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
    ? `<option value="">Selecione um filamento</option>${available.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.notes ? ` (${escapeHtml(item.notes)})` : ""} — ${numberFormat.format(item.remainingKg)} kg</option>`).join("")}`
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
  document.getElementById("filament-modal").showModal();
  form.elements.type.focus();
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

document.addEventListener("click", async (event) => {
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
    const previousFilaments = data.filaments;
    data.filaments = data.filaments.filter((item) => item.id !== filament.id);
    if (await saveData()) { render(); showToast("Filamento removido do estoque."); }
    else data.filaments = previousFilaments;
  }
});

document.getElementById("filament-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const type = String(values.get("type"));
  const color = String(values.get("color")).trim();
  const filament = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: `${type} ${color}`,
    type,
    color,
    brand: String(values.get("brand")).trim(),
    date: String(values.get("date")),
    notes: String(values.get("notes")).trim(),
    weightKg: Number(values.get("weight")),
    remainingKg: Number(values.get("weight")),
    price: Number(values.get("price"))
  };
  if (!type || !color || !filament.brand || filament.weightKg <= 0 || filament.price <= 0) return;
  data.filaments.push(filament);
  if (await saveData(form.querySelector('[type="submit"]'))) {
    render();
    document.getElementById("filament-modal").close();
    showToast("Filamento adicionado ao seu estoque.");
  } else data.filaments.pop();
});

document.getElementById("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const next = Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, Number(values.get(key))]));
  if (Object.values(next).some((value) => !Number.isFinite(value) || value < 0) || next.margin >= 100 || next.wastePercent > 100) {
    showToast("Confira os parâmetros: margem menor que 100% e perdas até 100%.");
    return;
  }
  const previousSettings = data.settings;
  data.settings = next;
  if (await saveData(form.querySelector('[type="submit"]'))) {
    render();
    showToast("Parâmetros salvos com sucesso.");
  } else data.settings = previousSettings;
});

document.getElementById("print-form").addEventListener("input", updatePrintPreview);
document.getElementById("print-form").addEventListener("change", updatePrintPreview);
document.getElementById("print-form").addEventListener("submit", async (event) => {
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
  const previousRemainingKg = filament.remainingKg;
  filament.remainingKg = Math.max(0, Number(filament.remainingKg) - calculation.billableGrams / 1000);
  data.prints.push(print);
  if (await saveData(form.querySelector('[type="submit"]'))) {
    render();
    document.getElementById("print-modal").close();
    navigate("prints");
    showToast(`Impressão registrada. Preço sugerido: ${money(print.salePrice)}.`);
  } else {
    filament.remainingKg = previousRemainingKg;
    data.prints.pop();
  }
});

const printerForm = document.getElementById("printer-form");
printerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const address = printerForm.elements.address.value.trim();
  const status = document.getElementById("printer-status");
  const button = printerForm.querySelector('[type="submit"]');
  const uid = currentUser?.uid;
  let origin;
  try {
    origin = new URL(/^https?:\/\//i.test(address) ? address : `http://${address}`).origin;
  } catch {
    status.textContent = "Endereço inválido.";
    return;
  }
  button.disabled = true;
  status.textContent = "Lendo a impressora...";
  try {
    const jobs = await fetchPrinterJobs(origin);
    if (currentUser?.uid !== uid) return;
    const previousAddress = data.printerAddress;
    const previousJobs = data.printerJobs;
    data.printerAddress = origin;
    data.printerJobs = [...new Map([...previousJobs, ...jobs].map((job) => [job.id, job])).values()];
    if (await saveData()) {
      renderPrinterJobs();
      status.textContent = `Sincronizado: ${jobs.length} ${jobs.length === 1 ? "trabalho" : "trabalhos"} na impressora.`;
    } else {
      data.printerJobs = previousJobs;
      data.printerAddress = previousAddress;
      status.textContent = "Li a impressora, mas não consegui salvar no Firebase.";
    }
  } catch (error) {
    console.error("Não foi possível ler a impressora.", error);
    status.textContent = `Não consegui acessar a impressora. Confira se ela está ligada e na mesma rede, se o navegador tem permissão para a rede local e se o moonraker.conf libera ${location.origin}.`;
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});
