// #5115 / #3984: "Team look". The player picks colours, the style of the name, a letter mark, jersey,
// glasses and country, and sees the result while choosing. Approved design: 22/12 (five tabs, live
// preview, three ready-made looks). T1, one gold button (docs/design/PAGE_TEMPLATES.md).
//
// Behind the switch team_identity_5115; while it is off the page sends the player back to Settings.
import { useEffect, useId, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Flag } from "../components/Flag.jsx";
import { TeamGlasses, TeamJersey, TeamMark, TeamWordmark } from "../components/teamArt/TeamArt.tsx";
import { Button, Card, CheckIcon, ErrorState, PageHeader, PageLoader, Tab, TabList, TabPanel, Tabs } from "../components/ui/index.js";
import SearchSelect from "../components/ui/SearchSelect.tsx";
import { useTeamLookData } from "../data/teamLookData.ts";
import { resolveApiError } from "../lib/apiError.js";
import { getCountryName, getCountrySearchTerms, sortCountryCodesByName } from "../lib/countryUtils.js";
import { formatNumber } from "../lib/intl.js";
import { useLeaveGuard } from "../lib/leaveGuard.ts";
import { guardUnload } from "../lib/planningWorkbench.ts";
import {
  accentColorsFor, colorContrast, GLASSES_MODELS, KIT_ORDERS, KIT_PATTERNS, LENS_KEYS, LENSES, letterOptions, MARK_STYLES,
  nameColorsFor, resolveLivery, TEAM_COLOR_KEYS, TEAM_COLORS, WORDMARK_STYLES, type Livery, type TeamColor,
} from "../lib/teamIdentity.ts";
import { refreshTeamIdentities, useTeamIdentities } from "../lib/teamIdentities.ts";
import {
  changes, lettersToChoose, lettersToStore, savedLook, SUGGESTIONS, withColor, type LookDraft,
} from "../lib/teamLook.ts";

// These kit parts are still .jsx without types; this is what they take.
const CountryFlag = Flag as unknown as ComponentType<{ code: string; className?: string; title?: string }>;

const TABS = ["colours", "name", "mark", "jersey", "country"] as const;
type TabKey = (typeof TABS)[number];
type T = (key: string, values?: object) => string;

const TILE = "relative grid min-h-11 min-w-11 cursor-pointer place-items-center rounded-cz border border-cz-border text-center text-[13px] text-cz-1 "
  + "hover:border-cz-3 has-checked:border-2 has-checked:border-cz-1 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cz-1";

/** One choice in a group: a real radio button that fills its tile. */
function Choice({ group, label, checked, onChoose, className = "", style, children }: {
  group: string; label?: string; checked: boolean; onChoose: () => void; className?: string; style?: CSSProperties; children?: ReactNode;
}) {
  return (
    <label className={`${TILE} ${className}`} style={style}>
      <input
        type="radio" name={group} aria-label={label} checked={checked} onChange={onChoose}
        className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
      />
      {children}
    </label>
  );
}

function Group({ title, hint, className, children }: { title: string; hint?: string; className: string; children: ReactNode }) {
  const hintId = useId();
  return (
    <fieldset className="mb-5 min-w-0 last:mb-0" aria-describedby={hint ? hintId : undefined}>
      <legend className="text-sm font-semibold text-cz-1">{title}</legend>
      {hint && <p id={hintId} className="text-[13px] text-cz-2">{hint}</p>}
      <div className={`mt-2 grid gap-2 ${className}`}>{children}</div>
    </fieldset>
  );
}

const CHECK_ON = (color: TeamColor) => (colorContrast("white", color) > colorContrast("black", color) ? TEAM_COLORS.white : TEAM_COLORS.black);
// The colour is the content here, so high-contrast mode must not repaint it.
const swatchStyle = (background: string, color: string): CSSProperties => ({ background, color, forcedColorAdjust: "none" });
const LENS_SHINE = "polygon(66% 0, 95.3% 0, 48.7% 100%, 19.4% 100%)"; // the slanted reflection on a square swatch
const SWATCHES = "grid-cols-[repeat(auto-fill,minmax(44px,1fr))]";

function ColourGroup({ part, colours, value, onChoose, t, hint }: {
  part: "main" | "name" | "accent"; colours: TeamColor[]; value: TeamColor; onChoose: (color: TeamColor) => void; t: T; hint?: string;
}) {
  return (
    <Group title={t(`colours.${part}`)} hint={hint} className={SWATCHES}>
      {colours.map((color) => (
        <Choice
          key={color} group={`look-${part}`} label={t(`colour.${color}`)} checked={color === value} onChoose={() => onChoose(color)}
          className="aspect-square" style={swatchStyle(TEAM_COLORS[color], CHECK_ON(color))}
        >
          {color === value && <CheckIcon size={22} strokeWidth={3} />}
        </Choice>
      ))}
    </Group>
  );
}

function ColoursTab({ look, setLook, teamName, t }: TabProps) {
  const pick = (part: "main" | "name" | "accent") => (color: TeamColor) => setLook(withColor(look, part, color));
  return (
    <>
      <div className="mb-5">
        <h2 className="text-sm font-semibold text-cz-1">{t("suggestions.title")}</h2>
        <p className="text-[13px] text-cz-2">{t("suggestions.hint")}</p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {SUGGESTIONS.map((suggestion, i) => (
            <button
              key={suggestion.main} type="button" aria-label={t("suggestions.use", { n: i + 1 })} onClick={() => setLook(suggestion)}
              className="grid h-24 min-w-0 grid-rows-[1fr_auto] overflow-hidden rounded-cz border border-cz-border hover:border-cz-3"
            >
              <span className="grid min-h-0 place-items-center px-2.5 py-2" style={{ background: TEAM_COLORS[suggestion.main] }}>
                <TeamWordmark livery={suggestion} name={teamName} align="center" className="h-[30px] w-full" />
              </span>
              <span className="p-1 text-xs text-cz-2">{t("suggestions.one", { n: i + 1 })}</span>
            </button>
          ))}
        </div>
      </div>
      <ColourGroup part="main" colours={TEAM_COLOR_KEYS} value={look.main} onChoose={pick("main")} t={t} />
      <ColourGroup part="name" colours={nameColorsFor(look.main)} value={look.name} onChoose={pick("name")} t={t} hint={t("colours.nameHint")} />
      <ColourGroup part="accent" colours={accentColorsFor(look.main, look.name)} value={look.accent} onChoose={pick("accent")} t={t} />
    </>
  );
}

function NameTab({ look, setLook, teamName, t }: TabProps) {
  return (
    <Group title={t("name.style")} hint={t("name.hint")} className="grid-cols-2">
      {WORDMARK_STYLES.map((wordmark) => (
        <Choice
          key={wordmark} group="look-wordmark" label={t(`wordmark.${wordmark}`)} checked={look.wordmark === wordmark}
          onChoose={() => setLook({ ...look, wordmark })} className="h-[72px] overflow-hidden px-3.5"
          style={swatchStyle(TEAM_COLORS[look.main], CHECK_ON(look.main))}
        >
          <TeamWordmark livery={{ ...look, wordmark }} name={teamName} align="center" className="h-[34px] w-full" />
          {/* The frame alone can drown in the team's own colour. */}
          {look.wordmark === wordmark && <CheckIcon size={18} strokeWidth={3} className="absolute end-1.5 top-1.5" />}
        </Choice>
      ))}
    </Group>
  );
}

function MarkTab({ look, setLook, teamName, t }: TabProps) {
  const letters = look.letters ?? letterOptions(teamName)[0];
  return (
    <>
      <Group title={t("mark.letters")} className="grid-flow-col justify-start">
        {lettersToChoose(teamName, look.letters).map((option) => (
          <Choice
            key={option} group="look-letters" checked={option === letters} className="px-4"
            onChoose={() => setLook({ ...look, letters: lettersToStore(teamName, option) })}
          >
            {option}
          </Choice>
        ))}
      </Group>
      <Group title={t("mark.style")} hint={t("mark.hint")} className="grid-cols-[repeat(auto-fill,minmax(76px,1fr))]">
        {MARK_STYLES.map((mark) => (
          <Choice key={mark} group="look-mark" checked={look.mark === mark} onChoose={() => setLook({ ...look, mark })} className="gap-1 py-2">
            <TeamMark livery={{ ...look, mark, letters }} className="size-[54px]" />
            {t(`markStyle.${mark}`)}
          </Choice>
        ))}
      </Group>
    </>
  );
}

function JerseyTab({ look, setLook, t }: TabProps) {
  return (
    <>
      <Group title={t("jersey.pattern")} className="grid-cols-3">
        {KIT_PATTERNS.map((kit) => (
          <Choice key={kit} group="look-kit" checked={look.kit === kit} onChoose={() => setLook({ ...look, kit })} className="px-1 py-2">
            <TeamJersey livery={{ ...look, kit }} className="w-[62px] lg:w-[72px]" />
            {t(`kit.${kit}`)}
          </Choice>
        ))}
      </Group>
      <Group title={t("jersey.order")} className="grid-cols-3">
        {KIT_ORDERS.map((parts, order) => (
          <Choice
            key={order} group="look-kit-order" label={`${t("jersey.orderOne", { n: order + 1 })}: ${parts.map((part) => t(`colour.${look[part]}`)).join(", ")}`} checked={look.kit_order === order}
            onChoose={() => setLook({ ...look, kit_order: order })} className="px-1 py-2"
          >
            <TeamJersey livery={{ ...look, kit_order: order }} className="w-[62px] lg:w-[72px]" />
          </Choice>
        ))}
      </Group>
      <Group title={t("glasses.model")} hint={t("glasses.hint")} className="grid-cols-3">
        {GLASSES_MODELS.map((glasses) => (
          <Choice key={glasses} group="look-glasses" checked={look.glasses === glasses} onChoose={() => setLook({ ...look, glasses })} className="gap-1 px-1 py-2">
            <TeamGlasses livery={{ ...look, glasses }} className="w-[74px]" />
            {t(`glassesModel.${glasses}`)}
          </Choice>
        ))}
      </Group>
      <Group title={t("glasses.lens")} className={SWATCHES}>
        {LENS_KEYS.map((lens) => {
          const [base, shine] = LENSES[lens];
          return (
            <Choice
              key={lens} group="look-lens" label={t(`lens.${lens}`)} checked={look.lens === lens} onChoose={() => setLook({ ...look, lens })}
              className="aspect-square"
              style={swatchStyle(base, TEAM_COLORS.black)}
            >
              <span aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: shine, clipPath: LENS_SHINE }} />
              {/* On its own disc: the shine in the middle is too light for a white check. */}
              {look.lens === lens && (
                <span className="relative grid size-6 place-items-center rounded-full" style={{ background: TEAM_COLORS.black, color: TEAM_COLORS.white }}>
                  <CheckIcon size={16} strokeWidth={3} />
                </span>
              )}
            </Choice>
          );
        })}
      </Group>
    </>
  );
}

/** One searchable list with every country (owner 23/12), the same field as the country filter on Riders. */
function CountryField({ who, value, onChoose, countries, hint, t, language }: {
  who: "team" | "manager"; value: string | null; onChoose: (code: string) => void; countries: string[]; hint: string; t: T; language: string;
}) {
  const codes = sortCountryCodesByName(value && !countries.includes(value) ? [...countries, value] : countries, language);
  const options = [
    // A country can be changed, never taken away, so the empty choice is only there until the first one.
    ...(value ? [] : [{ value: "", label: t("country.choose") }]),
    ...codes.map((code) => ({ value: code, label: getCountryName(code, language), searchTerms: getCountrySearchTerms(code) })),
  ];
  return (
    <Group title={t(`country.${who}`)} hint={hint} className="grid-cols-[1.75rem_minmax(0,1fr)] items-center">
      <span aria-hidden="true">{value && <CountryFlag code={value} />}</span>
      <SearchSelect
        variant="field" value={value ?? ""} options={options} onChange={(code) => { if (code) onChoose(code); }}
        ariaLabel={t(`country.${who}`)} emptyLabel={t("country.none")} locale={language} testId={`look-country-${who}`}
      />
    </Group>
  );
}

type TabProps = { look: Livery; setLook: (look: Livery) => void; teamName: string; t: T };

function Standings({ rows, own, teamName, title }: {
  rows: ReturnType<typeof useTeamLookData>["neighbours"]; own: { id: string; look: Livery & { letters: string } }; teamName: string; title: string;
}) {
  const { byTeam } = useTeamIdentities();
  if (!rows.length) return null;
  return (
    <Card className="p-4">
      <h2 className="mb-1.5 text-sm font-semibold text-cz-1">{title}</h2>
      <ol className="text-[13.5px]">
        {rows.map((row) => {
          const mine = row.team_id === own.id;
          const name = mine ? teamName : row.name;
          return (
            <li key={row.team_id} className={`flex min-h-9 items-center gap-2.5 border-t border-cz-border first:border-0 ${mine ? "font-semibold text-cz-1" : "text-cz-1"}`}>
              <span className="w-6 flex-none font-data tabular-nums text-cz-2">{row.rank}</span>
              <TeamMark livery={mine ? own.look : resolveLivery(row.team_id, name, byTeam.get(row.team_id)?.livery)} className="size-[22px]" />
              <span className="min-w-0 truncate">{name}</span>
              <span className="ms-auto font-data tabular-nums">{formatNumber(row.points)}</span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

export default function TeamLookPage() {
  const { t: translate, i18n } = useTranslation(["teamLook", "common", "errors"]);
  const t = translate as unknown as T;
  const navigate = useNavigate();
  const { enabled, loading, failed } = useTeamIdentities();
  const data = useTeamLookData(enabled);
  const [tab, setTab] = useState<TabKey>("colours");
  const [edits, setEdits] = useState<Partial<LookDraft>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [announce, setAnnounce] = useState("");
  const [retrying, setRetrying] = useState(false);

  const identity = data.answer?.identity;
  const saved = identity && savedLook(identity);
  const draft = saved && { ...saved, ...edits };
  const change = saved && draft && changes(saved, draft);
  // The look a team has from the start is worked out, not stored; the first save keeps what is shown,
  // also when only a country was chosen.
  const toSave = identity && draft && !identity.livery ? { ...change, livery: draft.livery } : change;
  useLeaveGuard(() => !change || window.confirm(t("leave")), () => true);
  // Closing or reloading is the browser's own question.
  const unsaved = Boolean(change);
  useEffect(() => guardUnload(window, unsaved), [unsaved]);

  if (loading) return <PageLoader />;
  if (!enabled && !failed) return <Navigate to="/profile" replace />;
  if (failed || (data.error && !data.answer)) {
    const retry = async () => {
      setRetrying(true);
      await refreshTeamIdentities();
      setRetrying(false);
    };
    return (
      <ErrorState
        title={t("loadFailed")} description={t("loadFailedText")}
        action={(
          <>
            <Button variant="secondary" size="sm" loading={retrying} onClick={failed ? retry : data.reload}>{t("tryAgain")}</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>{t("goBack")}</Button>
          </>
        )}
      />
    );
  }
  if (!identity || !draft) return <PageLoader />;

  const edit = (next: Partial<LookDraft>) => {
    setEdits((old) => ({ ...old, ...next }));
    setProblem("");
    setAnnounce("");
  };
  const save = async () => {
    if (!toSave) return;
    setSaving(true);
    setProblem("");
    const failure = await data.save(toSave).catch(() => ({}));
    setSaving(false);
    if (failure) {
      setProblem(resolveApiError(failure, t, t("errors:api.team_identity_save_failed")));
      return;
    }
    setEdits({});
    setAnnounce(t("saved"));
  };

  const name = identity.team_name;
  const look = { ...draft.livery, letters: draft.livery.letters ?? letterOptions(name)[0] };
  // A later change of country waits for the next season, so the preview keeps the one the team has.
  const country = identity.team_country ?? draft.team_country;
  const facts = [country && getCountryName(country, i18n.language), data.division && t("division", { division: data.division })].filter(Boolean);
  const tabProps: TabProps = { look: draft.livery, setLook: (livery) => edit({ livery }), teamName: name, t };
  const standings = <Standings rows={data.neighbours} own={{ id: identity.team_id, look }} teamName={name} title={t("standings")} />;

  const undo = () => { setEdits({}); setProblem(""); };
  const saveButtons = (size: "sm" | "md") => (
    <>
      {announce && !change && (
        <span aria-hidden="true" className="flex items-center gap-1.5 text-sm font-semibold text-cz-1"><CheckIcon size={16} strokeWidth={3} />{announce}</span>
      )}
      {change && !saving && <Button variant="ghost" size={size} onClick={undo}>{t("undo")}</Button>}
      <Button variant={toSave ? "primary" : "secondary"} size={size} disabled={!toSave} loading={saving} onClick={save}>
        {t(saving ? "saving" : "save")}
      </Button>
    </>
  );

  return (
    <div className="mx-auto max-w-4xl">
      {/* On a computer the header stays, so Save and what went wrong are in view while choosing. */}
      <div data-testid="look-header" className="bg-cz-body pb-4 lg:sticky lg:top-0 lg:z-20 lg:-mt-3.5 lg:pt-3.5">
        <PageHeader
          ownTitle title={t("title")} className="!mb-0 flex-nowrap"
          subtitle={<Link to="/team" className="inline-flex min-h-11 items-center -my-3 text-cz-2 hover:text-cz-1 [overflow-wrap:anywhere]">{name}</Link>}
          actions={(
            <div className="flex items-center gap-2 max-lg:hidden">
              {problem && <p role="alert" className="max-w-md text-[13px] leading-tight text-cz-danger">{problem}</p>}
              {saveButtons("sm")}
            </div>
          )}
        />
      </div>
      <p role="status" className="sr-only">{announce}</p>

      <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,4fr)_minmax(0,5fr)] xl:grid-cols-2">
        <div data-testid="look-preview" className="z-10 grid min-w-0 grid-cols-1 gap-2.5 bg-cz-body max-lg:-mt-2 max-lg:pt-2 max-lg:pb-2 max-lg:[@media(min-height:600px)]:sticky max-lg:top-0 lg:sticky lg:top-[84px]">
          <div
            className="grid h-[98px] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-cz border border-cz-border px-3.5 lg:h-[148px] lg:gap-4.5 lg:px-4.5"
            style={{ background: TEAM_COLORS[look.main] }}
          >
            <TeamWordmark livery={look} name={name} className="h-12 w-full lg:h-[74px]" />
            <TeamJersey livery={look} sponsors={data.answer?.sponsors} className="w-[72px] lg:w-[104px]" />
          </div>
          <Card className="flex items-center gap-3.5 p-3.5">
            <TeamMark livery={look} className="size-11 lg:size-[60px]" />
            <div className="min-w-0">
              <p className="truncate text-base font-semibold text-cz-1 lg:text-lg">{name}</p>
              <p className="flex items-center gap-1.5 text-[13px] text-cz-2">
                {country && <span aria-hidden="true"><CountryFlag code={country} /></span>}
                {facts.join(" · ")}
              </p>
            </div>
            <TeamGlasses livery={look} className="ms-auto w-[72px] flex-none lg:w-[92px]" />
          </Card>
          <div className="max-lg:hidden">{standings}</div>
        </div>

        <Card className="min-w-0 p-3.5">
          <Tabs value={tab} onChange={(next: TabKey) => setTab(next)}>
            <TabList label={t("title")} fit className="mb-3.5">
              {TABS.map((key) => <Tab key={key} value={key} className="sm:!px-2">{t(`tab.${key}`)}</Tab>)}
            </TabList>
            <fieldset disabled={saving} className="min-w-0">
              <legend className="sr-only">{t(`tab.${tab}`)}</legend>
              <TabPanel value="colours"><ColoursTab {...tabProps} /></TabPanel>
              <TabPanel value="name"><NameTab {...tabProps} /></TabPanel>
              <TabPanel value="mark"><MarkTab {...tabProps} /></TabPanel>
              <TabPanel value="jersey"><JerseyTab {...tabProps} /></TabPanel>
              <TabPanel value="country">
                {data.countriesFailed && (
                  <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-[13px] text-cz-1">
                    {t("country.failed")}
                    <Button variant="secondary" size="sm" onClick={data.reloadCountries}>{t("tryAgain")}</Button>
                  </div>
                )}
                <CountryField
                  who="team" value={draft.team_country} onChoose={(code) => edit({ team_country: code })} countries={data.countries} t={t} language={i18n.language}
                  hint={identity.team_country_next && identity.team_country_next_season
                    ? t("country.teamWaiting", { country: getCountryName(identity.team_country_next, i18n.language), season: identity.team_country_next_season })
                    : t("country.teamHint")}
                />
                <CountryField
                  who="manager" value={draft.manager_country} onChoose={(code) => edit({ manager_country: code })} countries={data.countries} t={t}
                  language={i18n.language} hint={t("country.managerHint")}
                />
              </TabPanel>
            </fieldset>
          </Tabs>
        </Card>
        <div className="lg:hidden">{standings}</div>
      </div>
      {/* On a phone and a tablet Save stays in view just above the menu, with what went wrong next to it (owner 23/12). */}
      <div data-testid="look-save-bar" className="sticky bottom-[var(--cz-mobile-nav-offset,0px)] z-sticky -mx-4 mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-cz-border bg-cz-card px-4 py-2 md:-mx-8 md:px-8 lg:hidden">
        {problem && <p role="alert" className="basis-full text-[13px] text-cz-danger">{problem}</p>}
        {saveButtons("md")}
      </div>
    </div>
  );
}
