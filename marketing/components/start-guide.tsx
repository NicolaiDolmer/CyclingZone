import type { Metadata } from "next";
import { Fragment } from "react";
import { AppLink } from "./app-link";
import { SiteHeader, SiteFooter } from "./site-chrome";
import { guideCopy, guidePaths } from "./guide-copy";
import "./start-guide.css";

type Language = keyof typeof guidePaths;
const how = { en: "/how-it-works", da: "/da/saadan-fungerer-det" };

export function guideMetadata(lang: Language): Metadata {
  const { metaTitle: title, metaDescription: description } = guideCopy[lang];
  return {
    title: { absolute: title },
    description,
    alternates: {
      canonical: guidePaths[lang],
      languages: { ...guidePaths, "x-default": guidePaths.en },
    },
    openGraph: {
      title,
      description,
      url: guidePaths[lang],
      images: ["/og-cycling-zone.png"],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/og-cycling-zone.png"],
    },
  };
}

export function StartGuide({ lang }: { lang: Language }) {
  const t = guideCopy[lang];
  const steps = [
    {
      id: "create",
      title: t["step1.title"],
      content: <p>{t["step1.body"]}</p>,
    },
    {
      id: "squad",
      title: t["step2.title"],
      content: (
        <>
          <p>{t.secondIntro}</p>
          <ul>
            {([0, 1, 2] as const).map((n) => (
              <li key={n}>{t[`secondBullets.${n}`]}</li>
            ))}
          </ul>
        </>
      ),
    },
    {
      id: "race",
      title: t.thirdTitle,
      content: (
        <>
          <h3>{t.trainingTitle}</h3>
          <p>{t.trainingBody}</p>
          <h3>{t.routeTitle}</h3>
          <p>{t.routeBody}</p>
          <p>{t.routeExtra}</p>
          <div className="profile">
            {/* The mobile capture includes the full distance axis on both layouts. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={
                lang === "da"
                  ? "/landing/plan-mobile-da-v2.webp"
                  : "/landing/plan-mobile-v2.webp"
              }
              alt={t.alt}
              loading="lazy"
              width={780}
              height={1100}
            />
          </div>
          <h3>{t.resultTitle}</h3>
          <p>{t.resultBody}</p>
        </>
      ),
    },
  ];
  return (
    <>
      <SiteHeader
        lang={lang}
        nav={t.nav}
        homePaths={{ en: "/", da: "/da" }}
        languagePaths={guidePaths}
        howItWorksPaths={how}
        comparePaths={{
          en: "/pro-cycling-manager-alternative",
          da: "/da/pro-cycling-manager-alternativ",
        }}
      />
      <div className="start-guide">
        <main id="main" className="layout">
          <nav className="toc" aria-label={t.tocLabel}>
            <p>{t.toc}</p>
            <ol>
              {steps.map(({ id, title }, i) => (
                <li key={id}>
                  <a href={`#${id}`}>
                    <span>{i + 1}</span>
                    {title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <article>
            <header className="article-header">
              <p className="kicker">{t.kicker}</p>
              <h1>{t.h1}</h1>
              <p className="intro">{t.intro}</p>
            </header>
            {steps.map(({ id, title, content }, i) => (
              <section
                className="step"
                key={id}
                id={id}
                aria-labelledby={id + "-title"}
              >
                <div className="step-title">
                  <span className="step-no" aria-hidden="true">
                    0{i + 1}
                  </span>
                  <h2 id={id + "-title"}>{title}</h2>
                </div>
                <div className="step-content">{content}</div>
              </section>
            ))}
            <section className="info">
              <h2>{t.mobileTitle}</h2>
              <p>{t.mobileBody}</p>
            </section>
            <section className="info">
              <h2>{t.questionsTitle}</h2>
              <dl className="faq">
                {([0, 2, 3] as const).map((n) => (
                  <Fragment key={n}>
                    <dt>{t[`faq.${n}.q`]}</dt>
                    <dd>{t[`faq.${n}.a`]}</dd>
                  </Fragment>
                ))}
              </dl>
            </section>
            <section className="closing">
              <h2>{t.readyTitle}</h2>
              <p>{t.readyBody}</p>
              <div className="actions">
                <AppLink
                  className="button"
                  href="https://cyclingzone.org/login?mode=signup"
                >
                  {t.cta}
                </AppLink>
                <a className="quiet" href={how[lang]}>
                  {t.more}
                </a>
              </div>
              <p className="micro">{t["cta.micro"]}</p>
            </section>
          </article>
        </main>
      </div>
      <SiteFooter
        lang={lang}
        tagline={t.footerTagline}
        privacyLabel={t.footerPrivacy}
        discordLabel={t.footerDiscord}
        languageLabel={t.nav.languageLabel}
        homePaths={guidePaths}
      />
    </>
  );
}
