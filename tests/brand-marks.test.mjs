/* The official AE logo is used wherever Athlevo shows its mark: no letter placeholders, and emails carry it. */
import { readFileSync } from "node:fs";
import { EMAIL_BRAND_HEADER } from "../lib/server/emailBrand.js";
let fail = 0;
const t = (name, ok) => { if (!ok) fail++; console.log((ok ? "PASS — " : "FAIL — ") + name); };
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
for (const f of ["subscription.html", "trial.html", "coach-studio.html"]) {
  t(`${f} shows the AE logo, not a letter`, read(f).includes("/assets/athlevo-ae-mark.png") && !/brand-mark">A<|cb-mark">A</.test(read(f)));
}
t("the dark Coach Studio sidebar uses the logo made for dark backgrounds", read("coach-studio.html").includes("/assets/athlevo-ae-mark-dark.png"));
t("the email header has the logo and still reads Athlevo without images", /icon-192\.png/.test(EMAIL_BRAND_HEADER) && EMAIL_BRAND_HEADER.replace(/<[^>]+>/g, "") === "Athlevo.");
for (const f of ["lib/server/signupNotifications.js", "lib/server/virtualRunPayments.js", "lib/server/webinarRegistration.js", "api/providers/index.js"]) {
  t(`${f} uses the shared email header`, read(f).includes("EMAIL_BRAND_HEADER"));
}
const sw = read("service-worker.js");
t("notifications use a one-colour badge and the Coach Studio icon for coaches", sw.includes("/assets/pwa/badge-96.png") && sw.includes("/assets/pwa/studio-192.png"));
for (const f of ["subscription.html", "trial.html", "coach-studio.html"]) {
  const h = read(f);
  t(`${f} has a branded link preview`, /og:title/.test(h) && /og:image" content="https:\/\/athlevo\.org\/assets\/social\//.test(h) && /twitter:card" content="summary_large_image"/.test(h));
}
t("private invite and renewal links keep their code when shared (no fixed og:url)", !/property="og:url"/.test(read("trial.html")));
t("a shared /signup link is not turned into the home page (no fixed og:url in index.html)", !/property="og:url"/.test(read("index.html")));
process.exit(fail ? 1 : 0);
