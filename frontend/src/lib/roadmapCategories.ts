// Ejerens fælles roadmap-taksonomi (#8584, delt 1/12, #8719). Engine er den gamle
// DB-gruppering. Et punkt har én hovedkategori og op til to ekstra.
// Navnene står på alle fem sprog, så fransk, spansk og hollandsk ikke falder
// tilbage til engelsk på Plan-, Stem- og Beta-fanen.
export const ROADMAP_CATEGORIES = [
  { key: "races", label: "Løb", en: "Races", es: "Carreras", fr: "Courses", nl: "Koersen", engine: "races" },
  { key: "tactics", label: "Taktik", en: "Tactics", es: "Táctica", fr: "Tactique", nl: "Tactiek", engine: "races" },
  { key: "selection", label: "Holdudtagelse & planlægning", en: "Team selection & planning", es: "Selección y planificación", fr: "Sélection et planification", nl: "Ploegselectie & planning", engine: "races" },
  { key: "training", label: "Træning", en: "Training", es: "Entrenamiento", fr: "Entraînement", nl: "Training", engine: "training" },
  { key: "development", label: "Udvikling", en: "Development", es: "Desarrollo", fr: "Progression", nl: "Ontwikkeling", engine: "training" },
  { key: "form", label: "Form, træthed & skader", en: "Form, fatigue & injuries", es: "Forma, fatiga y lesiones", fr: "Forme, fatigue et blessures", nl: "Vorm, vermoeidheid & blessures", engine: "training" },
  { key: "academy", label: "Akademi & ungdom", en: "Academy & youth", es: "Academia y cantera", fr: "Académie et jeunes", nl: "Academie & jeugd", engine: "youth" },
  { key: "market", label: "Transfermarked & scouting", en: "Transfer market & scouting", es: "Mercado de fichajes y ojeo", fr: "Transferts et recrutement", nl: "Transfermarkt & scouting", engine: "market" },
  { key: "economy", label: "Økonomi", en: "Finances", es: "Economía", fr: "Finances", nl: "Financiën", engine: "club" },
  { key: "sponsors", label: "Sponsorer", en: "Sponsors", es: "Patrocinadores", fr: "Sponsors", nl: "Sponsors", engine: "club" },
  { key: "board", label: "Bestyrelse", en: "Board", es: "Directiva", fr: "Direction", nl: "Bestuur", engine: "club" },
  { key: "club", label: "Klubben", en: "The club", es: "El club", fr: "Le club", nl: "De club", engine: "club" },
  { key: "rider_profile", label: "Rytterprofil & historik", en: "Rider profile & history", es: "Perfil e historial del ciclista", fr: "Profil et historique du coureur", nl: "Rennersprofiel & historiek", engine: "club" },
  { key: "calendar", label: "Kalender, ranglister & sæson", en: "Calendar, rankings & season", es: "Calendario, clasificaciones y temporada", fr: "Calendrier, classements et saison", nl: "Kalender, ranglijsten & seizoen", engine: "club" },
  { key: "social", label: "Fællesskab", en: "Community", es: "Comunidad", fr: "Communauté", nl: "Community", engine: "club" },
  { key: "navigation", label: "Navigation", en: "Navigation", es: "Navegación", fr: "Navigation", nl: "Navigatie", engine: "club" },
  { key: "help", label: "Hjælp & nye spillere", en: "Help & new players", es: "Ayuda y nuevos jugadores", fr: "Aide et nouveaux joueurs", nl: "Hulp & nieuwe spelers", engine: "club" },
  { key: "tech", label: "Teknik og udseende", en: "Tech & appearance", es: "Técnica y apariencia", fr: "Technique et apparence", nl: "Techniek & uiterlijk", engine: "club" },
  { key: "growth", label: "Vækst & markedsføring", en: "Growth & marketing", es: "Crecimiento y marketing", fr: "Croissance et marketing", nl: "Groei & marketing", engine: "club", internal: true },
];

export type RoadmapLanguage = "da" | "en" | "es" | "fr" | "nl";

/** i18n-sprogkoden (fx "fr-FR") som et af roadmappets fem sprog; ukendt = engelsk. */
export function roadmapLanguage(language: string | undefined): RoadmapLanguage {
  const prefix = (language ?? "").slice(0, 2).toLowerCase();
  return prefix === "da" || prefix === "es" || prefix === "fr" || prefix === "nl" ? prefix : "en";
}
