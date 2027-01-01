import { invalidateTransferListings2176 } from "../lib/sharedRequestCache.js";
import { useState, useEffect, Suspense } from "react";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { mapSupabaseAuthError } from "../lib/authErrors";
import { reportActionFailure } from "../lib/actionTelemetry";
import { useSubscription } from "../lib/useSubscription";
import { useTheme } from "../lib/theme.jsx";
import { useConsent } from "../lib/consent.jsx";
import { parseDiscordHandle } from "../lib/discordHandle.js";
import { refreshSelectionReminder } from "../hooks/useSelectionReminder.js"; // #4983
// #5259: nye kaldsteder bruger apiFetch (Retry-After-respekt, central 401-vej).
// De eksisterende bare fetch()-kald i filen er #5372's migrering, ikke min.
import { apiFetch } from "../lib/apiFetch.ts";
// #5013: abonnement pr. forum-kategori — delt med ForumPage, så de to flader
// aldrig kan vise hver sin sandhed.
import {
  normalizeCategoryMutes, applyCategoryMute, followedCategoryCount, FORUM_CATEGORY_KEYS,
} from "../lib/forumCategoryMutes.js";
import {
  Card,
  Button,
  Field,
  Input,
  Toggle,
  PageLoader,
  CheckIcon,
  XIcon,
  AlertTriangleIcon,
  ClockIcon,
  DiscordIcon,
  InboxIcon,
  PageHeader,
  Tabs,
  TabList,
  Tab,
  TabPanel,
} from "../components/ui";
import { buttonClass } from "../components/ui/buttonStyles.js";
// #5402: fanerne og deres sektioner (ren modul, testet i ProfilePage.test.tsx).
import { useTeamIdentities } from "../lib/teamIdentities.ts"; // #5115
import { SETTINGS_TABS, resolveSettingsTab, settingsSectionId } from "../lib/settingsTabs.ts";
import { isPlayApp } from "../pwa/playApp.ts"; // #6584
import PushNotificationsCard from "../pwa/push/PushNotificationsCard.tsx"; // #6590: usynlig mens push er slukket
// #7859: usynlig mens skjoldet er slukket. Lazy, så skjoldets kode ikke lægger vægt på første indlæsning.
const SpoilerShieldSettingsCard = lazyWithRetry(() => import("../components/spoiler/SpoilerShieldSettingsCard.tsx"));

const API = import.meta.env.VITE_API_URL;

const THEME_OPTIONS = ["system", "light", "dark"];

export default function ProfilePage() {
  // #5013: forum-namespacet lånes til kategori-navnene — de skal hedde det
  // SAMME her og på forumsiden, så de må ikke oversættes to steder.
  const { t, i18n } = useTranslation(["profile", "errors", "forum"]);
  const { enabled: teamLookEnabled } = useTeamIdentities();
  const [user, setUser] = useState(null);
  const [team, setTeam] = useState(null);
  const [discordId, setDiscordId] = useState("");
  const [discordHandle, setDiscordHandle] = useState("");
  const [savingDiscordHandle, setSavingDiscordHandle] = useState(false);
  const [dmStatus, setDmStatus] = useState(null);
  const [assistant, setAssistant] = useState(null);
  const [savingAssistant, setSavingAssistant] = useState(false);
  const [savingSelectionReminder, setSavingSelectionReminder] = useState(false); // #4983
  // #5259: spillerens forhold til beta-gruppen. `null` = ikke hentet endnu —
  // kortet viser da ingen knap, saa spilleren ikke kan naa at trykke paa et
  // valg der bygger paa en tilstand ingen har laest.
  const [betaAccess, setBetaAccess] = useState(null);
  const [savingBeta, setSavingBeta] = useState(false);
  // #5013: én række pr. forum-kategori med "følger jeg den?".
  const [forumCategories, setForumCategories] = useState(() => normalizeCategoryMutes(null));
  const [savingForumCategory, setSavingForumCategory] = useState(null);
  const [savingDmEnabled, setSavingDmEnabled] = useState(false);
  const [testingDm, setTestingDm] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [managerName, setManagerName] = useState("");
  const [usernameInput, setUsernameInput] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [savingUsername, setSavingUsername] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailNotice, setEmailNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingDiscord, setSavingDiscord] = useState(false);
  const [savingTeam, setSavingTeam] = useState(false);
  const [msg, setMsg] = useState({ text: "", type: "" });
  const { theme, setTheme } = useTheme();
  const { consent, openBanner } = useConsent();
  // #2813: abonnements-kort (opsigelsessti). Kun synligt for Pro-konti.
  const { isPro, isFounder } = useSubscription(team?.id);
  const [openingPortal, setOpeningPortal] = useState(false);

  // #5402: siden er delt i faner (ejer-direktiv 18/9: "faner, saa man ikke skal
  // scrolle saa meget"). Fanen bor i ?tab= (samme moenster som FinancePage), og
  // et anker (#discord, #beta ...) fra et dyb-link vaelger fanen og ruller
  // sektionen frem. Se lib/settingsTabs.ts.
  const [searchParams, setSearchParams] = useSearchParams();
  const { hash } = useLocation();
  const { tab: activeTab, section: focusSection } = resolveSettingsTab(searchParams.get("tab"), hash);
  const setTab = (tab) =>
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("tab", tab);
      return p;
    }, { replace: true });

  // Ruller den ankrede sektion frem, foerst naar kortene faktisk er rendret
  // (under loading staar kun PageLoader, og saa findes elementet ikke endnu).
  useEffect(() => {
    if (loading || !focusSection) return;
    document.getElementById(settingsSectionId(focusSection))?.scrollIntoView({ block: "start" });
  }, [loading, focusSection]);

  // Mount: load profile once. loadProfile is a hoisted function declaration, so
  // calling it here is runtime-safe; disable the compiler's declaration-order
  // check for the hoisted call (and exhaustive-deps for the intentional one-shot).
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/immutability -- loadProfile er en hoisted lokal funktion; bevidst engangs-mount-fetch
  useEffect(() => { loadProfile(); }, []);

  async function loadProfile() {
    const { data: { user: authUser } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → authUser=null; stop før authUser.id (auth-flow redirecter til /login)
    if (!authUser) { setLoading(false); return; }
    const [{ data: userData }, { data: teamData }] = await Promise.all([
      supabase.from("users").select("discord_id, discord_handle, username, email, role").eq("id", authUser.id).maybeSingle(),
      supabase.from("teams").select("id, name, manager_name").eq("user_id", authUser.id).maybeSingle(),
    ]);
    setUser(userData);
    setDiscordId(userData?.discord_id || "");
    setDiscordHandle(userData?.discord_handle || "");
    setUsernameInput(userData?.username || "");
    setEmailInput(userData?.email || "");
    setTeam(teamData);
    setTeamName(teamData?.name || "");
    setManagerName(teamData?.manager_name || "");
    await Promise.all([
      refreshDmStatus(), refreshAssistantSettings(), refreshForumCategories(), refreshBetaAccess(),
    ]);
    setLoading(false);
  }

  // #5259: een laesning af BAADE kontakten (users.is_beta_tester) og
  // ansoegningens status, udledt server-side til een `state`. Fejler kaldet,
  // bliver kortet staaende uden knap frem for at gaette — det modsatte ville
  // vise "bed om at komme med" til en der allerede ER med.
  async function refreshBetaAccess() {
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await apiFetch(`${API}/api/me/beta-access`, { headers }, { source: "beta-access" });
      if (res.ok) setBetaAccess(res.data);
    } catch {
      // best-effort — kortet staar uden knap indtil naeste indlaesning
    }
  }

  // Een handler til begge veje: ansoeg, og traek sig (som daekker BAADE en
  // ubesvaret ansoegning og at forlade gruppen igen). Serveren afgoer hvad der
  // er lovligt ud fra tilstanden — klienten beder kun om det.
  async function submitBetaAction(action) {
    if (savingBeta) return;
    // Svaret paa en tilbagetraekning er det samme uanset hvad der blev trukket
    // ("none"), saa hvilken kvittering spilleren skal se, afgoeres FOER kaldet.
    const wasMember = betaAccess?.state === "member";
    setSavingBeta(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) { showMsg(t("discord.noSession"), "error"); return; }
      const res = await apiFetch(
        `${API}/api/me/beta-access/${action}`, { method: "POST", headers }, { source: "beta-access-action" },
      );
      // 429 er allerede bremset af apiFetch (stille backoff) — ingen fejlkasse.
      if (res.limited) return;
      // #5322: en transportfejl KASTER ikke gennem apiFetch, den kommer tilbage
      // som { status: 0, networkError: true }. Uden denne gren ville den falde
      // i !res.ok nedenfor og blive vist som en serverfejl — og telemetrien i
      // catch'en, der netop skal kunne skelne "vi naaede aldrig serveren",
      // ville aldrig loebe (CodeRabbit).
      if (res.networkError) {
        showMsg(t("errors:generic.networkError"), "error");
        reportActionFailure("profile_beta_access", {
          reason: "network", cause: res.error, context: { action },
        });
        return;
      }
      const data = res.data ?? {};
      // 503 = migrationen er ikke applied endnu (auto-migrate venter ~180 s
      // efter deploy). Ikke spillerens fejl, og ikke en fejl der skal
      // rapporteres — valget er bare ikke muligt endnu.
      if (res.status === 503) { showMsg(t("beta.unavailable"), "error"); return; }
      if (!res.ok) {
        // 409 baerer den FRISKE tilstand med: fladen var uenig med serveren,
        // og serverens svar er den der vinder.
        if (data?.state) { setBetaAccess(data); invalidateTransferListings2176(); }
        showMsg(data.error || t("errors:generic.serverError"), "error");
        return;
      }
      setBetaAccess(data);
      invalidateTransferListings2176();
      if (action === "request") showMsg(t("beta.requested"));
      else showMsg(wasMember ? t("beta.left") : t("beta.cancelled"));
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_beta_access", { reason: "network", cause, context: { action } });
    } finally {
      setSavingBeta(false);
    }
  }

  // #5013: abonnement pr. forum-kategori. Samme normalisering som forumsiden
  // (frontend/src/lib/forumCategoryMutes.js) — et fejlet kald falder til
  // "følger alt", aldrig til dæmpet.
  // getAuthHeaders() ligger INDE i try'en: en fejlet session-refresh ville
  // ellers afvise dette promise, og loadProfile()'s Promise.all nåede aldrig
  // setLoading(false) — profilen ville hænge på loaderen (CodeRabbit).
  async function refreshForumCategories() {
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch(`${API}/api/forum/category-mutes`, { headers });
      if (res.ok) setForumCategories(normalizeCategoryMutes(await res.json()));
    } catch {
      // best-effort — listen står som "følger alt" indtil næste indlæsning
    }
  }

  // Optimistisk toggle, rulles tilbage ved fejl (samme mønster som forumsiden).
  async function toggleForumCategory(category, follow) {
    if (savingForumCategory) return;
    const previous = forumCategories;
    setSavingForumCategory(category);
    setForumCategories(applyCategoryMute(previous, category, !follow));
    try {
      const headers = await getAuthHeaders();
      if (!headers) throw new Error("no session");
      const res = await fetch(`${API}/api/forum/category-mutes`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ category, muted: !follow }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Nav-prikken afledes af valget på backend — bed layoutet hente den igen.
      window.dispatchEvent(new Event("cz:forum-thread-read"));
    } catch (err) {
      setForumCategories(previous);
      reportActionFailure("profile_forum_category_mute", { reason: "network", cause: err });
      showMsg(t("forumCategories.saveFailed"), "error");
    } finally {
      setSavingForumCategory(null);
    }
  }

  // #4201: assistentens tilstand er runtime-styret (app_config). Kortet vises kun
  // naar tilstanden er "opt_in" — i de to andre tilstande er der intet at vaelge.
  async function refreshAssistantSettings() {
    const headers = await getAuthHeaders();
    if (!headers) return;
    try {
      const res = await fetch(`${API}/api/me/assistant-settings`, { headers });
      if (res.ok) setAssistant(await res.json());
    } catch {
      // best-effort — uden svar vises kortet ikke (fail-safe: ingen tom kontakt)
    }
  }

  async function refreshDmStatus() {
    const headers = await getAuthHeaders();
    if (!headers) return;
    try {
      const res = await fetch(`${API}/api/me/discord-status`, { headers });
      if (res.ok) setDmStatus(await res.json());
    } catch {
      // best-effort — UI viser bare tom status
    }
  }

  function showMsg(text, type = "success") {
    setMsg({ text, type });
    setTimeout(() => setMsg({ text: "" }), 3000);
  }

  async function getAuthHeaders() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return null;

    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
    };
  }

  // #2813: hent signeret auto-login-link til Aluntas kundeportal (opsigelse,
  // kvitteringer, kortskift). Linket udløber efter 15 min og åbnes i ny fane.
  async function openSubscriptionPortal() {
    setOpeningPortal(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) throw new Error("no session");
      const res = await fetch(`${API}/api/billing/portal`, { method: "POST", headers });
      if (!res.ok) throw new Error(`portal ${res.status}`);
      const { portal_url } = await res.json();
      if (!portal_url || !/^https:\/\//.test(portal_url)) throw new Error("missing portal_url");
      window.open(portal_url, "_blank", "noopener,noreferrer");
    } catch {
      showMsg(t("subscription.portalError"), "error");
    } finally {
      setOpeningPortal(false);
    }
  }

  async function saveDiscordId() {
    const trimmed = discordId.trim();
    if (trimmed && !/^\d{17,19}$/.test(trimmed)) {
      showMsg(t("discord.idError"), "error");
      return;
    }
    setSavingDiscord(true);
    const { data: { user: authUser } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → authUser=null; stop før authUser.id (auth-flow redirecter til /login)
    if (!authUser) { setSavingDiscord(false); return; }
    const { error } = await supabase
      .from("users")
      .update({ discord_id: trimmed || null })
      .eq("id", authUser.id);
    if (error) showMsg(error.message, "error");
    else showMsg(t("discord.idSaved"));
    await refreshDmStatus();
    setSavingDiscord(false);
  }

  // #5012: separat, offentligt Discord-BRUGERNAVN — vises på managerprofilen
  // (/managers/:teamId), i modsætning til discord_id ovenfor der kun bruges
  // internt til bot-DM-levering (#2161). Samme direkte-til-Supabase-mønster
  // som saveDiscordId: kolonne-scopet UPDATE-grant + eksisterende RLS-policy
  // "Users can update own profile" (se database/2026-09-08-5012-discord-handle.sql).
  async function saveDiscordHandle() {
    const { valid, value } = parseDiscordHandle(discordHandle);
    if (!valid) {
      showMsg(t("discord.handleError"), "error");
      return;
    }
    setSavingDiscordHandle(true);
    // #3628-mønstret (CodeRabbit-fund på #5012): try/finally om HELE kroppen —
    // ikke kun happy-path'en. Uden det holder knappen sig i "Gemmer..." for
    // evigt hvis getUser()/update() kaster (tabt net, udløbet token), fordi
    // setSavingDiscordHandle(false) i bunden aldrig nås. Samme kur som
    // toggleDmEnabled/sendTestDm/saveTeamInfo ovenfor.
    try {
      const { data: { user: authUser } } = await supabase.auth.getUser();
      // #1792: udløbet/ugyldig session → authUser=null; stop før authUser.id (auth-flow redirecter til /login)
      if (!authUser) return;
      const { error } = await supabase
        .from("users")
        .update({ discord_handle: value })
        .eq("id", authUser.id);
      if (error) showMsg(error.message, "error");
      else {
        setDiscordHandle(value || "");
        setUser(prev => ({ ...prev, discord_handle: value }));
        showMsg(value ? t("discord.handleSaved") : t("discord.handleCleared"));
      }
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_discord_handle_save", { reason: "network", cause });
    } finally {
      setSavingDiscordHandle(false);
    }
  }

  // #1746: skift brugernavn via backend (case-insensitivt unikheds-tjek +
  // validering). Backend er source-of-truth for unikhed; 3-20 tegn spejles her
  // for hurtig feedback uden et round-trip.
  async function saveUsername() {
    const trimmed = usernameInput.trim();
    if (trimmed === (user?.username || "")) return;
    if (!/^[A-Za-z0-9_-]{3,20}$/.test(trimmed)) {
      showMsg(t("account.usernameError"), "error");
      return;
    }
    setSavingUsername(true);
    const headers = await getAuthHeaders();
    if (!headers) {
      showMsg(t("account.noSession"), "error");
      setSavingUsername(false);
      return;
    }
    try {
      const res = await fetch(`${API}/api/me/username`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ username: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showMsg(res.status === 409 ? t("account.usernameTaken") : data.error || t("account.usernameError"), "error");
      } else {
        setUser(prev => ({ ...prev, username: data.username }));
        setUsernameInput(data.username);
        showMsg(t("account.usernameSaved"));
      }
    } catch {
      showMsg(t("account.noSession"), "error");
    }
    setSavingUsername(false);
  }

  // #1746: skift e-mail gennem Supabase Auth. updateUser({ email }) sender en
  // bekraeftelsesmail til den NYE adresse (og — afhængigt af projekt-config —
  // også til den gamle). public.users.email synces først NÅR linket er klikket,
  // via auth.users-trigger (2026-06-23-account-email-username.sql). Derfor viser
  // vi en "tjek din indbakke"-besked frem for at ændre visningen optimistisk.
  async function saveEmail() {
    const trimmed = emailInput.trim();
    setEmailNotice("");
    if (trimmed === (user?.email || "")) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      showMsg(t("account.emailError"), "error");
      return;
    }
    setSavingEmail(true);
    const { error } = await supabase.auth.updateUser({ email: trimmed });
    if (error) {
      showMsg(mapSupabaseAuthError(error, t), "error");
    } else {
      setEmailNotice(t("account.emailPending", { email: trimmed }));
    }
    setSavingEmail(false);
  }

  // #3628: try/finally om HELE kroppen — ikke kun om fetch'en. getAuthHeaders()
  // kalder supabase.auth.getSession(), som selv går på nettet når token'et skal
  // fornyes; falder nettet væk dér, kastede den lige så tavst som fetch'en.
  // Uden finally blev setSavingDmEnabled(false) aldrig kørt: Discord-DM-toggle'n
  // sad fast i gemmer-tilstand uden fejlbesked. Samme kur som #3619.
  async function toggleDmEnabled(enabled) {
    setSavingDmEnabled(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) {
        showMsg(t("discord.noSession"), "error");
        return;
      }
      const res = await fetch(`${API}/api/me/discord-dm-enabled`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled }),
      });
      // .catch(() => ({})) — et non-JSON svar (fx en 502 fra proxy'en) kastede
      // før på res.json() og landede i samme fastlåste tilstand.
      const data = await res.json().catch(() => ({}));
      if (!res.ok) showMsg(data.error || t("errors:generic.serverError"), "error");
      else {
        setDmStatus(prev => ({ ...prev, dm_enabled: data.dm_enabled }));
        showMsg(enabled ? t("discord.dmOn") : t("discord.dmOff"));
      }
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_discord_dm_enabled", {
        reason: "network",
        cause,
        context: { enabled },
      });
    } finally {
      setSavingDmEnabled(false);
    }
  }

  // #3628-moenstret: try/finally om HELE kroppen, saa kontakten aldrig saetter
  // sig fast i gemmer-tilstand hvis nettet falder vaek under getAuthHeaders().
  async function toggleAssistantAutopick(enabled) {
    setSavingAssistant(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) {
        showMsg(t("discord.noSession"), "error");
        return;
      }
      const res = await fetch(`${API}/api/me/assistant-settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) showMsg(data.error || t("errors:generic.serverError"), "error");
      else {
        setAssistant(prev => ({ ...prev, autopick_enabled: data.autopick_enabled }));
        showMsg(enabled ? t("assistant.on") : t("assistant.off"));
      }
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_assistant_autopick", {
        reason: "network",
        cause,
        context: { enabled },
      });
    } finally {
      setSavingAssistant(false);
    }
  }

  // #4983: paamindelsen foer udtagelsesfristen. Egen endpoint frem for et felt
  // paa assistant-settings, fordi den PATCH er gated paa opt_in-tilstanden —
  // paamindelsen er ren UI og virker i alle tre tilstande.
  async function toggleSelectionReminder(enabled) {
    setSavingSelectionReminder(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) {
        showMsg(t("discord.noSession"), "error");
        return;
      }
      const res = await fetch(`${API}/api/me/selection-reminder-settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json().catch(() => ({}));
      // 503 = migrationen er ikke applied endnu (auto-migrate venter ~180 s
      // efter deploy). Ikke en fejl der skal rapporteres — valget er bare ikke
      // gemt endnu. Samme eksisterende "prøv igen om lidt"-besked som enhver
      // anden midlertidig serverfejl, ingen ny streng.
      if (res.status === 503) showMsg(t("errors:generic.serverError"), "error");
      else if (!res.ok) showMsg(data.error || t("errors:generic.serverError"), "error");
      else {
        setAssistant(prev => ({ ...prev, selection_reminder_enabled: data.selection_reminder_enabled }));
        // Layout og PlanningHubPage har hver sin useSelectionReminder-state og
        // opdaterer ellers først om op til 5 minutter: uden det her ville
        // nav-markeringen blive stående efter at spilleren har slået
        // påmindelsen fra (og udeblive efter at have slået den til).
        refreshSelectionReminder();
        showMsg(enabled ? t("selectionReminder.on") : t("selectionReminder.off"));
      }
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_selection_reminder", {
        reason: "network",
        cause,
        context: { enabled },
      });
    } finally {
      setSavingSelectionReminder(false);
    }
  }

  async function toggleDmPref(prefKey, enabled) {
    // Læses FØR den optimistiske opdatering, så tilbagerulningen er lokal.
    // refreshDmStatus() kan IKKE bære den: den er selv et fetch med en tavs
    // catch, så på et tabt net — præcis det scenarie #3628 handler om — ville
    // den no-oppe og lade den optimistiske værdi stå. Fladen ville lyve igen,
    // bare et lag længere inde. Er nøglen fraværende i dag, ruller vi tilbage
    // til undefined, hvilket er den sande "ikke sat"-tilstand.
    const previous = dmStatus?.dm_prefs?.[prefKey];
    const revert = () => setDmStatus(prev => ({
      ...prev,
      dm_prefs: { ...(prev?.dm_prefs || {}), [prefKey]: previous },
    }));
    try {
      const headers = await getAuthHeaders();
      if (!headers) { showMsg(t("discord.noSession"), "error"); return; }
      // Optimistic; revert to server truth on error.
      setDmStatus(prev => ({ ...prev, dm_prefs: { ...(prev?.dm_prefs || {}), [prefKey]: enabled } }));
      const res = await fetch(`${API}/api/me/discord-dm-prefs`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ prefs: { [prefKey]: enabled } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showMsg(data.error || t("errors:generic.serverError"), "error");
        revert();
        await refreshDmStatus();
      } else {
        setDmStatus(prev => ({ ...prev, dm_prefs: data.dm_prefs }));
      }
    } catch (cause) {
      // #3628, værst af de fire: den optimistiske opdatering ovenfor blev ALDRIG
      // rullet tilbage når fetch'en kastede. Spilleren så en DM-type slået til
      // som serveren aldrig fik at vide om — fladen løj, ikke bare tav.
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_discord_dm_pref", {
        reason: "network",
        cause,
        context: { prefKey, enabled },
      });
      revert();
      // Best-effort gensynkronisering oveni; tilbagerulningen er allerede sket.
      await refreshDmStatus();
    }
  }

  async function sendTestDm() {
    setTestingDm(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) {
        showMsg(t("discord.noSession"), "error");
        return;
      }
      const res = await fetch(`${API}/api/me/discord-dm-test`, { method: "POST", headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) showMsg(data.error || t("errors:generic.serverError"), "error");
      else showMsg(t("discord.testSent"));
    } catch (cause) {
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_discord_dm_test", { reason: "network", cause });
    } finally {
      setTestingDm(false);
    }
  }

  async function saveTeamInfo() {
    if (!teamName.trim() || teamName.trim().length < 3) {
      showMsg(t("team.errorTeamName"), "error");
      return;
    }
    if (!managerName.trim() || managerName.trim().length < 2) {
      showMsg(t("team.errorManagerName"), "error");
      return;
    }
    setSavingTeam(true);

    try {
      const headers = await getAuthHeaders();
      if (!headers) {
        showMsg(t("team.errorNoSession"), "error");
        return;
      }

      const res = await fetch(`${API}/api/teams/my`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          name: teamName.trim(),
          manager_name: managerName.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        showMsg(data.error || t("errors:generic.serverError"), "error");
      } else {
        setTeam(data.team);
        setTeamName(data.team.name || "");
        setManagerName(data.team.manager_name || "");
        showMsg(team ? t("team.saved") : t("team.created"));
      }
    } catch (cause) {
      // #3628: hold-/managernavn sad fast i "Gemmer..." på et tabt net.
      showMsg(t("errors:generic.networkError"), "error");
      reportActionFailure("profile_team_info_save", { reason: "network", cause });
    } finally {
      setSavingTeam(false);
    }
  }

  if (loading) return (
    <PageLoader />
  );

  const canEditTeam = Boolean(team) || user?.role === "manager";

  const discordEvents = [
    t("discord.eventOutbid"),
    t("discord.eventWonAuction"),
    t("discord.eventTransferOffer"),
    t("discord.eventOfferResolved"),
    t("discord.eventNewAuction"),
    t("discord.eventSeasonChange"),
  ];

  // Per-type Discord DM toggles, grouped as in the settings design. Keys match
  // the pref keys enforced in backend/lib/discordDmPrefs.js.
  const DM_PREF_GROUPS = [
    { group: "auctions", keys: ["auction_outbid", "auction_won", "watchlist_rider_auction"] },
    { group: "transfers", keys: ["transfer_offer", "transfer_response"] },
    { group: "club", keys: ["board_update"] },
  ];

  const renderMessageBanner = (className = "") => {
    if (!msg.text) return null;
    const error = msg.type === "error";
    const Icon = error ? XIcon : CheckIcon;
    return (
      <div className={`flex items-start gap-2 rounded-cz border px-4 py-2.5 text-sm
        ${error
          ? "bg-cz-danger-bg text-cz-danger border-cz-danger/30"
          : "bg-cz-success-bg text-cz-success border-cz-success/30"} ${className}`}>
        <Icon size={16} className="mt-0.5 shrink-0" />
        <span>{msg.text}</span>
      </div>
    );
  };

  // #4983: paamindelsens to trin kommer FRA serveren (GET /api/me/assistant-settings),
  // aldrig fra copy. window = SELECTION_REMINDER_WINDOW_HOURS, urgent =
  // app_config.assistant_late_fill_hours. Se hint-teksten nedenfor.
  // null (ikke 0) naar tallet mangler: Number(null) er 0 og ville sende "inden
  // for 0 timer" ud paa fladen.
  const positiveHours = value => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
  const selectionReminderWindowHours = positiveHours(assistant?.selection_reminder_window_hours);
  const selectionReminderUrgentHours = positiveHours(assistant?.late_fill_hours);
  // Kontakten maa foerst kunne bruges naar vi KENDER den gemte vaerdi. Er kaldet
  // fejlet (assistant er stadig null), ville `!== false` vise den som TIL og
  // lade spilleren overskrive en indstilling ingen har laest.
  const selectionReminderLoaded = typeof assistant?.selection_reminder_enabled === "boolean";

  return (
    // #2253: translate="no" — browser-oversættere muterede React's tekst-noder og
    // udløste NotFoundError-crashes (Sentry-events med url=/profile). Se PR #2272.
    <div translate="no" className="max-w-xl mx-auto">
      <PageHeader title={t("header.title")} subtitle={t("header.subtitle")} />

      <Tabs value={activeTab} onChange={setTab}>
        <TabList label={t("tabs.label")} className="mb-4">
          {SETTINGS_TABS.map(key => (
            <Tab key={key} value={key}>{t(`tabs.${key}`)}</Tab>
          ))}
        </TabList>

        {/* Kvitteringen (renderMessageBanner) stod foer i Konto-kortet, og paa
            den lange side var den i det mindste et sted. Med faner ville et valg
            paa en anden fane ellers give en kvittering spilleren aldrig ser, saa
            den staar oeverst i fanen naar fanen ikke selv har en. */}
        {!(activeTab === "account" || (activeTab === "notifications" && !team)) && renderMessageBanner("mb-4")}

        <TabPanel value="account">
          {/* Account info */}
          <Card id={settingsSectionId("account")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("account.title")}</h2>
            <div className="space-y-4">
              {/* Username */}
              <Field label={t("account.username")} htmlFor="profile-username">
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input
                    id="profile-username"
                    type="text"
                    value={usernameInput}
                    onChange={e => setUsernameInput(e.target.value)}
                    minLength={3}
                    maxLength={20}
                    autoComplete="username"
                    className="flex-1"
                  />
                  <Button
                    onClick={saveUsername}
                    loading={savingUsername}
                    disabled={usernameInput.trim() === (user?.username || "")}
                    variant="secondary"
                    className="sm:w-auto"
                  >
                    {savingUsername ? t("account.saving") : t("account.saveUsername")}
                  </Button>
                </div>
                <p className="text-cz-3 text-xs mt-2">{t("account.usernameHelp")}</p>
              </Field>

              {/* Email */}
              <Field label={t("account.email")} htmlFor="profile-email">
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input
                    id="profile-email"
                    type="email"
                    value={emailInput}
                    onChange={e => { setEmailInput(e.target.value); setEmailNotice(""); }}
                    autoComplete="email"
                    data-clarity-mask="True"
                    className="flex-1"
                  />
                  <Button
                    onClick={saveEmail}
                    loading={savingEmail}
                    disabled={emailInput.trim() === (user?.email || "")}
                    variant="secondary"
                    className="sm:w-auto"
                  >
                    {savingEmail ? t("account.saving") : t("account.saveEmail")}
                  </Button>
                </div>
                <p className="text-cz-3 text-xs mt-2">{t("account.emailHelp")}</p>
                {emailNotice && (
                  <div className="mt-2 flex items-start gap-2 rounded-cz border border-cz-accent/30 bg-cz-accent/10 px-3 py-2 text-xs text-cz-accent-t">
                    <InboxIcon size={14} className="mt-0.5 shrink-0" />
                    <span>{emailNotice}</span>
                  </div>
                )}
              </Field>

              {renderMessageBanner()}

              {(user?.role === "admin" || betaAccess?.is_beta_tester) && (
                <div className="flex flex-wrap gap-2">
                  {user?.role === "admin" && (
                    <span className="text-xs bg-cz-danger-bg text-cz-danger border border-cz-danger/30 px-2 py-0.5 rounded-cz-pill">{t("account.adminBadge")}</span>
                  )}
                  {/* #5259: maerket er den ENESTE synlige forskel paa en beta-tester
                      uden for de funktioner der staar i stadie `beta`. */}
                  {betaAccess?.is_beta_tester && (
                    <span className="text-xs bg-cz-accent/10 text-cz-accent-t border border-cz-accent/30 px-2 py-0.5 rounded-cz-pill">{t("beta.badge")}</span>
                  )}
                </div>
              )}
            </div>
          </Card>

          {/* Abonnement (#2813) — kun Pro-konti; opsigelse sker i Alunta-portalen */}
          {isPro && (
            <Card id={settingsSectionId("subscription")} className="p-5 mb-4">
              <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("subscription.title")}</h2>
              <p className={`text-cz-2 text-sm ${isPlayApp() ? "" : "mb-1"}`}>
                {isFounder ? t("subscription.statusFounder") : t("subscription.statusPro")}
              </p>
              {/* #6584: i Play-appen kun status, ingen knapper eller vilkår (ejer 16/12). */}
              {!isPlayApp() && (
                <>
                  <p className="text-cz-3 text-xs mb-4">{t("subscription.manageHint")}</p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Button type="button" onClick={openSubscriptionPortal} disabled={openingPortal} className="flex-1">
                      {t("subscription.manage")}
                    </Button>
                    <Link
                      to={i18n.language?.startsWith("da") ? "/handelsbetingelser" : "/terms"}
                      className={`${buttonClass({ variant: "secondary" })} flex-1 text-center no-underline`}
                    >
                      {t("subscription.readTerms")}
                    </Link>
                  </div>
                </>
              )}
            </Card>
          )}

          {/* Team info */}
          {canEditTeam && (
            <Card id={settingsSectionId("team")} className="p-5 mb-4">
              <h2 className="text-cz-1 font-semibold text-sm mb-4">{t("team.title")}</h2>
              <div className="space-y-4">
                {!team && (
                  <div className="bg-cz-subtle border border-cz-border rounded-cz p-4">
                    <p className="text-cz-2 text-sm">
                      {t("team.notInitialized")}
                    </p>
                  </div>
                )}
                <Field label={t("team.teamNameLabel")} htmlFor="profile-team-name">
                  <Input
                    id="profile-team-name"
                    type="text"
                    value={teamName}
                    onChange={e => setTeamName(e.target.value)}
                    minLength={3}
                    maxLength={30}
                  />
                </Field>
                <Field label={t("team.managerNameLabel")} htmlFor="profile-manager-name">
                  <Input
                    id="profile-manager-name"
                    type="text"
                    value={managerName}
                    onChange={e => setManagerName(e.target.value)}
                    placeholder={t("team.managerNamePlaceholder")}
                    minLength={2}
                    maxLength={50}
                  />
                </Field>

                {renderMessageBanner()}

                <Button onClick={saveTeamInfo} loading={savingTeam} fullWidth>
                  {savingTeam ? t("team.saving") : team ? t("team.save") : t("team.create")}
                </Button>
                {/* #5115: only while the page behind it is open for this player. */}
                {team && teamLookEnabled && (
                  <Link to="/team/look" className={`${buttonClass({ variant: "secondary", fullWidth: true })} no-underline`}>
                    {t("team.look")}
                  </Link>
                )}
              </div>
            </Card>
          )}
        </TabPanel>

        <TabPanel value="notifications">
          <PushNotificationsCard />
          <Suspense fallback={null}><SpoilerShieldSettingsCard /></Suspense>
          {/* Paamindelse foer udtagelsesfristen (#4983) — vises ALTID: den er ren
              UI-tilstand og afhaenger ikke af assistentens tilstand. */}
          <Card id={settingsSectionId("selection-reminder")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("selectionReminder.title")}</h2>
            <p className="text-cz-3 text-xs mb-4">{t("selectionReminder.subtitle")}</p>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="profile-selection-reminder" className="text-cz-1 text-sm font-medium">
                {t("selectionReminder.toggleLabel")}
              </label>
              <Toggle
                id="profile-selection-reminder"
                checked={selectionReminderLoaded && assistant.selection_reminder_enabled}
                disabled={!selectionReminderLoaded || savingSelectionReminder}
                onChange={e => toggleSelectionReminder(e.target.checked)}
              />
            </div>
            {/* De to trin er RUNTIME-tal, ikke copy: gul er
                SELECTION_REMINDER_WINDOW_HOURS og roed er
                app_config.assistant_late_fill_hours (ASSISTANT_RULES §1b: "flyttes
                assistant_late_fill_hours, flytter det roede trin med af sig selv").
                Skrev vi 36/24 i strengen, ville teksten lyve foerste gang horisonten
                justeres — D-034 har den eksplicit som et aabent punkt. Kender vi dem
                ikke endnu (svaret er ikke hentet), staar den tal-loese variant. */}
            <p className="text-cz-3 text-xs leading-relaxed mt-3">
              {selectionReminderWindowHours && selectionReminderUrgentHours
                ? t("selectionReminder.toggleHint", {
                    windowHours: selectionReminderWindowHours,
                    urgentHours: selectionReminderUrgentHours,
                  })
                : t("selectionReminder.toggleHintGeneric")}
            </p>
          </Card>

          {/* Forum-kategorier (#5013) — samlet oversigt over hvilke kategorier der
              må sige til når der er nyt. Samme valg som til/fra-kontrollen i
              kategori-hovedet på forumsiden; de deler
              frontend/src/lib/forumCategoryMutes.js. */}
          <Card id={settingsSectionId("forum-categories")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("forumCategories.title")}</h2>
            <p className="text-cz-3 text-xs mb-4 leading-relaxed">{t("forumCategories.hint")}</p>
            <div className="space-y-2">
              {FORUM_CATEGORY_KEYS.map(key => {
                const following = !forumCategories.some(row => row.category === key && row.muted);
                return (
                  <div key={key} className="flex items-center justify-between gap-3">
                    <p className="text-cz-1 text-sm min-w-0">{t(`forum:categories.${key}`)}</p>
                    <Toggle
                      id={`forum-category-${key}`}
                      // Kategori-navnet står som en søskende-<p>, ikke i labelen —
                      // uden aria-label ville en skærmlæser høre en række unavngivne
                      // switches (CodeRabbit, #5013).
                      aria-label={t(`forum:categories.${key}`)}
                      checked={following}
                      disabled={savingForumCategory === key}
                      onChange={e => toggleForumCategory(key, e.target.checked)}
                    />
                  </div>
                );
              })}
            </div>
            <p className="text-cz-3 text-xs mt-4 pt-3 border-t border-cz-border">
              {t("forumCategories.summary", { count: followedCategoryCount(forumCategories), total: FORUM_CATEGORY_KEYS.length })}
            </p>
          </Card>

          {/* Discord integration */}
          <Card id={settingsSectionId("discord")} className="p-5">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-8 h-8 rounded-cz bg-cz-discord/20 flex items-center justify-center">
                <DiscordIcon size={18} className="text-cz-discord" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-cz-1 font-semibold text-sm">{t("discord.title")}</h2>
                <p className="text-cz-3 text-xs">{t("discord.subtitle")}</p>
              </div>
            </div>

            {/* DM-status badge */}
            {dmStatus && (
              dmStatus.discord_id ? (
                !/^\d{17,19}$/.test(dmStatus.discord_id) ? (
                  <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-danger-bg text-cz-danger border-cz-danger/30 text-xs flex items-start gap-2">
                    <XIcon size={14} className="mt-0.5 shrink-0" />
                    <span>
                      {t("discord.statusUsernamePre")}<code className="font-mono">{dmStatus.discord_id}</code>{t("discord.statusUsernamePost")}
                    </span>
                  </div>
                ) : dmStatus.bot_configured ? (
                  dmStatus.dm_enabled ? (
                    <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-success-bg text-cz-success border-cz-success/30 text-xs flex items-center gap-2">
                      <CheckIcon size={14} className="shrink-0" />
                      <span>{t("discord.statusConnected")}</span>
                    </div>
                  ) : (
                    <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-warning-bg text-cz-warning border-cz-warning/30 text-xs flex items-center gap-2">
                      <ClockIcon size={14} className="shrink-0" />
                      <span>{t("discord.statusDmOff")}</span>
                    </div>
                  )
                ) : (
                  <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-warning-bg text-cz-warning border-cz-warning/30 text-xs flex items-center gap-2">
                    <AlertTriangleIcon size={14} className="shrink-0" />
                    <span>{t("discord.statusBotMissing")}</span>
                  </div>
                )
              ) : dmStatus.auto_disconnected ? (
                /* #3130: vi afkoblede selv en død kobling (spilleren havde forladt
                   vores Discord-server, så botten kunne ikke længere skrive til ham).
                   Uden denne besked ligner det bare "du har aldrig tilsluttet". */
                <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-warning-bg text-cz-warning border-cz-warning/30 text-xs flex items-start gap-2">
                  <AlertTriangleIcon size={14} className="mt-0.5 shrink-0" />
                  <span>{t("discord.statusAutoDisconnected")}</span>
                </div>
              ) : (
                <div className="mb-4 px-4 py-2.5 rounded-cz border bg-cz-danger-bg text-cz-danger border-cz-danger/30 text-xs flex items-center gap-2">
                  <XIcon size={14} className="shrink-0" />
                  <span>{t("discord.statusIdMissing")}</span>
                </div>
              )
            )}

            <div className="bg-cz-subtle border border-cz-border rounded-cz p-4 mb-4">
              <p className="text-cz-2 text-xs leading-relaxed">
                {t("discord.intro")}
              </p>
            </div>

            {/* #5012: offentligt Discord-brugernavn — vises på managerprofilen når
                udfyldt. Adskilt fra Discord-ID'et nedenfor, der kun bruges internt
                til bot-DM-levering (#2161) og aldrig er offentligt synligt. */}
            <Field
              label={t("discord.handleLabel")}
              htmlFor="profile-discord-handle"
              className="mb-4"
            >
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  id="profile-discord-handle"
                  type="text"
                  value={discordHandle}
                  onChange={e => setDiscordHandle(e.target.value)}
                  placeholder={t("discord.handlePlaceholder")}
                  minLength={2}
                  maxLength={32}
                  autoComplete="off"
                  data-clarity-mask="True"
                  className="flex-1 font-mono focus:border-cz-discord"
                />
                <Button
                  onClick={saveDiscordHandle}
                  loading={savingDiscordHandle}
                  disabled={discordHandle.trim() === (user?.discord_handle || "")}
                  variant="secondary"
                  className="sm:w-auto"
                >
                  {savingDiscordHandle ? t("discord.saving") : t("discord.handleSave")}
                </Button>
              </div>
              <p className="text-cz-3 text-xs mt-2">{t("discord.handleHelp")}</p>
            </Field>

            <div className="border-t border-cz-border pt-4 mb-4" />

            <Field
              label={t("discord.idLabel")}
              htmlFor="profile-discord-id"
              className="mb-4"
            >
              <Input
                id="profile-discord-id"
                type="text"
                value={discordId}
                onChange={e => setDiscordId(e.target.value)}
                placeholder={t("discord.idPlaceholder")}
                data-clarity-mask="True"
                className="font-mono focus:border-cz-discord"
              />
              <p className="text-cz-3 text-xs mt-2">
                {t("discord.idHelp")}
                <span className="block mt-1 text-cz-2">
                  {t("discord.idHelpStrong")}
                </span>
              </p>
            </Field>

            {!team && renderMessageBanner("mb-3")}

            <button
              type="button"
              onClick={saveDiscordId}
              disabled={savingDiscord}
              aria-busy={savingDiscord || undefined}
              className="inline-flex w-full items-center justify-center gap-2 rounded-cz border border-transparent px-4 py-2.5 text-sm font-semibold
                bg-cz-discord text-cz-on-accent transition-colors duration-150 ease-out
                hover:bg-cz-discord-hover active:translate-y-px
                disabled:opacity-40 disabled:pointer-events-none"
            >
              {savingDiscord && (
                <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-cz-pill border-2 border-current border-t-transparent" />
              )}
              {savingDiscord ? t("discord.saving") : t("discord.save")}
            </button>

            {/* DM-toggle + test-knap (kun når ID er sat) */}
            {dmStatus?.discord_id && (
              <div className="mt-4 bg-cz-subtle border border-cz-border rounded-cz p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-cz-1 text-sm font-medium">{t("discord.toggleLabel")}</span>
                  <Toggle
                    id="profile-dm-enabled"
                    checked={dmStatus.dm_enabled}
                    disabled={savingDmEnabled}
                    onChange={e => toggleDmEnabled(e.target.checked)}
                  />
                </div>
                <p className="text-cz-3 text-xs leading-relaxed">
                  {t("discord.toggleHint")}
                </p>

                {/* Per-type DM prefs. Greyed + disabled when the master DM is off. */}
                <div className="pt-1 space-y-3 border-t border-cz-border">
                  <p className="text-cz-3 text-xs font-medium pt-3">{t("discord.prefs.heading")}</p>
                  {!dmStatus.dm_enabled && (
                    <p className="text-cz-4 text-xs">{t("discord.prefs.masterOffHint")}</p>
                  )}
                  <div className={dmStatus.dm_enabled ? "space-y-3" : "space-y-3 opacity-50"}>
                    {DM_PREF_GROUPS.map(({ group, keys }) => (
                      <div key={group}>
                        <p className="text-cz-3 text-2xs font-semibold mb-1.5">{t(`discord.prefs.group.${group}`)}</p>
                        <div className="space-y-2">
                          {keys.map(key => (
                            <div key={key} className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-cz-1 text-sm">{t(`discord.prefs.${key}.label`)}</p>
                                <p className="text-cz-3 text-xs leading-snug">{t(`discord.prefs.${key}.desc`)}</p>
                              </div>
                              <Toggle
                                id={`dm-pref-${key}`}
                                checked={dmStatus.dm_prefs?.[key] !== false}
                                disabled={!dmStatus.dm_enabled}
                                onChange={e => toggleDmPref(key, e.target.checked)}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <Button
                  onClick={sendTestDm}
                  disabled={testingDm || !dmStatus.bot_configured}
                  loading={testingDm}
                  variant="secondary"
                  size="sm"
                  fullWidth
                >
                  {testingDm ? t("discord.testSending") : dmStatus.bot_configured ? t("discord.testSend") : t("discord.testBotMissing")}
                </Button>
              </div>
            )}

            {!dmStatus?.discord_id && (
              <div className="mt-4 bg-cz-subtle border border-cz-border rounded-cz p-3">
                <p className="text-cz-3 text-xs font-medium mb-2">{t("discord.eventsTitle")}</p>
                <ul className="space-y-1">
                  {discordEvents.map(item => (
                    <li key={item} className="flex items-center gap-2 text-cz-3 text-xs">
                      <CheckIcon size={13} className="text-cz-success shrink-0" /> {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        </TabPanel>

        <TabPanel value="preferences">
          {/* Tema */}
          <Card id={settingsSectionId("appearance")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("appearance.title")}</h2>
            <p className="text-cz-3 text-xs mb-4">{t("appearance.subtitle")}</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {THEME_OPTIONS.map(value => {
                const active = theme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTheme(value)}
                    aria-pressed={active}
                    className={`text-left rounded-cz border px-3 py-2.5 transition-colors
                      ${active
                        ? "border-cz-accent bg-cz-accent/10"
                        : "border-cz-border bg-cz-subtle hover:border-cz-accent/40"}`}
                  >
                    <p className={`text-sm font-semibold ${active ? "text-cz-accent-t" : "text-cz-1"}`}>
                      {t(`appearance.${value}Label`)}
                    </p>
                    <p className="text-cz-3 text-2xs mt-0.5 leading-snug">{t(`appearance.${value}Hint`)}</p>
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Assistent (#4201) — kun naar tilstanden er "opt_in"; ellers er der intet valg */}
          {assistant?.mode === "opt_in" && (
            <Card id={settingsSectionId("assistant")} className="p-5 mb-4">
              <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("assistant.title")}</h2>
              <p className="text-cz-3 text-xs mb-4">{t("assistant.subtitle")}</p>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="profile-assistant-autopick" className="text-cz-1 text-sm font-medium">
                  {t("assistant.toggleLabel")}
                </label>
                <Toggle
                  id="profile-assistant-autopick"
                  checked={assistant.autopick_enabled !== false}
                  disabled={savingAssistant}
                  onChange={e => toggleAssistantAutopick(e.target.checked)}
                />
              </div>
              <p className="text-cz-3 text-xs leading-relaxed mt-3">{t("assistant.toggleHint")}</p>
            </Card>
          )}
        </TabPanel>

        <TabPanel value="privacy">
          {/* Privatliv */}
          <Card id={settingsSectionId("privacy")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("privacy.title")}</h2>
            <p className="text-cz-3 text-xs mb-4">
              {t("privacy.subtitle")}
            </p>
            <ul className="text-cz-2 text-sm space-y-1 mb-4">
              <li className="flex items-center justify-between">
                <span>{t("privacy.necessary")}</span>
                <span className="text-cz-3 text-xs">{t("privacy.alwaysOn")}</span>
              </li>
              <li className="flex items-center justify-between">
                <span>{t("privacy.analytics")}</span>
                <span className={consent.analytics ? "text-cz-success text-xs font-semibold" : "text-cz-3 text-xs"}>
                  {consent.analytics ? t("privacy.accepted") : t("privacy.declined")}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>{t("privacy.marketing")}</span>
                <span className={consent.marketing ? "text-cz-success text-xs font-semibold" : "text-cz-3 text-xs"}>
                  {consent.marketing ? t("privacy.accepted") : t("privacy.declined")}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>{t("privacy.email")}</span>
                <span className={consent.email_marketing ? "text-cz-success text-xs font-semibold" : "text-cz-3 text-xs"}>
                  {consent.email_marketing ? t("privacy.accepted") : t("privacy.declined")}
                </span>
              </li>
            </ul>
            <div className="flex flex-col sm:flex-row gap-2">
              <Button type="button" onClick={openBanner} className="flex-1">
                {t("privacy.changeChoices")}
              </Button>
              <Link to="/privatlivspolitik" className={`${buttonClass({ variant: "secondary" })} flex-1 text-center no-underline`}>
                {t("privacy.readPolicy")}
              </Link>
            </div>
          </Card>
        </TabPanel>

        <TabPanel value="beta">
          {/* Beta-gruppen (#5259) — vises ALTID: "bed om at komme med" er selve
              vejen ind, og den maa ikke vaere skjult for dem der ikke er med endnu.
              Knappen dukker foerst op naar tilstanden ER hentet (betaAccess !== null),
              saa ingen kan naa at trykke paa et valg der bygger paa et gaet. */}
          <Card id={settingsSectionId("beta")} className="p-5 mb-4">
            <h2 className="text-cz-1 font-semibold text-sm mb-1">{t("beta.title")}</h2>
            <p className="text-cz-3 text-xs mb-4">{t("beta.subtitle")}</p>
            {betaAccess && (
              <>
                <p className="text-cz-2 text-sm leading-relaxed">
                  {t(`beta.${betaAccess.state === "member" ? "member"
                    : betaAccess.state === "pending" ? "pending"
                    : betaAccess.state === "rejected" ? "rejected" : "none"}Body`)}
                </p>
                {betaAccess.state === "member" && (
                  <p className="text-cz-3 text-xs leading-relaxed mt-2">{t("beta.whereToReport")}</p>
                )}
                <div className="mt-4">
                  {betaAccess.state === "member" && (
                    <Button variant="secondary" loading={savingBeta} onClick={() => submitBetaAction("withdraw")}>
                      {t("beta.leaveButton")}
                    </Button>
                  )}
                  {betaAccess.state === "pending" && (
                    <Button variant="secondary" loading={savingBeta} onClick={() => submitBetaAction("withdraw")}>
                      {t("beta.cancelButton")}
                    </Button>
                  )}
                  {(betaAccess.state === "none" || betaAccess.state === "rejected") && (
                    <Button variant="secondary" loading={savingBeta} onClick={() => submitBetaAction("request")}>
                      {t("beta.requestButton")}
                    </Button>
                  )}
                </div>
              </>
            )}
          </Card>
        </TabPanel>
      </Tabs>
    </div>
  );
}
