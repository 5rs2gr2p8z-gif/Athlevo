/*
 * Editable institutional-homepage collections.
 *
 * Keep verified athlete claims and approved photography in this file so the
 * editorial layouts in index.html do not need to be rewritten when content
 * is supplied. Rendering uses DOM text nodes; no content is interpreted as
 * HTML.
 */
(function landingContentModule(global) {
  "use strict";

  const content = {
    trainingOffers: [
      {
        name: "Athlevo App",
        supportLevel: "Free training app.",
        headline: "Know what to train every day.",
        price: "Free",
        description: "A training system that builds your plan, adjusts when things change, and keeps your training pointed at your goal — whether that’s your first 5K or your next marathon PR.",
        bestFor: "Runners who want daily direction without hiring a coach. The app is free; coaching is the only paid service.",
        features: [
          "Adapts when you miss sessions or your schedule shifts",
          "Tracks whether your fitness is actually moving forward",
          "Running + strength structure built around your goal",
          "Knows when to push and when to pull back"
        ],
        cta: "Start Free",
        href: "/ai",
        appEntry: true,
        ctaLocation: "ai_product"
      },
      // The three coaching offers. Names, prices and inclusions must match js/offerCatalog.js, the
      // single source of truth for offers (tests/offer-catalog.test.mjs checks this file against it).
      {
        name: "Athlevo Plan",
        supportLevel: "Structured and personalized.",
        headline: "Structured, personalized training.",
        price: "₱999/month",
        quarterlyPrice: "₱2,500/quarter",
        description: "For independent runners who need structured, personalized training.",
        bestFor: "Independent runners who want a coach-built plan they can follow on their own.",
        features: [
          "Personalized running and strength training",
          "Programming based on your fitness, goals, and schedule",
          "Training feedback and necessary adjustments"
        ],
        cta: "Get My Plan",
        href: "https://www.facebook.com/profile.php?id=61574957235305"
      },
      {
        name: "Athlevo Guided",
        supportLevel: "Continuous guidance from a coach.",
        headline: "A coach with you throughout your training.",
        price: "₱1,998/month",
        quarterlyPrice: "₱5,000/quarter",
        description: "For runners who want continuous guidance from a coach throughout their training.",
        bestFor: "Runners who want regular reviews, adjustments, and ongoing coaching support.",
        features: [
          "Personalized and progressive training",
          "Weekly training reviews and adjustments",
          "Ongoing coaching support and feedback",
          "Goal-specific training and race preparation"
        ],
        cta: "Get Guided",
        href: "https://www.facebook.com/profile.php?id=61574957235305"
      },
      {
        name: "Athlevo Performance",
        supportLevel: "Comprehensive, proactive coaching.",
        headline: "Coaching built around your performance.",
        price: "₱4,998/month",
        quarterlyPrice: "₱12,000/quarter",
        description: "For performance-driven athletes who require more comprehensive and proactive coaching.",
        bestFor: "Performance-driven athletes who want their training, workload, and recovery actively managed.",
        features: [
          "Individualized performance management",
          "In-depth training and performance analysis",
          "Proactive workload and recovery management",
          "Performance assessments and benchmarking",
          "Individualized race strategy and long-term athletic development"
        ],
        cta: "Start Coaching",
        href: "https://www.facebook.com/profile.php?id=61574957235305"
      }
    ],
    // Approved athlete feedback and photography recovered from the original
    // Athlevo coaching-testimonial implementation (b6ba8d2 / a525584).
    // Keep quotes verbatim and add no result unless it is present in this data.
    athleteStories: [
      {
        image: "assets/testimonials/rodel-mark.jpg",
        imageAlt: "Rodel Mark standing on a running track",
        imagePosition: "center 45%",
        name: "Rodel Mark",
        context: "Athlete · Sub-19 5K",
        quote: "“Maraming salamat, Athlevo! Dahil sa coaching, nakuha ko ang sub-19. Sobrang laki ng improvement ko since I started.”"
      },
      {
        image: "assets/testimonials/miguel-bulado.jpg",
        imageAlt: "Miguel Bulado holding his second-place award",
        imagePosition: "center 44%",
        name: "Miguel Bulado",
        context: "Student Athlete",
        quote: "“Athlevo doesn’t just give me training programs. It also emphasizes the importance of quality training days and prioritizing recovery. I’m deeply thankful for the guidance during my final year as a student athlete at Pampanga State University.”"
      },
      {
        image: "assets/testimonials/christian-francia.jpg",
        imageAlt: "Christian Francia running in a race",
        imagePosition: "center 35%",
        name: "Christian Francia",
        context: "Marathon Runner",
        quote: "“100% mai-improve ang fitness level mo at mas maaabot mo ang goals mo with the help of Athlevo Coaching.”"
      },
      {
        image: "assets/testimonials/jb-luna.jpg",
        imageAlt: "JB Luna holding a race medal outdoors",
        imagePosition: "center 40%",
        name: "JB Luna",
        context: "Recreational Runner",
        quote: "“Athlevo has been an amazing coach. I’ve never felt stronger, faster, and more motivated. The personalized training made a huge impact on my running journey.”"
      },
      {
        image: "assets/testimonials/carl-zita.jpg",
        imageAlt: "Carl Zita seated outdoors",
        imagePosition: "center 30%",
        name: "Carl Zita",
        context: "Recreational Runner",
        quote: "“Effective program, quality sessions, and very informative coaching.”"
      },
      {
        image: "assets/testimonials/amir-paule.jpg",
        imageAlt: "Amir Paule holding a race bib on a running track",
        imagePosition: "center 38%",
        name: "Amir Paule",
        context: "Athlete",
        quote: "“Solid Athlevo! Mag-i-improve ka talaga.”"
      }
    ],
    methodPrinciples: [
      { name: "Individualization", description: "Training based on the athlete, not the template." },
      { name: "Specificity", description: "Training evolves toward what the goal actually requires." },
      { name: "Total load", description: "Running, strength, other sports, work, and recovery all count." },
      { name: "Progression", description: "Enough stress to create adaptation without blindly adding more." },
      { name: "Feedback → Adjustment", description: "Training changes based on what actually happens." }
    ],
    faq: [
      { question: "Do I need to be fast already?", answer: "No. Athlevo starts with your current training, experience, availability, and goal—not an entry standard." },
      { question: "Can beginners join?", answer: "Yes. Beginners can use Athlevo to build consistency and endurance with an appropriate starting structure." },
      { question: "Can I train only three days per week?", answer: "Yes. Training can be structured around the days you can realistically sustain." },
      { question: "Can I keep strength training?", answer: "Yes. Strength work can remain part of the plan and should be considered alongside your total endurance load." },
      { question: "Can Athlevo account for tennis, cycling, hybrid training, or another sport?", answer: "Yes, when that activity and schedule context are available. Athlevo considers the work around your running instead of treating every session in isolation." },
      { question: "What is the difference between Athlevo AI and Human Coaching?", answer: "Athlevo AI is an adaptive system for independent athletes. Human Coaching adds a dedicated person reviewing progress, making adjustments, and guiding the process." },
      { question: "Can I move from AI to Human Coaching later?", answer: "Yes. You can start independently and speak with Athlevo when you want closer human support." },
      { question: "What happens after I sign up?", answer: "You start with a short onboarding covering your goal, schedule, training history, and current fitness. With Athlevo AI, an adaptive plan is built from that so you know what to train next, and it keeps adjusting as you log sessions. With Plan, Guided, and Performance, a coach uses your onboarding to build your program, then reviews and adjusts it over your training block." },
      { question: "Is Human Coaching online?", answer: "Yes. Athlevo Human Coaching is delivered remotely, so review and guidance can continue wherever you train." },
      { question: "Is strength training included?", answer: "Human Coaching can include personalized running and strength structure. Athlevo AI can also account for strength activity when that context is available." },
      { question: "Can I cancel anytime?", answer: "Yes. You can cancel to stop future recurring charges. Cancelling prevents further billing; it does not automatically refund previous payments unless required by applicable law or Athlevo’s refund policy." },
      { question: "Do you guarantee race results?", answer: "No responsible coaching can guarantee a result. Athlevo provides individualized structure, feedback, and decision-making support; outcomes still depend on training, health, recovery, and race-day conditions." }
    ]
  };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = text;
    return element;
  }

  function renderTrainingOffers() {
    const root = document.getElementById("landingTrainingOffers");
    if (!root || root.dataset.rendered === "true") return;
    content.trainingOffers.forEach(offer => {
      const article = node("article", "lp-offer");
      const features = node("ul", "lp-offer-features");
      offer.features.forEach(feature => features.append(node("li", "", feature)));
      const cta = node("a", "lp-btn lp-offer-cta", offer.cta);
      cta.href = offer.href;
      if (offer.appEntry) {
        cta.dataset.ctaLocation = offer.ctaLocation;
        cta.addEventListener("click", event => {
          if (typeof global.landingStartFree === "function" &&
              global.landingStartFree(cta) === false) {
            event.preventDefault();
          }
        });
      } else if (typeof offer.href === "string" &&
          offer.href.indexOf("https://www.facebook.com/") === 0) {
        cta.target = "_blank";
        cta.rel = "noopener noreferrer";
      }
      const bestFor = node("div", "lp-offer-best");
      bestFor.append(node("span", "", "BEST FOR"), node("p", "", offer.bestFor));
      article.append(node("p", "lp-offer-name", offer.name));
      if (offer.supportLevel) article.append(node("p", "lp-offer-support", offer.supportLevel));
      article.append(
        node("h3", "", offer.headline),
        node("p", "lp-offer-price", offer.price),
        node("p", "lp-offer-quarterly", offer.quarterlyPrice ? "or " + offer.quarterlyPrice : ""),
        node("p", "lp-offer-description", offer.description),
        bestFor,
        cta,
        features
      );
      root.append(article);
    });
    root.dataset.rendered = "true";
  }

  function renderStories() {
    const root = document.getElementById("landingAthleteStories");
    if (!root || root.dataset.rendered === "true") return;
    content.athleteStories.forEach(story => {
      const article = node("article", "lp-story");
      const image = node("img", "lp-story-image");
      image.src = story.image;
      image.alt = story.imageAlt;
      image.loading = "lazy";
      image.decoding = "async";
      image.style.objectPosition = story.imagePosition;

      const copy = node("div", "lp-story-copy");
      copy.append(
        node("h3", "", story.name),
        node("p", "lp-story-goal", story.context),
        node("blockquote", "", story.quote)
      );
      article.append(image, copy);
      root.append(article);
    });
    root.dataset.rendered = "true";
  }

  function renderMethod() {
    const root = document.getElementById("landingMethodPrinciples");
    if (!root || root.dataset.rendered === "true") return;
    content.methodPrinciples.forEach((principle, index) => {
      const row = node("div", "lp-principle");
      row.append(
        node("span", "lp-principle-index", String(index + 1).padStart(2, "0")),
        node("strong", "lp-principle-name", principle.name),
        node("p", "", principle.description)
      );
      root.append(row);
    });
    root.dataset.rendered = "true";
  }

  function renderFaq() {
    const root = document.getElementById("landingFaq");
    if (!root || root.dataset.rendered === "true") return;
    content.faq.forEach(item => {
      const details = node("details");
      details.append(node("summary", "", item.question), node("div", "lp-faq-body", item.answer));
      root.append(details);
    });
    root.dataset.rendered = "true";
  }

  function render() {
    renderTrainingOffers();
    renderStories();
    renderMethod();
    renderFaq();
    /* Signal the skeleton system that dynamic content has been injected.
       Each section's IntersectionObserver will wait for images to load
       before setting section-ready=true. */
    if (typeof global._athlevoLandingRecheck === "function") {
      global._athlevoLandingRecheck();
    }
  }

  global.ATHLEVO_LANDING_CONTENT = content;
  global.renderAthlevoLandingContent = render;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})(window);
