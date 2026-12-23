# Fuel model comparison

Measures how accurately, quickly and cheaply each AI model estimates a meal from a photo, using
weighed plates of Filipino food. Every model gets the exact instructions and answer format the app uses.

**It makes paid AI requests only with `--run`.** Without it, it prints the plan and the estimated cost.

## Prepare

1. Photograph the dishes in `dishes.json`, about four plates of each, the way an athlete would: phone in
   hand, normal light, no scale in view. Use food only, with no people in the picture.
2. Weigh each food and work out the real figures from the recipe and a food table (for example the
   Philippine Food Composition Tables, FNRI). Weigh oil and sauce too.
3. Save photos (JPEG, PNG or WebP) in `scripts/fuel-benchmark/photos/` and list them in
   `photos/plates.json`, in the form of `plates.example.json`. `note` is optional.
   This folder is never committed.

## Run

```bash
node scripts/fuel-benchmark/run.mjs
```

```bash
node scripts/fuel-benchmark/run.mjs --run --models gpt-5.5,gpt-6.1-terra --max-usd 10
```

Keys are read from `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `GEMINI_API_KEY`. Models without a key are skipped.
Each plate is sent without its note and, if it has one, again with it. The run stops before passing `--max-usd` (default 10).
Results are written to `photos/results.json` as they arrive, and running again continues where it stopped.
`--report` prints the table again without sending anything.

## First run without Filipino plates

`node scripts/fuel-benchmark/import-nutrition5k.mjs` prepares 40 plates from Nutrition5k (Google Research,
CC BY 4.0), then `run.mjs --photos scripts/fuel-benchmark/photos/nutrition5k` compares the models on them.
Result on 2026-12-23, photo only, 40 plates, about $1.13 in total:

| Model | Median kcal error | Mean kcal error | Median carb error | Seconds | US$ per scan |
| --- | --- | --- | --- | --- | --- |
| gpt-5.5 | 21% | 26% | 21% | 5.2 | 0.0158 |
| gpt-6.1-terra | 19% | 29% | 36% | 6.0 | 0.0031 |
| gpt-6-sol | 24% | 29% | 34% | 3.5 | 0.0056 |
| gpt-5.4-mini | 22% | 32% | 29% | 3.5 | 0.0025 |
| gpt-6-luna | 27% | 35% | 44% | 4.5 | 0.0004 |

Limits: simple Californian cafeteria plates photographed from above, public since 2021 so a model may have
seen them, and too few to separate the models on calories. "Main food named" compares with the ingredient
that has the most calories, which can be the oil, so do not read much into it here. It says nothing about
Filipino meals.

## Reading the result

| Measure | Proposed pass mark |
| --- | --- |
| Main dish named correctly | at least 85% |
| Median calorie error, with note | at most 30% |
| Median carbohydrate error, with note | at most 30% |
| Failed or unusable answers | under 3% |

`bias` shows whether a model usually says too much (+) or too little (−). Fewer than 50 plates is only a
first impression, and the report says so. Choose the cheapest OpenAI model that passes every mark and set
`FUEL_ANALYSIS_MODEL`. Any other provider first needs new consent and privacy wording.
Then update `ESTIMATE_MARGIN_PCT` in `lib/server/fuelSchema.js` with the measured errors.
