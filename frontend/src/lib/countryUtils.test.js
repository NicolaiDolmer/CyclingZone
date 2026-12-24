import { test } from "node:test";
import assert from "node:assert/strict";
import i18n from "i18next";
import {
  compareNationality,
  getCountryCode3,
  getCountryDisplay,
  getCountryName,
  getFlagEmoji,
  sortCountryCodesByName,
} from "./countryUtils.js";

test("getCountryName — returnerer engelsk landenavn for EN-locale", () => {
  assert.equal(getCountryName("DK", "en-US"), "Denmark");
});

test("getCountryName — returnerer dansk landenavn for DA-locale", () => {
  assert.equal(getCountryName("DK", "da-DK"), "Danmark");
});

test("getCountryName — dækker flere regioner på EN og DA", () => {
  const cases = [
    ["AE", "United Arab Emirates", "De Forenede Arabiske Emirater"],
    ["AL", "Albania", "Albanien"],
    ["AO", "Angola", "Angola"],
    ["AT", "Austria", "Østrig"],
    ["SI", "Slovenia", "Slovenien"],
  ];

  for (const [code, enName, daName] of cases) {
    assert.equal(getCountryName(code, "en-US"), enName);
    assert.equal(getCountryName(code, "da-DK"), daName);
  }
});

test("getCountryName — Hongkong hedder Hongkong, ikke \"SAR Hongkong\" (#9835)", () => {
  const names = ["en", "da", "fr", "es", "nl"].map((locale) => getCountryName("HK", locale));
  assert.deepEqual(names, ["Hong Kong", "Hongkong", "Hong Kong", "Hong Kong", "Hongkong"]);
  assert.equal(getCountryName("US", "en"), "United States", "andre lande forkortes ikke");
});

test("getCountryName — default følger aktiv i18next-locale", () => {
  const originalLanguage = i18n.language;

  try {
    i18n.language = "en-US";
    assert.equal(getCountryName("SI"), "Slovenia");

    i18n.language = "da-DK";
    assert.equal(getCountryName("SI"), "Slovenien");
  } finally {
    i18n.language = originalLanguage;
  }
});

test("getCountryName — normaliserer whitespace og casing", () => {
  assert.equal(getCountryName(" dk ", "en-US"), "Denmark");
});

test("getCountryCode3 — mapper ISO2 til IOC-kode (også hvor IOC ≠ ISO3)", () => {
  const cases = [
    ["fr", "FRA"],
    ["dk", "DEN"],
    ["ch", "SUI"],
    ["nl", "NED"],
    ["de", "GER"],
    ["gb", "GBR"],
    ["us", "USA"],
  ];
  for (const [code, ioc] of cases) {
    assert.equal(getCountryCode3(code), ioc);
  }
});

test("getCountryCode3 — normaliserer casing og whitespace", () => {
  assert.equal(getCountryCode3(" FR "), "FRA");
});

test("getCountryCode3 — ukendt kode falder tilbage til 2-bogstav uppercase", () => {
  assert.equal(getCountryCode3("zz"), "ZZ");
});

test("getCountryCode3 — manglende/ugyldig kode giver tom streng", () => {
  assert.equal(getCountryCode3(null), "");
  assert.equal(getCountryCode3(""), "");
  assert.equal(getCountryCode3("x"), "");
});

test("getCountryName — manglende country code giver tom streng", () => {
  assert.equal(getCountryName(null, "en-US"), "");
  assert.equal(getCountryName("", "da-DK"), "");
});

test("getCountryName — ugyldig region-kode falder tilbage til normaliseret kode", () => {
  assert.equal(getCountryName("xxx", "en-US"), "XXX");
});

test("getFlagEmoji — returnerer flag for gyldig ISO2-kode", () => {
  assert.equal(getFlagEmoji("dk"), "🇩🇰");
});

test("getFlagEmoji — ugyldig kode giver tom streng", () => {
  assert.equal(getFlagEmoji("xxx"), "");
  assert.equal(getFlagEmoji(null), "");
});

test("getCountryDisplay — bygger locale-aware label", () => {
  assert.deepEqual(getCountryDisplay("DK", "en-US"), {
    code: "DK",
    flag: "🇩🇰",
    name: "Denmark",
    label: "🇩🇰 Denmark",
  });

  assert.equal(getCountryDisplay("DK", "da-DK").label, "🇩🇰 Danmark");
});

test("compareNationality — sorterer på vist IOC-kode, ikke rå ISO2 (#802)", () => {
  // ISO2-orden ville give CH < DE < DK, men kolonnen viser SUI/GER/DEN.
  const codes = ["ch", "de", "dk"];
  codes.sort(compareNationality);
  assert.deepEqual(codes.map(getCountryCode3), ["DEN", "GER", "SUI"]);
});

test("compareNationality — manglende/ugyldig kode sorterer sidst", () => {
  const codes = ["", "fr", null, "dk"];
  codes.sort(compareNationality);
  assert.deepEqual(codes.slice(0, 2).map(getCountryCode3), ["DEN", "FRA"]);
  assert.deepEqual(codes.slice(2).map(getCountryCode3), ["", ""]);
});

test("compareNationality — ens koder giver 0 (stabil sortering)", () => {
  assert.equal(compareNationality("dk", "DK"), 0);
  assert.equal(compareNationality(null, ""), 0);
});

test("getCountryDisplay — fallback-label for manglende kode er stabil", () => {
  assert.deepEqual(getCountryDisplay(null, "en-US"), {
    code: null,
    flag: "",
    name: "",
    label: "Ukendt land",
  });
});

test("sortCountryCodesByName — alfabetisk efter det viste navn, pr. sprog", () => {
  const codes = ["ad", "at", "ch", "de", "dk", "se"];
  // Engelsk: Andorra, Austria, Denmark, Germany, Sweden, Switzerland
  assert.deepEqual(sortCountryCodesByName(codes, "en"), ["ad", "at", "dk", "de", "se", "ch"]);
  // Dansk: Andorra, Danmark, Schweiz, Sverige, Tyskland, Østrig (Ø sidst)
  assert.deepEqual(sortCountryCodesByName(codes, "da"), ["ad", "dk", "ch", "se", "de", "at"]);
  // Muterer ikke input
  assert.deepEqual(codes, ["ad", "at", "ch", "de", "dk", "se"]);
});

test("#8746: Færøerne, Mongoliet og Uganda har cykelforbundets kode, ikke bare to bogstaver", () => {
  assert.deepEqual(["fo", "mn", "ug"].map(getCountryCode3), ["FRO", "MGL", "UGA"]);
});
