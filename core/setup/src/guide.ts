// Slice 5 short in-app guide (EN/PL). Fix-first cards come from the doctor and the wizard summary,
// then a fixed tour of five cards. Every card points at an existing API so the UI never shows a dead link.
import type { DoctorReport } from "./doctor.ts";
import { summary, type WizardState } from "./wizard.ts";

export type GuideLang = "en" | "pl";
/** A GET the UI calls (or opens the matching panel for). Every path here exists in the shell server. */
export const GUIDE_LINKS = {
  setup: "/api/setup/state",
  doctor: "/api/setup/doctor",
  connectors: "/api/connectors",
  egress: "/api/egress/policy",
  chat: "/api/chat/sessions",
  brain: "/api/brain/notes",
  approvals: "/api/approvals",
} as const;
export type GuideLink = keyof typeof GUIDE_LINKS;

export interface GuideCard { id: string; kind: "fix" | "tour"; title: string; body: string; link: GuideLink; path: string }
export interface Guide { lang: GuideLang; cards: GuideCard[]; fixes: number }

type Text = Record<GuideLang, { title: string; body: string }>;
const TOUR: { id: string; link: GuideLink; text: Text }[] = [
  { id: "workspaces", link: "setup", text: {
    en: { title: "Workspaces", body: "Each workspace is a board of widgets and apps. Add, move and resize them; your layout is saved per device." },
    pl: { title: "Obszary robocze", body: "Każdy obszar to tablica widżetów i aplikacji. Dodawaj, przesuwaj i zmieniaj ich rozmiar; układ zapisuje się dla każdego urządzenia." } } },
  { id: "chat", link: "chat", text: {
    en: { title: "Chat with your agents", body: "Pick an agent and talk. If one fails, the chat says why and how to fix it." },
    pl: { title: "Rozmowa z agentami", body: "Wybierz agenta i pisz. Gdy coś zawiedzie, czat mówi dlaczego i jak to naprawić." } } },
  { id: "approvals", link: "approvals", text: {
    en: { title: "You approve risky actions", body: "Agents ask before tools that change files or send data. You decide once or set a rule." },
    pl: { title: "Ryzykowne akcje zatwierdzasz ty", body: "Agenci pytają przed narzędziami, które zmieniają pliki lub wysyłają dane. Decydujesz raz albo ustawiasz regułę." } } },
  { id: "brain", link: "brain", text: {
    en: { title: "Brain keeps what matters", body: "Notes and decisions live in your Brain. Agents propose changes; you accept or reject them." },
    pl: { title: "Brain pamięta to, co ważne", body: "Notatki i decyzje są w twoim Brainie. Agenci proponują zmiany; ty je przyjmujesz albo odrzucasz." } } },
  { id: "doctor", link: "doctor", text: {
    en: { title: "Something off? Run the doctor", body: "The doctor checks agents, storage, sandbox and updates, and names the fix for anything wrong." },
    pl: { title: "Coś nie działa? Uruchom doktora", body: "Doktor sprawdza agentów, przechowywanie, piaskownicę i aktualizacje, i podaje poprawkę dla każdego problemu." } } },
];

// Polish text for each doctor check. The doctor reports in English, so Polish cards never reuse its
// detail/fix strings; they say the same thing from this table. Keys must cover every doctor check id.
export const PL_CHECKS: Record<string, { label: string; failed: string; degraded: string }> = {
  runtime: { label: "Środowisko uruchomieniowe",
    failed: "Wersja Bun jest za stara. Zaktualizuj Bun (bun upgrade) i uruchom doktora ponownie.",
    degraded: "Środowisko działa z ostrzeżeniem. Uruchom doktora ponownie, aby zobaczyć szczegóły." },
  data: { label: "Folder danych",
    failed: "Nie można zapisać danych. Daj swojemu użytkownikowi prawo zapisu do folderu danych albo zwolnij miejsce na dysku.",
    degraded: "Folder danych działa z ostrzeżeniem. Sprawdź wolne miejsce na dysku." },
  agents: { label: "Agenci",
    failed: "Żaden włączony agent nie jest gotowy. Zainstaluj albo skonfiguruj dowolnego agenta (np. Claude Code, Codex, Ollama, Grok, OpenBot, Hermes lub własny CLI/HTTP), potem sprawdź ponownie.",
    degraded: "Agenci są znalezieni, ale żaden nie przeszedł jeszcze testu. Uruchom pierwszy test w konfiguracji." },
  secrets: { label: "Przechowywanie sekretów",
    failed: "Nie można bezpiecznie przechowywać sekretów. Uruchom doktora ponownie; jeśli się powtarza, zgłoś to.",
    degraded: "Sekrety są w prywatnym pliku (tryb 600), nie w pęku kluczy. Zainstaluj i odblokuj pęk kluczy (GNOME Keyring albo KWallet z secret-tool), aby je tam przenieść." },
  sandbox: { label: "Piaskownica modułów",
    failed: "Moduły nie mogą działać bez izolacji. Zainstaluj bubblewrap (Arch: pacman -S bubblewrap; Debian/Ubuntu: apt install bubblewrap) i zezwól na przestrzenie nazw użytkownika.",
    degraded: "Piaskownica modułów nie została sprawdzona. Otwórz aplikację, aby sprawdzić moduły." },
  updater: { label: "Aktualizacje",
    failed: "Aktualizacje nie działają. Uruchom aplikację ponownie, aby przywrócić stan.",
    degraded: "Aktualizacje nie są skonfigurowane albo trwa aktualizacja. Poczekaj na koniec; jeśli aplikację zamknięto w trakcie, uruchom ją ponownie." },
};
const PL_UNKNOWN = { failed: "Ta kontrola się nie powiodła. Otwórz doktora, aby zobaczyć szczegóły.", degraded: "Ta kontrola zgłasza ostrzeżenie. Otwórz doktora, aby zobaczyć szczegóły." };

function fixText(lang: GuideLang, c: DoctorReport["checks"][number]): { title: string; body: string } {
  const status = c.status === "failed" ? "failed" : "degraded";
  if (lang === "en") return { title: FIX_TITLE.en(c.label), body: c.fix ? `${c.detail} ${c.fix}` : c.detail };
  const pl = PL_CHECKS[c.id];
  return { title: FIX_TITLE.pl(pl?.label ?? "kontrola systemu"), body: (pl ?? PL_UNKNOWN)[status] };
}

const FIX_TITLE: Record<GuideLang, (label: string) => string> = {
  en: label => `Fix first: ${label}`,
  pl: label => `Najpierw napraw: ${label}`,
};
// Doctor check id -> where the fix happens.
const FIX_LINK: Record<string, GuideLink> = { agents: "connectors", secrets: "doctor", sandbox: "doctor", updater: "doctor", runtime: "doctor", data: "doctor" };
const SETUP_NOTE: Record<GuideLang, { title: string; body: string }> = {
  en: { title: "Finish setup", body: "No agent has passed its first test yet. Open Setup to pick one and test it." },
  pl: { title: "Dokończ konfigurację", body: "Żaden agent nie przeszedł jeszcze pierwszego testu. Otwórz konfigurację, wybierz agenta i go przetestuj." },
};

const card = (id: string, kind: GuideCard["kind"], t: { title: string; body: string }, link: GuideLink): GuideCard =>
  ({ id, kind, title: t.title, body: t.body, link, path: GUIDE_LINKS[link] });

/**
 * Builds the guide for the current state. Failed checks come before warnings, and at most three fix
 * cards are shown so the guide stays short. English cards carry the doctor's own detail and fix;
 * Polish cards use PL_CHECKS, so no English text reaches a Polish guide.
 */
export function buildGuide(lang: GuideLang, input: { wizard?: WizardState; doctor?: DoctorReport } = {}): Guide {
  const fixes: GuideCard[] = [];
  if (input.wizard && !summary(input.wizard).agentReady) fixes.push(card("fix-setup", "fix", SETUP_NOTE[lang], "setup"));
  const bad = (input.doctor?.checks ?? []).filter(c => c.status !== "ok")
    .sort((a, b) => Number(b.status === "failed") - Number(a.status === "failed"));
  for (const c of bad) {
    // The setup card already covers an agent that has not passed a test.
    if (c.id === "agents" && fixes.length && c.status === "degraded") continue;
    fixes.push(card(`fix-${c.id}`, "fix", fixText(lang, c), FIX_LINK[c.id] ?? "doctor"));
  }
  const shown = fixes.slice(0, 3);
  return { lang, fixes: shown.length, cards: [...shown, ...TOUR.map(t => card(t.id, "tour", t.text[lang], t.link))] };
}

export const TOUR_IDS = TOUR.map(t => t.id);
export const tourText = (lang: GuideLang) => TOUR.map(t => t.text[lang]);
