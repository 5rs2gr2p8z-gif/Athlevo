/*
 * Athlevo program storefront catalog.
 *
 * Single editable source for draft programs, storefront copy,
 * and FAQs. Undecided terms (coachSupport) are internal data and must not
 * appear in customer-facing copy. Do not add unapproved prices, promotional markdown, testimonials,
 * results, or outcome promises here.
 *
 * Offer details (summary, description, audience, deliverables, duration) are
 * intentionally absent until approved copy is supplied. The storefront renders
 * those sections only when a product defines them.
 *
 * `coaches` lists the people shown in "Meet the coaches". Add an entry only with a
 * verified name, role, photo, and bio. List certifications only as supplied by the
 * owner, in `certifications` (heading `credentialsLabel`, default "Certified in");
 * never add credentials or achievements of your own. Coach cards show credentials
 * only, not personal bests.
 *
 * One offer is sold publicly: Athlevo Coaching (owner, 2026-12-20), weekly, monthly or every 3 months.
 * Its name, prices and inclusions come from js/offerCatalog.js, the single source of truth for offers,
 * through the generated OFFERS block below; the two private alternatives are left out of that block on
 * purpose. Plan, Guided and Performance are no longer sold here: their old addresses lead to Athlevo
 * Coaching, and `pastOffers` keeps the payment confirmation links of earlier buyers working.
 * `trialCta` opens Messenger until the Whop checkout is switched on.
 */
(function storeCatalogModule(global) {
  "use strict";

  // `focus` is optional: a CSS object-position that keeps the subject in frame when
  // the photo is cropped into a shorter box (e.g. the square mobile card).
  function storePhoto(id, wide, height, original, alt, focus) {
    var prefix = "/assets/store/" + id + "-";
    // Photos no wider than 640 have a single variant; wider ones add the 640 variant.
    var widths = wide > 640 ? [640, wide] : [wide];
    var photo = {
      original: original,
      alt: alt,
      width: wide,
      height: height,
      src: prefix + wide + ".webp",
      webp: widths.map(function (w) { return { src: prefix + w + ".webp", w: w }; }),
      avif: widths.map(function (w) { return { src: prefix + w + ".avif", w: w }; })
    };
    if (focus) photo.focus = focus;
    return photo;
  }

  var PHOTO = {
    pack: storePhoto(
      "pack", 1206, 2622,
      "/assets/landing/hero-athlevo.png",
      "Athlevo athletes gathered together after a training session."
    ),
    // The front-page hero. (The earlier stretching photo is still used by the webinar pages.)
    stairs: storePhoto(
      "stairs", 1440, 2160,
      "/assets/landing/store-hero-stairs.jpg",
      "A runner in a grey and black Athlete Evolution singlet sits on stadium steps, looking off to the side."
    ),
    founder: storePhoto(
      "founder", 920, 1150,
      "/assets/landing/dean-castro-coach.jpg",
      "Dean Castro in a white Athlevo jersey, arms crossed, looking off to the side.",
      "50% 20%"
    ),
    hybrid: storePhoto(
      "hybrid", 1023, 1279,
      "/assets/landing/hybrid-programming-athlete.png",
      "An athlete in a white Athlevo singlet running on a wet track, one hand raised.",
      "50% 0%"
    ),
    christian: storePhoto(
      "christian", 880, 1100,
      "/assets/landing/christian-francia-coach.jpg",
      "Coach Ian smiling and flexing his arm while running a race."
    ),
    louie: storePhoto(
      "louie", 640, 800,
      "/assets/landing/louie-agawa-coach.jpg",
      "Louie Agawa in a black running singlet and sport sunglasses, standing with his hands on his hips."
    ),
    road: storePhoto(
      "road", 1280, 1707,
      "/athlevo-assets/diagnostic%20proof/640393536_17877223146489492_4744442913120713853_n.jpg",
      "A smiling runner in a white singlet and race bib, giving a thumbs up."
    ),
    track: storePhoto(
      "track", 1280, 1707,
      "/athlevo-assets/diagnostic%20proof/641749426_17877177045489492_4823496183798299753_n.jpg",
      "An athlete on the track during a workout."
    )
  };

  // Only answers backed by confirmed information. Intake, coach review, delivery,
  // support, pricing, and per-offer details are not confirmed yet; do not add FAQs
  // about them until they are.
  // Shared coach record: used by the Athlevo VIP Coaching page and the catalog's coaches section.
  // Role and certifications supplied by the owner. Do not add to them.
  var DEAN = {
    name: "Dean Vincent Castro",
    role: "Founder & Head Coach, Athlevo",
    photo: PHOTO.founder,
    intro: "Dean founded Athlevo and serves as its Head Coach. His focus is structured running and strength training: clear plans built around the athlete, reviewed and adjusted over time.",
    credentialsLabel: "Credentials",
    certifications: [
      "USATF Level 1 Certified Coach",
      "STRYD Certified Running Coach"
    ]
  };

  // Role, specialty and certifications supplied by the owner. Do not add to them.
  var CHRISTIAN = {
    name: "Coach Ian",
    role: "Strength & Conditioning Coach, Assistant Running Coach, Athlevo",
    photo: PHOTO.christian,
    intro: "Coach Ian is an assistant coach at Athlevo. He specializes in strength and conditioning.",
    certifications: [
      "Functional training",
      "Fitness body anatomy",
      "Movement analysis and corrective exercise",
      "Basic nutrition",
      "OCR"
    ]
  };

  // Role label and credentials supplied by the owner. Do not add to them.
  var LOUIE = {
    name: "Louie Agawa",
    role: "Running Coach, Athlevo",
    photo: PHOTO.louie,
    intro: "Louie is a running coach at Athlevo and a competitive middle to long distance runner.",
    credentialsLabel: "Credentials",
    certifications: [
      "World Athletics Certified Coach, CECS Level 1",
      "ISSA Certified Running Coach"
    ]
  };

  // Approved athlete feedback about Athlevo coaching in general. It is not specific to
  // any one offer, so every offer page shares it. Quotes are copied verbatim
  // from the cited source file; a test enforces that.
  var ATHLETE_FEEDBACK = {
    label: "From Athlevo athletes.",
    items: [
      {
        name: "Rodel Mark",
        context: "Athlete · Sub-19 5K",
        quote: "“Maraming salamat, Athlevo! Dahil sa coaching, nakuha ko ang sub-19. Sobrang laki ng improvement ko since I started.”",
        source: "js/landingContent.js"
      },
      {
        name: "Miguel Bulado",
        context: "Student Athlete",
        quote: "“Athlevo doesn’t just give me training programs. It also emphasizes the importance of quality training days and prioritizing recovery. I’m deeply thankful for the guidance during my final year as a student athlete at Pampanga State University.”",
        source: "js/landingContent.js"
      },
      {
        name: "JB Luna",
        context: "Recreational Runner",
        quote: "“Athlevo has been an amazing coach. I’ve never felt stronger, faster, and more motivated. The personalized training made a huge impact on my running journey.”",
        source: "js/landingContent.js"
      },
      {
        name: "Carl Zita",
        context: "Recreational Runner",
        quote: "“Effective program, quality sessions, and very informative coaching.”",
        source: "js/landingContent.js"
      }
    ]
  };

  var sharedFaqs = [
    {
      question: "Are race times guaranteed?",
      answer: "No. Athlevo does not guarantee race results. A plan organizes training; outcomes still depend on health, consistency, recovery, and race-day conditions."
    }
  ];

  // Extra questions shown on /programs only, supplied by the owner on 2026-10-22 for the
  // search "online running coach in the Philippines". They follow the shared FAQs and are
  // also what the FAQPage markup in the page head says (see structuredData below).
  var hubFaqs = [
    {
      question: "Do you coach runners outside Pampanga?",
      answer: "Yes. Coaching is fully online, so you can train from anywhere in the Philippines."
    },
    {
      question: "Can beginners join?",
      answer: "Yes. Our athletes range from first-time 5K runners to marathoners, and every plan starts from where you are now."
    },
    {
      question: "What distances do you coach?",
      answer: "5K, 10K, half marathon and marathon."
    },
    {
      question: "Are your coaches certified?",
      answer: "Head Coach Dean Castro is USATF Level 1 and STRYD certified."
    },
    {
      question: "How fast will I improve?",
      answer: "It depends on your starting point, your consistency and your recovery. We don't promise a number or a race time."
    },
    {
      question: "How do I start?",
      answer: "Choose weekly, monthly, or every 3 months, then tap Start Your Free Trial. You create your Athlevo account and see the first charge and its date before you save a card. If you would rather start paying today, choose Start Paid Coaching."
    }
  ];

  // BEGIN GENERATED OFFERS from js/offerCatalog.js (catalog 2027-01-02) by scripts/sync-offer-catalog.mjs.
  // Do not edit by hand: change js/offerCatalog.js and run node scripts/build-store-pages.mjs.
  var OFFERS = {
    "coaching": {
      "name": "Athlevo Coaching",
      "tagline": "Personalized running, strength, and nutrition coaching for your goals and schedule.",
      "includes": [
        "Personalized running and strength training",
        "Progressive programming based on your fitness, goals, and schedule",
        "Weekly check-ins and training adjustments",
        "Coach guidance and feedback",
        "General sports nutrition and fueling guidance",
        "Coaching calls",
        "Structured race preparation",
        "Full Athlevo app access"
      ],
      "taxPercent": 0,
      "taxNote": "Applicable taxes may be added at checkout.",
      "prices": {
        "weekly": {
          "label": "Weekly",
          "amount": "₱670.88",
          "period": "/week",
          "total": "₱670.88"
        },
        "monthly": {
          "label": "Monthly",
          "amount": "₱2,238.88",
          "period": "/month",
          "total": "₱2,238.88"
        },
        "quarterly": {
          "label": "3 months",
          "amount": "₱5,150.88",
          "period": "/3 months",
          "total": "₱5,150.88"
        }
      }
    }
  };
  // END GENERATED OFFERS

  // Athlevo's Facebook page in Messenger. TEMPORARY (owner decision, 2026-12-20): the public buttons
  // open Messenger until automated billing is approved; then `trialCta` points at the trial checkout.
  var MESSENGER_URL = "https://m.me/61574957235305";

  var COACHING = OFFERS.coaching;

  // The one public service. Its name, prices and inclusions come from js/offerCatalog.js (OFFERS above).
  // The private alternatives are offered by a coach and are never named in this file.
  var products = [
    {
      slug: "athlevo-coaching",
      name: COACHING.name,
      hero: PHOTO.road,
      page: {
        seoTitle: "Athlevo Coaching: Running, Strength, and Nutrition Coaching",
        headline: "Personalized running, strength, and nutrition coaching.",
        description: COACHING.tagline,
        price: COACHING.prices.monthly,
        prices: COACHING.prices,
        defaultPeriod: "monthly",
        taxPercent: COACHING.taxPercent,
        taxNote: COACHING.taxNote,
        cta: { label: "Start Your Free Trial", target: "how-to-get-started" },
        trialCta: {
          label: "Start Your Free Trial",
          url: MESSENGER_URL,
          note: "Opens Messenger. The Athlevo team sets up your free trial with you."
        },
        supporting: "The same coaching whichever way you pay. 7-day free trial.",
        overview: {
          intro: COACHING.tagline,
          includesTitle: "What is included",
          includes: COACHING.includes,
          note: "Coaching is delivered online."
        },
        athleteFeedback: ATHLETE_FEEDBACK,
        pricing: {
          includes: COACHING.includes,
          terms: "7-day free trial. Pay weekly, monthly, or every 3 months."
        },
        // No coach profile on purpose: the page does not name or imply a coach.
        getStarted: {
          steps: [
            "Choose how often you pay, then start your 7-day free trial or paid coaching.",
            "Create your Athlevo account and tell us about your fitness, goals, and schedule.",
            "Your coach builds your personalized running and strength training.",
            "Train, report your sessions, and get weekly check-ins and adjustments."
          ],
          notice: "Start with a 7-day free trial"
        }
      },
      related: []
    }
  ];

  // Offers that are no longer sold on the site. They are never listed, linked or priced here: this is
  // only what a past buyer's payment confirmation link (ATH-<refCode>-...) needs to keep working.
  function pastOffer(name, refCode, call, api) {
    return {
      slug: "athlevo-coaching",
      name: name,
      page: {
        signUp: {
          open: false, refCode: refCode, call: call,
          checkoutEndpoint: "/api/" + api + "/checkout", statusEndpoint: "/api/" + api + "/status"
        }
      }
    };
  }
  var pastOffers = [
    pastOffer("Athlevo Plan", "TP", false, "plan-signup"),
    pastOffer("Athlevo Guided", "PL", true, "guided-signup"),
    pastOffer("Athlevo Performance", "CO", true, "coaching-signup")
  ];

  // Pre-rename URLs. Old links resolve to the renamed offer. First 10K was removed from the
  // storefront and intentionally has no entry. Hybrid Programming (and /store/half-marathon, which
  // pointed at it) was dropped from the lineup and has no entry either; Vercel sends those
  // addresses to /programs (vercel.json).
  var legacySlugs = {
    "athlevo-plan": "athlevo-coaching",
    "athlevo-guided": "athlevo-coaching",
    "first-5k": "athlevo-coaching",
    "faster-5k": "athlevo-coaching",
    "marathon": "athlevo-coaching",
    "elite-coaching": "athlevo-coaching",
    // VIP Coaching was discontinued for new sales on 2026-12-16; its address leads to Coaching.
    "athlevo-vip-coaching": "athlevo-coaching",
    "athlevo-performance": "athlevo-coaching"
  };

  function getProduct(slug) {
    var key = String(slug || "").replace(/^\/+|\/+$/g, "");
    for (var i = 0; i < products.length; i++) {
      if (products[i].slug === key) return products[i];
    }
    return null;
  }

  function resolveSlug(slug) {
    var key = String(slug || "").replace(/^\/+|\/+$/g, "");
    return Object.prototype.hasOwnProperty.call(legacySlugs, key) ? legacySlugs[key] : key;
  }

  function relatedProducts(product) {
    if (!product) return [];
    var seen = {};
    var out = [];
    var slugs = product.related || [];
    for (var i = 0; i < slugs.length; i++) {
      var next = getProduct(slugs[i]);
      if (next && !seen[next.slug] && next.slug !== product.slug) {
        seen[next.slug] = true;
        out.push(next);
      }
    }
    return out;
  }

  // The program pages live on their own host: the hub is programs.athlevo.org/programs and an
  // offer is programs.athlevo.org/<slug>. Canonical tags, share tags, JSON-LD and the sitemap
  // are written from SITE_URL. The app, its sign-in and the legal pages stay on APP_URL, and
  // athlevo.org redirects every old program address here (see vercel.json). On any other host
  // (a preview deployment, local) an offer is still /programs/<slug>; only the host decides:
  // see productPath().
  var SITE_URL = "https://programs.athlevo.org";
  var APP_URL = "https://athlevo.org";
  var PROGRAMS_HOST = "programs.athlevo.org";
  var SITE_HOST = SITE_URL.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

  // Where an offer's page lives on a given host.
  function productPath(slug, host) {
    return (host === PROGRAMS_HOST ? "/" : "/programs/") + slug;
  }

  // The Facebook page already linked from the Athlevo landing page.
  var FACEBOOK_URL = "https://www.facebook.com/profile.php?id=61574957235305";

  // Search and share metadata for each route. The browser (storefront.js) and the
  // build script (scripts/build-store-pages.mjs) both read this, so the static page
  // and the client-updated page always agree. Reuse approved copy only: no new claims.
  function seo(slug) {
    if (!slug) {
      return {
        path: "/programs",
        url: SITE_URL + "/programs",
        title: "Online Running Coach in the Philippines | Athlevo Coaching",
        description: "Train with an online running coach in the Philippines. USATF Level 1 and STRYD certified. Structured 5K to marathon plans, built around your schedule."
      };
    }
    var product = getProduct(slug);
    if (!product) return null;
    var path = productPath(product.slug, SITE_HOST);
    var meta = { path: path, url: SITE_URL + path };
    if (product.page) {
      var page = product.page;
      meta.title = page.seoTitle;
      // `seoDescription` (optional) is the short form for search snippets when the on-page description is longer.
      meta.description = (page.seoDescription || page.description) + " " + page.price.amount + page.price.period + ". " + page.pricing.terms;
    } else {
      meta.title = product.name + " | Athlevo Programs";
      meta.description = product.name + " from Athlevo. Purchasing is not yet available.";
    }
    return meta;
  }

  // The banner at the top of every store page. scripts/build-store-pages.mjs writes
  // it into the static HTML, so a change here needs one rebuild, not a hand edit.
  function notice() {
    return "Start with a 7-day free trial";
  }

  function getFaqs() {
    return [{
      question: "How much is Athlevo Coaching?",
      answer: COACHING.prices.weekly.amount + " a week, " + COACHING.prices.monthly.amount + " a month, or " +
        COACHING.prices.quarterly.amount + " for 3 months" + (COACHING.taxPercent ? ", plus " + COACHING.taxPercent + "% tax" : "") + ". " + (COACHING.taxNote ? COACHING.taxNote + " " : "") + "The coaching is the same whichever you choose, and you start with a 7-day free trial."
    }].concat(sharedFaqs);
  }

  // What the /programs page shows: the shared FAQs (with today's prices) plus the hub-only ones.
  function getHubFaqs() {
    return getFaqs().concat(hubFaqs);
  }

  // JSON-LD for the /programs page only. The build script writes it into the static
  // <head>. Everything here is read from data the page already shows (the FAQs, Dean's
  // record, the Facebook page), so the markup cannot say anything the page does not.
  function structuredData(slug) {
    if (slug) return null;
    // The organization is Athlevo itself, whose home page is on the app host.
    var orgId = APP_URL + "/#organization";
    var deanId = SITE_URL + "/programs#dean-castro";
    return {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "Organization",
          "@id": orgId,
          name: "Athlevo",
          url: APP_URL + "/",
          address: { "@type": "PostalAddress", addressRegion: "Pampanga", addressCountry: "PH" },
          areaServed: { "@type": "Country", name: "Philippines" },
          sameAs: [FACEBOOK_URL],
          founder: { "@id": deanId }
        },
        {
          "@type": "Person",
          "@id": deanId,
          name: DEAN.name,
          jobTitle: "Founder and Head Coach",
          worksFor: { "@id": orgId },
          hasCredential: DEAN.certifications.map(function (name) {
            return { "@type": "EducationalOccupationalCredential", name: name };
          })
        },
        {
          "@type": "FAQPage",
          mainEntity: getHubFaqs().map(function (item) {
            return { "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } };
          })
        }
      ]
    };
  }

  var catalog = {
    brand: "Athlevo",
    siteUrl: SITE_URL,
    appUrl: APP_URL,
    programsHost: PROGRAMS_HOST,
    productPath: productPath,
    purchasingAvailable: false,
    hero: {
      image: PHOTO.stairs,
      headline: "Online Running Coach in the Philippines"
    },
    intro: "Athlevo Coaching is an online running coach service based in Pampanga and open to runners anywhere in the Philippines. Coach Dean Castro is a USATF Level 1 and STRYD certified coach. Your plan follows your schedule, your recovery and your race goal, from first 5K to marathon. You also learn why each workout is there, so you can train smarter on your own.",
    hub: {
      primaryLabel: "See what is included",
      messageLabel: "Start Your Free Trial",
      messageUrl: MESSENGER_URL
    },
    coaches: [DEAN, CHRISTIAN, LOUIE],
    products: products,
    pastOffers: pastOffers,
    faqs: sharedFaqs,
    getFaqs: getFaqs,
    getHubFaqs: getHubFaqs,
    structuredData: structuredData,
    notice: notice,
    legacySlugs: legacySlugs,
    getProduct: getProduct,
    resolveSlug: resolveSlug,
    relatedProducts: relatedProducts,
    seo: seo
  };

  global.AthlevoStoreCatalog = catalog;
})(typeof window !== "undefined" ? window : globalThis);
