#!/usr/bin/env node
/*
 * Copies the coaching offers from js/offerCatalog.js (the single source of truth) into the
 * generated block of js/storeCatalog.js, so the store pages, the in-app Programs screen and
 * every place that loads storeCatalog.js on its own show the same names, prices and inclusions.
 *
 * scripts/build-store-pages.mjs runs this first, so the usual "rebuild the store pages" step
 * after a price change is all that is needed. tests/offer-catalog.test.mjs fails if the block
 * is out of date.
 *
 *   node scripts/sync-offer-catalog.mjs          rewrite the block
 *   node scripts/sync-offer-catalog.mjs --check  exit 1 if it is out of date
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BEGIN = "  // BEGIN GENERATED OFFERS";
const END = "  // END GENERATED OFFERS";

export function loadOfferCatalog(dir = root) {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(join(dir, "js/offerCatalog.js"), "utf8"), sandbox);
  return sandbox.AthlevoOffers;
}

export function offerBlock(catalog) {
  const offers = {};
  // Only advertised offers: the store file is public, so private alternatives never appear in it.
  for (const tier of catalog.tiers.filter(t => t.public)) {
    const prices = {};
    for (const period of Object.keys(tier.prices)) {
      prices[period] = {
        label: catalog.periods[period].label, amount: tier.prices[period].display, period: tier.prices[period].per,
        total: catalog.totalText(catalog.withTax(tier.prices[period].cents))
      };
    }
    offers[tier.key] = { name: tier.name, tagline: tier.tagline, includes: tier.includes.slice(), taxPercent: catalog.taxPercent, taxNote: catalog.taxNote, prices };
  }
  return `${BEGIN} from js/offerCatalog.js (catalog ${catalog.version}) by scripts/sync-offer-catalog.mjs.\n` +
    "  // Do not edit by hand: change js/offerCatalog.js and run node scripts/build-store-pages.mjs.\n" +
    `  var OFFERS = ${JSON.stringify(offers, null, 2).replace(/\n/g, "\n  ")};\n${END}`;
}

export function syncedStoreCatalog(source, catalog) {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("js/storeCatalog.js has no generated offers block");
  return source.slice(0, start) + offerBlock(catalog) + source.slice(end + END.length);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = join(root, "js/storeCatalog.js");
  const current = readFileSync(file, "utf8");
  const next = syncedStoreCatalog(current, loadOfferCatalog());
  if (process.argv.includes("--check")) {
    if (next !== current) { console.error("js/storeCatalog.js is out of date: run node scripts/build-store-pages.mjs"); process.exit(1); }
    console.log("js/storeCatalog.js matches js/offerCatalog.js");
  } else if (next !== current) {
    writeFileSync(file, next);
    console.log("Updated the offers in js/storeCatalog.js");
  } else {
    console.log("js/storeCatalog.js already matches js/offerCatalog.js");
  }
}
