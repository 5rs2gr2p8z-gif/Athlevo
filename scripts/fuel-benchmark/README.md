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
