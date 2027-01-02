import { createUserWithEmailAndPassword, getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { collection, doc, getDoc, getDocs, getFirestore, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import firebaseConfig from "./firebase-config.js";
import { fetchPrinterFiles, printerObjectNames, printerReadings, summarizePrinterJobs } from "./printer-dashboard.mjs";
import { adjustPrintStock, salesTotal } from "./print-records.mjs";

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
let editingFilamentId = null;
let editingPrintId = null;
let recordMutationPending = false;
let printerMonitorTimer;
let printerMonitorGeneration = 0;
let printerFilesGeneration = 0;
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
      stopPrinterMonitoring();
      stopPrinterFiles();
      data = emptyData();
      document.getElementById("printer-live-data").innerHTML = "";
      document.getElementById("printer-live-status").textContent = "";
      document.getElementById("printer-status").textContent = "";
      document.getElementById("printer-files-table").innerHTML = "";
      document.getElementById("printer-files-status").textContent = "";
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
      startPrinterMonitoring();
      loadPrinterFiles();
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
            <td>${money(costPerGram)}/g</td><td>${money(filament.price)}</td><td>${dateLabel(filament.date)}</td>
      <td class="table-actions"><button class="table-action" data-edit-filament="${escapeHtml(filament.id)}" aria-label="Editar ${escapeHtml(filament.name)}">Editar</button><button class="table-action" data-delete-filament="${escapeHtml(filament.id)}" aria-label="Excluir ${escapeHtml(filament.name)}">Excluir</button></td>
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

function printRows(prints, editable = false) {
  return prints.slice().reverse().map((print) => {
    const filament = findFilament(print.filamentId);
    return `<tr><td><div class="table-primary"><span class="material-chip">▧</span><div><strong>${escapeHtml(print.name)}</strong><small>${escapeHtml(filament ? filament.name : print.filamentName || "Filamento removido")}</small></div></div></td>
      <td>${dateLabel(print.date)}</td><td>${gramsLabel(print.grams)}</td><td>${numberFormat.format(print.hours)} h</td><td>${money(print.cost)}</td><td><strong>${money(print.salePrice)}</strong></td>
      ${editable ? `<td>${print.sold === true && Number.isFinite(print.soldPrice) ? `Vendida · ${money(print.soldPrice)}` : "Não vendida"}</td><td class="table-actions"><button class="table-action" data-edit-print="${escapeHtml(print.id)}" aria-label="Editar ${escapeHtml(print.name)}">Editar</button><button class="table-action" data-delete-print="${escapeHtml(print.id)}" aria-label="Excluir ${escapeHtml(print.name)}">Excluir</button></td>` : ""}</tr>`;
  }).join("");
}

function render() {
  const stockKg = data.filaments.reduce((sum, item) => sum + (Number(item.remainingKg) || 0), 0);
  const totalCost = data.prints.reduce((sum, item) => sum + (Number(item.cost) || 0), 0);
  const totalRevenue = salesTotal(data.prints);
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
    ? `<table class="data-table"><thead><tr><th>PEÇA</th><th>DATA</th><th>MATERIAL</th><th>TEMPO</th><th>CUSTO</th><th>PREÇO SUGERIDO</th><th>VENDA</th><th></th></tr></thead><tbody>${printRows(data.prints, true)}</tbody></table>`
    : renderEmpty("Seu histórico está vazio", "Registre uma impressão para ver custos e preços sugeridos.", "▧");
  renderPrinterJobs();
  document.getElementById("printer-form").elements.address.value = data.printerAddress;
  populateFilaments();
  populateSettings();
}

function renderPrinterJobs() {
  const summary = summarizePrinterJobs(data.printerJobs);
  document.getElementById("printer-summary").innerHTML = `
    <div class="printer-metrics">
      <div class="summary-tile"><span>Trabalhos salvos</span><strong>${summary.count}</strong></div>
      <div class="summary-tile"><span>Concluídos</span><strong>${summary.completed}</strong></div>
      <div class="summary-tile"><span>Tempo impresso registrado</span><strong>${numberFormat.format(summary.seconds / 3600)} h</strong></div>
      <div class="summary-tile"><span>Filamento registrado</span><strong>${numberFormat.format(summary.filamentMm / 1000)} m</strong></div>
    </div>`;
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
    ? `<table class="data-table"><thead><tr><th>ARQUIVO</th><th>STATUS</th><th>DATA</th><th>TEMPO IMPRESSO</th><th>FILAMENTO</th><th>1ª CAMADA: BICO / MESA</th></tr></thead><tbody>${rows}</tbody></table>`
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
    const result = await fetchPrinterResult(`${origin}/server/history/list?limit=${pageSize}&start=${start}&order=desc`);
    const page = result.jobs;
    if (!Array.isArray(page)) throw new Error("Histórico inválido retornado pelo Moonraker.");
    jobs.push(...page.map(toPrinterJob));
    if (page.length < pageSize) return jobs;
  }
}

async function fetchPrinterResult(url) {
  const options = { signal: AbortSignal.timeout(30000) };
  if (location.protocol === "https:") options.targetAddressSpace = "local";
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!body.result || typeof body.result !== "object") throw new Error("Resposta inválida do Moonraker.");
  return body.result;
}

function renderPrinterFiles(files) {
  const rows = files.map((file) => {
    const metadata = file.metadata || {};
    const seconds = Number.isFinite(metadata.estimated_time) && metadata.estimated_time >= 0 ? Math.round(metadata.estimated_time) : null;
    const durationParts = seconds === null ? [] : [
      Math.floor(seconds / 3600) ? `${Math.floor(seconds / 3600)} h` : "",
      Math.floor(seconds % 3600 / 60) ? `${Math.floor(seconds % 3600 / 60)} min` : "",
      seconds % 60 ? `${seconds % 60} s` : ""
    ].filter(Boolean);
    const duration = seconds === null ? "—" : durationParts.join(" ") || "0 s";
    const length = metadata.filament_total;
    const weight = metadata.filament_weight_total;
    const parts = [];
    if (Number.isFinite(length) && length >= 0) parts.push(length >= 1000 ? `${numberFormat.format(length / 1000)} m` : `${numberFormat.format(length)} mm`);
    if (Number.isFinite(weight) && weight >= 0) parts.push(gramsLabel(weight));
    if (typeof metadata.filament_type === "string" && metadata.filament_type) parts.push(metadata.filament_type);
    const modified = Number.isFinite(file.modified) ? new Date(file.modified * 1000) : null;
    const date = modified && !Number.isNaN(modified.getTime()) ? dateFormat.format(modified) : "—";
    return `<tr><td><strong>${escapeHtml(file.path)}</strong></td><td>${date}</td><td>${duration}</td><td>${escapeHtml(parts.join(" · ") || "—")}</td></tr>`;
  }).join("");
  document.getElementById("printer-files-table").innerHTML = files.length
    ? `<table class="data-table"><thead><tr><th>ARQUIVO</th><th>MODIFICADO</th><th>TEMPO ESTIMADO</th><th>MATERIAL ESTIMADO</th></tr></thead><tbody>${rows}</tbody></table>`
    : renderEmpty("Nenhum arquivo encontrado", "Não há arquivos G-code disponíveis na impressora.", "▧");
}

function stopPrinterFiles() {
  printerFilesGeneration += 1;
}

async function loadPrinterFiles() {
  stopPrinterFiles();
  if (!currentUser || !document.getElementById("view-printer").classList.contains("active")) return;
  const status = document.getElementById("printer-files-status");
  const table = document.getElementById("printer-files-table");
  table.innerHTML = "";
  if (!data.printerAddress) {
    status.textContent = "Conecte a impressora para consultar seus arquivos.";
    return;
  }
  const generation = printerFilesGeneration;
  const uid = currentUser.uid;
  const isCurrent = () => generation === printerFilesGeneration && currentUser?.uid === uid;
  status.textContent = "Buscando arquivos da impressora...";
  try {
    const result = await fetchPrinterFiles(data.printerAddress, fetchPrinterResult, (files) => {
      renderPrinterFiles(files);
      status.textContent = `Encontrados ${files.length} arquivos. Buscando estimativas de tempo e material...`;
    }, isCurrent);
    if (!isCurrent()) return;
    renderPrinterFiles(result.files);
    status.textContent = result.failed
      ? `${result.files.length} arquivos encontrados; não foi possível ler os detalhes de ${result.failed}.`
      : `${result.files.length} ${result.files.length === 1 ? "arquivo encontrado" : "arquivos encontrados"}.`;
  } catch (error) {
    if (!isCurrent()) return;
    console.error("Não foi possível ler os arquivos da impressora.", error);
    table.innerHTML = "";
    status.textContent = "Não consegui buscar os arquivos. Verifique a conexão e se o Moonraker permite acesso aos arquivos G-code.";
  }
}

document.getElementById("printer-files-refresh").addEventListener("click", loadPrinterFiles);

function renderPrinterLive(status) {
  const stats = status.print_stats || {};
  const webhooks = status.webhooks || {};
  const states = { standby: "Em espera", printing: "Imprimindo", paused: "Pausada", complete: "Concluída", error: "Erro", ready: "Pronta", startup: "Iniciando", shutdown: "Interrompida" };
  const state = webhooks.state && webhooks.state !== "ready" ? webhooks.state : stats.state || webhooks.state;
  const progress = status.display_status?.progress ?? status.virtual_sdcard?.progress;
  const percent = Number.isFinite(progress) ? `${numberFormat.format(progress * 100)}%` : "—";
  const seconds = Number.isFinite(stats.print_duration) ? `${numberFormat.format(stats.print_duration / 60)} min` : "—";
  const layers = stats.info;
  const layer = Number.isFinite(layers?.current_layer) && Number.isFinite(layers?.total_layer) ? `${layers.current_layer} / ${layers.total_layer}` : "—";
  const position = status.toolhead?.position;
  const positionLabel = Array.isArray(position) && position.slice(0, 3).length === 3 && position.slice(0, 3).every(Number.isFinite)
    ? position.slice(0, 3).map((value, index) => `${["X", "Y", "Z"][index]} ${numberFormat.format(value)}`).join(" · ") + " mm"
    : "—";
  const speed = status.gcode_move?.speed_factor;
  const entries = [
    ["Estado", states[state] || state || "—"],
    ["Arquivo", stats.filename || "—"],
    ["Progresso", percent],
    ["Tempo impresso", seconds],
    ["Camada", layer],
    ["Posição", positionLabel],
    ["Velocidade ajustada", Number.isFinite(speed) ? `${numberFormat.format(speed * 100)}%` : "—"]
  ];
  const readings = printerReadings(status).map((reading) => {
    let value;
    if (reading.type === "temperature") value = `${numberFormat.format(reading.value)} °C${reading.target === null ? "" : ` / alvo ${numberFormat.format(reading.target)} °C`}`;
    else if (reading.type === "fan") value = `${numberFormat.format(reading.value * 100)}%`;
    else value = reading.enabled === false ? "Desativado" : reading.value === null ? "Indisponível" : reading.value ? "Filamento detectado" : "Sem filamento";
    return [reading.label, value];
  });
  const cards = (items) => items.map(([label, value]) => `<div class="printer-reading"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
  document.getElementById("printer-live-data").innerHTML = `
    <div class="printer-readings">${cards(entries)}</div>
    <h3 class="printer-sensors-title">Temperaturas, ventiladores e sensores</h3>
    ${readings.length ? `<div class="printer-readings">${cards(readings)}</div>` : `<p class="printer-status">Nenhum sensor disponível no Moonraker.</p>`}
    ${webhooks.state !== "ready" && webhooks.state_message ? `<p class="printer-status">${escapeHtml(webhooks.state_message)}</p>` : ""}`;
}

function stopPrinterMonitoring() {
  printerMonitorGeneration += 1;
  window.clearTimeout(printerMonitorTimer);
}

function startPrinterMonitoring() {
  stopPrinterMonitoring();
  const liveStatus = document.getElementById("printer-live-status");
  if (!currentUser || !document.getElementById("view-printer").classList.contains("active") || document.hidden) return;
  if (!data.printerAddress) {
    document.getElementById("printer-live-data").innerHTML = "";
    liveStatus.textContent = "Informe o endereço e sincronize para começar.";
    return;
  }
  const generation = printerMonitorGeneration;
  const origin = data.printerAddress;
  const uid = currentUser.uid;
  liveStatus.textContent = "Consultando a impressora...";
  async function refresh() {
    try {
      const list = await fetchPrinterResult(`${origin}/printer/objects/list`);
      if (!Array.isArray(list.objects)) throw new Error("Lista de objetos inválida.");
      const names = printerObjectNames(list.objects);
      if (!names.length) throw new Error("Nenhum objeto de monitoramento disponível.");
      const result = await fetchPrinterResult(`${origin}/printer/objects/query?${names.map(encodeURIComponent).join("&")}`);
      if (!result.status || typeof result.status !== "object") throw new Error("Estado da impressora inválido.");
      if (generation !== printerMonitorGeneration || currentUser?.uid !== uid) return;
      renderPrinterLive(result.status);
      liveStatus.textContent = `Ao vivo · atualizado às ${new Date().toLocaleTimeString("pt-BR")}.`;
    } catch (error) {
      if (generation !== printerMonitorGeneration || currentUser?.uid !== uid) return;
      console.error("Não foi possível atualizar a impressora.", error);
      document.getElementById("printer-live-data").innerHTML = "";
      liveStatus.textContent = `Sem leitura ao vivo. Confira a conexão, a permissão de rede local e se o Moonraker permite ${location.origin}. Tentaremos novamente.`;
    }
    if (generation === printerMonitorGeneration) printerMonitorTimer = window.setTimeout(refresh, 5000);
  }
  refresh();
}

document.addEventListener("visibilitychange", startPrinterMonitoring);

function navigate(view) {
  const titles = { overview: "Visão geral", filaments: "Filamentos", prints: "Impressões", printer: "Impressora", settings: "Parâmetros" };
  document.querySelectorAll(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${view}`));
  document.querySelectorAll(".nav-link[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  document.getElementById("breadcrumb-current").textContent = titles[view] || titles.overview;
  startPrinterMonitoring();
  if (view === "printer") loadPrinterFiles();
  else stopPrinterFiles();
}

function populateSettings() {
  const form = document.getElementById("settings-form");
  Object.entries(data.settings).forEach(([name, value]) => {
    if (form.elements[name]) form.elements[name].value = value;
  });
}

function populateFilaments(print = null) {
  const select = document.getElementById("print-filament");
  const selected = print?.filamentId || select.value;
  const available = data.filaments.filter((item) => Number(item.remainingKg) > 0 || item.id === print?.filamentId);
  const missing = print && !findFilament(print.filamentId);
  select.innerHTML = available.length || missing
    ? `<option value="">Selecione um filamento</option>${missing ? `<option value="${escapeHtml(print.filamentId)}">${escapeHtml(print.filamentName || "Filamento removido")} (removido)</option>` : ""}${available.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.notes ? ` (${escapeHtml(item.notes)})` : ""} — ${numberFormat.format(item.remainingKg)} kg</option>`).join("")}`
    : `<option value="">Cadastre um filamento com estoque disponível</option>`;
  if (missing || available.some((item) => item.id === selected)) select.value = selected;
  document.getElementById("save-print").disabled = !available.length && !missing;
  document.getElementById("save-print").title = available.length || missing ? "" : "Cadastre um filamento antes de registrar a impressão.";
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
  return {
    name: form.elements.name.value.trim(),
    date: form.elements.date.value,
    filamentId: form.elements.filamentId.value,
    grams: Number(form.elements.grams.value),
    hours: Number(form.elements.hours.value),
    packaging: Number(form.elements.packaging.value),
    margin: Number(form.elements.margin.value),
    sold: form.elements.sold.checked,
    soldPrice: form.elements.sold.checked ? Number(form.elements.soldPrice.value) : null
  };
}

function printCalculation(values, previous) {
  const unchanged = previous && ["filamentId", "grams", "hours", "packaging", "margin"].every((key) => values[key] === previous[key]);
  if (unchanged) return {
    material: previous.materialCost, energy: previous.energyCost, machine: previous.machineCost,
    total: previous.cost, salePrice: previous.salePrice, profit: previous.profit,
    billableGrams: previous.billableGrams, preserved: true
  };
  return calculatePrint(values);
}

function updateSaleFields() {
  const form = document.getElementById("print-form");
  document.getElementById("sold-price-field").hidden = !form.elements.sold.checked;
  form.elements.soldPrice.required = form.elements.sold.checked;
}

function updatePrintPreview() {
  const values = readPrintForm();
  const previous = data.prints.find((item) => item.id === editingPrintId);
  const calculation = printCalculation(values, previous);
  updateSaleFields();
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
  document.getElementById("live-cost").textContent = calculation.preserved ? "Valores salvos" : "Cálculo atualizado";
  document.getElementById("live-material-info").textContent = `(${numberFormat.format(calculation.billableGrams)} g com perdas)`;
  document.getElementById("live-energy-info").textContent = calculation.preserved ? "(valor salvo)" : `(${numberFormat.format(values.hours)} h × ${data.settings.powerWatts} W)`;
  document.getElementById("live-machine-info").textContent = `(${numberFormat.format(values.hours)} h)`;
  document.getElementById("live-margin-label").textContent = `Com margem de ${numberFormat.format(values.margin)}%`;
}

function openFilamentModal(filament = null) {
  const form = document.getElementById("filament-form");
  form.reset();
  editingFilamentId = filament?.id || null;
  document.getElementById("filament-modal-title").textContent = filament ? "Editar filamento" : "Adicionar filamento";
  document.getElementById("filament-remaining-field").hidden = !filament;
  form.elements.remaining.required = Boolean(filament);
  if (filament) {
    for (const key of ["type", "color", "brand", "date", "notes"]) form.elements[key].value = filament[key] || "";
    form.elements.weight.value = filament.weightKg;
    form.elements.price.value = filament.price;
    form.elements.remaining.value = filament.remainingKg;
  }
  document.getElementById("filament-modal").showModal();
  form.elements.type.focus();
}
function openPrintModal(print = null) {
  if (!print && !data.filaments.some((item) => Number(item.remainingKg) > 0)) {
    showToast("Adicione um filamento com estoque antes de calcular uma impressão.");
    navigate("filaments");
    return;
  }
  const form = document.getElementById("print-form");
  form.reset();
  editingPrintId = print?.id || null;
  document.getElementById("print-modal-title").textContent = print ? "Editar impressão" : "Nova impressão";
  document.getElementById("save-print").textContent = print ? "Salvar alterações" : "Registrar impressão";
  const missing = Boolean(print && !findFilament(print.filamentId));
  const note = document.getElementById("print-edit-note");
  note.hidden = !print;
  note.textContent = missing
    ? "O filamento anterior foi removido e seu estoque não pode ser restaurado. Para recalcular os custos, selecione outro filamento cadastrado."
    : "Ao alterar material, tempo, embalagem ou margem, o custo será recalculado com os parâmetros atuais.";
  form.elements.date.value = print?.date || new Date().toLocaleDateString("en-CA");
  form.elements.packaging.value = print?.packaging ?? data.settings.packaging;
  form.elements.margin.value = print?.margin ?? data.settings.margin;
  if (print) {
    form.elements.name.value = print.name;
    form.elements.grams.value = print.grams;
    form.elements.hours.value = print.hours;
    form.elements.sold.checked = print.sold === true;
    if (print.sold === true && Number.isFinite(print.soldPrice)) form.elements.soldPrice.value = print.soldPrice;
  }
  populateFilaments(print);
  updatePrintPreview();
  document.getElementById("print-modal").showModal();
  form.elements.name.focus();
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  if (recordMutationPending) {
    showToast("Aguarde o salvamento terminar.");
    return;
  }
  if (target.dataset.view) navigate(target.dataset.view);
  if (target.dataset.navigate) navigate(target.dataset.navigate);
  if (target.dataset.action === "new-filament") openFilamentModal();
  if (target.dataset.action === "new-print") openPrintModal();
  if (target.hasAttribute("data-close")) target.closest("dialog").close();
  if (target.dataset.editFilament) {
    const filament = findFilament(target.dataset.editFilament);
    if (filament) openFilamentModal(filament);
  }
  if (target.dataset.editPrint) {
    const print = data.prints.find((item) => item.id === target.dataset.editPrint);
    if (print) openPrintModal(print);
  }
  if (target.dataset.deletePrint) {
    const print = data.prints.find((item) => item.id === target.dataset.deletePrint);
    if (!print) return;
    const missing = !findFilament(print.filamentId);
    const message = missing
      ? `Excluir "${print.name}"? O filamento foi removido, então o estoque não poderá ser restaurado.`
      : `Excluir "${print.name}" e devolver o material ao estoque?`;
    if (!window.confirm(message)) return;
    let adjustment;
    try {
      adjustment = adjustPrintStock(data.filaments, print, null);
    } catch (error) {
      showToast(error.message);
      return;
    }
    const previousFilaments = data.filaments;
    const previousPrints = data.prints;
    const uid = currentUser?.uid;
    recordMutationPending = true;
    data.filaments = adjustment.filaments;
    data.prints = data.prints.filter((item) => item.id !== print.id);
    try {
      if (await saveData(target)) {
        if (currentUser?.uid === uid) {
          render();
          showToast(missing ? "Impressão excluída; o filamento removido não teve estoque restaurado." : "Impressão excluída e estoque restaurado.");
        }
      } else if (currentUser?.uid === uid) {
        data.filaments = previousFilaments;
        data.prints = previousPrints;
      }
    } finally {
      recordMutationPending = false;
    }
  }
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
  if (recordMutationPending) return;
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const type = String(values.get("type"));
  const color = String(values.get("color")).trim();
  const previous = data.filaments.find((item) => item.id === editingFilamentId);
  if (editingFilamentId && !previous) {
    showToast("Este filamento não está mais disponível.");
    return;
  }
  const filament = {
    ...previous,
    id: previous?.id || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`),
    name: `${type} ${color}`,
    type,
    color,
    brand: String(values.get("brand")).trim(),
    date: String(values.get("date")),
    notes: String(values.get("notes")).trim(),
    weightKg: Number(values.get("weight")),
    remainingKg: previous ? Number(values.get("remaining")) : Number(values.get("weight")),
    price: Number(values.get("price"))
  };
  if (!type || !color || !filament.brand || !Number.isFinite(filament.weightKg) || filament.weightKg <= 0 || !Number.isFinite(filament.price) || filament.price <= 0 || !Number.isFinite(filament.remainingKg) || filament.remainingKg < 0) {
    showToast("Confira os dados do filamento e o estoque restante.");
    return;
  }
  const previousFilaments = data.filaments;
  const uid = currentUser?.uid;
  recordMutationPending = true;
  data.filaments = previous ? data.filaments.map((item) => item.id === previous.id ? filament : item) : [...data.filaments, filament];
  try {
    if (await saveData(form.querySelector('[type="submit"]'))) {
      if (currentUser?.uid === uid) {
        editingFilamentId = null;
        render();
        document.getElementById("filament-modal").close();
        showToast(previous ? "Filamento atualizado." : "Filamento adicionado ao seu estoque.");
      }
    } else if (currentUser?.uid === uid) data.filaments = previousFilaments;
  } finally {
    recordMutationPending = false;
  }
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
  if (recordMutationPending) return;
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = readPrintForm();
  const previous = data.prints.find((item) => item.id === editingPrintId);
  if (editingPrintId && !previous) {
    showToast("Esta impressão não está mais disponível.");
    return;
  }
  const filament = findFilament(values.filamentId);
  const calculation = printCalculation(values, previous);
  if (!calculation && previous && !filament) {
    showToast("Selecione outro filamento para alterar os dados de custo de uma impressão cujo filamento foi removido.");
    return;
  }
  if (!values.name || !values.date || (values.sold && (!Number.isFinite(values.soldPrice) || values.soldPrice < 0)) ||
      !calculation || ![calculation.material, calculation.energy, calculation.machine, calculation.total, calculation.salePrice, calculation.profit, calculation.billableGrams].every(Number.isFinite)) {
    showToast("Não foi possível calcular. Confira os valores informados.");
    return;
  }
  const print = {
    ...previous,
    id: previous?.id || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`),
    name: values.name,
    filamentId: values.filamentId,
    filamentName: filament?.name || previous?.filamentName || "Filamento removido",
    grams: values.grams,
    hours: values.hours,
    packaging: values.packaging,
    margin: values.margin,
    date: values.date,
    sold: values.sold,
    soldPrice: values.soldPrice,
    materialCost: calculation.material,
    energyCost: calculation.energy,
    machineCost: calculation.machine,
    cost: calculation.total,
    salePrice: calculation.salePrice,
    profit: calculation.profit,
    billableGrams: calculation.billableGrams
  };
  let adjustment;
  try {
    adjustment = adjustPrintStock(data.filaments, previous, print);
  } catch (error) {
    showToast(error.message);
    return;
  }
  const previousFilaments = data.filaments;
  const previousPrints = data.prints;
  const uid = currentUser?.uid;
  recordMutationPending = true;
  data.filaments = adjustment.filaments;
  data.prints = previous ? data.prints.map((item) => item.id === previous.id ? print : item) : [...data.prints, print];
  try {
    if (await saveData(form.querySelector('[type="submit"]'))) {
      if (currentUser?.uid === uid) {
        editingPrintId = null;
        render();
        document.getElementById("print-modal").close();
        navigate("prints");
        showToast(adjustment.missingPreviousFilament ? "Impressão atualizada; o filamento removido não teve estoque alterado." : previous ? "Impressão atualizada." : `Impressão registrada. Preço sugerido: ${money(print.salePrice)}.`);
      }
    } else if (currentUser?.uid === uid) {
      data.filaments = previousFilaments;
      data.prints = previousPrints;
    }
  } finally {
    recordMutationPending = false;
  }
});

const printerForm = document.getElementById("printer-form");
printerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const address = printerForm.elements.address.value.trim();
  const status = document.getElementById("printer-status");
  const buttons = printerForm.querySelectorAll('[type="submit"]');
  const syncHistory = event.submitter?.value === "history";
  const uid = currentUser?.uid;
  let origin;
  try {
    origin = new URL(/^https?:\/\//i.test(address) ? address : `http://${address}`).origin;
  } catch {
    status.textContent = "Endereço inválido.";
    return;
  }
  buttons.forEach((button) => { button.disabled = true; });
  status.textContent = syncHistory ? "Lendo o histórico..." : "Conectando à impressora...";
  try {
    let jobs;
    if (syncHistory) {
      jobs = await fetchPrinterJobs(origin);
    } else {
      const result = await fetchPrinterResult(`${origin}/printer/objects/list`);
      if (!Array.isArray(result.objects)) throw new Error("Lista de objetos inválida.");
    }
    if (currentUser?.uid !== uid) return;
    const previousAddress = data.printerAddress;
    const previousJobs = data.printerJobs;
    data.printerAddress = origin;
    if (jobs) data.printerJobs = [...new Map([...previousJobs, ...jobs].map((job) => [job.id, job])).values()];
    if (await saveData()) {
      renderPrinterJobs();
      status.textContent = jobs ? `Sincronizado: ${jobs.length} ${jobs.length === 1 ? "trabalho" : "trabalhos"} na impressora.` : "Conexão salva. Você já pode acompanhar os dados ao vivo.";
      startPrinterMonitoring();
      loadPrinterFiles();
    } else {
      data.printerJobs = previousJobs;
      data.printerAddress = previousAddress;
      status.textContent = "Li a impressora, mas não consegui salvar no Firebase.";
    }
  } catch (error) {
    console.error("Não foi possível ler a impressora.", error);
    status.textContent = syncHistory
      ? "Não consegui sincronizar o histórico. Confira se o componente de histórico está disponível no Moonraker e tente novamente."
      : `Não consegui acessar a impressora. Confira se ela está ligada e na mesma rede, se o navegador tem permissão para a rede local e se o moonraker.conf libera ${location.origin}.`;
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
});

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("cancel", (event) => {
    if (recordMutationPending) event.preventDefault();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !recordMutationPending) dialog.close();
  });
});
