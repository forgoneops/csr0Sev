import * as core from "./core.js";
import { hydrateCaesarWidgets, isCaesarWidget } from "./caesar-widgets.js";

type Language = "en" | "pl";
type RegistryEntry = {
  id: string; kind: "widget" | "app"; title: Record<Language, string>;
  aliases: string[]; description: Record<Language, string>; group: string; base: boolean; preset?: core.Preset;
};
type Change = { type: string; [key: string]: unknown };
type Notice = { key: string; detailKey?: string | null; retry?: Change };
type ScreenState = {
  state: core.State | null; lang: Language; device: core.Device; edit: boolean; menu: boolean;
  expanded: boolean; notice: Notice | null; filter: "all" | "widget" | "app"; query: string;
  page: number; busy: boolean; retryPending: boolean; submitPending: boolean;
  renameCancelled: boolean; touchStart: { x: number; y: number } | null; focusId: string | null;
};
type RecoveryEntry = { path?: string; kind?: string; reason?: string };
type StateResponse = { state: core.State; recovery?: RecoveryEntry[] };
type ChangeResponse = { state?: core.State; error?: string; ok?: boolean; board?: core.Board };

type SetupStep = "welcome" | "language" | "agents" | "proof" | "model" | "finish";
type SetupActionType = "next" | "back" | "skip" | "finish" | "set_language" | "choose_agent" | "proof_result";
type SetupWizardState = { step: SetupStep; lang: Language; agent: string | null; proven: boolean; skipped: SetupStep[]; completed: boolean };
type SetupViewResponse = { ok: boolean; error?: string; state: SetupWizardState; actions: SetupActionType[]; summary: { agentReady: boolean; notes: string[] }; proof?: SetupProofResult };
type SetupAgentDetection = { id: string; label: string; installed: boolean; signedIn: boolean; proven: boolean; state: string; detail: string; fix: string | null; egress?: { host: string; trigger: string } };
type SetupProofResult = { id: string; ok: boolean; modelId: string | null; reply: string; durationMs: number; error: { code: string; cause: string; fix: string } | null };
type SetupHardwareReport = { fit: "fits" | "tight" | "too_big"; canDownload: boolean; needRamBytes: number; reasons: string[]; machine: { ramBytes: number; freeRamBytes: number; freeDiskBytes: number } };
type SetupDoctorReport = { status: "ok" | "degraded" | "failed"; checks: Array<{ id: string; label: string; status: "ok" | "degraded" | "failed"; detail: string; fix: string | null }>; checkedAt: string };
type SetupGuideLink = "setup" | "doctor" | "connectors" | "egress" | "chat" | "brain" | "approvals";
type SetupGuideCard = { id: string; kind: "fix" | "tour"; title: string; body: string; link: SetupGuideLink; path: string };
type SetupGuide = { lang: Language; cards: SetupGuideCard[]; fixes: number };
type SetupMigrationSource = { id: string; kind: string; label: string; rootDir: string; detectedFiles: { skills: number; instructions: number; notes: number }; exists: boolean };
type SetupMigrationPreviewItem = { id: string; category: "skill" | "note" | "instruction"; sourcePath: string; targetPath: string; title: string; bytes: number; redactedSecrets: number };
type SetupMigrationApplyResult = { imported: number; skipped: number; redactedSecrets: number; errors: string[] };

type ScreenElements = {
  language: HTMLButtonElement; newBoard: HTMLButtonElement; manage: HTMLButtonElement;
  prevBoards: HTMLButtonElement; nextBoards: HTMLButtonElement; boardList: HTMLDivElement;
  boardLimit: HTMLParagraphElement; workspaceMenu: HTMLDivElement; workspaceOptionsList: HTMLDivElement;
  notice: HTMLDivElement; recovery: HTMLDivElement; boardPosition: HTMLParagraphElement;
  boardTitle: HTMLHeadingElement; reset: HTMLButtonElement; edit: HTMLButtonElement; done: HTMLButtonElement;
  deviceRow: HTMLElement; devices: HTMLDivElement; add: HTMLButtonElement; boardPager: HTMLElement;
  pageCount: HTMLSpanElement; boardPrev: HTMLButtonElement; boardNext: HTMLButtonElement;
  dashboard: HTMLDivElement; empty: HTMLDivElement; emptyTitle: HTMLHeadingElement;
  emptyCopy: HTMLParagraphElement; emptyAdd: HTMLButtonElement; reveal: HTMLButtonElement;
  savedVersion: HTMLSpanElement; dialog: HTMLDialogElement; dialogForm: HTMLFormElement;
  dialogTitle: HTMLHeadingElement; dialogBody: HTMLDivElement; dialogError: HTMLDivElement;
  dialogActions: HTMLDivElement; focusDialog: HTMLDialogElement; closeFocus: HTMLButtonElement;
  focusTitle: HTMLHeadingElement; focusDescription: HTMLParagraphElement; catalogue: HTMLDialogElement;
  catalogueTitle: HTMLHeadingElement; closeCatalogue: HTMLButtonElement; search: HTMLInputElement;
  filters: HTMLDivElement; pageLabel: HTMLSpanElement; catalogueError: HTMLDivElement;
  catalogueItems: HTMLDivElement; pageBack: HTMLButtonElement; pageNext: HTMLButtonElement;
  recoveryDetails: HTMLButtonElement; recoveryDismiss: HTMLButtonElement; boardName: HTMLInputElement;
  destination: HTMLSelectElement; loadRetry: HTMLButtonElement;
  setupBanner: HTMLDivElement; setupBannerText: HTMLSpanElement; openSetup: HTMLButtonElement; dismissSetup: HTMLButtonElement;
  setupWizard: HTMLElement; setupStepBadge: HTMLParagraphElement; setupTitle: HTMLHeadingElement; closeSetup: HTMLButtonElement;
  setupError: HTMLDivElement; setupBody: HTMLDivElement; setupDoctor: HTMLDivElement; setupActions: HTMLDivElement;
};
let registry: RegistryEntry[] = [];
const dict: Record<Language, Record<string, string>> = {
  en: {
    menuCaesar:"Add CAESAR workspaces", local:"Local workspace", eyebrow:"YOUR SPACE, IN ORDER", heading:"Workspace", lede:"Choose a workspace and shape a dashboard that works for you.", create:"New workspace", workspaces:"WORKSPACES", menuSelect:"Select workspace", menuCreate:"Create workspace", menuRename:"Rename workspace", menuDelete:"Delete workspace", reset:"Reset layout", edit:"Edit layout", done:"Done", preview:"Preview", desktop:"Desktop", tablet:"Tablet", phone:"Phone", add:"Add", emptyTitle:"A clear space to begin", emptyCopy:"Add a widget to make this workspace your own.", addFirst:"Add your first widget", footer:"A simple place to bring your work together.", dialogLabel:"WORKSPACE", catalogueLabel:"PERSONALISE", catalogueTitle:"Add to your workspace", search:"Search widgets and apps", all:"All", widgets:"Widgets", apps:"Apps", previous:"Previous", next:"Next", rename:"Rename", cancel:"Cancel", save:"Save", confirm:"Confirm", name:"Workspace name", invalidName:"Enter 1–40 characters.", emptyName:"Enter a workspace name.", nameTooLong:"Use 40 characters or fewer.", deleteTitle:"Delete workspace?", deleteCopy:"This removes its widgets. Apps and app data remain.", deletePrompt:"Delete", createTitle:"Create workspace", renameTitle:"Rename workspace", resetTitle:"Reset this layout?", resetCopy:"Replace the visible items on this device with the original sample widgets?", resetConfirm:"Reset layout", retry:"Retry", dismiss:"Dismiss", saved:"Saved", loadError:"Could not load workspace data.", genericError:"The request could not be completed.", notSaved:"Not saved. Your last saved layout is restored.", conflict:"This workspace changed elsewhere. The latest saved version is shown; retry your action.", limit:"You can create up to 20 workspaces.", noResults:"No matching items. Try a different search.", already:"Added", addItem:"Add", remove:"Remove", earlier:"Earlier", later:"Later", move:"Move", moveTitle:"Move to workspace", moveCopy:"Choose a destination workspace.", kindWidget:"WIDGET", kindApp:"APP", emptyCatalogue:"No available items to add.", loading:"Loading your workspaces…", emptyAll:"No widgets are installed yet.", noWidgets:"Browse the sample catalogue to add your first item.", recovery:"Some saved data was preserved for recovery.", recoveryDetails:"Recovery details", close:"Close", more:"More", phoneShort:"Phone preview", desktopShort:"Desktop preview", tabletShort:"Tablet preview", confirmMove:"Move widget", current:"Current", position:"WORKSPACE", page:"PAGE", resetOnlyMain:"Reset is available on Main.", showMore:"Show more widgets", countOf:"of", hiddenCount:"items hidden", saving:"Saving…", switchLanguage:"Switch language", workspaceOptions:"Workspace options", scrollEarlier:"Scroll workspaces earlier", scrollLater:"Scroll workspaces later", previewDevice:"Preview device", focus:"Focus", focusMode:"Focus mode", focusClose:"Close focus mode", pageGo:"Go to workspace", pageCurrent:"Current workspace", pagePrevious:"Previous workspace", pageNext:"Next workspace", previousBoard:"Previous workspace", nextBoard:"Next workspace", limitReached:"Workspace limit reached. You can create up to 20 workspaces.", home:"Caesar home", resize:"Resize", pageTitle:"Caesar · Workspaces", setupBanner:"Finish first-run setup to connect an agent and check this machine.", setupContinue:"Continue setup", setupLater:"Later", setupEyebrow:"FIRST-RUN SETUP", setupStep:"STEP", setupBack:"Back", setupSkip:"Skip", setupNext:"Next", setupFinish:"Finish setup", setupWelcomeTitle:"Welcome to Caesar", setupWelcomeCopy:"This quick check detects your installed agents, verifies first contact, and checks hardware headroom. Nothing blocks your workspace—you can skip any step.", setupLangTitle:"Choose language", setupLangCopy:"Switch between English and Polish at any time.", setupAgentsTitle:"Detect installed agents", setupAgentsCopy:"Only installed and signed-in tools are offered. Each state is shown separately.", setupAgentsEmpty:"No installed and signed-in agents were found yet.", setupCheckAgain:"Check again", setupAllowHost:"Allow", setupSelect:"Select", setupSelected:"Selected", setupProofTitle:"First-contact test", setupProofCopy:"Run one live test turn so this agent earns ready status.", setupRunProof:"Test agent", setupTesting:"Testing…", setupProofOk:"Agent answered:", setupModelTitle:"Local model hardware check", setupModelCopy:"Check whether a local model fits your memory and free disk before downloading.", setupModelSize:"Model size (GB)", setupCheckFit:"Check fit", setupFitFits:"Fits", setupFitTight:"Tight", setupFitTooBig:"Too big (download refused)", setupFinishTitle:"Setup summary", setupFinishReady:"Your chosen agent answered its first-contact test and is ready to chat.", setupFinishPartial:"Setup is complete. You can adjust any skipped items later.", setupRunDoctor:"Run self-test (doctor)", setupDoctorTitle:"Self-test report", setupErrorLoad:"Could not reach setup service.", setupGuideBtn:"Quick guide", setupGuideHide:"Hide guide", setupGuideTitle:"Quick guide", setupGuideFix:"FIX FIRST", setupGuideTour:"TOUR", setupGuideOpen:"Open", setupGuideRunDoctor:"Run doctor", setupMigrationTitle:"Import from other agents", setupMigrationCopy:"Scan local agent folders for skills, instructions, and notes. Secrets are automatically redacted before import.", setupMigrationScan:"Scan folders", setupMigrationEmpty:"No existing agent folders with importable files were detected.", setupMigrationPreview:"Preview", setupMigrationImport:"Import", setupMigrationSkills:"skills", setupMigrationInstructions:"instructions", setupMigrationNotes:"notes", setupMigrationRedacted:"secrets redacted", setupMigrationImported:"Imported", setupMigrationSkipped:"skipped", setupMigrationNoItems:"No importable files found in this folder.", setupMigrationPreviewTitle:"Migration preview"
  },
  pl: {
    menuCaesar:"Dodaj obszary CAESAR", local:"Lokalny obszar", eyebrow:"TWOJA PRZESTRZEŃ, W PORZĄDKU", heading:"Obszar roboczy", lede:"Wybierz obszar i ułóż pulpit dopasowany do siebie.", create:"Nowy obszar", workspaces:"OBSZARY ROBOCZE", menuSelect:"Wybierz obszar", menuCreate:"Utwórz obszar", menuRename:"Zmień nazwę obszaru", menuDelete:"Usuń obszar", reset:"Przywróć układ", edit:"Edytuj układ", done:"Gotowe", preview:"Podgląd", desktop:"Komputer", tablet:"Tablet", phone:"Telefon", add:"Dodaj", emptyTitle:"Zacznij od pustej przestrzeni", emptyCopy:"Dodaj widżet, aby dopasować ten obszar.", addFirst:"Dodaj pierwszy widżet", footer:"Proste miejsce na zebranie Twojej pracy.", dialogLabel:"OBSZAR ROBOCZY", catalogueLabel:"DOPASUJ", catalogueTitle:"Dodaj do obszaru", search:"Szukaj widżetów i aplikacji", all:"Wszystko", widgets:"Widżety", apps:"Aplikacje", previous:"Poprzednie", next:"Następne", rename:"Zmień nazwę", cancel:"Anuluj", save:"Zapisz", confirm:"Potwierdź", name:"Nazwa obszaru", invalidName:"Wpisz od 1 do 40 znaków.", emptyName:"Wpisz nazwę obszaru.", nameTooLong:"Użyj maksymalnie 40 znaków.", deleteTitle:"Usunąć obszar?", deleteCopy:"Widżety zostaną usunięte. Aplikacje i ich dane pozostaną.", deletePrompt:"Usuń", createTitle:"Utwórz obszar", renameTitle:"Zmień nazwę obszaru", resetTitle:"Przywrócić układ?", resetCopy:"Zastąpić widoczne elementy na tym urządzeniu początkowymi widżetami?", resetConfirm:"Przywróć układ", retry:"Ponów", dismiss:"Zamknij", saved:"Zapisano", loadError:"Nie udało się wczytać danych obszaru.", genericError:"Nie udało się wykonać żądania.", notSaved:"Nie zapisano. Przywrócono ostatni zapisany układ.", conflict:"Ten obszar roboczy zmienił się w innym miejscu. Wyświetlono najnowszy zapis; ponów działanie.", limit:"Możesz utworzyć maksymalnie 20 obszarów.", noResults:"Brak wyników. Spróbuj innego wyszukiwania.", already:"Dodano", addItem:"Dodaj", remove:"Usuń", earlier:"Wcześniej", later:"Później", move:"Przenieś", moveTitle:"Przenieś do obszaru", moveCopy:"Wybierz docelowy obszar.", kindWidget:"WIDŻET", kindApp:"APLIKACJA", emptyCatalogue:"Brak dostępnych elementów do dodania.", loading:"Wczytywanie obszarów…", emptyAll:"Nie ma jeszcze zainstalowanych widżetów.", noWidgets:"Otwórz przykładowy katalog, aby dodać pierwszy element.", recovery:"Część zapisanych danych zachowano do odzyskania.", recoveryDetails:"Szczegóły odzyskiwania", close:"Zamknij", more:"Więcej", phoneShort:"Podgląd telefonu", desktopShort:"Podgląd komputera", confirmMove:"Przenieś widżet", current:"Bieżący", position:"OBSZAR", page:"STRONA", resetOnlyMain:"Przywracanie układu jest dostępne tylko w Main.", showMore:"Pokaż więcej widżetów", countOf:"z", hiddenCount:"ukrytych elementów", saving:"Zapisywanie…", switchLanguage:"Zmień język", workspaceOptions:"Opcje obszaru", scrollEarlier:"Przewiń obszary wstecz", scrollLater:"Przewiń obszary dalej", previewDevice:"Podgląd urządzenia", focus:"Skup widok", focusMode:"Tryb skupienia", focusClose:"Zamknij tryb skupienia", pageGo:"Przejdź do obszaru", pageCurrent:"Bieżący obszar", pagePrevious:"Poprzedni obszar", pageNext:"Następny obszar", previousBoard:"Poprzedni obszar", nextBoard:"Następny obszar", limitReached:"Osiągnięto limit obszarów. Możesz utworzyć maksymalnie 20.", home:"Strona główna Caesar", resize:"Zmień rozmiar", pageTitle:"Caesar · Obszary robocze", setupBanner:"Dokończ pierwszą konfigurację, aby podłączyć agenta i sprawdzić komputer.", setupContinue:"Kontynuuj konfigurację", setupLater:"Później", setupEyebrow:"PIERWSZA KONFIGURACJA", setupStep:"KROK", setupBack:"Wstecz", setupSkip:"Pomiń", setupNext:"Dalej", setupFinish:"Zakończ konfigurację", setupWelcomeTitle:"Witaj w Caesarze", setupWelcomeCopy:"Ta szybka konfiguracja wykrywa zainstalowanych agentów, sprawdza pierwszy kontakt i zapas zasobów. Nic nie blokuje obszaru roboczego — każdy krok można pominąć.", setupLangTitle:"Wybierz język", setupLangCopy:"Możesz przełączać język między angielskim a polskim w dowolnej chwili.", setupAgentsTitle:"Wykryj zainstalowanych agentów", setupAgentsCopy:"Oferowane są tylko zainstalowane i zalogowane narzędzia. Każdy stan jest widoczny osobno.", setupAgentsEmpty:"Nie znaleziono jeszcze zainstalowanych i zalogowanych agentów.", setupCheckAgain:"Sprawdź ponownie", setupAllowHost:"Zezwól na", setupSelect:"Wybierz", setupSelected:"Wybrano", setupProofTitle:"Test pierwszego kontaktu", setupProofCopy:"Wykonaj jedną próbę odpowiedzi, aby agent uzyskał status gotowości.", setupRunProof:"Przetestuj agenta", setupTesting:"Testowanie…", setupProofOk:"Agent odpowiedział:", setupModelTitle:"Sprawdzenie sprzętu dla modelu lokalnego", setupModelCopy:"Sprawdź przed pobraniem, czy model lokalny zmieści się w pamięci i na dysku.", setupModelSize:"Rozmiar modelu (GB)", setupCheckFit:"Sprawdź dopasowanie", setupFitFits:"Mieści się", setupFitTight:"Na styk", setupFitTooBig:"Za duży (pobieranie zablokowane)", setupFinishTitle:"Podsumowanie konfiguracji", setupFinishReady:"Wybrany agent odpowiedział w teście pierwszego kontaktu i jest gotowy do rozmowy.", setupFinishPartial:"Konfiguracja zakończona. Pominięte elementy możesz ustawić później.", setupRunDoctor:"Uruchom autotest (doctor)", setupDoctorTitle:"Raport autotestu", setupErrorLoad:"Nie udało się połączyć z usługą konfiguracji.", setupGuideBtn:"Krótki przewodnik", setupGuideHide:"Ukryj przewodnik", setupGuideTitle:"Krótki przewodnik", setupGuideFix:"NAJPIERW NAPRAW", setupGuideTour:"PRZEWODNIK", setupGuideOpen:"Otwórz", setupGuideRunDoctor:"Uruchom doktora", setupMigrationTitle:"Importuj z innych agentów", setupMigrationCopy:"Przeskanuj lokalne foldery agentów w poszukiwaniu skilli, instrukcji i notatek. Sekrety są automatycznie ukrywane przed importem.", setupMigrationScan:"Skanuj foldery", setupMigrationEmpty:"Nie wykryto folderów innych agentów z plikami do importu.", setupMigrationPreview:"Podgląd", setupMigrationImport:"Importuj", setupMigrationSkills:"skille", setupMigrationInstructions:"instrukcje", setupMigrationNotes:"notatki", setupMigrationRedacted:"ukrytych sekretów", setupMigrationImported:"Zaimportowano", setupMigrationSkipped:"pominięto", setupMigrationNoItems:"Brak plików do importu w tym folderze.", setupMigrationPreviewTitle:"Podgląd importu"
  }
};
function byId<K extends keyof ScreenElements>(id: K): ScreenElements[K] {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Required screen element #${id} is missing`);
  return element as ScreenElements[K];
}
function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Required screen element ${selector} is missing`);
  return element;
}
function $$<T extends HTMLElement = HTMLElement>(selector: string): T[] {
  return [...document.querySelectorAll<T>(selector)];
}
const INITIAL_WIDGET_COUNT = 10;
const PRESETS: core.Preset[] = ["s", "m", "l"];
const stateRef: ScreenState = { state:null, lang:"en", device:core.deviceClass(innerWidth), edit:false, menu:false, expanded:false, notice:null, filter:"all", query:"", page:0, busy:false, retryPending:false, submitPending:false, renameCancelled:false, touchStart:null, focusId:null };
const t = (k: string): string => dict[stateRef.lang][k] || k;
const currentState = (): core.State => { const state = stateRef.state; if (!state) throw new Error("Workspace state is not loaded"); return state; };
const board = (): core.Board => { const state = stateRef.state; if (!state) throw new Error("Workspace state is not loaded"); const found = state.boards.find(b => b.id === state.active); if (!found) throw new Error("Active workspace is missing"); return found; };
const itemFor = (id: string | undefined): RegistryEntry | undefined => registry.find(x => x.id === id);
const entities: Record<string, string> = { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" };
const safe = (s: unknown): string => String(s).replace(/[&<>"']/g, c => entities[c] ?? c);
const post = (change: Change, baseVersion = stateRef.state?.version ?? 0) => fetch("/api/workspaces/change", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({ baseVersion, change }) });

async function getState() {
  const r = await fetch("/api/workspaces/state");
  if (!r.ok) throw Error("load");
  const j = await r.json() as StateResponse; stateRef.state = j.state; render();
  if (j.recovery?.length) showRecovery(j.recovery);
}
function showRecovery(entries: RecoveryEntry[]) {
  const node = byId("recovery");
  node.classList.remove("hidden");
  node.innerHTML = '<span>'+safe(t("recovery"))+'</span><div><button id="recoveryDetails">'+safe(t("recoveryDetails"))+'</button><button id="recoveryDismiss">'+safe(t("dismiss"))+'</button></div>';
  byId("recoveryDetails").onclick = () => openDialog(t("recoveryDetails"), '<p class="dialog-copy">'+entries.map(e=>safe(e.path||e.kind||"recovery entry")+": "+safe(e.reason||"saved data")).join("<br>")+'</p>', [{label:t("close"),value:"cancel"}]);
  byId("recoveryDismiss").onclick = () => node.classList.add("hidden");
}
function noticeText(): string { return stateRef.notice ? t(stateRef.notice.key)+(stateRef.notice.detailKey?" "+t(stateRef.notice.detailKey):"") : ""; }
function renderNotice() {
  const top = byId("notice"), dialogError = byId("dialogError"), catalogueError = byId("catalogueError");
  top.classList.add("hidden"); dialogError.textContent = ""; catalogueError.textContent = "";
  if (!stateRef.notice) return;
  const msg = safe(noticeText()), retry = stateRef.notice.retry;
  const extra = retry ? '<button type="button" class="inline-retry"><span class="icon" data-icon="retry" aria-hidden="true"></span>'+safe(t("retry"))+'</button>' : '<button type="button" class="inline-dismiss">'+safe(t("dismiss"))+'</button>';
  if (byId("dialog").open) { dialogError.innerHTML = '<span>'+msg+'</span>'+extra; }
  else if (byId("catalogue").open) { catalogueError.innerHTML = '<span>'+msg+'</span>'+extra; }
  else { top.innerHTML = '<span>'+msg+'</span>'+extra; top.classList.remove("hidden"); }
  hydrateIcons(); $$<HTMLButtonElement>(".inline-retry").forEach(el => {el.disabled=stateRef.busy||stateRef.retryPending;el.onclick=()=>retryChange(stateRef.notice?.retry);});
  $$(".inline-dismiss").forEach(el => el.onclick = () => { stateRef.notice = null; renderNotice(); });
}
function visibleItems(): core.Item[] {
  const b = board();
  return core.visibleLayout(b, stateRef.device, registry.map(x => x.id));
}
function syncOverflow(): void {
  const list = byId("boardList");
  if (!list) return;
  const left = list.scrollLeft > 1, right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
  list.dataset.moreLeft = String(left); list.dataset.moreRight = String(right);
  byId("prevBoards").classList.toggle("hidden", !left); byId("nextBoards").classList.toggle("hidden", !right);
  list.style.maskImage = left && right ? "linear-gradient(90deg,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%)" : left ? "linear-gradient(90deg,transparent 0,#000 20px)" : right ? "linear-gradient(90deg,#000 calc(100% - 20px),transparent 100%)" : "none";
}
function render(): void {
  const s = stateRef.state;
  if (!s) return;
  $$<HTMLButtonElement>("#newBoard,#manage,#edit,#done,#reset,#add,#emptyAdd,[data-device]").forEach(control => control.disabled = stateRef.busy);
  $$<HTMLButtonElement>("#dialogActions button").forEach(control => control.disabled = stateRef.busy);
  $$<HTMLButtonElement>(".inline-retry").forEach(control => control.disabled = stateRef.busy||stateRef.retryPending);
  updateAccessibleNames();
  const b = board();
  byId("newBoard").disabled = stateRef.busy || s.boards.length >= 20;
  byId("newBoard").setAttribute("aria-describedby",s.boards.length>=20?"boardLimit":"");
  byId("boardLimit").classList.toggle("hidden",s.boards.length<20);
  byId("boardLimit").textContent=t("limitReached");
  // D-11: page indicator and visible buttons, the non-gesture path beside the swipe.
  const at=s.boards.findIndex(x=>x.id===s.active);
  byId("boardPager").classList.toggle("hidden",s.boards.length<2);
  byId("pageCount").textContent=(at+1)+" / "+s.boards.length;
  byId("boardPrev").disabled=stateRef.busy||at<=0;byId("boardNext").disabled=stateRef.busy||at>=s.boards.length-1;
  byId("boardPrev").setAttribute("aria-label",t("previousBoard"));byId("boardNext").setAttribute("aria-label",t("nextBoard"));
  byId("boardTitle").textContent = b?.name || "Main";
  byId("boardPosition").textContent = t("position")+" "+String(s.boards.findIndex(x=>x.id===s.active)+1).padStart(2,"0");
  byId("savedVersion").textContent = (stateRef.busy ? t("saving") : t("saved"))+" · v"+s.version;
  byId("boardList").innerHTML = s.boards.map((x,i)=>'<button class="board-tab '+(x.id===s.active?"active":"")+'" role="tab" aria-selected="'+(x.id===s.active)+'" data-board="'+safe(x.id)+'"><span class="number">'+String(i+1).padStart(2,"0")+'</span><span>'+safe(x.name)+'</span></button>').join("");
  $$<HTMLButtonElement>("#boardList [data-board]").forEach(el=>el.onclick=()=>change({type:"selectBoardById",id:el.dataset.board}));
  updateAccessibleNames();
  byId("workspaceOptionsList").innerHTML = '<p class="menu-heading">'+safe(t("menuSelect"))+'</p>'+s.boards.map((x,i)=>'<button class="menu-board '+(x.id===s.active?"active":"")+'" data-board="'+safe(x.id)+'" '+(stateRef.busy?"disabled":"")+'><span>'+String(i+1).padStart(2,"0")+'</span><span>'+safe(x.name)+'</span>'+(x.id===s.active?'<small>'+safe(t("current"))+'</small>':'')+'</button>').join("");
  $$<HTMLButtonElement>("#workspaceOptionsList [data-board]").forEach(el=>el.onclick=()=>{stateRef.menu=false;render();change({type:"selectBoardById",id:el.dataset.board});});
  byId("workspaceMenu").classList.toggle("hidden",!stateRef.menu);
  $<HTMLButtonElement>("#workspaceMenu [data-action=delete]").disabled=stateRef.busy||s.active==="main";
  $<HTMLButtonElement>("#workspaceMenu [data-action=rename]").disabled=stateRef.busy;
  $<HTMLButtonElement>("#workspaceMenu [data-action=create]").disabled=stateRef.busy||s.boards.length>=20;
  $<HTMLButtonElement>("#workspaceMenu [data-action=create]").title=s.boards.length>=20?t("limit"):"";
  $<HTMLButtonElement>("#workspaceMenu [data-action=create]").setAttribute("aria-describedby",s.boards.length>=20?"boardLimit":"");
  const caesarMissing=core.CAESAR_BOARDS.some(x=>x.id!=="main"&&!s.boards.some(y=>y.id===x.id));
  $<HTMLButtonElement>("#workspaceMenu [data-action=caesar]").classList.toggle("hidden",!caesarMissing);
  $<HTMLButtonElement>("#workspaceMenu [data-action=caesar]").disabled=stateRef.busy||s.boards.length>=20;
  $<HTMLButtonElement>("#workspaceMenu [data-action=caesar]").title=s.boards.length>=20?t("limit"):"";
  byId("manage").setAttribute("aria-expanded",String(stateRef.menu));
  byId("dashboard").classList.toggle("edit-mode",stateRef.edit);
  byId("edit").classList.toggle("hidden",stateRef.edit); byId("done").classList.toggle("hidden",!stateRef.edit); byId("deviceRow").classList.toggle("hidden",!stateRef.edit);
  byId("reset").classList.toggle("hidden",b.id!=="main");
  $$<HTMLButtonElement>("[data-device]").forEach(x=>{x.classList.toggle("active",x.dataset.device===stateRef.device);x.setAttribute("aria-label",t(x.dataset.device+"Short"));});
  const allItems = visibleItems(), col=core.columns(stateRef.device);
  const shownItems = !stateRef.edit && !stateRef.expanded ? allItems.slice(0,INITIAL_WIDGET_COUNT) : allItems;
  byId("dashboard").style.gridTemplateColumns="repeat("+col+",minmax(0,1fr))";
  byId("dashboard").innerHTML=shownItems.map(item=>tile(item)).join("");
  const empty = shownItems.length===0;
  byId("empty").classList.toggle("hidden",!empty); byId("dashboard").classList.toggle("hidden",empty);
  const hasWidgets = registry.some(x=>x.kind==="widget");
  byId("emptyTitle").textContent=t(hasWidgets?"emptyTitle":"emptyAll");
  byId("emptyCopy").textContent=t(hasWidgets?"emptyCopy":"noWidgets");
  byId("reveal").classList.toggle("hidden",stateRef.edit||stateRef.expanded||allItems.length<=INITIAL_WIDGET_COUNT);
  if (!stateRef.edit && !stateRef.expanded && allItems.length>INITIAL_WIDGET_COUNT) byId("reveal").textContent=t("showMore")+" ("+(allItems.length-INITIAL_WIDGET_COUNT)+" "+t("hiddenCount")+")";
  byId("notice").classList.toggle("hidden",!stateRef.notice);
  renderNotice(); wireTiles(); hydrateCaesarWidgets(byId("dashboard"), stateRef.lang); hydrateIcons(); syncOverflow(); requestAnimationFrame(syncOverflow);
}
function tile(it: core.Item): string {
  const info=itemFor(it.id); if(!info)return "";
  const preset=PRESETS.find(p=>{const size=core.presetSize(stateRef.device,p);return size?.w===it.w&&size?.h===it.h;})??(it.w>4?"l":it.w>2?"m":"s");
  return '<article class="tile '+safe(info.kind)+'" style="grid-column:'+(it.x+1)+' / span '+Math.min(it.w,core.columns(stateRef.device))+';grid-row:'+(it.y+1)+' / span '+Math.max(2,it.h)+'" data-id="'+safe(it.id)+'"><div class="tile-top"><div><h3 class="tile-title">'+safe(info.title[stateRef.lang])+'</h3><div class="tile-kind">'+t(info.kind==="app"?"kindApp":"kindWidget")+'</div></div><button class="tile-focus" data-action="focus" aria-label="'+safe(t("focus")+" "+info.title[stateRef.lang])+'">'+safe(t("focus"))+'</button>'+(stateRef.edit?'<div class="tile-size">'+["s","m","l"].map(p=>'<button data-size="'+p+'" class="'+(preset===p?"selected":"")+'" aria-label="'+safe(t("resize")+" "+p.toUpperCase())+'">'+p.toUpperCase()+'</button>').join("")+'</div>':'')+'</div>'+(isCaesarWidget(it.id)?'<div class="cw" data-cw="'+safe(it.id)+'"></div>':'<p class="tile-description">'+safe(info.description[stateRef.lang])+'</p>')+(stateRef.edit?'<div class="tile-controls"><button data-action="earlier" aria-label="'+safe(t("earlier"))+'">↑ <span class="control-label">'+t("earlier")+'</span></button><button data-action="later" aria-label="'+safe(t("later"))+'">↓ <span class="control-label">'+t("later")+'</span></button><button data-action="move" aria-label="'+safe(t("move"))+'">↗ <span class="control-label">'+t("move")+'</span></button><button class="remove" data-action="remove" aria-label="'+safe(t("remove"))+'">× <span class="control-label">'+t("remove")+'</span></button></div>':'')+'</article>';
}
function wireTiles(): void {
  $$("#dashboard [data-id]").forEach(tile=>{
    const id=tile.dataset.id; if (!id) return;
    tile.querySelectorAll<HTMLButtonElement>("[data-size]").forEach(btn=>btn.onclick=()=>{const preset=btn.dataset.size;if(preset!=="s"&&preset!=="m"&&preset!=="l")return;const size=core.presetSize(stateRef.device,preset);if(size)change({type:"resizeItem",board:currentState().active,device:stateRef.device,id,w:size.w,h:size.h});});
    tile.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(btn=>btn.onclick=()=>{const a=btn.dataset.action;if(a==="earlier"||a==="later")change({type:"swapItem",board:currentState().active,device:stateRef.device,id,direction:a==="earlier"?"prev":"next"});if(a==="remove")change({type:"removeItem",board:currentState().active,device:stateRef.device,id});if(a==="move")moveDialog(id);if(a==="focus")focusItem(id);});
  });
}
function hydrateIcons() { $$("[data-icon]").forEach(el=>{const name=el.dataset.icon ?? "";el.style.setProperty("--icon",'url("/icons/'+encodeURIComponent(name)+'.svg")');}); }
function focusItem(id: string): void {
  const info=itemFor(id);if(!info)return;
  stateRef.focusId=id;
  byId("focusTitle").textContent=info.title[stateRef.lang];byId("focusDescription").textContent=info.description[stateRef.lang];byId("focusDialog").showModal();
}
type DialogAction = { label: string; value: string; primary?: boolean; submit?: boolean };
function openDialog(title: string, body: string, actions: DialogAction[], onSubmit?: () => boolean | void | Promise<boolean | void>): () => Promise<boolean | void> {
  stateRef.notice=null; byId("dialogTitle").textContent=title;byId("dialogBody").innerHTML=body;byId("dialogError").textContent="";
  byId("dialogActions").innerHTML=actions.map(a=>'<button class="button '+(a.primary?"primary":"secondary")+'" type="'+(a.submit?"submit":"button")+'" value="'+safe(a.value)+'">'+safe(a.label)+'</button>').join("");
  stateRef.submitPending=false;byId("dialog").showModal();
  const runSubmit=async()=>{if(stateRef.submitPending||stateRef.busy)return false;stateRef.submitPending=true;try{const result=await onSubmit?.();if(result!==false&&byId("dialog").open)byId("dialog").close();return result;}finally{stateRef.submitPending=false;}};
  byId("dialogForm").onsubmit=e=>{e.preventDefault();void runSubmit();};
  byId("dialogActions").querySelectorAll<HTMLButtonElement>("button:not([type=submit])").forEach(btn=>{btn.onpointerdown=()=>{if(title===t("renameTitle"))stateRef.renameCancelled=true;};btn.onclick=()=>byId("dialog").close();});
  $("#dialogForm button[value=cancel]").onpointerdown=()=>{if(title===t("renameTitle"))stateRef.renameCancelled=true;};
  return runSubmit;
}
function nameDialog(rename = false): void {
  const b=board(), body='<label class="field-label" for="boardName">'+t("name")+'</label><input class="text-input" id="boardName" maxlength="80" value="'+safe(rename?b.name:"")+'" autocomplete="off">';
  stateRef.renameCancelled=false;
  const runSubmit=openDialog(t(rename?"renameTitle":"createTitle"),body,[{label:t("cancel"),value:"cancel"},{label:t("save"),value:"save",primary:true,submit:true}],async()=>{
    const input=byId("boardName"),name=input.value.trim();
    if(rename&&!name){byId("dialogError").textContent=t("emptyName");input.focus();return false;}
    if([...name].length>40){byId("dialogError").textContent=t("nameTooLong");input.focus();return false;}
    if(rename)return change({type:"renameBoard",id:b.id,name});
    if(currentState().boards.length>=20){byId("dialogError").textContent=t("limit");return false;}
    return change({type:"createBoard",id:crypto.randomUUID(),...(name?{name}:{})});
  });
  const input=byId("boardName");input.focus();
  if(rename)input.addEventListener("blur",()=>{if(stateRef.renameCancelled)return;if(document.activeElement?.matches('#dialogForm button[value="cancel"]')){stateRef.renameCancelled=true;return;}setTimeout(()=>{if(byId("dialog").open&&!stateRef.renameCancelled)void runSubmit();},0);});
}
function deleteDialog(): void {
  const b=board();if(!b||b.id==="main")return;
  openDialog(t("deleteTitle"),'<p class="dialog-copy warning-copy"><strong>'+safe(b.name)+'</strong><br>'+t("deleteCopy")+'</p>',[{label:t("cancel"),value:"cancel"},{label:t("deletePrompt"),value:"delete",primary:true,submit:true}],()=>change({type:"deleteBoard",id:b.id}));
}
function moveDialog(id: string): void {
  const choices=currentState().boards.filter(x=>x.id!==currentState().active).map(x=>'<option value="'+safe(x.id)+'">'+safe(x.name)+'</option>').join("");
  openDialog(t("moveTitle"),'<p class="dialog-copy">'+t("moveCopy")+'</p><label class="field-label">'+t("moveTitle")+'</label><select class="text-input" id="destination">'+choices+'</select>',[{label:t("cancel"),value:"cancel"},{label:t("confirmMove"),value:"move",primary:true,submit:true}],()=>change({type:"moveWidgetToBoard",from:currentState().active,to:byId("destination").value,id,preset:itemFor(id)?.preset||"m"}));
}
function resetDialog(): void {
  openDialog(t("resetTitle"),'<p class="dialog-copy">'+t("resetCopy")+" ("+t(stateRef.device)+") "+'</p>',[{label:t("cancel"),value:"cancel"},{label:t("resetConfirm"),value:"reset",primary:true,submit:true}],()=>change({type:"resetLayout",board:"main",device:stateRef.device,base:registry.filter(x=>x.base).map(x=>({id:x.id,preset:x.preset}))}));
}
async function change(operation: Change): Promise<boolean> {
  if(stateRef.busy)return false;
  const previousId=currentState().active; stateRef.busy=true; render();
  try {
    const r=await post(operation),j=await r.json() as ChangeResponse;
    if(!r.ok){if(j.state)stateRef.state=j.state;const key=j.error==="conflict"?"conflict":j.error==="empty_name"?"emptyName":j.error==="name_too_long"?"nameTooLong":j.error==="invalid_name"?"invalidName":j.state||j.error==="storage_write_failed"?"notSaved":"genericError";const isNameError=j.error==="empty_name"||j.error==="name_too_long"||j.error==="invalid_name";stateRef.notice={key,detailKey:j.error==="too_many_boards"?"limitReached":null,...(isNameError?{}:{retry:operation})};stateRef.busy=false;if(currentState().active!==previousId)stateRef.expanded=false;render();return false;}
    if (!j.state) throw new Error("Change response omitted workspace state");stateRef.state=j.state;stateRef.notice=null;stateRef.busy=false;if(currentState().active!==previousId)stateRef.expanded=false;render();return true;
  } catch {try{const latest=await fetch("/api/workspaces/state");if(latest.ok)stateRef.state=(await latest.json() as StateResponse).state;}catch{}stateRef.notice={key:"genericError",retry:operation};stateRef.busy=false;render();return false;}
}
async function retryChange(op?: Change): Promise<void> {
  const retry=op||stateRef.notice?.retry;if(!retry||stateRef.busy||stateRef.retryPending)return;
  stateRef.retryPending=true;render();
  try {const r=await fetch("/api/workspaces/state");if(!r.ok)throw Error("state");const j=await r.json() as StateResponse;stateRef.state=j.state;await change(retry);}
  catch {stateRef.notice={key:"notSaved",retry};stateRef.busy=false;render();}
  finally {stateRef.retryPending=false;render();}
}
function renderCatalogue(): void {
  const b=board(),present=new Set(core.visibleLayout(b,stateRef.device,registry.map(x=>x.id)).map(x=>x.id));
  const q=stateRef.query.trim().toLocaleLowerCase();
  let rows=registry.filter(x=>(stateRef.filter==="all"||x.kind===stateRef.filter)&&[x.title.en,x.title.pl,x.description.en,x.description.pl,x.group,...x.aliases].join(" ").toLocaleLowerCase().includes(q));
  const max=Math.max(1,Math.ceil(rows.length/4));stateRef.page=Math.min(stateRef.page,max-1);byId("pageLabel").textContent=t("page")+" "+(stateRef.page+1)+" / "+max;rows=rows.slice(stateRef.page*4,stateRef.page*4+4);
  byId("catalogueItems").innerHTML=rows.length?rows.map(x=>'<article class="catalogue-item"><div><h3>'+safe(x.title[stateRef.lang])+'</h3><p>'+safe(x.description[stateRef.lang])+'</p><small>'+safe(x.group)+' · '+t(x.kind==="app"?"kindApp":"kindWidget")+'</small></div><button class="button '+(present.has(x.id)?"secondary":"primary")+'" data-add="'+safe(x.id)+'" '+(present.has(x.id)?"disabled":"")+'>'+t(present.has(x.id)?"already":"addItem")+'</button></article>').join(""):'<p class="dialog-copy">'+t(registry.length===0?"emptyCatalogue":"noResults")+'</p>';
  $$<HTMLButtonElement>("[data-add]").forEach(btn=>btn.onclick=async()=>{const x=itemFor(btn.dataset.add);if(x&&await change({type:"addItem",board:currentState().active,device:stateRef.device,id:x.id,preset:x.preset||"m"}))renderCatalogue();});
  byId("pageBack").disabled=stateRef.page===0;byId("pageNext").disabled=stateRef.page>=max-1;renderNotice();
}
function openCatalogue(): void { stateRef.filter="all";stateRef.query="";stateRef.page=0;byId("search").value="";renderCatalogue();byId("catalogue").showModal(); }
function updateAccessibleNames(): void { $$('[data-i-aria]').forEach(el => { const key=el.dataset.iAria; if(key && dict[stateRef.lang][key])el.setAttribute("aria-label",t(key)); }); }
function applyLanguage(next: Language): void {
  stateRef.lang=next;byId("language").textContent=stateRef.lang==="en"?"PL":"EN";document.documentElement.lang=stateRef.lang;document.title=t("pageTitle");$$('[data-i]').forEach(n=>{const k=n.dataset.i;if(k && dict[stateRef.lang][k])n.textContent=t(k);});$$<HTMLInputElement>('[data-placeholder]').forEach(n=>{const key=n.dataset.placeholder;if(key)n.placeholder=t(key);});updateAccessibleNames();render();if(byId("catalogue").open)renderCatalogue();const recoveryDetails=document.getElementById("recoveryDetails");if(recoveryDetails)recoveryDetails.textContent=t("recoveryDetails");const recoveryDismiss=document.getElementById("recoveryDismiss");if(recoveryDismiss)recoveryDismiss.textContent=t("dismiss");if(byId("focusDialog").open&&stateRef.focusId){const item=itemFor(stateRef.focusId);if(item){byId("focusTitle").textContent=item.title[stateRef.lang];byId("focusDescription").textContent=item.description[stateRef.lang];}}
  renderSetup();
  if (setupRef.guideOpen) void loadSetupGuide();
}
byId("language").onclick=()=>applyLanguage(stateRef.lang==="en"?"pl":"en");
byId("newBoard").onclick=()=>nameDialog();byId("manage").onclick=()=>{stateRef.menu=!stateRef.menu;render();};
byId("workspaceMenu").onclick=e=>{const target=e.target; if (!(target instanceof Element)) return; const a=target.closest("[data-action]")?.getAttribute("data-action") ?? undefined;if(!a)return;stateRef.menu=false;render();if(a==="create")nameDialog();if(a==="rename")nameDialog(true);if(a==="delete")deleteDialog();if(a==="caesar")change({type:"addCaesarBoards"});};
byId("edit").onclick=()=>{stateRef.edit=true;stateRef.expanded=true;render();};byId("done").onclick=()=>{stateRef.edit=false;followWidth();render();};byId("reset").onclick=resetDialog;byId("add").onclick=openCatalogue;byId("emptyAdd").onclick=openCatalogue;
byId("reveal").onclick=()=>{const target=visibleItems()[INITIAL_WIDGET_COUNT]?.id;stateRef.expanded=true;render();requestAnimationFrame(()=>{if(target)document.querySelector('[data-id="'+CSS.escape(target)+'"]')?.scrollIntoView({block:"center",behavior:"smooth"});});};
byId("devices").onclick=e=>{const target=e.target; if (!(target instanceof Element)) return; const d=target.closest("[data-device]")?.getAttribute("data-device") ?? undefined;if(d === "desktop" || d === "tablet" || d === "phone"){stateRef.device=d;stateRef.expanded=false;render();}};
byId("closeCatalogue").onclick=()=>byId("catalogue").close();byId("search").oninput=e=>{stateRef.query=(e.currentTarget as HTMLInputElement).value;stateRef.page=0;renderCatalogue();};
byId("closeFocus").onclick=()=>byId("focusDialog").close();
byId("filters").onclick=e=>{const target=e.target; if (!(target instanceof Element)) return; const f=target.closest("[data-filter]")?.getAttribute("data-filter") ?? undefined;if(f === "all" || f === "widget" || f === "app"){stateRef.filter=f;stateRef.page=0;$$('[data-filter]').forEach(x=>x.classList.toggle("active",x.dataset.filter===f));renderCatalogue();}};
byId("pageBack").onclick=()=>{stateRef.page--;renderCatalogue();};byId("pageNext").onclick=()=>{stateRef.page++;renderCatalogue();};
byId("prevBoards").onclick=()=>byId("boardList").scrollBy({left:-180,behavior:"smooth"});byId("nextBoards").onclick=()=>byId("boardList").scrollBy({left:180,behavior:"smooth"});
byId("boardList").addEventListener("scroll",syncOverflow,{passive:true});new ResizeObserver(syncOverflow).observe(byId("boardList"));
const stepBoard=(by: number)=>{const state=currentState();const i=state.boards.findIndex(x=>x.id===state.active),next=state.boards[i+by];if(next)change({type:"selectBoardById",id:next.id});};
byId("boardPrev").onclick=()=>stepBoard(-1);byId("boardNext").onclick=()=>stepBoard(1);
byId("dashboard").addEventListener("touchstart",e=>{if(stateRef.device!=="phone"||e.touches.length!==1||(e.target instanceof Element && e.target.closest("button,input,select")))return;stateRef.touchStart={x:e.touches[0].clientX,y:e.touches[0].clientY};},{passive:true});
byId("dashboard").addEventListener("touchend",e=>{const start=stateRef.touchStart;stateRef.touchStart=null;if(!start||!e.changedTouches.length)return;const end=e.changedTouches[0],dx=end.clientX-start.x,dy=end.clientY-start.y;if(Math.abs(dx)<60||Math.abs(dx)<Math.abs(dy)*1.3)return;stepBoard(dx<0?1:-1);},{passive:true});
byId("reveal").addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();byId("reveal").click();}});
document.addEventListener("keydown",e=>{if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&e.key>="1"&&e.key<="9"){e.preventDefault();const i=Number(e.key)-1;if(stateRef.state?.boards[i])change({type:"selectBoard",position:i+1});}});
// L-01: the layout follows the window; a preview chosen in edit mode stays until Done.
const followWidth=()=>{const d=core.deviceClass(innerWidth);if(!stateRef.edit&&d!==stateRef.device){stateRef.device=d;stateRef.expanded=false;render();}};
addEventListener("resize",followWidth);
// ── Slice 5: Non-blocking First-Run Setup Wizard (A-001..A-006) ────────────
const SETUP_STEPS: SetupStep[] = ["welcome", "language", "agents", "proof", "model", "finish"];
const setupRef: {
  view: SetupViewResponse | null;
  open: boolean;
  dismissed: boolean;
  busy: boolean;
  error: string;
  agents: SetupAgentDetection[] | null;
  offered: string[];
  proof: SetupProofResult | null;
  hardware: SetupHardwareReport | null;
  modelGb: number;
  doctor: SetupDoctorReport | null;
  guide: SetupGuide | null;
  guideOpen: boolean;
  migrationSources: SetupMigrationSource[] | null;
  migrationBusy: boolean;
  migrationRootDir: string;
  migrationPreview: SetupMigrationPreviewItem[] | null;
  migrationResult: SetupMigrationApplyResult | null;
  migrationError: string;
} = {
  view: null, open: false, dismissed: false, busy: false, error: "",
  agents: null, offered: [], proof: null, hardware: null, modelGb: 4, doctor: null, guide: null, guideOpen: false,
  migrationSources: null, migrationBusy: false, migrationRootDir: "", migrationPreview: null, migrationResult: null, migrationError: "",
};

async function setupPost<T>(path: string, payload?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
  const data = await res.json() as T & { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) throw new Error(data.error ?? "setup_failed");
  return data;
}

async function sendSetupAction(action: Record<string, unknown>): Promise<void> {
  if (setupRef.busy) return;
  setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const next = await setupPost<SetupViewResponse>("/api/setup/wizard", { action });
    setupRef.view = next;
    if (next.state.completed) { setupRef.open = false; setupRef.dismissed = true; }
    if (action.type === "set_language" && (next.state.lang === "en" || next.state.lang === "pl") && next.state.lang !== stateRef.lang) {
      applyLanguage(next.state.lang);
    }
    if (next.state.step === "agents" && setupRef.agents === null) {
      setupRef.busy = false;
      await detectSetupAgents();
      if (setupRef.migrationSources === null) void loadSetupMigrationSources();
      return;
    }
    if (next.state.step === "agents" && setupRef.migrationSources === null) {
      void loadSetupMigrationSources();
    }
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function allowSetupEgress(host: string, trigger: string): Promise<void> {
  if (setupRef.busy) return;
  // busy during the write too, so a concurrent "Check again" cannot read the old policy and swallow the rescan
  setupRef.busy = true; renderSetup();
  try {
    const res = await fetch("/api/egress/policy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ host, trigger, enabled: true }) });
    if (!res.ok) throw new Error("egress_failed");
  } catch (err) {
    setupRef.busy = false; setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad"); renderSetup(); return;
  }
  setupRef.busy = false;
  await detectSetupAgents();
}

async function detectSetupAgents(): Promise<void> {
  if (setupRef.busy) return;
  setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const res = await setupPost<{ ok: boolean; agents: SetupAgentDetection[]; offered: string[] }>("/api/setup/detect");
    setupRef.agents = res.agents;
    setupRef.offered = res.offered;
    if (setupRef.view?.state.step === "agents" && !setupRef.view.state.agent && res.offered.length > 0) {
      const chosen = await setupPost<SetupViewResponse>("/api/setup/wizard", { action: { type: "choose_agent", id: res.offered[0] } });
      setupRef.view = chosen;
    }
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function proveSetupAgent(): Promise<void> {
  const id = setupRef.view?.state.agent;
  if (!id || setupRef.busy) return;
  setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const res = await setupPost<SetupViewResponse>("/api/setup/prove", { connectorId: id });
    setupRef.view = res;
    setupRef.proof = res.proof ?? null;
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function checkSetupHardware(gbValue: number): Promise<void> {
  if (!Number.isFinite(gbValue) || gbValue <= 0 || setupRef.busy) return;
  setupRef.modelGb = gbValue; setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const res = await setupPost<{ ok: boolean; report: SetupHardwareReport }>("/api/setup/hardware", { modelBytes: Math.round(gbValue * 1024 ** 3) });
    setupRef.hardware = res.report;
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function runSetupDoctor(): Promise<void> {
  if (setupRef.busy) return;
  setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const res = await fetch("/api/setup/doctor");
    const data = await res.json() as { ok?: boolean; report?: SetupDoctorReport; error?: string };
    if (!res.ok || !data.report) throw new Error(data.error ?? "doctor_failed");
    setupRef.doctor = data.report;
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function loadSetupGuide(): Promise<void> {
  if (setupRef.busy) return;
  setupRef.busy = true; setupRef.error = ""; renderSetup();
  try {
    const res = await fetch("/api/setup/guide?lang=" + encodeURIComponent(stateRef.lang));
    const data = await res.json() as { ok?: boolean; guide?: SetupGuide; error?: string };
    if (!res.ok || !data.guide) throw new Error(data.error ?? "guide_failed");
    setupRef.guide = data.guide;
    setupRef.guideOpen = true;
  } catch (err) {
    setupRef.error = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.busy = false;
    renderSetup();
  }
}

async function loadSetupMigrationSources(): Promise<void> {
  if (setupRef.migrationBusy) return;
  setupRef.migrationBusy = true;
  setupRef.migrationError = "";
  renderSetup();
  try {
    const res = await fetch("/api/setup/migration/sources");
    const data = await res.json() as { ok?: boolean; sources?: SetupMigrationSource[]; error?: string };
    if (!res.ok || !Array.isArray(data.sources)) throw new Error(data.error ?? "migration_sources_failed");
    setupRef.migrationSources = data.sources;
  } catch (err) {
    setupRef.migrationError = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.migrationBusy = false;
    renderSetup();
  }
}

async function previewSetupMigration(rootDir: string): Promise<SetupMigrationPreviewItem[]> {
  if (!rootDir || setupRef.migrationBusy) return [];
  setupRef.migrationBusy = true;
  setupRef.migrationError = "";
  setupRef.migrationResult = null;
  renderSetup();
  try {
    const res = await setupPost<{ ok: boolean; rootDir: string; items: SetupMigrationPreviewItem[] }>("/api/setup/migration/preview", { rootDir });
    setupRef.migrationRootDir = rootDir;
    setupRef.migrationPreview = res.items;
    return res.items;
  } catch (err) {
    setupRef.migrationError = err instanceof Error ? err.message : t("setupErrorLoad");
    return [];
  } finally {
    setupRef.migrationBusy = false;
    renderSetup();
  }
}

async function applySetupMigration(rootDir: string): Promise<void> {
  if (!rootDir || setupRef.migrationBusy) return;
  let items = setupRef.migrationRootDir === rootDir && setupRef.migrationPreview ? setupRef.migrationPreview : null;
  if (!items) {
    items = await previewSetupMigration(rootDir);
  }
  if (!items || items.length === 0) return;
  setupRef.migrationBusy = true;
  setupRef.migrationError = "";
  renderSetup();
  try {
    const res = await setupPost<{ ok: boolean; result: SetupMigrationApplyResult }>("/api/setup/migration/apply", {
      rootDir,
      itemIds: items.map(item => item.id),
    });
    setupRef.migrationRootDir = rootDir;
    setupRef.migrationResult = res.result;
  } catch (err) {
    setupRef.migrationError = err instanceof Error ? err.message : t("setupErrorLoad");
  } finally {
    setupRef.migrationBusy = false;
    renderSetup();
  }
}

function renderMigrationBoxHtml(): string {
  const sources = (setupRef.migrationSources ?? []).filter(src => {
    const total = src.detectedFiles.skills + src.detectedFiles.instructions + src.detectedFiles.notes;
    return src.exists && total > 0;
  });
  const rows = sources.length
    ? sources.map(src => {
        const counts = `${src.detectedFiles.skills} ${t("setupMigrationSkills")} · ${src.detectedFiles.instructions} ${t("setupMigrationInstructions")} · ${src.detectedFiles.notes} ${t("setupMigrationNotes")}`;
        return `<div class="setup-agent-row" data-migration-source="${safe(src.id)}"><div><strong>${safe(src.label)}</strong><small>${safe(counts)}</small></div><div class="setup-migration-actions"><button type="button" class="button secondary" data-migration-preview="${safe(src.rootDir)}" ${setupRef.migrationBusy ? "disabled" : ""}>${safe(t("setupMigrationPreview"))}</button><button type="button" class="button primary" data-migration-apply="${safe(src.rootDir)}" ${setupRef.migrationBusy ? "disabled" : ""}>${safe(t("setupMigrationImport"))}</button></div></div>`;
      }).join("")
    : `<p class="dialog-copy">${safe(t("setupMigrationEmpty"))}</p>`;

  const previewItems = setupRef.migrationPreview;
  const previewHtml = previewItems !== null
    ? previewItems.length === 0
      ? `<p class="dialog-copy">${safe(t("setupMigrationNoItems"))}</p>`
      : (() => {
          const totalRedacted = previewItems.reduce((sum, item) => sum + item.redactedSecrets, 0);
          const list = previewItems.slice(0, 8).map(item => `<li><strong>${safe(item.title)}</strong> [${safe(item.category)}] → ${safe(item.targetPath)}${item.redactedSecrets > 0 ? ` · ${item.redactedSecrets} ${safe(t("setupMigrationRedacted"))}` : ""}</li>`).join("");
          return `<div class="setup-migration-preview" data-migration-preview-list><strong>${safe(t("setupMigrationPreviewTitle"))} (${previewItems.length} · ${totalRedacted} ${safe(t("setupMigrationRedacted"))})</strong><ul>${list}</ul><button type="button" class="button primary" data-migration-apply="${safe(setupRef.migrationRootDir)}" ${setupRef.migrationBusy ? "disabled" : ""}>${safe(t("setupMigrationImport"))} (${previewItems.length})</button></div>`;
        })()
    : "";

  const res = setupRef.migrationResult;
  const resultHtml = res
    ? `<div class="setup-status-ok" data-migration-result><strong>${safe(t("setupMigrationImported"))}: ${res.imported}</strong> · ${safe(t("setupMigrationSkipped"))}: ${res.skipped} · ${res.redactedSecrets} ${safe(t("setupMigrationRedacted"))}</div>`
    : "";
  const errHtml = setupRef.migrationError
    ? `<div class="inline-error" role="status" aria-live="polite">${safe(setupRef.migrationError)}</div>`
    : "";

  return `<section id="setupMigrationBox" class="setup-migration-box"><div class="setup-migration-head"><div><strong>${safe(t("setupMigrationTitle"))}</strong><p class="dialog-copy">${safe(t("setupMigrationCopy"))}</p></div><button type="button" class="button secondary" data-migration-scan ${setupRef.migrationBusy ? "disabled" : ""}>${safe(t("setupMigrationScan"))}</button></div><div class="setup-list">${rows}</div>${errHtml}${previewHtml}${resultHtml}</section>`;
}

function handleGuideAction(link: SetupGuideLink): void {
  if (link === "doctor") {
    void runSetupDoctor();
    return;
  }
  if (link === "setup") {
    setupRef.open = true;
    setupRef.guideOpen = false;
    renderSetup();
    return;
  }
  const navId =
    link === "chat" || link === "connectors"
      ? "navChat"
      : link === "approvals" || link === "egress"
        ? "navApprovals"
        : link === "brain"
          ? "navBrain"
          : null;
  if (navId) {
    document.getElementById(navId)?.click();
  }
}

function renderSetup(): void {
  const banner = byId("setupBanner"), wizard = byId("setupWizard");
  const view = setupRef.view;
  if (!view || view.state.completed) {
    banner.classList.add("hidden");
    wizard.classList.add("hidden");
    return;
  }
  byId("setupBannerText").textContent = t("setupBanner");
  byId("openSetup").textContent = t("setupContinue");
  byId("dismissSetup").textContent = t("setupLater");
  banner.classList.toggle("hidden", setupRef.open || setupRef.dismissed);
  wizard.classList.toggle("hidden", !setupRef.open);
  if (!setupRef.open) return;

  const s = view.state;
  const idx = SETUP_STEPS.indexOf(s.step) + 1;
  byId("setupStepBadge").textContent = `${t("setupEyebrow")} · ${t("setupStep")} ${idx} / ${SETUP_STEPS.length}`;
  byId("setupError").textContent = setupRef.error;

  const titles: Record<SetupStep, string> = {
    welcome: t("setupWelcomeTitle"), language: t("setupLangTitle"), agents: t("setupAgentsTitle"),
    proof: t("setupProofTitle"), model: t("setupModelTitle"), finish: t("setupFinishTitle"),
  };
  byId("setupTitle").textContent = titles[s.step];

  const body = byId("setupBody");
  const guideBtnHtml = `<button type="button" class="button secondary" data-setup-guide ${setupRef.busy ? "disabled" : ""}>${safe(t(setupRef.guideOpen ? "setupGuideHide" : "setupGuideBtn"))}</button>`;
  if (s.step === "welcome") {
    body.innerHTML = `<p class="dialog-copy">${safe(t("setupWelcomeCopy"))}</p><div class="setup-model-row"><button type="button" class="button secondary" data-setup-doctor ${setupRef.busy ? "disabled" : ""}>${safe(t("setupRunDoctor"))}</button>${guideBtnHtml}</div>`;
  } else if (s.step === "language") {
    body.innerHTML = `<p class="dialog-copy">${safe(t("setupLangCopy"))}</p><div class="segmented"><button type="button" class="${s.lang === "en" ? "active" : ""}" data-setup-lang="en">English</button><button type="button" class="${s.lang === "pl" ? "active" : ""}" data-setup-lang="pl">Polski</button></div>`;
  } else if (s.step === "agents") {
    const offeredSet = new Set(setupRef.offered);
    const list = setupRef.agents ?? [];
    const rows = list.length
      ? list.map(a => {
          const canPick = offeredSet.has(a.id);
          const picked = s.agent === a.id;
          return `<div class="setup-agent-row"><div><strong>${safe(a.label)}</strong><small>${safe(a.state)} · installed:${a.installed ? "yes" : "no"} · signedIn:${a.signedIn ? "yes" : "no"} · proven:${a.proven ? "yes" : "no"}</small>${a.fix ? `<p class="setup-hint">${safe(a.fix)}</p>` : ""}</div>${a.egress ? `<button type="button" class="button primary" data-setup-allow-host="${safe(a.egress.host)}" data-setup-allow-trigger="${safe(a.egress.trigger)}" ${setupRef.busy ? "disabled" : ""}>${safe(t("setupAllowHost"))} ${safe(a.egress.host)}</button>` : ""}${canPick ? `<button type="button" class="button ${picked ? "primary" : "secondary"}" data-setup-agent="${safe(a.id)}" ${setupRef.busy ? "disabled" : ""}>${safe(t(picked ? "setupSelected" : "setupSelect"))}</button>` : ""}</div>`;
        }).join("")
      : `<p class="dialog-copy">${safe(t("setupAgentsEmpty"))}</p>`;
    body.innerHTML = `<p class="dialog-copy">${safe(t("setupAgentsCopy"))}</p><div class="setup-list">${rows}</div><button type="button" class="button secondary" data-setup-detect ${setupRef.busy ? "disabled" : ""}>${safe(t("setupCheckAgain"))}</button>${renderMigrationBoxHtml()}`;
  } else if (s.step === "proof") {
    const p = setupRef.proof;
    const resultHtml = p
      ? p.ok
        ? `<div class="setup-status-ok"><strong>${safe(t("setupProofOk"))}</strong> ${safe(p.reply)} (${p.durationMs}ms)</div>`
        : `<div class="setup-status-err"><strong>${safe(p.error?.code ?? "proof_failed")}</strong>: ${safe(p.error?.cause ?? "")} ${safe(p.error?.fix ?? "")}</div>`
      : "";
    body.innerHTML = `<p class="dialog-copy">${safe(t("setupProofCopy"))} (${safe(s.agent ?? "—")})</p>${resultHtml}<button type="button" class="button primary" data-setup-prove ${setupRef.busy || !s.agent ? "disabled" : ""}>${safe(t(setupRef.busy ? "setupTesting" : "setupRunProof"))}</button>`;
  } else if (s.step === "model") {
    const hw = setupRef.hardware;
    const verdict = hw
      ? `<div class="setup-fit setup-fit-${safe(hw.fit)}"><strong>${safe(t(hw.fit === "fits" ? "setupFitFits" : hw.fit === "tight" ? "setupFitTight" : "setupFitTooBig"))}</strong><ul>${hw.reasons.map(r => `<li>${safe(r)}</li>`).join("")}</ul></div>`
      : "";
    body.innerHTML = `<p class="dialog-copy">${safe(t("setupModelCopy"))}</p><div class="setup-model-row"><button type="button" class="button secondary" data-setup-gb="4">4 GB</button><button type="button" class="button secondary" data-setup-gb="8">8 GB</button><button type="button" class="button secondary" data-setup-gb="24">24 GB</button></div>${verdict}`;
  } else {
    const notes = view.summary.notes.length
      ? `<ul class="setup-notes">${view.summary.notes.map(n => `<li>${safe(n)}</li>`).join("")}</ul>`
      : "";
    body.innerHTML = `<p class="dialog-copy">${safe(t(view.summary.agentReady ? "setupFinishReady" : "setupFinishPartial"))}</p>${notes}<div class="setup-model-row"><button type="button" class="button secondary" data-setup-doctor ${setupRef.busy ? "disabled" : ""}>${safe(t("setupRunDoctor"))}</button>${guideBtnHtml}</div>`;
  }

  const docEl = byId("setupDoctor");
  const sections: string[] = [];
  if (setupRef.guideOpen && setupRef.guide) {
    const cardsHtml = setupRef.guide.cards.map(c => {
      const badge = c.kind === "fix" ? t("setupGuideFix") : t("setupGuideTour");
      const actionLabel = c.link === "doctor" ? t("setupGuideRunDoctor") : t("setupGuideOpen");
      return `<article class="setup-agent-row" data-guide-card="${safe(c.id)}" data-guide-kind="${safe(c.kind)}"><div><small>${safe(badge)}</small><strong>${safe(c.title)}</strong><p class="dialog-copy">${safe(c.body)}</p></div><button type="button" class="button ${c.kind === "fix" ? "primary" : "secondary"}" data-guide-link="${safe(c.link)}" data-guide-path="${safe(c.path)}">${safe(actionLabel)}</button></article>`;
    }).join("");
    sections.push(`<div class="setup-list" data-setup-guide-list><strong>${safe(t("setupGuideTitle"))}</strong>${cardsHtml}</div>`);
  }
  if (setupRef.doctor) {
    sections.push(`<div><strong>${safe(t("setupDoctorTitle"))} (${safe(setupRef.doctor.status)})</strong><ul>${setupRef.doctor.checks.map(c => `<li><strong>${safe(c.label)}</strong> [${safe(c.status)}]: ${safe(c.detail)}${c.fix ? ` — ${safe(c.fix)}` : ""}</li>`).join("")}</ul></div>`);
  }
  if (sections.length > 0) {
    docEl.classList.remove("hidden");
    docEl.innerHTML = sections.join("");
  } else {
    docEl.classList.add("hidden");
    docEl.innerHTML = "";
  }

  const actions = view.actions;
  const btns: string[] = [];
  if (actions.includes("back")) btns.push(`<button type="button" class="button secondary" data-setup-nav="back" ${setupRef.busy ? "disabled" : ""}>${safe(t("setupBack"))}</button>`);
  if (actions.includes("skip")) btns.push(`<button type="button" class="button secondary" data-setup-nav="skip" ${setupRef.busy ? "disabled" : ""}>${safe(t("setupSkip"))}</button>`);
  if (actions.includes("next")) btns.push(`<button type="button" class="button primary" data-setup-nav="next" ${setupRef.busy ? "disabled" : ""}>${safe(t("setupNext"))}</button>`);
  if (actions.includes("finish")) btns.push(`<button type="button" class="button primary" data-setup-nav="finish" ${setupRef.busy ? "disabled" : ""}>${safe(t("setupFinish"))}</button>`);
  byId("setupActions").innerHTML = btns.join("");

  body.querySelectorAll<HTMLButtonElement>("[data-setup-lang]").forEach(btn => {
    btn.onclick = () => void sendSetupAction({ type: "set_language", lang: btn.dataset.setupLang });
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-agent]").forEach(btn => {
    btn.onclick = () => void sendSetupAction({ type: "choose_agent", id: btn.dataset.setupAgent });
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-allow-host]").forEach(btn => {
    btn.onclick = () => void allowSetupEgress(btn.dataset.setupAllowHost!, btn.dataset.setupAllowTrigger!);
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-detect]").forEach(btn => {
    btn.onclick = () => void detectSetupAgents();
  });
  body.querySelectorAll<HTMLButtonElement>("[data-migration-scan]").forEach(btn => {
    btn.onclick = () => void loadSetupMigrationSources();
  });
  body.querySelectorAll<HTMLButtonElement>("[data-migration-preview]").forEach(btn => {
    btn.onclick = () => {
      const rootDir = btn.dataset.migrationPreview;
      if (rootDir) void previewSetupMigration(rootDir);
    };
  });
  body.querySelectorAll<HTMLButtonElement>("[data-migration-apply]").forEach(btn => {
    btn.onclick = () => {
      const rootDir = btn.dataset.migrationApply;
      if (rootDir) void applySetupMigration(rootDir);
    };
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-prove]").forEach(btn => {
    btn.onclick = () => void proveSetupAgent();
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-gb]").forEach(btn => {
    btn.onclick = () => void checkSetupHardware(Number(btn.dataset.setupGb));
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-doctor]").forEach(btn => {
    btn.onclick = () => void runSetupDoctor();
  });
  body.querySelectorAll<HTMLButtonElement>("[data-setup-guide]").forEach(btn => {
    btn.onclick = () => {
      if (setupRef.guideOpen) { setupRef.guideOpen = false; renderSetup(); }
      else void loadSetupGuide();
    };
  });
  docEl.querySelectorAll<HTMLButtonElement>("[data-guide-link]").forEach(btn => {
    btn.onclick = () => {
      const link = btn.dataset.guideLink as SetupGuideLink | undefined;
      if (link) handleGuideAction(link);
    };
  });
  byId("setupActions").querySelectorAll<HTMLButtonElement>("[data-setup-nav]").forEach(btn => {
    btn.onclick = () => void sendSetupAction({ type: btn.dataset.setupNav });
  });
}

byId("openSetup").onclick = () => {
  setupRef.open = true;
  renderSetup();
  if (setupRef.view?.state.step === "agents" && setupRef.agents === null) void detectSetupAgents();
  if (setupRef.view?.state.step === "agents" && setupRef.migrationSources === null) void loadSetupMigrationSources();
};
byId("dismissSetup").onclick = () => { setupRef.dismissed = true; renderSetup(); };
byId("closeSetup").onclick = () => { setupRef.open = false; renderSetup(); };

async function loadSetup(): Promise<void> {
  try {
    const res = await fetch("/api/setup/state");
    if (!res.ok) return;
    const data = await res.json() as SetupViewResponse;
    if (data.ok && data.state) {
      setupRef.view = data;
      renderSetup();
    }
  } catch {}
}

function boot(): void {
  byId("dashboard").innerHTML='<p class="dialog-copy">'+t("loading")+'</p>';
  fetch("/src/registry.json").then(r=>{if(!r.ok)throw Error("registry");return r.json();}).then((items: RegistryEntry[])=>{registry=items;return getState();}).catch(error=>{console.error(error);byId("dashboard").classList.remove("hidden");byId("dashboard").innerHTML='<div class="empty"><p>'+safe(t("loadError"))+'</p><button class="button secondary" id="loadRetry">'+safe(t("retry"))+'</button></div>';byId("loadRetry").onclick=boot;});
  void loadSetup();
}
boot();
